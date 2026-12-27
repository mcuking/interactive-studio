/** API 客户端：统一封装 fetch + ApiResp 解包 */
import type { ApiResp } from '@interactive-studio/shared';

const BASE = '/api';

/** HTTP 层错误：调用方可在不重新请求的情况下读取 409 携带的服务器版本。 */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly payload?: unknown) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as ApiResp<T>;
  if (!json.ok) {
    const extra = json as { code?: string; error: string };
    throw new ApiError(extra.error, res.status, extra.code, json);
  }
  if (!res.ok) throw new ApiError(`请求失败（HTTP ${res.status}）`, res.status);
  return json.data;
}

export const api = {
  get: <T>(path: string) => call<T>('GET', path),
  post: <T>(path: string, body?: unknown) => call<T>('POST', path, body ?? {}),
  put: <T>(path: string, body: unknown) => call<T>('PUT', path, body),
  del: <T>(path: string) => call<T>('DELETE', path),
};
