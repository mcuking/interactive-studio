# 架构蓝图：本地优先的互动影游工作台

> 这是依基线提交 `4b7c49a` 的源码、测试与现行文档回溯的 as-built 人工导航地图，不是架构评审记录、正式编号记录或逐字段契约，也不经过记录 validator 的 schema／引用检查。实现会漂移；判断现状以源码、可运行测试和实读为准。行为契约见 [SPEC-0001](../specs/SPEC-0001-video-editor.md)，实际执行范围与结果见 [VER-0001](../issues/verifications/VER-0001-editor-contract-and-regression.md)。只有模块、数据流或信任边界改变时才需更新本图。

## 运行拓扑与权威

- npm workspaces：`apps/web` 是 Vue 3 + Vite + TypeScript + Pinia + vue-router + Vue Flow 工作台；`apps/server` 是 Fastify + TypeScript + better-sqlite3 的本地服务；`packages/shared` 导出共享类型与 EDL／表达式纯函数，由 TypeScript 直接消费，无单独发布包。
- Web 开发端口 `:5199`，Server 监听 `127.0.0.1:3199`（`PORT` 可覆盖）；REST 位于 `/api`。本仓库不提供生产部署拓扑或多租户隔离。
- 默认生成走 Mock executor，导出走真实 FFmpeg／FFprobe。环境变量由服务端读取；配置示例见 `apps/server/.env.example`，不要把示例值当作已验证的生产配置。

## Web：编辑、预览与状态

- 页面为 Home、Studio、Play。`StudioView` 组合时间轴编辑器、导出面板、队列面板、剧情树画布、节点编辑器与未保存离开对话框；`TimelinePlayer` 用原生 `<video>` 只预览主轨。
- `material-duration.ts` 是编辑期真实探测预检与缓存；`timeline-save.ts` 绑定节点／版本并把 409 保留为本地草稿；`unsaved-guard.ts` 只拦离开目标，不是崩溃恢复；`use-export-jobs.ts` 轮询导出任务。Web 测试是 Node 逻辑测试，未配置真实浏览器 E2E。
- 预览的视觉入场、主轨音量淡变与精确转场不等同服务端像素结果，见 [ADR-0001](../decisions/ADR-0001-native-preview-authoritative-ffmpeg-render.md) 与 [IDEA-0003](../issues/ideas/IDEA-0003-browser-e2e-and-multitrack-preview.md)。

## Server：模块边界与数据流

| 模块（`apps/server/src/`） | 职责与边界 |
| --- | --- |
| `index.ts`、`env.ts`、`routes.ts` | 启动、环境引导、REST；注册真实 executor 后注册路由，最后启动导出服务。路由末尾实际调用 `void pump()`，源码注释声称恢复排队生成任务，但恢复范围见下。 |
| `llm.ts`、`story-llm.ts`、`mock-story.ts`、`mock-npc.ts` | 结构化／自由文本 LLM 网关与 Mock。`LLM_API_KEY` 未配置时默认 Mock；`generateStructured` 请求 `json_schema strict:true` 并重试解析，但库自身只 `JSON.parse` 后作类型断言，不能证明每个供应商严格遵循或完整运行时语义。 |
| `prompt-assembler.ts` | 把任务 prompt 中的 `@资产名` 展开为描述文本与参考图（`primaryImageId` 或首张定稿图），写入 `resolvedPrompt`／`input.refImages`；按名称匹配，未命中保留原文。 |
| `graph.ts`、`storyboard-snapshot.ts` | 剧情树环与可达性、结构校验及分镜快照；不可用 Mock 成功推断真实模型质量。 |
| `queue.ts`、`executors.ts`、`executors-real.ts`、`retry-policy.ts` | GenerationTask 执行、进度、写回与重试策略。 |
| `store.ts` | SQLite WAL 持久化项目、树、资产、任务、发布、导出等；启动时建表，具体表与升级方式以源码为准。 |
| `timeline.ts`、`render.ts`、`media.ts` | 时间轴版本存取、最终 FFprobe 校验、真实 FFmpeg 合成与素材探测。 |
| `export-service.ts`、`export-routes.ts` | 持久导出 job 的串行调度、状态、下载与 Range。 |
| `export-multitrack-real.test.ts`、`export-real.test.ts`、`review.ts` | 真实本地工具集成样本与发布机审占位；机审不是内容安全认证。 |

