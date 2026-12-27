---
id: VER-0002
type: verification
title: 规格工作流、校验器与保存及静帧证据复核
status: passed
date: 2026-12-27
summary: 31 项规格工具回归在 Node 20/22/24 下通过，保存与真实 PNG 定向 21 项通过；历史证据已勘误，HTTP 清理、浏览器和全量产品测试不在本轮范围。
related: [SPEC-0001, ADR-0003, ADR-0004, INC-0001, VER-0001]
---

## 问题、范围与验收判据

本轮优化规格工作流和文档校验，不改变产品运行行为。验收范围：

1. `related` 必填、完整 schema 校验、ADR 所有后继分支的环检测均有会在旧校验器失败的回归；CLI 对正确记录通过，对错误记录拒绝，失败不写入索引，索引可确定性生成。
2. SPEC-0001 的保存冲突条款能定位已有服务端、Web 逻辑测试；实际运行这些定向测试，明确它们不能证明真实多窗口浏览器交互。
3. 不改写 PNG 测试夹具，直接运行当前真实 FFmpeg 生成 PNG 的探测回归；明确本轮证据不倒推 VER-0001 的历史执行。
4. 记录、相对链接、生成索引和差异检查通过。自动检查配置只运行规格工具；本地通过不声称远端 CI 已运行。

不运行产品全量测试、生产构建、付费供应商或浏览器 E2E；不修改现有开发服务、用户数据库、历史交付物或既有脏文件。此范围的通过不代表整个产品通过，也不自动关闭包含探测目录清理问题的 INC-0001。

## 起点与环境

- 计划于 2026-12-27（UTC+08:00）运行前创建。基线 `ec047d9`，分支 `main`。
- 默认 Node `v22.19.0`，npm `10.9.3`；隔离调用已有 Node `v24.14.1`／npm `11.11.0` 运行服务端版本接口测试。系统 `Darwin 27.3.0 arm64`。按产品 `ffmpegPath()`／`ffprobePath()` 解析的二进制实跑 `-version` 分别为 FFmpeg `6.0`、FFprobe `4.4-tessus`，均退出 0。Vitest 输出版本为 `3.2.7`。
- 开始时有既有 Web 增量类型信息修改及未跟踪的私有运行数据、交付物；不属于本任务。`apps/web/tsconfig.tsbuildinfo` 的初始 Git blob 哈希为 `8886e48e42789729febac0c8fe9a5945426b4d2f`。
- 被测工作区含本次文档与校验器修改；产品定向测试及产品实现保持基线。校验器 fixture 仅使用自身创建的系统临时目录；服务端测试使用既有隔离配置。

## 计划命令

```bash
node --check scripts/spec.mjs
npm run spec:test
npm run test:server -- src/media-still.test.ts
npm run test:server -- src/timeline-version.test.ts
npm run test:web -- tests/timeline-save.test.ts tests/unsaved-guard.test.ts
npm run spec:index
npm run spec:check
git diff --check
git diff --cached --check
```

先读测试初始化和配置，确认隔离后运行。若本机原生模块与默认 Node 不匹配，保留失败记录，使用已安装的兼容运行时复跑，不安装、升级或重编译依赖；各运行独立列环境和结果。索引检查在文档整合与结果回填后再做最终验证。

### 源码核对后的计划校正

- 初始评估误读了 `REQUIRED_FIELDS`：基线实际已经包含 `related`，不是已发现缺陷。上面第 1 项的“旧版失败”要求仅适用于真正修改的 schema 有效性判定与 ADR 多分支环检测；缺失 `related` 用例用于保留已有保护，不虚构旧版漏检。这项校正源于源码核对，不删除该字段检查或测试。
- 默认 Node 的 PNG 测试可独立执行；服务端版本接口测试会加载 SQLite，本轮依据 VER-0001 的 ABI 记录直接选择已有 Node 24，不重跑已知不兼容组合、不重编译依赖。这里只记录本轮实际选择的环境，不能推出 Node 22 接口测试本轮失败或通过。

## 历史证据复核

VER-0001 执行表写有 Node 24 真实生成 PNG 并通过，结论又称真实 PNG 路径未重证，INC-0001 引用了常量分支的描述。先保留这些原始文本；本轮只确认存在矛盾，不据此追认历史通过或失败。需在旧记录追加带日期的勘误，指向本记录的新执行证据。

## 执行记录

下表为本轮直接工具输出；时间均为 2026-12-27 UTC+08:00。暂未发布独立原始日志附件，可复跑的测试文件在仓库中；历史日志缺失不会由本表补造。

