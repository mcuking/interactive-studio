import { describe, expect, it, vi } from 'vitest';
import {
  KlingError, createKlingVideoExecutor, normalizeVideoDuration, type KlingConfig,
} from './executors-real.js';
import {
  BEIJING, DUMMY_KEY, JPEG_B64, PNG_B64, fakeFetch, instantDeps, jsonResponse,
  makeTask, pollFetch, requestHeaders, requestInit, testConfig,
} from './kling-test-utils.js';

const FRAME_URL = 'https://cdn.example.test/first-frame.png';
const STORYBOARD_URL = 'https://cdn.example.test/storyboard.jpg';
const VIDEO_URL = 'https://cdn.example.test/result.mp4';
const succeed = (url = VIDEO_URL) => ({ task_status: 'succeed', task_result: { videos: [{ url }] } });

function caughtError(error: unknown): KlingError {
  expect(error).toBeInstanceOf(KlingError);
  return error as KlingError;
}

async function rejection(promise: Promise<unknown>): Promise<KlingError> {
  try {
    await promise;
  } catch (error) {
    return caughtError(error);
  }
  throw new Error('expected executor to reject');
}

async function expectValidation(promise: Promise<unknown>): Promise<KlingError> {
  const error = await rejection(promise);
  expect(error.kind).toBe('validation');
  expect(error.retryable).toBe(false);
  expect(error.uncertain).toBe(false);
  return error;
}

