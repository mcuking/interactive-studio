# Agent Instructions

Interactive Studio 是本地优先的 AI 互动影游创作平台。本文件只保留工作入口、必须规则、工程红线与交付政策；**记录流程的唯一权威是 [spec/README.md](spec/README.md)**，记录目录见 [INDEX.md](spec/INDEX.md)，模块地图见 [架构蓝图](spec/architecture/overview.md)。

## 必须规则

- **先读再改**：按 [任务导航](spec/README.md#task-navigation) 定位现行契约，再读相关源码、测试和配置；编辑已有文件前先读取。只读与任务相关的材料，不吞下全部历史。
- **事实、契约与差距分开**：源码和真实执行说明现在怎样，`current` SPEC 规定必须怎样；发现差距要修复或明确提出需求变更，不按缺陷现状降低要求。测试文件存在、计划或历史通过都不是本轮验收。
- **一个事实一个权威去处**：行为归 SPEC，模块地图归蓝图，决定归 ADR，未知归 Idea，根因归 Incident，独立验收证据归 Verification。按指南选择必要记录，小修沿用已有锚点。
- **改动与证据相称**：修 Bug 先复现，新能力明确可证伪验收；完成最小改动与相关校验，保留失败、未执行和未覆盖范围。普通开发单测可记在 PR 或提交说明，不强制新建 VER。
- **上下文体系保持轻量**：使用 Markdown、Git 与 Node 内置模块；不为记录流程引入 YAML 解析器、测试框架、站点或插件。文档校验范围与命令见 [维护与校验](spec/README.md#validation)。

## 工程红线

- **Mock 不冒充真实**：图/视频 GenerationTask 选用真实 executor 后，失败不得自动降级 Mock；可重试失败走 `retryOf` 链，不可重试失败终止，Kling 配置无效显式失败。仅剧本策划、大纲问题/大纲、剧情树生成与 NPC 对话保留各自 LLM 报错回退路径；不推广到付费生成。注入测试不能证明供应商质量或成本，见 [ADR-0006](spec/decisions/ADR-0006-pluggable-executors-with-explicit-mock-fallback.md)。
- **预览与成片边界明确**：浏览器只预览主视频轨的原生子集，不合成额外画中画、外挂音或烧录字幕；最终像素、音频、时长与成功状态以服务端真实 FFmpeg 渲染及验证为准，失败或取消不报成功。单进程串行 worker 不等于分布式队列，源码中的清理路径不等于崩溃恢复保证，见 [ADR-0001](spec/decisions/ADR-0001-native-preview-authoritative-ffmpeg-render.md)、[ADR-0002](spec/decisions/ADR-0002-persistent-single-worker-ffmpeg-exports.md) 与 [IDEA-0001](spec/issues/ideas/IDEA-0001-real-ffmpeg-cancel-and-cleanup.md)。
- **并发写不静默覆盖**：Web 保存带版本条件，冲突保留草稿，用户明确确认后才重载；直接 API 省略条件仍有无条件写兼容语义。这不保证离线合并或崩溃恢复，具体要求以 [SAVE-01～04](spec/specs/SPEC-0001-video-editor.md#save-contract) 为准。
- **素材信任分层**：共享结构校验、编辑期真实探测、保存接口结构与锁、导出独立重探各司其职；缓存、扩展名、MIME 或保存成功不证明编码合法，见 [ADR-0004](spec/decisions/ADR-0004-layered-media-validation.md)。
- **发布与副作用分开**：机审 `approved` 才冻结 Release 快照并更新发布状态；导出入队是独立副作用，失败不回滚发布，发布成功不等于成片成功或内容安全认证。不得声称所有外部素材、生成重试输入与成本都已冻结，见 [ADR-0007](spec/decisions/ADR-0007-freeze-release-snapshots-and-separate-export.md)。
- **本地数据边界如实表达**：SQLite、本机文件与远程 URL、单服务实例不能证明生产多租户、分布式队列、高可用或通用下载鉴权；早期设想不当作已接受决定，见 [ADR-0005](spec/decisions/ADR-0005-local-first-sqlite-and-file-material.md)。
- **保护用户工作现场**：优先定向测试与只读检查；已有 dev server 不重启、不换端口，运行会改用户构建产物的命令前须说明必要性。不暂存、提交、覆盖、还原或清理无关脏文件、历史交付物、数据库、日志与异常目录；禁止 `git add -A`。实验写用户数据或调用付费真实服务，须已有用户明确授权与预算；证据中不写密钥、隐私或未脱敏媒体。

## Commit Message 规范

所有提交统一使用英文 Conventional Commits 标题：

```text
<type>(<module>): <description>
```

- `type` 必填、小写英文，使用 `feat`、`fix`、`refactor`、`perf`、`docs`、`test`、`style`、`build`、`ci`、`chore` 或 `revert`。
- `module` 必填、小写英文，多词用 kebab-case，优先使用具体模块名，如 `export`、`player`、`server`、`web`、`shared`、`docs`。
- `description` 必填，在英文冒号和一个空格后使用英文祈使句、小写开头、句末无句号。可选正文也用英文；破坏性变更可加 `!`，并在正文说明。
- 示例：`fix(player): resume playback from the latest save`、`docs(agents): clarify spec workflow and evidence boundaries`。

## Git 交付约定

- 每完成一个功能或一项独立、可交付的改动，在实现并完成相关验证后，必须立即按上述规范提交；不要等用户提醒，也不要把已完成的工作长期留在工作区。
- 提交成功后直接 `git push` 到当前分支的上游，无需再次询问或等用户提醒；确保远端已更新后再视为交付完成。
- 提交前检查 `git status` 和 `git diff`，只暂存并提交当前任务相关的改动，不夹带无关改动、构建产物、临时文件或本地数据。
- 仅当用户明确要求“只提交、不推送”，或推送被远端拒绝、需要强制推送等风险操作时，才停下来说明。未经用户明确要求，不得改写已推送的历史或使用强制推送。
