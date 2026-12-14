#!/usr/bin/env bash
set -euo pipefail
image=$1
name="erp-reference-limits-${GITHUB_RUN_ID:-local}"
scratch=$(mktemp -d)
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf -- "$scratch"; }
trap cleanup EXIT
docker pull "$image"
docker run --name "$name" --network none --cpus=0.5 --memory=512m --memory-swap=512m \
  --pids-limit=32 --tmpfs /tmp:size=192m,noexec,nosuid,nodev \
  --mount "type=bind,src=$scratch,dst=/output" --entrypoint sh "$image" -ec '
  ffmpeg -v error -nostdin -threads 1 -max_alloc 67108864 -filter_threads 1 -filter_complex_threads 1 \
    -f lavfi -i testsrc2=size=3840x2160:rate=30 -t 2 -c:v libx264 -threads 1 -preset ultrafast /tmp/source.mp4
  ffmpeg -v error -nostdin -threads 1 -max_alloc 67108864 -filter_threads 1 -filter_complex_threads 1 \
    -i /tmp/source.mp4 -t 1.5 -vf scale=1920:1080 -c:v libx264 -preset fast -threads 1 /tmp/clip.mp4
  ffmpeg -v error -nostdin -threads 1 -max_alloc 67108864 -filter_threads 1 -filter_complex_threads 1 \
    -i /tmp/source.mp4 -vf "fps=32,scale=288:162,tile=8x8" -frames:v 1 -threads 1 /output/sheet.jpg
  ffprobe -v error -show_entries format=duration:stream=width,height -of json /tmp/clip.mp4 > /output/result.json
  '
test "$(docker inspect --format '{{.State.OOMKilled}}' "$name")" = false
python3 - "$scratch" <<'PY'
import json, sys
from pathlib import Path
root = Path(sys.argv[1])
result = json.loads((root / 'result.json').read_text())
assert float(result['format']['duration']) <= 1.6
assert result['streams'][0]['width'] == 1920
assert (root / 'sheet.jpg').stat().st_size > 0
print('PASS: 4K decoding, transcoding and 64-frame sheet within 0.5 CPU / 512 MiB / 32 PID')
PY
