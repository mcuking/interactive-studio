---
id: ADR-0002
type: adr
title: 持久导出任务配进程内单活跃 worker
status: accepted
date: 2026-12-27
summary: 成片导出将任务存于 SQLite 并由服务进程内单 worker 串行调用真实 FFmpeg，持久化不等于多实例协调或子进程取消保证。
related: [SPEC-0001, ADR-0001, IDEA-0001, VER-0001]
---

# ADR-0002：持久导出任务配进程内单活跃 worker

> **基线回溯建档**：依 `4b7c49a` 的导出服务、路由、存储与真实集成测试回溯，不是历史会议或评审记录。决定已体现在代码，边界仍可能未验证。

## 背景、驱动因素与边界

FFmpeg 合成可能耗时数十秒且失败原因多样。HTTP 请求若同步等待会受超时、断连和重试困扰，用户也需要查询进度、取消和下载。项目定位本地优先，导出产物与任务适合保存在本机 SQLite 和文件目录。证据在 `apps/server/src/export-service.ts`、`apps/server/src/export-routes.ts`、`apps/server/src/store.ts` 与 `SPEC-0001` 导出契约。

## 备选方案及取舍

1. **同步 HTTP 请求内直接渲染并返回文件**。实现最少，但请求生命周期绑定渲染，刷新无法查询，取消和并发控制困难，耗时任务易重复占用 CPU；不选。
2. **纯内存任务队列**。查询方便，但进程退出即丢任务状态与产物登记；恢复能力弱于持久 job，不选。
3. **分布式 MQ 加多 worker 抢占**。可扩展吞吐与隔离，但需部署 broker、租约、幂等与共享存储，并增加本地启动成本；当前无多实例或生产规模证据，不采用。不是宣称永远不需要。
4. **选择 SQLite 持久 job 加进程内单 active worker**。串行控制本机 FFmpeg 资源并有可查询状态，代价是吞吐、worker 崩溃协调和主动取消需另行保证。

## 决定

导出 job 存 SQLite，服务进程内单 active worker 按持久队列串行处理；完成输出经最终 FFprobe／解码等校验后才标成功，并通过重命名 `.part.mp4` 发布成片。不可重试失败不自动重排；有限重试与退避按源码。等待中可取消 queued／running，保留进度与尝试信息；已结束任务不能被取消改回。启动与取消恢复以 `export-service.ts` 为准。它与 GenerationTask 是独立机制。

## 后果

正面：短请求提交、可轮询、可下载并保留下载 Range／附件语义；本地无需额外基础设施；最终验证避免仅凭 FFmpeg 退出即报成功。负面：吞吐受单 worker 限制，多实例会存在重复处理风险且未认证；SQLite 持久化不自动等于进程被杀后的安全清理。`apps/server/src/index.ts` 在 `onClose` 调用 `exportService.shutdown()` 并 `await exportService.whenIdle()`，注释声称终止活跃 FFmpeg／清理半成品，但注释不能证明实际操作系统的子进程退出或清盘效果。

## 落地状态、迁移与复审触发条件

基线代码已实现持久 job、状态／阶段、下载与真实 FFmpeg 多轨。真实子进程主动取消、超时退出、`.part.mp4` 与临时素材清理的隔离验证保留在 [IDEA-0001](../issues/ideas/IDEA-0001-real-ffmpeg-cancel-and-cleanup.md)。若需多实例、高吞吐或强取消语义，先以真实进程测试和部署需求评估，另立 ADR。

## 证据与验证边界

`apps/server/src/export-service.ts`、`export-routes.ts`、`index.ts`、[SPEC-0001](../specs/SPEC-0001-video-editor.md) 与 `apps/server/tests/export-real.test.ts`、`export-multitrack-real.test.ts`。注入 renderer 的单测只证状态转换／调用顺序，不证子进程实际终止或清理；真实导出样本只证对应录制片段。本轮实际结果以 [VER-0001](../issues/verifications/VER-0001-editor-contract-and-regression.md) 为准，不预填。

## 取代关系

无。取消失效或需要多 worker 时另立新 ADR 并保留本决策的代价分析。
