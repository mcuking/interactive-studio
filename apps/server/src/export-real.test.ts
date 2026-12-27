import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerExportRoutes } from './export-routes.js';
import { exportService } from './export-service.js';
import { ffmpegPath, ffprobePath, probeMediaFile } from './media.js';
import { store } from './store.js';

const root = mkdtempSync(path.join(tmpdir(), 'interactive-studio-real-export-'));
const outDir = path.join(root, 'out');
const tmpDir = path.join(root, 'work');
const app = Fastify({ logger: false });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

async function waitJob(id: string) {
  for (let i = 0; i < 900; i++) {
    const job = exportService.getPublic(id)!;
    if (['success', 'failed', 'cancelled'].includes(job.status)) return job;
    await sleep(100);
  }
  throw new Error(`等待真实导出超时：${id}`);
}
function run(bin: string, args: string[]) {
  const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${bin} exit ${r.status}: ${r.stderr}`);
  return r;
}

beforeAll(async () => {
  process.env.EXPORT_DIR = outDir;
  process.env.EXPORT_TMP_DIR = tmpDir;
  exportService.exportDirOverride = outDir;
  exportService.tmpDirOverride = tmpDir;
  registerExportRoutes(app);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  exportService.shutdown();
  await exportService.whenIdle();
  rmSync(root, { recursive: true, force: true });
});

describe('真实 FFmpeg + HTTP 成片导出', () => {
  it('单节点多轨导出：字幕、叠加图、外挂音频、真实下载/HEAD/Range', { timeout: 120_000 }, async () => {
    const png = path.join(root, 'red.png');
    const wav = path.join(root, 'tone.wav');
    run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:d=0.1', '-frames:v', '1', png]);
    run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.5', '-ac', '1', wav]);
    const project = store.createProject({ title: '真实导出验收', idea: 'test', aspect: '16:9', style: 'x', variables: [], status: 'draft' });
    const now = Date.now();
    const node = {
      id: 'node-real-export', projectId: project.id, sceneNo: '1.1', title: '标题含特殊字符 / 成片', sceneDesc: '', dialogues: [], options: [],
      isStart: true, isEnding: true, position: { x: 0, y: 0 }, status: 'done', interactions: [], shotScript: null, storyboardUrl: null, videoUrl: null,
    };
    store.upsertNode(node as never);
    store.upsertTimeline({
      nodeId: node.id, updatedAt: now, tracks: [
        { id: 'main', kind: 'video', muted: false, clips: [
          { id: 'v1', sourceUrl: '/api/media/mock-video.mp4', in: 0, out: 2, volume: 0.8, transition: 'cut' },
          { id: 'v2', sourceUrl: '/api/media/mock-video.mp4', in: 2, out: 4, volume: 0.8, transition: 'dissolve' },
        ] },
        { id: 'sub', kind: 'subtitle', muted: false, clips: [
          { id: 's1', sourceUrl: '', in: 0, out: 3, volume: 0, startSec: 0.5, text: '你好，世界！\n第二行字幕',
            style: { fontSize: 52, color: '#FFE066', outlineColor: '#112233', outlineWidth: 4, bold: true, position: 'bottom', align: 'center' } },
        ] },
        { id: 'pic', kind: 'image', muted: false, clips: [
          { id: 'i1', sourceUrl: 'data:image/png;base64,' + readFileSync(png).toString('base64'), in: 0, out: 2, volume: 0, startSec: 1,
            layout: { widthPct: 25, xPct: 5, yPct: 10, opacity: 1 } },
        ] },
        { id: 'aud', kind: 'audio', muted: false, clips: [
          { id: 'a1', sourceUrl: 'data:audio/wav;base64,' + readFileSync(wav).toString('base64'), in: 0, out: 1.5, volume: 0.5, startSec: 1, fadeInSec: 0.2, fadeOutSec: 0.2 },
        ] },
      ],
    } as never);
    const res = await app.inject({ method: 'POST', url: `/api/nodes/${node.id}/export`, payload: { quality: '540p' } });
    expect(res.statusCode, res.body).toBe(200);
    const created = res.json();
    expect(created.ok).toBe(true);
    expect(created.data).not.toHaveProperty('work');
    expect(created.data).not.toHaveProperty('artifactFile');
    expect(created.data).not.toHaveProperty('diagnostic');
    const job = await waitJob(created.data.id);
    const stored = exportService.getStored(job.id);
    expect(job.status, stored?.diagnostic ?? job.error).toBe('success');
    expect(job).toMatchObject({ progress: 100, stage: 'done', attempts: 1, kind: 'node', label: '标题含特殊字符 / 成片', width: 960, height: 540, fps: 30 });
    expect(job.outputUrl).toBe(`/api/exports/${job.id}/download`);
    expect(job.durationSec).toBeCloseTo(3.5, 1);
    expect(job.includedNodes?.[0]).toMatchObject({ nodeId: node.id, durationSec: 3.5 });
    expect(job).not.toHaveProperty('work');
    expect(job).not.toHaveProperty('artifactFile');
    expect(job).not.toHaveProperty('diagnostic');

    const file = path.join(outDir, `${job.id}.mp4`);
    const bytes = statSync(file).size;
    expect(bytes).toBe(job.sizeBytes);
    const full = await app.inject({ method: 'GET', url: job.outputUrl });
    expect(full.statusCode).toBe(200);
    expect(full.headers['content-type']).toBe('video/mp4');
    expect(Number(full.headers['content-length'])).toBe(bytes);
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(full.rawPayload.length).toBe(bytes);
    expect(full.rawPayload.subarray(4, 8).toString()).toBe('ftyp');
    const attachment = await app.inject({ method: 'GET', url: `${job.outputUrl}?download=1` });
    expect(attachment.statusCode).toBe(200);
    expect(attachment.headers['content-disposition']).toMatch(/^attachment; filename=".+\.mp4"; filename\*=UTF-8''/);
    const range = await app.inject({ method: 'GET', url: job.outputUrl, headers: { range: 'bytes=0-99' } });
    expect(range.statusCode).toBe(206);
    expect(range.headers['content-range']).toBe(`bytes 0-99/${bytes}`);
    expect(range.rawPayload.length).toBe(100);
    expect(range.rawPayload.equals(full.rawPayload.subarray(0, 100))).toBe(true);
    const head = await app.inject({ method: 'HEAD', url: job.outputUrl });
    expect(head.statusCode).toBe(200);
    expect(Number(head.headers['content-length'])).toBe(bytes);
    expect(head.rawPayload.length).toBe(0);

    const probe = await probeMediaFile(file, { url: job.outputUrl });
    expect(probe).toMatchObject({ ok: true, kind: 'video', width: 960, height: 540, fps: 30, hasVideo: true, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac' });
    expect(probe.durationSec).toBeGreaterThan(3.3);
    expect(probe.durationSec).toBeLessThan(3.7);
    const info = JSON.parse(run(ffprobePath(), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]).stdout);
    const video = info.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const audio = info.streams.find((s: { codec_type: string }) => s.codec_type === 'audio');
    expect(video).toMatchObject({ codec_name: 'h264', width: 960, height: 540, avg_frame_rate: '30/1', nb_frames: '105' });
    expect(audio).toMatchObject({ codec_name: 'aac', sample_rate: '48000', channels: 2 });
    const volume = run(ffmpegPath(), ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-']).stderr;
    expect(volume).toMatch(/max_volume:\s*-\d/);
    expect(volume).not.toMatch(/max_volume:\s*-9[01]/);
    // 抽取叠加图层有效期内/后的真实成片帧，验证红色图片与黄色字幕确实进入编码结果。
    const frame = (sec: number) => spawnSync(ffmpegPath(), ['-v', 'error', '-ss', String(sec), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 16 * 1024 * 1024 }).stdout;
    const before = frame(1.5);
    const after = frame(3.4);
    expect(before.length).toBe(960 * 540 * 3);
    expect(after.length).toBe(960 * 540 * 3);
    const regionRed = (buf: Buffer) => {
      let n = 0;
      for (let y = 70; y < 175; y++) for (let x = 65; x < 275; x++) {
        const i = (y * 960 + x) * 3;
        if (buf[i]! > 180 && buf[i + 1]! < 90 && buf[i + 2]! < 90) n++;
      }
      return n;
    };
    expect(regionRed(before)).toBeGreaterThan(15_000);
    expect(regionRed(after)).toBeLessThan(2_000);
    const yellow = (buf: Buffer) => {
      let n = 0;
      for (let y = 400; y < 520; y++) for (let x = 250; x < 710; x++) {
        const i = (y * 960 + x) * 3;
        if (buf[i]! > 180 && buf[i + 1]! > 130 && buf[i + 2]! < 140) n++;
      }
      return n;
    };
    expect(yellow(before)).toBeGreaterThan(150);
  });
});
