/**
 * API 路由：项目 / 剧本流水线 / 剧情树 / 资产 / 生成任务 / 播放
 */
import type { FastifyInstance } from 'fastify';
import { nanoid, store } from './store.js';
import { validateTree } from './graph.js';
import { submitTask, pump } from './queue.js';
import { mockPlans, mockOutline, mockOutlineQuestions, mockStoryNodes } from './mock-story.js';
import { llmPlans, llmOutlineQuestions, llmOutline, llmStoryNodes } from './story-llm.js';
import { USE_MOCK_LLM, generateText } from './llm.js';
import { machineReview } from './review.js';
import { mockNpcReply } from './mock-npc.js';
import { withStoryboardSnapshot } from './storyboard-snapshot.js';
import { normalizeTimelineTracks, isPlayableTimeline, isVideoSource, MOCK_VIDEO_DURATION_SEC } from '@interactive-studio/shared';
import { MOCK_VIDEO_URL, sendMockVideo } from './mock-media.js';
import { validateSaveRequest } from './play-state.js';
import { registerExportRoutes, enqueueReleaseExport } from './export-routes.js';
import type { StoryNode, Asset, VariableDecl, Release, Timeline, Plan, TimelineTrack } from '@interactive-studio/shared';

const ok = <T>(data: T) => ({ ok: true as const, data });
const err = (error: string) => ({ ok: false as const, error });

