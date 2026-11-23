# 跨西行 ERP（chuhaidaren-erp）设计

域名：erp.kuaxixing.com ｜ 技术栈：Rust（axum + sqlx）+ PostgreSQL + React（Vite TS）

## 1. 定位

为跨西行（Kuaxixing）自研的跨境电商 ERP，与 Chrome 插件
[chuhaidaren](https://github.com/aifoxmans/chuhaidaren)（出海达人/跨境帮手）配套：

- 插件负责从货源站（1688、Amazon、Temu 等）采集商品、在表单里编辑；
- 过去插件只能把草稿提交到**店小秘**（打开 dianxiaomi.com 页签、用其站内接口建品）；
- 本 ERP 提供插件接入 API，插件可把同一份 `goodsInfo` 直接提交到本 ERP，
  在 ERP 内生成**草稿产品**，经编辑确认后转为**待发布**，再发布/同步为**站点产品**；
- 店铺侧目前只支持 **TikTok Shop**（Kuaxixing ERP 应用，Service ID 7711180497556752129），
  通过 OAuth 授权 + refresh token 维持店铺授权，商品/订单从 TikTok Shop Open API 同步回 ERP。

## 2. 总体结构

```
chuhaidaren-erp/
  Cargo.toml            # 单 crate 后端（axum）
  src/
    main.rs             # 入口：配置、DB、路由、后台任务
    config.rs           # 环境变量配置
    error.rs            # 统一错误 {code,msg}
    auth.rs             # 租户用户、argon2 密码、JWT、插件 API Key 鉴权
    tiktok.rs           # TikTok Shop Open API 客户端（签名/授权/刷新/商品/订单）
    routes/             # platforms / shops / products / orders / plugin / tenant / sync
    worker.rs           # 后台任务：token 到期刷新、同步任务执行
  migrations/           # sqlx 迁移
  web/                  # React 前端（构建产物由后端静态托管，也可独立部署）
  docker-compose.yml    # postgres + api (+ 前端构建进 api 镜像)
  .env.example
```

## 3. 数据模型（PostgreSQL）

| 表 | 说明 |
|---|---|
| `tenants` | 租户（ slug 唯一、`plugin_api_key_hash` 存插件密钥 sha256、状态） |
| `users` | 租户成员（邮箱+租户内唯一、argon2 密码、role=admin/operator） |
| `platforms` | 平台字典（seed: `tiktok_shop`；预留 temu/amazon/shopee） |
| `platform_apps` | 平台应用（管理员维护：region、app_key、app_secret、service_id、api/auth 基址、redirect_url、scopes） |
| `shops` | 店铺（租户、平台、应用、平台店铺 id、shop_cipher、名称、区域、状态） |
| `shop_tokens` | 店铺令牌（access/refresh token 与到期时间，一店一行，后台自动刷新） |
| `products` | 产品主表（三态 `status`：`draft` 草稿 / `pending_publish` 待发布 / `site_product` 站点产品；来源 `source`：plugin/tiktok_sync/manual；`ext_code` 插件货号幂等键；`raw_payload` 存原始提交 JSON） |
| `product_skus` | SKU（sku_code、属性值数组、图、成本/售价、库存） |
| `orders` | 订单主表（平台订单号唯一于店铺内、状态、金额、买家、下单时间、raw_payload） |
| `order_items` | 订单明细 |
| `sync_jobs` | 同步任务（kind=products/orders/token_refresh，状态、计数、错误） |
| `plugin_submissions` | 插件提交流水（幂等去重、便于排障） |

产品三态流转：
`plugin 提交 / 手工新建 → draft →（确认）pending_publish →（发布到 TikTok 成功 / 从 TikTok 同步回来）site_product`

## 4. TikTok Shop 对接

- 授权链接：`https://services.tiktokshop.com/open/authorize?service_id=<service_id>`
  卖家授权后回调 `GET /auth/tiktok/callback?code=...&state=<tenant_id>:<platform_app_id>`
  （该路径与 Partner Center 里登记的 Redirect URL `https://erp.kuaxixing.com/auth/tiktok/callback` 一致）。
- 换 token：`GET {auth_base}/api/v2/token/get?app_key&app_secret&auth_code&grant_type=authorized_code`
- 刷新：`GET {auth_base}/api/v2/token/refresh?...&grant_type=refresh_token`；
  access token 有效期约 7 天，后台 worker 每小时扫描 24h 内到期令牌自动刷新。
- 已授权店铺：`GET /authorization/202309/shops`（拿 shop_id / shop_cipher / name）。
- 商品同步：`POST /product/202309/products/search`（page 分页，shop_cipher 走 query）。
- 订单同步：`POST /order/202309/orders/search`（按 update_time 增量，本地存 cursor）。
- 发布产品：`POST /product/202309/products`（待发布 → 站点产品；类目/属性以 TikTok 类目为准）。
- 签名：除 token 接口外，请求按 TikTok Shop 规范 HMAC-SHA256 签名
  （secret 拼 path + 排序后 query（不含 sign/access_token）+ body 再 HMAC）。
- 基址按区域配置在 `platform_apps`：全球 `https://open-api.tiktokglobalshop.com` /
  `https://auth.tiktok-shops.com`；美国站用对应的 us 基址，建应用时填。

> 前置条件：Partner Center 里的 Kuaxixing ERP 应用需先 Publish，卖家授权链接才会生效；
> App Secret 只通过环境变量/后台录入，不进仓库。

## 5. 插件接入契约（与店小秘并列的新通道）

插件侧新增 `toPlat = "KuaxixingErp"`：

```
POST /api/plugin/v1/products
Header: X-Tenant-Api-Key: <租户插件密钥，在 ERP「租户」页生成/轮换>
Body:   插件的 goodsInfo 原样 JSON（enName/name/description/descHtml/currency/
        priceBuy/priceCost/stock/尺寸重量/mainImgUrl/sliderImgUrls/materialImgUrl/
        videoUrl/skuVariant/skuArr/extCode/fromPlat/cateCode/cateName/brand/
        tiktokPop{cates,attrs}）+ targetShopId（ERP 店铺 id，可空）
Resp:   {code:0, msg:"ok", data:{erpProductId, status:"draft"}}
```

- 幂等：同租户同 `extCode` 重复提交更新原草稿，不重复建品（`plugin_submissions` 记录每次提交）。
- 店铺列表：`GET /api/plugin/v1/shops` 返回租户已授权店铺，供插件选目标店铺
  （映射成店小秘店铺列表相同结构在插件侧完成）。

## 6. 鉴权

- 后台：JWT（登录/注册租户），所有 `/api/**`（除 auth 与 tiktok callback）需 Bearer。
- 插件：`X-Tenant-Api-Key`，只存 sha256 哈希，租户页可轮换（明文只显示一次）。
- 多租户隔离：所有业务表带 `tenant_id`，查询强制按当前租户过滤。

## 7. 部署

`docker compose up -d` 起 PostgreSQL + API（API 托管 web 构建产物），
域名 erp.kuaxixing.com 反代到 API 8080 并配 HTTPS（TikTok 回调与插件调用都要求 https）。
