import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerationTask, Project, StoryNode } from '@interactive-studio/shared';
import { registerExecutor, type Executor } from './executors.js';
import { createKlingImageExecutor } from './executors-real.js';
import { fakeFetch, instantDeps, testConfig } from './kling-test-utils.js';
import { submitTask } from './queue.js';
import { store } from './store.js';

const registered = new Set<string>();

function install(executor: Executor): void {
  registerExecutor(executor);
  registered.add(executor.name);
}

function newProject(): Project {
  return store.createProject({
    title: '队列测试项目', idea: '离线验证', aspect: '16:9', style: '写实',
    variables: [], status: 'draft',
  });
}

function makeNode(projectId: string, overrides: Partial<StoryNode> = {}): StoryNode {
  return {
    id: 'queue-node', projectId, sceneNo: '1.1', title: '开场', sceneDesc: '雨夜街道',
    dialogues: [], options: [], isStart: true, isEnding: false, position: { x: 0, y: 0 },
    status: 'image_ready', shotScript: null, storyboardUrl: 'https://cdn.example.test/frame.png',
    videoUrl: null, interactions: [], ...overrides,
  };
}

async function flushMicrotasks(rounds = 24): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const name of registered) {
    // Registry 无删除 API；换成无关 kind，避免残留的非 mock executor 影响后续用例。
    registerExecutor({ name, kind: 'tts', estimate: () => 0, execute: async () => ({}) });
  }
  registered.clear();
});

