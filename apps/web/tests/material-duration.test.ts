import { describe, expect, it } from 'vitest';
import {
  assessMaterialClip, collectMaterialRefs, materialRequirement, MediaProbeCache, normalizeProbeResponse, summarizeMaterials,
  type MaterialClip, type MaterialProbeSnapshot, type MaterialTrack,
} from '../src/material-duration';

const video = (durationSec: number | null = 3): MaterialProbeSnapshot => ({ ok: true, durationSec, hasVideo: true, hasAudio: true, kind: 'video' });
const audio = (durationSec: number | null = 3): MaterialProbeSnapshot => ({ ok: true, durationSec, hasVideo: false, hasAudio: true, kind: 'audio' });
const still: MaterialProbeSnapshot = { ok: true, durationSec: null, hasVideo: true, hasAudio: false, kind: 'image' };

function clip(id: string, sourceUrl: string, i = 0, o = 3): MaterialClip {
  return { id, sourceUrl, in: i, out: o, volume: 1 };
}

describe('editor material probing', () => {
  it('only media tracks require probing and skips empty references left to schema validation', () => {
    expect(['video', 'audio', 'image', 'subtitle', 'interaction'].map(materialRequirement)).toEqual(['video', 'audio', 'image', null, null]);
    const tracks: MaterialTrack[] = [
      { kind: 'video', clips: [clip('main', '/api/media/mock-video.mp4'), clip('blank', '   ')] },
      { kind: 'audio', clips: [clip('music', 'data:audio/wav;base64,AA==')] },
      { kind: 'image', clips: [clip('png', 'https://cdn.invalid/still.png')] },
      { kind: 'subtitle', clips: [clip('sub', 'https://cdn.invalid/not-a-subtitle.mp4')] },
      { kind: 'interaction', clips: [clip('choice', 'https://cdn.invalid/decision.json')] },
    ];
    expect(collectMaterialRefs(tracks)).toMatchObject([
      { clipId: 'main', url: '/api/media/mock-video.mp4', requirement: 'video', in: 0, out: 3, toleranceSec: 0.05 },
      { clipId: 'music', requirement: 'audio' },
      { clipId: 'png', requirement: 'image' },
    ]);
  });

  it.each([
    ['exact full duration', 0, 3, 'valid', ''],
    ['within inclusive tolerance', 0, 3.05, 'valid', ''],
    ['just beyond tolerance', 0, 3.06, 'invalid', '出点 3.06s 超出素材真实时长 3s'],
    ['in point at the end', 3, 3.2, 'invalid', '入点 3s 不在素材真实时长内'],
    ['in point within the exporter rounding guard', 2.999, 3, 'invalid', '不在素材真实时长内'],
    ['in point inside the rounding guard from below', 2.9995, 3, 'invalid', '不在素材真实时长内'],
    ['in point just before the exporter rounding guard', 2.9989, 3, 'valid', ''],
    ['trimmed start past end tolerance', 3.01, 3.03, 'invalid', '入点 3.01s 不在素材真实时长内'],
    ['multiple seconds too long', 0, 8, 'invalid', '出点 8s 超出素材真实时长 3s'],
  ] as const)('validates actual video duration: %s', (_label, i, o, status, message) => {
    const result = assessMaterialClip({ in: i, out: o }, 'video', { status: 'ready', probe: video() });
    expect(result.status).toBe(status);
    expect(result.durationSec).toBe(3);
    if (message) expect(result.message).toContain(message);
  });

  it('blocks strict schema-valid edits when the requested out point exceeds a shorter real source', () => {
    // 结构与 shared 规则都允许 0..8 秒；但真实素材只有 1.2 秒时 UI 不能保存。
    const longEnoughForSchema = clip('short', '/media/blue-tone.mp4', 0, 8);
    expect(longEnoughForSchema.out).toBeGreaterThan(1.2 + 0.05);
    expect(assessMaterialClip(longEnoughForSchema, 'video', { status: 'ready', probe: video(1.2) })).toMatchObject({ status: 'invalid', durationSec: 1.2 });
    expect(assessMaterialClip({ in: 0, out: 1.25 }, 'video', { status: 'ready', probe: video(1.2) })).toMatchObject({ status: 'valid' });
  });

  it('checks the required real stream rather than trusting the track kind or extension', () => {
    const bounds = { in: 0, out: 3 };
    expect(assessMaterialClip(bounds, 'video', { status: 'ready', probe: audio(3) }).message).toContain('视频流');
    expect(assessMaterialClip(bounds, 'video', { status: 'ready', probe: { ...video(3), ok: false } }).message).toContain('视频流');
    expect(assessMaterialClip(bounds, 'video', { status: 'ready', probe: still }).message).toContain('视频流');
    expect(assessMaterialClip(bounds, 'audio', { status: 'ready', probe: { ...video(3), hasAudio: false } }).message).toContain('音频流');
    expect(assessMaterialClip(bounds, 'audio', { status: 'ready', probe: { ...audio(3), ok: false } }).message).toContain('音频流');
    // 容器里同时含音轨时，即使来源是 MP4 也可用于音频轨，但仍按真实时长约束出点。
    expect(assessMaterialClip(bounds, 'audio', { status: 'ready', probe: video(3) })).toMatchObject({ status: 'valid' });
    expect(assessMaterialClip({ in: 0, out: 60 }, 'audio', { status: 'ready', probe: video(3) })).toMatchObject({ status: 'invalid' });
  });

  it('only allows still images from the start for arbitrary display durations and bounds animated overlays by real duration', () => {
    expect(assessMaterialClip({ in: 0, out: 600 }, 'image', { status: 'ready', probe: still })).toEqual({ clipId: '', requirement: 'image', status: 'valid', durationSec: null });
    expect(assessMaterialClip({ in: 0.001, out: 600 }, 'image', { status: 'ready', probe: still })).toMatchObject({ status: 'valid', durationSec: null });
    expect(assessMaterialClip({ in: 0.0011, out: 600 }, 'image', { status: 'ready', probe: still })).toMatchObject({ status: 'invalid', durationSec: null, message: expect.stringContaining('入点必须为 0') });
    // 非法/非有限出点仍由共享结构校验拒绝；素材判定不能因此把正入点静帧误报为有效。
    for (const out of [600, 0, Number.NaN, Number.POSITIVE_INFINITY, '600', undefined]) {
      expect(assessMaterialClip({ in: 1, out } as any, 'image', { status: 'ready', probe: still })).toMatchObject({ status: 'invalid', durationSec: null, message: expect.stringContaining('入点必须为 0') });
    }
    expect(assessMaterialClip({ in: 0, out: 600 }, 'image', { status: 'ready', probe: audio(3) }).message).toContain('图片或视频流');
    // 动图/视频作为叠加素材仍受自身时长限制。
    expect(assessMaterialClip({ in: 0, out: 600 }, 'image', { status: 'ready', probe: video(1.2) })).toMatchObject({ status: 'invalid', durationSec: 1.2 });
    expect(assessMaterialClip({ in: 0, out: 1.2 }, 'image', { status: 'ready', probe: video(1.2) })).toMatchObject({ status: 'valid' });
  });

  it('treats missing/zero duration and malformed probe data as unsafe rather than valid', () => {
    for (const durationSec of [null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const state = { status: 'ready' as const, probe: { ...video(), durationSec } };
      if (Number.isNaN(durationSec) || durationSec === Infinity) {
        expect(() => normalizeProbeResponse(state.probe)).toThrow('无效数据');
      } else {
        expect(assessMaterialClip({ in: 0, out: 1 }, 'video', state)).toMatchObject({ status: 'invalid', durationSec: null });
        expect(assessMaterialClip({ in: 0, out: 1 }, 'audio', { status: 'ready', probe: { ...audio(), durationSec } })).toMatchObject({ status: 'invalid', durationSec: null });
      }
    }
    for (const raw of [null, {}, { ok: 'yes', durationSec: 3, hasVideo: true, hasAudio: true }, { ...video(), kind: 'document' }]) {
      expect(() => normalizeProbeResponse(raw)).toThrow('无效数据');
    }
    expect(normalizeProbeResponse({ ok: true, durationSec: null, hasVideo: true, hasAudio: false, kind: 'image', width: 1920, url: 'ignored' })).toEqual(still);
  });

  it('reports checking, probe failure and aggregate errors so save can be blocked', () => {
    const tracks: MaterialTrack[] = [
      { kind: 'video', clips: [clip('v1', '/ok.mp4', 0, 2)] },
      { kind: 'audio', clips: [clip('music', '/broken.wav')] },
      { kind: 'subtitle', clips: [clip('caption', '/missing.mp4')] },
    ];
    const pending = summarizeMaterials(tracks, () => undefined);
    expect(pending.checking).toBe(true);
    expect(pending.errors).toEqual([]);

    const probing = summarizeMaterials(tracks, () => ({ status: 'probing' }));
    expect(probing.checking).toBe(true);

    const state: Record<string, any> = { '/ok.mp4': { status: 'ready', probe: video(2) }, '/broken.wav': { status: 'error', message: '无法解析素材' } };
    const failed = summarizeMaterials(tracks, url => state[url]);
    expect(failed.checking).toBe(false);
    expect(failed.errors).toEqual(['片段 music：无法探测素材：无法解析素材']);
    expect(failed.byClipId.get('v1')).toMatchObject({ status: 'valid', durationSec: 2 });
    expect(failed.byClipId.has('caption')).toBe(false);

    state['/ok.mp4'] = { status: 'ready', probe: video(1.5) };
    const short = summarizeMaterials(tracks, url => state[url]);
    expect(short.byClipId.get('v1')).toMatchObject({ status: 'invalid', durationSec: 1.5 });
    expect(short.errors).toHaveLength(2);
  });

  it('shares media errors across clips with the same URL but validates each clip bounds separately', () => {
    const tracks: MaterialTrack[] = [
      { kind: 'video', clips: [clip('a', '/same.mp4', 0, 3), clip('b', '/same.mp4', 0, 4)] },
      { kind: 'audio', clips: [clip('c', '/same.mp4', 0, 3)] },
    ];
    const summary = summarizeMaterials(tracks, () => ({ status: 'ready', probe: video(3) }));
    expect(summary.byClipId.get('a')?.status).toBe('valid');
    expect(summary.byClipId.get('b')?.status).toBe('invalid');
    expect(summary.byClipId.get('c')?.status).toBe('valid');
  });
});

describe('MediaProbeCache', () => {
  it('deduplicates identical URLs, caches successful and failed outcomes, and can reset for retry', async () => {
    const calls: string[] = [];
    const notifications: number[] = [];
    const cache = new MediaProbeCache(async url => {
      calls.push(url);
      if (url === '/bad.mp4') throw new Error('素材不可达');
      return video(url === '/short.mp4' ? 1.2 : 8);
    }, () => notifications.push(calls.length));
    const first = cache.ensure(['/short.mp4', '/short.mp4', '/bad.mp4', '/bad.mp4']);
    expect(cache.get('/short.mp4')).toEqual({ status: 'probing' });
    expect(cache.get('/bad.mp4')).toEqual({ status: 'probing' });
    await first;
    expect(calls).toEqual(['/short.mp4', '/bad.mp4']);
    expect(cache.get('/short.mp4')).toEqual({ status: 'ready', probe: video(1.2) });
    expect(cache.get('/bad.mp4')).toEqual({ status: 'error', message: '素材不可达' });
    expect(notifications.length).toBeGreaterThanOrEqual(3);

    await cache.ensure(['/short.mp4', '/bad.mp4']);
    expect(calls).toHaveLength(2);
    cache.reset();
    expect(cache.get('/short.mp4')).toBeUndefined();
    await cache.ensure(['/short.mp4']);
    expect(calls).toEqual(['/short.mp4', '/bad.mp4', '/short.mp4']);
  });

  it('ignores late results from requests that started before a reset', async () => {
    const resolvers: Array<(value: unknown) => void> = [];
    let calls = 0;
    const cache = new MediaProbeCache(url => new Promise(resolve => { calls += 1; resolvers.push(resolve); void url; }));
    const oldLoad = cache.ensure(['/clip.mp4']);
    expect(calls).toBe(0);
    await Promise.resolve();
    expect(calls).toBe(1);
    cache.reset();
    const newLoad = cache.ensure(['/clip.mp4']);
    await Promise.resolve();
    expect(calls).toBe(2);

    resolvers[0]!(video(1)); // 上一次节点/重载的迟到响应：不能覆盖新请求的 checking 状态。
    await oldLoad;
    expect(cache.get('/clip.mp4')).toEqual({ status: 'probing' });

    resolvers[1]!(video(9));
    await newLoad;
    expect(cache.get('/clip.mp4')).toEqual({ status: 'ready', probe: video(9) });
    expect(calls).toBe(2);
  });

  it('keeps a newer successful probe when an older request settles after it', async () => {
    const resolvers: Array<(value: unknown) => void> = [];
    const cache = new MediaProbeCache(() => new Promise(resolve => { resolvers.push(resolve); }));
    const oldLoad = cache.ensure(['/clip.mp4']);
    await Promise.resolve();
    cache.reset();
    const newLoad = cache.ensure(['/clip.mp4']);
    await Promise.resolve();

    resolvers[1]!(video(9));
    await newLoad;
    expect(cache.get('/clip.mp4')).toEqual({ status: 'ready', probe: video(9) });
    resolvers[0]!(video(1));
    await oldLoad;
    expect(cache.get('/clip.mp4')).toEqual({ status: 'ready', probe: video(9) });
  });

  it('does not request whitespace-only references, which are left to structural validation', async () => {
    const calls: string[] = [];
    let notifications = 0;
    const cache = new MediaProbeCache(async url => { calls.push(url); return video(); }, () => { notifications += 1; });
    await expect(cache.ensure(['', '   ', '\t\n'])).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    expect(notifications).toBe(0);
    expect(cache.get('   ')).toBeUndefined();
  });

  it('turns malformed successful responses into a visible error and never throws from ensure', async () => {
    const cache = new MediaProbeCache(async () => ({ ok: true, durationSec: 'forever' }));
    await expect(cache.ensure(['/clip.mp4'])).resolves.toBeUndefined();
    expect(cache.get('/clip.mp4')).toEqual({ status: 'error', message: '探测服务返回了无效数据。' });
    const denied = new MediaProbeCache(async () => { throw 'forbidden'; });
    await expect(denied.ensure(['/private.mp4'])).resolves.toBeUndefined();
    expect(denied.get('/private.mp4')).toEqual({ status: 'error', message: '探测失败' });
  });
});
