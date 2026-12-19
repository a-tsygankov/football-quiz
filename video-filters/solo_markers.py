"""Schematic rendering of the solo-goal edit, using only measured positions."""
import cv2
import numpy as np
from scipy.optimize import linear_sum_assignment

from render_solo_goal import at_frame, BALL_KEYS, DRIBBLE_KEYS, GOAL_KEYS

CUTS = (0, 121, 220, 330, 364)
# Wide-shot observations are in a 270x303 review image.
PASS = [(0,73,273),(6,95,277),(12,115,278),(18,123,278),(24,126,277),
        (30,127,274),(36,131,274),(42,133,274),(48,132,275),(54,133,276),
        (60,131,276),(66,130,276),(72,118,269),(78,110,266),(84,105,264),
        (90,101,262),(96,98,262),(102,99,264),(108,107,266),(114,113,268),(120,114,268)]
APPROACH = [(220,140,177),(223,144,183),(227,144,184),(231,137,182),
            (235,130,180),(239,124,176),(243,116,170),(247,109,167),
            (251,99,163),(255,83,158),(259,85,155),(263,85,154),(267,82,150),
            (271,81,148),(275,81,148),(279,78,149),(283,72,150),(287,72,152),
            (291,69,154),(295,63,155),(299,65,159),(303,67,163),(307,64,167),
            (311,61,166),(315,58,165),(319,53,166),(323,56,167),(327,54,169),(329,54,169)]


def measured(keys, i):
    values = np.asarray(keys)
    return np.rint([np.interp(i, values[:,0], c)*720/270 for c in values.T[1:]]).astype(int)


def observations(action, pred, i):
    hsv = cv2.cvtColor(action,cv2.COLOR_BGR2HSV)
    grass = cv2.inRange(hsv,(29,48,33),(91,255,238))
    players = []
    if pred.masks is None:
        return players
    for cls, box, mask in zip(pred.boxes.cls.int().tolist(),pred.boxes.xyxy.numpy(),pred.masks.data.numpy()):
        if cls != 0:
            continue
        x,y,r,b = box
        height = b-y
        cx = (x+r)/2
        foot = grass[max(0,int(b)-12):min(808,int(b)+18),max(0,int(x)-10):min(720,int(r)+10)]
        if height<15 or (i<330 and (not foot.size or np.mean(foot>0)<.09)):
            continue
        # The non-playing area contains a photographer next to the net.
        if i>=347 and (cx>510 or i>=354):
            continue
        a=int(y+.18*height)
        z=int(y+.52*height)
        colors=hsv[a:z][mask[a:z]>0]
        if not len(colors):
            continue
        white=np.mean((colors[:,1]<100)&(colors[:,2]>134))
        yellow=np.mean((colors[:,0]>17)&(colors[:,0]<36)&(colors[:,1]>95))
        blue=np.mean((colors[:,0]>90)&(colors[:,0]<160)&(colors[:,1]>70))
        players.append((np.array([cx,b]),height,np.array([max(.08,blue),white,max(0,yellow-.22)])))
    return players


def tracks_for_shot(frames, start, stop):
    tracks=[]
    for i in range(start,stop):
        detections=frames[i]
        active=[tr for tr in tracks if i-tr[-1][0]<=3]
        used=set()
        if active and detections:
            costs=np.full((len(active),len(detections)),1e4)
            for j,tr in enumerate(active):
                last,pos,h,_=tr[-1]
                velocity=(pos-tr[-2][1])/(last-tr[-2][0]) if len(tr)>1 else np.zeros(2)
                estimate=pos+(i-last)*velocity
                for k,(point,size,_) in enumerate(detections):
                    distance=np.linalg.norm(point-estimate)
                    if distance < max(22,h*.48)*(i-last) and .43 < size/h < 2.35:
                        costs[j,k]=distance/max(h,20)+.3*abs(np.log(size/h))
            for j,k in zip(*linear_sum_assignment(costs)):
                if costs[j,k]<1e4:
                    active[j].append((i,*detections[k]))
                    used.add(k)
        tracks.extend([[(i,*d)] for k,d in enumerate(detections) if k not in used])
    return tracks


def marker_frames(frames):
    result=[[] for _ in frames]
    for start,stop in zip(CUTS,CUTS[1:]):
        for tr in tracks_for_shot(frames,start,stop):
            if len(tr)<2:
                continue
            team=int(np.argmax(np.sum([d[3] for d in tr],axis=0)))
            times=[d[0] for d in tr]
            coords=np.array([d[1] for d in tr])
            for i in range(times[0],times[-1]+1):
                # A symmetric three-frame average damps bounding-box jitter.
                point=[round(np.mean(np.interp([i-1,i,i+1],times,axis))) for axis in coords.T]
                result[i].append((point,team))
    return result


def ball_position(i):
    if i<121:
        return measured(PASS,i)
    if i<=212:
        return at_frame(DRIBBLE_KEYS,i)
    if i<220:
        return None
    if i<330:
        return measured(APPROACH,i)
    return at_frame(BALL_KEYS,i)


def schematic(i, players):
    img=np.full((808,720),110,np.uint8)
    if i<121:
        midfield=measured([(0,5,16),(30,28,37),(60,33,43),(90,20,30),(120,2,12)],i)
        cv2.line(img,(midfield[0],0),(midfield[1],808),146,2,cv2.LINE_AA)
        cv2.ellipse(img,(midfield[0]+6,373),(285,85),0,-90,90,145,2,cv2.LINE_AA)
        cv2.line(img,(0,802),(720,780),146,2,cv2.LINE_AA)
    if 231<=i<330:
        x,y=measured([(231,415,236),(247,346,187),(263,254,144),(279,160,139),
                      (295,106,133),(311,50,134),(329,5,133)],i)
        cv2.line(img,(x-655,y+336),(x,y),148,2,cv2.LINE_AA)
        cv2.line(img,(x,y),(x+720,y+49),148,2,cv2.LINE_AA)
    if i>=348:
        x,y,r,b=at_frame(GOAL_KEYS,i)
        cv2.line(img,(x,0),(x,y),169,5,cv2.LINE_AA)
        cv2.line(img,(x,y),(r,b),169,3,cv2.LINE_AA)
    # Common size within each view removes player height, build and stride.
    radius=10 if i<121 else 29 if i<220 or i>=330 else 14
    for (x,y),team in sorted(players,key=lambda item:item[0][1]):
        center=(x,y-radius)
        cv2.circle(img,center,radius+2,44,-1,cv2.LINE_AA)
        cv2.circle(img,center,radius,(62,206,145)[team],-1,cv2.LINE_AA)
        cv2.circle(img,center,max(2,radius-3),(82,183,126)[team],1,cv2.LINE_AA)
    ball=ball_position(i)
    if ball is None:
        return img
    size=5 if i<121 else 11 if i<220 or i>=330 else 6
    start=max(cut for cut in CUTS if cut<=i)
    recent=[ball_position(t) for t in range(max(start,i-5),i+1)]
    for n,(a,b) in enumerate(zip(recent,recent[1:])):
        if a is not None and b is not None:
            cv2.line(img,tuple(a),tuple(b),145+12*n,max(2,size//2),cv2.LINE_AA)
    cv2.circle(img,tuple(ball),size+2,31,-1,cv2.LINE_AA)
    cv2.circle(img,tuple(ball),size,248,-1,cv2.LINE_AA)
    return img
