import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  KlingError, abortableSleep, createKlingImageExecutor, createKlingVideoExecutor,
} from './executors-real.js';
import {
  DUMMY_KEY, fakeFetch, instantDeps, jsonResponse, makeTask, pollFetch, requestInit, testConfig,
} from './kling-test-utils.js';

const FRAME_URL = 'https://cdn.example.test/frame.png';

async function captureError(promise: Promise<unknown>): Promise<KlingError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(KlingError);
    return error as KlingError;
  }
  throw new Error('expected executor to reject');
}

/** 仅断言错误对象自身可序列化/可打印的公开字段，不复述任何真实凭据。 */
function expectSafeError(error: KlingError, expectedKind: KlingError['kind']): void {
  expect(error.name).toBe('KlingError');
  expect(error.kind).toBe(expectedKind);
  expect(error.retryable).toBe(false);
  expect(error.uncertain).toBe(true);
  expect(error.cause).toBeUndefined();
  const printable = `${String(error)} ${JSON.stringify({ message: error.message, name: error.name, kind: error.kind })}`;
  expect(printable).not.toContain(DUMMY_KEY);
  expect(printable).not.toContain(encodeURIComponent(DUMMY_KEY));
  expect(printable).not.toContain('socket closed');
  expect(printable).not.toContain('request cancelled');
  expect(printable).not.toContain('Authorization');
  expect(printable).not.toContain('Bearer');
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('可灵真实执行器的失败语义（全部依赖注入，零真实网络）', () => {
  it.each([
    ['image', makeTask('image', { aspect: '16:9' })],
    ['video', makeTask('video', { storyboardUrl: FRAME_URL, durationSec: 5 })],
  ] as const)('%s：POST 网络拒绝只报固定脱敏 network 错误，仅投递一次', async (kind, task) => {
    const rawError = new Error(`socket closed ${DUMMY_KEY} ${encodeURIComponent(DUMMY_KEY)}`);
    rawError.name = 'RawUpstreamFailure';
    const { mock, fetchImpl } = fakeFetch(() => { throw rawError; });
    const sleep = vi.fn(async () => {});
    const executor = kind === 'image'
      ? createKlingImageExecutor(testConfig(), instantDeps(fetchImpl, { sleep }))
      : createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl, { sleep }));
    const onProgress = vi.fn();

    const error = await captureError(executor.execute(task, { onProgress }));

    expectSafeError(error, 'network');
    expect(error.message).toContain('网络异常或连接中断');
    expect(error.message).toContain('结果尚未确认');
    expect(error.message).toContain('勿盲目重复提交');
    expect(error.httpStatus).toBeUndefined();
    expect(mock).toHaveBeenCalledTimes(1);
    expect(requestInit(mock, 0).method).toBe('POST');
    expect(sleep).not.toHaveBeenCalled();
    expect(onProgress).not.toHaveBeenCalled();
  });

  it('POST 超时（真实短定时器触发 signal abort）：timeout + uncertain，不轮询也不重试', async () => {
    let capturedSignal: AbortSignal | undefined;
    const { mock, fetchImpl } = fakeFetch((_url, init) => new Promise<Response>((_resolve, reject) => {
      capturedSignal = init.signal ?? undefined;
      const fail = () => reject(new Error(`socket closed while aborting ${DUMMY_KEY}`));
      if (capturedSignal?.aborted) fail();
      else capturedSignal?.addEventListener('abort', fail, { once: true });
    }));
    const sleep = vi.fn(async () => {});
    const executor = createKlingImageExecutor(
      testConfig({ timeoutMs: 25, pollIntervalMs: 10 }),
      instantDeps(fetchImpl, { sleep }),
    );

    const error = await captureError(executor.execute(makeTask('image', { aspect: '16:9' }), { onProgress: vi.fn() }));

    expectSafeError(error, 'timeout');
    expect(error.message).toContain('任务超时');
    expect(error.message).toContain('勿盲目重复提交');
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(true);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(requestInit(mock, 0).method).toBe('POST');
    expect(sleep).not.toHaveBeenCalled();
  });

  it('外部 signal 预先取消：零网络请求、零 sleep，返回 aborted + uncertain', async () => {
    const controller = new AbortController();
    controller.abort();
    const { mock, fetchImpl } = fakeFetch(() => { throw new Error('must not be called'); });
    const sleep = vi.fn(async () => {});
    const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl, { sleep }));

    const error = await captureError(executor.execute(
      makeTask('video', { storyboardUrl: FRAME_URL, durationSec: 5 }),
      { onProgress: vi.fn(), signal: controller.signal },
    ));

    expectSafeError(error, 'aborted');
    expect(error.message).toContain('已取消');
    expect(error.message).toContain('勿盲目重复提交');
    expect(mock).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('POST 进行中被外部取消：不透传含密钥的原始 Error，仅一次请求', async () => {
    const controller = new AbortController();
    const { mock, fetchImpl } = fakeFetch(() => {
      controller.abort();
      throw new Error(`request cancelled by caller ${DUMMY_KEY}`);
    });
    const sleep = vi.fn(async () => {});
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl, { sleep }));

    const error = await captureError(executor.execute(makeTask('image', { aspect: '16:9' }), {
      onProgress: vi.fn(), signal: controller.signal,
    }));

    expectSafeError(error, 'aborted');
    expect(error.message).toContain('已取消');
    expect(mock).toHaveBeenCalledTimes(1);
    expect(requestInit(mock, 0).method).toBe('POST');
    expect(sleep).not.toHaveBeenCalled();
  });

  it('轮询超时按注入时钟收敛：POST 仅一次，sleep 依次等待 60ms/40ms，不误报 100%', async () => {
    let now = 0;
    const { mock, fetchImpl } = pollFetch([
      { task_status: 'processing', progress: 10 },
    ]);
    const sleep = vi.fn(async (ms: number) => { now += ms; });
    const executor = createKlingImageExecutor(
      testConfig({ timeoutMs: 100, pollIntervalMs: 60 }),
      instantDeps(fetchImpl, { sleep, now: () => now }),
    );
    const onProgress = vi.fn();

    const error = await captureError(executor.execute(makeTask('image', { aspect: '16:9' }), { onProgress }));

    expectSafeError(error, 'timeout');
    expect(error.message).toContain('任务超时');
    expect(error.httpStatus).toBeUndefined();
    // POST 之后按注入时钟在 0ms/60ms/100ms 各查询一次；边界处只读查询，绝不再次 POST。
    expect(mock).toHaveBeenCalledTimes(4);
    expect(requestInit(mock, 0).method).toBe('POST');
    expect(requestInit(mock, 1).method).toBe('GET');
    expect(requestInit(mock, 2).method).toBe('GET');
    expect(requestInit(mock, 3).method).toBe('GET');
    expect(String(mock.mock.calls[0]![0])).toBe('https://api-beijing.klingai.com/v1/images/generations');
    expect(String(mock.mock.calls[1]![0])).toBe('https://api-beijing.klingai.com/v1/images/generations/remote-task-1');
    expect(String(mock.mock.calls[2]![0])).toBe('https://api-beijing.klingai.com/v1/images/generations/remote-task-1');
    expect(String(mock.mock.calls[3]![0])).toBe('https://api-beijing.klingai.com/v1/images/generations/remote-task-1');
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([60, 40]);
    expect(onProgress.mock.calls).toEqual([[10]]);
    expect(now).toBe(100);
  });

  it('轮询等待中外部取消：aborted + uncertain，仅 POST 与 GET 各一次，后续不再查询', async () => {
    const controller = new AbortController();
    const url = 'https://cdn.example.test/never-finished.png';
    const { mock, fetchImpl } = pollFetch([
      { task_status: 'processing', progress: 42 },
      { task_status: 'succeed', task_result: { images: [{ url }] } },
    ]);
    const sleep = vi.fn(async (_ms: number, _signal?: AbortSignal) => { controller.abort(); });
    const executor = createKlingImageExecutor(
      testConfig({ timeoutMs: 5000, pollIntervalMs: 60 }),
      instantDeps(fetchImpl, { sleep }),
    );
    const onProgress = vi.fn();

    const error = await captureError(executor.execute(makeTask('image', { aspect: '16:9' }), {
      onProgress, signal: controller.signal,
    }));

    expectSafeError(error, 'aborted');
    expect(error.message).toContain('已取消');
    expect(error.message).toContain('勿盲目重复提交');
    expect(mock).toHaveBeenCalledTimes(2);
    expect(requestInit(mock, 0).method).toBe('POST');
    expect(requestInit(mock, 1).method).toBe('GET');
    expect(String(mock.mock.calls[1]![0])).toBe('https://api-beijing.klingai.com/v1/images/generations/remote-task-1');
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls[0]![0]).toBe(60);
    expect(onProgress.mock.calls).toEqual([[42]]);
  });
});

