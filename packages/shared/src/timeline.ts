/**
 * 时间轴（EDL）纯函数：校验持久化数据，并把片段排程为可预览的播放计划。
 * 预览只消费主视频轨；音频/字幕等轨暂未接入预览，保存时原样保留。
 */
import type { Timeline, TimelineClip, TimelineTrack } from './index.js';

export const TIMELINE_TRACK_KINDS: readonly TimelineTrack['kind'][] = ['video', 'image', 'audio', 'subtitle', 'interaction'];
export const TIMELINE_TRANSITIONS: readonly TimelineClip['transition'][] = ['cut', 'fade', 'dissolve', 'wipe-left', 'wipe-right', 'slide-left', 'slide-right', 'push-left', 'push-right'];
/** 淡入淡出 / 叠化的最大过渡时长（秒）；实际时长还受相邻片段时长的一半约束。 */
export const MAX_TRANSITION_SEC = 0.5;
/** 显式 transitionSec 的允许上限；未指定时沿用旧版 0.5 秒上限。 */
export const MAX_EXPLICIT_TRANSITION_SEC = 10;
/** Mock 离线素材的真实长度（apps/server/assets/mock-video.mp4）。 */
export const MOCK_VIDEO_DURATION_SEC = 8;

export interface PlannedClip {
  index: number;
  id: string;
  sourceUrl: string;
  /** 素材内入/出点（秒）。 */
  in: number;
  out: number;
  duration: number;
  /** 片段在时间轴上的绝对位置（秒）。dissolve 会与前一段重叠。 */
  timelineStart: number;
  timelineEnd: number;
  volume: number;
  transition: NonNullable<TimelineClip['transition']>;
  /** 黑场淡入/淡出时长。 */
  fadeIn: number;
  fadeOut: number;
  /** 与前一段交叉叠化的重叠时长。 */
  dissolveIn: number;
  dissolveOut: number;
  /** 与后一段重叠的转场类型（由后一段的 transition 决定）。 */
  dissolveOutKind?: NonNullable<TimelineClip['transition']>;
  hidden: boolean;
  /** 本片段实际生效的到场转场时长（黑场淡入、叠化或擦除/滑动重叠）。 */
  transitionSec: number;
}

export interface TimelinePlan {
  clips: PlannedClip[];
  duration: number;
  muted: boolean;
}

export interface ActiveClip {
  clip: PlannedClip;
  /** 当前时刻对应的素材内时间（秒）。 */
  sourceTime: number;
  /** 0-1：已包含黑场淡入淡出、叠化与轨道隐藏。 */
  opacity: number;
  /** 0-1：片段音量 × 过渡包络；轨道隐藏时为 0。 */
  gain: number;
  /** 到场转场的视觉类型（fade 透明度、wipe 擦除、slide 滑入、push 推入）。 */
  visual: 'none' | 'fade' | 'wipe-left' | 'wipe-right' | 'slide-left' | 'slide-right' | 'push-left' | 'push-right';
  /** 到场转场进度 0..1；非转场区间为 1。 */
  transitionProgress: number;
}

/**
 * 判断素材能否作为视频候选（最终仍由浏览器的媒体解码器裁决）。
 * 兼容无扩展名的旧视频 CDN 地址；有扩展名时必须明确是视频格式，
 * 不能把音频、图片、文档或未知资源交给主视频轨（否则会形成“有画面”的假可播状态）。
 */
