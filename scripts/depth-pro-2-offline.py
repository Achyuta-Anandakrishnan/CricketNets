#!/usr/bin/env python3
"""Depth Pro 2 offline comparison harness — RESEARCH ONLY (Mac fallback).

Runs Apple's published Depth Pro 2 CLI on a recorded nets clip and
compares its depth at the ball against the LiDAR readings logged in the
same session. Use this when the Core ML package will not load on iPhone
(Apple documents the exported package for macOS 15+), or to evaluate
Depth Pro 2 on a clip without a phone in the loop.

RESEARCH LICENSE: Depth Pro 2 weights are under Apple's Machine Learning
Research Model license — non-commercial scientific research and academic
development only. This is a research project for NCSU Club Cricket. Do
not ship these weights, or anything derived from them, in a product.

Requirements (his Mac, from the upstream README):
    install uv, then:
    git clone https://github.com/apple-aiml-research/ml-depth-pro-2
    cd ml-depth-pro-2
    pip install opencv-python numpy   # only for this harness's sampling

How it works (all documented upstream behaviour, nothing invented):
    uv run depth-pro-2 predict -i <clip> -o <outdir> -m depthpro2-s --save-npz
writes one .npz per video frame under <outdir>/<clip>-depth/, each holding
`depth` in metres and `focallength_px`. This script reads those files in
frame order, samples depth at each logged ball position with the same
two-pass patch / minimum rule as the iOS sampler in
DepthPro2CoreML.swift, and writes a comparison CSV.

Inputs:
    --clip     MP4 recorded in the nets (same session as the LiDAR log)
    --ball-csv CSV with columns: frame,x,y,lidar_m
               frame = 0-based frame index in the clip
               x,y   = ball centre, normalized, top-left origin
               lidar_m = LiDAR distance (m) at the ball that frame
    --model    depthpro2-s | depthpro2-b | depthpro2-l | depthpro2-h
               (default depthpro2-s; S is the only one this app runs live)
    --out      comparison CSV written out
    --workdir  scratch folder for the CLI output (default: <out>.depthpro2)

Output CSV columns: frame,x,y,lidar_m,dp2_m,delta_m,dp2_samples
    dp2_m       = Depth Pro 2 depth at the ball (two-pass patch, min rule)
    delta_m     = dp2_m - lidar_m (positive: DP2 reads further than LiDAR)
    dp2_samples = pixels inspected in the final patch

Example:
    python3 scripts/depth-pro-2-offline.py \
        --clip ~/Movies/nets-2026-12-30.mp4 \
        --ball-csv ~/cricket/ball-lidar-log.csv \
        --model depthpro2-s --out ~/cricket/dp2-comparison.csv

    # Then, inside ml-depth-pro-2 (the harness calls the CLI there):
    #   uv run depth-pro-2 predict -i <clip> -o <workdir> -m depthpro2-s --save-npz
"""

import argparse
import csv
import re
import subprocess
import sys
from pathlib import Path

import numpy as np

BALL_DIAMETER_M = 0.072


def nearest_depth(depth: np.ndarray, cx: int, cy: int, radius: int) -> float | None:
    """Minimum finite positive depth in a square patch. The ball is in
    front of whatever is behind it, so the nearest read is the ball."""
    h, w = depth.shape
    patch = depth[max(0, cy - radius):min(h, cy + radius + 1),
                  max(0, cx - radius):min(w, cx + radius + 1)]
    valid = patch[np.isfinite(patch) & (patch > 0)]
    return float(valid.min()) if valid.size else None


def sample_ball_depth(depth: np.ndarray, x: float, y: float,
                      focal_px: float) -> tuple[float | None, int]:
    """Two-pass patch sampler, mirroring DepthPro2CoreML.sampleDepth:
    tight probe to get within range, then a patch sized to the ball's
    apparent radius at that range (pinhole, capped at 12 + 1 margin).
    Returns (distance_m, sampled_pixels)."""
    h, w = depth.shape
    cx, cy = min(max(int(x * w), 0), w - 1), min(max(int(y * h), 0), h - 1)
    probe = nearest_depth(depth, cx, cy, 2)
    if probe is None or probe <= 0:
        return None, 0
    radius_px = max(1, round((BALL_DIAMETER_M / 2) * focal_px / probe))
    radius = min(12, radius_px + 1)
    sampled = (2 * radius + 1) * (2 * radius + 1)
    return nearest_depth(depth, cx, cy, radius), sampled


