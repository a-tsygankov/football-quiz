"""Render a neutral reconstruction of the 720x1280 solo-goal edit."""
import argparse
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import cv2
import imageio_ffmpeg
import numpy as np
from ultralytics import YOLO

# Coordinates in a quarter-size view of the 720x808 action area.
# The ball merges into the post and bright lettering in the last shot.
BALL_KEYS = [(330,55,162),(332,45,165),(334,76,120),(336,103,90),
             (338,113,85),(340,133,90),(342,129,104),(344,121,108),
             (346,116,110),(348,104,110),(350,96,110),(352,85,109),
             (353,78,103),(354,72,85),(356,70,78),(357,64,63),(358,48,55),
             (359,37,43),(360,32,37),(361,32,37),(362,25,26),(363,15,15)]
DRIBBLE_KEYS = [(120,154,140),(123,151,140),(127,147,138),(131,143,139),
                (135,141,142),(139,139,143),(143,135,143),(147,149,142),
                (151,152,153),(155,129,169),(159,107,172),(163,81,168),
                (167,73,170),(171,66,171),(175,63,168),(179,58,159),
                (183,74,151),(187,86,143),(191,87,140),(195,101,134),
                (199,113,127),(203,88,128),(207,52,134),(211,34,126)]
GOAL_KEYS = [(348,147,121,185,115),(350,120,126,182,115),(352,81,132,179,116),
             (354,32,137,145,119),(356,21,138,140,120),(358,-19,146,108,126),
             (360,-28,146,103,128),(362,-34,148,95,129)]


def at_frame(keys, i):
    values = np.asarray(keys)
    return [round(4*np.interp(i,values[:,0],col)) for col in values.T[1:]]