describe('可灵视频：执行器元数据与请求契约', () => {
  it('名称/类型正确，默认估算为 v2 五秒档 20 积分', () => {
    const executor = createKlingVideoExecutor(testConfig(), instantDeps(fakeFetch(() => jsonResponse({})).fetchImpl));
    expect(executor.name).toBe('kling-video');
    expect(executor.kind).toBe('video');
    expect(executor.estimate(makeTask('video', {}, { refImages: [FRAME_URL] }))).toBe(20);
  });

  it.each([
    ['kling-v2-6', 'std', 5, '5'],
    ['kling-v2-6', 'pro', 7, '10'],
    ['kling-v2-5-turbo', 'std', 1, '5'],
    ['kling-v2-5-turbo', 'pro', 15, '10'],
    ['kling-v3', 'std', 3, '3'],
    ['kling-v3', 'pro', 11, '11'],
    ['kling-v3', 'pro', 15, '15'],
  ] as const)('%s / %s 请求 %ss → 发送 %ss，仅含六个白名单字段', async (videoModel, videoMode, requested, sent) => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingVideoExecutor(testConfig({ videoModel, videoMode }), instantDeps(fetchImpl));
    const progress = vi.fn();
    const task = makeTask('video', { durationSec: requested, storyboardUrl: STORYBOARD_URL }, { refImages: [FRAME_URL] });
    const result = await executor.execute(task, { onProgress: progress });
    expect(result).toEqual({ url: VIDEO_URL, data: { durationSec: Number(sent) } });
    expect(result.data).not.toHaveProperty('mock');
    expect(result.data).not.toHaveProperty('normalized');
    expect(mock).toHaveBeenCalledTimes(2);
    const init = requestInit(mock, 0);
    expect(String(mock.mock.calls[0]![0])).toBe(`${BEIJING}/v1/videos/image2video`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(requestHeaders(init).Authorization).toBe(`Bearer ${DUMMY_KEY}`);
    expect(requestHeaders(init)['Content-Type']).toBe('application/json');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      model_name: videoModel, mode: videoMode, prompt: 'a cinematic scene',
      image: STORYBOARD_URL, duration: sent, sound: 'off',
    });
    expect(Object.keys(body).sort()).toEqual(['duration', 'image', 'mode', 'model_name', 'prompt', 'sound']);
    expect(body).not.toHaveProperty('n');
    const pollInit = requestInit(mock, 1);
    expect(String(mock.mock.calls[1]![0])).toBe(`${BEIJING}/v1/videos/image2video/remote-task-1`);
    expect(pollInit.method).toBe('GET');
    expect(pollInit.body).toBeUndefined();
    expect(requestHeaders(pollInit).Authorization).toBe(`Bearer ${DUMMY_KEY}`);
  });

  it('resolvedPrompt 原样发送且按 Unicode code point 限 2500，不发送尾随空白裁剪版', async () => {
    const prompt = `  ${'😀'.repeat(2496)}  `;
    expect([...prompt].length).toBe(2500);
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingVideoExecutor(testConfig({ videoModel: 'kling-v3' }), instantDeps(fetchImpl));
    await executor.execute(makeTask('video', { durationSec: 4 }, { refImages: [FRAME_URL], prompt: 'ignored', resolvedPrompt: prompt }), { onProgress: vi.fn() });
    expect(JSON.parse(String(requestInit(mock, 0).body)).prompt).toBe(prompt);
  });

  it('resolvedPrompt 显式为 undefined 时按 nullish 回退 input.prompt', async () => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
    await executor.execute(makeTask('video', { durationSec: 5 }, { refImages: [FRAME_URL], prompt: 'raw prompt', resolvedPrompt: undefined }), { onProgress: vi.fn() });
    expect(JSON.parse(String(requestInit(mock, 0).body)).prompt).toBe('raw prompt');
  });

  it.each([
    ['空字符串', { prompt: '', refImages: [FRAME_URL] }],
    ['空白字符串', { prompt: ' \n\t ', refImages: [FRAME_URL] }],
    ['超长提示词', { prompt: 'x', resolvedPrompt: 'x'.repeat(2501), refImages: [FRAME_URL] }],
    ['显式空 resolvedPrompt 不回退 input.prompt', { prompt: 'fallback must not be used', resolvedPrompt: '', refImages: [FRAME_URL] }],
    ['显式空白 resolvedPrompt', { prompt: 'fallback must not be used', resolvedPrompt: '   ', refImages: [FRAME_URL] }],
    ['显式超长 resolvedPrompt', { prompt: 'short', resolvedPrompt: 'x'.repeat(2501), refImages: [FRAME_URL] }],
    ['非字符串 prompt', { prompt: 123, refImages: [FRAME_URL] }],
  ] as const)('提示词非法：%s，零请求且不回显提示词', async (_label, options) => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
    const task = makeTask('video', { durationSec: 5 }, options);
    const error = await expectValidation(executor.execute(task, { onProgress: vi.fn() }));
    expect(error.message).toContain('提示词');
    expect(error.message).not.toContain('fallback must not be used');
    expect(mock).not.toHaveBeenCalled();
  });

  it('时长默认值：缺省、显式 undefined、null 都按 5 秒；v2 发送 5，v3 也允许 5', async () => {
    for (const params of [{}, { durationSec: undefined }, { durationSec: null }] as Record<string, unknown>[]) {
      for (const videoModel of ['kling-v2-6', 'kling-v3'] as const) {
        const { mock, fetchImpl } = pollFetch([succeed()]);
        const executor = createKlingVideoExecutor(testConfig({ videoModel }), instantDeps(fetchImpl));
        const result = await executor.execute(makeTask('video', params, { refImages: [FRAME_URL] }), { onProgress: vi.fn() });
        expect(result.data).toEqual({ durationSec: 5 });
        expect(JSON.parse(String(requestInit(mock, 0).body)).duration).toBe('5');
      }
    }
  });

  it('v2 系列 1–15 秒全部映射到 5/10 档，且 normalized 准确', () => {
    for (const model of ['kling-v2-5-turbo', 'kling-v2-6'] as const) {
      for (let requested = 1; requested <= 15; requested++) {
        const expected = requested <= 5 ? 5 : 10;
        expect(normalizeVideoDuration(model, requested)).toEqual({ durationSec: expected, normalized: expected !== requested });
      }
    }
  });

  it('v3 3–15 整数秒原样执行，normalized 恒为 false；1/2 秒明确拒绝', () => {
    for (let requested = 3; requested <= 15; requested++) {
      expect(normalizeVideoDuration('kling-v3', requested)).toEqual({ durationSec: requested, normalized: false });
    }
    for (const bad of [1, 2]) {
      try {
        normalizeVideoDuration('kling-v3', bad);
        throw new Error('expected validation');
      } catch (error) {
        expect(caughtError(error).kind).toBe('validation');
      }
    }
  });

  it('纯数字字符串时长可用，发送仍为十进制字符串', async () => {
    for (const [raw, sent] of [['1', 5], ['5', 5], ['06', 10], ['15', 10]] as const) {
      const { mock, fetchImpl } = pollFetch([succeed()]);
      const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
      const result = await executor.execute(makeTask('video', { durationSec: raw }, { refImages: [FRAME_URL] }), { onProgress: vi.fn() });
      expect(result.data).toEqual({ durationSec: sent });
      const body = JSON.parse(String(requestInit(mock, 0).body)) as Record<string, unknown>;
      expect(body.duration).toBe(String(sent));
    }
  });

  it.each([
    ['NaN', Number.NaN], ['小数', 2.5], ['零', 0], ['负数', -1], ['超出上限', 16], ['带单位', '3s'],
    ['空字符串', ''], ['带空格数字', ' 5'], ['尾随空格', '5 '], ['小数数字字符串', '1.5'], ['负数数字字符串', '-1'],
    ['对象', {}], ['数组', []], ['布尔值', true], ['十六进制字符串', '0x5'], ['科学计数法', '1e1'],
    ['超长数字字符串', '9'.repeat(400)], ['数字字符串十六', '16'],
  ])('非法时长 %s 在零 fetch 前 validation', async (_label, durationSec) => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingVideoExecutor(testConfig({ videoModel: 'kling-v3' }), instantDeps(fetchImpl));
    const error = await expectValidation(executor.execute(makeTask('video', { durationSec }, { refImages: [FRAME_URL] }), { onProgress: vi.fn() }));
    expect(error.message).toContain('时长');
    expect(mock).not.toHaveBeenCalled();
  });

  it('v3 的 1/2 秒（数字或纯数字字符串）同样零 fetch 拒绝', async () => {
    for (const durationSec of [1, 2, '1', '2', '01']) {
      const { mock, fetchImpl } = pollFetch([succeed()]);
      const executor = createKlingVideoExecutor(testConfig({ videoModel: 'kling-v3' }), instantDeps(fetchImpl));
      const error = await expectValidation(executor.execute(makeTask('video', { durationSec }, { refImages: [FRAME_URL] }), { onProgress: vi.fn() }));
      expect(error.message).toContain('时长');
      expect(mock).not.toHaveBeenCalled();
    }
  });
});

