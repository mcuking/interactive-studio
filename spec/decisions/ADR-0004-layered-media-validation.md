---
id: ADR-0004
type: adr
title: 按编辑预检、API 保存与导出重探分层校验媒体
status: accepted
date: 2026-12-27
summary: 结构检查、Web 编辑期真实探测缓存、API 结构加版本锁与导出独立 FFprobe 各司其职，任何前层成功都不能替代最终成片检查。
related: [SPEC-0001, INC-0001, VER-0001]
---

# ADR-0004：按编辑预检、API 保存与导出重探分层校验媒体

> **基线回溯建档**：依 `4b7c49a` 的共享校验、Web 预检、路由与真实渲染测试重建，不是历史会议记录。分层是信任边界，不表示每层执行同样检查。

## 背景、驱动因素与边界

EDL 可引用本地／远端视频、PNG、音频等。扩展名、MIME、URL 后缀或结构合法都不能证明可直接解码、流类型匹配或入出点合理。探测要启动 FFprobe 并读取／物化素材，成本高；若每次按键都做或只信缓存，会造成差体验与最终错误。证据在 `packages/shared` 归一与 `buildTimelinePlan`、`apps/web/src/lib/material-duration.ts`、`apps/server/src/media.ts`、`routes.ts`、`render.ts`。

## 备选方案及取舍

1. **只做共享结构／MIME／扩展名检查**。便宜且可即时，但无法识别伪装、缺流、坏素材与时长越界，最终才失败；Not enough。
2. **API 保存前也强制真实 FFprobe 并作为唯一检查**。可在早期拒绝坏 EDL，但增加保存延迟、无法改善编辑即时反馈，仍需导出时重探防止文件变化或直接数据路径；单独不够。
3. **Web 预检后信任缓存，导出不再检查**。省一次探测，却把浏览器／过期缓存变成成片权威，文件替换或绕过 Web 可产出错误；不采用。
4. **选择分层，导出独立重探作最终门禁**。每层成本与职责匹配；代价是 API 可直接存下未经真实 probe 的 EDL，直到导出才 `invalid_input`。

## 决定

归一与结构校验限制字段、类型、枚举与数值；Web 编辑期只探当前时间轴引用的非空视频、图片、音频素材，按 URL 去重并缓存成功／失败，检查中、失败、未知流或越界阻断保存，字幕与互动轨不探测。静态图片须无音轨、无内在时长，入点须为 0（最多 0.001 秒舍入余量），可从该点显示任意正时长；带时长叠层按真实长度约束。编辑探测比较容差按源码，完整探测值用于判定而非显示舍入值。

`PUT /api/nodes/:nodeId/timeline` 仅结构＋版本锁，不执行 FFprobe，缓存不替代服务端检查。`renderTimeline` 用真实 FFprobe 重探并校验素材；缺可解码流、长度未知或越界按源码返回 `invalid_input`。静帧分类依实际流与容器／编码，不仅依 URL；见 [INC-0001](../issues/incidents/INC-0001-still-image-probe-misclassification.md)。

## 后果

正面：编辑反馈即时且真实，保存不因媒体探测而变慢，最终不信任客户端缓存；故障能落到明确层次。负面：Web 缓存可能过期，需手动重探；直接 API 能保存 Web 会拦的越界 EDL，直到导出才失败；静帧／编码集合不是全集，新增编码可能误分类。

## 落地状态、迁移与复审触发条件

基线已实现 `media.ts` 的 `probeMediaFile`／`probeMediaUrl` 与静态图分类，routes probe 成功、失败及 finally 分支清理临时目录再响应；该清理只承诺响应的正常／异常分支，不证明进程崩溃自动清盘。`media-still.test.ts` 是用真实 FFmpeg 生成 PNG、脱敏 URL probe 的定向回归。若改流识别全集、缓存过期策略或保存时强制 probe，应另立 ADR 并更新 SPEC／测试。

## 证据与验证边界

`apps/server/src/media.ts`、`apps/web/src/lib/material-duration.ts`、`apps/server/src/render.ts`、`apps/server/src/media-still.test.ts`、[SPEC-0001](../specs/SPEC-0001-video-editor.md)。历史报告与 [INC-0001](../issues/incidents/INC-0001-still-image-probe-misclassification.md) 中的修复验收是历史证据；本轮实际执行范围与结果只写 [VER-0001](../issues/verifications/VER-0001-editor-contract-and-regression.md)。

## 取代关系

无。新增校验层或改变最终权威时另立 ADR。
