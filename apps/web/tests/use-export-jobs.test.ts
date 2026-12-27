import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExportJob } from '@interactive-studio/shared';
import { api } from '../src/api';
import { createExportJobs } from '../src/use-export-jobs';

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const job = (id: string, status: ExportJob['status']): ExportJob => ({
  id, projectId: 'p', kind: 'project', status, progress: status === 'running' ? 10 : 100,
  label: '成片', attempts: 1, createdAt: 1, updatedAt: 2,
}) as ExportJob;
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

describe('export job polling and actions', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('polls only while active, then stops after a terminal status', async () => {
    const get = vi.spyOn(api, 'get');
    get.mockResolvedValueOnce([job('one', 'queued')] as never)
      .mockResolvedValueOnce([job('one', 'running')] as never)
      .mockResolvedValueOnce([job('one', 'success')] as never);
    const feed = createExportJobs();
    feed.setProject('alpha');
    expect(get).not.toHaveBeenCalled();
    feed.mount();
    await flush();
    expect(feed.jobs.value[0].status).toBe('queued');
    expect(feed.active.value).toBe(true);
    await vi.advanceTimersByTimeAsync(799);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(get).toHaveBeenCalledTimes(2);
    expect(feed.jobs.value[0].status).toBe('running');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(get).toHaveBeenCalledTimes(3);
    expect(feed.active.value).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    feed.dispose();
  });

  it('ignores slow responses and failures from the previous project', async () => {
    const a = deferred<ExportJob[]>();
    const b = deferred<ExportJob[]>();
    const c = deferred<ExportJob[]>();
    const get = vi.spyOn(api, 'get');
    get.mockImplementationOnce(() => a.promise as never).mockImplementationOnce(() => b.promise as never).mockImplementationOnce(() => c.promise as never);
    const feed = createExportJobs();
    feed.setProject('alpha');
    feed.mount();
    feed.setProject('beta');
    expect(feed.jobs.value).toEqual([]);
    b.resolve([job('beta-job', 'queued')]);
    await flush();
    expect(feed.jobs.value.map(j => j.id)).toEqual(['beta-job']);
    a.resolve([job('alpha-job', 'running')]);
    await flush();
    expect(feed.jobs.value.map(j => j.id)).toEqual(['beta-job']);
    expect(feed.error.value).toBe('');
    await vi.advanceTimersByTimeAsync(800);
    expect(get).toHaveBeenCalledTimes(3);
    expect(get.mock.calls[2][0]).toBe('/projects/beta/exports');
    c.reject(new Error('beta offline'));
    await flush();
    expect(feed.error.value).toContain('beta offline');
    expect(feed.jobs.value.map(j => j.id)).toEqual(['beta-job']);
    expect(vi.getTimerCount()).toBe(1);
    feed.dispose();
  });

  it('ignores an older in-flight refresh and clears polling after dispose', async () => {
    const first = deferred<ExportJob[]>();
    const second = deferred<ExportJob[]>();
    const get = vi.spyOn(api, 'get').mockImplementationOnce(() => first.promise as never).mockImplementationOnce(() => second.promise as never);
    const feed = createExportJobs();
    feed.setProject('alpha');
    feed.mount();
    void feed.refresh();
    second.resolve([job('new', 'success')]);
    await flush();
    first.resolve([job('old', 'running')]);
    await flush();
    expect(feed.jobs.value.map(j => j.id)).toEqual(['new']);
    expect(vi.getTimerCount()).toBe(0);
    feed.dispose();
    expect(vi.getTimerCount()).toBe(0);
    const count = get.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(get).toHaveBeenCalledTimes(count);
  });

  it('retries a transient poll failure and clears only the poll error on recovery', async () => {
    const get = vi.spyOn(api, 'get');
    get.mockRejectedValueOnce(new Error('暂时离线')).mockResolvedValueOnce([job('ok', 'success')] as never);
    const feed = createExportJobs();
    feed.setProject('alpha');
    feed.mount();
    await flush();
    expect(feed.error.value).toBe('读取导出任务失败：暂时离线');
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(2499);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(get).toHaveBeenCalledTimes(2);
    expect(feed.error.value).toBe('');
    expect(feed.jobs.value[0].id).toBe('ok');
    expect(vi.getTimerCount()).toBe(0);
    feed.dispose();
  });

  it('rejects malformed lists without discarding the last valid jobs', async () => {
    const get = vi.spyOn(api, 'get');
    get.mockResolvedValueOnce([job('known', 'success')] as never).mockResolvedValueOnce({ data: [] } as never);
    const feed = createExportJobs();
    feed.setProject('alpha');
    feed.mount();
    await flush();
    void feed.refresh();
    await flush();
    expect(feed.jobs.value.map(j => j.id)).toEqual(['known']);
    expect(feed.error.value).toContain('列表格式无效');
    expect(vi.getTimerCount()).toBe(1);
    feed.dispose();
  });

  it('serializes submissions, sends the selected scope and keeps the action error across polls', async () => {
    const post = deferred<ExportJob>();
    const get = vi.spyOn(api, 'get').mockResolvedValue([job('idle', 'success')] as never);
    const send = vi.spyOn(api, 'post').mockImplementationOnce(() => post.promise as never).mockRejectedValueOnce(new Error('节点不可导出')).mockResolvedValue(job('draft', 'queued') as never);
    const feed = createExportJobs();
    feed.setProject('alpha');
    feed.mount();
    await flush();
    const first = feed.start('release', null, 'rel-1');
    const duplicate = feed.start('project', null, undefined);
    expect(feed.busy.value).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith('/projects/alpha/export', { quality: '720p', releaseId: 'rel-1' });
    post.resolve(job('new', 'queued'));
    await first;
    await duplicate;
    expect(feed.busy.value).toBe(false);
    expect(feed.notice.value).toContain('发布快照');
    expect(get).toHaveBeenCalledTimes(2);
    await feed.start('node', 'node/1', undefined);
    expect(feed.busy.value).toBe(false);
    expect(send).toHaveBeenLastCalledWith('/nodes/node%2F1/export', { quality: '720p' });
    expect(feed.error.value).toBe('提交导出失败：节点不可导出');
    await feed.refresh();
    expect(feed.error.value).toBe('提交导出失败：节点不可导出');
    expect(feed.notice.value).toBe('');
    await feed.start('node', null, undefined);
    expect(send).toHaveBeenCalledTimes(2);
    await feed.start('project', null, undefined);
    expect(send).toHaveBeenLastCalledWith('/projects/alpha/export', { quality: '720p' });
    expect(feed.notice.value).toBe('已提交项目草稿导出。');
    expect(feed.error.value).toBe('');
    feed.dispose();
  });

  it('lets a new project act while an old action settles without stale notice or busy changes', async () => {
    const oldPost = deferred<ExportJob>();
    const newPost = deferred<ExportJob>();
    const get = vi.spyOn(api, 'get').mockResolvedValue([] as never);
    const send = vi.spyOn(api, 'post').mockImplementationOnce(() => oldPost.promise as never).mockImplementationOnce(() => newPost.promise as never).mockResolvedValueOnce(job('retry', 'queued') as never);
    const feed = createExportJobs();
    feed.setProject('old');
    feed.mount();
    await flush();
    const oldAction = feed.start('project', null, undefined);
    feed.setProject('new');
    await flush();
    expect(feed.busy.value).toBe(false);
    const newAction = feed.start('project', null, undefined);
    expect(send).toHaveBeenLastCalledWith('/projects/new/export', { quality: '720p' });
    oldPost.resolve(job('stale', 'queued'));
    await oldAction;
    expect(feed.busy.value).toBe(true);
    expect(feed.notice.value).toBe('');
    expect(get).toHaveBeenCalledTimes(2);
    newPost.resolve(job('fresh', 'queued'));
    await newAction;
    expect(feed.busy.value).toBe(false);
    expect(feed.notice.value).toBe('已提交项目草稿导出。');
    expect(get).toHaveBeenLastCalledWith('/projects/new/exports');
    await feed.act('retry', 'retry');
    expect(send).toHaveBeenLastCalledWith('/exports/retry/retry');
    expect(feed.notice.value).toContain('新的重试任务');
    feed.dispose();
  });
});