export function registerRoutes(app: FastifyInstance): void {
  // ---------- 离线 Mock 媒体（支持 Range / HEAD，无外部存储依赖） ----------
  app.get('/api/media/mock-video.mp4', (req, reply) => sendMockVideo(req.headers.range, reply));

  // ---------- 项目 ----------
  app.post('/api/projects', (req) => {
    const { title, idea, aspect, style } = req.body as Record<string, string>;
    if (!title || !idea) return err('title 和 idea 必填');
    return ok(store.createProject({
      title, idea,
      aspect: aspect === '9:16' ? '9:16' : '16:9',
      style: style || '写实电影感',
      variables: [
        { name: 'courage', type: 'number', initial: 0, label: '勇气' },
        { name: 'truth_found', type: 'boolean', initial: false, label: '发现真相' },
      ],
      status: 'draft',
    }));
  });
  app.get('/api/projects', () => ok(store.listProjects()));
  app.get('/api/projects/:id', (req) => {
    const p = store.getProject((req.params as { id: string }).id);
    return p ? ok(p) : err('项目不存在');
  });

  // ---------- 剧本流水线（LLM 优先，未配置自动回退 Mock） ----------
  app.post('/api/projects/:id/plans', async (req) => {
    const p = store.getProject((req.params as { id: string }).id);
    if (!p) return err('项目不存在');
    let plans: Omit<Plan, 'id' | 'projectId'>[];
    if (USE_MOCK_LLM) {
      plans = mockPlans(p.idea);
    } else {
      try { plans = await llmPlans(p.idea); }
      catch (e) { console.warn('[llm] plans 失败，回退 mock:', (e as Error).message); plans = mockPlans(p.idea); }
    }
    return ok(store.savePlans(p.id, plans));
  });
  app.get('/api/projects/:id/plans', (req) =>
    ok(store.listPlans((req.params as { id: string }).id)));
  app.post('/api/projects/:id/plans/:planId/select', (req) => {
    const { id, planId } = req.params as { id: string; planId: string };
    store.selectPlan(id, planId);
    return ok(store.listPlans(id));
  });

  app.get('/api/projects/:id/outline/questions', async (req) => {
    const { id } = req.params as { id: string };
    const p = store.getProject(id);
    const plan = store.listPlans(id).find(p => p.selected);
    if (!p || !plan) return err('请先选定策划案');
    if (USE_MOCK_LLM) return ok(mockOutlineQuestions(plan));
    try { return ok(await llmOutlineQuestions(plan)); }
    catch (e) { console.warn('[llm] outlineQuestions 失败，回退 mock:', (e as Error).message); return ok(mockOutlineQuestions(plan)); }
  });
  app.post('/api/projects/:id/outline', async (req) => {
    const { id } = req.params as { id: string };
    const p = store.getProject(id);
    const plan = store.listPlans(id).find(pl => pl.selected);
    if (!p || !plan) return err('请先选定策划案');
    const { answers } = req.body as { answers: { question: string; answer: string }[] };
    let outlineBase;
    if (USE_MOCK_LLM) {
      outlineBase = mockOutline(p.idea, plan, answers ?? []);
    } else {
      try { outlineBase = await llmOutline(p.idea, plan, answers ?? []); }
      catch (e) { console.warn('[llm] outline 失败，回退 mock:', (e as Error).message); outlineBase = mockOutline(p.idea, plan, answers ?? []); }
    }
    const outline = { ...outlineBase, projectId: id };
    store.saveOutline(outline);
    return ok(outline);
  });
  app.get('/api/projects/:id/outline', (req) => {
    const o = store.getOutline((req.params as { id: string }).id);
    return o ? ok(o) : err('大纲未生成');
  });

  app.post('/api/projects/:id/script', async (req) => {
    const { id } = req.params as { id: string };
    const p = store.getProject(id);
    const outline = store.getOutline(id);
    if (!p || !outline) return err('请先生成大纲');
    let nodes: StoryNode[];
    let variables: { name: string; type: 'number' | 'boolean' | 'string'; initial: number | boolean | string; label: string }[] | undefined;
    if (USE_MOCK_LLM) {
      nodes = mockStoryNodes(id, p.idea, '主角');
    } else {
      try {
        const chars = store.listAssets(id).filter(a => a.type === 'character').map(a => ({ id: a.id, name: a.name }));
        const r = await llmStoryNodes(id, outline, chars);
        nodes = r.nodes; variables = r.variables;
      } catch (e) {
        console.warn('[llm] storyNodes 失败，回退 mock:', (e as Error).message);
        nodes = mockStoryNodes(id, p.idea, '主角');
      }
    }
    // 服务端兜底：无论 LLM 还是 Mock，入库前必须过 DAG 校验
    const issues = validateTree(nodes, variables ?? p.variables);
    const errors = issues.filter(i => i.level === 'error');
    if (errors.length) return err(`剧本校验失败：${errors.map(e => e.message).join('；')}`);
    store.replaceNodes(id, nodes);
    if (variables?.length) store.updateProject(id, { variables });
    const script = {
      projectId: id,
      raw: nodes.map(n =>
        `【${n.sceneNo}】${n.title}\n场景：${n.sceneDesc}\n` +
        n.dialogues.map(d => `对白：${d.text}`).join('\n') +
        (n.options.length ? '\n选项：' + n.options.map(o => o.text).join(' / ') : '') +
        (n.isEnding ? '\n（结局）' : ''),
      ).join('\n\n'),
    };
    store.saveScript(script);
    // 默认角色资产
    if (!store.listAssets(id).some(a => a.name === '主角')) {
      const asset: Asset = {
        id: nanoid(10), projectId: id, type: 'character', name: '主角',
        description: '三十岁上下，深色风衣，眼神锐利，左眉有一道旧疤',
        finalImages: [], primaryImageId: null, extraNotes: '',
      };
      store.upsertAsset(asset);
    }
    return ok({ script, nodes });
  });
  app.get('/api/projects/:id/script', (req) => {
    const s = store.getScript((req.params as { id: string }).id);
    return s ? ok(s) : err('剧本未生成');
  });

  // ---------- 剧情树 ----------
  app.get('/api/projects/:id/nodes', (req) =>
    ok(store.listNodes((req.params as { id: string }).id)));

  app.put('/api/projects/:id/nodes/:nodeId', (req) => {
    const { nodeId } = req.params as { nodeId: string };
    const cur = store.getNode(nodeId);
    if (!cur) return err('节点不存在');
    const patch = req.body as Partial<StoryNode>;
    const next: StoryNode = { ...cur, ...patch, id: cur.id, projectId: cur.projectId };
    // 校验整树（改动后仍然合法才落盘）
    const project = store.getProject(cur.projectId);
    const all = store.listNodes(cur.projectId).map(n => n.id === nodeId ? next : n);
    const issues = validateTree(all, project?.variables ?? []);
    const cycle = issues.find(i => i.level === 'error' && i.message.includes('循环'));
    if (cycle) return err(cycle.message);
    const qteErr = issues.find(i => i.level === 'error' && i.message.includes('QTE'));
    if (qteErr) return err(qteErr.message);
    store.upsertNode(next);
    return ok(next);
  });

  app.post('/api/projects/:id/nodes', (req) => {
    const { id } = req.params as { id: string };
    const body = req.body as Partial<StoryNode>;
    const node: StoryNode = {
      id: nanoid(10), projectId: id,
      sceneNo: body.sceneNo ?? `N${Date.now() % 1000}`,
      title: body.title ?? '新节点',
      sceneDesc: body.sceneDesc ?? '', dialogues: body.dialogues ?? [],
      options: body.options ?? [], isStart: false, isEnding: body.isEnding ?? false,
      position: body.position ?? { x: 0, y: 0 },
      status: 'draft', shotScript: null, storyboardUrl: null, videoUrl: null,
      interactions: body.interactions ?? [],
    };
    store.upsertNode(node);
    return ok(node);
  });

  app.delete('/api/projects/:id/nodes/:nodeId', (req) => {
    const { nodeId } = req.params as { nodeId: string };
    store.deleteNode(nodeId);
    return ok(true);
  });

  app.get('/api/projects/:id/nodes/validate', (req) => {
    const { id } = req.params as { id: string };
    const project = store.getProject(id);
    return ok(validateTree(store.listNodes(id), project?.variables ?? []));
  });

  // ---------- 资产 ----------
  app.get('/api/projects/:id/assets', (req) =>
    ok(store.listAssets((req.params as { id: string }).id)));
  app.post('/api/projects/:id/assets', (req) => {
    const { id } = req.params as { id: string };
    const body = req.body as Partial<Asset>;
    if (!body.name || !body.type) return err('name 和 type 必填');
    const asset: Asset = {
      id: nanoid(10), projectId: id, type: body.type, name: body.name,
      description: body.description ?? '', finalImages: [], primaryImageId: null,
      extraNotes: body.extraNotes ?? '',
    };
    store.upsertAsset(asset);
    return ok(asset);
  });
  app.put('/api/projects/:id/assets/:assetId', (req) => {
    const { assetId } = req.params as { assetId: string };
    const cur = store.getAsset(assetId);
    if (!cur) return err('资产不存在');
    const next = { ...cur, ...(req.body as Partial<Asset>), id: cur.id };
    store.upsertAsset(next);
    return ok(next);
  });
  app.delete('/api/projects/:id/assets/:assetId', (req) => {
    store.deleteAsset((req.params as { assetId: string }).assetId);
    return ok(true);
  });
  // 资产定稿图生成（走统一任务队列）
  app.post('/api/projects/:id/assets/:assetId/generate-image', (req) => {
    const { id, assetId } = req.params as { id: string; assetId: string };
    const asset = store.getAsset(assetId);
    if (!asset) return err('资产不存在');
    const { prompt } = (req.body ?? {}) as { prompt?: string };
    const task = submitTask({
      projectId: id, kind: 'image', executor: 'mock-image',
      assetId, label: `资产「${asset.name}」定稿图`,
      input: { prompt: prompt ?? asset.description, refImages: [], params: { aspect: '1:1' } },
    });
    return 'error' in task ? err(String(task.error)) : ok(task);
  });

  // ---------- 生成流水线：分镜脚本 → 示意图 → 视频 ----------
  app.post('/api/projects/:id/nodes/:nodeId/generate/:stage', (req) => {
    const { id, nodeId, stage } = req.params as { id: string; nodeId: string; stage: string };
    const node = store.getNode(nodeId);
    if (!node) return err('节点不存在');
    const task = submitStageTask(id, node, stage);
    if ('error' in task) return err(String(task.error));
    return ok(task);
  });

  // 批量：对全树跑某一阶段（按钮状态机：script → image → video）
  app.post('/api/projects/:id/generate/:stage', (req) => {
    const { id, stage } = req.params as { id: string; stage: string };
    const nodes = store.listNodes(id);
    if (nodes.length === 0) return err('剧情树为空');
    const results = nodes.map(n => submitStageTask(id, n, stage));
    const tasks = results.filter(t => !('error' in t));
    return ok(tasks);
  });

  // ---------- 任务队列面板 ----------
  app.get('/api/projects/:id/tasks', (req) =>
    ok(store.listTasks((req.params as { id: string }).id)));

  app.post('/api/tasks/:taskId/retry', (req) => {
    const cur = store.getTask((req.params as { taskId: string }).taskId);
    if (!cur) return err('任务不存在');
    if (cur.status !== 'failed') return err('只有失败任务可以重试');
    const task = submitTask({
      projectId: cur.projectId, kind: cur.kind, executor: cur.executor,
      nodeId: cur.nodeId, assetId: cur.assetId, label: cur.label,
      input: cur.input,
    });
    return 'error' in task ? err(String(task.error)) : ok(task);
  });

  app.post('/api/tasks/:taskId/cancel', (req) => {
    const cur = store.getTask((req.params as { taskId: string }).taskId);
    if (!cur) return err('任务不存在');
    if (cur.status !== 'queued') return err('仅排队中的任务可取消');
    return ok(store.updateTask(cur.id, { status: 'cancelled', finishedAt: Date.now() }));
  });

  // ---------- 播放器 ----------
  app.get('/api/projects/:id/play', (req) => {
    const { id } = req.params as { id: string };
    const nodes = store.listNodes(id);
    const start = nodes.find(n => n.isStart);
    if (!start) return err('缺少开始节点');
    const savedTimelines = new Map(nodes.map(n => [n.id, store.getTimeline(n.id)] as const));
    // 草稿准入：已保存 EDL 是权威版本，至少含一段有效可播视频；没有已保存 EDL 时才看旧 videoUrl。
    // 旧 SVG 示意图、空/无效 EDL、静音/隐藏但含有效片段的 EDL 的取舍见 isPlayableTimeline。
    const timelines: Record<string, Timeline> = {};
    const playable = nodes.filter(n => {
      const saved = savedTimelines.get(n.id);
      if (saved) {
        if (!isPlayableTimeline(saved)) return false;
        timelines[n.id] = saved;
        return true;
      }
      return isVideoSource(n.videoUrl);
    });
    return ok({ nodes: playable, entryNodeId: start.id, timelines });
  });

  // ---------- 发布快照（§10.1） ----------
  app.post('/api/projects/:id/publish', (req) => {
    const { id } = req.params as { id: string };
    const project = store.getProject(id);
    if (!project) return err('项目不存在');
    const nodes = store.listNodes(id);
    const start = nodes.find(n => n.isStart);
    if (!start) return err('缺少开始节点，无法发布');
    // 发布前置：校验全部通过（不允许 error）
    const errors = validateTree(nodes, project.variables).filter(i => i.level === 'error');
    if (errors.length) return err(`发布被阻止：${errors.map(e => e.message).join('；')}`);
    const { synopsis, coverUrl } = (req.body ?? {}) as { synopsis?: string; coverUrl?: string };
    // 机审：内容安全 + 结构完整性
    const review = machineReview(project.title, synopsis ?? project.idea, nodes);
    const timelines: Record<string, Timeline> = {};
    for (const node of nodes) {
      const saved = store.getTimeline(node.id);
      if (saved) timelines[node.id] = saved;
    }
    const release = store.createRelease(id, {
      title: project.title,
      synopsis: synopsis ?? project.idea,
      coverUrl: coverUrl ?? nodes.find(n => n.storyboardUrl)?.storyboardUrl ?? null,
      nodes, entryNodeId: start.id, variables: project.variables,
      status: review.status === 'approved' ? 'approved' : 'rejected',
      reviewNotes: review.notes,
      timelines,
    });
    let autoExport: { jobId?: string; skipped?: string } = { skipped: 'not_approved' };
    if (review.status === 'approved') {
      store.updateProject(id, { status: 'published' });
      // 审核通过后自动导出该 Release 的真实 MP4；导出失败仅记录在导出任务里，绝不影响发布。
      autoExport = enqueueReleaseExport(release, store.getProject(id) ?? project);
    }
    // 仅随本次发布响应报告联动结果；不可变快照及发布记录本身不附加短命的任务状态。
    return ok({ ...release, autoExport });
  });

  app.get('/api/projects/:id/releases', (req) => {
    const r = store.latestRelease((req.params as { id: string }).id);
    return r ? ok(r) : err('尚未发布');
  });

  // 播放 Release（不可变快照）
  app.get('/api/releases/:id/play', (req) => {
    const r = store.getRelease((req.params as { id: string }).id);
    return r ? ok({ release: r }) : err('Release 不存在');
  });

  // ---------- 存档（断点续播，§8.2） ----------
  app.post('/api/releases/:id/saves', (req) => {
    const { id } = req.params as { id: string };
    if (!store.getRelease(id)) return err('Release 不存在');
    const checked = validateSaveRequest(req.body);
    if (!checked.ok) return err(checked.error);
    const save = store.upsertSave({ releaseId: id, playerKey: checked.playerKey, state: checked.state });
    return ok(save);
  });
  app.get('/api/releases/:id/saves/:playerKey', (req) => {
    const { id, playerKey } = req.params as { id: string; playerKey: string };
    const s = store.getSave(id, playerKey);
    return s ? ok(s) : err('无存档');
  });

  // 项目变量管理
  app.put('/api/projects/:id/variables', (req) => {
    const { id } = req.params as { id: string };
    const { variables } = req.body as { variables: VariableDecl[] };
    const p = store.updateProject(id, { variables });
    return p ? ok(p) : err('项目不存在');
  });

  // ---------- 信息流（§10.2）：所有已上架作品 ----------
  app.get('/api/feed', () => ok(store.listPublishedReleases().map(r => ({
    id: r.id, projectId: r.projectId, title: r.title, synopsis: r.synopsis,
    coverUrl: r.coverUrl, version: r.version, createdAt: r.createdAt,
  }))));

  // ---------- 播放统计上报（§10.2） ----------
  app.post('/api/releases/:id/stats', (req) => {
    const { id } = req.params as { id: string };
    const body = req.body as { play?: boolean; completion?: boolean; optionId?: string };
    return ok(store.bumpStats(id, body));
  });
  app.get('/api/releases/:id/stats', (req) => {
    const s = store.getStats((req.params as { id: string }).id);
    return s ? ok(s) : err('暂无统计');
  });

  // ---------- 剪辑器时间轴（§7 EDL） ----------
  app.get('/api/nodes/:nodeId/timeline', (req) => {
    const { nodeId } = req.params as { nodeId: string };
    const t = store.getTimeline(nodeId);
    if (t) return ok(t);
    // 默认时间轴：一条视频轨，装入节点视频（旧版 Mock 的 SVG 占位图不算视频）
    const node = store.getNode(nodeId);
    if (!node) return err('节点不存在');
    const source = node.videoUrl && node.videoUrl !== '' && !node.videoUrl.startsWith('data:image/') ? node.videoUrl : null;
    const duration = source === MOCK_VIDEO_URL ? MOCK_VIDEO_DURATION_SEC : 5;
    const fallback: Timeline = {
      nodeId, updatedAt: Date.now(), version: 0,
      tracks: [{
        id: nanoid(8), kind: 'video', muted: false,
        clips: source
          ? [{ id: nanoid(8), sourceUrl: source, in: 0, out: duration, volume: 1, transition: 'cut' }]
          : [],
      }],
    };
    return ok(fallback);
  });
  app.put('/api/nodes/:nodeId/timeline', (req, reply) => {
    const { nodeId } = req.params as { nodeId: string };
    if (!store.getNode(nodeId)) return reply.code(404).send(err('节点不存在'));
    const checked = normalizeTimelineTracks(req.body);
    if (!checked.ok) return reply.code(400).send(err(checked.error));
    const body = (req.body ?? {}) as { expectedVersion?: unknown };
    const header = req.headers['if-match'];
    let expected: number | undefined;
    if (body.expectedVersion !== undefined) {
      if (typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion) || body.expectedVersion < 0) {
        return reply.code(400).send(err('expectedVersion 必须是非负整数。'));
      }
      expected = body.expectedVersion;
    }
    if (header !== undefined) {
      const raw = Array.isArray(header) ? header[0] : header;
      const m = /^(?:W\/)?"?v?(\d+)"?$/.exec(String(raw).trim());
      if (!m) return reply.code(400).send(err('If-Match 版本格式无效。'));
      if (expected !== undefined && expected !== Number(m[1])) return reply.code(400).send(err('If-Match 与 expectedVersion 不一致。'));
      expected = Number(m[1]);
    }
    const t: Timeline = { nodeId, tracks: checked.tracks as TimelineTrack[], updatedAt: Date.now() };
    const saved = store.saveTimelineVersioned(t, expected);
    if (!saved.ok) {
      return reply.code(409).send({
        ok: false,
        code: 'timeline_version_conflict',
        error: '时间轴已被其他窗口更新。已保留服务器版本，请重新载入或另存副本后再合并，避免覆盖对方修改。',
        current: { ...(saved.current ?? { nodeId, tracks: [], updatedAt: 0, version: 0 }), version: saved.current?.version ?? 0 },
      });
    }
    reply.header('ETag', `"${saved.timeline.version}"`);
    return ok(saved.timeline);
  });

  // ---------- 自由对话（M6，Mock LLM NPC） ----------
  app.post('/api/dialog/:nodeId/chat', async (req) => {
    const { nodeId } = req.params as { nodeId: string };
    const { message, history, npcAssetId, systemPrompt } = req.body as {
      message: string;
      history: { role: string; content: string }[];
      npcAssetId: string;
      systemPrompt: string;
    };
    const node = store.getNode(nodeId);
    const npc = store.getAsset(npcAssetId);
    if (!node || !npc) return err('节点或 NPC 资产不存在');
    let reply: string;
    if (USE_MOCK_LLM) {
      reply = mockNpcReply(message, npc.name, npc.description, systemPrompt, history.length);
    } else {
      // 真实 LLM：人设 + 场景上下文 + 对话历史（方案 §6.3）
      const sceneCtx = `当前场景：${node.title}。${node.sceneDesc}`;
      const sys = `${systemPrompt}\n\n你是 ${npc.name}：${npc.description}\n${sceneCtx}\n以角色身份回应，不要跳出角色，不要暴露你是 AI。`;
      try {
        reply = await generateText({
          system: sys,
          history: history.map(h => ({ role: h.role as 'user' | 'assistant', content: h.content })),
          user: message,
        });
      } catch (e) {
        console.warn('[llm] npc chat 失败，回退 mock:', (e as Error).message);
        reply = mockNpcReply(message, npc.name, npc.description, systemPrompt, history.length);
      }
    }
    return ok({ reply, turn: history.length + 1 });
  });

  // 启动时恢复排队中的任务（进程重启不丢队列）
  void pump();
  registerExportRoutes(app);
}

