---
id: VER-0001
type: verification
title: 编辑器契约、工程记录校验与本轮回归
status: failed
date: 2026-12-27
summary: 早期回归记录保留 failed 与默认 Node 环境异常；PNG 执行表和结论有矛盾，已追加勘误，后续定向复核见 VER-0002。
related: [SPEC-0001, ADR-0001, ADR-0002, ADR-0003, ADR-0004, ADR-0005, ADR-0006, ADR-0007, IDEA-0001, IDEA-0002, IDEA-0003, INC-0001, VER-0002]
---

## 计划：问题与范围

本记录验证与本轮 spec-anchored 工程上下文交付相称的可执行事实：

1. 定向回归 `apps/server/src/media-still.test.ts` 能否在当前工作区真实调用 FFmpeg 生成 PNG，并由真实 FFprobe 探测分类，检验 [INC-0001](../incidents/INC-0001-still-image-probe-misclassification.md) 相关约束。
2. 服务端与 Web 全量 Vitest 的当前实际结果；不重复运行同一套测试虚增覆盖。
3. TypeScript／Vue 类型检查是否通过；记录是否触碰既有 Web 增量信息文件，不还原、不暂存该文件。
4. `scripts/spec.mjs` 的语法检查、`/tmp` 隔离 fixture 正负例、索引确定性生成和实际 `npm run spec:check`，检验记录 schema、有限引用及链接约束。

记录正文的行为事实来自基线 `4b7c49a` 的源码、现有测试和文档只读核对；本次不修改产品行为、不引入依赖、不重启已有服务、不运行生产构建或浏览器 E2E。

## 计划：环境与基准备忘

- 仓库为本地检出，计划记录开始前 `HEAD` 与基线短哈希、工作区已有脏项和本任务未跟踪文件；不把本任务文件说成干净基线。
- 计划采集 `uname -srm`、`sw_vers`、`node -v`、`npm -v`、`ffmpeg -version`、`ffprobe -version` 的实际输出。未采集到的不填猜测值。
- 开始前与 typecheck 后分次记录 `apps/web/tsconfig.tsbuildinfo` 的 SHA-256、Git blob 哈希与状态；它与任务无关，即使变化只如实报告。
- 日志仅由 shell 临时采集到系统临时目录并查看尾部，保留原命令退出码；结束删除临时日志和 fixture，不提交私有路径。

## 计划：精确命令与判据

在仓库根目录依次执行，任何实际失败保留原文与退出码，不通过改弱判据掩盖：

```bash
node --check scripts/spec.mjs
npm run test:server -- src/media-still.test.ts
npm run test:server
npm run test:web
npm run typecheck
node scripts/spec.mjs --write
node scripts/spec.mjs --check
npm run spec:index
npm run spec:check
git diff --check
```

- 运行时检查通过：语法检查退出 0；定向真实静帧测试至少 1 个通过且 0 失败／跳过（若脚本转发不匹配则保留失败并记录实际命令）；全量 server／web 退出 0，分别记录 passed／failed／skipped 测试数，不把测试数写成文件数。
- 类型检查通过：`npm run typecheck` 退出 0；若类型错误则保持失败状态并定位是否由本轮文档／脚本引起（本轮不改源代码）。
- 记录系统通过：正式记录合法、引用非悬空、本地链接存在；`--write` 两次后索引哈希／字节稳定，`--check` 与实际 npm scripts 退出 0；坏记录、坏关系、坏链接或坏索引等负例以非零退出并给出预期诊断。合法前置验证脚本不会修改产品数据或索引之外的文件。
- fixture 仅在 `/tmp` 的隔离副本布局中运行，不向仓库写入故意损坏的正式记录；结束时清理并确认。

## 计划：隔离 fixture 的覆盖清单

