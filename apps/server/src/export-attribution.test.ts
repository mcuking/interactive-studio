import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { enqueueReleaseExport, registerExportRoutes } from './export-routes.js';
import { exportService } from './export-service.js';
import { store } from './store.js';

describe('export release attribution through HTTP and SQLite', () => {
  const app = Fastify({ logger: false });
  let projectId = '';
  let otherProjectId = '';
  let nodeId = '';
  let approvedId = '';
  let rejectedId = '';
  let otherReleaseId = '';
  let releaseJobId = '';
  let draftJobId = '';
  let nodeJobId = '';

  beforeAll(async () => {
    vi.spyOn(exportService as unknown as { schedule(id: string): void }, 'schedule').mockImplementation(() => {});
    registerExportRoutes(app);
    await app.ready();
    const p = store.createProject({ title: '归属验收', idea: 'test', aspect: '16:9', style: 'x', variables: [], status: 'draft' });
    projectId = p.id;
    const other = store.createProject({ title: '另一个项目', idea: 'test', aspect: '16:9', style: 'x', variables: [], status: 'draft' });
    otherProjectId = other.id;
    nodeId = `node-export-owner-${Date.now()}`;
    const node = {
      id: nodeId, projectId, sceneNo: '1', title: '主场景', sceneDesc: '', dialogues: [], options: [],
      isStart: true, isEnding: true, position: { x: 0, y: 0 }, status: 'done', interactions: [],
      shotScript: null, storyboardUrl: null, videoUrl: '/api/media/mock-video.mp4',
    };
    store.upsertNode(node as never);
    const timeline = { updatedAt: Date.now(), tracks: [{ id: 'v', kind: 'video', muted: false, clips: [
      { id: 'c', sourceUrl: '/api/media/mock-video.mp4', in: 0, out: 1, volume: 1, transition: 'cut' },
    ] }] };
    store.upsertTimeline({ nodeId, ...timeline } as never);
    const base = {
      title: '归属验收', synopsis: '', coverUrl: null, nodes: [node], entryNodeId: nodeId,
      variables: [], reviewNotes: [], timelines: { [nodeId]: { nodeId, version: 1, ...timeline } },
    };
    approvedId = store.createRelease(projectId, { ...base, status: 'approved' } as never).id;
    rejectedId = store.createRelease(projectId, { ...base, status: 'rejected' } as never).id;
    otherReleaseId = store.createRelease(otherProjectId, { ...base, nodes: [], timelines: {}, status: 'approved' } as never).id;
  });

  afterAll(async () => { await app.close(); vi.restoreAllMocks(); });

  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });

  it('approved release export survives create, get, list and filter projection', async () => {
    const created = await post(`/api/projects/${projectId}/export`, { releaseId: approvedId, quality: '540p' });
    expect(created.statusCode, created.body).toBe(200);
    const job = created.json().data;
    releaseJobId = job.id;
    expect(job).toMatchObject({ projectId, kind: 'project', releaseId: approvedId, status: 'queued' });
    expect(job).not.toHaveProperty('work');
    expect(store.getExport(releaseJobId)).toMatchObject({ releaseId: approvedId, work: { releaseId: approvedId, aspect: '16:9', quality: { width: 960 } } });
    expect(store.getExport(releaseJobId)!.work.segments).toHaveLength(1);

    const detail = (await app.inject({ method: 'GET', url: `/api/exports/${releaseJobId}` })).json().data;
    expect(detail).toMatchObject({ id: releaseJobId, releaseId: approvedId });
    expect(detail).not.toHaveProperty('work');
    const matched = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/exports?releaseId=${approvedId}&kind=project` })).json().data;
    expect(matched.map((j: { id: string }) => j.id)).toContain(releaseJobId);
    expect(matched.every((j: { releaseId: string }) => j.releaseId === approvedId)).toBe(true);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}/exports?releaseId=rel_other` })).json().data).toEqual([]);
  });

  it('draft project and node jobs carry no release identity', async () => {
    const projectExport = await post(`/api/projects/${projectId}/export`, { quality: '540p' });
    expect(projectExport.statusCode, projectExport.body).toBe(200);
    draftJobId = projectExport.json().data.id;
    const nodeExport = await post(`/api/nodes/${nodeId}/export`, { quality: '540p' });
    expect(nodeExport.statusCode, nodeExport.body).toBe(200);
    nodeJobId = nodeExport.json().data.id;
    for (const id of [draftJobId, nodeJobId]) {
      expect(store.getExport(id)).not.toHaveProperty('releaseId');
      expect(store.getExport(id)!.work).not.toHaveProperty('releaseId');
      const detail = (await app.inject({ method: 'GET', url: `/api/exports/${id}` })).json().data;
      expect(detail).not.toHaveProperty('releaseId');
    }
    const filtered = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/exports?releaseId=${approvedId}` })).json().data;
    expect(filtered.map((j: { id: string }) => j.id)).toEqual([releaseJobId]);
  });

  it('auto-publish enqueue records approved snapshot identity and skips rejected releases', async () => {
    const prior = process.env.EXPORT_AUTO_ON_PUBLISH;
    delete process.env.EXPORT_AUTO_ON_PUBLISH;
    try {
    const before = store.listExports(projectId).length;
    const release = store.getRelease(approvedId)!;
    const rejected = store.getRelease(rejectedId)!;
    expect(enqueueReleaseExport(rejected, store.getProject(projectId)!)).toEqual({ skipped: 'not_approved' });
    expect(store.listExports(projectId).length).toBe(before);
    const result = enqueueReleaseExport(release, store.getProject(projectId)!);
    expect(result.jobId, JSON.stringify(result)).toBeTruthy();
    expect(store.getExport(result.jobId!)).toMatchObject({ releaseId: approvedId, work: { releaseId: approvedId } });
    const listed = exportService.list(projectId, { releaseId: approvedId });
    expect(listed.map(j => j.id)).toContain(result.jobId);
    expect(exportService.getPublic(result.jobId!)).toMatchObject({ releaseId: approvedId });
    } finally {
      if (prior === undefined) delete process.env.EXPORT_AUTO_ON_PUBLISH;
      else process.env.EXPORT_AUTO_ON_PUBLISH = prior;
    }
  });

  it('rejects invalid, empty, rejected and cross-project release references without enqueueing', async () => {
    const before = store.listExports(projectId).length;
    for (const value of [null, 1, {}, [], true, '', '   ', 'rel_missing']) {
      const res = await post(`/api/projects/${projectId}/export`, { releaseId: value });
      expect([400, 404], `value=${String(value)}`).toContain(res.statusCode);
      expect(res.json().ok).toBe(false);
    }
    const rejected = await post(`/api/projects/${projectId}/export`, { releaseId: rejectedId });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toMatchObject({ ok: false, code: 'release_not_approved' });
    const cross = await post(`/api/projects/${projectId}/export`, { releaseId: otherReleaseId });
    expect(cross.statusCode).toBe(404);
    expect(cross.json()).toMatchObject({ ok: false, code: 'not_found' });
    expect((await post('/api/projects/missing/export', { releaseId: approvedId })).statusCode).toBe(404);
    expect(store.listExports(projectId).length).toBe(before);
    expect(store.getRelease(approvedId)!.timelines![nodeId]!.tracks).toHaveLength(1);
  });
});
