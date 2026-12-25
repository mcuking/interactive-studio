import Fastify from 'fastify';
import { nanoid } from 'nanoid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StoryNode, Timeline, TimelineTrack } from '@interactive-studio/shared';
import { MOCK_VIDEO_DURATION_SEC, MOCK_VIDEO_URL } from './mock-media.js';
import { registerRoutes } from './routes.js';
import { store } from './store.js';

const node = (projectId: string, patch: Partial<StoryNode> = {}): StoryNode => ({
  id: nanoid(10), projectId, sceneNo: '1.1', title: '节点', sceneDesc: '场景',
  dialogues: [], options: [], isStart: false, isEnding: false, position: { x: 0, y: 0 },
  status: 'draft', interactions: [], shotScript: null, storyboardUrl: null, videoUrl: null,
  ...patch,
});
const clip = (overrides: Record<string, unknown> = {}) => ({
  id: nanoid(6), sourceUrl: MOCK_VIDEO_URL, in: 0, out: 4, volume: 0.8, transition: 'cut', ...overrides,
});
const tracks = (clips: unknown[], muted = false): TimelineTrack[] => [
  { id: 'v1', kind: 'video', clips, muted } as unknown as TimelineTrack,
];

describe('剪辑器 EDL 与发布快照 API', () => {
  let app: ReturnType<typeof Fastify>;
  beforeAll(async () => {
    app = Fastify();
    registerRoutes(app);
    await app.ready();
  });
  afterAll(async () => { await app.close(); });

  async function project(): Promise<string> {
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { title: '时间轴验收', idea: '一个没有敏感词的普通故事' } });
    expect(res.json().ok).toBe(true);
    return res.json().data.id as string;
  }
  const saveTimeline = (nodeId: string, payload: unknown) =>
    app.inject({ method: 'PUT', url: `/api/nodes/${nodeId}/timeline`, payload: payload as object });
  const getTimeline = (nodeId: string) => app.inject({ method: 'GET', url: `/api/nodes/${nodeId}/timeline` });

  it('默认时间轴：真实视频入轨、旧 SVG 占位不进轨、任意素材默认 5 秒、节点不存在报错', async () => {
    const p = await project();
    const mock = node(p, { videoUrl: MOCK_VIDEO_URL });
    store.upsertNode(mock);
    const a = (await getTimeline(mock.id)).json();
    expect(a.ok).toBe(true);
    expect(a.data.nodeId).toBe(mock.id);
    expect(a.data.updatedAt).toEqual(expect.any(Number));
    expect(a.data.tracks).toHaveLength(1);
    expect(a.data.tracks[0]).toMatchObject({ kind: 'video', muted: false });
    expect(a.data.tracks[0].clips).toHaveLength(1);
    expect(a.data.tracks[0].clips[0]).toMatchObject({
      sourceUrl: MOCK_VIDEO_URL, in: 0, out: MOCK_VIDEO_DURATION_SEC, volume: 1, transition: 'cut',
    });
    expect(a.data.tracks[0].clips[0].id).toEqual(expect.any(String));

    const remote = node(p, { videoUrl: 'https://cdn.example.test/scene.mp4' });
    store.upsertNode(remote);
    expect((await getTimeline(remote.id)).json().data.tracks[0].clips[0]).toMatchObject({
      sourceUrl: 'https://cdn.example.test/scene.mp4', in: 0, out: 5,
    });
    // 读取默认时间轴不落盘。
    expect(store.getTimeline(remote.id)).toBeNull();

    const svg = node(p, { storyboardUrl: 'data:image/svg+xml;base64,AAAA', videoUrl: 'data:image/svg+xml;base64,AAAA' });
    store.upsertNode(svg);
    const empty = (await getTimeline(svg.id)).json();
    expect(empty.ok).toBe(true);
    expect(empty.data.tracks).toEqual([expect.objectContaining({ kind: 'video', muted: false, clips: [] })]);

    const none = node(p);
    store.upsertNode(none);
    expect((await getTimeline(none.id)).json().data.tracks[0].clips).toEqual([]);

    const missing = await getTimeline('does-not-exist');
    expect(missing.json()).toEqual({ ok: false, error: '节点不存在' });
  });

  it('PUT 校验、规范化并落盘，GET 读回保存的版本而非默认', async () => {
    const p = await project();
    const n = node(p, { videoUrl: MOCK_VIDEO_URL });
    store.upsertNode(n);
    const c1 = clip({ id: ' c1 ', sourceUrl: ' /api/media/mock-video.mp4 ', in: 1, out: 5, volume: 0.6, unknown: true });
    const c2 = clip({ id: 'c2', in: 0, out: 2, transition: 'dissolve' });
    const put = await saveTimeline(n.id, {
      nodeId: 'forged-node', updatedAt: 1, extra: 'drop',
      tracks: [{ id: ' v ', kind: 'video', muted: false, clips: [c1, c2], junk: 1 }, { id: 'a', kind: 'audio', muted: true, clips: [] }],
    });
    expect(put.statusCode).toBe(200);
    const saved = put.json();
    expect(saved.ok).toBe(true);
    expect(saved.data.nodeId).toBe(n.id);
    expect(saved.data.updatedAt).toBeGreaterThan(1);
    expect(saved.data).not.toHaveProperty('extra');
    expect(saved.data.tracks).toEqual([
      { id: 'v', kind: 'video', muted: false, clips: [
        { id: 'c1', sourceUrl: '/api/media/mock-video.mp4', in: 1, out: 5, volume: 0.6, transition: 'cut' },
        { id: 'c2', sourceUrl: MOCK_VIDEO_URL, in: 0, out: 2, volume: 0.8, transition: 'dissolve' },
      ] },
      { id: 'a', kind: 'audio', muted: true, clips: [] },
    ]);
    const got = (await getTimeline(n.id)).json();
    expect(got).toEqual({ ok: true, data: saved.data });
    expect(store.getTimeline(n.id)).toEqual(saved.data);

    // 保存空轨道覆盖默认。
    const cleared = await saveTimeline(n.id, { tracks: [] });
    expect(cleared.json().ok).toBe(true);
    expect((await getTimeline(n.id)).json().data.tracks).toEqual([]);
  });

  it.each([
    ['非对象', null],
    ['缺少 tracks', {}],
    ['tracks 非数组', { tracks: 'bad' }],
    ['空片段（in>=out）', { tracks: [{ id: 'v', kind: 'video', muted: false, clips: [{ id: 'c', sourceUrl: '/x.mp4', in: 3, out: 3, volume: 1 }] }] }],
    ['音量越界', { tracks: [{ id: 'v', kind: 'video', muted: false, clips: [{ id: 'c', sourceUrl: '/x.mp4', in: 0, out: 3, volume: 1.5 }] }] }],
    ['负入点', { tracks: [{ id: 'v', kind: 'video', muted: false, clips: [{ id: 'c', sourceUrl: '/x.mp4', in: -1, out: 3, volume: 1 }] }] }],
    ['空素材地址', { tracks: [{ id: 'v', kind: 'video', muted: false, clips: [{ id: 'c', sourceUrl: '  ', in: 0, out: 3, volume: 1 }] }] }],
    ['未知轨道类型', { tracks: [{ id: 'v', kind: 'hologram', muted: false, clips: [] }] }],
    ['重复片段 id（跨轨）', { tracks: [{ id: 'v', kind: 'video', muted: false, clips: [{ id: 'dup', sourceUrl: '/x.mp4', in: 0, out: 2, volume: 1 }] }, { id: 'a', kind: 'audio', muted: false, clips: [{ id: 'dup', sourceUrl: '/x.mp4', in: 0, out: 2, volume: 1 }] }] }],
  ])('非法 EDL 返回 400 且不改写已存时间轴：%s', async (_name, payload) => {
    const p = await project();
    const n = node(p);
    store.upsertNode(n);
    const before = store.getTimeline(n.id);
    const res = await saveTimeline(n.id, payload);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ ok: false, error: expect.any(String) });
    expect(store.getTimeline(n.id)).toEqual(before);
  });

  it('不存在的节点 PUT 返回 404（先于 EDL 校验）', async () => {
    const res = await saveTimeline('missing-node', null);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ ok: false, error: '节点不存在' });
  });

  it('草稿播放只返回可播放节点及其已保存时间轴，入口为开始节点', async () => {
    const p = await project();
    const start = node(p, { title: '开始', isStart: true, videoUrl: MOCK_VIDEO_URL, storyboardUrl: 'data:image/svg+xml;base64,AAAA' });
    const storyboardOnly = node(p, { title: '只有示意图', storyboardUrl: 'data:image/svg+xml;base64,AAAA' });
    const bare = node(p, { title: '没有画面' });
    for (const n of [start, storyboardOnly, bare]) store.upsertNode(n);
    const startTimeline = { tracks: tracks([clip({ out: 6 })]) };
    expect((await saveTimeline(start.id, startTimeline)).json().ok).toBe(true);
    expect((await saveTimeline(bare.id, { tracks: [] })).json().ok).toBe(true);

    const res = await app.inject({ method: 'GET', url: `/api/projects/${p}/play` });
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.data.entryNodeId).toBe(start.id);
    // 只有旧 SVG 示意图或没有画面的节点不算草稿可试玩；有效已保存 EDL 才进入准入。
    expect(body.data.nodes.map((n: StoryNode) => n.id)).toEqual([start.id]);
    expect(Object.keys(body.data.timelines)).toEqual([start.id]);
    expect(body.data.timelines[start.id]).toEqual(store.getTimeline(start.id));
    expect(body.data.timelines[storyboardOnly.id]).toBeUndefined();
  });

  it('草稿准入边界：旧有效视频可回退；空/无效/仅占位图 EDL 不纳入；静音/隐藏黑场/音量0的有效 EDL 纳入', async () => {
    const p = await project();
    const start = node(p, { title: '开始', isStart: true });
    const legacy = node(p, { title: '旧视频', videoUrl: 'https://cdn.example.test/legacy.mp4', storyboardUrl: 'data:image/svg+xml;base64,AAAA' });
    const muted = node(p, { title: '静音黑场', videoUrl: 'data:image/svg+xml;base64,AAAA' });
    const silent = node(p, { title: '音量0', videoUrl: MOCK_VIDEO_URL });
    const onlySvg = node(p, { title: '仅占位图 EDL', videoUrl: MOCK_VIDEO_URL });
    const empty = node(p, { title: '空 EDL', videoUrl: MOCK_VIDEO_URL });
    const invalid = node(p, { title: '无效入出点 EDL', videoUrl: MOCK_VIDEO_URL });
    const savedInvalidOverride = node(p, { title: '保存了空 EDL 覆盖旧视频', videoUrl: MOCK_VIDEO_URL });
    for (const n of [start, legacy, muted, silent, onlySvg, empty, invalid, savedInvalidOverride]) store.upsertNode(n);
    const svg = 'data:image/svg+xml;base64,AAAA';
    const saves: [StoryNode, unknown][] = [
      [start, { tracks: tracks([clip({ id: 's1' })]) }],
      [muted, { tracks: tracks([clip({ id: 'm1' })], true) }],
      [silent, { tracks: tracks([clip({ id: 'z1', volume: 0 })]) }],
      [onlySvg, { tracks: tracks([clip({ id: 'p1', sourceUrl: svg })]) }],
      [empty, { tracks: tracks([]) }],
      [savedInvalidOverride, { tracks: tracks([]) }],
    ];
    for (const [n, payload] of saves) expect((await saveTimeline(n.id, payload)).json().ok).toBe(true);
    // 直接写 store 模拟旧数据/数据库损坏：无效入出点的 EDL 不能被选入草稿试玩。
    store.upsertTimeline({ nodeId: invalid.id, updatedAt: Date.now(), tracks: tracks([clip({ id: 'i1', in: 5, out: 5 }), clip({ id: 'i2', in: -1, out: 3 })]) });
    expect((await getTimeline(invalid.id)).json().data.tracks[0].clips).toHaveLength(2);

    const body = (await app.inject({ method: 'GET', url: `/api/projects/${p}/play` })).json();
    expect(body.ok).toBe(true);
    expect(body.data.nodes.map((n: StoryNode) => n.id).sort()).toEqual([start.id, legacy.id, muted.id, silent.id].sort());
    expect(Object.keys(body.data.timelines).sort()).toEqual([start.id, muted.id, silent.id].sort());
    expect(body.data.timelines[legacy.id]).toBeUndefined();
    expect(body.data.timelines[muted.id].tracks[0].clips).toHaveLength(1);
    expect(body.data.timelines[silent.id].tracks[0].clips[0].volume).toBe(0);
    for (const n of [onlySvg, empty, invalid, savedInvalidOverride]) expect(body.data.timelines[n.id]).toBeUndefined();
  });

  it('项目不存在/缺少开始节点时草稿播放返回错误', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/projects/missing/play' })).json())
      .toEqual({ ok: false, error: '缺少开始节点' });
    const p = await project();
    store.upsertNode(node(p));
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p}/play` })).json())
      .toEqual({ ok: false, error: '缺少开始节点' });
  });

  it('发布冻结 EDL：后续编辑不影响旧快照；新版本包含最新 EDL；草稿模板与快照互不影响', async () => {
    const p = await project();
    const start = node(p, {
      title: '开始', isStart: true, videoUrl: MOCK_VIDEO_URL,
      storyboardUrl: 'data:image/svg+xml;base64,AAAA',
    });
    const ending = node(p, {
      title: '结局', sceneNo: '1.2', isEnding: true,
      options: [], dialogues: [{ characterAssetId: null, text: '结束' }],
    });
    // 让开始节点顺序指向结局（顺序后继由 sceneNo 推导，不需要显式选项）。
    store.upsertNode(start);
    store.upsertNode(ending);
    const original = clip({ id: 'c1', in: 1, out: 6, volume: 0.7 });
    const firstEdl = { tracks: tracks([original]) };
    expect((await saveTimeline(start.id, firstEdl)).json().ok).toBe(true);
    const bareEdl = { tracks: tracks([clip({ id: 'bare-clip', sourceUrl: '/api/media/mock-video.mp4', out: 2 })], true) };
    expect((await saveTimeline(ending.id, bareEdl)).json().ok).toBe(true);

    const publish = () => app.inject({ method: 'POST', url: `/api/projects/${p}/publish`, payload: { synopsis: '一段普通简介' } });
    const r1 = (await publish()).json();
    expect(r1.ok).toBe(true);
    expect(r1.data.status).toBe('approved');
    expect(r1.data.reviewNotes).toEqual([]);
    expect(r1.data.version).toBe(1);
    expect(Object.keys(r1.data.timelines).sort()).toEqual([start.id, ending.id].sort());
    expect(r1.data.timelines[start.id]).toEqual(store.getTimeline(start.id));
    expect(r1.data.timelines[ending.id]).toEqual(store.getTimeline(ending.id));
    // 发布不改动草稿时间轴，且项目被标记为已发布。
    expect(store.getProject(p)!.status).toBe('published');

    const releasePlay = (id: string) => app.inject({ method: 'GET', url: `/api/releases/${id}/play` });
    const v1Before = (await releasePlay(r1.data.id)).json();
    expect(v1Before.ok).toBe(true);
    expect(v1Before.data.release.timelines).toEqual(r1.data.timelines);

    // 发布后修改草稿 EDL，再发布第二版。
    const edited = clip({ id: 'c2', in: 2, out: 3.5, volume: 0.25, transition: 'fade' });
    expect((await saveTimeline(start.id, { tracks: tracks([original, edited], false) })).json().ok).toBe(true);
    // 草稿修改不影响旧快照。
    expect((await releasePlay(r1.data.id)).json().data.release.timelines[start.id].tracks[0].clips).toHaveLength(1);
    const r2 = (await publish()).json();
    expect(r2.ok).toBe(true);
    expect(r2.data.version).toBe(2);
    expect(r2.data.timelines[start.id].tracks[0].clips.map((c: { id: string; transition: string }) => [c.id, c.transition]))
      .toEqual([['c1', 'cut'], ['c2', 'fade']]);
    // 旧版本仍保留 v1 EDL。
    const v1After = (await releasePlay(r1.data.id)).json();
    expect(v1After.data.release.timelines).toEqual(v1Before.data.release.timelines);
    expect(v1After.data.release.timelines[start.id].tracks[0].clips[0]).toMatchObject({ id: 'c1', in: 1, out: 6, volume: 0.7 });
    // 发布列表取最新版本。
    const latest = (await app.inject({ method: 'GET', url: `/api/projects/${p}/releases` })).json();
    expect(latest.data.version).toBe(2);

    // 草稿播放使用最新草稿；快照里与草稿对象不共享引用。
    const draft = (await app.inject({ method: 'GET', url: `/api/projects/${p}/play` })).json();
    expect(draft.data.timelines[start.id].tracks[0].clips).toHaveLength(2);
    expect(r2.data.timelines[start.id]).not.toBe(store.getTimeline(start.id));
  });

  it('未保存过时间轴的可播放节点不出现在发布快照 timelines 中（播放器走旧素材回退）', async () => {
    const p = await project();
    const start = node(p, { isStart: true, isEnding: true, videoUrl: MOCK_VIDEO_URL, storyboardUrl: 'data:image/svg+xml;base64,AAAA' });
    store.upsertNode(start);
    const r = (await app.inject({ method: 'POST', url: `/api/projects/${p}/publish`, payload: {} })).json();
    expect(r.ok).toBe(true);
    expect(r.data.status).toBe('approved');
    expect(r.data.timelines).toEqual({});
    expect(r.data.synopsis).toBe('一个没有敏感词的普通故事');
  });

  it('旧 Release 没有 timelines 字段仍可播放；被驳回的发布保留快照但不置为 published', async () => {
    const p = await project();
    const start = node(p, { isStart: true, isEnding: true, storyboardUrl: 'data:image/svg+xml;base64,AAAA', videoUrl: MOCK_VIDEO_URL });
    store.upsertNode(start);
    const legacy = store.createRelease(p, {
      title: '旧快照', synopsis: '旧简介', coverUrl: null, nodes: [start],
      entryNodeId: start.id, variables: [], status: 'approved', reviewNotes: [],
    });
    expect(legacy).not.toHaveProperty('timelines');
    const play = (await app.inject({ method: 'GET', url: `/api/releases/${legacy.id}/play` })).json();
    expect(play.ok).toBe(true);
    expect(play.data.release).toEqual(legacy);
    expect(play.data.release.timelines).toBeUndefined();
    expect((await app.inject({ method: 'GET', url: '/api/releases/missing/play' })).json())
      .toEqual({ ok: false, error: 'Release 不存在' });

    const p2 = await project();
    const blocked = node(p2, { isStart: true, isEnding: true, sceneDesc: '这里讲赌博', storyboardUrl: 'data:image/svg+xml;base64,AAAA' });
    store.upsertNode(blocked);
    const r = (await app.inject({ method: 'POST', url: `/api/projects/${p2}/publish`, payload: {} })).json();
    expect(r.ok).toBe(true);
    expect(r.data.status).toBe('rejected');
    expect(r.data.reviewNotes.join()).toContain('赌博');
    expect(store.getProject(p2)!.status).toBe('draft');
  });

  it('旧 SVGs 入口：发布快照对仅有示意图的节点保留 timelines 原样', async () => {
    // 防止回归：发布时不能把非视频/示意图错误转成可播放视频片段。
    const p = await project();
    const start = node(p, { isStart: true, isEnding: true, storyboardUrl: 'data:image/svg+xml;base64,AAAA' });
    store.upsertNode(start);
    const saved: Timeline = {
      nodeId: start.id, updatedAt: 123,
      tracks: tracks([clip({ id: 'custom', sourceUrl: 'https://cdn.example.test/real.mp4', in: 0.5, out: 1.5, volume: 0.3 })]),
    };
    store.upsertTimeline(saved);
    const r = (await app.inject({ method: 'POST', url: `/api/projects/${p}/publish`, payload: {} })).json();
    expect(r.data.timelines[start.id]).toEqual(saved);
  });
});
