import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerRoutes } from './routes.js';
import { exportService } from './export-service.js';
import { store } from './store.js';

describe('publication reports automatic export outcome without changing the snapshot', () => {
  const app = Fastify({ logger: false });
  const prior = process.env.EXPORT_AUTO_ON_PUBLISH;
  let projectId = '';

  beforeAll(async () => {
    vi.spyOn(exportService as unknown as { schedule(id: string): void }, 'schedule').mockImplementation(() => {});
    registerRoutes(app);
    await app.ready();
    const project = store.createProject({
      title: '发布联动验收', idea: '一段普通的离线故事', aspect: '16:9', style: 'x', variables: [], status: 'draft',
    });
    projectId = project.id;
    store.upsertNode({
      id: `pub-node-${Date.now()}`, projectId, sceneNo: '1', title: '开始', sceneDesc: '普通的场景',
      dialogues: [], options: [], isStart: true, isEnding: true, position: { x: 0, y: 0 }, status: 'draft',
      interactions: [], shotScript: null, storyboardUrl: null, videoUrl: '/api/media/mock-video.mp4',
    });
  });
  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
    if (prior === undefined) delete process.env.EXPORT_AUTO_ON_PUBLISH;
    else process.env.EXPORT_AUTO_ON_PUBLISH = prior;
  });
  const publish = () => app.inject({ method: 'POST', url: `/api/projects/${projectId}/publish`, payload: {} });

  it('reports a real approved release job that is immediately visible to get, list and release filter', async () => {
    delete process.env.EXPORT_AUTO_ON_PUBLISH;
    const response = await publish();
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body.ok).toBe(true);
    expect(body.data).toMatchObject({ projectId, status: 'approved', version: 1 });
    expect(body.data.autoExport.jobId).toBeTypeOf('string');
    const jobId = body.data.autoExport.jobId as string;
    expect(store.getRelease(body.data.id)).not.toHaveProperty('autoExport');
    expect(store.getProject(projectId)?.status).toBe('published');
    const job = await app.inject({ method: 'GET', url: `/api/exports/${jobId}` });
    expect(job.statusCode, job.body).toBe(200);
    expect(job.json().data).toMatchObject({ id: jobId, projectId, kind: 'project', releaseId: body.data.id });
    const listed = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/exports?releaseId=${body.data.id}` })).json();
    expect(listed.data.map((j: { id: string }) => j.id)).toContain(jobId);
  });

  it('reports disabled auto export while retaining a successful published snapshot', async () => {
    process.env.EXPORT_AUTO_ON_PUBLISH = '0';
    const before = store.listExports(projectId).length;
    const body = (await publish()).json();
    expect(body.data).toMatchObject({ status: 'approved', version: 2, autoExport: { skipped: 'disabled' } });
    expect(body.data.autoExport.jobId).toBeUndefined();
    expect(store.listExports(projectId).length).toBe(before);
  });
});