`packages/shared` 的 `index.ts`／`timeline.ts`／`exports.ts`／`expr.ts` 提供共享契约与纯逻辑；本图不把它们表述为安全沙箱或完整运行时验证。

## 剧本流水线与显式 Mock 回退

`routes.ts` 中只有下列已读路径在真实调用异常时回退对应 Mock：`POST /api/projects/:id/plans`（策划案）、`GET .../outline/questions`（大纲问题）、`POST .../outline`（大纲）、`POST .../script`（剧本与剧情树生成）及 NPC 对话。真实与回退两路生成剧情树后，入库前均运行 `validateTree`，有 error 即拒绝。不能把局部的 LLM 回退推广到所有模型调用或付费生成。

## GenerationTask：图、视频与重试

- `submitTask` 按 `kind` 优先取已注册真实 executor，覆盖草稿里的 executor；固定 executor 与解析后的 prompt／参考图写入 `task.input`，并按该 executor 计算 `costEstimate`。重试创建新 task 与实际成功时会重新 `estimate`；不是供应商账单承诺。
- 进程内 `pump` 用布尔 guard 串行消费最早的 SQLite `queued` task。成功时进度 100、写回节点／资产并重算 `costActual`。`writeBack` 只有 `mock-shot-script` 的文本任务会写入节点分镜脚本；图／视频按 `nodeId`／`assetId` 更新。
- 失败且不可重试立即 `failed`。可重试失败在原 task 标错后用进程内 `setTimeout` 建 `retryOf` 新 task，最多 `MAX_RETRY=3` 次（退避以源码为准）。Kling 错误显式 `retryable=false`，不自动重提；付费真实图／视频失败绝不降级 Mock。OpenAI 兼容图像与 Mock 的普通 Error 仍可能走重试链。
- 配置了 `KLING_API_KEY` 才注册 Kling；否则按 `IMAGE_API_KEY` 注册 OpenAI 兼容图像，均未配置才保留 Mock。Kling 无效配置显式失败，不切供应商。质量、计费、SLA 未验收，见 [ADR-0006](../decisions/ADR-0006-pluggable-executors-with-explicit-mock-fallback.md)。

### 重启恢复的已知与未知

任务记录写入 SQLite，但调度循环和重试 timer 在进程内。`registerRoutes` 末尾实际调用 `pump()`，所以进程启动后可能消费遗留的 `queued` 行；不能写成“完全不恢复 queued”。尚待隔离验证的是：执行中的 `running` 行是否在中断后卡住、已排的 timer 重试是否丢失、恢复链的完整性及是否可能重复执行。持久化 task 不等于 exactly-once，源码注释也不是恢复保证；见 [IDEA-0002](../issues/ideas/IDEA-0002-generation-task-restart-recovery.md)。

## 时间轴与成片导出

- 每个节点的 EDL 保存为带版本的 SQLite 记录，轨类型 video／image／audio／subtitle／interaction，支持入出点、音量、转场、淡变、字幕、布局等。共享结构校验与 Web 编辑期真实预检只负责相应层；`PUT /api/nodes/:nodeId/timeline` 检查结构和版本锁，不执行 FFprobe。`expectedVersion` 可省略，Web 编辑器会携带单调版本，409 保留草稿；不是所有直接调用都被强制 CAS。见 [ADR-0003](../decisions/ADR-0003-versioned-timeline-saves-retain-draft.md) 与 [ADR-0004](../decisions/ADR-0004-layered-media-validation.md)。
- 导出前 `renderTimeline` 独立用 FFprobe 重探实际素材并校验流、入出点与 PNG 等静图，拒绝 `invalid_input`；不信任 Web 缓存。真实 FFmpeg 以主视频轨、静图、PIP、外挂音、ASS 字幕与 xfade 合成 H.264 High yuv420p + AAC 48 kHz 立体声的 MP4；限幅后 AAC 仍可能过冲，push 映射到 slide 而非独立算法，interaction 仅存储。见 [ADR-0001](../decisions/ADR-0001-native-preview-authoritative-ffmpeg-render.md)。
- 导出 job 存 SQLite，服务进程内单 active worker 串行处理；启动恢复由导出服务源码实现。真实 FFmpeg 输出先写 `.part.mp4`，经 FFprobe 结构化校验视频与音频流、时长容差及非空后才重命名发布；该检查不等同于全帧解码认证。真实 FFmpeg 子进程主动取消、超时退出与 `.part.mp4`／临时目录清理尚无真实回归，注入 renderer 单测只证状态与调用；见 [ADR-0002](../decisions/ADR-0002-persistent-single-worker-ffmpeg-exports.md)、[IDEA-0001](../issues/ideas/IDEA-0001-real-ffmpeg-cancel-and-cleanup.md)。持久导出 job 与 GenerationTask 是两套机制，不互相证明恢复语义。