| 时间／版本范围 | 精确命令与环境 | 实际结果及证据范围 |
| --- | --- | --- |
| 21:40:49；产品基线 `ec047d9` | `npm run test:server -- src/media-still.test.ts`；Node 22.19.0 | 退出 0；1 文件／1 项通过，0 失败／跳过；Vitest 总时长 445 ms。测试用 `spawnSync(ffmpegPath(), ...)` 生成 32×18 PNG，再以脱敏 URL `data:inline` 调用真实探测，断言 image／无时长／无音轨。 |
| 21:40:50；产品基线 `ec047d9` | `npm run test:web -- tests/timeline-save.test.ts tests/unsaved-guard.test.ts`；Node 22.19.0 | 退出 0；2 文件／19 项通过，0 失败／跳过；总时长 216 ms。覆盖保存归并、冲突提示与未保存保护纯逻辑，不挂载 Vue。 |
| 21:40:50；产品基线 `ec047d9` | `fnm exec --using=24.14.1 npm run test:server -- src/timeline-version.test.ts`；Node 24.14.1 | 退出 0；1 文件／1 项通过，0 失败／跳过；总时长 386 ms。Fastify 注入＋隔离 SQLite 校验单调版本、409、If-Match 与旧客户端兼容。npm 报现有 `python` 配置将来不再支持的警告，未改用户配置。 |
| 整合阶段；本次工具工作区 | `node --check scripts/spec.mjs`、`node --check scripts/spec.test.mjs`；Node 22.19.0 | 两项退出均 0；仅语法检查。 |
| 整合阶段；本次工具工作区 | `npm run spec:test`；Node 22.19.0／npm 10.9.3 | 退出 0；31 项通过、0 失败／跳过，总时长 1998.171375 ms。 |
| 整合阶段；相同工具工作区 | `fnm exec --using=20.19.0 npm run spec:test`；Node 20.19.0／npm 10.8.2 | 退出 0；同一 31 项通过、0 失败／跳过，总时长 1976.023375 ms。 |
| 整合阶段；相同工具工作区 | `fnm exec --using=24.14.1 npm run spec:test`；Node 24.14.1／npm 11.11.0 | 退出 0；同一 31 项通过、0 失败／跳过，总时长 2131.232792 ms；保留现有 npm `python` 配置警告。三种环境不是 93 个不同用例。 |
| 工具协作阶段；索引尚未统一生成 | `npm run spec:check`；Node 22.19.0 | 退出 1；唯一错误是 `spec/INDEX.md is stale or not generated deterministically`。保留中途失败；整合生成后消除，未通过放宽校验消除错误。 |
| 文档整合阶段 | `npm run spec:index`、`npm run spec:check`；Node 22.19.0 | 两项退出均 0；14 条记录（SPEC 1、ADR 7、IDEA 3、INC 1、VER 2），扫描 24 个 Markdown 文件。 |
| 交付差异检查 | `git diff --check`、`git diff --cached --check` | 两项退出均 0；显式暂存任务的 19 个文件，不包含原有脏文件与私有数据。回填结论后重新生成索引并重复最终检查。 |

对上述四个测试文件运行 `git diff --exit-code ec047d9 -- ...` 退出 0，确认本轮没有替换夹具或修改断言。`media-still.test.ts` 的工作区与基线 Git blob 均为 `988ad9c61d1fd579f189b7fd45886af61229047d`。这只确认当前源码与本轮执行，不能证明 VER-0001 当时工作区的运行分支。

### 校验器旧版对照与改动范围

本轮协作验证在隔离副本中，将同一新测试套件分别配合 `ec047d9` 的原版脚本与本次脚本运行。原版 31 项中 27 项通过、4 项失败，测试进程退出 1；修复后的 31 项通过。四项差异分别为：

- 索引组标题从“现行规格”改为“行为规格”，因为组内可以同时存在 draft／current／superseded；这是输出说明改进，不是原校验漏洞。
- 坏文件名、文件名与 ID 不匹配两项：旧版整体已经退出 1，但提前计算的 `schemaValid` 仍让坏记录满足其他记录的引用；新版在完整 schema 通过后才建引用表，因此同时报告 `unknown record`。不声称旧版曾把这类坏文档整体判为通过。
- 非首后继中的 ADR 环：旧版 `--write` 退出 0 且写入索引；新版遍历全部后继，`--write`／`--check` 均退出 1 并保留已有索引。这是实际漏检修复。

缺失 `related` 用例在原版也通过，确认已有保护。其余用例覆盖字段、日期、状态、非法引用、索引确定性／失效、模板与蓝图的链接检查、替代关系及失败不写入；全部使用 Node 内置模块与独立临时目录。临时对照副本未入库，长期回归入口是 [spec.test.mjs](../../../scripts/spec.test.mjs)。

额外只读核对：历史 VER-0001 和 INC-0001 的正文仍以 `ec047d9` 原正文完整开头（仅头部摘要／关系更新并追加新节）；产品服务端、Web 源码与原测试、shared、依赖锁文件相对该基线无差异。既有 Web 增量类型信息最终 Git blob 仍为 `8886e48e42789729febac0c8fe9a5945426b4d2f`，未恢复或暂存。

## 结论与限制

**`passed`，仅针对本记录的范围与判据。** 规格工具、保存条款映射、产品基线上的 21 项定向测试及记录校验已通过。旧版对照的预期失败和中途过期索引错误保留；最终结论依据修复后工具与整合后的文档，不把历史失败抹去。

- PNG 结论限于当前测试真实生成的单份 32×18 PNG 经脱敏 URL 探测；未重新执行 HTTP 响应时目录清理，不关闭 INC-0001 的整项事故。
- 保存测试只证明 Fastify 注入／隔离 SQLite 与 Web 纯逻辑，不证明 Vue 组件、双窗口或浏览器原生确认。未运行产品全量测试、typecheck、生产构建、付费供应商或真实浏览器 E2E；这些不是本次文档与工具改动的通过条件。
- [CI 配置](../../../.github/workflows/spec.yml) 已纳入 Node 20/22/24 的 `spec:test` 与 `spec:check`；本轮实际结果来自本机 macOS，尚未观测远端 Ubuntu Actions 结果，不将本机通过写成 CI 已通过。
- VER-0001 的 PNG 历史执行仍待核对，原 `failed` 状态保留。新执行提供独立证据，不追认旧运行。
