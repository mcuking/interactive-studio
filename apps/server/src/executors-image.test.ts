import { describe, expect, it, vi } from 'vitest';
import {
  KLING_IMAGE_RATIOS, KLING_MAX_IMAGE_BYTES, KLING_MAX_PROMPT_CHARS,
  KlingError, createKlingImageExecutor,
  type KlingRuntimeDependencies,
} from './executors-real.js';
import {
  BEIJING, DUMMY_KEY, JPEG_B64, PNG_B64, fakeFetch, instantDeps, jsonResponse,
  makeTask, pollFetch, requestHeaders, requestInit, testConfig,
} from './kling-test-utils.js';

const IMAGE_URL = 'https://cdn.example.test/result.png';
const succeed = (url = IMAGE_URL) => ({ task_status: 'succeed', task_result: { images: [{ url }] } });

function expectValidation(error: unknown): KlingError {
  expect(error).toBeInstanceOf(KlingError);
  const typed = error as KlingError;
  expect(typed.kind).toBe('validation');
  expect(typed.retryable).toBe(false);
  expect(typed.uncertain).toBe(false);
  return typed;
}

async function rejected(promise: Promise<unknown>): Promise<KlingError> {
  try {
    await promise;
  } catch (error) {
    return expectValidation(error);
  }
  throw new Error('expected executor to reject');
}

