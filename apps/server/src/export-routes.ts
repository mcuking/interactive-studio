/** 成片导出 HTTP API：创建、观察、重试/取消、Range 播放与下载、媒体探测。 */
import { promises as fs, statSync } from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type { FastifyInstance } from 'fastify';
import type { ExportRequest, Project, Release } from '@interactive-studio/shared';
import { store } from './store.js';
import { exportService, resolveExportQuality, publicExportJob } from './export-service.js';
import { buildNodeWork, buildProjectWork, buildReleaseWork } from './export-plan.js';
import { sendMediaFile } from './mock-media.js';
import { ExportError, toExportError } from './export-errors.js';
import { materializeMedia, probeMediaFile, ensureDir, defaultWorkRoot } from './media.js';

const ok = <T>(data: T) => ({ ok: true as const, data });
const err = (error: string) => ({ ok: false as const, error });
function failure(reply: import('fastify').FastifyReply, error: unknown, fallbackStatus = 400) {
  const ex = toExportError(error);
  const status = ex.code === 'not_found' ? 404 : ex.code === 'ffmpeg_missing' ? 503 : ex.code === 'render_failed' || ex.code === 'internal' ? 500 : fallbackStatus;
  return reply.code(status).send({ ok: false as const, error: ex.message, code: ex.code });
}

/** 发布联动：已通过审核的 Release 自动入队项目成片；任何失败都不影响发布响应。 */
export function enqueueReleaseExport(release: Release, project: Project): { jobId?: string; skipped?: string } {
  try {
    if (release.status !== 'approved') return { skipped: 'not_approved' };
    const auto = process.env.EXPORT_AUTO_ON_PUBLISH;
    if (auto === '0' || auto === 'false') return { skipped: 'disabled' };
    const quality = resolveExportQuality(undefined, project.aspect);
    const built = buildReleaseWork(release, project, quality);
    if (!built.ok) return { skipped: built.error };
    const job = exportService.enqueue({
      projectId: project.id, kind: 'project', releaseId: release.id, label: built.result.label, work: built.result.work,
      sourceUpdatedAt: built.result.sourceUpdatedAt, includedNodes: built.result.includedNodes,
    });
    return { jobId: job.id };
  } catch (e) {
    console.warn('[exports] 发布后自动导出未能入队：', e instanceof Error ? e.message : String(e));
    return { skipped: 'enqueue_failed' };
  }
}

