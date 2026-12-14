# 部署说明（erp.kuaxixing.com）

流程与跨西行其他生产服务一致：**push 到 main → GitHub Actions 构建镜像（推 GHCR
留档 + 同步推腾讯云 TCR）→ SSH 到服务器 → 服务器从 TCR 拉新镜像
`docker compose up -d` → 健康检查**。国内服务器直拉 GHCR 极慢（实测几 KB/s，
Run #3 因此超时失败），所以部署走 TCR 中转，tag 形如
`<TCR>/<namespace>/<repository>:chuhaidaren-erp-<commit SHA>`。
服务器上只常驻两个文件：`docker-compose.yml`（由仓库 `docker-compose.prod.yml`
在每次部署时 scp 同步）和 `.env`（只在服务器上维护，永不进仓库）。

Postgres 镜像使用阿里云深圳镜像 `registry.cn-shenzhen.aliyuncs.com/epur_tools/postgres:16`。

## 素材处理暂停与资源保护

素材处理默认暂停（`REFERENCE_PROCESSING_ENABLED=false`）。业务 API 不再执行视频任务；
已有任务和已完成素材保留，暂停期间拒绝新增/重试处理。API 容器限制为 1 CPU、768 MiB 内存、128 个进程，禁用容器 swap。

视频处理使用独立的 `--reference-worker` 进程和 Compose `reference-processing` profile：
单任务、0.5 CPU、512 MiB 内存、32 个进程、192 MiB 临时空间，无自动重启。
输入解码、滤镜、输出编码均单线程；单次媒体命令最多运行 180 秒，原片不超过 10 分钟、4K。
中断的任务在租约到期后失败，必须手动重试，不会自动重跑。

事故恢复时保持该 profile 关闭、处理开关为 false。需在 CI 完成隔离与资源验证，
并检查主机剩余资源后再单独启用；不要仅修改开关便恢复排队任务。
`production-docker.yml` 的 `build_only=true` 仅在 runner 构建并发布镜像，不连接生产服务器。
紧急停服可运行 `emergency-stop.yml`，它只停止 ERP 容器并关闭自动重启，保留数据库。

启用/停用独立 worker：手动运行 `production-docker.yml`，设置 `reference_processing=enable` 或 `disable`。
该模式沿用当前已部署的不可变镜像，不触发应用构建或生产下载。启用前在 CI runner 中以
0.5 CPU、512 MiB、32 PID 验证 4K 解码、转码和 64 帧分镜。线上只备份并修改 `.env` 的
`REFERENCE_PROCESSING_ENABLED` 与 `COMPOSE_PROFILES`，保留其他配置；启动前核验实际容器限额，
失败时恢复原配置与业务 API。既有失败任务不会自动重试。

原片下载断流时，在同一任务内最多自动重试 3 次，下载总时限 6 分钟。
续传要求同一 URL、相同强 ETag、匹配的 Content-Range 与文件长度；源文件变化或源站忽略 Range 时重新下载。
每次请求和重定向继续执行公开 HTTPS 地址校验与 DNS 固定，不自动加入代理或转发凭据。
401/403 等访问拒绝不会反复重试。部署发现有效租约内仍有素材任务时，会在更换容器前退出。

## 1. 服务器初始化（root 跑一次）

```bash
sudo bash deploy/setup-server.sh
```

创建部署用户 `erpdeploy`（docker 组、仅密钥登录）、授权 Muse 的公钥、
建 `/data/docker/chuhaidaren-erp`、检查/安装 Docker。脚本末尾会打印后续步骤。

## 2. GitHub Actions 部署密钥

Actions 专用密钥由 Muse 生成：公钥加入服务器
`/home/erpdeploy/.ssh/authorized_keys`，私钥只存 GitHub Secret
`DEPLOY_SSH_KEY`。`DEPLOY_KNOWN_HOSTS` 为服务器
`ssh-keyscan -p <SSH端口> <服务器地址>` 的输出。

## 3. GitHub Secrets（仓库 Settings → Secrets → Actions）

| Secret | 值 |
|---|---|
| `DEPLOY_HOST` | 服务器 IP/域名 |
| `DEPLOY_PORT` | SSH 端口 |
| `DEPLOY_USER` | `erpdeploy` |
| `DEPLOY_PATH` | `/data/docker/chuhaidaren-erp` |
| `DEPLOY_SSH_KEY` | Actions 私钥全文 |
| `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan` 的输出 |
| `TCR_REGISTRY` | 腾讯云镜像仓库域名（如 `ccr.ccs.tencentyun.com`） |
| `TCR_NAMESPACE` | TCR 命名空间 |
| `TCR_REPOSITORY` | TCR 仓库名（可与其它应用共用，靠 tag 前缀区分） |
| `TCR_USERNAME` | TCR 登录用户名 |
| `TCR_PASSWORD` | TCR 登录密码 |

