"""Generate weak garment labels from the handoff clip and fine-tune YOLO11n-seg."""
import argparse
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
import torch
from transformers import SegformerImageProcessor, SegformerForSemanticSegmentation
from ultralytics import YOLO

from garment_masks import player_crop


def prepare(video, teacher_dir, root):
    detector = YOLO("yolo11s-seg.pt")
    processor = SegformerImageProcessor.from_pretrained(teacher_dir)
    teacher = SegformerForSemanticSegmentation.from_pretrained(teacher_dir).cuda().eval()
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        raise ValueError(video)
    for split in ("train","val"):
        for kind in ("images","labels"):
            (root/kind/split).mkdir(parents=True, exist_ok=True)
    for i in range(0,int(cap.get(7)),5):
        cap.set(1,i)
        ok, frame = cap.read()
        if not ok:
            raise RuntimeError(f"Missing frame {i}")
        result = detector(frame, device=0, classes=[0], imgsz=832, conf=.2, verbose=False)[0]
        boxes = result.boxes.xyxy.cpu().numpy()
        split = "val" if (200 <= i < 240 or i >= 355) else "train"
        # Leave a time gap on both sides of each validation block.
        if 190 <= i < 200 or 240 <= i < 250 or 345 <= i < 355:
            continue
        for j,box in enumerate(boxes):
            x,y,r,b = box
            if b-y < 18 or (i < 290 and (b < 140 or y > 520)):
                continue
            if i >= 290 and b-y < 260:
                continue
            crop,_ = player_crop(frame,box)
            rgb = Image.fromarray(cv2.cvtColor(crop,cv2.COLOR_BGR2RGB))
            inputs = processor(images=rgb,return_tensors="pt").to("cuda")
            with torch.inference_mode():
                logits = teacher(**inputs).logits
                labels = torch.nn.functional.interpolate(logits,size=crop.shape[:2],mode="bilinear",align_corners=False)[0].argmax(0).cpu().numpy()
            lines = []
            for cls,category in enumerate((4,6)):
                contours,_ = cv2.findContours((labels==category).astype(np.uint8),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
                if not contours:
                    continue
                poly = max(contours,key=cv2.contourArea)
                if cv2.contourArea(poly)<40:
                    continue
                points = cv2.approxPolyDP(poly,1,True).reshape(-1,2)
                if len(points)>=3:
                    coords = (points/[160,224]).flatten()
                    lines.append(str(cls)+" "+" ".join(f"{n:.5f}" for n in coords))
            stem = f"{i:03}-{j}"
            cv2.imwrite(str(root/"images"/split/(stem+".jpg")),crop)
            (root/"labels"/split/(stem+".txt")).write_text("\n".join(lines))
    cap.release()
    (root/"data.yaml").write_text(f"path: {root.resolve().as_posix()}\ntrain: images/train\nval: images/val\nnames: [shirt, shorts]\n")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--video",type=Path,default=Path("football-anonymization-samples/quiz_samples/B-recolor.mp4"))
    parser.add_argument("--teacher",default="outputs/garments/teacher")
    parser.add_argument("--data",type=Path,default=Path("outputs/garments/data"))
    parser.add_argument("--epochs",type=int,default=24)
    args=parser.parse_args()
    if not (args.data/"data.yaml").exists():
        prepare(args.video,args.teacher,args.data)
    YOLO("yolo11n-seg.pt").train(data=str(args.data/"data.yaml"),epochs=args.epochs,
        imgsz=224,batch=16,workers=0,device=0,project=str(Path("outputs/garments").resolve()),name="training",
        seed=42,hsv_h=.35,mosaic=.15,plots=False,amp=False)
