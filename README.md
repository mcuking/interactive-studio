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
| `npm run spec:test` | 使用 Node 内置测试运行器，在临时目录验证规格校验器的正负例；不安装依赖、不运行产品测试 |

## 当前能力

| 创作环节 | 能力摘要与详细入口 |
| --- | --- |
| 剧本、资产与生成 | 策划案 → 大纲 → 剧本／剧情树，资产引用与图／视频任务；模块、配置回退和恢复边界见 [蓝图](spec/architecture/overview.md#剧本流水线与显式-mock-回退) 与 [ADR-0006](spec/decisions/ADR-0006-pluggable-executors-with-explicit-mock-fallback.md)。 |
| 剪辑与成片 | 节点级多轨 EDL、主视频轨原生预览、真实 FFmpeg 多轨导出；逐项行为与预览限制见 [SPEC-0001](spec/specs/SPEC-0001-video-editor.md)。 |
| 保存与素材保护 | Web 素材预检、版本冲突保留草稿、未保存离开保护；稳定条款与测试入口见 [SAVE-01～04](spec/specs/SPEC-0001-video-editor.md#save-contract)。 |
| 播放与发布 | 分支／QTE、发布快照存档与作品列表；播放器自由对话当前仅离线开场白与出口。模块边界见 [发布与播放地图](spec/architecture/overview.md#发布播放与机审)，快照与导出关系见 [ADR-0007](spec/decisions/ADR-0007-freeze-release-snapshots-and-separate-export.md)。 |

当前专门行为契约仅覆盖剪辑与成片。其他领域的现状可从蓝图定位源码；后续开发按需补规格，不能把地图摘要当作完整契约或验收。

## 订阅、配置与安全边界

配置入口见 [apps/server/.env.example](apps/server/.env.example)，执行器选择及重试约束见 [ADR-0006](spec/decisions/ADR-0006-pluggable-executors-with-explicit-mock-fallback.md)。配置真实生成可能产生费用；Mock 成功、配置示例及本地测试均不证明供应商质量或计费已验收。项目定位为本地优先，部署与权限边界见 [ADR-0005](spec/decisions/ADR-0005-local-first-sqlite-and-file-material.md)。

## 仍需真实能力或后续工作

- 待验证问题：[真实 FFmpeg 终止与清理](spec/issues/ideas/IDEA-0001-real-ffmpeg-cancel-and-cleanup.md)、[生成恢复与费用控制](spec/issues/ideas/IDEA-0002-generation-task-restart-recovery.md)、[浏览器 E2E 与多轨预览探索](spec/issues/ideas/IDEA-0003-browser-e2e-and-multitrack-preview.md)。
- 已观察缺陷及关闭条件：[PNG 分类与探测目录清理](spec/issues/incidents/INC-0001-still-image-probe-misclassification.md)。
- 未落地的早期候选统一见 [架构蓝图](spec/architecture/overview.md#早期方案与未落地范围)，不作为当前能力或排期。
- 验证按版本、环境与范围阅读：[早期全量记录及勘误](spec/issues/verifications/VER-0001-editor-contract-and-regression.md)、[规格工具与产品定向复核](spec/issues/verifications/VER-0002-spec-workflow-and-evidence.md)。这些记录不提供全系统认证。

## 工程文档导航

- 从 [AGENTS.md](AGENTS.md) 了解必须遵守的边界；按 [工程指南](spec/README.md) 的场景表选择最小流程与相关上下文。
- [记录索引](spec/INDEX.md) 是自动生成的目录；[架构蓝图](spec/architecture/overview.md) 提供模块地图。
- 早期技术方案只在 Git 历史 `4b7c49a` 中查阅，当前不维护 `docs/` 副本。
