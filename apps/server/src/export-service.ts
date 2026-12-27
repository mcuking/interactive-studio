/**
 * 真实成片导出的任务编排：独立于付费生成队列，默认串行执行，
 * 状态持久化到 SQLite，失败按错误分类做有界自动重试；取消会终止 FFmpeg。
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nanoid } from 'nanoid';
import {
  EXPORT_QUALITY_PRESETS, buildTimelinePlan,
  type ExportJob, type ExportKind, type ExportQuality, type ExportRequest,
  type ExportStage, type ExportStatus, type TimelineTrack,
} from '@interactive-studio/shared';
import { store as defaultStore } from './store.js';
import { ExportError, toExportError } from './export-errors.js';
import type { StoredExportJob, ExportWorkSpec, ExportSegmentSpec } from './export-types.js';
import { renderTimeline, concatSegments, type RenderArtifacts } from './render.js';

export interface ExportStorePort {
  insertExport(job: StoredExportJob): StoredExportJob;
  getExport(id: string): StoredExportJob | null;
  listExports(projectId: string): StoredExportJob[];
  listRecoverableExports(): StoredExportJob[];
  updateExport(id: string, patch: Partial<StoredExportJob>): StoredExportJob | null;
}
export interface RenderServicePort {
  renderTimeline: typeof renderTimeline;
  concatSegments: typeof concatSegments;
}

const PRESETS = Object.keys(EXPORT_QUALITY_PRESETS) as (keyof typeof EXPORT_QUALITY_PRESETS)[];
const PRESET_NAMES: ExportQuality['preset'][] = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium'];
const isPreset = (v: unknown): v is keyof typeof EXPORT_QUALITY_PRESETS => typeof v === 'string' && (PRESETS as string[]).includes(v);

/** 将请求的质量参数校验/补全为不可变完整规格；竖屏仅交换默认宽高，显式宽高优先。 */
export function resolveExportQuality(input: ExportRequest['quality'], aspect: '16:9' | '9:16'): ExportQuality {
  if (input !== undefined && (input === null || (typeof input !== 'object' && typeof input !== 'string') || Array.isArray(input))) {
    throw new ExportError('invalid_input', '导出规格 quality 必须是预设名称或对象。');
  }
  const baseName = typeof input === 'string' ? input : '720p';
  if (!isPreset(baseName)) throw new ExportError('invalid_input', '不支持的导出分辨率预设。');
  const base: ExportQuality = { ...EXPORT_QUALITY_PRESETS[baseName] };
  if (aspect === '9:16') [base.width, base.height] = [base.height, base.width];
  if (input && typeof input === 'object') {
    const patch = input as Record<string, unknown>;
    for (const key of Object.keys(patch)) {
      if (!['width', 'height', 'fps', 'crf', 'preset', 'audioBitrateKbps'].includes(key)) {
        throw new ExportError('invalid_input', `不支持的导出规格字段：${key}`);
      }
      if (patch[key] !== undefined) (base as unknown as Record<string, unknown>)[key] = patch[key];
    }
  }
  const finiteInt = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v);
  if (!finiteInt(base.width) || base.width < 64 || base.width > 3840 || base.width % 2 !== 0 ||
      !finiteInt(base.height) || base.height < 64 || base.height > 3840 || base.height % 2 !== 0) {
    throw new ExportError('invalid_input', '成片宽高须为 64–3840 的偶数。');
  }
  if (!finiteInt(base.fps) || base.fps < 1 || base.fps > 60) throw new ExportError('invalid_input', '帧率须为 1–60 的整数。');
  if (!finiteInt(base.crf) || base.crf < 0 || base.crf > 51) throw new ExportError('invalid_input', '画质 crf 须为 0–51 的整数。');
  if (!PRESET_NAMES.includes(base.preset)) throw new ExportError('invalid_input', '不支持的编码预设。');
  if (!finiteInt(base.audioBitrateKbps) || base.audioBitrateKbps < 32 || base.audioBitrateKbps > 512) {
    throw new ExportError('invalid_input', '音频码率须为 32–512 kbps 的整数。');
  }
  return base;
}

