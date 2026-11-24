# ERP v0.3 功能设计（由 2026-11-24 新开 scope 反推）

前提：Custom App「Kuaxixing ERP」已打开 30/31 个 scope（仅 seller.customer_service 待 Apply
审批）。本文把每个新 API 域映射为 ERP 模块；授权分三类：Seller（店铺，已有）、
Creator（达人账号，新增）、平台公开数据。

## 授权基础设施（Phase A）

- 新增 Creator 授权：与店铺授权并列的第二种授权。授权链接格式以 Partner Center
  App 管理页 Authorization 区（Creator 类型）给出的为准；回调复用
  `/auth/tiktok/callback`，state 中编码 kind=seller|creator 以便分流。
- 新表：`creators`（tenant_id, platform_app_id, creator_open_id, username,
  nickname, avatar_url, bound_shop_id_external 可空, status）、
  `creator_tokens`（结构同 shop_tokens）。
- token 刷新 worker 扩展到 creator_tokens（到期前 24h 刷新，失败标记 expired）。
- 达人身份落库后调用 Creator Profile API 补全 username/nickname/avatar。
- 前端：租户导航新增「达人账号」页（授权、列表、状态），与「店铺授权」并列。

## 内容发布（Phase B，creator.video.write，需 Creator 授权）

- 流程：上传视频文件（affiliate_creator 视频文件上传）→ 可选内容预检
  （Create Video Precheck / 查预检结果）→ 发布带货视频/图文（挂商品锚点：
  店铺商品 id + 锚点标题）→ 状态轮询（Get Shoppable Video Status：
  PROCESSING/SUCCESS/FAIL）。
- 新表：`content_posts`（tenant_id, creator_id, kind video|photo, caption,
  product_id_external, anchor_title, media 引用, tiktok_video_id, status,
  precheck_status, raw_payload, error）。
- 发布状态由 worker 轮询回填（复用任务队列，kind=content_status）。
- 页面：「内容发布」（选达人 → 选商品 → 上传 → 标题/锚点 → 发布；发布记录表
  带状态与失败原因）、「达人橱窗」（只读：橱窗商品、绑定店铺商品搜索）。
- 约束：视频文件经 ERP 服务器中转上传（大小上限在实现时按官方文档核对）；
  发布是写操作，UI 需二次确认；失败原因原样展示，不吞错。

## 数据中心（Phase C）

- 店铺分析（data.shop_analytics.public.read，Seller 授权）：店铺/商品/SKU/
  视频表现，按日期范围查询，表格 + 简单条形展示（不引图表库，保持现有风格）。
  页面「数据中心 / 店铺分析」。
- 爆款榜单（data.bestselling.public.read）：热卖商品 / 热卖达人 / 热卖视频 /
  热卖直播榜单，页面「数据中心 / 选品榜单」（选品参考，只读）。
- 直播数据（creator.data.live.read.public，Creator 授权）：直播间表现、
  直播商品表现、流量来源、观众画像，页面「数据中心 / 直播数据」（按达人）。

## 财务与运营增强（Phase D）

- 财务（seller.finance.info，Seller 授权，只读）：账单与交易流水页
  「财务」（按店铺 + 时间范围）。
- 促销写（seller.promotion.write）：在现有促销价读取之上，促销活动可创建/
  停用、活动商品可增删（写操作二次确认，操作写审计日志）。
- 履约写（seller.fulfillment.package.write / seller.delivery.status.write）：
  订单详情内支持包裹拆分/合并、更新配送状态（二次确认 + 审计）。
- 商品删除/恢复（seller.product.delete / seller.global_product.delete）：
  站点商品页行操作（二次确认 + 审计）。
- 预留不做页面：FBT Info、FS Order&Fulfillment、GS Full Service ×3（当前
  US 跨境自发货店铺用不上）、Redeem Info Callback（回调型，后续按需）、
  Global Category Info（发布商品做类目映射时再用）、Product Image
  Translation（低优先，可后挂到商品编辑）。

## 客服工作台（Phase E，seller.customer_service，Apply 通过后）

- 会话列表（按店铺）、消息线程、发送回复、标记已读、会话搜索；
  消息落库审计；租户仅见自己店铺会话，超管可见全部（沿用现有权限模型）。

## 通用规则（沿用 v0.2）

- 所有出站 TikTok 调用写 platform_api_logs（含 trigger_source）；
  写操作一律二次确认并记录审计；租户数据隔离不变；
  新模块默认进租户导航（自己的达人/内容/数据/财务），平台超管侧同步可见。
