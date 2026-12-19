"""Render the three football treatments for the handoff clip on an NVIDIA GPU."""
import argparse
from contextlib import ExitStack
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import cv2
import imageio_ffmpeg
import numpy as np
import torch
from ultralytics import YOLO
from garment_masks import player_crop, predict_kits
from monochrome import monochrome_frame

NAMES = ("C-flat-uniforms", "D-shaded-uniforms", "E-head-masks")


def match_pose(box, poses):
    if not len(poses.boxes):
        return None
    other = poses.boxes.xyxy.numpy()
    overlap = (np.minimum(box[2:], other[:, 2:]) -
               np.maximum(box[:2], other[:, :2])).clip(0).prod(axis=1)
    union = np.prod(box[2:] - box[:2]) + np.prod(other[:, 2:] - other[:, :2], axis=1) - overlap
    scores = overlap / union.clip(1)
    index = scores.argmax()
    return poses.keypoints.data[index].numpy() if scores[index] > .35 else None


def palette_masks(frame, colors):
    lab = cv2.cvtColor(frame, cv2.COLOR_BGR2LAB).astype(np.float32)
    swatches = np.uint8([[tuple(bytes.fromhex(color)[::-1]) for color in colors]])
    references = cv2.cvtColor(swatches, cv2.COLOR_BGR2LAB).astype(np.float32)[0]
    # Weight chroma more strongly so folds and shadows can match the same kit.
    distances = [np.linalg.norm((lab-ref)*[.35,1,1],axis=2) for ref in references]
    a,b = distances
    return (a < 32) & (a < b), (b < 32) & (b < a)


