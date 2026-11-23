# 部署说明（erp.kuaxixing.com）

流程与跨西行其他生产服务一致：**push 到 main → GitHub Actions 构建镜像推 GHCR →
SSH 到服务器 → 服务器拉新镜像 `docker compose up -d` → 健康检查**。
服务器上只常驻两个文件：`docker-compose.yml`（由仓库 `docker-compose.prod.yml`
在每次部署时 scp 同步）和 `.env`（只在服务器上维护，永不进仓库）。

## 1. 服务器初始化（root 跑一次）

```bash
sudo bash deploy/setup-server.sh
```

创建部署用户 `erpdeploy`（docker 组、仅密钥登录）、授权 Muse 的公钥、
建 `/data/docker/chuhaidaren-erp`、检查/安装 Docker。脚本末尾会打印后续步骤。

## 2. GitHub Actions 部署密钥（在服务器上生成，私钥只进 GitHub Secret）

```bash
sudo -u erpdeploy ssh-keygen -t ed25519 -f /home/erpdeploy/.ssh/github_actions -N ''
sudo -u erpdeploy bash -c 'cat /home/erpdeploy/.ssh/github_actions.pub >> /home/erpdeploy/.ssh/authorized_keys'
sudo cat /home/erpdeploy/.ssh/github_actions   # 复制到 GitHub Secret DEPLOY_SSH_KEY 后建议删除服务器上的这份私钥
ssh-keyscan -p <SSH端口> <服务器地址>            # 输出填 GitHub Secret DEPLOY_KNOWN_HOSTS
```

## 3. GitHub Secrets（仓库 Settings → Secrets → Actions，或 environment: production）

| Secret | 值 |
|---|---|
| `DEPLOY_HOST` | 服务器 IP/域名 |
| `DEPLOY_PORT` | SSH 端口 |
| `DEPLOY_USER` | `erpdeploy` |
| `DEPLOY_PATH` | `/data/docker/chuhaidaren-erp` |
| `DEPLOY_SSH_KEY` | 第 2 步生成的私钥全文 |
| `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan` 的输出 |

GHCR 拉取不需要额外 Secret：workflow 每次部署用当次 `GITHUB_TOKEN` 在服务器上
`docker login ghcr.io` 后再 pull（镜像按 commit SHA 打 tag，同时更新 latest）。

## 4. 服务器 .env（/data/docker/chuhaidaren-erp/.env，首次由 Muse SSH 搭建时生成骨架）

```ini
POSTGRES_PASSWORD=<随机长密码>
JWT_SECRET=<随机长字符串>
TIKTOK_APP_KEY=6m09f6t09j5n3
TIKTOK_APP_SECRET=<Partner Center 的 App Secret，只填服务器上>
TIKTOK_SERVICE_ID=7711180497556752129
```

## 5. 反向代理

api 只监听 `127.0.0.1:8080`，域名 erp.kuaxixing.com 需由 Nginx/Caddy 反代到
`127.0.0.1:8080` 并配 HTTPS（TikTok 授权回调与插件调用都要求 https）。
健康检查：`GET http://127.0.0.1:8080/health`。

## 6. 手动部署某个已有镜像

Actions 页手动运行 workflow，在 `deploy_existing_ghcr_sha` 填完整 commit SHA
即可只部署不构建。