- 正例：符合 schema 的 spec、ADR、idea、incident、verification；无有效记录的目录与模板、架构图存在；`--write` 后 `--check` 通过，重复 `--write` 内容哈希不变。
- schema 负例：缺少必填字段、未知字段、重复字段、坏日历日期、错误 type／非法 id／文件名与 ID 不一致、非法 status、非数组引用、空正文、未闭合引号或数组、非法 URL 编码。
- 关系负例：悬空 `related`、自引、重复引用、非 ADR 声明 supersession、非法目标类型、accepted 后继取代旧 ADR 但旧状态未改、旧 `supersededBy` 缺回链、被取代后后继为 proposed 的非法替代、非空 `supersededBy` 但状态非 superseded、沿首后继成环。首后继之外的分支环是已知有限检测范围，不要求它被报告。
- 链接与索引负例：本地链接目标不存在、query／fragment 的 target 仅检查去参后的路径、代码围栏／行内代码中的假链接不报、模板与架构图中的坏链接仍报错且它们不进入记录索引；缺索引、索引内容过期／手改、CRLF 或 BOM 差异不被接受；写入模式下校验失败不改写既有索引。

## 实跑回填：2026-12-27

### 环境、工作区与时间

- 首轮从约 18:41 至 18:53 本地（10:41–10:57 UTC 前结束），时区 `+0800`。`HEAD`、本地 `origin/main` 与推送前远端 `main` 均为 `4b7c49ab400e87b3fb1e5fb6697b0d846904034c`。工作区不是干净基线：有本轮文档／脚本改动，另有原本就存在的私有运行数据、未入库交付物和原有脏的 Web 增量类型信息；这些不属于本次交付。
- `uname -srm` 报 `Darwin 27.3.0 arm64`，macOS 27.3.1（26C91）。Shell 默认 Node v22.19.0／npm 10.9.3；同机另有已安装 Node v24.14.1／npm 11.11.0。系统 PATH 查不到独立 `ffmpeg`／`ffprobe`，改用已有依赖的静态二进制；实际 `-version` 为 FFmpeg 6.0、FFprobe 4.4-tessus。获得完整测试使用既有兼容 Node，不安装、升级或重编译依赖。

### 逐命令实际结果

每项保留原始退出码；下表为 `2026-12-27` 核对结果，历史报告数字不算本轮。

| 命令 | 环境与真实结果 |
| --- | --- |
| `node --check scripts/spec.mjs` | 默认 Node 22，退出 0；仅语法通过。 |
| `npm run test:server -- src/media-still.test.ts` | 默认 Node 22，退出 0，1 个文件／1 项通过，约 1 秒。既定样本已改用常量 PNG，此路径不能证明真实 FFmpeg 生成及输出分类。 |
| 同一定向命令 | 已有 Node 24.14.1／npm 11.11.0，退出 0，1 个文件／1 项通过，约 1 秒；Vitest 报测试函数 53 ms。真实 FFmpeg 生成 PNG 后由真实 FFprobe 探测，分类断言通过。 |
| `npm run test:server` | 默认 Node 22／npm 10.9.3，退出 **1**，全量套件跑一遍。23 个测试文件里 14 个文件通过、9 个套件加载失败；已执行的 345 项测试全部通过，不是 345 项断言失败。失败是 `better_sqlite3` 本机原生模块按 NODE_MODULE_VERSION 137 编译、Node 22 要 127。 |
| `npm run test:server` | 既有 Node 24.14.1／npm 11.11.0，同一工作区，退出 0：23 个文件、487 项测试通过，约 3 秒。含静态 PNG 1 项、真实 FFmpeg＋HTTP 导出 2 项、直接真多轨渲染 4 项、AAC 对齐 1 项等现有测试样本。 |
| `npm run test:web` | Node 22，退出 0：5 个文件、59 项通过，约 1 秒（Vitest 报告 349 ms）。纯 Node，未证明真实浏览器/Vue 展示/音频回放。 |
| `npm run typecheck` | Node 22，退出 0，约 3 秒；服务端 `tsc --noEmit` 与 Web `vue-tsc --noEmit` 通过。未运行生产构建。 |
| `node scripts/spec.mjs --write`，两次；每次后 `--check` | 最终实跑（回填正文、修正相对链接并去掉索引末尾多余空行）退出均 0，13 条记录（SPEC 1、ADR 7、IDEA 3、INC 1、VER 1），扫描 25 个 Markdown 文件。两次生成的索引 SHA-256 同为 `d22e3e7762813ad10fee022ea1bf9cc4e9b24b7e86066e2d6b1ff4b5e1cb4716`。 |
| `npm run spec:index`、`npm run spec:check` | 退出均 0，上述记录计数与 25 个文件；校验的是同一最终索引。 |
| `git diff --check`、`git diff --cached --check` | 退出均 0；首次暂存检查发现索引生成器末尾多一空行，已修并重新生成、显式暂存，两个检查均通过。不是文档事实认证。 |

