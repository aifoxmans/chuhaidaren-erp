# ERP v0.4 设计：AI 商品优化板块（站点商品 AI 优化 / 裂变 / 数据建议）

状态：需求已与 Elon 对齐（2026-11-24），按期落地。
前置：v0.3 已上线（达人授权、内容发布、数据中心、财务、运营写操作、客服工作台）；
App scope 31/31 Active，含 Product Optimization（seller.product.optimize）、
Product Modify、TikTok Shop Analytics、Bestsellers。

## 0. 已拍板决策（2026-11-24）

1. **AI 网关**：Elon 已有账号与 API Key，对接 https://docs.aiid.edu.kg 的
   OverseasAPI 网关（Bearer Key）。默认模型（设置页可改）：
   - 文案：`gemini-3-flash-preview`，端点 `POST /v1/chat/completions`（同步）；
   - 图片：`gpt-image-2`，异步端点 `POST /v1/responses`，结果轮询 `GET /v1/responses/{id}`；
   - 视频：`doubao-seedance-2-0-fast-260128`，异步端点 `POST /v1/videos`，
     结果轮询 `GET /v1/videos/{task_id}`。
   异步任务状态枚举：queued / running / in_progress / succeeded / completed / failed。
2. **回写纪律**：所有 AI 产出必须人工确认后才回写 TikTok，无自动回写。
3. **裂变**：同店裂变、少量；**暂不做库存同步**（母本与裂变品库存各自独立，
   由运营人工把握总量；设计上预留库存池字段，二期再议）。
4. **商品视频**：走 AI 网关（Seedance），不走 CapCut 链路。
5. **优化范围**：站点商品与草稿商品都支持。
   - 站点商品：官方 API（Listing 质量诊断、SEO 推荐词、官方推荐标题/描述、
     图片优化）+ 本系统 AI 双路融合；
   - 草稿商品：仅依赖本系统 AI 模块与 AI 网关。
   - 提交前必须提供**前后对比**界面，且对比稿可人工编辑调整后再提交。
6. **风格档案**：两种来源都支持——系统分析店铺爆款自动提炼 + 人工定义品牌规范，
   可叠加（人工规范优先）。

## 1. 模块划分

### 1.1 AI 设置（租户级）
- 字段：gateway_base_url、api_key（加密存储，接口只回掩码）、
  text_model / image_model / video_model、请求超时、月度预算（费用告警阈值）。
- 连通性测试按钮（用文案模型发一条最小请求验 Key）。
- AI 调用与任务全量留痕：ai_tasks（类型/模型/状态/网关 task_id/耗时/错误）、
  用量按月聚合展示（次数、失败率；网关若回传费用则记费用）。

### 1.2 AI 网关层（后端统一封装）
- `chat_completions(prompt…) -> text`（同步）；
- `submit_image(...) -> task_id` / `submit_video(...) -> task_id`（异步）；
- worker 每 30s 轮询未完成任务，回填结果 URL / 失败原因（复用现有 worker 节奏）；
- 429/5xx 指数退避重试上限 3 次；task_id 持久化，进程重启可续查。

### 1.3 商品优化（核心闭环）
入口：站点商品列表行内「AI 优化」+ 草稿列表行内「AI 优化」。
流程：
1. 拉取现状：站点商品读官方诊断 + SEO 词 + 官方推荐（best-effort，失败不阻塞）；
   草稿商品读本地数据。
2. AI 生成优化稿：标题（植入热词/季节词/场景词，给出词来源标注）、
   详情文案（场景/功能/功效/人群/视觉卖点结构化）、（二期）主图组、详情图、视频脚本。
3. **前后对比页**：逐字段左右对比，AI 稿可编辑；敏感词自检（功效/医疗等高危词）标红提示。
4. 人工确认 → 回写：
   - 站点商品：走 Edit / Partial Edit Product 回写标题、描述、图片；
   - 草稿商品：更新本地草稿数据。
