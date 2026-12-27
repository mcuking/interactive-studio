import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerRoutes } from './routes.js';
import { store } from './store.js';

describe('timeline optimistic concurrency', () => {
  let app: ReturnType<typeof Fastify>;
  beforeAll(async () => {
    app = Fastify();
    registerRoutes(app);
    await app.ready();
  });
  afterAll(async () => { await app.close(); });

  it('分配单调版本并以 409 返回服务器最新内容，不覆盖并发修改', async () => {
    const project = (await app.inject({ method: 'POST', url: '/api/projects', payload: { title: '并发保存', idea: '普通故事' } })).json().data;
    const node = (await app.inject({
      method: 'POST', url: `/api/projects/${project.id}/nodes`,
      payload: { title: '场景', sceneDesc: '', position: { x: 0, y: 0 } },
    })).json().data;
    const fallback = (await app.inject({ method: 'GET', url: `/api/nodes/${node.id}/timeline` })).json().data;
    expect(fallback.version).toBe(0);
    const put = (payload: object, headers: Record<string, string> = {}) =>
      app.inject({ method: 'PUT', url: `/api/nodes/${node.id}/timeline`, payload, headers });
    const a = await put({ tracks: [], expectedVersion: 0 });
    expect(a.statusCode).toBe(200);
    expect(a.json().data.version).toBe(1);
    const first = a.json().data;
    const b = await put({ tracks: [], expectedVersion: 1 });
    expect(b.json().data.version).toBe(2);
    const stale = await put({ tracks: [{ id: 'stale', kind: 'audio', muted: false, clips: [] }], expectedVersion: 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ ok: false, code: 'timeline_version_conflict', current: { version: 2 } });
    expect(store.getTimeline(node.id)?.version).toBe(2);
    expect((await app.inject({ method: 'GET', url: `/api/nodes/${node.id}/timeline` })).json().data).toEqual(b.json().data);
    const header = await put({ tracks: [] }, { 'if-match': '"2"' });
    expect(header.statusCode).toBe(200);
    expect(header.json().data.version).toBe(3);
    expect((await put({ tracks: [] }, { 'if-match': '"2"' })).statusCode).toBe(409);
    expect((await put({ tracks: [], expectedVersion: -1 })).statusCode).toBe(400);
    expect((await put({ tracks: [], expectedVersion: 3 }, { 'if-match': '"2"' })).statusCode).toBe(400);
    // 不带版本的旧客户端仍可写入，但版本依旧递增，之后旧版本的新客户端会被拦截。
    expect((await put({ tracks: [], updatedAt: 1 })).json().data.version).toBe(4);
    expect((await put({ tracks: [], expectedVersion: 3 })).statusCode).toBe(409);
  });
});