def render(frame, seconds, segments, poses, recolored, garment_model=None, team_colors=None):
    h, s, v = cv2.split(cv2.cvtColor(frame, cv2.COLOR_BGR2HSV))
    yellow = (h >= 18) & (h <= 40) & (s > 72)
    blue = (h >= 98) & (h <= 145) & (s > 60)
    red = ((h <= 10) | (h >= 164)) & (s > 85)
    light = yellow.copy()
    dark = red.copy()
    if recolored:
        light |= (h >= 81) & (h <= 100) & (s > 50)
        dark |= (h <= 18) & (s > 75)
    if team_colors:
        light, dark = palette_masks(frame, team_colors)
    uniform = np.zeros(h.shape, np.uint8)
    heads = np.zeros_like(uniform)
    rows = np.arange(h.shape[0])[:, None]
    close = seconds >= 9.68
    if recolored and not close and garment_model is None:
        # B encodes team membership in hue, including players too small to detect.
        grass = (h >= 36) & (h <= 79) & (s > 28) & (v > 34)
        coverage = np.convolve(grass[:, ::2].mean(axis=1), np.ones(13)/13, "same")
        pitch = np.flatnonzero((coverage > .57) & (np.arange(len(h)) > 99))
        top = max(109, pitch[0]-6) if len(pitch) else 204
        field = (rows >= top) & (rows < 524)
        for team, hue, sat in [(1,92,135), (2,12,150)]:
            seed = field & (abs(h.astype(int)-hue) < 7) & (abs(s.astype(int)-sat) < 50)
            closed = cv2.morphologyEx(seed.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3,3),np.uint8))
            contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for contour in contours:
                x, y, w, hh = cv2.boundingRect(contour)
                if w <= 65 and hh <= 75 and cv2.contourArea(contour) >= 4:
                    cv2.drawContours(uniform, [contour], -1, team, cv2.FILLED)
    garment_jobs = []
    if segments.masks is not None:
        largest = segments.masks.data.numpy().sum(axis=(1,2)).argmax()
        primary = segments.boxes.xyxy.numpy()[largest]
        for box, silhouette in zip(segments.boxes.xyxy.numpy(), segments.masks.data.numpy()):
            x, y, right, bottom = box
            height = bottom - y
            if (close and (height < 200 or not np.array_equal(box, primary))) or (not close and (bottom < 135 or y > 528)):
                continue
            person = silhouette.astype(bool)
            shirt = person & (rows >= y + height * .20) & (rows < y + height * .52)
            light_score = np.count_nonzero(light & shirt)
            dark_score = np.count_nonzero((dark if team_colors else (dark | blue)) & shirt)
            if max(light_score, dark_score) < max(2, shirt.sum() * .08):
                continue
            team = 1 if light_score >= dark_score else 2
            pose = match_pose(box, poses)
            face = pose[:5] if pose is not None else np.empty((0, 3))
            face = face[face[:, 2] > .35, :2]
            center = face.mean(axis=0) if len(face) else np.array([(x+right)/2, y+height*.085])
            radius = max(3, height*.09, np.ptp(face[:, 0])*.75 if len(face) else 0)
            cv2.ellipse(heads, tuple(center.astype(int)), (int(radius), int(radius*1.25)), 0, 0, 360, 255, -1)
            if garment_model is not None:
                crop, rect = player_crop(frame, box)
                garment_jobs.append((crop, rect, team))
                continue
            colors = (light | blue) if team == 1 else (dark | blue)
            kit = person & colors & (v > 22) & (rows >= y+height*.065) & (rows < y+height*.83)
            size = max(3, int(height*.035) | 1)
            closed = cv2.morphologyEx(kit.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((size,size), np.uint8))
            contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            cv2.drawContours(closed, contours, -1, 1, cv2.FILLED)
            uniform[person & closed.astype(bool)] = team
    # Compression can leave islands of original jersey color beside the
    # predicted kit, especially under an arm. Recover connected yellow
    # patches that touch a light kit, including its softer chroma edges.
    reach = 21 if close else 9
    near_kit = cv2.dilate((uniform == 1).astype(np.uint8),
                          cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (reach, reach)))
    bright_yellow = (h >= 15) & (h <= 37) & (s >= 42) & (v >= 140)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(bright_yellow.astype(np.uint8))
    touched = np.unique(labels[near_kit > 0])
    recover = np.zeros(count, np.uint8)
    for label in touched[touched != 0]:
        if stats[label, cv2.CC_STAT_AREA] <= (9000 if close else 220):
            recover[label] = 1
    fringe = cv2.dilate(recover[labels], np.ones((3, 3), np.uint8))
    uniform[(fringe > 0) & (uniform == 0)] = 1
    if garment_jobs:
        kits = predict_kits(garment_model, [job[0] for job in garment_jobs])
        for (_, (x,y,r,b), team), kit in zip(garment_jobs, kits):
            mask = cv2.resize(kit, (r-x,b-y), interpolation=cv2.INTER_NEAREST)
            uniform[y:b,x:r][mask > 0] = team
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    relief = np.clip((cv2.GaussianBlur(gray,(9,9),0).astype(float)-128)*.28, -25, 25)
    flat, shaded = frame.copy(), frame.copy()
    for team, tone in [(1,204), (2,53)]:
        mask = uniform == team
        flat[mask] = tone
        shaded[mask] = ((204 if team == 1 else 58) + relief[mask, None]).astype(np.uint8)
    hidden = shaded.copy()
    hidden[heads > 0] = 125
    for out in (flat, shaded, hidden):
        out[527:582,84:398] = 72
        if not close:
            out[39:140,:207] = 72
    return flat, shaded, hidden


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="480x854 original or 480x602 standalone B sample")
    parser.add_argument("destination", type=Path, help="new directory for all three outputs")
    parser.add_argument("--garment-model", type=Path, help="Use a fine-tuned shirt/shorts checkpoint")
    parser.add_argument("--monochrome", action="store_true", help="Render a single grayscale video with opaque player masks and obscured boards")
    parser.add_argument("--team-colors", nargs=2, metavar=("LIGHT_TEAM_RGB","DARK_TEAM_RGB"),
                        help="Two six-digit hex shirt colors, e.g. E0E0E0 A6E664")
    args = parser.parse_args()
    if args.team_colors and any(len(c)!=6 or any(ch not in "0123456789abcdefABCDEF" for ch in c)
                                for c in args.team_colors):
        parser.error("Team colors must each contain six hexadecimal digits.")
    if args.destination.exists():
        parser.error("Choose a new destination directory.")
    if not torch.cuda.is_available():
        parser.error("CUDA PyTorch and an NVIDIA GPU are required.")
    print(torch.cuda.get_device_name(0), flush=True)
    seg = YOLO("yolo11s-seg.pt")
    pose = YOLO("yolo11s-pose.pt")
    garment_model = YOLO(str(args.garment_model)) if args.garment_model else None
    if garment_model and garment_model.names != {0:"shirt", 1:"shorts"}:
        parser.error("Expected checkpoint classes 0=shirt and 1=shorts")
    options = dict(device=0, imgsz=832, classes=[0], conf=.18, verbose=False)
    args.destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.destination.parent) as scratch, ExitStack() as stack:
        stage = Path(scratch) / "render"
        stage.mkdir()
        cap = cv2.VideoCapture(str(args.source))
        stack.callback(cap.release)
        size = tuple(int(cap.get(p)) for p in (3,4))
        if size not in ((480,854),(480,602)):
            parser.error(f"Unsupported input dimensions {size}")
        fps = cap.get(cv2.CAP_PROP_FPS)
        expected = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        recolored = size[1] == 602
        writers = []
        for name in (("BW-anonymized",) if args.monochrome else NAMES):
            command = [imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel","error","-f","rawvideo",
                       "-pix_fmt","bgr24","-s","480x602","-r",str(fps),"-i","pipe:0",
                       "-c:v","h264_nvenc","-preset","p6","-rc","constqp","-qp","16",
                       "-pix_fmt","yuv420p","-movflags","+faststart",str(stage / (name+".mp4"))]
            if args.monochrome:
                command[-1:-1] = ['-vf','format=yuv420p,lutyuv=u=128:v=128']
            proc = stack.enter_context(subprocess.Popen(command, stdin=subprocess.PIPE))
            writers.append(proc)
        count = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if not recolored:
                frame = frame[126:728].copy()
            segments = seg(frame, retina_masks=True, **options)[0].cpu()
            poses = pose(frame, **options)[0].cpu()
            treatments = render(frame, count/fps, segments, poses, recolored, garment_model, args.team_colors)
            if args.monochrome:
                flat, _, hidden = treatments
                treatments = (monochrome_frame(frame, count/fps, segments, poses, flat, hidden),)
            for proc, out in zip(writers, treatments):
                proc.stdin.write(out.tobytes())
            count += 1
        for proc in writers:
            proc.stdin.close()
        if any(proc.wait() for proc in writers) or count != expected or not count:
            raise RuntimeError(f"Incomplete render ({count}/{expected} frames)")
        stage.rename(args.destination)
        print(f"Wrote {count} frames per treatment at {fps:g} fps to {args.destination}")


if __name__ == "__main__":
    main()