describe('可灵图像：请求、轮询与进度', () => {
  it('文生图 POST body 精确、Bearer raw Key、轮询进度单调且校验成功后才 100', async () => {
    const { mock, fetchImpl } = pollFetch([
      { task_status: 'submitted', progress: 0 },
      { task_status: 'processing', progress: 50 },
      { task_status: 'processing', progress: 20 },
      { task_status: 'processing', progress: 150 },
      succeed(),
    ], 'remote-task-1');
    const sleep = vi.fn(async (_ms: number, _signal?: AbortSignal) => {});
    const deps: KlingRuntimeDependencies = { fetchImpl, sleep, now: () => 1000 };
    const executor = createKlingImageExecutor(testConfig({ pollIntervalMs: 7 }), deps);
    expect(executor.name).toBe('kling-image');
    expect(executor.kind).toBe('image');
    expect(executor.estimate(makeTask('image'))).toBe(5);
    const progress: number[] = [];
    const result = await executor.execute(makeTask('image'), { onProgress: p => progress.push(p) });
    expect(result).toEqual({ url: IMAGE_URL, data: {} });
    expect(progress).toEqual([50, 99, 100]);
    expect(sleep).toHaveBeenCalledTimes(4);
    for (const call of sleep.mock.calls) expect(call[0]).toBe(7);
    expect(mock).toHaveBeenCalledTimes(6);

    const create = requestInit(mock, 0);
    expect(mock.mock.calls[0]?.[0]).toBe(`${BEIJING}/v1/images/generations`);
    expect(create.method).toBe('POST');
    expect(create.redirect).toBe('error');
    expect(create.signal).toBeInstanceOf(AbortSignal);
    expect(createHeaders(create)).toEqual({
      Accept: 'application/json', Authorization: `Bearer ${DUMMY_KEY}`, 'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(create.body))).toEqual({
      model_name: 'kling-v2-1', prompt: 'a cinematic scene', n: 1, aspect_ratio: '16:9',
    });
    expect(Object.keys(JSON.parse(String(create.body))).sort()).toEqual(['aspect_ratio', 'model_name', 'n', 'prompt']);

    for (let i = 1; i < mock.mock.calls.length; i++) {
      const query = requestInit(mock, i);
      expect(mock.mock.calls[i]?.[0]).toBe(`${BEIJING}/v1/images/generations/remote-task-1`);
      expect(query.method).toBe('GET');
      expect(query.redirect).toBe('error');
      expect('body' in query).toBe(false);
      expect(requestHeaders(query)).toEqual({ Accept: 'application/json', Authorization: `Bearer ${DUMMY_KEY}` });
    }
  });

  function createHeaders(init: RequestInit): Record<string, string> {
    return requestHeaders(init);
  }

  it('task_id 查询路径按 URI 组件编码，resolvedPrompt 优先于原始 prompt', async () => {
    const taskId = '任务/id+1';
    const { mock, fetchImpl } = pollFetch([succeed()], taskId);
    const task = makeTask('image', {}, { prompt: '原始 prompt', resolvedPrompt: '已解析的 prompt' });
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    await expect(executor.execute(task, { onProgress: vi.fn() })).resolves.toEqual({ url: IMAGE_URL, data: {} });
    expect(mock.mock.calls[1]?.[0]).toBe(`${BEIJING}/v1/images/generations/${encodeURIComponent(taskId)}`);
    expect(JSON.parse(String(requestInit(mock, 0).body)).prompt).toBe('已解析的 prompt');
  });

  it('自定义模型/比例透传，params.aspect 回退与默认比例正确', async () => {
    for (const ratio of KLING_IMAGE_RATIOS) {
      const { mock, fetchImpl } = pollFetch([succeed()]);
      const executor = createKlingImageExecutor(testConfig({ imageModel: 'kling-v3' }), instantDeps(fetchImpl));
      await executor.execute(makeTask('image', { aspectRatio: ratio }), { onProgress: vi.fn() });
      expect(JSON.parse(String(requestInit(mock, 0).body))).toEqual({
        model_name: 'kling-v3', prompt: 'a cinematic scene', n: 1, aspect_ratio: ratio,
      });
    }
    for (const [params, expected] of [
      [{ aspect: '3:4' }, '3:4'], [{ aspectRatio: '1:1', aspect: '3:4' }, '1:1'], [{}, '16:9'],
    ] as const) {
      const { mock, fetchImpl } = pollFetch([succeed()]);
      const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
      await executor.execute(makeTask('image', params), { onProgress: vi.fn() });
      expect(JSON.parse(String(requestInit(mock, 0).body)).aspect_ratio).toBe(expected);
    }
  });

  it('成功但缺产物/缺 URL/非 http URL 都是 protocol 错误，不报 100', async () => {
    for (const bad of [
      { task_status: 'succeed' },
      { task_status: 'succeed', task_result: {} },
      { task_status: 'succeed', task_result: { images: [] } },
      { task_status: 'succeed', task_result: { images: [{}] } },
      succeed('file:///tmp/result.png'),
      succeed('javascript:alert(1)'),
      succeed('not a url'),
      succeed(''),
    ]) {
      const { mock, fetchImpl } = pollFetch([bad]);
      const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
      const progress: number[] = [];
      let caught: unknown;
      try {
        await executor.execute(makeTask('image'), { onProgress: p => progress.push(p) });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(KlingError);
      expect((caught as KlingError).kind).toBe('protocol');
      expect((caught as KlingError).retryable).toBe(false);
      expect(progress).toEqual([]);
      expect(mock).toHaveBeenCalledTimes(2); // 仅一次 POST + 一次 GET，不重新提交
    }
  });

  it('只有 value 为有限数值时展示进度；非成功状态不报 100', async () => {
    const { fetchImpl } = pollFetch([
      { task_status: 'submitted', progress: 10 },
      { task_status: 'processing', progress: '80' },
      { task_status: 'processing', progress: -4 },
      { task_status: 'processing', progress: 99.9 },
      succeed(),
    ]);
    const progress: number[] = [];
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    await executor.execute(makeTask('image'), { onProgress: p => progress.push(p) });
    expect(progress).toEqual([10, 99, 100]);
  });
});

describe('可灵图像：输入校验与零请求', () => {
  it.each([[{ aspectRatio: 'auto' }], [{ aspectRatio: '2:1' }], [{ aspectRatio: '16:10' }], [{ aspectRatio: '' }], [{ aspectRatio: 16 / 9 }]])(
    '拒绝未知比例 %j，零 fetch', async (params) => {
      const { mock, fetchImpl } = pollFetch([succeed()]);
      const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
      const error = await rejected(executor.execute(makeTask('image', params), { onProgress: vi.fn() }));
      expect(error.message).toContain('比例');
      expect(mock).not.toHaveBeenCalled();
    });

  it.each([
    ['', {}], ['   ', {}], ['\n\t', {}], ['x'.repeat(KLING_MAX_PROMPT_CHARS + 1), {}],
    ['ok', { resolvedPrompt: '' }], ['ok', { resolvedPrompt: '   ' }], ['ok', { resolvedPrompt: 'x'.repeat(KLING_MAX_PROMPT_CHARS + 1) }],
    ['ok', { prompt: 123 }], ['ok', { prompt: null }],
  ])('拒绝空/超长/非字符串提示词（不静默替换显式 resolvedPrompt）', async (prompt, options) => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    const task = makeTask('image', {}, { prompt, ...options });
    const error = await rejected(executor.execute(task, { onProgress: vi.fn() }));
    expect(error.message).toContain('提示词');
    expect(mock).not.toHaveBeenCalled();
  });

  it('提示词上限按 Unicode code point 计数：2500 个 emoji 合法，不按 UTF-16 长度误拒', async () => {
    const prompt = '😀'.repeat(KLING_MAX_PROMPT_CHARS);
    expect(prompt.length).toBe(5000);
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    await executor.execute(makeTask('image', {}, { prompt }), { onProgress: vi.fn() });
    expect(JSON.parse(String(requestInit(mock, 0).body)).prompt).toBe(prompt);
    expect(JSON.parse(String(requestInit(mock, 0).body))).not.toHaveProperty('negative_prompt');
  });

  it('多张参考图显式拒绝，不静默丢弃，也不发送任何请求', async () => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    const task = makeTask('image', {}, { refImages: ['https://cdn.example.test/a.png', PNG_B64] });
    const error = await rejected(executor.execute(task, { onProgress: vi.fn() }));
    expect(error.message).toContain('仅支持 1 张');
    expect(error.message).toContain('2');
    expect(mock).not.toHaveBeenCalled();
  });

  it('非数组 refImages 拒绝（含 null/undefined 不静默当空数组）', async () => {
    for (const refImages of ['https://cdn.example.test/a.png', {}, 42, null, undefined, true]) {
      const { mock, fetchImpl } = pollFetch([succeed()]);
      const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
      const task = makeTask('image', {}, { refImages });
      const error = await rejected(executor.execute(task, { onProgress: vi.fn() }));
      expect(error.message).toContain('refImages');
      expect(mock).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['https://cdn.example.test/ref.png?v=1', 'https://cdn.example.test/ref.png?v=1'],
    ['http://cdn.example.test/ref.jpg', 'http://cdn.example.test/ref.jpg'],
    [PNG_B64, PNG_B64],
    [JPEG_B64, JPEG_B64],
    [PNG_B64.replace(/=+$/, ''), PNG_B64.replace(/=+$/, '')], // 合法无 padding raw base64 原样发送
  ])('单张合法参考图作为 image 原样放入 body，不发送 data URI 前缀或额外字段', async (reference, expected) => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    await executor.execute(makeTask('image', { aspectRatio: '3:2' }, { refImages: [reference] }), { onProgress: vi.fn() });
    const body = JSON.parse(String(requestInit(mock, 0).body));
    expect(Object.keys(body).sort()).toEqual(['aspect_ratio', 'image', 'model_name', 'n', 'prompt']);
    expect(body.image).toBe(expected);
    expect(body).not.toHaveProperty('reference_images');
    expect(body).not.toHaveProperty('image_reference');
    expect(body).not.toHaveProperty('negative_prompt');
    expect(body).not.toHaveProperty('callback_url');
    expect(body).not.toHaveProperty('watermark_info');
    expect(body).not.toHaveProperty('image_fidelity');
  });

  it.each([
    '', '   ', null, 123, ['https://cdn.example.test/a.png'],
    ' https://cdn.example.test/a.png', 'https://cdn.example.test/a.png ',
    'https://user:pass@cdn.example.test/a.png', 'https://user@cdn.example.test/a.png',
    'data:image/png;base64,' + PNG_B64, 'data:image/png;base64,AAAA',
    'file:///etc/passwd', 'ftp://cdn.example.test/a.png', '//cdn.example.test/a.png',
    'not-a-url', 'not base64 with spaces', 'SGVsbG8=-_', '****', '====',
    'SGVsbG8=', // 合法 base64 但非 jpg/png 魔数
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'),
    Buffer.from('GIF89a').toString('base64'), Buffer.from('RIFF0000WEBP').toString('base64'),
    PNG_B64.slice(0, 4) + ' ' + PNG_B64.slice(4),
    PNG_B64 + '\n',
    PNG_B64.slice(0, -2) + '==' + 'AAAA',
    'A'.repeat(Math.ceil(KLING_MAX_IMAGE_BYTES / 3) * 4 + 4),
  ])('拒绝非法参考图 %j，且不回显为请求', async (reference) => {
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    const task = makeTask('image', {}, { refImages: [reference] });
    const error = await rejected(executor.execute(task, { onProgress: vi.fn() }));
    expect(error.message).not.toContain('A'.repeat(100));
    expect(error.message).not.toContain('pass@');
    expect(mock).not.toHaveBeenCalled();
  });

  it('合法 PNG/JPEG 的 raw base64 解码后超过 10MB 在上传前拒绝', async () => {
    const bytes = Buffer.alloc(KLING_MAX_IMAGE_BYTES + 1);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
    const reference = bytes.toString('base64');
    const { mock, fetchImpl } = pollFetch([succeed()]);
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    const error = await rejected(executor.execute(makeTask('image', {}, { refImages: [reference] }), { onProgress: vi.fn() }));
    expect(error.message).toContain('10MB');
    expect(mock).not.toHaveBeenCalled();
  });
});

