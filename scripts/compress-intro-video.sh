#!/bin/bash
# Compress the Puurga first-launch intro video into lightweight local assets.
# Source: video_open_puurga/Desktopv.mp4 (or pass a custom path as $1)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${1:-$ROOT/video_open_puurga/Desktopv.mp4}"
OUT="$ROOT/public/videos"

if [ ! -f "$SRC" ]; then
  echo "Source video not found: $SRC"
  exit 1
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "ffmpeg is required. Install with: brew install ffmpeg"
  exit 1
fi

mkdir -p "$OUT"

echo "Compressing from: $SRC"

ffmpeg -y -i "$SRC" \
  -vf "scale=1280:-2" -c:v libx264 -preset slow -crf 28 -profile:v main -level 4.0 \
  -movflags +faststart -pix_fmt yuv420p \
  -c:a aac -b:a 96k -ac 2 \
  "$OUT/intro-desktop.mp4"

ffmpeg -y -i "$SRC" \
  -vf "scale=720:-2" -c:v libx264 -preset slow -crf 30 -profile:v baseline -level 3.1 \
  -movflags +faststart -pix_fmt yuv420p \
  -c:a aac -b:a 64k -ac 1 \
  "$OUT/intro-mobile.mp4"

ffmpeg -y -i "$SRC" \
  -vf "scale=480:-2" -c:v libx264 -preset slow -crf 32 -profile:v baseline -level 3.0 \
  -movflags +faststart -pix_fmt yuv420p \
  -c:a aac -b:a 48k -ac 1 \
  "$OUT/intro-phone.mp4"

echo ""
echo "Done:"
ls -lah "$OUT"/intro-*.mp4
echo ""
echo "Served as /videos/intro-desktop.mp4 | intro-mobile.mp4 | intro-phone.mp4"
