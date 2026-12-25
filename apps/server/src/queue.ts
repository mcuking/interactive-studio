/**
 * 生成队列 worker（方案 §4.3）：
 * 单进程串行消费起步（Mock 场景足够），结构上保留多 worker 扩展点；
 * 失败自动重试 ≤3 次（指数退避），成功后回写节点/资产产物。
 */
import { store } from './store.js';
import { getExecutor, getRealExecutorByKind } from './executors.js';
import { assemblePrompt } from './prompt-assembler.js';
import { isRetryableError } from './retry-policy.js';
import type { GenerationTask, StoryNode } from '@interactive-studio/shared';

const MAX_RETRY = 3;
let running = false;

type TaskDraft = Omit<GenerationTask, 'id' | 'createdAt' | 'status' | 'progress' | 'costEstimate' | 'resolvedPrompt'>
  & { retryOf?: string };

/** 任务提交前的统一入口：装配 @引用 + 费用预估 */
export function submitTask(draft: TaskDraft): GenerationTask | { error: string } {
  // 优先用同 kind 的真实 executor（配置了 API key 时），否则用 draft 指定的（通常是 mock）
  const real = getRealExecutorByKind(draft.kind);
  const executorName = real?.name ?? draft.executor;
  const executor = getExecutor(executorName);
  if (!executor) return { error: `未知 executor: ${executorName}` };

  const assets = store.listAssets(draft.projectId);
  const resolved = assemblePrompt(draft.input.prompt, assets);

  const task = store.createTask({
    ...draft,
    executor: executorName,
    costEstimate: executor.estimate({ ...draft } as GenerationTask),
    input: { ...draft.input, refImages: resolved.referenceImages },
    resolvedPrompt: resolved.text,
  });
  void pump();
  return task;
}

/** 循环取 queued 任务执行；失败按 retryOf 链重试 */
export async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const task = store.nextQueuedTask();
      if (!task) break;
      await runTask(task);
    }
  } finally {
    running = false;
  }
}

async function runTask(task: GenerationTask): Promise<void> {
  const executor = getExecutor(task.executor);
  if (!executor) {
    store.updateTask(task.id, { status: 'failed', error: 'executor missing', finishedAt: Date.now() });
    return;
  }
  store.updateTask(task.id, { status: 'running', progress: 5 });
  try {
    const result = await executor.execute(task, {
      onProgress: (pct) => store.updateTask(task.id, { progress: pct }),
    });
    store.updateTask(task.id, {
      status: 'success', progress: 100, result,
      costActual: executor.estimate(task), finishedAt: Date.now(),
    });
    writeBack(task, result);
  } catch (err) {
    if (!isRetryableError(err)) {
      // 真实付费任务可能已经提交；不自动新建/排重试，保留原任务与清洗后的失败原因。
      store.updateTask(task.id, {
        status: 'failed', error: String(err), finishedAt: Date.now(),
      });
      return;
    }
    const retryCount = countRetries(task);
    if (retryCount < MAX_RETRY) {
      const delay = 1000 * 2 ** retryCount;
      setTimeout(() => {
        store.createTask({
          projectId: task.projectId, kind: task.kind, executor: task.executor,
          nodeId: task.nodeId, assetId: task.assetId, label: `${task.label} (重试${retryCount + 1})`,
          input: task.input, resolvedPrompt: task.resolvedPrompt,
          costEstimate: executor.estimate(task), retryOf: task.id,
        } as Parameters<typeof store.createTask>[0]);
        void pump();
      }, delay);
      store.updateTask(task.id, {
        status: 'failed', error: `${String(err)}；已排重试 ${retryCount + 1}/${MAX_RETRY}`,
        finishedAt: Date.now(),
      });
    } else {
      store.updateTask(task.id, {
        status: 'failed', error: `${String(err)}；重试 ${MAX_RETRY} 次均失败`,
        finishedAt: Date.now(),
      });
    }
  }
}

function countRetries(task: GenerationTask): number {
  let n = 0;
  let cur = task;
  while (cur.retryOf) {
    n++;
    const prev = store.getTask(cur.retryOf);
    if (!prev) break;
    cur = prev;
  }
  return n;
}

/** 任务成功后把产物写回业务实体 */
function writeBack(task: GenerationTask, result: { url?: string; text?: string; data?: unknown }): void {
  if (task.nodeId) {
    const node = store.getNode(task.nodeId);
    if (node) {
      if (task.kind === 'text' && task.executor === 'mock-shot-script') {
        node.shotScript = result.data as typeof node.shotScript;
        node.status = nextStatus(node.status, 'script_ready');
      } else if (task.kind === 'image') {
        node.storyboardUrl = result.url ?? null;
        node.status = nextStatus(node.status, 'image_ready');
      } else if (task.kind === 'video') {
        node.videoUrl = result.url ?? null;
        node.status = nextStatus(node.status, 'video_ready');
      }
      store.upsertNode(node);
    }
  }
  if (task.assetId && task.kind === 'image') {
    const asset = store.getAsset(task.assetId);
    if (asset && result.url) {
      const img = {
        id: `img_${Date.now().toString(36)}`,
        url: result.url,
        prompt: task.resolvedPrompt ?? task.input.prompt,
        createdAt: Date.now(),
      };
      asset.finalImages.push(img);
      if (!asset.primaryImageId) asset.primaryImageId = img.id;
      store.upsertAsset(asset);
    }
  }
}

const STATUS_ORDER = ['draft', 'script_ready', 'image_ready', 'video_ready'] as const;
function nextStatus<T extends typeof STATUS_ORDER[number]>(cur: T, next: T): T {
  return STATUS_ORDER.indexOf(next) > STATUS_ORDER.indexOf(cur) ? next : cur;
}
