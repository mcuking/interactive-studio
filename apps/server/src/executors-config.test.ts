import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GenerationTask } from '@interactive-studio/shared';
import {
  KLING_DEFAULT_BASE_URL, KLING_DEFAULT_POLL_INTERVAL_MS, KLING_DEFAULT_TIMEOUT_MS,
  KlingError, openaiImageExecutor, realExecutors, resolveKlingConfig,
} from './executors-real.js';
import { BEIJING, DUMMY_KEY } from './kling-test-utils.js';

const ENV_KEYS = [
  'KLING_API_KEY', 'KLING_BASE_URL', 'KLING_IMAGE_MODEL', 'KLING_VIDEO_MODEL', 'KLING_VIDEO_MODE',
  'KLING_POLL_INTERVAL_MS', 'KLING_TIMEOUT_MS', 'IMAGE_API_KEY', 'IMAGE_BASE_URL', 'IMAGE_MODEL',
] as const;
const original = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
function restoreEnv() {
  for (const k of ENV_KEYS) {
    const v = original[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
afterEach(() => {
  restoreEnv();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function baseEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { KLING_API_KEY: `  ${DUMMY_KEY}  `, ...overrides };
}

function configFailure(env: NodeJS.ProcessEnv): KlingError {
  try {
    resolveKlingConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(KlingError);
    expect((error as KlingError).kind).toBe('config');
    expect((error as KlingError).retryable).toBe(false);
    return error as KlingError;
  }
  throw new Error('expected configuration to fail');
}

describe('Kling 配置解析', () => {
  it('默认北京官方域、v2-1 图像、v2-6/std 视频与默认轮询预算', () => {
    expect(KLING_DEFAULT_BASE_URL).toBe(BEIJING);
    const env = baseEnv();
    const config = resolveKlingConfig(env);
    expect(config).toEqual({
      apiKey: DUMMY_KEY, baseUrl: BEIJING, imageModel: 'kling-v2-1', videoModel: 'kling-v2-6',
      videoMode: 'std', pollIntervalMs: KLING_DEFAULT_POLL_INTERVAL_MS, timeoutMs: KLING_DEFAULT_TIMEOUT_MS,
    });
    expect(env.KLING_API_KEY).toBe(`  ${DUMMY_KEY}  `);
    expect(env.KLING_BASE_URL).toBeUndefined();
  });

  it('合法选项、空白默认值与规范化 origin', () => {
    const config = resolveKlingConfig(baseEnv({
      KLING_BASE_URL: '  https://api-beijing.klingai.com/  ',
      KLING_IMAGE_MODEL: ' kling-v3 ',
      KLING_VIDEO_MODEL: ' kling-v2-5-turbo ',
      KLING_VIDEO_MODE: ' pro ',
      KLING_POLL_INTERVAL_MS: ' 250 ',
      KLING_TIMEOUT_MS: ' 36000000 ',
    }));
    expect(config).toMatchObject({
      baseUrl: BEIJING, imageModel: 'kling-v3', videoModel: 'kling-v2-5-turbo',
      videoMode: 'pro', pollIntervalMs: 250, timeoutMs: 36000000,
    });
    expect(resolveKlingConfig(baseEnv({ KLING_IMAGE_MODEL: ' ', KLING_VIDEO_MODEL: '  ', KLING_VIDEO_MODE: '' })))
      .toMatchObject({ imageModel: 'kling-v2-1', videoModel: 'kling-v2-6', videoMode: 'std' });
    expect(resolveKlingConfig(baseEnv({ KLING_VIDEO_MODEL: 'kling-v3', KLING_VIDEO_MODE: 'pro' })).videoModel).toBe('kling-v3');
    expect(resolveKlingConfig(baseEnv({ KLING_IMAGE_MODEL: 'kling-v3', KLING_VIDEO_MODE: 'std' })).imageModel).toBe('kling-v3');
  });

  it.each([undefined, '', '   '])('缺少或空白 KLING_API_KEY (%j) 显式失败且不回显', key => {
    const error = configFailure({ KLING_API_KEY: key });
    expect(error.message).toContain('KLING_API_KEY');
    expect(error.uncertain).toBe(false);
  });

  it.each([
    'not a url', 'http://api-beijing.klingai.com', 'https://api.klingai.com', 'https://api.kling.ai',
    'https://api-beijing.klingai.com/v1', 'https://api-beijing.klingai.com/?x=1',
    'https://api-beijing.klingai.com/#hash', 'https://user:pass@api-beijing.klingai.com',
    'https://api-beijing.klingai.com:8443', 'https://api-beijing.klingai.com.evil.test',
    'https://evil.test/api-beijing.klingai.com',
  ])('拒绝非白名单/带路径凭据或非 HTTPS 的地址：%s', bad => {
    const error = configFailure(baseEnv({ KLING_BASE_URL: bad }));
    expect(error.message).toContain('KLING_BASE_URL');
    expect(error.message).not.toContain('pass@');
  });

  it.each([
    ['KLING_IMAGE_MODEL', 'kling-v1'], ['KLING_IMAGE_MODEL', 'KLING-V2-1'],
    ['KLING_VIDEO_MODEL', 'kling-v1-6'], ['KLING_VIDEO_MODEL', 'kling-v2-1'],
    ['KLING_VIDEO_MODE', '4k'], ['KLING_VIDEO_MODE', 'STD'], ['KLING_VIDEO_MODE', 'standard'],
  ])('拒绝未知 %s=%s，不静默回退', (key, value) => {
    const error = configFailure(baseEnv({ [key]: value }));
    expect(error.message).toContain(key);
  });

  it.each(['0', '-1', '1.5', '1e3', 'abc', '5ms', 'Infinity', '9007199254740992', ''])('拒绝非法轮询间隔值 %j（空值除外）', value => {
    const env = baseEnv({ KLING_POLL_INTERVAL_MS: value });
    if (value === '') expect(resolveKlingConfig(env).pollIntervalMs).toBe(KLING_DEFAULT_POLL_INTERVAL_MS);
    else expect(configFailure(env).message).toContain('KLING_POLL_INTERVAL_MS');
  });

  it('正整数边界与毫秒上限', () => {
    expect(resolveKlingConfig(baseEnv({ KLING_POLL_INTERVAL_MS: '1', KLING_TIMEOUT_MS: '1' })))
      .toMatchObject({ pollIntervalMs: 1, timeoutMs: 1 });
    expect(resolveKlingConfig(baseEnv({ KLING_POLL_INTERVAL_MS: '3600000', KLING_TIMEOUT_MS: '86400000' })))
      .toMatchObject({ pollIntervalMs: 3600000, timeoutMs: 86400000 });
    expect(configFailure(baseEnv({ KLING_POLL_INTERVAL_MS: '3600001' })).message).toContain('KLING_POLL_INTERVAL_MS');
    expect(configFailure(baseEnv({ KLING_TIMEOUT_MS: '86400001' })).message).toContain('KLING_TIMEOUT_MS');
    expect(configFailure(baseEnv({ KLING_TIMEOUT_MS: '1.5' })).message).toContain('KLING_TIMEOUT_MS');
  });
});

describe('真实 executor 选择矩阵', () => {
  function setSelectionEnv(klingKey: string | undefined, imageKey: string | undefined, extra: NodeJS.ProcessEnv = {}) {
    if (klingKey === undefined) delete process.env.KLING_API_KEY; else process.env.KLING_API_KEY = klingKey;
    if (imageKey === undefined) delete process.env.IMAGE_API_KEY; else process.env.IMAGE_API_KEY = imageKey;
    delete process.env.KLING_IMAGE_MODEL;
    delete process.env.KLING_VIDEO_MODEL;
    delete process.env.KLING_VIDEO_MODE;
    process.env.KLING_BASE_URL = BEIJING;
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
  const names = () => realExecutors().map(e => e.name);

  it('仅可灵：视频 + 可灵图像', () => {
    setSelectionEnv(DUMMY_KEY, '');
    const list = realExecutors();
    expect(list.map(e => [e.name, e.kind])).toEqual([['kling-video', 'video'], ['kling-image', 'image']]);
    expect(list.map(e => e.estimate({} as never))).toEqual([20, 5]);
  });

  it('可灵 + IMAGE_API_KEY：视频用可灵，图片用 OpenAI 兼容', () => {
    setSelectionEnv(DUMMY_KEY, 'test-image-dummy');
    expect(names()).toEqual(['kling-video', 'openai-image']);
  });

  it('仅 IMAGE_API_KEY：只启用 OpenAI 兼容图像', () => {
    setSelectionEnv('', 'test-image-dummy');
    expect(realExecutors().map(e => [e.name, e.kind])).toEqual([['openai-image', 'image']]);
    setSelectionEnv('   ', 'test-image-dummy');
    expect(names()).toEqual(['openai-image']);
  });

  it('全空或仅空白 Key：不启用任何真实 executor，也不解析无效可灵配置', () => {
    for (const [k, i] of [[undefined, undefined], ['', ''], ['   ', '\t\n']] as const) {
      setSelectionEnv(k, i, { KLING_BASE_URL: 'https://evil.test', KLING_IMAGE_MODEL: 'bad' });
      expect(names()).toEqual([]);
    }
  });

  it('可灵 Key 有效但配置非法时显式抛错，不静默降级', () => {
    setSelectionEnv(DUMMY_KEY, '', { KLING_VIDEO_MODE: '4k' });
    expect(() => realExecutors()).toThrow(KlingError);
    setSelectionEnv(DUMMY_KEY, '', { KLING_BASE_URL: 'https://evil.test' });
    expect(() => realExecutors()).toThrow(KlingError);
  });

  it('每次调用重新读取环境，启动注册后变化可见', () => {
    setSelectionEnv('', '');
    expect(names()).toEqual([]);
    setSelectionEnv(DUMMY_KEY, '');
    expect(names()).toEqual(['kling-video', 'kling-image']);
    setSelectionEnv(DUMMY_KEY, 'test-image-dummy');
    expect(names()).toEqual(['kling-video', 'openai-image']);
    setSelectionEnv('', '');
    expect(names()).toEqual([]);
  });
});

describe('OpenAI 兼容图像执行器安全边界', () => {
  const task = {
    id: 't', projectId: 'p', kind: 'image', executor: 'openai-image', label: 'x',
    input: { prompt: 'p', refImages: [], params: { aspectRatio: '16:9' } },
    resolvedPrompt: 'p', status: 'queued', progress: 0, costEstimate: 5, createdAt: 0,
  } as unknown as GenerationTask;
  const ctx = () => ({ onProgress: vi.fn() });

  it('空白 IMAGE_API_KEY 直接失败且零 fetch', async () => {
    process.env.IMAGE_API_KEY = '   ';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(openaiImageExecutor.execute(task, ctx())).rejects.toThrow('IMAGE_API_KEY');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('非 2xx 不泄露响应正文/Key/Authorization，且不使用异常 cause', async () => {
    process.env.IMAGE_API_KEY = 'test-openai-dummy-SECRET';
    process.env.IMAGE_BASE_URL = 'https://images.example.test/v1';
    process.env.IMAGE_MODEL = 'test-model';
    const fetchMock = vi.fn(async () => new Response(
      `gateway echo test-openai-dummy-SECRET Authorization: Bearer test-openai-dummy-SECRET`, { status: 503 },
    ));
    vi.stubGlobal('fetch', fetchMock);
    const progress = vi.fn();
    let caught: unknown;
    try {
      await openaiImageExecutor.execute(task, { onProgress: progress });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const error = caught as Error;
    expect(error.message).toContain('HTTP 503');
    expect(error.message).not.toContain('SECRET');
    expect(error.message).not.toContain('gateway');
    expect(error.message).not.toContain('Bearer');
    expect(error.cause).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenCalledWith(30);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toEqual({ model: 'test-model', prompt: 'p', n: 1, size: '1792x1024' });
  });

  it('成功响应校验 JSON/URL 后报 100；缺 URL 或非 http URL 安全失败', async () => {
    process.env.IMAGE_API_KEY = 'test-openai-dummy';
    process.env.IMAGE_BASE_URL = 'https://images.example.test/v1';
    const ok = vi.fn(async () => Response.json({ data: [{ url: 'https://cdn.example.test/image.png' }] }));
    vi.stubGlobal('fetch', ok);
    const progress = vi.fn();
    await expect(openaiImageExecutor.execute(task, { onProgress: progress }))
      .resolves.toEqual({ url: 'https://cdn.example.test/image.png', data: {} });
    expect(progress.mock.calls.map(c => c[0])).toEqual([30, 100]);
    for (const [body, status] of [
      ['not json', 200], [JSON.stringify({ data: [] }), 200],
      [JSON.stringify({ data: [{ url: 'file:///etc/passwd' }] }), 200],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
      const events: number[] = [];
      await expect(openaiImageExecutor.execute(task, { onProgress: p => events.push(p) })).rejects.toThrow('响应格式异常');
      expect(events).toEqual([30]);
    }
  });

  it('竖屏尺寸沿用既有行为', async () => {
    process.env.IMAGE_API_KEY = 'test-openai-dummy';
    process.env.IMAGE_BASE_URL = 'https://images.example.test/v1';
    process.env.IMAGE_MODEL = 'test-model';
    const fetchMock = vi.fn(async () => Response.json({ data: [{ url: 'https://cdn.example.test/a.png' }] }));
    vi.stubGlobal('fetch', fetchMock);
    await openaiImageExecutor.execute({
      ...task, input: { prompt: 'p', refImages: [], params: { aspectRatio: '9:16' } },
    }, ctx());
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toMatchObject({ size: '1024x1792' });
  });
});
