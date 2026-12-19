"""Compare both renderers against independent polygons on native-scale match windows."""
import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO

from render_cde import render
from garment_masks import predict_kits


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path)
    parser.add_argument("weights", type=Path)
    args = parser.parse_args()
    cap = cv2.VideoCapture(str(args.video))
    segment, pose, garment = (YOLO(str(w)) for w in ("yolo11s-seg.pt","yolo11s-pose.pt",args.weights))
    samples = json.loads(Path("docs/garment-holdout.json").read_text())
    stats = np.zeros((2,4),dtype=int)
    garment_stats = np.zeros((2,2),dtype=int)
    thumbnails = []
    for sample in samples:
        cap.set(1,sample["frame"])
        ok, frame = cap.read()
        if not ok:
            raise ValueError("Missing evaluation frame")
        x,y,r,b = sample["rect"]
        left = max(0,min(frame.shape[1]-480,(x+r)//2-240))
        top = max(0,min(frame.shape[0]-602,(y+b)//2-301))
        window = frame[top:top+602,left:left+480].copy()
        options = dict(imgsz=832,classes=[0],conf=.18,device=0,verbose=False)
        people = segment(window,retina_masks=True,**options)[0].cpu()
        joints = pose(window,**options)[0].cpu()
        ref = np.zeros((224,160),np.uint8)
        for cls,key in enumerate(("shirt","shorts"),1):
            if sample[key]:
                cv2.fillPoly(ref,[np.array(sample[key],np.int32)],cls)
        truth = ref>0
        row = [cv2.resize(frame[y:b,x:r],(160,224)), cv2.cvtColor(ref*120,cv2.COLOR_GRAY2BGR)]
        if truth.any():
            raw = predict_kits(garment,[row[0]])[0]
            for cls in (1,2):
                garment_stats[cls-1] += [((raw==cls)&(ref==cls)).sum(), ((raw==cls)|(ref==cls)).sum()]
        for j,model in enumerate((None,garment)):
            flat = render(window,0,people,joints,False,model,("E0E0E0","A6E664"))[0]
            region = flat[y-top:b-top,x-left:r-left]
            before = frame[y:b,x:r]
            changed = (np.all(region==204,axis=2)|np.all(region==53,axis=2)) & np.any(region!=before,axis=2)
            pred = cv2.resize(changed.astype(np.uint8),(160,224),interpolation=cv2.INTER_NEAREST)>0
            if truth.any():
                stats[j,:3] += [(pred&truth).sum(),(pred|truth).sum(),truth.sum()]
            else:
                stats[j,3] += pred.sum()
            row.append(cv2.resize(region,(160,224)))
        thumbnails.append(np.hstack(row))
    cap.release()
    for name,(overlap,union) in zip(("shirt","shorts"),garment_stats):
        print(f"Direct player-crop {name} IoU={overlap/union:.3f}")
    for name,(overlap,union,total,false) in zip(("color","garment"),stats):
        print(f"{name}: kit IoU={overlap/union:.3f}, kit recall={overlap/total:.3f}, officials recolored={false/(2*224*160):.2%}")
    cv2.imwrite(str(args.weights.parent/"holdout-comparison.jpg"),np.vstack(thumbnails))


if __name__=="__main__":
    main()
