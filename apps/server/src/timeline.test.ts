import { describe, expect, it } from 'vitest';
import {
  activeClipsAt, buildTimelinePlan, isVideoSource, normalizeTimelineTracks, primaryVideoTrack,
  type TimelineClip, type TimelineTrack,
} from '@interactive-studio/shared';

const clip = (id: string, overrides: Partial<TimelineClip> = {}): TimelineClip => ({
  id, sourceUrl: '/api/media/mock-video.mp4', in: 0, out: 4, volume: 1, transition: 'cut', ...overrides,
});
const video = (clips: TimelineClip[], muted = false): TimelineTrack => ({ id: 'v', kind: 'video', clips, muted });
const planOf = (clips: TimelineClip[], muted = false) => buildTimelinePlan({ tracks: [video(clips, muted)] });

describe('isVideoSource：区分真实视频与旧 SVG 占位图', () => {
  it.each([
    ['/api/media/mock-video.mp4', true],
    ['https://cdn.example.test/a.webm?token=1', true],
    ['https://cdn.example.test/video/abc123', true],
    ['blob:http://localhost/x', true],
    ['data:video/mp4;base64,AAAA', true],
    ['https://cdn.example.test/stream?id=42', true],
    ['data:image/svg+xml;base64,AAAA', false],
    ['data:text/plain,hello', false],
    ['/assets/cover.SVG?x=1', false],
    ['https://cdn.example.test/storyboard.png', false],
    ['https://cdn.example.test/a.webp#x', false],
    ['https://cdn.example.test/audio/voice.mp3', false],
    ['https://cdn.example.test/audio/voice.ogg', false],
    ['https://cdn.example.test/audio/voice.wav', false],
    ['https://cdn.example.test/audio/voice.m4a', false],
    ['https://cdn.example.test/file.bin', false],
    ['https://cdn.example.test/document.pdf', false],
    ['javascript:alert(1)', false],
    ['   ', false],
    ['http://[invalid', false],
    ['', false],
    [null, false],
    [undefined, false],
  ])('%s → %s', (url, expected) => {
    expect(isVideoSource(url)).toBe(expected);
  });
});

