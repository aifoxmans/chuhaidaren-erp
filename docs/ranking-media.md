# 热榜图片与达人头像排查

## 数据来源

- 热卖商品使用畅销分析返回的 `product_image`。图片保留原始 HTTPS 地址及签名，前端不发送 Referer。
- 视频、达人和直播榜单可能只返回标识、名称与指标，不包含封面或头像。头像由独立的达人市场接口查询；不能用商品图代替达人头像，也不能把头像标成视频封面。
- 查询收到 TikTok `105005` 后停止当前批次的后续头像请求，切换榜单复用同一店铺的能力结果；「刷新」可重新检查。榜单仍可使用。该状态说明接口访问权限不足，不代表图片 CDN 故障。

## 后台没有达人市场权限选项

`seller.creator_marketplace.read` 是接口文档列出的必要权限，并非所有应用都能勾选。可用范围受服务类别、目标市场和应用类型影响。

1. 核对当前应用的服务类别、市场、Public / Custom 类型，以及 Manage API 实际列出的权限。
2. 权限未列出时，先按官方能力说明确认当前应用是否适用。不要循环重新授权店铺；重新授权不会给应用增加不可用的权限。
3. 只有应用已获相应能力、而店铺 token 尚未授予时，才重新授权并核对 `granted_scopes`。
4. 若需要另建适用类别的应用，先规划独立的凭据与授权；不要直接替换现有 ERP 应用，影响商品、订单等已有授权。

目前应用配置未保存 Partner Center 的服务类别，不能单凭 `105005` 推断具体类别限制或承诺开通结果。

## 展示边界与验证

视频详情提供按平台视频 ID 生成的官方播放器入口。达人和直播详情仅使用真实用户名生成主页链接，显示昵称不用于猜测账号。外部入口依赖用户网络和内容公开状态，不等于已取得头像。

验收时分别记录真实图片加载数、头像接口状态和页面截图。隔离测试中的图片夹具只验证渲染逻辑，不能作为线上头像恢复的证据。

## 官方参考

- [应用类别与 API 能力说明](https://partner.tiktokshop.com/docv2/page/hulvi36o)
- [Affiliate API 接入说明](https://partner.tiktokshop.com/docv2/page/affiliate-integration)
- [达人市场搜索接口](https://partner.tiktokshop.com/docv2/page/search-creators-in-creator-marketplace-202608)
- [TikTok 官方播放器](https://developers.tiktok.com/docs/en/embed-player)