function submitStageTask(projectId: string, node: StoryNode, stage: string) {
  const base = { projectId, nodeId: node.id };
  switch (stage) {
    case 'script':
      return submitTask({
        ...base, kind: 'text', executor: 'mock-shot-script',
        label: `节点${node.sceneNo} 分镜脚本`,
        input: {
          prompt: node.sceneDesc, refImages: [],
          params: { sceneDesc: node.sceneDesc, dialogues: node.dialogues },
        },
      });
    case 'image': {
      const prompt = node.shotScript?.[0]
        ? `${node.shotScript[0].framing}，${node.shotScript[0].movement}：${node.shotScript[0].desc}`
        : node.sceneDesc;
      return submitTask({
        ...base, kind: 'image', executor: 'mock-image',
        label: `节点${node.sceneNo} 示意图`,
        input: { prompt, refImages: [], params: { aspect: '16:9' } },
      });
    }
    case 'video': {
      const durationSec = node.shotScript?.reduce((s, sh) => s + sh.durationSec, 0) ?? 5;
      const prompt = node.shotScript
        ? node.shotScript.map(s => s.desc).join('；')
        : node.sceneDesc;
      const params = withStoryboardSnapshot({ durationSec }, node.storyboardUrl);
      return submitTask({
        ...base, kind: 'video', executor: 'mock-video',
        label: `节点${node.sceneNo} 视频`,
        input: { prompt, refImages: [], params },
      });
    }
    default:
      return { error: `未知阶段: ${stage}（支持 script/image/video）` };
  }
}