5. 版本留痕：optimization_records 存优化前快照、提交稿、操作者、时间；
   支持一键回滚（站点商品再次回写旧值，草稿恢复快照）。

### 1.4 风格档案（二期）
- shop_style_profiles：按店铺一份；字段含色调、构图偏好、字体、模特风格、
  必含元素、禁用元素、参考爆款商品 id 列表、人工规范文本。
- 自动提炼：取店铺销量 Top N 商品的标题词频与主图（多模态由文案模型以图输入分析，
  网关 chat 端点传图），生成初稿 → 人工修订生效。
- 所有图片/视频生成任务自动注入风格档案。

### 1.5 图片与视频生成（二/三期）
- 图片：主图优化（换背景/场景重构）、场景图、详情图（卖点排版由前端合成或图模直出，
  落地时按 gpt-image-2 实际能力定）、白底图可先用官方 Optimized Images。
- 视频：以商品图+卖点生成 5–15s 商品视频（Seedance 异步），
  完成后可一键去内容发布（达人带货）或存入商品素材。
- 产出先入素材库（ai_assets），确认后才挂商品。

### 1.6 商品裂变（四期）
- 母本 → 裂变草稿：复制结构（类目/属性/SKU/价格/运费），
  强制走 AI 差异化：新标题（词根重合率上限）、新主图场景、新卖点结构。
- 相似度自检拦截：标题词重合率、主图感知哈希与母本及同店在售品比对，超标不许提交。
- 库存：本期独立库存、人工把握（决策 3）；数据模型预留 source_product_id 与
  stock_pool_id 字段。
- 裂变品走现有草稿 → 备齐 tiktok_create → 发布链路。

### 1.7 数据建议引擎（五期）
- 输入：已集成的店铺/商品/视频表现 + 爆款榜单（同行热销标题词、价格带、类目趋势）。
- 规则 + AI 混合产出建议卡：对象商品、问题判断、建议动作（优化/裂变/调价提示）、
  一键进入对应流程。示例规则：曝光高转化低 → 主图问题；热词上升且本店未覆盖 → 标题植入/裂变试水。
- 建议只提示，不自动执行（决策 2）。

### 1.8 模板库（五期，skill 化）
- ai_templates：名称、适用类目、任务类型（标题/主图/详情/视频）、
  提示词模板（支持 {{商品名}} 等变量）、默认模型与参数、风格档案绑定、版本。
- 内置模板先行（季节词标题、场景主图、卖点详情），用户可另存为自有模板。

## 2. 数据模型（新增表，随期落地）
- ai_settings（tenant_id PK, base_url, api_key_enc, text_model, image_model,
  video_model, budget_monthly, updated_at）— 一期；
- ai_tasks（id, tenant_id, kind, model, gateway_task_id, status, input_ref,
  result_url, error, created_at, updated_at）— 一期；
- optimization_records（id, tenant_id, product_id, scope(site/draft), before_json,
  after_json, status(draft/confirmed/applied/rolled_back), created_by, timestamps）— 一期；
- shop_style_profiles、ai_assets、ai_templates — 后续期。

## 3. 风险与纪律（已对齐）
- 重复铺货红线：裂变必须实质差异化 + 相似度拦截（见 1.6）。
- 功效宣称敏感词自检；AI 素材版权/肖像风险在模板中注明来源要求。
- 全部回写留痕可回滚；AI 费用按月统计、超预算告警。
- 官方诊断/推荐为 best-effort 输入，网关或官方任一失败都不阻塞另一路。

## 4. 分期
- **一期**：AI 设置 + 网关层 + 文案优化闭环（标题/详情、前后对比、确认回写、回滚），
  站点商品融合官方诊断/SEO/推荐。
- 二期：风格档案 + 图片（主图/场景/详情图）。
- 三期：商品视频。
- 四期：裂变（含相似度拦截）。
- 五期：数据建议引擎 + 模板库。