describe('可灵图像：接口错误与任务状态', () => {
  it.each([
    ['failed', { task_status: 'failed', task_status_msg: 'content rejected' }, 'task'],
    ['failed without msg', { task_status: 'failed' }, 'task'],
    ['unknown status', { task_status: 'completed' }, 'protocol'],
    ['legacy failed string', { task_status: 'failed' }, 'task'],
    ['missing status', {}, 'protocol'],
    ['unknown null', { task_status: null }, 'protocol'],
    ['unknown processing uppercase', { task_status: 'PROCESSING' }, 'protocol'],
  ])('非成功终态/未知状态 %s 立即停止且不重提交', async (_label, status, kind) => {
    const { mock, fetchImpl } = pollFetch([status]);
    const sleep = vi.fn(async () => {});
    const executor = createKlingImageExecutor(testConfig(), { fetchImpl, sleep });
    const progress: number[] = [];
    let caught: unknown;
    try {
      await executor.execute(makeTask('image'), { onProgress: p => progress.push(p) });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(KlingError);
    expect((caught as KlingError).kind).toBe(kind);
    expect((caught as KlingError).retryable).toBe(false);
    expect(progress).toEqual([]);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('failed 的 task_status_msg 脱敏且截断；不回显 Key/控制字符/超长正文', async () => {
    const key = 'test-kling-dummy-SECRET';
    const message = `model refused ${key} Authorization: Bearer top-secret-token\n${'x'.repeat(500)}`;
    const { fetchImpl } = pollFetch([{ task_status: 'failed', task_status_msg: message }]);
    const executor = createKlingImageExecutor(testConfig({ apiKey: key }), instantDeps(fetchImpl));
    let caught: unknown;
    try {
      await executor.execute(makeTask('image'), { onProgress: vi.fn() });
    } catch (error) {
      caught = error;
    }
    const error = caught as KlingError;
    expect(error.kind).toBe('task');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('[REDACTED]');
    expect(error.message).not.toContain(key);
    expect(error.message).not.toContain('top-secret-token');
    expect(error.message).not.toMatch(/[\r\n]/);
    expect(error.message.length).toBeLessThan(260);
    expect(error.cause).toBeUndefined();
    expect(error.uncertain).toBe(false);
  });

  it('HTTP 状态失败只保留有限清洗的错误码/消息，不透传 HTML、Header 或 cause', async () => {
    const key = 'test-kling-dummy-SECRET';
    const responseBody = JSON.stringify({
      code: 1201,
      message: `invalid ${key} Bearer attacker-token Authorization: Basic Zm9v\n${'z'.repeat(800)}`,
      secret_echo: 'response-only-decoy',
    });
    const { mock, fetchImpl } = fakeFetch(() => new Response(responseBody, {
      status: 400, headers: { 'content-type': 'application/json', 'x-secret-header': 'header-only-decoy' },
    }));
    const executor = createKlingImageExecutor(testConfig({ apiKey: key }), instantDeps(fetchImpl));
    let caught: unknown;
    try {
      await executor.execute(makeTask('image'), { onProgress: vi.fn() });
    } catch (error) {
      caught = error;
    }
    const error = caught as KlingError;
    expect(error).toBeInstanceOf(KlingError);
    expect(error.kind).toBe('http');
    expect(error.httpStatus).toBe(400);
    expect(error.retryable).toBe(false);
    expect(error.uncertain).toBe(false);
    expect(error.message).toContain('HTTP 400');
    expect(error.message).toContain('1201');
    expect(error.message).toContain('[REDACTED]');
    for (const forbidden of [key, 'attacker-token', 'Zm9v', 'response-only-decoy', 'header-only-decoy', 'z'.repeat(150)]) {
      expect(error.message).not.toContain(forbidden);
    }
    expect(error.message.length).toBeLessThan(260);
    expect(error.cause).toBeUndefined();
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('HTTP 非 JSON（网关 HTML）只报状态，不读取/回显正文', async () => {
    const html = '<html><body>gateway echo test-kling-dummy-DO-NOT-USE Bearer leak-me</body></html>';
    const { fetchImpl } = fakeFetch(() => new Response(html, { status: 502, headers: { 'content-type': 'text/html' } }));
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    let caught: unknown;
    try {
      await executor.execute(makeTask('image'), { onProgress: vi.fn() });
    } catch (error) {
      caught = error;
    }
    const error = caught as KlingError;
    expect(error.kind).toBe('http');
    expect(error.httpStatus).toBe(502);
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('HTTP 502');
    expect(error.message).not.toContain('gateway');
    expect(error.message).not.toContain('leak-me');
    expect(error.message).not.toContain('<html');
  });

  it('HTTP 200 但业务码非 0 归为 api 不可重试，错误码受白名单约束', async () => {
    const key = 'test-kling-dummy-SECRET';
    for (const [code, expected] of [[1200, '1200'], [-1200, '-1200'], [1200.5, '未知'], [Number.MAX_VALUE, '未知'], [Number.MAX_SAFE_INTEGER + 1, '未知']] as const) {
      const { fetchImpl } = fakeFetch(() => jsonResponse({
        code, message: `failed ${key} Authorization: Bearer raw-token`, data: null,
      }));
      const executor = createKlingImageExecutor(testConfig({ apiKey: key }), instantDeps(fetchImpl));
      let caught: unknown;
      try {
        await executor.execute(makeTask('image'), { onProgress: vi.fn() });
      } catch (error) {
        caught = error;
      }
      const error = caught as KlingError;
      expect(error.kind).toBe('api');
      expect(error.retryable).toBe(false);
      expect(error.uncertain).toBe(false);
      expect(error.message).toContain(expected);
      expect(error.message).not.toContain(key);
      expect(error.message).not.toContain('raw-token');
    }
  });

  it('业务码类型异常（字符串/布尔/对象）按协议错误处理，不回显错误码', async () => {
    const key = 'test-kling-dummy-SECRET';
    for (const code of ['0', '1200', 'ACCOUNT_SUSPENDED', 'dummy-key-echo-evil', {}, false]) {
      const { mock, fetchImpl } = fakeFetch(() => jsonResponse({
        code, message: `failed ${key} Authorization: Bearer raw-token`, data: null,
      }));
      const executor = createKlingImageExecutor(testConfig({ apiKey: key }), instantDeps(fetchImpl));
      let caught: unknown;
      try {
        await executor.execute(makeTask('image'), { onProgress: vi.fn() });
      } catch (error) {
        caught = error;
      }
      const error = caught as KlingError;
      expect(error).toBeInstanceOf(KlingError);
      expect(error.kind).toBe('protocol');
      expect(error.retryable).toBe(false);
      expect(error.uncertain).toBe(false);
      expect(error.message).not.toContain(key);
      expect(error.message).not.toContain('raw-token');
      if (typeof code === 'string' && code.length > 3) expect(error.message).not.toContain(code);
      expect(mock).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ['非 JSON', new Response('ok', { status: 200 })],
    ['JSON 数组', jsonResponse([])],
    ['JSON null', jsonResponse(null)],
    ['缺 code', jsonResponse({ data: { task_id: 'x' } })],
    ['code null', jsonResponse({ code: null, data: { task_id: 'x' } })],
    ['code 字符串 0', jsonResponse({ code: '0', data: { task_id: 'x' } })],
    ['code 字符串 1200', jsonResponse({ code: '1200', data: { task_id: 'x' } })],
    ['code 布尔值', jsonResponse({ code: false, data: { task_id: 'x' } })],
    ['成功但缺 data', jsonResponse({ code: 0 })],
    ['成功但 data 为数组', jsonResponse({ code: 0, data: [] })],
    ['缺 task_id', jsonResponse({ code: 0, data: {} })],
    ['task_id 空串', jsonResponse({ code: 0, data: { task_id: '' } })],
    ['task_id 空白', jsonResponse({ code: 0, data: { task_id: '  ' } })],
    ['task_id 数字', jsonResponse({ code: 0, data: { task_id: 123 } })],
  ])('POST 响应协议异常：%s 归为 protocol，立即停不轮询', async (_label, response) => {
    const { mock, fetchImpl } = fakeFetch(() => response.clone());
    const sleep = vi.fn(async () => {});
    const executor = createKlingImageExecutor(testConfig(), { fetchImpl, sleep });
    let caught: unknown;
    try {
      await executor.execute(makeTask('image'), { onProgress: vi.fn() });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(KlingError);
    expect((caught as KlingError).kind).toBe('protocol');
    expect((caught as KlingError).retryable).toBe(false);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('查询 data 缺失/非对象为 protocol；GET HTTP 错误保留状态且停轮询', async () => {
    for (const data of [undefined, null, [], 'x']) {
      const { mock, fetchImpl } = pollFetch([data]);
      const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
      let caught: unknown;
      try {
        await executor.execute(makeTask('image'), { onProgress: vi.fn() });
      } catch (error) {
        caught = error;
      }
      expect((caught as KlingError).kind).toBe('protocol');
      expect(mock).toHaveBeenCalledTimes(2);
    }
    const { mock, fetchImpl } = fakeFetch((_url, init) => {
      if (init.method === 'POST') return jsonResponse({ code: 0, data: { task_id: 'remote-9' } });
      return jsonResponse({ code: 1002, message: 'unauthorized' }, 401);
    });
    const executor = createKlingImageExecutor(testConfig(), instantDeps(fetchImpl));
    let caught: unknown;
    try {
      await executor.execute(makeTask('image'), { onProgress: vi.fn() });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(KlingError);
    expect((caught as KlingError).kind).toBe('http');
    expect((caught as KlingError).httpStatus).toBe(401);
    expect((caught as KlingError).retryable).toBe(false);
    expect(mock).toHaveBeenCalledTimes(2);
  });
});
