---
id: ADR-0005
type: adr
title: 本地优先采用 SQLite WAL 与文件素材
status: accepted
date: 2026-12-27
summary: 基线以单机 SQLite WAL、本地文件与远端 URL 支撑快速本地运行；早期云化和多实例蓝图未被采纳或验证。
related: [ADR-0002, ADR-0007, SPEC-0001, VER-0001]
---

# ADR-0005：本地优先采用 SQLite WAL 与文件素材

> **基线回溯建档**：根据 `4b7c49a` 的 `store.ts`、依赖与早期技术方案重建。早期文档中的候选没有被记录为正式否决或 accepted；本文件只澄清基线已经采用哪种形态。

## 背景、驱动因素与边界

项目目标是本机可运行的互动影游创作与导出，单用户开发／评审路径需要简单启动与持久化。`package.json` 使用 better-sqlite3，`apps/server/src/store.ts` 以 SQLite 表保存 JSON 实体并提供索引列，`apps/server/src/env.ts`／存储初始化配置 WAL。早期 `docs/tech-design.md` 讨论 MySQL／PostgreSQL、Redis／Kafka、对象存储／CDN、向量库与多模型网关；那些是历史愿景与候选，不能当成已实施拓扑。

## 备选方案及取舍

1. **早期云端蓝图（关系库＋缓存／消息队列＋对象存储／CDN 等）**。适合多实例与大规模伸缩的假设，但本地需要外部服务、迁移、认证和运维，当前无法以仓库证据证明其必要；保留为背景，不采用。
2. **纯内存／文件粗粒度状态**。启动最省，但任务、版本与发布需要结构化查询及事务；缺事务和索引会放大并发覆盖，不采用。
3. **选择 SQLite WAL＋JSON 实体行＋本地素材目录与远端 URL**。无需额外服务即可事务持久并查询，适合单机；不宣称具备生产级多实例、高可用、备份迁移或通用下载鉴权。

## 决定

当前架构以本地优先为约束：SQLite WAL 是控制面持久化，素材可为本机生成文件或既有远端 URL；服务以单进程形态运行。存储层抽象与表结构按源码，不把早期设计文档当作数据库迁移计划。外部云功能只有经新 ADR 与验证才可进入架构。

## 后果

正面：本地启动和集成测试直接、事务可保护时间轴版本和发布快照、SQLite 文件便于检查；不强依赖账号或云资源。负面：多实例共享、并发吞吐、容灾、细粒度权限与跨设备同步未解决；本地 DB／文件也可能包含隐私数据，不应提交。注释里的“迁 PG”仅意向，无迁移实现或目标指标。

## 落地状态、迁移与复审触发条件

已落实现状与源码一致；早期设计保持历史背景。若确有生产部署、备份恢复目标或多用户需求，先量化负载与隔离模型，另立 ADR 并给出迁移／回滚；本轮不发起该工作。

## 证据与验证边界

`package.json`、`apps/server/src/store.ts` 的初始化与导出任务查询、`apps/server/.env.example`、`apps/server/src/env.ts`、`apps/server/src/executors-real.ts` 的环境注册、`docs/tech-design.md` 与 [SPEC-0001](../specs/SPEC-0001-video-editor.md)。本轮是结构／代码回溯，不等于容量、耐久或认证测试；实际运行记录见 [VER-0001](../issues/verifications/VER-0001-editor-contract-and-regression.md)。

## 取代关系

无。如果云化方案被正式提出，应新建 ADR 说明取代范围；不得把本文件或旧技术方案改写成已批准云架构。
