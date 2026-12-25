import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GenerationTask } from '@interactive-studio/shared';
import { getExecutor, mockVideoExecutor } from './executors.js';
import { MOCK_VIDEO_DURATION_SEC, MOCK_VIDEO_URL } from './mock-media.js';

const task = (params: Record<string, unknown> = {}): GenerationTask => ({
  id: 't1', projectId: 'p1', kind: 'video', executor: 'mock-video', label: '节点1.1 视频',
  input: { prompt: '雨夜街道', refImages: [], params }, status: 'running', progress: 0,
  costEstimate: 20, createdAt: 0,
});

afterEach(() => vi.useRealTimers());

describe('Mock 视频 executor：真实离线 MP4 素材', () => {
  it('注册在 registry，按任务进度上报并最终 100', async () => {
    expect(getExecutor('mock-video')).toBe(mockVideoExecutor);
    expect(mockVideoExecutor.name).toBe('mock-video');
    expect(mockVideoExecutor.kind).toBe('video');
    expect(mockVideoExecutor.estimate(task())).toBe(20);
    vi.useFakeTimers();
    const progress: number[] = [];
    const pending = mockVideoExecutor.execute(task({ durationSec: 5 }), { onProgress: p => progress.push(p) });
    await vi.advanceTimersByTimeAsync(5000);
    await pending;
    expect(progress).toEqual([10, 26, 42, 58, 74, 90, 100]);
  });

  it('返回可 Range 播放的 MP4 地址与素材实际时长，同时保留请求时长供对照', async () => {
    vi.useFakeTimers();
    const pending = mockVideoExecutor.execute(task({ durationSec: 5 }), { onProgress: () => {} });
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result).toEqual({
      url: MOCK_VIDEO_URL,
      data: { durationSec: MOCK_VIDEO_DURATION_SEC, requestedDurationSec: 5, mock: true },
    });
    expect(result.url).toBe('/api/media/mock-video.mp4');
    expect(MOCK_VIDEO_DURATION_SEC).toBe(8);
  });

  it('未传 durationSec 时请求时长默认 5，但实际时长仍为 8；不发起任何网络请求', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    vi.useFakeTimers();
    const pending = mockVideoExecutor.execute(task(), { onProgress: () => {} });
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect((result.data as { requestedDurationSec: number }).requestedDurationSec).toBe(5);
    expect((result.data as { durationSec: number }).durationSec).toBe(8);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
