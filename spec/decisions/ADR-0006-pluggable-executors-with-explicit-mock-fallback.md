---
id: ADR-0006
type: adr
title: 可插拔执行器、显式 Mock 与精确限定失败回退
status: accepted
date: 2026-12-27
summary: 生成任务按类型选真实 executor 或默认 Mock，付费生成失败按 retryable 判定重试或终止且绝不降级 Mock；仅特定剧本 LLM 路由异常回退 Mock。
related: [IDEA-0002, VER-0001]
---

# ADR-0006：可插拔执行器、显式 Mock 与精确限定失败回退

> **基线回溯建档**：依 `4b7c49a` 的 `queue.ts`、`executors*.ts`、`retry-policy.ts`、`llm.ts`、`routes.ts` 与配置重建，不是当时评审或批准记录。本决定区分路由回退与生成队列重试；两者不能混称自动降级。

## 背景、驱动因素与边界

无密钥时 Mock 让创作流程与测试可离线运行；真实供应商需要模型、密钥、计费与特定失败语义。若失败无提示地切 Mock，会把付费结果变成低质量占位；若对所有错误无脑重试，又可能重复计费。证据在 `apps/server/src/executors-real.ts`、`queue.ts`、`retry-policy.ts`、`llm.ts` 与 `routes.ts`。

## 备选方案及取舍

1. **只保留 Mock**。适合测试但无法验证真实工作流。基线默认 Mock，同时已有按环境配置的真实适配器，不能把旧的“还需接真实模型”当成现状。
2. **失败全部回退 Mock**。流程看似不中断，但用户会把占位当真实生成且掩盖配置或供应商故障；只对明确设计的剧本 LLM 路由保留这种降级，GenerationTask 不采用。
3. **所有真实失败一律不重试**。最保守，但瞬时网络／轮询失败无法恢复；当前只对显式 `retryable=false` 立即终止，Kling 属此类，并不存在覆盖所有付费适配器的统一 no-retry 承诺。
4. **选择显式注册与精确重试**：默认 Mock，真实按配置；错误按可重试性决策，重试仍用同一真实 executor，永不自动降级。

## 决定

- `realExecutors()` 读取当前环境注册真实执行器：配置 `KLING_API_KEY` 注册 `kling-video`，未配置 `IMAGE_API_KEY` 时再注册 `kling-image`；配置 `IMAGE_API_KEY` 注册 `openai-image`（缺 key 时 execute 抛普通 Error）；否则由 `executors.ts` 默认 Mock。Kling 无效配置显式报错，不静默切别家或 Mock。默认模型、允许选项与 env 见 `apps/server/.env.example` 和源码，不把示例当上线验收。
- `submitTask` 用真实 executor 按 `kind` 覆盖显式 draft executor，因而 `submitStageTask` 指定 `mock-image`／`mock-video`／`mock-shot-script` 不保证最终运行 Mock。入队固定 executor 与解析后的 prompt／参考图，重试新 task 及实际成功重新计算 `costEstimate`／`costActual`；它们是 executor 估计，不是供应商账单。
- `isRetryableError` 仅当 error 是非 null 对象且 `retryable === false` 时判不可重试；普通 `Error` 与 Mock 抛错仍可重试。不可重试时原 task 立即 `failed`、不建重试。其余失败时原 task 立即 `failed` 并标已排重试，经进程内 `setTimeout` 以 `retryOf` 建同 executor 新 task，`MAX_RETRY=3`，指数退避，新 task 再次 `pump()`。因此可重试失败可能再次调用真实付费服务，但不换 Mock；Kling 的 `KlingError` 显式不可重试，超时／取消时结果未确认，不能盲目重提。`openai-image` 的普通 Error 仍可能走此重试链。
- LLM 网关在无 `LLM_API_KEY` 时 `USE_MOCK_LLM` 为真。`routes.ts` 中策划、大纲问题、大纲、剧情树分镜文本生成与 NPC 对话在真实调用异常时按各自 catch 回退 Mock；真实与回退的剧情树均先 `validateTree`，有 error 拒绝。`generateStructured` 向兼容接口请求 `json_schema strict:true` 且解析失败可重试，但自身仅 `JSON.parse` 后作类型断言，没有独立完整运行时语义 schema 验证保证。不能把上述 routes 的回退推广到其他 LLM 或图／视频。

## 后果

正面：无密钥离线流程可用，真实能力可插件式注册，付费生成失败不会悄悄换成占位产物，Kling 显式防重复提交。负面：配置与路径行为有差异，用户可能不直观理解 fallback／retry；可重试真实调用可能产生多次费用；解析错误只有事后可观测。真实供应商质量、SLA、费用与计费均未验收，注入或 fake timer 只证明控制流，Mock 不代表真实结果。

## 落地状态、迁移与复审触发条件

基线已注册并实现这些路径。进程重启时的持久 queued 消费与内存 timer 重试丢失等问题尚未经隔离验证，见 [IDEA-0002](../issues/ideas/IDEA-0002-generation-task-restart-recovery.md)；本轮不改产品，也不把注释当保证。若改变重试分类、提供统一计费上限或供应商回退，须另立 ADR 并更新 SPEC／测试。

## 证据与验证边界

`apps/server/src/executors.ts`、`executors-real.ts`、`queue.ts`、`retry-policy.ts`、`llm.ts`、`routes.ts`、`store.ts`、`apps/server/.env.example` 与相关现有测试。本轮运行真实 FFmpeg 样本不证明外部供应商，且未调用真实 API；实际命令与结果见 [VER-0001](../issues/verifications/VER-0001-editor-contract-and-regression.md)。

## 取代关系

无。改变可重试定义、默认后端或回退策略时新建 ADR 并回填取代链。