def frame_number(path: Path) -> int | None:
    """Trailing integer in a per-frame filename, e.g. clip-depth-000042.npz."""
    m = re.search(r"(\d+)(?=\.[^.]+$)", path.name)
    return int(m.group(1)) if m else None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--clip", required=True)
    ap.add_argument("--ball-csv", required=True)
    ap.add_argument("--model", default="depthpro2-s")
    ap.add_argument("--out", required=True)
    ap.add_argument("--workdir", default=None)
    ap.add_argument("--repo", default=".",
                    help="ml-depth-pro-2 checkout dir (the CLI runs there)")
    args = ap.parse_args()

    clip = Path(args.clip)
    out_csv = Path(args.out)
    workdir = Path(args.workdir) if args.workdir else Path(str(out_csv) + ".depthpro2")
    workdir.mkdir(parents=True, exist_ok=True)

    rows = list(csv.DictReader(open(args.ball_csv)))
    if not rows:
        print(f"No rows in {args.ball_csv}", file=sys.stderr)
        return 2
    wanted = {int(r["frame"]): r for r in rows}

    # 1. Run the upstream CLI. It downloads the research weights on
    #    first use and writes one .npz per frame.
    cmd = ["uv", "run", "depth-pro-2", "predict", "-i", str(clip),
           "-o", str(workdir), "-m", args.model, "--save-npz"]
    print("Running: " + " ".join(cmd), file=sys.stderr)
    r = subprocess.run(cmd, cwd=args.repo)
    if r.returncode != 0:
        print("Depth Pro 2 CLI failed — see its output above.", file=sys.stderr)
        return r.returncode

    # 2. Find the per-frame .npz files. The CLI writes them under
    #    <workdir>/<clip-stem>-depth/ (one file per frame).
    depth_dirs = sorted(workdir.glob("*-depth"))
    npz_files: list[Path] = []
    for d in depth_dirs:
        if d.is_dir():
            npz_files.extend(sorted(d.glob("*.npz")))
    if not npz_files:
        print(f"No .npz depth files under {workdir} — check the CLI output.",
              file=sys.stderr)
        return 2
    numbered = [(frame_number(p), p) for p in npz_files]
    if any(n is None for n, _ in numbered):
        print("Per-frame .npz files do not carry a frame number in their "
              "name — cannot order them. Files seen: "
              + ", ".join(p.name for p in npz_files[:5]), file=sys.stderr)
        return 2
    frames = {n: p for n, p in numbered if n is not None}
    missing = [f for f in wanted if f not in frames]
    if missing:
        print(f"Depth files cover frames {min(frames)}–{max(frames)} but the "
              f"CSV wants {sorted(missing)[:5]} (and {len(missing)} total) — "
              "clip and CSV are from different sessions, or the clip is "
              "shorter than the log.", file=sys.stderr)
        return 2

    # 3. Sample and compare.
    out_rows = []
    for f in sorted(wanted):
        row = wanted[f]
        x, y, lidar = float(row["x"]), float(row["y"]), float(row["lidar_m"])
        data = np.load(frames[f])
        depth = np.asarray(data["depth"], dtype=np.float64)
        f_px = float(data["focallength_px"])
        dp2, sampled = sample_ball_depth(depth, x, y, f_px)
        out_rows.append({
            "frame": f, "x": x, "y": y, "lidar_m": lidar,
            "dp2_m": "" if dp2 is None else round(dp2, 3),
            "delta_m": "" if dp2 is None else round(dp2 - lidar, 3),
            "dp2_samples": sampled,
        })
        print(f"frame {f}: lidar {lidar:.2f} m, dp2 "
              f"{'—' if dp2 is None else f'{dp2:.2f} m'}", file=sys.stderr)

    with open(out_csv, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=["frame", "x", "y", "lidar_m",
                                           "dp2_m", "delta_m", "dp2_samples"])
        w.writeheader()
        w.writerows(out_rows)
    n = len([r for r in out_rows if r["dp2_m"] != ""])
    print(f"Wrote {out_csv}: {n}/{len(out_rows)} frames with a DP2 reading.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