def reconstruct(frame, persons, i):
    hsv = cv2.cvtColor(frame,cv2.COLOR_BGR2HSV)
    gray = cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY)
    grass = cv2.inRange(hsv,(29,48,33),(91,255,238))
    field = cv2.morphologyEx(grass,cv2.MORPH_CLOSE,
                             cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(29,29)))
    # Normalized blur uses only grass samples. Faces, stripes and sponsor
    # lettering never enter the reconstructed field texture.
    small = cv2.resize((grass>0).astype(np.float32),None,fx=.25,fy=.25,interpolation=cv2.INTER_AREA)
    light = cv2.resize(gray*(grass>0),None,fx=.25,fy=.25,interpolation=cv2.INTER_AREA)
    weights = cv2.GaussianBlur(small,(0,0),5)
    levels = cv2.GaussianBlur(light.astype(np.float32),(0,0),5)/np.maximum(weights,.01)
    tone = (cv2.resize(levels,gray.shape[::-1])+32).clip(92,180).astype(np.uint8)
    scene = np.full_like(gray,44)
    scene[field>0] = tone[field>0]
    # Enclosed non-grass components are drawn in one tone apiece. This
    # preserves faint field lines and fills distant players missed by YOLO.
    gaps = ((field>0)&(grass==0)).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(gaps)
    tones = np.zeros(count,np.uint8)
    bright = np.bincount(labels.ravel(),weights=((gray>153)&(hsv[:,:,1]<75)).ravel(),minlength=count)
    area = stats[:,cv2.CC_STAT_AREA]
    tones[1:] = np.where(bright[1:]/area[1:]>.46,192,93)
    scene[gaps>0] = tones[labels[gaps>0]]
    balls = []
    if persons.masks is not None:
        for cls, box, mask in zip(persons.boxes.cls.int().tolist(),persons.boxes.xyxy.numpy(),persons.masks.data.numpy()):
            x,y,r,b=box
            if cls==32:
                balls.append(((round((x+r)/2),round((y+b)/2)),max(3,round((r-x+b-y)/4))))
                continue
            silhouette=mask.astype(np.uint8)
            height=b-y
            if height<10:
                continue
            chest=silhouette.copy()
            chest[:int(y+.16*height)]=0
            chest[int(y+.53*height):]=0
            colors=hsv[chest>0]
            white=np.mean((colors[:,1]<94)&(colors[:,2]>141)) if len(colors) else 0
            yellow=np.mean((colors[:,0]>17)&(colors[:,0]<36)&(colors[:,1]>95)) if len(colors) else 0
            value=213 if white>.15 else (155 if yellow>.27 else 65)
            silhouette=cv2.dilate(silhouette,np.ones((3,3),np.uint8))
            contours,_=cv2.findContours(silhouette,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
            cv2.drawContours(silhouette,contours,-1,1,cv2.FILLED)
            scene[silhouette>0]=value
    if i>=348:
        x,y,r,b=at_frame(GOAL_KEYS,i)
        cv2.line(scene,(x,0),(x,y),192,7,cv2.LINE_AA)
        cv2.line(scene,(x,y),(r,b),192,4,cv2.LINE_AA)
    if 120<=i<=211:
        guide=np.array(at_frame(DRIBBLE_KEYS,i))
        nearby=[ball for ball in balls if np.linalg.norm(guide-ball[0])<38]
        balls=[min(nearby,key=lambda ball:np.linalg.norm(guide-ball[0]))] if nearby else [(tuple(guide),23)]
    elif i>=330:
        balls=[(tuple(at_frame(BALL_KEYS,i)),14)]
    else:
        balls=balls[:1]
    for center,radius in balls:
        cv2.circle(scene,center,radius,235,-1,cv2.LINE_AA)
    return scene


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source",type=Path)
    parser.add_argument("destination",type=Path)
    parser.add_argument("--markers",action="store_true",help="Draw standardized player and ball markers on a plain pitch")
    args=parser.parse_args()
    if args.destination.exists():
        parser.error("Choose a new destination")
    cap=cv2.VideoCapture(str(args.source))
    if (int(cap.get(3)),int(cap.get(4)),int(cap.get(7)),cap.get(5))!=(720,1280,364,30):
        parser.error("Expected the 364-frame 720x1280 solo-goal edit")
    args.destination.parent.mkdir(parents=True,exist_ok=True)
    model=YOLO("yolo11s-seg.pt")
    if args.markers:
        from solo_markers import observations, marker_frames, schematic
        detections=[]
        for i in range(364):
            ok,frame=cap.read()
            if not ok:
                raise RuntimeError(f"Missing frame {i}")
            action=frame[236:1044]
            pred=model(action,imgsz=960,classes=[0],conf=.12,device=0,retina_masks=True,verbose=False)[0].cpu()
            detections.append(observations(action,pred,i))
        markers=marker_frames(detections)
    with TemporaryDirectory(dir=args.destination.parent) as tmp:
        stage=Path(tmp)/"quiz.mp4"
        cmd=[imageio_ffmpeg.get_ffmpeg_exe(),"-loglevel","error","-f","rawvideo","-pix_fmt","gray",
             "-s","720x1280","-r","30","-i","pipe:0","-an","-c:v","h264_nvenc","-preset","p6",
             "-rc","constqp","-qp","16","-pix_fmt","yuv420p","-movflags","+faststart",str(stage)]
        with subprocess.Popen(cmd,stdin=subprocess.PIPE) as encoder:
            for i in range(364):
                output=np.full((1280,720),29,np.uint8)
                if args.markers:
                    output[236:1044]=schematic(i,markers[i])
                else:
                    ok,frame=cap.read()
                    if not ok:
                        raise RuntimeError(f"Missing frame {i}")
                    action=frame[236:1044]
                    pred=model(action,imgsz=960,classes=[0,32],conf=.13,device=0,retina_masks=True,verbose=False)[0].cpu()
                    output[236:1044]=reconstruct(action,pred,i)
                encoder.stdin.write(output.tobytes())
            encoder.stdin.close()
            if encoder.wait():
                raise RuntimeError("NVENC failed")
        stage.rename(args.destination)
    cap.release()


if __name__=="__main__":
    main()