describe('normalizeTimelineTracks：服务端 EDL 校验', () => {
  it('保留多条非视频轨、trim 标识与地址、缺省 transition 补 cut，并深拷贝剥离未知字段', () => {
    const input = {
      tracks: [
        {
          id: ' v1 ', kind: 'video', muted: false, unknownTrack: 'drop',
          clips: [{ id: ' c1 ', sourceUrl: ' /api/media/mock-video.mp4 ', in: 0.5, out: 3, volume: 0.7, extra: 'drop' }],
        },
        { id: 's1', kind: 'subtitle', muted: true, clips: [] },
        { id: 'a1', kind: 'audio', muted: false, clips: [] },
        { id: 'i1', kind: 'image', muted: false, clips: [] },
        { id: 'x1', kind: 'interaction', muted: false, clips: [] },
      ],
    };
    const result = normalizeTimelineTracks(input);
    expect(result).toEqual({
      ok: true,
      tracks: [
        {
          id: 'v1', kind: 'video', muted: false,
          clips: [{ id: 'c1', sourceUrl: '/api/media/mock-video.mp4', in: 0.5, out: 3, volume: 0.7, transition: 'cut' }],
        },
        { id: 's1', kind: 'subtitle', muted: true, clips: [] },
        { id: 'a1', kind: 'audio', muted: false, clips: [] },
        { id: 'i1', kind: 'image', muted: false, clips: [] },
        { id: 'x1', kind: 'interaction', muted: false, clips: [] },
      ],
    });
    if (result.ok) {
      expect(result.tracks[0]!.clips[0]).not.toBe(input.tracks[0]!.clips[0]);
      expect(result.tracks[0]).not.toHaveProperty('unknownTrack');
      expect(result.tracks[0]!.clips[0]).not.toHaveProperty('extra');
    }
    expect(input.tracks[0]!.id).toBe(' v1 ');
    expect(input.tracks[0]!.clips[0]).not.toHaveProperty('transition');
  });

  it('空轨道列表是合法 EDL', () => {
    expect(normalizeTimelineTracks({ tracks: [] })).toEqual({ ok: true, tracks: [] });
  });

  it('保留显式 transition 三值', () => {
    for (const transition of ['cut', 'fade', 'dissolve'] as const) {
      const result = normalizeTimelineTracks({ tracks: [video([clip('a', { transition })])] });
      expect(result.ok && result.tracks[0]!.clips[0]!.transition).toBe(transition);
    }
  });

  it.each([
    ['null', null], ['数组', []], ['字符串', 'tracks'], ['缺 tracks', {}], ['tracks 非数组', { tracks: {} }],
  ])('拒绝非对象/缺 tracks：%s', (_name, input) => {
    expect(normalizeTimelineTracks(input).ok).toBe(false);
  });

  it('拒绝过多轨道与每轨过多片段', () => {
    const tracks = Array.from({ length: 33 }, (_, i) => ({ id: `t${i}`, kind: 'audio', muted: false, clips: [] }));
    expect(normalizeTimelineTracks({ tracks })).toEqual({ ok: false, error: '轨道数量过多' });
    const clips = Array.from({ length: 501 }, (_, i) => clip(`c${i}`));
    const over = normalizeTimelineTracks({ tracks: [video(clips)] });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toContain('片段数量过多');
    expect(normalizeTimelineTracks({ tracks: [video(clips.slice(0, 500))] }).ok).toBe(true);
    expect(normalizeTimelineTracks({ tracks: tracks.slice(0, 32) }).ok).toBe(true);
  });

  it('拒绝非法轨道字段与重复轨道 id，允许多条视频轨', () => {
    const raw = (track: unknown) => normalizeTimelineTracks({ tracks: [track] });
    expect(raw({ id: '', kind: 'video', muted: false, clips: [] }).ok).toBe(false);
    expect(raw({ id: '   ', kind: 'video', muted: false, clips: [] }).ok).toBe(false);
    expect(raw({ id: 'x'.repeat(81), kind: 'video', muted: false, clips: [] }).ok).toBe(false);
    expect(raw({ id: 'a', kind: 'unknown', muted: false, clips: [] }).ok).toBe(false);
    expect(raw({ id: 'a', kind: 'video', muted: 'false', clips: [] }).ok).toBe(false);
    expect(raw({ id: 'a', kind: 'video', muted: false, clips: 'bad' }).ok).toBe(false);
    expect(raw(null).ok).toBe(false);
    expect(normalizeTimelineTracks({ tracks: [video([]), { id: ' v ', kind: 'video', muted: false, clips: [] }] }).ok).toBe(false);
    // 多条视频轨现在是有意的多轨编辑模型：第一条为主轨，其余作为叠加画中画素材。
    const multi = normalizeTimelineTracks({ tracks: [video([]), { id: 'v2', kind: 'video', muted: false, clips: [] }] });
    expect(multi.ok).toBe(true);
  });

  it('片段 id 在所有轨道中必须唯一', () => {
    const input = {
      tracks: [
        video([clip('same')]),
        { id: 'a', kind: 'audio', muted: false, clips: [clip(' same ')] },
      ],
    };
    const result = normalizeTimelineTracks(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('片段 id 重复');
  });

  it.each([
    ['非对象', null],
    ['id 空', clip(' ')],
    ['id 过长', clip('x'.repeat(81))],
    ['sourceUrl 空', clip('a', { sourceUrl: '   ' })],
    ['sourceUrl 非字符串', clip('a', { sourceUrl: 123 as unknown as string })],
    ['in 负数', clip('a', { in: -0.1 })],
    ['in NaN', clip('a', { in: Number.NaN })],
    ['in 字符串', clip('a', { in: '0' as unknown as number })],
    ['out 等于 in', clip('a', { in: 2, out: 2 })],
    ['out 小于 in', clip('a', { in: 2, out: 1 })],
    ['out Infinity', clip('a', { out: Number.POSITIVE_INFINITY })],
    ['volume 负数', clip('a', { volume: -0.01 })],
    ['volume 大于 1', clip('a', { volume: 1.01 })],
    ['volume NaN', clip('a', { volume: Number.NaN })],
    ['volume 字符串', clip('a', { volume: '1' as unknown as number })],
    ['transition 非法', clip('a', { transition: 'wipe' as unknown as 'cut' })],
    ['transition null', clip('a', { transition: null as unknown as 'cut' })],
  ])('拒绝片段：%s', (_name, badClip) => {
    const result = normalizeTimelineTracks({ tracks: [video([badClip as TimelineClip])] });
    expect(result.ok).toBe(false);
  });
});

describe('buildTimelinePlan：排程与转场', () => {
  it('空时间轴 / 无主视频轨', () => {
    expect(buildTimelinePlan(null)).toEqual({ clips: [], duration: 0, muted: true });
    expect(buildTimelinePlan({ tracks: [] })).toEqual({ clips: [], duration: 0, muted: true });
    expect(buildTimelinePlan({ tracks: [{ id: 'a', kind: 'audio', clips: [clip('a')], muted: false }] }))
      .toEqual({ clips: [], duration: 0, muted: true });
    expect(primaryVideoTrack({ tracks: [{ id: 'a', kind: 'audio', clips: [], muted: false }, video([])] })!.id).toBe('v');
  });

  it('cut 首尾相接且无重叠', () => {
    const plan = planOf([clip('a', { in: 1, out: 4 }), clip('b', { in: 2, out: 4, transition: 'cut' })]);
    expect(plan.duration).toBe(5);
    expect(plan.clips.map(c => [c.id, c.index, c.timelineStart, c.timelineEnd, c.duration, c.fadeIn, c.fadeOut, c.dissolveIn, c.dissolveOut]))
      .toEqual([['a', 0, 0, 3, 3, 0, 0, 0, 0], ['b', 1, 3, 5, 2, 0, 0, 0, 0]]);
    expect(plan.clips[0]!.sourceUrl).toBe('/api/media/mock-video.mp4');
    expect(plan.muted).toBe(false);
  });

  it('fade 不重叠：前段淡出尾、后段淡入头，时长受相邻两段一半与 0.5 上限约束', () => {
    const plan = planOf([
      clip('a', { in: 0, out: 4 }), clip('b', { in: 0, out: 0.6, transition: 'fade' }),
      clip('c', { in: 0, out: 3, transition: 'fade' }),
    ]);
    // a-b 的 fade = min(0.5, 0.3, 2) = 0.3；b-c = min(0.5,1.5,0.3)=0.3
    expect(plan.clips.map(c => [c.id, c.timelineStart, c.timelineEnd, c.fadeIn, c.fadeOut, c.dissolveIn, c.dissolveOut]))
      .toEqual([['a', 0, 4, 0, 0.3, 0, 0], ['b', 4, 4.6, 0.3, 0.3, 0, 0], ['c', 4.6, 7.6, 0.3, 0, 0, 0]]);
    expect(plan.duration).toBeCloseTo(7.6, 10);
    // a→fade 时 c? 最后一段 transition fade 没有下一段，因此无 fadeOut。
    expect(planOf([clip('a'), clip('b', { transition: 'fade' })])!.clips[1]!.fadeOut).toBe(0);
  });

  it('fade 默认上限 0.5', () => {
    const plan = planOf([clip('a', { out: 4 }), clip('b', { out: 4, transition: 'fade' })]);
    expect(plan.clips[0]!.fadeOut).toBe(0.5);
    expect(plan.clips[1]!.fadeIn).toBe(0.5);
    expect(plan.duration).toBe(8);
  });

  it('dissolve 真重叠：总时长扣掉重叠，前段 dissolveOut、后段 dissolveIn', () => {
    const plan = planOf([clip('a', { out: 4 }), clip('b', { out: 4, transition: 'dissolve' }), clip('c', { out: 2 })]);
    expect(plan.clips.map(c => [c.id, c.timelineStart, c.timelineEnd, c.dissolveIn, c.dissolveOut, c.fadeIn]))
      .toEqual([['a', 0, 4, 0, 0.5, 0], ['b', 3.5, 7.5, 0.5, 0, 0], ['c', 7.5, 9.5, 0, 0, 0]]);
    expect(plan.duration).toBeCloseTo(9.5, 10);
  });

  it('首段 fade/dissolve 仅从黑场淡入，时长 min(0.5, d/2)', () => {
    const fade = planOf([clip('a', { out: 4, transition: 'fade' }), clip('b')]).clips[0]!;
    expect([fade.fadeIn, fade.fadeOut, fade.dissolveIn]).toEqual([0.5, 0, 0]);
    const dissolve = planOf([clip('a', { out: 0.8, transition: 'dissolve' })]).clips[0]!;
    expect([dissolve.fadeIn, dissolve.dissolveIn, dissolve.dissolveOut]).toEqual([0.4, 0, 0]);
  });

  it('后续片段 fadeIn 与 dissolveIn 互斥；前一段 fadeOut 与 dissolveOut 互斥', () => {
    const plan = planOf([
      clip('a', { out: 4 }), clip('b', { out: 4, transition: 'dissolve' }),
      clip('c', { out: 4, transition: 'fade' }), clip('d', { out: 4, transition: 'cut' }),
    ]);
    const [a, b, c, d] = plan.clips;
    expect([a!.fadeOut, a!.dissolveOut]).toEqual([0, 0.5]);
    expect([b!.dissolveIn, b!.dissolveOut, b!.fadeIn, b!.fadeOut]).toEqual([0.5, 0, 0, 0.5]);
    expect([c!.dissolveIn, c!.fadeIn, c!.fadeOut, c!.dissolveOut]).toEqual([0, 0.5, 0, 0]);
    expect([d!.fadeIn, d!.dissolveIn]).toEqual([0, 0]);
  });

  it('静音轨标记每个片段 hidden 并让 plan.muted=true', () => {
    const plan = planOf([clip('a'), clip('b')], true);
    expect(plan.muted).toBe(true);
    expect(plan.clips.every(c => c.hidden)).toBe(true);
    expect(activeClipsAt(plan, 1).map(a => [a.opacity, a.gain])).toEqual([[0, 0]]);
  });

  it('clamp 音量并跳过非法输入片段，transition 非法回退 cut', () => {
    const raw = [
      clip('a', { volume: 2 }),
      clip('bad-in', { in: -1, out: 3 }),
      clip('bad-out', { out: 2, in: 2 }),
      clip('bad-nan', { in: Number.NaN }),
      clip('bad-src', { sourceUrl: '  ' }),
      clip('b', { out: 2, volume: -3, transition: 'wipe' as unknown as 'cut' }),
      clip('c', { out: 1, volume: Number.NaN }),
    ];
    const plan = planOf(raw);
    expect(plan.clips.map(c => [c.id, c.index, c.volume, c.transition, c.timelineStart, c.timelineEnd]))
      .toEqual([['a', 0, 1, 'cut', 0, 4], ['b', 1, 0, 'cut', 4, 6], ['c', 2, 0, 'cut', 6, 7]]);
    expect(plan.duration).toBe(7);
  });

  it('不修改输入 EDL', () => {
    const tracks = [video([clip('a'), clip('b', { transition: 'dissolve' })])];
    buildTimelinePlan({ tracks });
    expect(tracks[0]!.clips).toHaveLength(2);
    expect(tracks[0]!.clips[1]).toEqual(clip('b', { transition: 'dissolve' }));
  });
});

describe('activeClipsAt：区间、透明度与增益', () => {
  it('空计划与非有限时间返回空', () => {
    const plan = buildTimelinePlan(null);
    expect(activeClipsAt(plan, 1)).toEqual([]);
    expect(activeClipsAt(planOf([clip('a')]), Number.NaN)).toEqual([]);
    expect(activeClipsAt(planOf([clip('a')]), Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it('左闭右开：硬切边界只取下一段，终点保留最后一段末帧', () => {
    const plan = planOf([clip('a', { in: 1, out: 4 }), clip('b', { in: 2, out: 4 })]);
    expect(activeClipsAt(plan, -5).map(a => [a.clip.id, a.sourceTime, a.opacity, a.gain])).toEqual([['a', 1, 1, 1]]);
    expect(activeClipsAt(plan, 0)).toMatchObject([{ clip: { id: 'a' }, sourceTime: 1, opacity: 1, gain: 1 }]);
    expect(activeClipsAt(plan, 2.999)).toMatchObject([{ clip: { id: 'a' }, sourceTime: 3.999 }]);
    expect(activeClipsAt(plan, 3).map(a => [a.clip.id, a.sourceTime])).toEqual([['b', 2]]);
    expect(activeClipsAt(plan, 4.5).map(a => [a.clip.id, a.sourceTime])).toEqual([['b', 3.5]]);
    expect(activeClipsAt(plan, 5).map(a => [a.clip.id, a.sourceTime, a.opacity])).toEqual([['b', 4, 1]]);
    expect(activeClipsAt(plan, 99).map(a => [a.clip.id, a.sourceTime])).toEqual([['b', 4]]);
    // 源时间永不超过 out，且终点只保留最后一段。
    expect(activeClipsAt(plan, 3).every(a => a.clip.id === 'b')).toBe(true);
  });

  it('fade：前段尾部衰减到近 0，边界黑场后后段从 0 升起', () => {
    const plan = planOf([clip('a', { out: 4, volume: 0.8 }), clip('b', { out: 4, volume: 0.5, transition: 'fade' })]);
    // 过渡区间 [3.5,4)；t=3.75 是旧片段中点，remaining=0.25 → opacity=0.5。
    expect(activeClipsAt(plan, 3.75).map(a => [a.clip.id, a.opacity, a.gain])).toEqual([['a', 0.5, 0.4]]);
    expect(activeClipsAt(plan, 4)).toMatchObject([{ clip: { id: 'b' }, opacity: 0, gain: 0 }]);
    expect(activeClipsAt(plan, 4.25).map(a => [a.clip.id, a.opacity, a.gain])).toEqual([['b', 0.5, 0.25]]);
    expect(activeClipsAt(plan, 4.5)[0]).toMatchObject({ clip: { id: 'b' }, opacity: 1, gain: 0.5 });
    expect(activeClipsAt(plan, 7.999).map(a => a.clip.id)).toEqual(['b']);
    expect(activeClipsAt(plan, 8).map(a => [a.clip.id, a.opacity, a.gain])).toEqual([['b', 1, 0.5]]);
  });

  it('fadeIn 首段：t=0 全黑，半程 0.5，结束后 1', () => {
    const plan = planOf([clip('a', { out: 4, transition: 'fade', volume: 0.6 })]);
    expect(activeClipsAt(plan, 0)).toMatchObject([{ opacity: 0, gain: 0 }]);
    expect(activeClipsAt(plan, 0.25)).toMatchObject([{ opacity: 0.5, gain: 0.3 }]);
    expect(activeClipsAt(plan, 0.5)).toMatchObject([{ opacity: 1, gain: 0.6 }]);
  });

  it('dissolve：重叠区两条，透明度互补、音量按各自增益交叉；源时间映射正确', () => {
    const plan = planOf([clip('a', { in: 1, out: 4, volume: 0.8 }), clip('b', { in: 2, out: 5, volume: 0.4, transition: 'dissolve' })]);
    // a: [0,3] dissolveOut .5；b: [2.5,5.5] dissolveIn .5
    expect(plan.duration).toBe(5.5);
    expect(activeClipsAt(plan, 2.49).map(a => a.clip.id)).toEqual(['a']);
    const atStart = activeClipsAt(plan, 2.5);
    expect(atStart.map(a => [a.clip.id, a.opacity, a.gain])).toEqual([['a', 1, 0.8], ['b', 0, 0]]);
    const mid = activeClipsAt(plan, 2.75);
    expect(mid.map(a => a.clip.id)).toEqual(['a', 'b']);
    expect(mid[0]!.sourceTime).toBeCloseTo(3.75, 10);
    expect(mid[1]!.sourceTime).toBeCloseTo(2.25, 10);
    expect(mid[0]!.opacity).toBe(0.5);
    expect(mid[1]!.opacity).toBe(0.5);
    expect(mid[0]!.opacity + mid[1]!.opacity).toBeCloseTo(1, 6);
    expect(mid.map(a => a.gain)).toEqual([0.4, 0.2]);
    expect(activeClipsAt(plan, 2.999).map(a => [a.clip.id, a.opacity])).toEqual([['a', 0.002], ['b', 0.998]]);
    expect(activeClipsAt(plan, 3).map(a => [a.clip.id, a.opacity])).toEqual([['b', 1]]);
    expect(activeClipsAt(plan, 5.5).map(a => [a.clip.id, a.sourceTime, a.opacity, a.gain])).toEqual([['b', 5, 1, 0.4]]);
  });

  it('短片段 dissolve 的重叠受两段时长一半约束', () => {
    const plan = planOf([clip('a', { out: 4 }), clip('b', { out: 0.6, transition: 'dissolve' })]);
    expect(plan.duration).toBeCloseTo(4 + 0.6 - 0.3, 10);
    expect(plan.clips[1]!.timelineStart).toBeCloseTo(3.7, 10);
    const mid = activeClipsAt(plan, 3.85);
    expect(mid).toHaveLength(2);
    expect(mid[0]!.opacity).toBeCloseTo(0.5, 6);
    expect(mid[1]!.opacity).toBeCloseTo(0.5, 6);
  });

  it('音量 0 或静音轨：仍占时间轴但增益为 0（画面可 hidden）', () => {
    const plan = planOf([clip('a', { volume: 0, out: 2 })]);
    expect(activeClipsAt(plan, 1)).toMatchObject([{ opacity: 1, gain: 0, sourceTime: 1 }]);
  });
});

describe('显式转场时长与扩展转场契约', () => {
  it('规范化保留九种转场和全部显式时序字段且不共享引用', () => {
    const raw = [video(['cut', 'fade', 'dissolve', 'wipe-left', 'wipe-right', 'slide-left', 'slide-right', 'push-left', 'push-right'].map((transition, i) =>
      clip(`c${i}`, { transition: transition as TimelineClip['transition'], transitionSec: i / 10, startSec: i, fadeInSec: 0.25, fadeOutSec: 0.5 })))];
    const result = normalizeTimelineTracks({ tracks: raw });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tracks[0]!.clips.map(c => c.transition)).toEqual(['cut', 'fade', 'dissolve', 'wipe-left', 'wipe-right', 'slide-left', 'slide-right', 'push-left', 'push-right']);
    expect(result.tracks[0]!.clips[8]).toMatchObject({ transitionSec: 0.8, startSec: 8, fadeInSec: 0.25, fadeOutSec: 0.5 });
    raw[0]!.clips[8]!.transitionSec = 1;
    expect(result.tracks[0]!.clips[8]!.transitionSec).toBe(0.8);
  });

  it.each([-0.01, 10.01, NaN, Infinity, '1'])('拒绝非法显式转场时长 %j 并指明片段', value => {
    const result = normalizeTimelineTracks({ tracks: [video([clip('bad', { transitionSec: value as number })])] });
    expect(result).toEqual({ ok: false, error: expect.stringContaining('转场时长无效') });
  });

  it('合法边界 0 与 10 秒保留，缺省沿用 0.5 秒', () => {
    const raw = [clip('zero', { transition: 'dissolve', transitionSec: 0 }), clip('max', { transition: 'wipe-left', transitionSec: 10 }), clip('default', { transition: 'push-right' }), clip('cut', { transition: 'cut', transitionSec: 10 })];
    const normalized = normalizeTimelineTracks({ tracks: [video(raw)] });
    expect(normalized.ok).toBe(true);
    const plan = buildTimelinePlan({ tracks: raw.length ? [video(raw)] : [] });
    expect(plan.clips[0]).toMatchObject({ transitionSec: 0, dissolveIn: 0, fadeIn: 0 });
    expect(plan.clips[1]!.transitionSec).toBeCloseTo(2, 6);
    expect(plan.clips[1]!.dissolveIn).toBeCloseTo(2, 6);
    expect(plan.clips[2]!.transitionSec).toBeCloseTo(0.5, 6);
    expect(plan.clips[2]!.dissolveIn).toBeCloseTo(0.5, 6);
    expect(plan.clips[3]!.transitionSec).toBe(0);
    expect(plan.clips[3]!.dissolveIn).toBe(0);
  });

  it('首段非 cut 只从黑场淡入并受自身时长一半限制', () => {
    const plan = planOf([clip('solo', { out: 1.2, transition: 'wipe-left', transitionSec: 10 })]);
    expect(plan.clips[0]).toMatchObject({ timelineStart: 0, fadeIn: 0.6, dissolveIn: 0, fadeOut: 0 });
    expect(plan.duration).toBe(1.2);
    expect(activeClipsAt(plan, 0.3)[0]).toMatchObject({ opacity: 0.5, visual: 'fade', transitionProgress: 0.5 });
  });

  it.each(['wipe-left', 'wipe-right', 'slide-left', 'slide-right', 'push-left', 'push-right', 'dissolve'] as const)('%s 重叠区不超过前后片段一半并暴露入场元数据', transition => {
    const plan = planOf([clip('a', { out: 1 }), clip('b', { out: 0.8, transition, transitionSec: 10 }), clip('c', { out: 2, transition: 'cut' })]);
    expect(plan.clips[0]!.dissolveOut).toBeCloseTo(0.4, 6);
    expect(plan.clips[0]!.dissolveOutKind).toBe(transition);
    expect(plan.clips[1]!.dissolveIn).toBeCloseTo(0.4, 6);
    expect(plan.clips[1]!.transitionSec).toBeCloseTo(0.4, 6);
    expect(plan.clips[1]!.timelineStart).toBeCloseTo(0.6, 6);
    expect(plan.clips[2]!.timelineStart).toBeCloseTo(1.4, 6);
    expect(plan.duration).toBeCloseTo(3.4, 6);
    const half = activeClipsAt(plan, 0.8);
    expect(half).toHaveLength(2);
    expect(half[0]!.visual).toBe('none');
    expect(half[1]!.visual).toBe(transition === 'dissolve' ? 'fade' : transition);
    expect(half[1]!.transitionProgress).toBeCloseTo(0.5, 6);
    expect(half[1]!.opacity).toBeCloseTo(transition === 'dissolve' ? 0.5 : 1, 6);
    expect(activeClipsAt(plan, 1.2)).toHaveLength(1);
    expect(activeClipsAt(plan, 1.2)[0]!.visual).toBe('none');
  });

  it('fade 不重叠但计入前后淡变，零时长关闭效果', () => {
    const raw = [clip('a', { out: 4 }), clip('b', { out: 2, transition: 'fade', transitionSec: 1 }), clip('c', { out: 2, transition: 'slide-left', transitionSec: 0 })];
    const plan = buildTimelinePlan({ tracks: [video(raw)] });
    expect(plan.clips[0]!.fadeOut).toBe(1);
    expect(plan.clips[1]!.fadeIn).toBe(1);
    expect(plan.clips[1]!.dissolveIn).toBe(0);
    expect(plan.clips[1]!.timelineStart).toBe(4);
    expect(plan.clips[2]!.dissolveIn).toBe(0);
    expect(plan.clips[2]!.timelineStart).toBe(6);
    expect(plan.duration).toBe(8);
    expect(activeClipsAt(plan, 3.5)[0]).toMatchObject({ opacity: 0.5, visual: 'none' });
    expect(activeClipsAt(plan, 4.5)[0]).toMatchObject({ opacity: 0.5, visual: 'fade', transitionProgress: 0.5 });
    expect(plan.clips[0]!.dissolveOutKind).toBeUndefined();
  });
});