describe('abortableSleep 定时器与监听器生命周期（fake timers）', () => {
  it('正常到点只 resolve 一次，清除 timer 并移除 abort listener', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, 'addEventListener');
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
    const state = { settled: false };
    const pending = abortableSleep(100, controller.signal);
    void pending.then(() => { state.settled = true; });

    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(addSpy.mock.calls[0]![2]).toEqual({ once: true });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(99);
    expect(state.settled).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBeUndefined();
    expect(state.settled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy.mock.calls[0]![1]).toBe(addSpy.mock.calls[0]![1]);

    // 完成后再次触发 abort 不应影响已落定的 Promise。
    controller.abort();
    await expect(pending).resolves.toBeUndefined();
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('等待中 abort 立即 reject 并清理 timer，不留下延迟回调', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, 'addEventListener');
    const pending = abortableSleep(10_000, controller.signal);
    const rejection = expect(pending).rejects.toThrow('aborted');
    expect(vi.getTimerCount()).toBe(1);
    expect(addSpy.mock.calls[0]![2]).toEqual({ once: true });

    controller.abort();
    await rejection;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).rejects.toThrow('aborted');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('signal 已预先取消：直接 reject，不创建 timer 也不注册 listener', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort();
    const addSpy = vi.spyOn(controller.signal, 'addEventListener');
    const timerSpy = vi.spyOn(globalThis, 'setTimeout');

    await expect(abortableSleep(500, controller.signal)).rejects.toThrow('aborted');

    expect(addSpy).not.toHaveBeenCalled();
    expect(timerSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    timerSpy.mockRestore();
    addSpy.mockRestore();
  });
});