服务器拉取不需要预先登录：workflow 每次部署用 `TCR_USERNAME/TCR_PASSWORD`
在服务器上 `docker login <TCR_REGISTRY>` 后再 pull。

## 4. 服务器 .env（/data/docker/chuhaidaren-erp/.env，只在服务器上维护）

```ini
POSTGRES_PASSWORD=<随机长密码>
JWT_SECRET=<随机长字符串>
TIKTOK_APP_KEY=6m09f6t09j5n3
TIKTOK_APP_SECRET=<Partner Center 的 App Secret，只填服务器上>
TIKTOK_SERVICE_ID=7711180497556752129
```

## 5. 反向代理

api 只监听 `127.0.0.1:8999`（容器内 8080），域名 erp.kuaxixing.com 由 Nginx
反代到 `127.0.0.1:8999` 并配 HTTPS（证书用 acme.sh 签发并自动续期；
TikTok 授权回调与插件调用都要求 https）。
健康检查：`GET http://127.0.0.1:8999/health`。

## 6. 手动部署某个已有镜像

Actions 页手动运行 workflow，在 `deploy_existing_sha` 填完整 commit SHA
即可只部署不构建（部署 TCR 里已有的 `chuhaidaren-erp-<SHA>` tag）。

## 7. TikTok 账号持有人授权

平台管理员可在「平台管理」填写 Business 应用 ID、密钥和账号持有人授权网址。首次部署也支持仓库 Secret `TIKTOK_BUSINESS_APP_CONFIG`，其 JSON 字段为 `app_id`、`secret`、`authorize_url`。工作流通过 SSH 标准输入初始化数据库中缺失的配置。后续密钥轮换从平台管理保存。

在开发者后台登记 `https://erp.kuaxixing.com/auth/tiktok-business/callback/`，保留结尾斜线。各租户在「内容运营 → 账号管理」发起连接，在同一浏览器登录目标 TikTok 账号并确认授权。Shop 达人和广告主授权分别使用各自的凭据。

TikTok Business API 默认通过 `http://host.docker.internal:10809` 连接。Compose 将该主机名映射到部署节点的 Docker 网关，生产环境也兼容旧地址 `erp-egress`。宿主机代理需接受来自 ERP 容器的连接。可用 `TIKTOK_BUSINESS_PROXY_URL` 覆盖部署默认值，显式设置为空字符串可启用直连。在容器外运行 ERP 时，请按本机网络设置此变量。

平台管理员可在「平台配置 → TikTok Business 开发者应用 → Business API 出站代理」选择部署默认、指定代理或直连。测试连接通过所选线路请求 TikTok 固定端点，保存后对各租户后续授权、续期和内容请求生效。指定代理的认证信息加密存储，页面仅回显主机与端口。

「平台配置 → 平台应用」支持新增、编辑及停用多套 TikTok Shop 和 Business 应用。部署凭据仅用于首次初始化。编辑时密钥留空会沿用已保存的值。应用可单独指定出站代理，Business 应用默认继承上方全局 Business 线路。

TikTok Shop 可限制租户及店铺。为尚未接入的自定义店铺预填所属租户和外部店铺 ID，授权回调会按 TikTok 返回的店铺逐一匹配。设置店铺白名单的应用仅用于卖家授权。Business 应用按租户限制，运营账号在连接时选择应用。白名单为空时对全部租户开放，停用应用会停止后续授权和业务调用。

### S3 Center 素材存储

在「平台配置 → S3 Center 素材存储」填入控制 API、逻辑 Bucket、已授权前缀及 ERP 专用 Token。「测试读写并清理」会上传小文件、回读校验并删除。正式上传需要 `uploads:write` 和 `objects:read`，测试清理还需 `objects:delete`。权限限定在 ERP 使用的 Bucket 和对象前缀。也可通过服务端环境变量 `S3_CENTER_API_BASE`、`S3_CENTER_BUCKET`、`S3_CENTER_PREFIX` 和 `S3_CENTER_TOKEN` 初始化配置。平台保存的设置优先。

文件通过 ERP 内存转传至上游预签名地址，数据库只为新上传保存对象索引和校验信息。预览及发布时重新申请 GET 授权。配置生效后后台逐条迁移已有视频和参考素材，通过回读及 SHA-256 校验后才清除旧字节。更改 Bucket、前缀或 Token 时，请保留历史对象的读取权限，并在 S3 Center 设置适合运营周期的对象保留期限。

排查授权回调时运行 `docker exec chuhaidaren-erp /app/chuhaidaren-erp --check-business-egress`。该命令使用全局已保存线路向令牌接口发送无凭据的 GET。预期 HTTP 405 表示已通过 TLS 访问仅支持 POST 的官方接口。追加 `--deployment-default` 可单独验证部署默认线路。
