---
id: ADR-0001
type: adr
title: 原生主轨预览，服务端 FFmpeg 决定最终成片
status: accepted
date: 2026-12-27
summary: 浏览器用原生 video 近似预览主轨效果，多轨合成、验证与最终编码由服务端真实 FFmpeg 负责。
related: [SPEC-0001, INC-0001, IDEA-0003, VER-0001]
---

# ADR-0001：原生主轨预览，服务端 FFmpeg 决定最终成片

> **基线回溯建档**：本决定依 `4b7c49a` 的源码、测试、旧技术方案与编辑器契约重建，不是历史会议、评审或当时批准记录。`accepted` 表示它在基线已约束实现，不证明每个边界都通过本轮验证。

## 背景、驱动因素与边界

编辑器需要给片段入出点、转场与音量提供即时反馈，同时最终 mp4 要可重复生成并混合 PIP、静图、外挂音与字幕。浏览器 `<video>` 能直接解码常见源，无需把素材上传到渲染服务，也不必在浏览器运行 FFmpeg；但浏览器无法不引入大依赖地完成最终多轨合成、ASS 烧录和 AAC 限幅。证据是 `apps/web/src/components/TimelinePlayer.vue` 的原生视频播放，以及 `apps/server/src/render.ts` 的 FFmpeg 合成链路。

## 备选方案及取舍

1. **浏览器实时合成全部轨道作为成片**（WebCodecs／canvas／Web Audio）。可降低服务端负载且交互即时，但需处理编解码支持差异、音画同步、字幕样式、限幅与封装，质量测试矩阵显著扩张。当前仓库未实现这条路径；它是可评估的候选，不是有记录的历史否决。
2. **服务端逐帧预渲染供浏览器预览**。预览可与成片高度一致，但每次编辑都要等待渲染，增加存储与缓存失效复杂度，不适合作为主要编辑反馈。
3. **保持原生主轨预览，服务端 FFmpeg 为最终权威**。牺牲预览完整性，保留零额外渲染依赖的即时反馈与可信成片出口；基线选择此路。

## 决定

浏览器播放器只做主视频轨子集的原生播放、视觉入场／音频淡变近似预览；不把浏览器结果当作最终像素、时长、响度或封装保证。服务端以真实 FFmpeg／FFprobe 重新验证素材并渲染最终成片。`push` 在最终编码映射到 slide 兼容效果而非独立推移算法；`interaction` 轨只保存不导出。共享排程、结构与版本锁不能被简化为渲染正确性证明。

## 后果

正面：预览快速、最终出口与浏览器解耦，服务端可统一重探媒体并封装；PIP、字幕、混音等能力可在不增加 Web 依赖的前提下演进。负面：用户看到的并非全部最终轨道，push→slide 与限幅／AAC 过冲等有差异；服务端承担 CPU 与存储成本，且当前只会做进程内单 worker。质量只能按样本声明，见 [INC-0001](../issues/incidents/INC-0001-still-image-probe-misclassification.md) 与 [VER-0001](../issues/verifications/VER-0001-editor-contract-and-regression.md)。

## 落地状态、迁移与复审触发条件

基线已实现原生预览与真实 FFmpeg 导出；没有已落地的 WebCodecs／云渲染方案。若产品要求逐帧预览、真实浏览器验收或显著降低服务端成本，先做 [IDEA-0003](../issues/ideas/IDEA-0003-browser-e2e-and-multitrack-preview.md) 的隔离 spike，再以新 ADR 决定是否取代本决定。迁移时保留现有最终成片对照样本。

## 证据与验证边界

`apps/web/src/components/TimelinePlayer.vue`、`apps/web/src/lib/` 相关预览逻辑、`packages/shared` 时间轴排程、`apps/server/src/render.ts`、`apps/server/src/export-multitrack-real.test.ts` 与 [SPEC-0001](../specs/SPEC-0001-video-editor.md) 的预览／导出表。本轮未跑真实浏览器 E2E、画质或全字体认证；历史真实导出样本只证明对应输入。

## 取代关系

无。改变预览／渲染权威边界时新建 ADR，`supersedes: [ADR-0001]`，并将本文件保留为 `superseded`。