describe('生成队列：真实 executor 接入与失败策略', () => {
  it('视频任务按 kind 选用真实 executor，成功后写回节点并记录实际费用', async () => {
    const project = newProject();
    const node = makeNode(project.id);
    store.upsertNode(node);
    const videoUrl = 'https://cdn.example.test/video.mp4';
    const execute = vi.fn(async (_task: GenerationTask, ctx: { onProgress(pct: number): void }) => {
      ctx.onProgress(35);
      return { url: videoUrl, data: { durationSec: 10 } };
    });
    const estimate = vi.fn(() => 25);
    install({ name: 'queue-fake-video', kind: 'video', estimate, execute });

    const submitted = submitTask({
      projectId: project.id, nodeId: node.id, kind: 'video', executor: 'mock-video',
      label: '节点1.1 视频', input: { prompt: '雨夜慢镜头', refImages: [], params: { durationSec: 10 } },
    });
    expect('error' in submitted).toBe(false);
    if ('error' in submitted) return;
    await flushMicrotasks();

    const task = store.getTask(submitted.id);
    expect(task).toMatchObject({
      executor: 'queue-fake-video', status: 'success', progress: 100,
      result: { url: videoUrl, data: { durationSec: 10 } }, costEstimate: 25, costActual: 25,
    });
    expect(task?.error).toBeUndefined();
    expect(typeof task?.finishedAt).toBe('number');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![0].executor).toBe('queue-fake-video');
    expect(execute.mock.calls[0]![0].input.prompt).toBe('雨夜慢镜头');
    expect(estimate).toHaveBeenCalledTimes(2);
    expect(store.getNode(node.id)).toMatchObject({
      status: 'video_ready', videoUrl, storyboardUrl: node.storyboardUrl,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('图片与视频各自选择同 kind 的真实 executor，互不串用', async () => {
    const project = newProject();
    const imgUrl = 'https://cdn.example.test/image.png';
    const vidUrl = 'https://cdn.example.test/from-video.mp4';
    const imageExecute = vi.fn(async (_task: GenerationTask, ctx: { onProgress(pct: number): void }) => {
      ctx.onProgress(60);
      return { url: imgUrl, data: {} };
    });
    const videoExecute = vi.fn(async () => ({ url: vidUrl, data: { durationSec: 5 } }));
    install({ name: 'queue-fake-image', kind: 'image', estimate: () => 5, execute: imageExecute });
    install({ name: 'queue-fake-video', kind: 'video', estimate: () => 20, execute: videoExecute });

    const imageTask = submitTask({
      projectId: project.id, kind: 'image', executor: 'mock-image', label: '图片',
      input: { prompt: '一张图', refImages: [], params: { aspect: '16:9' } },
    });
    const videoTask = submitTask({
      projectId: project.id, kind: 'video', executor: 'mock-video', label: '视频',
      input: { prompt: '一段视频', refImages: [], params: { durationSec: 5 } },
    });
    expect('error' in imageTask || 'error' in videoTask).toBe(false);
    if ('error' in imageTask || 'error' in videoTask) return;
    await flushMicrotasks();

    expect(imageExecute).toHaveBeenCalledTimes(1);
    expect(videoExecute).toHaveBeenCalledTimes(1);
    expect(store.getTask(imageTask.id)).toMatchObject({
      executor: 'queue-fake-image', status: 'success', progress: 100, result: { url: imgUrl },
    });
    expect(store.getTask(videoTask.id)).toMatchObject({
      executor: 'queue-fake-video', status: 'success', progress: 100, result: { url: vidUrl },
    });
  });

  it('可灵执行器失败（注入网络错误）立即终止：不建重试子任务、不建 timer、不泄露密钥', async () => {
    const project = newProject();
    const { mock, fetchImpl } = fakeFetch((_url, _init, index) => {
      if (index !== 0) throw new Error('unexpected extra request');
      throw new Error(`socket closed at POST for secret test-kling-dummy-DO-NOT-USE`);
    });
    const sleep = vi.fn(async () => {});
    install(createKlingImageExecutor(testConfig(), instantDeps(fetchImpl, { sleep })));

    const submitted = submitTask({
      projectId: project.id, kind: 'image', executor: 'mock-image', label: '可灵图片',
      input: { prompt: '一张图', refImages: [], params: { aspect: '16:9' } },
    });
    expect('error' in submitted).toBe(false);
    if ('error' in submitted) return;
    await flushMicrotasks();

    const tasks = store.listTasks(project.id);
    expect(tasks).toHaveLength(1);
    const task = store.getTask(submitted.id);
    expect(task).toMatchObject({ executor: 'kling-image', status: 'failed', progress: 5 });
    expect(task?.error).toContain('KlingError');
    expect(task?.error).not.toContain('test-kling-dummy-DO-NOT-USE');
    expect(task?.error).not.toContain('socket closed');
    expect(task?.error).not.toContain('；已排重试');
    expect(task?.error).not.toContain('重试 3 次均失败');
    expect(typeof task?.finishedAt).toBe('number');
    expect(task?.result).toBeUndefined();
    expect(mock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('普通 Error 维持指数退避 1s/2s/4s，最多 3 次重试后停止', async () => {
    const project = newProject();
    const execute = vi.fn(async () => { throw new Error('temporary upstream offline'); });
    install({ name: 'queue-fake-video', kind: 'video', estimate: () => 20, execute });
    const submitted = submitTask({
      projectId: project.id, kind: 'video', executor: 'mock-video', label: '会重试的任务',
      input: { prompt: '一段视频', refImages: [], params: { durationSec: 5 } },
    });
    expect('error' in submitted).toBe(false);
    if ('error' in submitted) return;

    await flushMicrotasks();
    expect(store.getTask(submitted.id)?.status).toBe('failed');
    expect(store.getTask(submitted.id)?.error).toContain('已排重试 1/3');
    expect(store.listTasks(project.id)).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(999);
    await flushMicrotasks();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.listTasks(project.id)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.listTasks(project.id)).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1999);
    await flushMicrotasks();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.listTasks(project.id)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(execute).toHaveBeenCalledTimes(3);
    expect(store.listTasks(project.id)).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(3999);
    await flushMicrotasks();
    expect(execute).toHaveBeenCalledTimes(3);
    expect(store.listTasks(project.id)).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(execute).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);

    const tasks = store.listTasks(project.id);
    expect(tasks).toHaveLength(4);
    expect(tasks.every((t) => t.status === 'failed' && t.executor === 'queue-fake-video')).toBe(true);
    expect(tasks.every((t) => t.costEstimate === 20 && t.costActual === undefined)).toBe(true);
    const chain = [...tasks].reverse();
    expect(chain[0]!.id).toBe(submitted.id);
    expect(chain[0]!.retryOf).toBeUndefined();
    for (let i = 1; i < chain.length; i++) {
      expect(chain[i]!.retryOf).toBe(chain[i - 1]!.id);
      // 每次排重试都在触发它的任务标题后追加标记，历史链保持可追溯。
      expect(chain[i]!.label).toBe(`${chain[i - 1]!.label} (重试${i})`);
    }
    expect(chain.map((t) => t.label)).toEqual([
      '会重试的任务', '会重试的任务 (重试1)', '会重试的任务 (重试1) (重试2)',
      '会重试的任务 (重试1) (重试2) (重试3)',
    ]);
    expect(chain[0]!.error).toContain('已排重试 1/3');
    expect(chain[1]!.error).toContain('已排重试 2/3');
    expect(chain[2]!.error).toContain('已排重试 3/3');
    expect(chain[3]!.error).toContain('重试 3 次均失败');
    expect(chain.every((t) => t.error?.includes('temporary upstream offline'))).toBe(true);
  });
});
