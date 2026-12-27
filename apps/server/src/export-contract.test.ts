import { describe, expect, it } from 'vitest';
import { EXPORT_QUALITY_PRESETS, buildTimelinePlan, normalizeTimelineTracks } from '@interactive-studio/shared';
import { resolveExportQuality, publicExportJob, publicErrorSummary } from './export-service.js';
import { overlayGeometry, writeAssSubtitle, xfadeEffectFor } from './render.js';
import { probeMediaFile } from './media.js';
import type { StoredExportJob } from './export-types.js';

describe('导出质量契约', () => {
  it('三个预设及缺省值完整且不可变', () => {
    expect(resolveExportQuality(undefined, '16:9')).toEqual(EXPORT_QUALITY_PRESETS['720p']);
    for (const name of ['720p', '1080p', '540p'] as const) {
      const q = resolveExportQuality(name, '16:9');
      expect(q).toEqual(EXPORT_QUALITY_PRESETS[name]);
      expect(q).not.toBe(EXPORT_QUALITY_PRESETS[name]);
    }
    expect(resolveExportQuality('540p', '9:16')).toEqual({ ...EXPORT_QUALITY_PRESETS['540p'], width: 540, height: 960 });
    expect(resolveExportQuality({ width: 800, height: 600 }, '9:16')).toMatchObject({ width: 800, height: 600 });
  });

  it('部分覆盖保留预设基线', () => {
    expect(resolveExportQuality({ crf: 28, preset: 'ultrafast', fps: 24 }, '16:9'))
      .toEqual({ ...EXPORT_QUALITY_PRESETS['720p'], crf: 28, preset: 'ultrafast', fps: 24 });
    expect(resolveExportQuality({ audioBitrateKbps: 96 }, '16:9')).toMatchObject({ width: 1280, height: 720, audioBitrateKbps: 96 });
  });

  it.each([null, [], 42, true, '', '4k', '720P', { foo: 1 }, { width: '1280' }, { width: 1001, height: 562 },
    { width: 1921, height: 1080 }, { fps: 0 }, { fps: 61 }, { fps: 23.5 }, { crf: -1 }, { crf: 52 },
    { preset: 'slow' }, { audioBitrateKbps: 31 }, { audioBitrateKbps: 513 }, { width: null }])('拒绝非法规格 %j', input => {
      expect(() => resolveExportQuality(input as never, '16:9')).toThrow();
    });
});

describe('对外任务与错误脱敏', () => {
  it('不泄漏冻结时间轴、产物路径、诊断，保留发布归属', () => {
    const stored: StoredExportJob = {
      id: 'exp_test', projectId: 'p', kind: 'project', label: '成片', status: 'failed', progress: 0, attempts: 1, createdAt: 1,
      work: { aspect: '16:9', quality: EXPORT_QUALITY_PRESETS['720p'], sourceLabel: '成片', releaseId: 'rel_1' },
      artifactFile: 'exp_test.mp4', diagnostic: '/Users/private/key', errorCode: 'render_failed',
    };
    const pub = publicExportJob(stored);
    expect(pub.releaseId).toBe('rel_1');
    expect(pub).not.toHaveProperty('work');
    expect(pub).not.toHaveProperty('artifactFile');
    expect(pub).not.toHaveProperty('diagnostic');
  });
  it.each([
    ['密钥 https://cdn.example/a?token=secret', 'secret'],
    ['data:image/png;base64,AAAA', 'AAAA'],
    ['file:///tmp/secret/file.mp4', '/tmp/secret'],
    ['读取 /Users/alice/private.mp4 失败', 'alice'],
  ])('错误摘要隐藏敏感来源 %s', (raw, secret) => {
    const out = publicErrorSummary(new Error(raw));
    expect(out).not.toContain(secret);
    expect(out.length).toBeLessThanOrEqual(600);
  });
});

describe('时间轴契约：显式淡入淡出与排程过渡独立', () => {
  it('normalize 保留 fadeInSec/fadeOutSec，不改写用户字段', () => {
    const tracks = normalizeTimelineTracks({ tracks: [{ id: 'a', kind: 'audio', muted: false, clips: [
      { id: 'c', sourceUrl: 'https://example/a.mp3', in: 0, out: 4, volume: 0.5, fadeInSec: 0.3, fadeOutSec: 0.7 },
    ] }] });
    expect(tracks.ok).toBe(true); if (!tracks.ok) return;
    expect(tracks.tracks[0]!.clips[0]).toMatchObject({ fadeInSec: 0.3, fadeOutSec: 0.7 });
  });
  it('主轨由 transition 生成排程，不与显式淡入淡出混淆', () => {
    const tracks = normalizeTimelineTracks({ tracks: [{ id: 'v', kind: 'video', muted: false, clips: [
      { id: 'a', sourceUrl: '/api/media/mock-video.mp4', in: 0, out: 2, volume: 1, transition: 'fade', fadeInSec: 0.4 },
      { id: 'b', sourceUrl: '/api/media/mock-video.mp4', in: 0, out: 2, volume: 1, transition: 'dissolve', fadeOutSec: 0.2 },
    ] }] });
    expect(tracks.ok).toBe(true); if (!tracks.ok) return;
    const plan = buildTimelinePlan({ tracks: tracks.tracks });
    expect(plan.duration).toBeCloseTo(3.5, 6);
    expect(plan.clips[0]).toMatchObject({ fadeIn: 0.5, fadeOut: 0, dissolveOut: 0.5 });
    expect(plan.clips[1]).toMatchObject({ fadeIn: 0, dissolveIn: 0.5, dissolveOut: 0, fadeOut: 0 });
    expect(plan.clips[1]).not.toHaveProperty('fadeInSec');
    expect(tracks.tracks[0]!.clips[0]).toMatchObject({ fadeInSec: 0.4 });
    expect(tracks.tracks[0]!.clips[1]).toMatchObject({ fadeOutSec: 0.2 });
  });
});