export function isVideoSource(url: string | null | undefined): boolean {
  if (typeof url !== 'string' || !url.trim()) return false;
  if (/^data:video\//i.test(url)) return true;
  if (/^data:/i.test(url)) return false;
  if (/^blob:/i.test(url)) return true;
  try {
    const parsed = new URL(url, 'http://local.invalid');
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const path = parsed.pathname.toLowerCase();
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    // 目录或无扩展名的资源路径（旧版 Mock/CDN 形态）仍保留为候选。
    if (dot <= 0) return Boolean(name);
    return /\.(mp4|m4v|webm|ogv|mov|mkv|avi|mpe?g|mpd|m3u8|3gp|3g2|flv|wmv)$/.test(name);
  } catch {
    return false;
  }
}

/** 预览使用的主视频轨：第一条 kind === 'video' 的轨道。 */
export function primaryVideoTrack(timeline: Pick<Timeline, 'tracks'> | null | undefined): TimelineTrack | null {
  // 运行时可能拿到旧数据、损坏 JSON 或部分字段缺失；只选择结构可安全排程的视频轨。
  const tracks: unknown = timeline && typeof timeline === 'object' ? timeline.tracks : undefined;
  if (!Array.isArray(tracks)) return null;
  return tracks.find((t): t is TimelineTrack => !!t && typeof t === 'object'
    && (t as { kind?: unknown }).kind === 'video'
    && Array.isArray((t as { clips?: unknown }).clips)) ?? null;
}

export function clipDuration(clip: Pick<TimelineClip, 'in' | 'out'>): number {
  return clip.out - clip.in;
}

/**
 * 把主视频轨的片段排成播放计划：
 * - cut：首尾相接，硬切；
 * - fade：不重叠，前一段尾部淡出、后一段头部淡入（过渡中点黑场）；
 * - dissolve：后一段提前重叠开始，两段透明度/音量线性交叉。
 * 首片段的 dissolve 无前段可叠，按 fade 从黑场淡入处理。
 */
export function buildTimelinePlan(timeline: Pick<Timeline, 'tracks'> | null | undefined): TimelinePlan {
  const track = primaryVideoTrack(timeline);
  if (!track) return { clips: [], duration: 0, muted: true };
  const planned: PlannedClip[] = [];
  let cursor = 0;
  for (const clip of track.clips) {
    // 不信任外部/历史 EDL：跳过空对象、缺失标识、错误素材类型和非法数值，不能向播放器抛异常。
    if (!clip || typeof clip !== 'object') continue;
    const sourceUrl = (clip as { sourceUrl?: unknown }).sourceUrl;
    if (typeof sourceUrl !== 'string' || !sourceUrl.trim()) continue;
    if (typeof clip.id !== 'string' || !clip.id.trim()) continue;
    if (typeof clip.in !== 'number' || typeof clip.out !== 'number' || !Number.isFinite(clip.in) || !Number.isFinite(clip.out) || clip.in < 0) continue;
    const duration = clip.out - clip.in;
    if (!Number.isFinite(duration) || duration <= 0) continue;
    const transition: NonNullable<TimelineClip['transition']> =
      TIMELINE_TRANSITIONS.includes(clip.transition) && clip.transition ? clip.transition : 'cut';
    const requested = typeof clip.transitionSec === 'number' && Number.isFinite(clip.transitionSec)
      ? Math.min(MAX_EXPLICIT_TRANSITION_SEC, Math.max(0, clip.transitionSec))
      : MAX_TRANSITION_SEC;
    const overlappingIn = transition === 'dissolve' || transition.startsWith('wipe-') || transition.startsWith('slide-') || transition.startsWith('push-');
    const index = planned.length;
    let start = cursor;
    let fadeIn = 0;
    let dissolveIn = 0;
    const prev = planned[index - 1];
    if (!prev) {
      // 首片段没有可叠化的对象；淡入效果仍生效。
      fadeIn = transition === 'cut' ? 0 : Math.min(requested, duration / 2);
      cursor = start + duration;
    } else if (overlappingIn) {
      const overlap = Math.min(requested, duration / 2, prev.duration / 2);
      start = cursor - overlap;
      dissolveIn = overlap;
      prev.dissolveOut = overlap;
      prev.dissolveOutKind = transition;
      cursor = start + duration;
    } else if (transition === 'fade') {
      const fade = Math.min(requested, duration / 2, prev.duration / 2);
      fadeIn = fade;
      prev.fadeOut = fade;
      cursor = start + duration;
    } else {
      cursor = start + duration;
    }
    const volume = Number.isFinite(clip.volume) ? Math.min(1, Math.max(0, clip.volume)) : 0;
    planned.push({
      index,
      id: clip.id,
      sourceUrl: clip.sourceUrl,
      in: clip.in,
      out: clip.out,
      duration,
      timelineStart: start,
      timelineEnd: start + duration,
      volume,
      transition,
      fadeIn,
      fadeOut: 0,
      dissolveIn,
      dissolveOut: 0,
      hidden: Boolean(track.muted),
      transitionSec: transition === 'cut' ? 0 : Math.max(fadeIn, dissolveIn),
    });
  }
  return { clips: planned, duration: cursor, muted: Boolean(track.muted) };
}

/**
 * 某一时刻处于画面中的片段（通常 1 个，dissolve 重叠区为 2 个）。
 * 区间为左闭右开；timeline.duration 终点保留最后一段的末帧。
 */
export function activeClipsAt(plan: TimelinePlan, time: number): ActiveClip[] {
  if (!plan.clips.length || !Number.isFinite(time)) return [];
  const t = Math.min(plan.duration, Math.max(0, time));
  const eps = 1e-7;
  const finalFrame = t >= plan.duration - eps;
  const active: ActiveClip[] = [];
  for (const clip of plan.clips) {
    const isLast = clip.index === plan.clips.length - 1;
    const inRange = t >= clip.timelineStart - eps && (t < clip.timelineEnd - eps || (finalFrame && isLast));
    if (!inRange) continue;
    const local = Math.min(clip.duration, Math.max(0, t - clip.timelineStart));
    let opacity = 1;
    if (clip.fadeIn > 0 && local < clip.fadeIn) opacity = Math.min(opacity, local / clip.fadeIn);
    if (clip.fadeOut > 0) {
      const remaining = clip.timelineEnd - t;
      if (remaining < clip.fadeOut) opacity = Math.min(opacity, Math.max(0, remaining) / clip.fadeOut);
    }
    if (clip.dissolveIn > 0 && clip.transition === 'dissolve' && local < clip.dissolveIn) opacity = Math.min(opacity, local / clip.dissolveIn);
    if (clip.dissolveOut > 0 && (clip.dissolveOutKind ?? 'dissolve') === 'dissolve') {
      const remaining = clip.timelineEnd - t;
      if (remaining < clip.dissolveOut) opacity = Math.min(opacity, Math.max(0, remaining) / clip.dissolveOut);
    }
    if (clip.hidden) opacity = 0;
    const opacityRounded = Math.round(Math.min(1, Math.max(0, opacity)) * 1e6) / 1e6;
    const transitioningIn = !clip.hidden && local < clip.dissolveIn || (!clip.hidden && local < clip.fadeIn);
    let visual: ActiveClip['visual'] = 'none';
    let transitionProgress = 1;
    if (!clip.hidden && clip.dissolveIn > 0 && local < clip.dissolveIn) {
      visual = clip.transition === 'dissolve' ? 'fade' : clip.transition as ActiveClip['visual'];
      transitionProgress = local / clip.dissolveIn;
    } else if (!clip.hidden && clip.fadeIn > 0 && local < clip.fadeIn) {
      visual = 'fade';
      transitionProgress = local / clip.fadeIn;
    } else if (!clip.hidden && (clip.transition.startsWith('wipe-') || clip.transition.startsWith('slide-') || clip.transition.startsWith('push-')) && local < clip.dissolveIn) {
      visual = clip.transition as ActiveClip['visual'];
      transitionProgress = local / clip.dissolveIn;
    }
    active.push({
      clip,
      sourceTime: Math.min(clip.out, clip.in + local),
      opacity: opacityRounded,
      gain: Math.round(clip.volume * opacityRounded * 1e6) / 1e6,
      visual: transitioningIn ? visual : 'none',
      transitionProgress: transitioningIn ? Math.min(1, Math.max(0, transitionProgress)) : 1,
    });
  }
  return active;
}

/** 浏览器预览中单个图层的额外 CSS 呈现；未出现的图层保持正常铺满画面。 */
export interface PreviewTransitionStyle {
  /** CSS clip-path；不裁剪时为 none。 */
  clipPath: string;
  /** CSS transform；不移位时为 none。 */
  transform: string;
}

function previewPercent(fraction: number): string {
  return `${Math.round(fraction * 1e6) / 1e4}%`;
}

/**
 * 把到场的方向转场翻译为图层样式，与成片 FFmpeg xfade 的实际画面语义对齐：
 * - wipe-left：旧画面固定，新画面从右向左擦入（裁剪新画面的左侧未覆盖区）；wipe-right 反向。
 * - slide-* / push-*：新旧画面一起沿方向平移；push 在导出端使用同方向的 native slide 兼容实现。
 * - fade / dissolve 由播放器的透明度呈现，不在这里添加裁剪或位移。
 * 返回 Map 的键是片段 id；只包含需要裁剪或平移的图层。
 */
export function previewTransitionStyles(active: readonly ActiveClip[]): ReadonlyMap<string, PreviewTransitionStyle> {
  const styles = new Map<string, PreviewTransitionStyle>();
  for (const incoming of active) {
    const visual = incoming.visual;
    if (visual !== 'wipe-left' && visual !== 'wipe-right'
      && visual !== 'slide-left' && visual !== 'slide-right'
      && visual !== 'push-left' && visual !== 'push-right') continue;
    const progress = Math.min(1, Math.max(0, Number.isFinite(incoming.transitionProgress) ? incoming.transitionProgress : 1));
    if (visual === 'wipe-left') {
      // xfade wipeleft 扩张的是右侧的新画面：左边界从右端移向左端。
      styles.set(incoming.clip.id, { clipPath: `inset(0 0 0 ${previewPercent(1 - progress)})`, transform: 'none' });
      continue;
    }
    if (visual === 'wipe-right') {
      // xfade wiperight 的新画面从左侧扩张：右边界从左端移向右端。
      styles.set(incoming.clip.id, { clipPath: `inset(0 ${previewPercent(1 - progress)} 0 0)`, transform: 'none' });
      continue;
    }
    const movingLeft = visual === 'slide-left' || visual === 'push-left';
    // 入场片段从出场侧滑到自己的最终位置；出场片段保留不透明并朝同方向让位。
    const incomingShift = movingLeft ? 1 - progress : -(1 - progress);
    styles.set(incoming.clip.id, { clipPath: 'none', transform: `translateX(${previewPercent(incomingShift)})` });
    const outgoing = active.find(a => a.clip.index === incoming.clip.index - 1
      && a.clip.dissolveOut > 0 && a.clip.dissolveOutKind === visual);
    if (outgoing) {
      const outgoingShift = movingLeft ? -progress : progress;
      styles.set(outgoing.clip.id, { clipPath: 'none', transform: `translateX(${previewPercent(outgoingShift)})` });
    }
  }
  return styles;
}

export type TracksValidation =
  | { ok: true; tracks: TimelineTrack[] }
  | { ok: false; error: string };

/**
 * 服务端/客户端共用的 EDL 校验：拒绝伪造结构、空素材、非有限数值与超界音量。
 * 成功时返回只含已知字段的深拷贝（transition 缺省补 cut），不修改入参。
 */
export function normalizeTimelineTracks(input: unknown): TracksValidation {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: '时间轴数据格式无效' };
  const rawTracks = (input as { tracks?: unknown }).tracks;
  if (!Array.isArray(rawTracks)) return { ok: false, error: 'tracks 必须是数组' };
  if (rawTracks.length > 32) return { ok: false, error: '轨道数量过多' };
  const trackIds = new Set<string>();
  const clipIds = new Set<string>();
  const tracks: TimelineTrack[] = [];
  const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
  for (let ti = 0; ti < rawTracks.length; ti++) {
    const raw: unknown = rawTracks[ti];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: `第 ${ti + 1} 条轨道格式无效` };
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id.trim() || r.id.length > 80) return { ok: false, error: `第 ${ti + 1} 条轨道缺少有效 id` };
    const trackId = r.id.trim();
    if (trackIds.has(trackId)) return { ok: false, error: `轨道 id 重复：${trackId}` };
    trackIds.add(trackId);
    if (typeof r.kind !== 'string' || !TIMELINE_TRACK_KINDS.includes(r.kind as TimelineTrack['kind'])) {
      return { ok: false, error: `轨道 ${trackId} 的类型无效` };
    }
    const kind = r.kind as TimelineTrack['kind'];
    if (typeof r.muted !== 'boolean') return { ok: false, error: `轨道 ${trackId} 的 muted 必须是布尔值` };
    if (!Array.isArray(r.clips)) return { ok: false, error: `轨道 ${trackId} 的 clips 必须是数组` };
    if (r.clips.length > 500) return { ok: false, error: `轨道 ${trackId} 的片段数量过多` };
    const clips: TimelineClip[] = [];
    for (let ci = 0; ci < r.clips.length; ci++) {
      const rawClip: unknown = r.clips[ci];
      const label = `轨道 ${trackId} 第 ${ci + 1} 个片段`;
      if (!rawClip || typeof rawClip !== 'object' || Array.isArray(rawClip)) return { ok: false, error: `${label}格式无效` };
      const c = rawClip as Record<string, unknown>;
      if (typeof c.id !== 'string' || !c.id.trim() || c.id.length > 80) return { ok: false, error: `${label}缺少有效 id` };
      const clipId = c.id.trim();
      if (clipIds.has(clipId)) return { ok: false, error: `片段 id 重复：${clipId}` };
      clipIds.add(clipId);
      const outClip: TimelineClip = { id: clipId, sourceUrl: '', in: 0, out: 0, volume: 0 };
      if (c.text !== undefined) {
        if (typeof c.text !== 'string' || c.text.length > 2000) return { ok: false, error: `${label}的字幕文字必须是不超过 2000 字的文本` };
        if (kind === 'subtitle' && c.text.trim()) outClip.text = c.text;
      }
      if (typeof c.sourceUrl === 'string' && c.sourceUrl.trim()) {
        outClip.sourceUrl = c.sourceUrl.trim();
      } else if (!(kind === 'subtitle' && outClip.text)) {
        return { ok: false, error: `${label}缺少素材地址` };
      }
      if (!isNum(c.in) || c.in < 0) return { ok: false, error: `${label}的入点必须是不小于 0 的有限数字` };
      if (!isNum(c.out) || c.out <= c.in) return { ok: false, error: `${label}的出点必须大于入点` };
      if (!isNum(c.volume) || c.volume < 0 || c.volume > 1) return { ok: false, error: `${label}的音量必须在 0 到 1 之间` };
      const transition = c.transition === undefined ? 'cut' : c.transition;
      if (typeof transition !== 'string' || !TIMELINE_TRANSITIONS.includes(transition as TimelineClip['transition'])) {
        return { ok: false, error: `${label}的转场类型无效` };
      }
      outClip.in = c.in;
      outClip.out = c.out;
      outClip.volume = c.volume;
      outClip.transition = transition as NonNullable<TimelineClip['transition']>;
      if (c.transitionSec !== undefined) {
        if (!isNum(c.transitionSec) || c.transitionSec < 0 || c.transitionSec > MAX_EXPLICIT_TRANSITION_SEC) return { ok: false, error: `${label}的转场时长无效` };
        outClip.transitionSec = c.transitionSec;
      }
      if (c.startSec !== undefined) {
        if (!isNum(c.startSec) || c.startSec < 0 || c.startSec > 86400) return { ok: false, error: `${label}的成片起点必须是不小于 0 的有限秒数` };
        outClip.startSec = c.startSec;
      }
      if (c.fadeInSec !== undefined) {
        if (!isNum(c.fadeInSec) || c.fadeInSec < 0 || c.fadeInSec > 3600) return { ok: false, error: `${label}的淡入时长无效` };
        outClip.fadeInSec = c.fadeInSec;
      }
      if (c.fadeOutSec !== undefined) {
        if (!isNum(c.fadeOutSec) || c.fadeOutSec < 0 || c.fadeOutSec > 3600) return { ok: false, error: `${label}的淡出时长无效` };
        outClip.fadeOutSec = c.fadeOutSec;
      }
      if (c.style !== undefined) {
        if (!c.style || typeof c.style !== 'object' || Array.isArray(c.style)) return { ok: false, error: `${label}的字幕样式无效` };
        const st = c.style as Record<string, unknown>;
        const style: NonNullable<TimelineClip['style']> = {};
        if (st.fontFamily !== undefined) {
          if (typeof st.fontFamily !== 'string' || !st.fontFamily.trim() || st.fontFamily.trim().length > 64 || !/^[\p{L}\p{N} _-]+$/u.test(st.fontFamily.trim())) return { ok: false, error: `${label}的字体名称无效` };
          style.fontFamily = st.fontFamily.trim();
        }
        if (st.fontSize !== undefined) {
          if (!isNum(st.fontSize) || st.fontSize < 16 || st.fontSize > 120) return { ok: false, error: `${label}的字号必须在 16 到 120 之间` };
          style.fontSize = st.fontSize;
        }
        if (st.color !== undefined) {
          if (!isHex(st.color)) return { ok: false, error: `${label}的文字颜色必须是 #RRGGBB` };
          style.color = st.color.toUpperCase();
        }
        if (st.outlineColor !== undefined) {
          if (!isHex(st.outlineColor)) return { ok: false, error: `${label}的描边颜色必须是 #RRGGBB` };
          style.outlineColor = st.outlineColor.toUpperCase();
        }
        if (st.outlineWidth !== undefined) {
          if (!isNum(st.outlineWidth) || st.outlineWidth < 0 || st.outlineWidth > 10) return { ok: false, error: `${label}的描边宽度必须在 0 到 10 之间` };
          style.outlineWidth = st.outlineWidth;
        }
        if (st.bold !== undefined) {
          if (typeof st.bold !== 'boolean') return { ok: false, error: `${label}的粗体设置必须是布尔值` };
          style.bold = st.bold;
        }
        if (st.italic !== undefined) {
          if (typeof st.italic !== 'boolean') return { ok: false, error: `${label}的斜体设置必须是布尔值` };
          style.italic = st.italic;
        }
        if (st.position !== undefined) {
          if (st.position !== 'top' && st.position !== 'middle' && st.position !== 'bottom') return { ok: false, error: `${label}的字幕位置无效` };
          style.position = st.position;
        }
        if (st.align !== undefined) {
          if (st.align !== 'left' && st.align !== 'center' && st.align !== 'right') return { ok: false, error: `${label}的字幕对齐方式无效` };
          style.align = st.align;
        }
        outClip.style = style;
      }
      if (c.layout !== undefined) {
        if (!c.layout || typeof c.layout !== 'object' || Array.isArray(c.layout)) return { ok: false, error: `${label}的叠加布局无效` };
        const ly = c.layout as Record<string, unknown>;
        const layout: NonNullable<TimelineClip['layout']> = {};
        if (ly.widthPct !== undefined) {
          if (!isNum(ly.widthPct) || ly.widthPct < 5 || ly.widthPct > 100) return { ok: false, error: `${label}的画面宽度百分比必须在 5 到 100 之间` };
          layout.widthPct = ly.widthPct;
        }
        if (ly.xPct !== undefined) {
          if (!isNum(ly.xPct) || ly.xPct < 0 || ly.xPct > 100) return { ok: false, error: `${label}的画面横向位置必须在 0 到 100 之间` };
          layout.xPct = ly.xPct;
        }
        if (ly.yPct !== undefined) {
          if (!isNum(ly.yPct) || ly.yPct < 0 || ly.yPct > 100) return { ok: false, error: `${label}的画面纵向位置必须在 0 到 100 之间` };
          layout.yPct = ly.yPct;
        }
        if (ly.opacity !== undefined) {
          if (!isNum(ly.opacity) || ly.opacity < 0 || ly.opacity > 1) return { ok: false, error: `${label}的画面不透明度必须在 0 到 1 之间` };
          layout.opacity = ly.opacity;
        }
        outClip.layout = layout;
      }
      clips.push(outClip);
    }
    const track: TimelineTrack = { id: trackId, kind, muted: r.muted, clips };
    if (r.name !== undefined) {
      if (typeof r.name !== 'string' || !r.name.trim() || r.name.trim().length > 80) return { ok: false, error: `轨道 ${trackId} 的名称无效` };
      track.name = r.name.trim();
    }
    if (r.locked !== undefined) {
      if (typeof r.locked !== 'boolean') return { ok: false, error: `轨道 ${trackId} 的 locked 必须是布尔值` };
      track.locked = r.locked;
    }
    tracks.push(track);
  }
  return { ok: true, tracks };
}

/**
 * 草稿试玩准入：已保存的 EDL 至少有一段有效的可播放视频素材。
 * - 空轨、非法入出点、仅有占位图/非视频素材 → false；
 * - 静音或隐藏主轨仍是合法的黑场/隐藏决策，保留片段供播放器呈现，不在这里丢弃；
 * - 音量 0 也只是静音，不影响画面可播性。
 */
export function isPlayableTimeline(timeline: Pick<Timeline, 'tracks'> | null | undefined): boolean {
  if (!timeline || typeof timeline !== 'object' || !Array.isArray(timeline.tracks)) return false;
  try {
    return buildTimelinePlan(timeline).clips.some(c => isVideoSource(c.sourceUrl));
  } catch {
    return false;
  }
}

/** 取主视频轨中可在 <video> 中播放的素材（跳过旧版 SVG data URL）。 */
export function playableVideoClips(timeline: Pick<Timeline, 'tracks'> | null | undefined): TimelineClip[] {
  const track = primaryVideoTrack(timeline);
  if (!track || track.muted || !Array.isArray(track.clips)) return [];
  return track.clips.filter(c => c && typeof c.sourceUrl === 'string' && isVideoSource(c.sourceUrl));
}
