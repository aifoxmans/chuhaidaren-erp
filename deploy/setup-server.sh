#!/usr/bin/env bash
# Run ONCE on the production server as root (or via sudo) to prepare it for
# chuhaidaren-erp deployments:
#   - creates the deploy user "erpdeploy" (docker group, key-only SSH)
#   - authorizes Muse's public key for the initial setup session
#   - creates /data/docker/chuhaidaren-erp (deploy target directory)
#   - checks Docker Engine + Compose plugin are present
#
# Usage:  sudo bash setup-server.sh
set -euo pipefail

DEPLOY_USER="erpdeploy"
DEPLOY_PATH="/data/docker/chuhaidaren-erp"
CLAUDE_PUBKEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOn9nNpPRIDjtUROCvksXcs4zbDh8rQlfJxL0WKYTat6 hatch"

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run as root (sudo bash setup-server.sh)" >&2
  exit 1
fi

# --- deploy user -------------------------------------------------------------
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$DEPLOY_USER"
  echo "created user $DEPLOY_USER"
fi
# password login stays disabled for this user (key-only); unlock key auth:
passwd -d "$DEPLOY_USER" >/dev/null 2>&1 || true

# --- docker ------------------------------------------------------------------
if ! command -v docker >/dev/null 2>&1; then
  echo "Docker not found. Installing Docker Engine..."
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker 2>/dev/null || service docker start || true
if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose plugin missing; please install docker-compose-plugin" >&2
  exit 1
fi
usermod -aG docker "$DEPLOY_USER"

# --- ssh authorized keys ------------------------------------------------------
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh"
touch "/home/$DEPLOY_USER/.ssh/authorized_keys"
grep -qxF "$CLAUDE_PUBKEY" "/home/$DEPLOY_USER/.ssh/authorized_keys" \
  || echo "$CLAUDE_PUBKEY" >> "/home/$DEPLOY_USER/.ssh/authorized_keys"
chown "$DEPLOY_USER:$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh/authorized_keys"
chmod 600 "/home/$DEPLOY_USER/.ssh/authorized_keys"

# --- deploy directory ---------------------------------------------------------
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$DEPLOY_PATH"

echo
echo "=== setup done ==="
echo "deploy user : $DEPLOY_USER (groups: $(id -nG "$DEPLOY_USER"))"
echo "deploy path : $DEPLOY_PATH"
echo "docker      : $(docker --version)"
echo "compose     : $(docker compose version | head -1)"
echo
echo "Next steps:"
echo "1) Tell Muse: the server host/IP and SSH port. Muse will SSH in as"
echo "   $DEPLOY_USER to place docker-compose.prod.yml and .env and do a first run."
echo "2) Generate the GitHub Actions deploy key (run as $DEPLOY_USER, keep the"
echo "   private key for the DEPLOY_SSH_KEY GitHub secret, do NOT share it in chat):"
echo "     sudo -u $DEPLOY_USER ssh-keygen -t ed25519 -f /home/$DEPLOY_USER/.ssh/github_actions -N ''"
echo "     sudo -u $DEPLOY_USER bash -c 'cat /home/$DEPLOY_USER/.ssh/github_actions.pub >> /home/$DEPLOY_USER/.ssh/authorized_keys'"
echo "     sudo cat /home/$DEPLOY_USER/.ssh/github_actions   # copy into GitHub secret DEPLOY_SSH_KEY"
echo "3) Host fingerprint for the DEPLOY_KNOWN_HOSTS GitHub secret:"
echo "     ssh-keyscan -p <SSH_PORT> <SERVER_HOST>"