describe('xfade 转场兼容映射', () => {
  it('push 不输出 ffmpeg-static 不识别的选项，而是使用同向滑动', () => {
    expect(xfadeEffectFor('push-left')).toBe('slideleft');
    expect(xfadeEffectFor('push-right')).toBe('slideright');
  });
  it('wipe/slide/dissolve 映射到 xfade 实际支持的名称', () => {
    expect(xfadeEffectFor('wipe-left')).toBe('wipeleft');
    expect(xfadeEffectFor('wipe-right')).toBe('wiperight');
    expect(xfadeEffectFor('slide-left')).toBe('slideleft');
    expect(xfadeEffectFor('slide-right')).toBe('slideright');
    expect(xfadeEffectFor('dissolve')).toBe('fade');
    expect(xfadeEffectFor('cut')).toBe('fade');
    expect(xfadeEffectFor('unknown')).toBe('fade');
  });
});

describe('ASS 与叠加布局', () => {
  it('覆盖标签注入与字面转义字符，保留多行', async () => {
    const os = await import('node:os');
    const path = await import('node:path');
    const fs = await import('node:fs/promises');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'is-ass-test-'));
    try {
      const file = path.join(dir, 'x.ass');
      const written = await writeAssSubtitle(file, [{ id: 'sub', kind: 'subtitle', muted: false, clips: [{
        id: 's', sourceUrl: '', in: 0, out: 2, volume: 0, startSec: 0.25,
        text: '字面\\N不是换行\n{注入}\\pos(1,1)\n第三行',
        style: { fontSize: 52, color: '#FFE066', outlineColor: '#112233', outlineWidth: 4, bold: true },
      }] }] as never, 1920, 1080, 4);
      expect(written).toBe(true);
      const ass = await fs.readFile(file, 'utf8');
      expect(ass).toContain('PlayResX: 1920');
      expect(ass).toContain('PlayResY: 1080');
      expect(ass).toContain('Dialogue: 0,0:00:00.25,0:00:02.25,Default');
      expect(ass).toContain('{\\fnPingFang SC\\fs78\\c&H66E0FF&\\3c&H332211&\\bord6.00\\b1\\i0\\an2}');
      // 作者输入的反斜杠逐字保留（成对交给 libass），只有生成器插入的 \N 是换行控制。
      expect(ass).toContain('字面\\\u200BN不是换行\\N\\{注入\\}\\\u200Bpos(1,1)\\N第三行');
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  it('无字幕事件不写文件；画中画默认几何安全且偶数', async () => {
    const os = await import('node:os');
    const path = await import('node:path');
    const fs = await import('node:fs/promises');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'is-ass-test-'));
    try {
      const file = path.join(dir, 'none.ass');
      expect(await writeAssSubtitle(file, [], 1280, 720, 4)).toBe(false);
      await expect(fs.access(file)).rejects.toThrow();
      expect(overlayGeometry(960, 540, undefined, true)).toEqual({ x: 0, y: 0, w: 960, h: 540, opacity: 1 });
      expect(overlayGeometry(960, 540, undefined, false)).toEqual({ x: 634, y: 356, w: 308, h: 172, opacity: 1 });
      const tiny = overlayGeometry(2, 2, { widthPct: 5, xPct: 100, yPct: 100 }, true);
      expect(tiny).toMatchObject({ x: 0, y: 0, opacity: 1 });
      expect(tiny.w % 2).toBe(0); expect(tiny.h % 2).toBe(0);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});

describe('探测端点拒绝不可解码的 SVG', () => {
  it('SVG 不是有效视频素材', async () => {
    const os = await import('node:os');
    const path = await import('node:path');
    const fs = await import('node:fs/promises');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'is-svg-test-'));
    try {
      const file = path.join(dir, 'x.svg');
      await fs.writeFile(file, '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><rect width="50" height="50" fill="red"/></svg>');
      const info = await probeMediaFile(file, { url: 'data:image/svg+xml;base64,AA==' });
      expect(info.ok).toBe(false);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});
