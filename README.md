# 跨西行 ERP（chuhaidaren-erp）

erp.kuaxixing.com 后台系统：多租户跨境电商 ERP，与出海达人插件
[chuhaidaren](https://github.com/aifoxmans/chuhaidaren) 配套。

- **技术栈**：Rust（axum + sqlx）+ PostgreSQL + React（Vite + TypeScript）
- **潜力热榜**：[内容发现、创作与效果复盘](docs/potential-content.md)
- **设计文档**：[docs/DESIGN.md](docs/DESIGN.md)

## 核心功能

- **平台管理**：平台字典与平台应用（TikTok Shop 应用：app_key / service_id / 区域基址）
- **租户**：租户注册/登录（JWT）、成员、插件 API Key（生成/轮换）
- **店铺授权与 refresh**：目前仅 TikTok Shop —— OAuth 授权回调
  `/auth/tiktok/callback`（与 Partner Center 登记的 Redirect URL 一致）、
  access/refresh token 落库、后台每小时自动刷新 24h 内到期的 token
- **商品列表与同步**：三态 —— 草稿产品 `draft` / 待发布 `pending_publish` / 站点产品 `site_product`；
  插件提交生成草稿，TikTok 同步回来的为站点产品
- **插件提交草稿**：插件原只支持提交到店小秘，现新增通道提交到本 ERP：
  `POST /api/plugin/v1/products`（头 `X-Tenant-Api-Key`），接收插件 `goodsInfo` 原样 JSON，
  按 `extCode` 幂等建草稿；`GET /api/plugin/v1/shops` 供插件选店铺
- **订单列表与同步**：TikTok 订单增量同步（按 update_time）、列表与明细

## 本地运行

```bash
cp .env.example .env   # 填 JWT_SECRET、TIKTOK_APP_SECRET
docker compose up -d postgres
cargo run              # 后端 http://localhost:8080（自动跑 migrations）
cd web && npm install && npm run dev   # 前端开发服（/api 代理到 8080）
```

整栈：`docker compose up -d`（API 托管前端构建产物）。

## TikTok Shop 前置条件

1. Partner Center 的 Kuaxixing ERP 应用先 **Publish**，授权链接才生效；
2. `.env` 填 `TIKTOK_APP_SECRET`（只放服务器环境变量，不进仓库）；
3. 卖家在 ERP「店铺授权」页点授权，跳 TikTok 完成授权后回到店铺列表即完成绑定。

## 测试

```bash
cargo test   # TikTok 签名向量等单元测试
```
