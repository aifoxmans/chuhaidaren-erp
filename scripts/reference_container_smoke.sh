#!/usr/bin/env bash
set -euo pipefail
image=$1
name="erp-reference-limits-${GITHUB_RUN_ID:-local}"
scratch=$(mktemp -d)
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf -- "$scratch"; }
trap cleanup EXIT
docker pull "$image"
# Generate synthetic fixtures on the runner, outside the constrained worker.
for shape in 3840x2160 2160x3840; do
  docker run --rm --network none --cpus=2 --memory=1g --pids-limit=64 \
    --mount "type=bind,src=$scratch,dst=/output" --entrypoint ffmpeg "$image" \
    -v error -nostdin -threads 1 -filter_threads 1 -filter_complex_threads 1 \
    -f lavfi -i "testsrc2=size=$shape:rate=30" -f lavfi -i sine=frequency=440 \
    -t 8 -c:v libx264 -threads 2 -preset veryfast -x264-params ref=4:bframes=3 \
    -c:a aac "/output/$shape.mp4"
done
# Retain 96 MiB for the application and 80 MiB for downloaded/temporary data.
# This reproduces the aggregate pressure missed by a tiny FFmpeg-only test.
docker run -d --name "$name" --network none --cpus=0.5 --memory=512m --memory-swap=512m \
  --pids-limit=32 --shm-size=128m --tmpfs /tmp:size=192m,noexec,nosuid,nodev \
  --mount "type=bind,src=$scratch,dst=/output" --entrypoint sleep "$image" 600
mapfile -t encoder_args < <(python3 -c 'import json; print("\n".join(json.load(open("src/routes/reference_transcode.json"))))')
test "${#encoder_args[@]}" -gt 0
docker exec "$name" sh -ec 'dd if=/dev/zero of=/dev/shm/app-reserve bs=1M count=96 status=none; dd if=/dev/zero of=/tmp/source-reserve bs=1M count=80 status=none'
common=(-v error -nostdin -y -threads 1 -max_alloc 67108864 -filter_threads 1 -filter_complex_threads 1 -protocol_whitelist file,pipe)
for shape in 3840x2160 2160x3840; do
  docker exec "$name" cp "/output/$shape.mp4" /tmp/source.mp4
  timeout 180 docker exec "$name" ffmpeg "${common[@]}" -i /tmp/source.mp4 \
    -t 6 -map 0:v:0 -map '0:a:0?' "${encoder_args[@]}" \
    -b:v 8000k -maxrate 8000k -bufsize 16000k -c:a aac -b:a 96k -movflags +faststart /tmp/clip.mp4
  timeout 180 docker exec "$name" ffmpeg "${common[@]}" -i /tmp/source.mp4 \
    -vf 'fps=8,scale=288:162,tile=8x8' -frames:v 1 -threads 1 "/output/sheet-$shape.jpg"
  docker exec "$name" ffprobe -v error -show_entries format=duration:stream=codec_type,width,height -of json /tmp/clip.mp4 > "$scratch/$shape.json"
done
test "$(docker inspect --format '{{.State.OOMKilled}}' "$name")" = false
docker exec "$name" sh -ec 'if [ -r /sys/fs/cgroup/memory.events ]; then cat /sys/fs/cgroup/memory.events; ! grep -Eq "^oom_kill [1-9]" /sys/fs/cgroup/memory.events; elif [ -r /sys/fs/cgroup/memory/memory.failcnt ]; then test "$(cat /sys/fs/cgroup/memory/memory.failcnt)" = 0; fi'
python3 - "$scratch" <<'PY'
import json, sys
from pathlib import Path
root = Path(sys.argv[1])
for shape, dimensions in [('3840x2160', (1920,1080)), ('2160x3840', (1080,1920))]:
    result = json.loads((root / (shape+'.json')).read_text())
    video = next(s for s in result['streams'] if s['codec_type']=='video')
    assert float(result['format']['duration']) <= 6.1
    assert (video['width'],video['height']) == dimensions
    assert any(s['codec_type']=='audio' for s in result['streams'])
    assert (root / ('sheet-'+shape+'.jpg')).stat().st_size > 0
print('PASS: landscape/portrait 4K, audio and storyboards with 176 MiB reserved inside 0.5 CPU / 512 MiB / 32 PID')
PY
