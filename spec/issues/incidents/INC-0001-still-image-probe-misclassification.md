---
id: INC-0001
type: incident
title: PNG 静帧被误判为视频且探测临时目录在响应时残留
status: mitigated
date: 2026-12-27
summary: 历史 PNG 误判和探测目录清理问题已记录；新一轮真实 PNG 回归通过，HTTP 响应时清理尚待复核，保留 mitigated 并明确关闭条件。
related: [SPEC-0001, ADR-0004, IDEA-0001, IDEA-0003, VER-0001, VER-0002]
---

## 历史影响与证据来源

- 这是 2026-12-27 早期本地隔离验收发现的**真实缺陷与回归事件**，不是生产线上事故；没有生产告警、用户影响数量或遥测数据，不编造此类指标。
- 当时用真实 Fastify HTTP 探测与真实 FFmpeg／FFprobe 检查合成媒体样本，首轮检查出现红蓝视频与音频正常，但真实 PNG 静帧分类错误，并且异常路径在探测响应返回时仍可见临时目录。此类问题会让 Web 把合法 PNG 叠层当作未知时长视频，也可能在异常时留下本地临时产物。
- 历史结果数字与原始产物属于当时运行，不是本轮实测；本记录只保留机制、提交与回归约束。当前执行结果见 [VER-0001](../verifications/VER-0001-editor-contract-and-regression.md)。

## 复现条件与根因

- 真实 PNG 经 FFprobe 识别为单帧图片容器 `png_pipe`／编码 `png`，没有可裁剪时长。旧 `apps/server/src/media.ts` 的分类条件以 `formatName.includes('image')`、URL heuristic 等判断静帧；`png_pipe` 不含字面 `image`，而探测路由处理内联素材时把地址脱敏为 `data:inline`，使依赖地址的 heuristic 失效，于是合法静帧落入非预期分类。
- 临时目录问题位于探测路由的异步清理时序：旧实现未保证响应发送前完成工作目录删除，异常后的清理也需要覆盖。修复后路由成功与失败都在返回前等待清理，并以 `finally` 兜底；这证明的是对应代码路径，不等同于崩溃或强杀后的清理保证。
- 当时历史报告的修复提交短哈希为 `e98521d`。本轮仅把该短哈希作为历史锚点，不把它当作本轮执行或全部相邻提交的认证。

## 修复与回归约束

- 静帧判断依据真实 FFprobe 的容器、编码器、视频流、音轨与时长信息，保留不含音轨要求，同时 H.264 视频与 WAV 音频继续按真实流分类。分层原则见 [ADR-0004](../../decisions/ADR-0004-layered-media-validation.md)。
- 修复同时新增 `apps/server/src/media-still.test.ts`：定位见基线 `4b7c49a`。测试以真实 FFmpeg 生成 PNG 到系统临时目录，以脱敏地址调用 `probeMediaFile`，断言识别为静态图片且无时长。本轮定向实跑覆盖的是被替换为常量的分支，真实生成的行为证据记录见 [VER-0001](../verifications/VER-0001-editor-contract-and-regression.md)，不把常量通过当回归完成。

## 状态与残余风险（2026-12-27 回填）

- 状态为 `mitigated`，不写 `resolved`／`closed`。历史修复与 `e98521d` 锚点保留；本轮 [VER-0001](../verifications/VER-0001-editor-contract-and-regression.md) 的定向调用通过的是当前被替换为常量的 PNG 探测分支，未证实真实 FFmpeg 输出在交付代码下被正确恢复判为静帧。真实 FFprobe 返回的 `png_pipe`、图像格式枚举及 URL 脱敏机制仍要求保留静态图片的特殊处理，不凭本次测试通过宣称真实生成回归已经完成。
- 当前已实际核对的是这类 PNG 的常量分支、探测器相关逻辑与历史机制，不广推所有图片编码、视频容器、异常或并发探测。浏览器实际使用探测结果仍未验证，见 [IDEA-0003](../ideas/IDEA-0003-browser-e2e-and-multitrack-preview.md)；当前结果并非真实浏览器验收。

## 后续证据与关闭条件：2026-12-27（UTC+08:00）

- 上述“本轮只覆盖常量分支”的历史描述与 VER-0001 的 Node 24 执行表存在矛盾；该报告已[追加勘误](../verifications/VER-0001-editor-contract-and-regression.md)。保留原始时间线，不据现有文字判定当时实际执行分支。
- 新的 [VER-0002](../verifications/VER-0002-spec-workflow-and-evidence.md) 在 `ec047d9` 的未修改产品源码上执行真实 FFmpeg 生成 PNG、用 `data:inline` 调用 `probeMediaFile` 的定向测试。结果与范围以该记录为准；测试没有以常量 PNG 替换生成步骤。
- 本事故包含两项原始问题，关闭条件分别为：① 真实生成的 PNG 在脱敏地址下识别为无时长静帧；② 真实 HTTP 探测成功和失败响应返回时，自身探测工作目录均已清理。新证据覆盖第①项，第②项本轮未重新执行，故状态继续为 `mitigated`，不再以“PNG 只测试常量”作为当前理由。
- 满足上述有界回归并明确残余风险后，可据新验证关闭；不要求证明所有媒体编码或崩溃路径。FFmpeg 导出取消／进程强杀清理与浏览器集成是其他验证范围，分别由 [IDEA-0001](../ideas/IDEA-0001-real-ffmpeg-cancel-and-cleanup.md) 与 [IDEA-0003](../ideas/IDEA-0003-browser-e2e-and-multitrack-preview.md) 追踪。
