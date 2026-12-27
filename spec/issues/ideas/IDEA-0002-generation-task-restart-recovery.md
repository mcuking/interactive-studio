---
id: IDEA-0002
type: idea
title: GenerationTask 的重启恢复、副作用与成本可观测性
status: inbox
date: 2026-12-27
summary: 验证持久生成任务在进程重启后如何恢复排队任务、处理遗留 running 与丢失的进程内重试定时器，并避免重复副作用和不可控成本。
related: [ADR-0006, VER-0001]
---

## 已知事实

- 见 [ADR-0006](../../decisions/ADR-0006-pluggable-executors-with-explicit-mock-fallback.md) 与 [SPEC-0001](../../specs/SPEC-0001-video-editor.md)：`apps/server/src/queue.ts` 的 `submitTask` 按 `kind` 选择已注册真实 executor，否则保留草稿默认；解析后的 prompt／参考图固定到 task，估算成本写入任务。执行成功或重试创建新任务时会重新估算而非沿用旧值。
- `apps/server/src/index.ts` 启动时调用 `pump()`；因此源码并非“只有提交时才推队列”。`store.ts` 的 `nextQueuedTask` 只取最早的 `queued`，`writeBack` 会写节点或资产，可能产生外部副作用；退避重试调度位于进程内 `setTimeout`，不是持久定时器。HTTP 取消只对排队任务生效，HTTP 重试只允许失败任务创建新 `submitTask`；没有证据表明运行中 executor 可被统一中止。
- 以上为源码核对；本轮未做重启、真实供应商或重复执行实验。持久化记录与启动扫描不等于恢复完整性。

## 可证伪假设

1. 在可控隔离进程里于 `running` 期间终止服务并重启，当前实现不会自动将遗留 `running` 变为可恢复状态，或会停在无明显退出路径的状态；若实际上会重置／重排，则观察其是否重复调用外部 executor 与重复 `writeBack`。
2. 在进程内退避等待期间重启，相应的新 task 可能尚未创建或只保留原失败记录，定时恢复语义与普通 `queued` 不同；若持久化记录足以精确定时恢复，则假设被证伪。
3. 现有任务字段只能提供估算，无法在没有外部账单或幂等标识时证明实际费用／exactly-once。若发现已有幂等键、持久恢复租约或账单对账，应据实修正假设。

## 范围与非目标

- 只用隔离 SQLite、临时目录、Mock 或可注入测试 executor；若未来需要真实付费 API，必须另行获得明确授权并给出预算，不在本 Idea 默认范围。
- 不清理任何已有数据库。不把 `GenerationTask` 恢复与 export job 启动恢复混为一谈；后者是独立机制，也不因此获得真实取消认证。
- 不预设必须引入外部队列。先量化本地单用户的真实缺口；若成立，再比较新 ADR 的备选与成本。

## 最小 spike 与预算

- 用子进程启动隔离服务或最小 queue harness，创建可在指定阶段暂停的测试 executor；在 queued、执行中、退避等待、成功写回各阶段终止进程，再以同一临时数据库重启，列出任务行、调度次数与写回结果。
- 检查取消 queued、失败后 HTTP retry 新 task、重试链与原记录关联、成本估算是否更新、是否缺少真实费用字段。工作量约一至两天，首次 spike 不接真实供应商。

## 晋升或淘汰判据

- 任一重复调用风险或不可恢复状态被独立观察确认，记录触发窗口、影响与最小修复选择；涉及任务所有权、运行中中止协议或外部服务幂等时另立 ADR，再开实现与验证。
- 若观察证明当前仅保证 queued 持久和有限重试且成本风险可接受，可将本 Idea 收敛为明确文档边界或淘汰，不将未测的重启能力写成承诺。E2E 恢复与真实付费账务不在同一次本地 spike 中冒充完成。
