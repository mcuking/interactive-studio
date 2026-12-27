---
id: ADR-0007
type: adr
title: 发布冻结快照，自动导出是独立副作用
status: accepted
date: 2026-12-27
summary: 审核通过的发布冻结内容快照供播放与存档绑定，自动入队成片失败不回滚发布；冻结不是密码学不可变或安全认证。
related: [ADR-0002, ADR-0005, SPEC-0001, VER-0001]
---

# ADR-0007：发布冻结快照，自动导出是独立副作用

> **基线回溯建档**：依 `4b7c49a` 的 `routes.ts`、`store.ts`、`review.ts`、`play-state.ts`、导出路由与旧编辑器文档重建，不是历史会议、评审或批准记录。

## 背景、驱动因素与边界

作品是可编辑剧情树，而玩家应看到审核通过的版本，存档与统计也要可解释。导出依赖 FFmpeg／磁盘／可能重试，若与发布绑成同一事务，外部耗时资源失败会让发布状态不确定或阻塞上架。证据在 `routes.ts` 发布／播放路由、`store.createRelease`、`export-routes.ts` 的 `enqueueReleaseExport` 以及 SPEC 发布播放节。

## 备选方案及取舍

1. **让发布页直接实时引用可变项目树**。省去快照复制，但后续编辑会改变已发布作品，旧存档与统计失去稳定语境；不采用。
2. **发布时同步导出，失败就不发布或回滚**。成片看似必然就绪，但渲染耗时、可重试失败与临时资源错误被耦合进发布可用性，重试还可能产生多份产物；不采用。
3. **冻结通过审核的 release，并把成片入队作为可独立失败的副作用**。发布能快速完成、玩家版本稳定，代价是已发布不等于已生成成片，需独立查询导出状态。

## 决定

发布时先校验树；机审通过（approved）生成不可变语义的 release 快照，并标记作品为 published；被驳回（rejected）不触发自动导出。若 `EXPORT_AUTO_ON_PUBLISH` 未禁用，在发布时自动入队项目／release 成片导出；入队或后续导出失败不回滚已发布事实。Play 优先消费保存的有效 EDL（`isPlayableTimeline`），否则回退旧 source；播放只读已冻结 release。saves 与统计绑定 release／playerKey，按 `play-state.ts` 的白名单处理输入。

## 后果

正面：编辑中的树不会污染已审核版本；存档可追溯到稳定版本；导出失败可独立重试／排查，不造成发布状态回滚。负面：用户发布后可能还要等待或修复导出；快照只是审核内容状态，不是密码学不可变、永久保存策略或备份；重复自动导出、失败的观测需按实际实现。机审 `review.ts` 为规则占位，通过不代表安全、版权或内容质量；`play-state.ts` 白名单不证明整体认证。没有生产认证声明。

## 落地状态、迁移与复审触发条件

基线路由与存储已实现快照、播放与可选自动导出。若需强一致发布即出片、不可变审计、人工审核工作流或生产鉴权，另立 ADR 与真实验证，不改写本回溯决定。

## 证据与验证边界

`apps/server/src/routes.ts` 的发布、播放与 saves 路由，`apps/server/src/store.ts` 的 release、`export-routes.ts`、`review.ts`、`play-state.ts`、`apps/web` Play 消费路径与 [SPEC-0001](../specs/SPEC-0001-video-editor.md)。本轮实际执行与未覆盖范围见 [VER-0001](../issues/verifications/VER-0001-editor-contract-and-regression.md)；单元测试或文档不证明真实浏览器完整播放、安全审核或生产可靠性。

## 取代关系

无。更改冻结内容、播放版本选择或发布／导出耦合方式时新建 ADR，保留旧决定历史。