### 隔离 fixture、偏差与校验器边界

- 临时校验器正负例在 `/tmp` 单独布局中运行，最终自检脚本报告 43 次 CLI 调用、30 个正负例通过，目录清理。检查覆盖未知参数/help、稳定字节写入、缺失或编辑及 BOM/CRLF 索引、错误字段或数组/空正文/日期/命名、非法与重复 type/id 关联、模板与架构坏链接、有效替换字段及多种错误状态或循环。实际场景中的坏样例未被当作通过；这些只证明校验器规则，不能证明产品事实。
- 调试中确认：`--write` 曾对先前未生成的索引目标考虑旧链接，schema 诊断与引用表曾未隔离，结构错记录可能污染校验。已修在交付校验脚本，未改产品行为或依赖。最终语法、索引及正式记录校验在回填前执行，结果不代替上述产品测试。
- 工作区静态 PNG 样本、真实主机环境已核实。Node 22 全量确有 ABI 失败，Node 24 实测通过，不写成两个环境均过。真实 FFmpeg 输出仍包含旧启发式可能遗漏的容器表示，故不可能据此视为已证安全，[INC-0001](../incidents/INC-0001-still-image-probe-misclassification.md) 保持 `mitigated`，不算完成关闭。
- 未执行生产构建、重启现有服务、修改依赖或调用付费 API。此前计划是预期，不允许以旧输出、Mock、类型断言或脚本的检查结果替代真实行为。

### 增量类型文件与最终结论

`apps/web/tsconfig.tsbuildinfo` 在任务开始和 typecheck 后的 SHA-256 均为 `e4c63e6a875edcaf1ce25a1032a5c179fcf759164c9644d59afd5cc0c603cfcb`，Git blob 哈希均为 `8886e48e42789729febac0c8fe9a5945426b4d2f`。它原来就是脏文件，本轮没有改动磁盘内容、恢复或暂存。

整体 `failed`：默认 Node 22 全量中止且真实 PNG 生成路径未重证，不以 487＋59 测试、类型检查或本地校验成功覆盖这两点。取消清理、重启恢复和真实浏览器 E2E 仍是待验证 Idea；现有人工预览及静态测试不是整系统认证。未保证生产安全、供应商账单与质量、全部编解码器、画质或崩溃清理。

## 追加勘误：2026-12-27（UTC+08:00）

本记录的执行表称 Node 24 定向测试“真实 FFmpeg 生成 PNG 后由真实 FFprobe 探测，分类断言通过”，而最终结论及 INC-0001 称“真实 PNG 路径未重证／只运行常量分支”。这两种描述不一致。本轮未取得足以消解差异的历史逐次执行原始证据，不能任选一种描述追认历史结果；上述原文、环境失败和 `failed` 状态均保留，PNG 历史证据结论应视为待核对。

在基线 `ec047d9` 的未修改产品代码上，新运行已直接执行真实 PNG 生成与探测测试；确切命令、环境和结果见 [VER-0002](VER-0002-spec-workflow-and-evidence.md)。新证据只说明该次执行，不重写本记录，不推定旧运行通过，也不把未覆盖的临时目录清理或其他编码纳入通过范围。