export function registerExportRoutes(app: FastifyInstance): void {
  // ---------- 单节点成片 ----------
  app.post('/api/nodes/:nodeId/export', (req, reply) => {
    try {
      const { nodeId } = req.params as { nodeId: string };
      const body = (req.body ?? {}) as ExportRequest;
      const node = store.getNode(nodeId);
      if (!node) return reply.code(404).send({ ok: false, error: '节点不存在', code: 'not_found' });
      const project = store.getProject(node.projectId);
      if (!project) return reply.code(404).send({ ok: false, error: '项目不存在', code: 'not_found' });
      const quality = resolveExportQuality(body.quality, project.aspect);
      const saved = store.getTimeline(nodeId);
      const built = buildNodeWork(node, project, saved, quality);
      if (!built.ok) return reply.code(400).send({ ok: false, error: built.error, code: 'invalid_timeline' });
      const job = exportService.enqueue({
        projectId: project.id, kind: 'node', nodeId, label: built.label,
        sourceUpdatedAt: saved?.updatedAt, includedNodes: [{ nodeId, title: built.label, durationSec: Math.round(built.duration * 1e6) / 1e6 }],
        work: built.work,
      });
      return ok(exportService.getPublic(job.id) ?? publicExportJob(job));
    } catch (e) { return failure(reply, e); }
  });

  // ---------- 项目 / 发布快照成片 ----------
  app.post('/api/projects/:id/export', (req, reply) => {
    try {
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as ExportRequest;
      const project = store.getProject(id);
      if (!project) return reply.code(404).send({ ok: false, error: '项目不存在', code: 'not_found' });
      if (body.releaseId !== undefined && (typeof body.releaseId !== 'string' || !body.releaseId.trim())) {
        return reply.code(400).send({ ok: false, error: 'releaseId 必须是非空字符串。' });
      }
      const quality = resolveExportQuality(body.quality, project.aspect);
      let result;
      if (body.releaseId) {
        const release = store.getRelease(body.releaseId);
        if (!release || release.projectId !== id) return reply.code(404).send({ ok: false, error: 'Release 不存在', code: 'not_found' });
        if (release.status !== 'approved') return reply.code(400).send({ ok: false, error: '仅已通过的发布快照可以导出。', code: 'release_not_approved' });
        const built = buildReleaseWork(release, project, quality);
        if (!built.ok) return reply.code(400).send({ ok: false, error: built.error, code: 'invalid_timeline' });
        result = built.result;
      } else {
        const projectNodes = store.listNodes(id);
        const projectTimelines = new Map(projectNodes.map(n => [n.id, store.getTimeline(n.id)] as const));
        const built = buildProjectWork(project, projectNodes, (nodeId) => {
          return projectTimelines.get(nodeId) ?? null;
        }, quality);
        if (!built.ok) return reply.code(400).send({ ok: false, error: built.error, code: 'invalid_timeline' });
        result = built.result;
      }
      const job = exportService.enqueue({
        projectId: id, kind: 'project', releaseId: body.releaseId, label: result.label, work: result.work,
        sourceUpdatedAt: result.sourceUpdatedAt, includedNodes: result.includedNodes,
      });
      return ok(exportService.getPublic(job.id) ?? publicExportJob(job));
    } catch (e) { return failure(reply, e); }
  });

  app.get('/api/projects/:id/exports', (req, reply) => {
    const { id } = req.params as { id: string };
    if (!store.getProject(id)) return reply.code(404).send({ ok: false, error: '项目不存在' });
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    reply.header('Cache-Control', 'no-store');
    return ok(exportService.list(id, { nodeId: q.nodeId, releaseId: q.releaseId, kind: q.kind, status: q.status }));
  });

  app.get('/api/exports/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    const job = exportService.getPublic(id);
    if (!job) return reply.code(404).send({ ok: false, error: '导出任务不存在', code: 'not_found' });
    reply.header('Cache-Control', 'no-store');
    return ok(job);
  });

  app.post('/api/exports/:id/retry', (req, reply) => {
    const { id } = req.params as { id: string };
    const r = exportService.retry(id);
    if (!r.job) return reply.code(r.notFound ? 404 : 409).send({ ok: false, error: r.error });
    reply.header('Cache-Control', 'no-store');
    return ok(exportService.getPublic(r.job.id) ?? r.job);
  });

  app.post('/api/exports/:id/cancel', (req, reply) => {
    const { id } = req.params as { id: string };
    const r = exportService.cancel(id);
    if (!r.job) return reply.code(r.notFound ? 404 : 409).send({ ok: false, error: r.error });
    reply.header('Cache-Control', 'no-store');
    return ok(r.job);
  });

  // ---------- 成片 Range 流式播放 / 附件下载 ----------
  app.get('/api/exports/:id/download', (req, reply) => {
    const { id } = req.params as { id: string };
    const job = exportService.getStored(id);
    if (!job) return reply.code(404).send({ ok: false, error: '导出任务不存在' });
    if (job.status !== 'success') {
      return reply.code(409).header('Cache-Control', 'no-store').send({ ok: false, error: job.status === 'failed' ? '导出失败，没有可下载的成片。' : '成片尚未生成完成。' });
    }
    const file = exportService.artifactPath(id);
    if (!file) return reply.code(404).header('Cache-Control', 'no-store').send({ ok: false, error: '成片文件不存在或已被清理。' });
    let size: number;
    try {
      const st = statSync(file);
      if (!st.isFile() || st.size <= 0) throw new Error('empty');
      size = st.size;
    } catch {
      return reply.code(404).header('Cache-Control', 'no-store').send({ ok: false, error: '成片文件不存在或已被清理。' });
    }
    const q = (req.query ?? {}) as { download?: string };
    const attachment = q.download === '1' || q.download === 'true';
    const filename = `${job.label.replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 80) || 'interactive-studio'}.mp4`;
    return sendMediaFile(file, size, req.headers.range, reply, { cacheControl: 'private, max-age=3600', filename: attachment ? filename : undefined });
  });

  // ---------- 显式媒体探测（不写入项目/资产，仅临时取回并清理） ----------
  const probe = async (rawUrl: unknown, reply: import('fastify').FastifyReply) => {
    let workDir = '';
    try {
      if (typeof rawUrl !== 'string' || !rawUrl.trim()) return reply.code(400).send({ ok: false, error: 'url 必填' });
      if (rawUrl.length > 400_000_000) return reply.code(400).send({ ok: false, error: '媒体地址过长。' });
      await ensureDir(defaultWorkRoot());
      workDir = path.join(defaultWorkRoot(), `probe-${nanoid(10)}`);
      await fs.mkdir(workDir, { recursive: true });
      const file = await materializeMedia(rawUrl.trim(), workDir, 'probe');
      const info = await probeMediaFile(file, { url: rawUrl.startsWith('data:') ? 'data:inline' : rawUrl });
      if (!info.ok) throw new ExportError('unsupported_media', '文件不包含可用的视频或音频流。');
      await fs.rm(workDir, { recursive: true, force: true });
      workDir = '';
      reply.header('Cache-Control', 'no-store');
      return ok(info);
    } catch (e) {
      if (workDir) {
        await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
        workDir = '';
      }
      return failure(reply, e, 400);
    } finally {
      if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  };
  app.get('/api/media/probe', (req, reply) => probe(((req.query ?? {}) as { url?: string }).url, reply));
  app.post('/api/media/probe', (req, reply) => {
    const b = (req.body ?? {}) as { url?: unknown; sourceUrl?: unknown };
    return probe(b.url ?? b.sourceUrl, reply);
  });
}
