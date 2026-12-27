---
id: SPEC-0001
type: spec
title: 视频剪辑与成片导出
status: current
date: 2026-12-27
summary: 剪辑与成片的现行契约，覆盖 EDL、预览、素材校验、多轨导出及 SAVE-01～04 保存条款与证据边界。
related: [ADR-0001, ADR-0002, ADR-0003, ADR-0004, ADR-0005, ADR-0006, ADR-0007, INC-0001, IDEA-0001, IDEA-0003, VER-0001, VER-0002]
---

# 视频剪辑与成片导出

本文规定剪辑与成片的**现行行为契约**，覆盖 EDL、浏览器预览、保存保护与服务端渲染。`current` 表示约定有效，不表示所有条款已通过验收；源码与实际运行说明实现是否满足约定，发现差距应修复或明确提出需求变更，不能仅按缺陷现状降低要求。新增目标先在草稿规格或变更说明中列出，合入时同步契约、实现和验证。本文的实现入口用于定位，证据范围与未覆盖内容见第 6 节。系统模块关系见 [架构蓝图](../architecture/overview.md)，取舍见 [ADR 索引](../INDEX.md#adr)。

## 1. EDL：编辑即可保存的决策列表

时间轴按节点保存在 SQLite 中，轨道类型为 `video`（第一条为参与成片的主视频轨，其余为叠加视频轨）、`image`、`audio`、`subtitle`、`interaction`。片段记录 `sourceUrl`、素材内入点 `in` / 出点 `out`、音量 `volume`、到场转场 `transition`，可选 `transitionSec`、`startSec`、`fadeInSec`、`fadeOutSec`、字幕 `text/style` 与画中画 `layout`。编辑只改 EDL，不回写源素材。

`packages/shared` 的 `normalizeTimelineTracks` 是保存和客户端预校验共用的规则：检查轨道/片段数量、字段类型与已知值、素材引用或纯字幕文本、非负入点、出点大于入点、音量范围等；成功时返回只含已知字段的副本。未知字段不会进入已保存的时间轴。`buildTimelinePlan` 和 `activeClipsAt` 把主视频轨排程为浏览器播放计划。

编辑器提供播放头预览、入/出点输入、把入/出点设为当前源位置、当前点分割、片段排序、轨道静音/隐藏、音量、转场与时间字段编辑，以及仅保存为 EDL 的音频/字幕片段。未保存草稿与服务器版本分开保存；保存失败不会静默丢弃草稿。

## 2. 浏览器预览：能做什么、不能做什么

`apps/web/src/components/TimelinePlayer.vue` 使用原生 `<video>`（不转码、不运行 FFmpeg）播放主视频轨。播放器已提供：

- 播放/暂停、当前/总时长显示、可拖动的进度定位、静音切换；
- 素材未就绪、加载、无有效时长、浏览器拦截自动播放、主轨隐藏/静音时的状态提示；
- 主轨 cut、fade、dissolve、wipe-left/right、slide-left/right、push-left/right 的入场视觉预览；
- 按主轨决策列表应用片段音量与音频淡变；浏览器实际音量限制在可播放范围内。

预览的能力边界：

| 能力 | 浏览器实时预览 | 服务端成片 |
| --- | --- | --- |
| 主视频轨 cut / fade / dissolve | 支持 | 支持 |
| wipe / slide / push 方向 | 支持视觉预览 | FFmpeg xfade，见下节兼容映射 |
| 额外视频 / 图片画中画、布局、透明度、淡入淡出 | 不合成，仅保存为 EDL | 支持 |
| 外挂音乐 / 音效、音量与淡变、多轨混音 | 不混音；只预览主轨音频 | 通过服务端 FFmpeg 混音 |
| 字幕轨烧录 | 不预览 | 支持，按样式生成 ASS |
| 最终限幅、AAC 编码、封装与成片时长 | 不执行 | 支持 |

`fade` 是由片段自身的黑场淡入/淡出实现；`dissolve` 及非 cut 的方向转场由后一段的 `transition` 决定，按共享排程与其前一段重叠，实际过渡长度受相邻片段时长限制。浏览器里 `slide-*` 与 `push-*` 都是入场/出场画面的水平平移，且 wipe 预览的出场画面保持静止；浏览器结果不是与服务端逐帧一致的效果样片。`interaction` 轨当前仅保存数据，不参与转场、播放合成或导出。

## 3. 素材时长与保存保护

服务端提供 `GET /api/media/probe?url=...` 与 `POST /api/media/probe`（`{ "url": "..." }`），把素材物化到临时目录后执行真实探测，返回时长、是否有视频/音频流、容器/编码等 `MediaProbeInfo`；成功与失败分支都先清理临时目录再发送响应，调用方收到响应时探测目录已不存在。**Web 编辑期预检已接入该接口**（`material-duration.ts` 与 `TimelineEditor.vue`）：

- 只探测当前时间轴主视频轨、额外视频轨、音频轨与图片轨上非空的素材引用；同一 URL 去重共享一次探测。字幕和互动轨不探测；空引用留给共享结构校验。
- 探测中或缺少探测结果时片段为检查中，不能保存；探测失败或响应字段不合法时显示原因并阻止保存，不会把未知时长当作合法。缓存成功和失败结果，界面不会按轮询反复请求；修改入出点会立即用已缓存的真实时长重新判定。
- 主视频与叠加视频片段要求可解码视频流和真实正时长，静态图片不能充当视频片段；音频轨要求音频流；图片轨要求图片或视频流。静态图片（探测为 `kind: "image"` 且时长为空）没有内在播放时长，入点须为 0（最多允许导出端的 0.001 秒舍入余量），从该点起可显示任意正时长。带时长的动图或视频叠层仍受真实长度约束，纯音频不能作图片叠层。
- 对需要真实时长的素材，入点达到素材末尾前 0.001 秒的舍入保护线即判越界；出点超过真实时长与 0.05 秒容差之和才判越界，包含容差的出点仍可保存。这里使用完整探测值比较，只把提示数字格式化为最多三位小数。
- 每个媒体片段旁显示“探测中”、真实时长与有效性或具体错误；越界片段同时汇总在错误栏。检查中、探测错误或任一素材无效时保存按钮禁用，`save()` 自身也会再次检查。校验只提示与阻止保存，不会自动改写用户的入出点。
- 错误栏的“重新探测”会清空缓存并对当前全部引用重新请求；普通编辑和轮询不会自动重试失败项。切换节点、重新载入及编辑器卸载会使上一轮响应失效，旧节点迟到的探测结果不能覆盖新草稿。

**保存与导出的职责**：`PUT /api/nodes/:nodeId/timeline` 本身仍只做结构校验和乐观锁检查，不执行 FFprobe；直接调用 API 仍可保存结构合法但超出真实素材时长的 EDL。Web 编辑器通过上述真实探测在保存前拦截这类修改。`GET` 返回已保存 EDL；没有保存过的节点得到版本 0 的默认单视频轨草稿，Mock 视频使用精确的 8 秒常量，其他素材的初始时长是编辑估计值，探测完成后才显示实测长度。

**导出阶段**：`renderTimeline` 用 FFprobe 重新探测实际素材并缓存结果，不信任编辑期缓存。主视频片段必须含可解码视频流，入点不能越过真实时长，出点超过素材真实时长与 0.05 秒容差之和会以 `invalid_input` 拒绝；额外视频要求视频流与真实入出点，静态图片叠层入点须为 0，外挂音频要求音频流与真实时长。长度无法确定或流类型不符也不会进入成片。导出始终是最终依据，编辑期预检不能替代服务端校验。

**静帧分类（回归约束）**：静态图片没有可裁剪时长，必须由真实 FFprobe 的流、时长与容器/编码信息判为 `kind: "image"`，不能只靠 URL 后缀或 MIME。历史缺陷及根因见 [INC-0001](../issues/incidents/INC-0001-still-image-probe-misclassification.md)。现行 `media.ts` 依据真实静图容器（如 `png_pipe`、`jpeg_pipe`、`webp_pipe`）或静图编码器识别单帧无时长图片，仍要求没有音轨；H.264 视频与 WAV 音频仍按流类型分类。`media-still.test.ts` 用真实 FFmpeg 生成 PNG 并复现脱敏地址回归；导出端继续独立校验并拒绝越界片段。历史验收数字不构成本文或当前实现的验证结论。

<a id="save-contract"></a>

### 保存冲突与未保存保护：稳定条款

以下 ID 在本规格内保持稳定；变更和评审可引用 `SPEC-0001/SAVE-02`。普通修复沿用原 ID；改变要求须说明变化与兼容影响，不以测试存在代替验收。

| 条款 | 条件与可观察结果 |
| --- | --- |
| **SAVE-01** | 成功保存生成单调递增 `version`。Web 请求携带 `expectedVersion`，API 也支持 `If-Match`。版本过期必须返回 409 / `timeline_version_conflict`，且不得覆盖服务器较新内容。直接 API 省略版本条件仍可无条件写入并递增，这是兼容边界，不是全客户端强制 CAS。 |
| **SAVE-02** | 保存网络失败或 409 时，Web 必须保留当前草稿和未保存状态；409 不自动采纳响应中的服务器版本，只有用户明确确认重载后才替换本地内容。 |
| **SAVE-03** | 切换节点或重新载入后，旧保存响应不得写入新草稿。保存期间发生新编辑时，只推进下次保存的基础版本，保留较新的本地内容及未保存状态。 |
| **SAVE-04** | 有未保存修改或保存仍在进行时，离开／切换须等待用户选择；选择继续编辑保留当前页面与草稿。浏览器刷新／关闭使用原生提示；强制关闭不保证恢复，未提供离线合并或崩溃恢复。 |

### 实现入口、回归映射与差距

| 条款 | 实现入口 | 测试定位与证据边界 |
| --- | --- | --- |
| SAVE-01 | [服务端路由](../../apps/server/src/routes.ts) 的 timeline PUT；[存储](../../apps/server/src/store.ts) 的 `saveTimelineVersioned` | [timeline-version.test.ts](../../apps/server/src/timeline-version.test.ts)：`分配单调版本并以 409 返回服务器最新内容，不覆盖并发修改`。Fastify 注入＋隔离 SQLite，验证接口与持久数据，不是浏览器多窗口实测。 |
| SAVE-02 | [timeline-save.ts](../../apps/web/src/timeline-save.ts) 的 `reduceSaveFailure`；[TimelineEditor.vue](../../apps/web/src/components/TimelineEditor.vue) 的 `save`／`reloadServerVersion` | [timeline-save.test.ts](../../apps/web/tests/timeline-save.test.ts)：`keeps the local draft and dirty state on network errors and never auto-overwrites a conflict`。纯逻辑与模拟状态，未挂载 Vue，不能证明真实页面重载确认接线。 |
| SAVE-03 | [timeline-save.ts](../../apps/web/src/timeline-save.ts) 的 `reduceSaveSuccess`；[TimelineEditor.vue](../../apps/web/src/components/TimelineEditor.vue) 的 `save` | 同一[保存逻辑测试](../../apps/web/tests/timeline-save.test.ts)：`keeps edits made in flight and advances the version for the next save`、`ignores responses after a node switch, reload, or overlapping stale result`。纯函数响应归并，组件与真实网络竞态仍需 E2E。 |
| SAVE-04 | [unsaved-guard.ts](../../apps/web/src/unsaved-guard.ts) 的 `UnsavedGuard`／`handleBeforeUnload`；[确认对话框](../../apps/web/src/components/UnsavedChangesDialog.vue) | [unsaved-guard.test.ts](../../apps/web/tests/unsaved-guard.test.ts)：`holds a dirty navigation until the user explicitly discards it`、`keeps the current editor and draft when the user chooses to keep editing`、`protects an in-flight save even if only saving is reported`。状态机与事件对象测试，未覆盖浏览器真实确认弹窗。 |

本轮定向执行见 [VER-0002](../issues/verifications/VER-0002-spec-workflow-and-evidence.md)。真实浏览器双窗口冲突、组件重载确认与导航接线仍未验证，追踪于 [IDEA-0003](../issues/ideas/IDEA-0003-browser-e2e-and-multitrack-preview.md)；这不会降低 SAVE-01～04 的目标要求。

## 4. 导出任务与 API

导出器在服务端以单个活动 worker 循环逐个 `await` 运行持久化任务（SQLite 保存状态），同一实例内不会同时渲染多个任务；这不等同于多实例/多进程抢占同一队列的分布式协调。状态为 `queued → running → success / failed / cancelled`，运行阶段含 `preparing / rendering / mixing / verifying / done`，公开进度与阶段，失败记录错误码和是否可重试。重试针对失败/取消任务创建新任务，保留旧记录，不原地重跑。真实 FFmpeg 渲染器的源码路径把取消信号转换为 `SIGTERM`、2 秒后再 `SIGKILL` 的子进程终止尝试；这不证明所有取消、超时或进程崩溃情形下子进程已退出或临时文件已清空，残余边界见 [IDEA-0001](../issues/ideas/IDEA-0001-real-ffmpeg-cancel-and-cleanup.md)。项目发布为 `approved` 且自动导出开关未禁用、入队校验通过时，可自动入队项目成片；入队或导出失败不回滚发布，发布成功也不等于成片成功，见 [ADR-0007](../decisions/ADR-0007-freeze-release-snapshots-and-separate-export.md)。

| 方法与路径 | 用途 |
| --- | --- |
| `POST /api/nodes/:nodeId/export` | 导出该节点当前保存的 EDL；可带 `quality` |
| `POST /api/projects/:id/export` | 导出项目当前草稿；指定 `releaseId` 时导出发布快照 |
| `GET /api/projects/:id/exports` | 观察项目导出任务列表；Web 按项目隔离轮询与操作状态 |
| `GET /api/exports/:id` | 获取单个任务状态、进度、结果信息 |
| `POST /api/exports/:id/retry` | 重试可重试的失败/取消任务 |
| `POST /api/exports/:id/cancel` | 取消排队中或运行中任务 |
| `GET /api/exports/:id/download` | 成功产物下载；支持 `HEAD`、单段 `Range`，未成功无成片可下载 |
| `GET/POST /api/media/probe` | 探测一个素材地址的真实媒体信息 |

成功任务返回可播放/下载地址。节点导出取入队时的节点已保存 EDL，指定 `releaseId` 的项目导出取发布快照；这属于队列记录中的任务输入，不等于已证明所有素材引用或外部资源冻结，见 [ADR-0002](../decisions/ADR-0002-persistent-single-worker-ffmpeg-exports.md)。

质量预设定义在 `packages/shared/src/exports.ts`：

| 预设 | 画布 | 帧率 | libx264 CRF / preset | AAC |
| --- | --- | --- | --- | --- |
| `720p`（默认） | 1280×720；9:16 项目自动竖屏 | 30 fps | 23 / veryfast | 160 kbps |
| `1080p` | 1920×1080；9:16 自动竖屏 | 30 fps | 21 / veryfast | 192 kbps |
| `540p` | 960×540；9:16 自动竖屏 | 30 fps | 24 / veryfast | 128 kbps |

请求也可传部分质量参数覆盖预设，由 `resolveExportQuality` 校验范围。

## 5. FFmpeg 渲染流程

主路径在 `apps/server/src/render.ts`（`renderTimeline`）：由 `buildTimelinePlan` 生成主轨排程，再构造 FFmpeg 过滤图、调用编码并校验输出。

1. **主视频轨**：用真实 FFprobe 校验素材后按 `in/out` 裁剪、统一帧率/缩放补边/像素与时间基。cut 顺序拼接；fade 用片段前后淡入淡出；dissolve/方向转场走 xfade 重叠。主轨静音/隐藏时生成对应时长的黑场，不保留主轨原声。只读取第一个主视频轨；后续视频轨作为叠加层处理。
2. **叠加画面**：额外视频与图片作为画中画，按 `startSec` 放到成片，按 `layout` 的宽/位置百分比、`opacity` 与淡入淡出合成；视频素材的嵌入音频也可作为叠加音轨参与混音。图片以静帧参与叠加。
3. **字幕**：未静音字幕轨的文本片段生成 ASS，按 720p 基准缩放样式、对齐与位置，由 FFmpeg 烧录；支持多行与样式字段，不是浏览器端 DOM 字幕。字体默认随平台选择，可用 `EXPORT_SUBTITLE_FONT` 指定；可渲染字形仍取决于本机/打包字体。
4. **音频**：主轨音频按音量、淡入淡出、片段起止排程；外挂音频/叠加视频音频各自裁剪、采样率/声道/格式统一、音量与淡变、延迟到 `startSec`。多路用 `amix`（`normalize=0`，保留已设比例）后再经 `alimiter`；单路/无路相应走限幅或静音源，最终补齐/截断至计划时长并统一为 48 kHz 双声道。限幅器不是对解码后每个采样不超过某一阈值的保证：AAC 编码可能产生峰值过冲。
5. **封装与校验**：编码 H.264 High / yuv420p / libx264 + AAC 48 kHz stereo、MP4 `faststart`，`-t` 约束计划时长。先写工作目录的 `.part.mp4`，`verifyOutput` 用真实 FFprobe 检查输出存在视频与音频流、时长有效且偏差不超过 0.5 秒、文件非空，通过后再重命名。捕获到的失败/取消路径尽力删除 `.part.mp4`，导出服务 `finally` 尽力清理工作目录；这些是源码中的清理路径，不等于崩溃或强制终止后的清理保证。错误映射到结构化错误码，失败或取消不登记成功产物；真实渲染取消、超时与清理边界见 [IDEA-0001](../issues/ideas/IDEA-0001-real-ffmpeg-cancel-and-cleanup.md)。

转场兼容：`xfadeEffectFor` 把 wipe-left/right 映射为 `wipeleft/wiperight`、slide-left 与 push-left 映射为 `slideleft`、slide-right 与 push-right 映射为 `slideright`、dissolve 映射为 `fade`。打包的 FFmpeg 不识别 `pushleft/pushright`，因此 **push 是经 slide 的兼容渲染**；这不是声称两种算法在像素级相同。共享预览负责给出方向反馈，最终以真实导出为准。

常用运行配置：`FFMPEG_PATH` / `FFPROBE_PATH` 可覆盖版本自带二进制；`EXPORT_DIR` 设成片目录（否则在 `DATA_DIR` 或服务进程目录下的 `exports`）；`EXPORT_TMP_DIR` 设临时/工作目录；`EXPORT_MAX_MEDIA_BYTES` 与 `EXPORT_MEDIA_TIMEOUT_MS` 限制远程/内联素材拉取；`EXPORT_PROBE_TIMEOUT_MS` 调探测超时；`EXPORT_TIMEOUT_MS` 调渲染超时；`EXPORT_MAX_ATTEMPTS`、`EXPORT_RETRY_DELAY_MS` 控制自动重试。素材可为 Mock 内置视频、data URL 或 http(s) URL；远程地址需要服务进程可访问网络。

## 6. 工程验证与测试层次

根目录脚本是当前统一入口（见 [仓库 README](../../README.md)）：`npm run typecheck`、`npm run build`、`npm test`。类型检查与生产 Web 构建不能替代运行测试；`npm test` 覆盖服务端和 Web。

- **服务端单元/路由/契约测试**：时间轴校验与排程、保存版本冲突、导出计划、错误码、任务状态/重试/取消/下载等，不证明真实编码像素或声音。
- **真实 FFmpeg 回归**：`apps/server/src/export-real.test.ts` 走真实 HTTP 导出与下载，检查单节点多轨成片、H.264/AAC 与画面方向；`apps/server/src/export-multitrack-real.test.ts` 用独立生成的 WAV/MP4 直接跑 `renderTimeline`，解码 PCM/rawvideo 检查外挂音轨淡变与静音、双音同时混音、响度限制后的稳态/尾部及画中画的时序、位置混合色与嵌入音频。它们验证的是所列指标，不是对所有素材、字体、画质或平台的全覆盖认证。
- **Web 测试**：Vitest 覆盖播放计划、预览样式、保存归并/冲突文案、未保存保护、导出状态隔离，以及素材判定器与探测缓存的纯逻辑用例（去重、失败/重试、迟到响应、流要求、真实时长/容差、静态图片入点、动图边界等）。这些用例在 Node 中运行，不加载 Vue 组件，也不发真实 HTTP 请求；`.vue` 接线只经类型检查和生产构建。当前没有 jsdom/Playwright 真实浏览器端到端或像素截图回归，不能声称已验证实际浏览器解码、自动播放策略或真实 GUI 操作。真实浏览器验证缺口见 [IDEA-0003](../issues/ideas/IDEA-0003-browser-e2e-and-multitrack-preview.md)。

### 历史验收与当前验证的边界

2026-12-27 的历史本地验收曾以真实 HTTP/FFmpeg 样本发现并回归静帧误分类与探测目录清理问题，详见 [INC-0001](../issues/incidents/INC-0001-still-image-probe-misclassification.md)。其通过数字、成片大小、编码结果与运行环境只属于当时的隔离样本，不是本规格的验收结论，也不是本轮测试结果，不能复制为当前 `npm test` 或生产就绪证据。

2026-12-27 早期全量运行见 [VER-0001](../issues/verifications/VER-0001-editor-contract-and-regression.md)，其中 PNG 执行表与结论存在矛盾，须结合其追加勘误阅读。随后未修改产品实现的保存冲突、真实 PNG 定向复核及文档工具验证见 [VER-0002](../issues/verifications/VER-0002-spec-workflow-and-evidence.md)。验证均绑定各自版本、环境与范围；缺少新的执行证据时不得把旧结果称为当前全量通过。编辑预检、保存 API、导出重探的边界见第 3 节；编码兼容、音频限幅与清理边界见第 5 节。
