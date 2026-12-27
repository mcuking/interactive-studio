# Interactive Studio 工程记录索引

> 本文件由 `node scripts/spec.mjs --write` 确定性生成，请勿手动编辑。运行 `npm run spec:check` 校验记录、链接与本索引。

共 14 条有效记录；`spec/_templates/` 下的空白模板不是记录，不参与编号、引用或本索引。日期为记录日期，不代表历史决定或测试发生日期。权威说明与生命周期见 [工程上下文指南](README.md)。

## 行为规格

| 编号 | 状态 | 日期 | 标题 | 摘要 |
| --- | --- | --- | --- | --- |
| [SPEC-0001](specs/SPEC-0001-video-editor.md) | `current` | 2026-12-27 | 视频剪辑与成片导出 | 剪辑与成片的现行契约，覆盖 EDL、预览、素材校验、多轨导出及 SAVE-01～04 保存条款与证据边界。 |

<a id="adr"></a>

## 架构决定（ADR）

| 编号 | 状态 | 日期 | 标题 | 摘要 |
| --- | --- | --- | --- | --- |
| [ADR-0001](decisions/ADR-0001-native-preview-authoritative-ffmpeg-render.md) | `accepted` | 2026-12-27 | 原生主轨预览，服务端 FFmpeg 决定最终成片 | 浏览器用原生 video 近似预览主轨效果，多轨合成、验证与最终编码由服务端真实 FFmpeg 负责。 |
| [ADR-0002](decisions/ADR-0002-persistent-single-worker-ffmpeg-exports.md) | `accepted` | 2026-12-27 | 持久导出任务配进程内单活跃 worker | 成片导出将任务存于 SQLite 并由服务进程内单 worker 串行调用真实 FFmpeg，持久化不等于多实例协调或子进程取消保证。 |
| [ADR-0003](decisions/ADR-0003-versioned-timeline-saves-retain-draft.md) | `accepted` | 2026-12-27 | 版本锁保存时间轴，409 保留编辑草稿 | 时间轴写入带单调版本和可选期望版本，冲突返回 409，Web 保留本地草稿让用户决定重载；不提供强制 CAS 或崩溃恢复。 |
| [ADR-0004](decisions/ADR-0004-layered-media-validation.md) | `accepted` | 2026-12-27 | 按编辑预检、API 保存与导出重探分层校验媒体 | 结构检查、Web 编辑期真实探测缓存、API 结构加版本锁与导出独立 FFprobe 各司其职，任何前层成功都不能替代最终成片检查。 |
| [ADR-0005](decisions/ADR-0005-local-first-sqlite-and-file-material.md) | `accepted` | 2026-12-27 | 本地优先采用 SQLite WAL 与文件素材 | 基线以单机 SQLite WAL、本地文件与远端 URL 支撑快速本地运行；早期云化和多实例蓝图未被采纳或验证。 |
| [ADR-0006](decisions/ADR-0006-pluggable-executors-with-explicit-mock-fallback.md) | `accepted` | 2026-12-27 | 可插拔执行器、显式 Mock 与精确限定失败回退 | 生成任务按类型选真实 executor 或默认 Mock，付费生成失败按 retryable 判定重试或终止且绝不降级 Mock；仅特定剧本 LLM 路由异常回退 Mock。 |
| [ADR-0007](decisions/ADR-0007-freeze-release-snapshots-and-separate-export.md) | `accepted` | 2026-12-27 | 发布冻结快照，自动导出是独立副作用 | 审核通过的发布冻结内容快照供播放与存档绑定，自动入队成片失败不回滚发布；冻结不是密码学不可变或安全认证。 |

## Idea 与可行性推演

| 编号 | 状态 | 日期 | 标题 | 摘要 |
| --- | --- | --- | --- | --- |
| [IDEA-0001](issues/ideas/IDEA-0001-real-ffmpeg-cancel-and-cleanup.md) | `inbox` | 2026-12-27 | 真实 FFmpeg 的取消、超时退出与临时产物清理 | 用隔离真实进程验证导出取消、超时和异常退出后子进程是否终止、临时文件是否清理，以及现有信号路径的实际边界。 |
| [IDEA-0002](issues/ideas/IDEA-0002-generation-task-restart-recovery.md) | `inbox` | 2026-12-27 | GenerationTask 的重启恢复、副作用与成本可观测性 | 验证持久生成任务在进程重启后如何恢复排队任务、处理遗留 running 与丢失的进程内重试定时器，并避免重复副作用和不可控成本。 |
| [IDEA-0003](issues/ideas/IDEA-0003-browser-e2e-and-multitrack-preview.md) | `inbox` | 2026-12-27 | 真实浏览器 E2E 与多轨预览的可行性 | 验证实际浏览器解码、播放策略、编辑器接线与端到端可观察性；评估多轨预览需求是否值得引入更重的浏览器媒体实现。 |

## Incident 与根因闭环

| 编号 | 状态 | 日期 | 标题 | 摘要 |
| --- | --- | --- | --- | --- |
| [INC-0001](issues/incidents/INC-0001-still-image-probe-misclassification.md) | `mitigated` | 2026-12-27 | PNG 静帧被误判为视频且探测临时目录在响应时残留 | 历史 PNG 误判和探测目录清理问题已记录；新一轮真实 PNG 回归通过，HTTP 响应时清理尚待复核，保留 mitigated 并明确关闭条件。 |

## Verification 与测试证据

| 编号 | 状态 | 日期 | 标题 | 摘要 |
| --- | --- | --- | --- | --- |
| [VER-0001](issues/verifications/VER-0001-editor-contract-and-regression.md) | `failed` | 2026-12-27 | 编辑器契约、工程记录校验与本轮回归 | 早期回归记录保留 failed 与默认 Node 环境异常；PNG 执行表和结论有矛盾，已追加勘误，后续定向复核见 VER-0002。 |
| [VER-0002](issues/verifications/VER-0002-spec-workflow-and-evidence.md) | `passed` | 2026-12-27 | 规格工作流、校验器与保存及静帧证据复核 | 31 项规格工具回归在 Node 20/22/24 下通过，保存与真实 PNG 定向 21 项通过；历史证据已勘误，HTTP 清理、浏览器和全量产品测试不在本轮范围。 |