export interface CreateExportInput {
  projectId: string;
  kind: ExportKind;
  releaseId?: string;
  label: string;
  work: ExportWorkSpec;
  nodeId?: string;
  sourceUpdatedAt?: number;
  includedNodes?: { nodeId: string; title: string; durationSec: number }[];
  retryOf?: string;
}

export interface ExportListFilter {
  nodeId?: string;
  releaseId?: string;
  kind?: string;
  status?: string;
}

/** 对外公开的任务视图：剥离冻结时间轴、内部诊断与磁盘文件名。 */
export function publicExportJob(job: StoredExportJob): ExportJob {
  const { work: _work, artifactFile: _artifactFile, diagnostic: _diagnostic, ...pub } = job;
  const releaseId = job.releaseId ?? job.work.releaseId;
  return releaseId ? { ...pub, releaseId } : pub;
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : fallback;
}

/** 错误摘要脱敏：不把带签名/token 的 URL、数据 URI、本机绝对路径或堆栈带到公开状态。 */
export function publicErrorSummary(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  let s = raw.replace(/data:[^\s]+/gi, '[内嵌素材]').replace(/https?:\/\/[^\s"'<>]+/gi, '[链接已隐藏]');
  s = s.replace(/file:\/\/[^\s"'<>]+/gi, '[本地路径]');
  s = s.replace(/(?:[A-Za-z]:)?(?:\/Users\/|\/tmp\/|\/var\/|\/private\/)[^\s"'<>]*/g, '[本地路径]');
  s = s.replace(/\s+at\s+[^\n]+/g, '').replace(/\s+/g, ' ').trim();
  return (s || '导出失败。').slice(0, 600);
}

export class ExportService {
  private readonly db: ExportStorePort;
  private readonly renderer: RenderServicePort;
  private readonly pending: string[] = [];
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly cancelled = new Set<string>();
  private readonly waiters: (() => void)[] = [];
  private activeAbort: AbortController | null = null;
  private activeId: string | null = null;
  private pumpRunning = false;
  private shuttingDown = false;
  private lastPersist = new Map<string, { at: number; pct: number }>();
  /** 直接注入导出目录（测试用）；否则运行时读取 EXPORT_DIR / DATA_DIR。 */
  exportDirOverride?: string;
  tmpDirOverride?: string;

  constructor(deps: { store?: ExportStorePort; renderer?: Partial<RenderServicePort> } = {}) {
    this.db = deps.store ?? defaultStore;
    this.renderer = {
      renderTimeline: deps.renderer?.renderTimeline ?? renderTimeline,
      concatSegments: deps.renderer?.concatSegments ?? concatSegments,
    };
  }

  get exportDir(): string {
    return this.exportDirOverride ?? (process.env.EXPORT_DIR?.trim()
      ? path.resolve(process.env.EXPORT_DIR)
      : path.join(path.resolve(process.env.DATA_DIR || process.cwd()), 'exports'));
  }
  private get tmpDir(): string {
    return this.tmpDirOverride ?? (process.env.EXPORT_TMP_DIR?.trim()
      ? path.resolve(process.env.EXPORT_TMP_DIR)
      : path.join(os.tmpdir(), 'interactive-studio-exports'));
  }
  private get maxAttempts(): number { return envInt('EXPORT_MAX_ATTEMPTS', 2, 1, 8); }
  private get retryDelayMs(): number { return envInt('EXPORT_RETRY_DELAY_MS', 800, 10, 60000); }

  /** 新任务入队并立即唤醒串行执行器。 */
  enqueue(input: CreateExportInput): StoredExportJob {
    const id = `exp_${nanoid(12)}`;
    const job: StoredExportJob = {
      id, projectId: input.projectId, kind: input.kind, label: input.label, releaseId: input.releaseId,
      status: 'queued', progress: 0, attempts: 0, createdAt: Date.now(), stage: 'queued',
      nodeId: input.nodeId, sourceUpdatedAt: input.sourceUpdatedAt,
      includedNodes: input.includedNodes, retryOf: input.retryOf,
      work: JSON.parse(JSON.stringify(input.work)) as ExportWorkSpec,
    };
    this.db.insertExport(job);
    this.schedule(job.id);
    return job;
  }

  list(projectId: string, filter: ExportListFilter = {}): ExportJob[] {
    return this.db.listExports(projectId).filter(j => (
      (!filter.nodeId || j.nodeId === filter.nodeId) &&
      (!filter.releaseId || (j.releaseId ?? j.work.releaseId) === filter.releaseId) &&
      (!filter.kind || j.kind === filter.kind) &&
      (!filter.status || j.status === filter.status)
    )).map(publicExportJob);
  }
  getPublic(id: string): ExportJob | null {
    const j = this.db.getExport(id);
    return j ? publicExportJob(j) : null;
  }
  getStored(id: string): StoredExportJob | null { return this.db.getExport(id); }

  /** 下载/播放所需的受控路径；只允许服务端生成的产物名，绝不使用请求参数拼接。 */
  artifactPath(id: string): string | null {
    const j = this.db.getExport(id);
    if (!j?.artifactFile || j.artifactFile !== `${j.id}.mp4` || !/^exp_[A-Za-z0-9_-]+\.mp4$/.test(j.artifactFile)) return null;
    const root = path.resolve(this.exportDir);
    const resolved = path.resolve(root, j.artifactFile);
    return path.dirname(resolved) === root ? resolved : null;
  }

  /** 取消排队中或执行中的任务；已完成任务不可取消。 */
  cancel(id: string): { job?: ExportJob; error?: string; notFound?: boolean } {
    const job = this.db.getExport(id);
    if (!job) return { error: '导出任务不存在', notFound: true };
    if (job.status !== 'queued' && job.status !== 'running') return { error: '只有排队中或渲染中的导出任务可以取消。' };
    this.cancelled.add(id);
    const next = this.db.updateExport(id, {
      status: 'cancelled', progress: job.progress, attempts: job.attempts, stage: undefined,
      error: '导出任务已取消。', errorCode: 'cancelled', retryable: false, finishedAt: Date.now(),
    })!;
    if (this.activeId === id) this.activeAbort?.abort(new ExportError('cancelled', '导出任务已取消。'));
    this.notify();
    return { job: publicExportJob(next) };
  }

  /** 手动重试创建新任务，原失败/取消记录保留；不会覆盖已成功产物。 */
  retry(id: string): { job?: ExportJob; error?: string; notFound?: boolean } {
    const cur = this.db.getExport(id);
    if (!cur) return { error: '导出任务不存在', notFound: true };
    if (cur.status !== 'failed' && cur.status !== 'cancelled') {
      return { error: '只有失败或已取消的导出任务可以重试；重新导出请新建任务。' };
    }
    const job = this.enqueue({
      projectId: cur.projectId, kind: cur.kind, label: cur.label, work: cur.work,
      nodeId: cur.nodeId, sourceUpdatedAt: cur.sourceUpdatedAt, includedNodes: cur.includedNodes, retryOf: cur.id,
    });
    return { job: publicExportJob(job) };
  }

  /** 恢复持久化任务：上次进程退出时处于 running 的任务重新排队（重置该次中断尝试的计数）。 */
  start(): void {
    this.shuttingDown = false;
    for (const job of this.db.listRecoverableExports()) {
      if (job.status === 'running') {
        this.db.updateExport(job.id, {
          status: 'queued', stage: 'queued', progress: 0, startedAt: undefined,
          attempts: job.attempts >= this.maxAttempts ? 0 : job.attempts,
          error: '服务重启后已自动恢复渲染。', errorCode: undefined, retryable: undefined,
        });
      }
      this.schedule(job.id);
    }
  }

  /** 进程关闭：停止计时器和活跃 FFmpeg；保留 running 状态，下次 start() 恢复。 */
  shutdown(): void {
    this.shuttingDown = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.pending.length = 0;
    this.activeAbort?.abort(new ExportError('cancelled', '服务正在关闭。'));
    this.notify();
  }

  whenIdle(): Promise<void> {
    if (!this.activeId && !this.pumpRunning && this.pending.length === 0 && this.timers.size === 0) return Promise.resolve();
    return new Promise(resolve => this.waiters.push(resolve));
  }
  private notify(): void {
    if (this.activeId || this.pumpRunning || this.pending.length || this.timers.size) return;
    for (const w of this.waiters.splice(0)) w();
  }

  private schedule(id: string): void {
    if (this.shuttingDown) return;
    if (!this.pending.includes(id)) this.pending.push(id);
    if (this.pumpRunning) return;
    this.pumpRunning = true;
    void this.pumpLoop();
  }

  private async pumpLoop(): Promise<void> {
    try {
      while (!this.shuttingDown) {
        const id = this.pending.shift();
        if (!id) break;
        const job = this.db.getExport(id);
        if (!job || job.status !== 'queued') continue;
        this.activeId = id;
        try { await this.runJob(job); } finally { this.activeId = null; this.activeAbort = null; }
      }
    } finally {
      this.pumpRunning = false;
      this.notify();
    }
  }

  private persistProgress(id: string, percent: number, stage?: ExportStage): void {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    const now = Date.now();
    const prev = this.lastPersist.get(id);
    if (prev && prev.pct === pct && now - prev.at < 200 && pct < 100) return;
    this.lastPersist.set(id, { at: now, pct });
    const patch: Partial<StoredExportJob> = { progress: pct };
    if (stage) patch.stage = stage;
    this.db.updateExport(id, patch);
  }

  private async runJob(job: StoredExportJob): Promise<void> {
    const { id } = job;
    const dir = this.exportDir;
    const workDir = path.join(this.tmpDir, `work-${id}-${nanoid(6)}`);
    const outputPath = path.join(dir, `${id}.mp4`);
    const attempts = job.attempts + 1;
    const controller = new AbortController();
    this.activeAbort = controller;
    this.cancelled.delete(id);
    this.lastPersist.delete(id);
    this.db.updateExport(id, {
      status: 'running', attempts, progress: 0, stage: 'preparing', startedAt: Date.now(), finishedAt: undefined,
      error: undefined, errorCode: undefined, retryable: undefined, diagnostic: undefined,
    });
    const { work } = job;
    const quality = work.quality;
    const report = (stage: 'rendering' | 'verifying', fraction: number) => {
      const f = Math.max(0, Math.min(1, fraction));
      if (stage === 'verifying') this.persistProgress(id, 95, 'verifying');
      else this.persistProgress(id, 10 + f * 80, 'rendering');
    };
    try {
      await fs.mkdir(workDir, { recursive: true });
      await fs.mkdir(dir, { recursive: true });
      this.persistProgress(id, 2, 'preparing');
      let artifacts: RenderArtifacts;
      if (job.kind === 'node') {
        if (!work.tracks) throw new ExportError('invalid_timeline', '导出快照缺少节点时间轴。');
        artifacts = await this.renderer.renderTimeline({
          tracks: work.tracks, outputPath, workDir, quality, signal: controller.signal,
          onProgress: p => report(p.stage, p.fraction),
        });
      } else {
        const segments: ExportSegmentSpec[] = work.segments ?? [];
        if (!segments.length) throw new ExportError('invalid_timeline', '项目没有可导出成片的节点。');
        const plans = segments.map(s => ({ ...s, duration: buildTimelinePlan({ tracks: s.tracks }).duration }));
        const total = plans.reduce((n, s) => n + s.duration, 0);
        if (!(total > 0)) throw new ExportError('invalid_timeline', '项目时间轴没有有效主视频片段。');
        const segPaths: string[] = [];
        let completed = 0;
        artifacts = { probe: { url: '', container: '', durationSec: total, hasVideo: true, hasAudio: true, ok: true }, sizeBytes: 0 };
        for (let i = 0; i < plans.length; i++) {
          const p = plans[i];
          const segDir = path.join(workDir, `seg-${i}`);
          const segOut = path.join(segDir, `segment-${i}.mp4`);
          await fs.mkdir(segDir, { recursive: true });
          let segArtifacts: RenderArtifacts;
          try {
            segArtifacts = await this.renderer.renderTimeline({
              tracks: p.tracks, outputPath: segOut, workDir: segDir, quality, signal: controller.signal,
              onProgress: prog => {
                // 子渲染器的 verifying 不直接等于整片 95%，只按已完成权重推进渲染进度。
                const own = prog.stage === 'verifying' ? 1 : prog.fraction;
                report('rendering', Math.min(0.999, (completed + own * p.duration) / total));
              },
            });
          } catch (e) {
            if (controller.signal.aborted) throw e;
            const inner = toExportError(e);
            throw new ExportError(inner.code, `节点「${p.title}」：${inner.message}`, inner.retryable);
          }
          segPaths.push(segOut);
          completed += p.duration;
          artifacts = segArtifacts;
          report('rendering', Math.min(0.999, completed / total));
        }
        if (segPaths.length === 1) {
          await fs.rename(segPaths[0], outputPath);
          artifacts = await verifyFinalFile(outputPath, total, controller.signal, quality);
        } else {
          artifacts = await this.renderer.concatSegments(segPaths, outputPath, workDir, total, {
            signal: controller.signal,
            quality,
            segmentDurations: plans.map(p => p.duration),
            onProgress: prog => {
              if (prog.stage === 'verifying') this.persistProgress(id, 95, 'verifying');
              else this.persistProgress(id, 90 + Math.min(1, prog.fraction) * 5, 'mixing');
            },
          });
          artifacts = await verifyFinalFile(outputPath, total, controller.signal, quality);
        }
        if (!artifacts.probe.hasVideo || !artifacts.probe.hasAudio) {
          throw new ExportError('render_failed', '成片校验未通过：缺少视频或音频流。');
        }
      }
      if (this.cancelled.has(id) || this.shuttingDown || controller.signal.aborted) {
        throw new ExportError('cancelled', '导出任务已取消。');
      }
      const durationSec = artifacts.probe.durationSec ?? undefined;
      this.db.updateExport(id, {
        status: 'success', progress: 100, stage: 'done', finishedAt: Date.now(),
        artifactFile: `${id}.mp4`, outputUrl: `/api/exports/${id}/download`,
        durationSec, width: artifacts.probe.width, height: artifacts.probe.height, fps: artifacts.probe.fps,
        sizeBytes: artifacts.sizeBytes, error: undefined, errorCode: undefined, retryable: undefined,
      });
    } catch (err) {
      if (this.cancelled.has(id)) {
        await fs.rm(outputPath, { force: true }).catch(() => {});
        return;
      }
      await fs.rm(outputPath, { force: true }).catch(() => {});
      if (this.shuttingDown) return;
      const ex = toExportError(err);
      const summary = publicErrorSummary(ex);
      const current = this.db.getExport(id);
      if (!current || current.status === 'cancelled') return;
      if (ex.retryable && attempts < this.maxAttempts) {
        this.db.updateExport(id, {
          status: 'queued', stage: 'queued', progress: 0,
          error: `第 ${attempts} 次尝试失败，将自动重试：${summary}`, errorCode: ex.code, retryable: true,
          diagnostic: String(err instanceof Error ? err.stack ?? err.message : err).slice(0, 3000),
        });
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          if (!this.shuttingDown) this.schedule(id);
          this.notify();
        }, this.retryDelayMs);
        timer.unref();
        this.timers.add(timer);
      } else {
        this.db.updateExport(id, {
          status: 'failed', finishedAt: Date.now(), error: summary, errorCode: ex.code, retryable: ex.retryable,
          diagnostic: String(err instanceof Error ? err.stack ?? err.message : err).slice(0, 3000),
        });
      }
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
      this.lastPersist.delete(id);
    }
  }
}

/** 单段项目成片改名后仍需验证最终产物（防止 rename 后文件系统异常留下假成功）。 */
async function verifyFinalFile(filePath: string, expectedDuration: number, signal: AbortSignal, quality: ExportQuality): Promise<RenderArtifacts> {
  const { verifyOutput } = await import('./render.js');
  const r = await verifyOutput(filePath, expectedDuration, { signal });
  if (r.probe.width !== quality.width || r.probe.height !== quality.height || r.probe.hasVideo !== true || r.probe.hasAudio !== true) {
    throw new ExportError('render_failed', '成片校验未通过：输出规格与导出规格不一致。');
  }
  return r;
}

/** 生产单例；测试可独立 new ExportService(...) 做注入。 */
export const exportService = new ExportService();
