# 2026-12-14 素材处理事故记录

用户报告执行后台素材任务后主机失联。公网 HTTP 连接超时，CI SSH 在 banner exchange 阶段超时，首次紧急停服未执行。用户通过云控制台重启主机后，11:42（Asia/Taipei）成功停止 ERP 容器并关闭自动重启，数据库保留。

已确认的事实：

- 主机约 3.6 GiB 内存，无 swap；重启后的磁盘使用率 36%。
- 数据库保留 1 个停在 transcode 阶段的任务、2 个成功任务。
- 原实现将 2 个素材 worker 放在 API 容器中，容器没有 CPU/内存/PID 硬限制；FFmpeg 仅限制输出编码线程，未限制输入解码和滤镜线程。
- 控制台截图出现 `nf_conntrack_mptcp: Unable to register mptcp extension`，之后出现虚拟键盘未知按键日志。这些截图不是 OOM 证据。可访问的持久日志未提供明确的重启前 OOM 记录，根因尚未完整确认。
- 尝试缓存的 fe2e08d 版本恢复失败，因其不包含已应用的 migration 36；未修改或删除数据库迁移记录来强制降级。

保护版本 d84a6d57e3e825d9c863ed7850113afa4485ee38：

- API 不再启动视频 worker，默认 `REFERENCE_PROCESSING_ENABLED=false`，拒绝新增/重试处理，界面显示暂停并保留记录。
- API 限制 1 CPU、768 MiB、128 PID，禁止额外 swap；日志轮转。
- 独立 reference-worker 使用显式 profile，默认不启动；单任务，0.5 CPU、512 MiB、32 PID、192 MiB 临时空间，无自动重启。
- 解码/滤镜/编码单线程，单次命令 180 秒超时；输入限制 10 分钟与 4K。中断租约失效后标记失败，必须手动重试。
- CI 通过 45 个 Rust 测试、13 个前端测试、实际 FFmpeg 与 S3 测试，以及 API 不执行视频任务、worker 暂停退出、资源限额检查。

12:02 线上核验：公网健康检查正常，业务容器 running=true；内存限额 805306368 字节、NanoCpus=1000000000、PID=128，处理开关 false，独立 worker 未运行。观测业务 CPU 0.08%，主机负载 0.42。已有素材和数据库保留。

构建和镜像发布全部在 GitHub Actions runner 完成。下载链路中断后复用同一 Actions artifact 断点续传，完成 ZIP、镜像包与镜像身份校验。生产服务器没有构建或安装依赖。

验证：[CI](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49207762520)、[保护版本部署](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49209118922)、[线上检查](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49209442851)。

事故恢复时素材处理保持暂停。12:32，用户明确要求启用后，已通过 [独立 worker 启用流程](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49212913286) 恢复自动处理：在 CI 使用当前线上镜像、0.5 CPU / 512 MiB / 32 PID 完成 4K 解码、转码和 64 帧分镜验证，再持久化线上开关与 profile，并核验真实容器限额及健康状态。应用镜像未变。

原中断任务不自动重跑，需要手动重试；原故障视频尚未复测，事故的内核/主机根因仍待更多证据。紧急停服流程已覆盖独立 worker。

后续下载修复：断线、短暂服务错误最多自动重试 3 次，总下载期限 6 分钟，45 秒无数据即结束本次连接。仅在强 ETag 与范围响应均匹配时续传，否则重新下载，仍受 100 MiB 上限约束。界面显示重新连接状态。

用户明确允许使用现有代理出口后，素材下载复用已保存的代理或部署代理配置。每次连接和跳转先校验 HTTPS 公网来源，并向代理提交经过校验的数值 IP；源站 TLS 仍校验原始主机名，代理认证只发给代理。临时隧道随请求结束销毁，不增加常驻服务。资源限额不变。

部署核验发现 SSH 脚本中的容器检查命令可消耗后续脚本输入，导致流程成功但未切换镜像；改为先接收完整脚本再执行，并关闭子命令标准输入。部署前检查活动任务，部署后核验实际 worker 镜像与资源限额。

13:51 已实际部署 `1ac996074180d804c634912bf6280a3716b51811`。[CI](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49221667830) 通过 60 个 Rust 测试、13 个前端测试及实际 FFmpeg/S3 流程；[部署](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49222154464) 比较直连与现有代理后使用更快的代理下载，校验 artifact、镜像包与镜像身份后启动。线上 `/health` 返回 200，前端新资源包含 `download_retry`，worker 镜像与资源限额匹配，现有业务代理 TLS 连通检查通过。

13:52 [只读核验](https://github.com/aifoxmans/chuhaidaren-erp/actions/runs/49222625899) 显示 worker 正常、无容器 OOM、活动任务为 0；原 120 秒规格失败记录保持不变。该原片经新下载链路的实际成功情况仍需手动重试验证，未自动重放用户任务。
