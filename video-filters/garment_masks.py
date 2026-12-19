"""Garment inference on the same padded player crops used during training."""
import cv2
import numpy as np


def player_crop(frame, box):
    x, y, right, bottom = box
    margin = max(3, round((bottom-y)*.09))
    x, y = max(0, int(x)-margin), max(0, int(y)-margin)
    right, bottom = min(frame.shape[1], int(right)+margin), min(frame.shape[0], int(bottom)+margin)
    crop = cv2.resize(frame[y:bottom, x:right], (160,224), interpolation=cv2.INTER_LINEAR)
    return crop, (x,y,right,bottom)


def predict_kits(model, crops):
    results = model(crops, imgsz=224, conf=.18, device=0, retina_masks=True, verbose=False)
    masks = []
    for crop, result in zip(crops, results):
        mask = np.zeros(crop.shape[:2], np.uint8)
        if result.masks is not None:
            # Highest-confidence instance owns any overlapping pixels.
            for cls, region in reversed(list(zip(result.boxes.cls.int().tolist(), result.masks.data.cpu().numpy()))):
                mask[region > .5] = cls+1
        masks.append(mask)
    return masks