## 发布、播放与机审

发布时校验剧情树；`approved` 冻结 release 快照并使已发布版本可播放，`rejected` 不导出，`EXPORT_AUTO_ON_PUBLISH` 未禁用时自动入队成片导出且导出失败不回滚发布。冻结是审核内容快照，不是密码学不可变或生产认证；`review.ts` 机审为占位，`play-state.ts` 白名单不是整体认证。见 [ADR-0005](../decisions/ADR-0005-local-first-sqlite-and-file-material.md) 与 [ADR-0007](../decisions/ADR-0007-freeze-release-snapshots-and-separate-export.md)。

- Play 支持发布快照与草稿模式：`/play/:id` 默认走最新 release（没有 release 时回退草稿；`?mode=draft` 强制草稿），`/release/:id` 打开指定快照。快照按冻结的 `timelines` 播放，旧快照缺字段时回退旧素材；草稿准入由 `isPlayableTimeline`／旧版 source 决定，不写存档或统计。
- 互动为节点级 `qte`／`var-set`／`free-dialog` 与选项条件／effects；播放器中的 `free-dialog` 离线只展示开场白与结束出口，`POST /api/dialog/:nodeId/chat` 是未接线的独立 LLM／Mock 路由。
- 发布快照的存档按 release＋匿名 `playerKey` 存于本地 SQLite，保存节点路径、变量与播放位置，初始进入只探测不覆盖；无登录态跨端同步、30 天清理或节点视频预加载。
- 播放统计按 release 记录 `plays`／`completions`／`optionCounts`，只提供计数接口，无创作者看板；`GET /api/feed` 返回 approved release 列表。

## 存储、证据与边界

- 本地优先：SQLite WAL；实体主要存 JSON 加索引列，素材存本地目录或远端 URL。早期方案中的 MySQL／PostgreSQL、Redis／Kafka、对象存储、CDN 与向量库属于候选，不是已接受决定；`ADR-0005` 的重建不证明生产规模、多实例、HA、备份迁移或认证能力。早期方案原文已移出当前文档集，只从 Git 历史 `4b7c49a` 查阅。
- 环境包括 `DB_PATH`、`LLM_API_KEY`／`LLM_BASE_URL`／`LLM_MODEL`、`KLING_API_KEY` 及可选 Kling 轮询／模型设置、`IMAGE_API_KEY`／`IMAGE_BASE_URL`／`IMAGE_MODEL`、`FFMPEG_PATH`／`FFPROBE_PATH`、`EXPORT_*`；精确默认与限制以 `apps/server/.env.example`、`llm.ts`、`executors-real.ts`、`export-service.ts` 为准。真实外部服务质量、成本、SLA、AIGC 合规与生产观测均不在本轮验证范围。

## 早期方案与未落地范围

早期全链路技术方案（历史提交 `4b7c49a` 的 `docs/tech-design.md`，已移出当前文档集）保留的是产品愿景与候选，不是当前架构或已接受决定。其中 MySQL／PostgreSQL、Redis／Kafka、对象存储／CDN、向量库与独立编排服务；Agent 编排与工具集；TTS／BGM／ASR 与台词级字幕联动；完整互动库（探索、条件分支组件、叠层等）；登录态跨端存档、30 天清理与节点视频预加载；画风锁定、首尾帧与资产复用检查；封面生成、人审队列与创作者看板，均未采用或未实现。当前能力与边界以源码、测试、[SPEC-0001](../specs/SPEC-0001-video-editor.md)、[README](../../README.md) 与 accepted ADR 为准；原文只在 Git 历史中查阅。

## 当前验证切片

[VER-0001](../issues/verifications/VER-0001-editor-contract-and-regression.md) 记录本轮实跑的静态 PNG 探测、双运行时 server 测试与异常、Web 逻辑测试、typecheck 和文档校验器结果。它不证明真实浏览器渲染、真实供应商、生产或任意媒体。历史静帧分类缺陷见 [INC-0001](../issues/incidents/INC-0001-still-image-probe-misclassification.md)；取消清理、生成恢复与浏览器 E2E 分别保留为 inbox Idea，不是已修或承诺。
