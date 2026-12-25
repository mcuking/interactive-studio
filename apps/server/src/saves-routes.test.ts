import Fastify from 'fastify';
import { nanoid } from 'nanoid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlayState, StoryNode } from '@interactive-studio/shared';
import { registerRoutes } from './routes.js';
import { store } from './store.js';
import { MAX_SAVED_PLAYBACK_SEC, validatePlayState } from './play-state.js';

const node = (projectId: string): StoryNode => ({
  id: nanoid(10), projectId, sceneNo: '1.1', title: '开始', sceneDesc: '场景',
  dialogues: [], options: [], isStart: true, isEnding: true, position: { x: 0, y: 0 },
  status: 'draft', interactions: [], shotScript: null, storyboardUrl: null, videoUrl: '/api/media/mock-video.mp4',
});

describe('发布存档：白名单校验、旧档兼容、覆盖与恢复', () => {
  let app: ReturnType<typeof Fastify>;
  let projectId: string;
  let releaseId: string;
  let releaseBefore: unknown;

  beforeAll(async () => {
    app = Fastify();
    registerRoutes(app);
    await app.ready();
    const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: { title: '存档验收', idea: '一个普通的离线故事' } })).json();
    expect(p.ok).toBe(true);
    projectId = p.data.id;
    store.upsertNode(node(projectId));
    const published = (await app.inject({ method: 'POST', url: `/api/projects/${projectId}/publish`, payload: {} })).json();
    expect(published.ok).toBe(true);
    expect(published.data.status).toBe('approved');
    releaseId = published.data.id;
    releaseBefore = structuredClone(store.getRelease(releaseId));
    expect(releaseBefore).toBeTruthy();
  });
  afterAll(async () => { await app.close(); });

  const save = (state: unknown, playerKey: unknown = 'player-1', rid = releaseId) =>
    app.inject({ method: 'POST', url: `/api/releases/${rid}/saves`, payload: { playerKey, state } as object });
  const read = (playerKey = 'player-1', rid = releaseId) =>
    app.inject({ method: 'GET', url: `/api/releases/${rid}/saves/${playerKey}` });

  it('旧存档（无播放进度/时间轴标识）可写入并原样读回', async () => {
    const oldState = { nodeId: 'old-node', path: [{ nodeId: 'old-node' }, { nodeId: 'old-node', optionId: 'opt-1' }], variables: { courage: 2, truth_found: true, name: '甲' } };
    const r = await save(oldState);
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.ok).toBe(true);
    expect(body.data.state).toEqual(oldState);
    expect(body.data.state).not.toHaveProperty('playbackTimeSec');
    expect(body.data.state).not.toHaveProperty('timelineUpdatedAt');
    expect((await read()).json()).toEqual({ ok: true, data: body.data });
  });

  it('新字段持久化、覆盖同键存档并读回；不同玩家与 release 相互隔离', async () => {
    const state = { nodeId: 'n2', path: [{ nodeId: 'n1', optionId: 'opt' }, { nodeId: 'n2' }], variables: { courage: 3.5, ok: false, text: '你好' }, playbackTimeSec: 4.25, timelineUpdatedAt: 1723456789012 };
    const first = await save(state);
    expect(first.json().ok).toBe(true);
    const updated = { ...state, playbackTimeSec: 6.5 };
    const second = await save(updated);
    expect(second.statusCode).toBe(200);
    expect(second.json().data.id).toBe(first.json().data.id);
    expect(second.json().data.state).toEqual(updated);
    expect((await read()).json()).toEqual({ ok: true, data: second.json().data });
    expect((await read('other-player')).json()).toEqual({ ok: false, error: '无存档' });
    expect(await save(state, 'player-2')).toMatchObject({ statusCode: 200 });
    expect((await read('player-2')).json().data.state).toEqual(state);
    expect(store.listSavesByRelease(releaseId)).toHaveLength(2);
    expect(store.getRelease(releaseId)).toEqual(releaseBefore);
  });

  it('有限播放进度过大时收敛到上限；0 与整点时间戳合法', async () => {
    const r = await save({ nodeId: 'n', path: [], variables: {}, playbackTimeSec: 1e100, timelineUpdatedAt: 0 });
    expect(r.json().ok).toBe(true);
    expect(r.json().data.state.playbackTimeSec).toBe(MAX_SAVED_PLAYBACK_SEC);
    const zero = await save({ nodeId: 'n', path: [], variables: {}, playbackTimeSec: 0, timelineUpdatedAt: 0 }, 'zero');
    expect(zero.json().data.state).toMatchObject({ playbackTimeSec: 0, timelineUpdatedAt: 0 });
  });

  it.each([
    ['state 缺失', undefined],
    ['state 为 null', null],
    ['state 为数组', []],
    ['state 为字符串', 'bad'],
    ['缺少 nodeId', { path: [], variables: {} }],
    ['nodeId 为空', { nodeId: '', path: [], variables: {} }],
    ['nodeId 非字符串', { nodeId: 12, path: [], variables: {} }],
    ['缺少 path', { nodeId: 'n', variables: {} }],
    ['path 非数组', { nodeId: 'n', path: {}, variables: {} }],
    ['path 步骤非对象', { nodeId: 'n', path: ['n'], variables: {} }],
    ['path 步骤缺少 nodeId', { nodeId: 'n', path: [{}], variables: {} }],
    ['path 步骤未知字段', { nodeId: 'n', path: [{ nodeId: 'n', extra: 1 }], variables: {} }],
    ['optionId 非字符串', { nodeId: 'n', path: [{ nodeId: 'n', optionId: 2 }], variables: {} }],
    ['缺少 variables', { nodeId: 'n', path: [] }],
    ['variables 为数组', { nodeId: 'n', path: [], variables: [] }],
    ['变量为 null', { nodeId: 'n', path: [], variables: { a: null } }],
    ['变量为对象', { nodeId: 'n', path: [], variables: { a: { nested: 1 } } }],
    ['变量为数组', { nodeId: 'n', path: [], variables: { a: [1] } }],
    ['未知字段', { nodeId: 'n', path: [], variables: {}, forged: true }],
    ['progress 为负数', { nodeId: 'n', path: [], variables: {}, playbackTimeSec: -0.1 }],
    ['progress 为字符串', { nodeId: 'n', path: [], variables: {}, playbackTimeSec: '3' }],
    ['progress 为 null', { nodeId: 'n', path: [], variables: {}, playbackTimeSec: null }],
    ['progress 非有限数', { nodeId: 'n', path: [], variables: {}, playbackTimeSec: Number.POSITIVE_INFINITY }],
    ['timestamp 为负数', { nodeId: 'n', path: [], variables: {}, timelineUpdatedAt: -1 }],
    ['timestamp 非整数', { nodeId: 'n', path: [], variables: {}, timelineUpdatedAt: 1.5 }],
    ['timestamp 为字符串', { nodeId: 'n', path: [], variables: {}, timelineUpdatedAt: '1' }],
    ['timestamp 非有限数', { nodeId: 'n', path: [], variables: {}, timelineUpdatedAt: Number.NaN }],
  ])('拒绝非法状态：%s，且不覆盖已有存档', async (_label, state) => {
    const before = (await read()).json();
    expect(before.ok).toBe(true);
    const r = await save(state);
    expect(r.json().ok).toBe(false);
    expect(r.json().error).toEqual(expect.any(String));
    expect((await read()).json()).toEqual(before);
  });

  it.each([
    ['state.__proto__', '{"nodeId":"n","path":[],"variables":{},"__proto__":{"polluted":true}}'],
    ['variables.__proto__', '{"nodeId":"n","path":[],"variables":{"__proto__":{"polluted":true}}}'],
    ['variables.constructor', '{"nodeId":"n","path":[],"variables":{"constructor":{"prototype":{"polluted":true}}}}'],
    ['variables.prototype', '{"nodeId":"n","path":[],"variables":{"prototype":1}}'],
    ['path.__proto__', '{"nodeId":"n","path":[{"nodeId":"n","__proto__":{"polluted":true}}],"variables":{}}'],
  ])('拒绝原型污染键：%s 并保持存档与全局原型安全', async (_label, stateJson) => {
    const before = (await read()).json();
    const payload = `{"playerKey":"attacker","state":${stateJson}}`;
    const r = await app.inject({ method: 'POST', url: `/api/releases/${releaseId}/saves`, headers: { 'content-type': 'application/json' }, payload });
    // Fastify 的 JSON 解析器可能先以 400 拒绝原型键；若已进入路由，则必须由白名单拒绝。
    if (r.statusCode === 200) expect(r.json().ok).toBe(false);
    else expect(r.statusCode).toBe(400);
    expect((await read('attacker')).json().ok).toBe(false);
    expect((await read()).json()).toEqual(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('规范化函数本身也拒绝已解析对象上的未知键与原型键', () => {
    for (const raw of ['{"nodeId":"n","path":[],"variables":{},"__proto__":{"polluted":true}}', '{"nodeId":"n","path":[],"variables":{"__proto__":{"polluted":true}}}', '{"nodeId":"n","path":[],"variables":{"constructor":1}}', '{"nodeId":"n","path":[{"nodeId":"n","prototype":1}],"variables":{}}', '{"nodeId":"n","path":[],"variables":{},"extra":1}']) {
      expect(validatePlayState(JSON.parse(raw)).ok).toBe(false);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const ok = validatePlayState(JSON.parse('{"nodeId":"n","path":[],"variables":{"toString":"value","__defineGetter__ 不允许":"x"}}'));
    // toString 是安全的自有字符串键，不应触发原型赋值；其余未知键在上面被拒。
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(Object.getPrototypeOf(ok.state.variables)).toBe(Object.prototype);
  });

  it('拒绝顶层未知字段/原型键与非法 playerKey或缺失 release', async () => {
    const raw = await app.inject({ method: 'POST', url: `/api/releases/${releaseId}/saves`, headers: { 'content-type': 'application/json' }, payload: '{"playerKey":"p","state":{"nodeId":"n","path":[],"variables":{}},"__proto__":{"polluted":true}}' });
    if (raw.statusCode === 200) expect(raw.json().ok).toBe(false);
    else expect(raw.statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `/api/releases/${releaseId}/saves`, payload: { playerKey: 'p', state: { nodeId: 'n', path: [], variables: {} }, extra: 1 } })).json().ok).toBe(false);
    expect((await read('p')).json().ok).toBe(false);
    for (const playerKey of ['', '  ', ' padded ', 'x'.repeat(161), 12, null]) {
      expect((await save({ nodeId: 'n', path: [], variables: {} } as PlayState, playerKey)).json().ok).toBe(false);
    }
    expect((await save({ nodeId: 'n', path: [], variables: {} }, 'p', 'missing-release')).json()).toEqual({ ok: false, error: 'Release 不存在' });
    expect(store.getRelease(releaseId)).toEqual(releaseBefore);
  });
});
