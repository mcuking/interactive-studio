# Interactive Studio

AI 互动影游创作平台：剧本 → 资产 → 分镜 → 视频 → 互动 → 发布，并包含节点级视频剪辑、浏览器预览和服务端 FFmpeg 成片导出。本 README 是入口与现状摘要，不是逐字段契约；工程上下文的权威去处与阅读顺序见 [AGENTS.md](AGENTS.md) 与 [工程上下文指南](spec/README.md)。

## 技术栈与目录

- **前端**：Vue 3 + Vite + TypeScript + Vue Flow（剧情树画布）+ Pinia；`apps/web` 是工作台与原生 `<video>` 播放器。
- **服务端**：Node.js + Fastify + TypeScript + better-sqlite3；`apps/server` 是 API、任务队列与导出器。成片导出使用真实 FFmpeg / FFprobe；生成能力默认 Mock，也可通过环境变量注册真实 Kling／OpenAI 兼容图像 executor。
- **Monorepo**：npm workspaces。`packages/shared` 是共享类型、EDL 校验与播放计划纯函数（由 TypeScript 直接消费，无独立构建产物）。

## 快速开始

要求 Node.js ≥ 20 与 npm（早期验证曾在 Node.js 24.14.1 下运行，不代表当前或全部受支持版本）。首次使用需安装依赖；导出测试和实际渲染还会用到依赖提供的 `ffmpeg-static` / `ffprobe-static`。

```bash
npm install
npm run dev        # server :3199 + web :5199，仅用于本地开发
```

打开 <http://localhost:5199>。已有正在运行的开发或评审实例时，不要为了验证脚本而重启它或更换端口。

常用工程命令（根目录执行）：

| 命令 | 作用 |
| --- | --- |
| `npm run dev` / `dev:server` / `dev:web` | 启动开发服务；根 `dev` 用后台子进程同时启动两端 |
| `npm run typecheck` | 服务端 `tsc --noEmit`，随后 Web `vue-tsc --noEmit` |
| `npm run build` | `vue-tsc -b && vite build`，生成 `apps/web/dist`；服务端由 `tsx` 直接运行源码，不产出编译包 |
| `npm test` / `test:server` / `test:web` | 依次运行服务端、Web Vitest，或单独运行一侧 |
| `npm run spec:index` / `spec:check` | 确定性生成 [记录索引](spec/INDEX.md)，再校验正式记录、本地链接与索引一致性；只校验结构，不证明正文事实 |

## 当前能力

- **策划与内容生成**：没有 `LLM_API_KEY` 时默认 Mock；配置后使用 OpenAI 兼容 Chat Completions。内容流程为策划案（三选一）→ 大纲问题与回答 → 大纲 → 剧本／剧情树；平台策划、大纲／问题、剧本生成和 NPC 对话等 `routes.ts` 路径在调用异常时回退 Mock，不能推广到图像／视频生成。运行时主要依赖 `JSON.parse` 与类型断言；请求中的 `json_schema`／`strict` 不等于独立响应验证。`@资产名` 由 PromptAssembler 展开为描述文本与参考图（`primaryImageId` 或首张定稿图）后写入任务输入，未命中的引用保留原文。
- **资产、剧情树与生成队列**：角色、场景、道具卡片与多定稿图；节点编辑、分支连线、环路检测和可达性校验。`GenerationTask` 持久保存于 SQLite，`submitTask` 按 `kind` 选择已注册真实 executor（否则使用草稿默认 Mock），解析 prompt／参考图并按选定 executor 估成本；重试创建新 task 并重新估算，成功时重算实际估算值，不是供应商账单。真实图／视频失败绝不自动降级 Mock；普通错误是否重试取决于 executor／错误对象，Kling 错误不自动重提。启动 `pump`、运行中状态与进程内退避定时器不能证明重启恢复或副作用不重复。
- **互动与分支播放器**：分支选项支持条件表达式与 effects，节点互动支持 QTE、`var-set` 与 `free-dialog`；播放器中的 `free-dialog` 离线只展示开场白与「结束对话」出口，不调用真实模型，`POST /api/dialog/:nodeId/chat` 目前是未接线的独立 LLM／Mock 路由。草稿试玩不写存档或统计；发布快照的存档绑定 release＋匿名 `playerKey` 存于本地 SQLite，保存节点路径、变量与播放位置，支持每 15 秒自动存档与「继续上次」。这不是登录态跨端同步，也没有 30 天清理或节点视频预加载。
- **发布闭环**：规则机审为占位启发式，不是安全认证；`approved` 时冻结 Release 快照并把项目标为已发布，`rejected` 不更新为已发布。自动入队导出是独立副作用，受开关与入队校验约束；失败不回滚发布，发布成功也不代表成片成功。已发布作品信息流与播放／分支统计不是内容真实性或安全的证明。
- **剪辑器**：节点级多轨 EDL（视频、图片、音频、字幕、互动）；片段入出点、音量、显式转场时长、字幕样式、画中画布局与淡入淡出。主视频轨可由浏览器原生播放器预览；多轨成片由服务端 FFmpeg 合成，互动轨仅保存，不参与合成或导出。
- **编辑保护与素材校验**：Web 编辑器保存前通过 `/api/media/probe` 探测当前引用的主视频、额外视频、音频及图片素材并去重缓存；仍在探测、失败、缺少所需流、时长未知或入出点越界会阻止保存。静态图片的显示时长可设置，但入点须为 0（导出端保留 0.001 秒舍入余量）。API 的保存本身只校验 EDL 结构与版本锁，不做真实 probe，直接调用仍可保存越界 EDL。Web 时间轴保存带单调版本条件，409 保留当前草稿，只有用户明确确认后才重新载入服务器版本；不保证整项目离线合并或崩溃恢复。
- **成片导出**：节点、项目与发布快照可异步导出；持久 export job 与 `GenerationTask` 是两套机制。导出器单进程单活跃 worker 串行处理，记录阶段、进度、错误码与自动重试次数；失败／取消后可新建重试任务，成功产物可下载、播放并支持单段 Range。取消运行中任务通过 `AbortSignal` 传递至服务端真实 FFmpeg 渲染路径；注入测试不证明真实子进程终止或磁盘清理，实际超时退出与异常残留尚无完整验证。

