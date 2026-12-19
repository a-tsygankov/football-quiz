"""Black-and-white quiz treatment for the 377-frame handoff edit."""
import cv2
import numpy as np


def soft_background(gray, sigma):
    small = cv2.resize(gray, None, fx=.25, fy=.25, interpolation=cv2.INTER_AREA)
    softened = cv2.GaussianBlur(small, (0,0), sigma/4)
    return cv2.resize(softened, (gray.shape[1],gray.shape[0]), interpolation=cv2.INTER_LINEAR)


def monochrome_frame(frame, seconds, segments, poses, flat, heads_hidden):
    # Convert first. Color remains available only as a guide for the masks.
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    close = seconds >= 288 / 30
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    if close:
        # With the camera facing the boards, only the foreground player is safe
        # to keep sharp. A broad blur retains background light and motion.
        output = soft_background(gray, 38)
    else:
        output = gray.copy()
        grass = cv2.inRange(hsv,(36,28,34),(94,255,255))
        # Follow the far touchline in vertical strips as the camera pans.
        centers, limits = [], []
        for left in range(0,gray.shape[1],32):
            coverage = (grass[:,left:left+32]>0).mean(axis=1)
            smooth = np.convolve(coverage,np.ones(11)/11,mode="same")
            rows = np.flatnonzero((np.arange(len(gray))>75) & (smooth>.66))
            centers.append(left+16)
            limits.append(int(rows[0])+20 if len(rows) else 220)
        boundary = np.interp(np.arange(gray.shape[1]),centers,limits)
        boundary = cv2.GaussianBlur(boundary.reshape(1,-1),(45,1),0)
        distant = np.arange(gray.shape[0])[:,None] < boundary
        softened = soft_background(gray,22)
        output[distant] = softened[distant]
        output[490:525, :155] = softened[490:525, :155]
        # Recover small kit and head markings already found by the color pass.
        for tone in (53,204):
            output[np.all(flat==tone,axis=2)] = tone
        output[np.all(heads_hidden==125,axis=2)] = 125
    if segments.masks is not None:
        masks = segments.masks.data.numpy()
        boxes = segments.boxes.xyxy.numpy()
        indices = [masks.sum(axis=(1,2)).argmax()] if close else range(len(masks))
        for i in indices:
            x,y,r,b = boxes[i]
            if not close and (b<120 or y>524):
                continue
            silhouette = cv2.dilate(masks[i].astype(np.uint8),np.ones((3,3),np.uint8))>0
            light = np.count_nonzero(silhouette & np.all(flat==204,axis=2))
            dark = np.count_nonzero(silhouette & np.all(flat==53,axis=2))
            tone = 196 if close or light>dark else 68
            output[silhouette] = tone
            # Give the head its own neutral tone while keeping the entire
            # silhouette opaque even when pose estimation misses the face.
            head = silhouette & (np.arange(len(gray))[:,None] < y+(b-y)*.17)
            output[head] = 122
    if not close:
        # Some distant players generate pose landmarks without a segment.
        for person in poses.keypoints.data.numpy():
            face = person[:5]
            visible = face[face[:,2]>.35,:2]
            if len(visible):
                center = visible.mean(axis=0).astype(int)
                radius = max(4,int(np.ptp(visible[:,0])*.8)+2)
                cv2.circle(output,tuple(center),radius,122,-1)
    output[527:582,84:398] = 72
    return cv2.cvtColor(output, cv2.COLOR_GRAY2BGR)
