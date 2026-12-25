import { vi } from 'vitest';
import type { GenerationTask } from '@interactive-studio/shared';
import type { KlingConfig, KlingFetch, KlingRuntimeDependencies } from './executors-real.js';

export const DUMMY_KEY = 'test-kling-dummy-DO-NOT-USE';
export const BEIJING = 'https://api-beijing.klingai.com';

export function testConfig(overrides: Partial<KlingConfig> = {}): KlingConfig {
  return {
    apiKey: DUMMY_KEY,
    baseUrl: BEIJING,
    imageModel: 'kling-v2-1',
    videoModel: 'kling-v2-6',
    videoMode: 'std',
    pollIntervalMs: 1,
    timeoutMs: 5000,
    ...overrides,
  };
}

export function makeTask(
  kind: 'image' | 'video',
  params: Record<string, unknown> = {},
  options: { refImages?: unknown; prompt?: unknown; resolvedPrompt?: unknown } = {},
): GenerationTask {
  const input: GenerationTask['input'] = {
    prompt: ('prompt' in options ? options.prompt : 'a cinematic scene') as string,
    refImages: ('refImages' in options ? options.refImages : []) as string[],
    params,
  };
  const task: GenerationTask = {
    id: 'task-fixture',
    projectId: 'project-fixture',
    kind,
    executor: kind === 'image' ? 'kling-image' : 'kling-video',
    label: 'fixture',
    input,
    status: 'queued',
    progress: 0,
    costEstimate: 0,
    createdAt: 0,
  };
  if ('resolvedPrompt' in options) task.resolvedPrompt = options.resolvedPrompt as string;
  return task;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export type FetchHandler = (
  url: string,
  init: RequestInit,
  callIndex: number,
) => Response | Promise<Response>;

export function fakeFetch(handler: FetchHandler) {
  let call = 0;
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    return handler(String(input), init ?? {}, call++);
  });
  return { mock, fetchImpl: mock as unknown as KlingFetch };
}

/** POST accepted once, then each GET returns the next queued status payload. */
export function pollFetch(statuses: unknown[], taskId = 'remote-task-1') {
  return fakeFetch((_url, _init, index) => {
    if (index === 0) return jsonResponse({ code: 0, data: { task_id: taskId } });
    const status = statuses[Math.min(index - 1, statuses.length - 1)];
    return jsonResponse({ code: 0, data: status });
  });
}

export const instantDeps = (fetchImpl: KlingFetch, overrides: KlingRuntimeDependencies = {}): KlingRuntimeDependencies => ({
  fetchImpl,
  sleep: vi.fn(async () => {}),
  ...overrides,
});

export const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
]);
export const PNG_B64 = PNG_BYTES.toString('base64');
export const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
export const JPEG_B64 = JPEG_BYTES.toString('base64');

export function requestInit(mock: ReturnType<typeof fakeFetch>['mock'], index: number): RequestInit {
  return mock.mock.calls[index]?.[1] as RequestInit;
}

export function requestHeaders(init: RequestInit): Record<string, string> {
  return init.headers as Record<string, string>;
}