## 订阅、配置与安全边界

配置示例见 [apps/server/.env.example](apps/server/.env.example)，其中字段与注释不是上线验收。`LLM_API_KEY` 仅控制 LLM 路径；`KLING_API_KEY` 注册 Kling 视频与（未配置 OpenAI 图像时）Kling 图像；`IMAGE_API_KEY` 注册 OpenAI 兼容图像并独占图像能力。缺少 `IMAGE_API_KEY` 时真实图像 executor 在 `execute` 时抛普通 Error；普通失败可能按重试策略再次调用同一真实 executor，因此可能重复产生费用。没有真实密钥时的本地 Mock 通过不等于真实供应商可用、质量、成本上限或 SLA 已验收；接口响应中的脱敏提示不是对第三方日志或全链路隐私的认证。

## 剪辑预览、导出与边界

行为契约、API、渲染流程与测试层次见 [SPEC-0001 视频剪辑与成片导出](spec/specs/SPEC-0001-video-editor.md)，模块地图见 [架构蓝图](spec/architecture/overview.md)。最重要的边界：

- 浏览器预览只处理主视频轨的原生视频素材，支持 cut / fade / dissolve / wipe / slide / push 的视觉预览及主轨音量、音频淡变；**不实时合成额外视频／图片画中画，不混外挂音乐，也不运行 ASS 字幕烧录、最终限幅、AAC 编码或封装**。预览不是服务端逐帧／逐样本等价结果。
- `push` 在服务端映射为当前 FFmpeg 的 `slideleft` / `slideright` 兼容渲染，不是独立推移算法；最终编码、限幅后过冲与成片时长以服务端实际导出及验证为准。
- 共享 EDL 校验负责结构与数值范围；编辑期 Web 真实预检只覆盖保存前体验。最终成片以服务端 `renderTimeline` 独立 FFprobe 重探素材、校验真实流与入出点、执行真实 FFmpeg 渲染并以成功验证为准。限幅不是解码后每个采样不超阈值的保证；缓存、Mock、注入测试或历史成片均不是当前代码的全面验证。
- 浏览器测试是 Node 中运行的纯逻辑测试，未配置真实浏览器 E2E；类型检查与构建不能替代运行测试。本轮实际命令、结果与未覆盖范围见 [VER-0001](spec/issues/verifications/VER-0001-editor-contract-and-regression.md)。

## 仍需真实能力或后续工作

- **生成恢复与费用控制**：持久任务重启恢复、进程内重试定时器丢失后的行为、重复副作用和成本可观测性仍需验证，见 [IDEA-0002](spec/issues/ideas/IDEA-0002-generation-task-restart-recovery.md)。真实供应商密钥、计费、模型输出质量及合规验收不在本轮本机测试范围。
- **真实 FFmpeg 终止与清理**：主动取消、超时、服务关闭、异常崩溃后的子进程退出、`.part.mp4` 与工作目录残留仍需受控真实回归，见 [IDEA-0001](spec/issues/ideas/IDEA-0001-real-ffmpeg-cancel-and-cleanup.md)。
- **真实浏览器与多轨预览**：自动播放策略、实际解码、GUI 集成与多轨实时预览只能另行验证，见 [IDEA-0003](spec/issues/ideas/IDEA-0003-browser-e2e-and-multitrack-preview.md)。
- **内容安全与画质**：机审规则是占位，不是生产审核模型；局部 FFmpeg 样本不证明多平台、长时压制、字体覆盖或供应商质量。
- **早期方案中的未落地能力**：Agent 编排、TTS／BGM／ASR、完整互动库、账号跨端存档与 30 天清理、节点视频预加载、画风锁定／首尾帧等不是当前能力；未落地范围与历史原文入口见 [架构蓝图](spec/architecture/overview.md)。
- **已知历史缺陷**：静帧误分类与探测清理问题的根因、修复和回归约束记于 [INC-0001](spec/issues/incidents/INC-0001-still-image-probe-misclassification.md)。

## 工程文档导航

- [AGENTS.md](AGENTS.md)：工程宪法、证据层级与交付规则。
- [spec/README.md](spec/README.md)：记录类型、状态、维护与校验方式；[spec/INDEX.md](spec/INDEX.md) 是确定性生成的正式记录目录，勿手改。
- [SPEC-0001](spec/specs/SPEC-0001-video-editor.md)：剪辑与成片现行行为契约；相关回溯决定见 [架构蓝图](spec/architecture/overview.md) 与 [ADR 索引](spec/INDEX.md#adr)。
- [VER-0001](spec/issues/verifications/VER-0001-editor-contract-and-regression.md)：本轮实际验证计划、结果与局限。
- 早期全链路技术方案与旧编辑器文档已合并／清理，当前不再保留 `docs/` 副本；历史原文只从 Git 历史 `4b7c49a` 查阅，不作为现行规格或决定依据。
