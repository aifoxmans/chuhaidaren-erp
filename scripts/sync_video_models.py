"""Print the normalized upstream video catalog as JSON using the ERP runtime parser.
Usage: python scripts/sync_video_models.py https://api.aiid.edu.kg
Set VIDEO_CATALOG_API_KEY to restrict results to that key's authorized models.
Set ERP_BINARY to use an existing executable instead of Cargo on a development machine.
"""
import os
from pathlib import Path
import subprocess
import sys

if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    command = [os.environ["ERP_BINARY"]] if os.environ.get("ERP_BINARY") else ["cargo", "run", "--quiet", "--locked", "--"]
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    sys.exit(subprocess.call([*command, "--sync-video-models", sys.argv[1]], cwd=root))