describe('可灵视频：单首帧优先级与零请求校验', () => {
  it('非空 storyboardUrl 优先于参考图，原样发送；参考图不被发送', async () => {
    const storyboard = 'https://cdn.example.test/Storyboard.JPG?frame=1&size=2';
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
    await executor.execute(makeTask('video', { storyboardUrl: storyboard }, { refImages: [FRAME_URL, 'not-a-valid-second-ref'] }), { onProgress: vi.fn() });
    const body = JSON.parse(String(requestInit(mock, 0).body)) as Record<string, unknown>;
    expect(body.image).toBe(storyboard);
    expect(Object.keys(body).sort()).toEqual(['duration', 'image', 'mode', 'model_name', 'prompt', 'sound']);
    expect(JSON.stringify(body)).not.toContain(FRAME_URL);
    expect(body).not.toHaveProperty('refImages');
    expect(body).not.toHaveProperty('image_tail');
  });

  it('缺省/undefined/null/空字符串 storyboardUrl 回退第一张参考图；多参考图只发送首张', async () => {
    const variants = [{}, { storyboardUrl: undefined }, { storyboardUrl: null }, { storyboardUrl: '' }] as Record<string, unknown>[];
    for (const params of variants) {
      const { mock, fetchImpl } = pollFetch([succeed()]);
      const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
      await executor.execute(makeTask('video', params, { refImages: [FRAME_URL, 'invalid-second-ref'] }), { onProgress: vi.fn() });
      const body = JSON.parse(String(requestInit(mock, 0).body)) as Record<string, unknown>;
      expect(body.image).toBe(FRAME_URL);
      expect(body).not.toHaveProperty('refImages');
      expect(body).not.toHaveProperty('image_tail');
    }
  });

  it('storyboardUrl 可为合法 raw base64，未重编码且不带 data: 前缀', async () => {
    for (const raw of [PNG_B64, JPEG_B64]) {
      const { mock, fetchImpl } = pollFetch([succeed()]);
      const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
      await executor.execute(makeTask('video', { storyboardUrl: raw }), { onProgress: vi.fn() });
      expect(JSON.parse(String(requestInit(mock, 0).body)).image).toBe(raw);
    }
  });

  it.each([
    ['没有分镜且无参考图', {}, []],
    ['storyboardUrl undefined 且无参考图', { storyboardUrl: undefined }, []],
    ['storyboardUrl null 且无参考图', { storyboardUrl: null }, []],
    ['storyboardUrl 空串且无参考图', { storyboardUrl: '' }, []],
    ['参考图数组首项 null', {}, [null]],
    ['参考图数组首项 undefined', {}, [undefined]],
  ] as const)('缺少首帧：%s → validation、零请求、不降级文生视频', async (_label, params, refImages) => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
    const error = await expectValidation(executor.execute(makeTask('video', params, { refImages }), { onProgress: vi.fn() }));
    expect(error.message).toContain('首帧');
    expect(mock).not.toHaveBeenCalled();
  });

  it.each([
    ['空白 storyboard 不静默回退参考图', { storyboardUrl: '   ' }, [FRAME_URL]],
    ['storyboard URL 首尾带空白', { storyboardUrl: `  ${STORYBOARD_URL}  ` }, [FRAME_URL]],
    ['storyboard data URI', { storyboardUrl: `data:image/png;base64,${PNG_B64}` }, [FRAME_URL]],
    ['storyboard 非 http(s) scheme', { storyboardUrl: 'file:///etc/passwd' }, [FRAME_URL]],
    ['storyboard URL 带凭据', { storyboardUrl: 'https://user:pass@cdn.example.test/a.png' }, [FRAME_URL]],
    ['storyboard 内部空白', { storyboardUrl: 'https://cdn.example.test/a b.png' }, [FRAME_URL]],
    ['storyboard 对象', { storyboardUrl: { url: FRAME_URL } }, [FRAME_URL]],
    ['storyboard 数字', { storyboardUrl: 123 }, [FRAME_URL]],
    ['storyboard 非法 base64', { storyboardUrl: 'not base64!' }, [FRAME_URL]],
    ['storyboard 非 PNG/JPEG 魔数', { storyboardUrl: Buffer.from('GIF89a').toString('base64') }, [FRAME_URL]],
    ['参考图首项是 data URI', {}, [`data:image/png;base64,${PNG_B64}`]],
    ['参考图首项是数字', {}, [123]],
    ['参考图首项是对象', {}, [{ url: FRAME_URL }]],
    ['参考图首项为空字符串', {}, ['']],
  ] as const)('坏首帧：%s → validation、零请求', async (_label, params, refImages) => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
    const error = await expectValidation(executor.execute(makeTask('video', params, { refImages }), { onProgress: vi.fn() }));
    expect(error.message).toContain('首帧');
    expect(mock).not.toHaveBeenCalled();
  });

  it.each([
    ['字符串', FRAME_URL], ['数字', 123], ['对象', {}], ['null', null], ['undefined', undefined],
  ] as const)('非数组 refImages（%s）拒绝，报错保留 refImages 语义', async (_label, refImages) => {
    for (const params of [{ storyboardUrl: STORYBOARD_URL }, {}] as Record<string, unknown>[]) {
      const { mock, fetchImpl } = pollFetch([succeed()]);
      const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
      const error = await expectValidation(executor.execute(makeTask('video', params, { refImages }), { onProgress: vi.fn() }));
      expect(error.message).toContain('refImages');
      expect(mock).not.toHaveBeenCalled();
    }
  });
});

