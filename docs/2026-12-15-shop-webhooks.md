# 商品和订单状态及时同步

旧流程虽然接收 webhook，但每次通知都排入整店同步；入队即显示“已处理”，拉取失败没有事件重试。订单增量查询把更新时间传成 `create_time_from`，详情请求也没有采用官方 `GET /order/202309/orders?ids=…` 路径。

本次改动：

- 验证原始字节的 HMAC，按应用与店铺匹配租户；事务持久化事件和定向任务后才返回成功。通知 ID 去重，无 ID 时使用规范化内容摘要。无效签名返回 401，入库失败返回 500。
- 独立后台通道每秒领取一条任务，只 GET 该商品或订单的最新详情；单次上限 90 秒、最多 5 次，按 10/30/120/600 秒退避。重启后回收超时任务。未知或无法映射事件保留待核对，不触发整店扫描。
- 商品／订单与子项原子更新，按实体加事务锁；上游更新时间和请求开始时间共同防止旧响应覆盖。平台详情尚未追上通知的更新时间时等待重试。
- 订单兜底按 `update_time_ge` 和 `update_time` 排序，以完整同步开始时间作为检查点，回看 10 分钟。单个 webhook 不推进整店检查点。全店任务有 15 分钟上限，超时不推进游标。
- 每分钟检查一个已授权店铺的订阅，每店最多每小时一次；补齐订单状态、地址、取消、退货和商品状态、信息、创建、分类、审核通知。现有其他回调不覆盖，显示“回调待核对”。权限或请求失败显示“订阅异常”。公开地址来自 `PUBLIC_BASE_URL`，入口 `/webhooks/tiktok`。
- 店铺页显示订阅状态，事件页显示真实处理状态和重试信息；商品、订单列表在空闲可见时每 15 秒刷新本地数据，编辑期间暂停。

构建和测试只在 GitHub Actions runner 执行。数据库迁移仅新增字段和索引，修正历史“已处理”标志，不删除商品、订单或通知记录。SQLx 会校验迁移清单，不能直接回退到不含 0038 的旧镜像；回滚产物应由 runner 用上一版应用代码加 0038 迁移构建，保留新增字段、任务和原始事件，不删除迁移记录。

CI 使用本地模拟上游与隔离 PostgreSQL 验证签名、重复投递、租户隔离、旧响应、失败重试、入队失败回滚、订阅冲突保留和增量参数。`shop-sync-diagnostics.yml` 只读检查生产聚合状态，不输出订单资料、密钥或完整回调链接。

官方依据：[Webhook 概览与签名](https://partner.tiktokshop.com/docv2/page/64f1997e93f5dc028e357341)、[订单增量查询](https://partner.tiktokshop.com/docv2/page/get-order-list-202309)、[订单详情路径](https://partner.tiktokshop.com/docv2/page/delivery-instructions-now-available-in-orders-api)、[商品生命周期与通知](https://partner.tiktokshop.com/docv2/page/solution-guidance-product-api)。

## 验证记录

- [生产只读检查](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49390408590)：1 个有效授权店铺；近 48 小时没有 webhook；商品任务从 2026-11-23、订单任务从 2026-12-03（UTC）起遗留 running，阻塞后续定时入队。周期配置仍为订单 15 分钟、商品 60 分钟。
- [最终 CI](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49390735871)：65 项 Rust 测试、13 项前端测试、数据库流程与浏览器状态刷新检查全部通过，包含遗留全店任务回收的回归检查。
- [修复镜像](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49390062703)：`c3575119b6ddeb234d420df113302555357ce109`，已构建并通过资源限制验证。最终测试提交 `98bb626` 与此镜像的应用源码、迁移、依赖和 Dockerfile 完全一致，差异仅为 runner 依赖设置与补充测试。
- [回滚镜像](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49388495809)：`8651c543faa665b187a54e20e6118336854db442`，使用之前应用代码及完全相同的 0038 迁移，已在 runner 构建验证。
- [正式部署](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49392033956)成功：生产仅载入预构建镜像。直连与既有代理均已测速，直连在 180 秒上限后切换代理续传，产物 SHA256 和镜像身份验证通过；API 与独立参考素材 worker 健康，资源限制保持原值。
- [上线验收](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49394150012)：唯一授权店铺订阅状态 ready，9 类事件 PUT 配置全部返回成功；旧 running 任务已回收，无 pending/running 同步任务；商品与订单各完成一轮 scheduled 同步，199/199 件商品详情成功刷新，公网 `/health` 返回 200。此时还没有新的真实业务通知，真实 webhook 投递需由下一次上游变更触发，不能将模拟验签与重试测试等同于真实回调验收。