describe('可灵视频：估算、成功回传与任务失败', () => {
  it.each([
    ['kling-v2-6', 1, 20], ['kling-v2-6', 5, 20], ['kling-v2-6', 6, 40], ['kling-v2-6', 10, 40], ['kling-v2-6', 15, 40],
    ['kling-v3', 3, 20], ['kling-v3', 5, 20], ['kling-v3', 6, 40], ['kling-v3', 10, 40], ['kling-v3', 11, 60], ['kling-v3', 15, 60],
  ] as const)('估算 %s / %ss → %i 积分（向上取档后按每 5 秒 20 积分）', (videoModel, durationSec, points) => {
    const executor = createKlingVideoExecutor(testConfig({ videoModel }), instantDeps(fakeFetch(() => jsonResponse({})).fetchImpl));
    expect(executor.estimate(makeTask('video', { durationSec }))).toBe(points);
  });

  it.each([
    ['undefined', undefined], ['NaN', Number.NaN], ['小数', 2.5], ['零', 0], ['负数', -1], ['16 秒', 16], ['非法字符串', '3s'], ['对象', {}],
  ] as const)('估算对非法时长 %s 安全回落 20，不抛错', (_label, durationSec) => {
    for (const videoModel of ['kling-v2-6', 'kling-v3'] as const) {
      const executor = createKlingVideoExecutor(testConfig({ videoModel }), instantDeps(fakeFetch(() => jsonResponse({})).fetchImpl));
      const task = makeTask('video', durationSec === undefined ? {} : { durationSec });
      expect(executor.estimate(task)).toBe(20);
    }
  });

  it('估算 v3 1/2 秒非法时回落 20；v2 实际 10s 档估算 40', () => {
    const v3 = createKlingVideoExecutor(testConfig({ videoModel: 'kling-v3' }), instantDeps(fakeFetch(() => jsonResponse({})).fetchImpl));
    expect(v3.estimate(makeTask('video', { durationSec: 1 }))).toBe(20);
    const v2 = createKlingVideoExecutor(testConfig({ videoModel: 'kling-v2-6' }), instantDeps(fakeFetch(() => jsonResponse({})).fetchImpl));
    expect(v2.estimate(makeTask('video', { durationSec: 7 }))).toBe(40);
  });

  it('POST→GET 轮询，最终取 videos[0].url，进度成功才到 100', async () => {
    const progress: number[] = [];
    const { mock, fetchImpl } = pollFetch([
      { task_status: 'submitted', progress: 0 },
      { task_status: 'processing', progress: 40 },
      { task_status: 'processing', progress: 70 },
      succeed(),
    ], 'video-task-xyz');
    const executor = createKlingVideoExecutor(testConfig({ videoModel: 'kling-v2-5-turbo', videoMode: 'pro' }), instantDeps(fetchImpl));
    const result = await executor.execute(makeTask('video', { durationSec: 8 }, { refImages: [FRAME_URL] }), { onProgress: (pct) => progress.push(pct) });
    expect(result).toEqual({ url: VIDEO_URL, data: { durationSec: 10 } });
    expect(progress.at(-1)).toBe(100);
    expect(progress.slice(0, -1).every((pct) => pct < 100)).toBe(true);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(mock).toHaveBeenCalledTimes(5);
    expect(String(mock.mock.calls[1]![0])).toContain('/v1/videos/image2video/video-task-xyz');
    expect(String(mock.mock.calls[1]![0])).not.toContain('images');
  });

  it('成功响应缺少 videos / videos 为空 / URL 非 http(s) 均归 protocol，不发 100', async () => {
    for (const payload of [
      { task_status: 'succeed', task_result: {} },
      { task_status: 'succeed', task_result: { images: [{ url: VIDEO_URL }] } },
      { task_status: 'succeed', task_result: { videos: [] } },
      { task_status: 'succeed', task_result: { videos: [{ url: 'ftp://cdn.example.test/result.mp4' }], images: [{ url: VIDEO_URL }] } },
    ]) {
      const { fetchImpl } = pollFetch([payload]);
      const progress: number[] = [];
      const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
      const error = await rejection(executor.execute(makeTask('video', { durationSec: 5 }, { refImages: [FRAME_URL] }), { onProgress: (pct) => progress.push(pct) }));
      expect(error.kind).toBe('protocol');
      expect(error.retryable).toBe(false);
      expect(error.uncertain).toBe(false);
      expect(progress).not.toContain(100);
    }
    for (const first of [{}, { url: '' }, { url: 'ftp://cdn.example.test/result.mp4' }, { url: 'file:///tmp/result.mp4' }, { url: 123 }, null]) {
      const { fetchImpl } = pollFetch([{ task_status: 'succeed', task_result: { videos: [first] } }]);
      const progress: number[] = [];
      const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
      const error = await rejection(executor.execute(makeTask('video', {}, { refImages: [FRAME_URL] }), { onProgress: (pct) => progress.push(pct) }));
      expect(error.kind).toBe('protocol');
      expect(progress).not.toContain(100);
    }
  });

  it('多视频结果仅取 videos[0].url', async () => {
    const second = 'https://cdn.example.test/second.mp4';
    const { fetchImpl } = pollFetch([{ task_status: 'succeed', task_result: { images: [{ url: 'https://cdn.example.test/wrong.png' }], videos: [{ url: VIDEO_URL }, { url: second }] } }]);
    const executor = createKlingVideoExecutor(testConfig(), instantDeps(fetchImpl));
    await expect(executor.execute(makeTask('video', {}, { refImages: [FRAME_URL] }), { onProgress: vi.fn() })).resolves.toEqual({ url: VIDEO_URL, data: { durationSec: 5 } });
  });

  it('任务 failed 保留脱敏后的 task_status_msg，不重试且非不确定', async () => {
    const key = 'test-kling-dummy-VIDEO-SECRET';
    const { mock, fetchImpl } = fakeFetch((_url, _init, index) => index === 0
      ? jsonResponse({ code: 0, data: { task_id: 'video-fail-1' } })
      : jsonResponse({ code: 0, data: { task_status: 'failed', task_status_msg: `审核拒绝 ${key} Authorization: Bearer raw-video-token` } }));
    const progress: number[] = [];
    const executor = createKlingVideoExecutor(testConfig({ apiKey: key }), instantDeps(fetchImpl));
    const error = await rejection(executor.execute(makeTask('video', { durationSec: 5 }, { refImages: [FRAME_URL] }), { onProgress: (pct) => progress.push(pct) }));
    expect(error.kind).toBe('task');
    expect(error.retryable).toBe(false);
    expect(error.uncertain).toBe(false);
    expect(error.message).toContain('审核拒绝');
    expect(error.message).toContain('[REDACTED]');
    expect(error.message).not.toContain(key);
    expect(error.message).not.toContain('raw-video-token');
    expect(error.cause).toBeUndefined();
    expect(mock).toHaveBeenCalledTimes(2);
    expect(progress).not.toContain(100);
  });
});
