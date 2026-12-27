/**
 * 编辑期素材探测与入出点校验。
 *
 * 探测只用于给用户即时反馈和阻止明显不可导出的修改；保存接口仍只校验 EDL 结构，
 * 服务端导出器会重新 FFprobe 实际素材，是成片能否生成的最终依据。
 */
import type { MediaProbeInfo } from '@interactive-studio/shared';

/** 与服务端 render.ts 的越界容差一致；不要据此放宽导出端的校验。 */
export const MEDIA_DURATION_TOLERANCE_SEC = 0.05;
/** 与导出端一致：入点非常接近素材末尾时按 FFmpeg 的时间基舍入余量判定；静态图片入点只能为 0。 */
const ENTRY_POINT_TOLERANCE_SEC = 0.001;

/** 各轨对素材真实流的要求。字幕/互动轨不是媒体素材，不参与探测。 */
export type MaterialRequirement = 'video' | 'audio' | 'image';
export type MaterialProbeSnapshot = Pick<MediaProbeInfo, 'ok' | 'durationSec' | 'hasVideo' | 'hasAudio' | 'kind'>;

export interface MaterialClip {
  id: string;
  sourceUrl: string;
  in: number;
  out: number;
  volume?: number;
}

export interface MaterialTrack {
  kind: string;
  clips: MaterialClip[];
}

export interface MaterialClipRef {
  clipId: string;
  url: string;
  requirement: MaterialRequirement;
  in: number;
  out: number;
  /** 原出点含容差，仅用于诊断，不参与判定。 */
  toleranceSec: number;
}

export type MediaProbeState =
  | { status: 'probing' }
  | { status: 'ready'; probe: MaterialProbeSnapshot }
  | { status: 'error'; message: string };

export interface MaterialAssessment {
  clipId: string;
  requirement: MaterialRequirement;
  status: 'checking' | 'valid' | 'invalid';
  message?: string;
  /** 已探测到的真实素材时长；静态图片为 null。 */
  durationSec?: number | null;
}

export interface MaterialSummary {
  assessments: MaterialAssessment[];
  byClipId: Map<string, MaterialAssessment>;
  checking: boolean;
  errors: string[];
}

/** 主视频轨和额外视频轨都要求真实视频流；音频轨可引用带音频流的容器文件。 */
export function materialRequirement(trackKind: string): MaterialRequirement | null {
  if (trackKind === 'video') return 'video';
  if (trackKind === 'audio') return 'audio';
  if (trackKind === 'image') return 'image';
  return null;
}

/** 只收集非字幕/互动、且已经有来源引用的片段。空引用由共享结构校验报告。 */
export function collectMaterialRefs(tracks: ReadonlyArray<MaterialTrack>): MaterialClipRef[] {
  const refs: MaterialClipRef[] = [];
  for (const track of tracks) {
    const requirement = materialRequirement(track.kind);
    if (!requirement) continue;
    for (const clip of track.clips) {
      const url = typeof clip.sourceUrl === 'string' ? clip.sourceUrl : '';
      if (!url.trim()) continue;
      refs.push({
        clipId: clip.id,
        url,
        requirement,
        in: clip.in,
        out: clip.out,
        toleranceSec: MEDIA_DURATION_TOLERANCE_SEC,
      });
    }
  }
  return refs;
}

/** 探测响应也做运行时检查，避免坏响应被当成“时长未知/合法”。 */
export function normalizeProbeResponse(raw: unknown): MaterialProbeSnapshot {
  if (!raw || typeof raw !== 'object') throw new Error('探测服务返回了无效数据。');
  const info = raw as Partial<MediaProbeInfo>;
  const durationOk = info.durationSec === null || (typeof info.durationSec === 'number' && Number.isFinite(info.durationSec) && info.durationSec > 0);
  const kindOk = info.kind === undefined || info.kind === 'video' || info.kind === 'audio' || info.kind === 'image' || info.kind === 'unknown';
  if (typeof info.ok !== 'boolean' || typeof info.hasVideo !== 'boolean' || typeof info.hasAudio !== 'boolean' || !durationOk || !kindOk) {
    throw new Error('探测服务返回了无效数据。');
  }
  return {
    ok: info.ok,
    durationSec: info.durationSec as number | null,
    hasVideo: info.hasVideo,
    hasAudio: info.hasAudio,
    ...(info.kind === undefined ? {} : { kind: info.kind }),
  };
}

function shortSec(value: number): string {
  return Number(value.toFixed(3)).toString();
}

function boundedClip(clip: Pick<MaterialClip, 'in' | 'out'>): boolean {
  return typeof clip.in === 'number' && typeof clip.out === 'number' && Number.isFinite(clip.in) && Number.isFinite(clip.out) && clip.in >= 0 && clip.out > clip.in;
}

function durationProblem(inSec: number, outSec: number, availableSec: number): string | null {
  if (inSec >= availableSec - ENTRY_POINT_TOLERANCE_SEC) return `入点 ${shortSec(inSec)}s 不在素材真实时长内（${shortSec(availableSec)}s）。`;
  if (outSec > availableSec + MEDIA_DURATION_TOLERANCE_SEC) {
    return `出点 ${shortSec(outSec)}s 超出素材真实时长 ${shortSec(availableSec)}s（容差 ${MEDIA_DURATION_TOLERANCE_SEC} 秒）。`;
  }
  return null;
}

/**
 * 判定一个片段的媒体状态。缺少探测状态或仍在请求中都视为 checking，调用方不得保存。
 * 静态图片没有内在播放时长，可从零开始显示任意正时长；与导出端一样，超过 0.001 秒舍入余量的入点会被拒绝。
 * 若探测返回的是带时长的动态图/视频，仍按真实时长边界检查。这里不会修改用户入出点，只拦截并解释原因。
 */
export function assessMaterialClip(
  clip: Pick<MaterialClip, 'in' | 'out'>,
  requirement: MaterialRequirement,
  state: MediaProbeState | undefined,
): MaterialAssessment {
  if (!state || state.status === 'probing') return { clipId: '', requirement, status: 'checking' };
  if (state.status === 'error') {
    return { clipId: '', requirement, status: 'invalid', message: `无法探测素材：${state.message || '探测失败'}` };
  }
  const { probe } = state;
  if (requirement === 'video') {
    if (!probe.ok || !probe.hasVideo) {
      return { clipId: '', requirement, status: 'invalid', message: '素材不包含可参与成片的视频流。', durationSec: probe.durationSec };
    }
    if (probe.kind === 'image') {
      return { clipId: '', requirement, status: 'invalid', message: '静态图片不能作为视频片段，成片需要含真实时长的视频流。', durationSec: null };
    }
  } else if (requirement === 'audio') {
    if (!probe.ok || !probe.hasAudio) {
      return { clipId: '', requirement, status: 'invalid', message: '素材不包含可参与混音的音频流。', durationSec: probe.durationSec };
    }
  } else {
    if (!probe.ok || !probe.hasVideo) {
      return { clipId: '', requirement, status: 'invalid', message: '素材不包含可叠加的图片或视频流。', durationSec: probe.durationSec };
    }
    if (probe.kind === 'image' && probe.durationSec === null) {
      // 入点本身是否为正不依赖 out 是否合法；即使 out 结构非法，也不把明显偏移的静帧报成“有效”。
      if (typeof clip.in === 'number' && Number.isFinite(clip.in) && clip.in > ENTRY_POINT_TOLERANCE_SEC) {
        return { clipId: '', requirement, status: 'invalid', message: '静态图片没有可裁剪的时长，入点必须为 0。', durationSec: null };
      }
      return { clipId: '', requirement, status: 'valid', durationSec: null };
    }
  }
  const durationSec = probe.durationSec;
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return { clipId: '', requirement, status: 'invalid', message: '无法确定素材真实时长，不能校验入出点。', durationSec: null };
  }
  // 结构不合法的数值由共享校验负责；这里不重复报成媒体错误。
  if (!boundedClip(clip)) return { clipId: '', requirement, status: 'valid', durationSec };
  const message = durationProblem(clip.in, clip.out, durationSec);
  return message
    ? { clipId: '', requirement, status: 'invalid', message, durationSec }
    : { clipId: '', requirement, status: 'valid', durationSec };
}

/** 汇总当前时间轴所有媒体片段；任何检查中/错误片段都会使结果不可保存。 */
export function summarizeMaterials(
  tracks: ReadonlyArray<MaterialTrack>,
  lookup: (url: string) => MediaProbeState | undefined,
): MaterialSummary {
  const assessments: MaterialAssessment[] = [];
  const byClipId = new Map<string, MaterialAssessment>();
  for (const ref of collectMaterialRefs(tracks)) {
    const result = { ...assessMaterialClip(ref, ref.requirement, lookup(ref.url)), clipId: ref.clipId };
    assessments.push(result);
    byClipId.set(ref.clipId, result);
  }
  return {
    assessments,
    byClipId,
    checking: assessments.some(a => a.status === 'checking'),
    errors: assessments.filter(a => a.status === 'invalid').map(a => `片段 ${a.clipId}：${a.message}`),
  };
}

/**
 * 按 URL 去重探测并缓存结果；reset 用于换节点/重新载入，使旧请求的迟到结果无法污染新草稿。
 * 缓存只活在编辑器实例内；导出服务不会使用这里的结果。
 */
export class MediaProbeCache {
  private states = new Map<string, MediaProbeState>();
  private pending = new Map<string, Promise<void>>();
  private generation = 0;

  constructor(
    private readonly request: (url: string) => Promise<unknown>,
    private readonly onChange: () => void = () => {},
  ) {}

  get(url: string): MediaProbeState | undefined {
    return this.states.get(url);
  }

  reset(): void {
    this.generation += 1;
    this.states = new Map();
    this.pending = new Map();
    this.onChange();
  }

  /** 为尚未探测的 URL 发起去重请求；返回的 Promise 覆盖本次看到的全部请求，不向调用方抛出。 */
  ensure(urls: Iterable<string>): Promise<void> {
    const generation = this.generation;
    const waits: Promise<void>[] = [];
    let started = false;
    for (const url of new Set(urls)) {
      if (!url.trim() || this.states.has(url)) continue;
      let pending = this.pending.get(url);
      if (!pending) {
        this.states.set(url, { status: 'probing' });
        started = true;
        const requested = Promise.resolve().then(() => this.request(url));
        pending = requested.then(
          raw => {
            if (generation !== this.generation) return;
            try {
              const probe = normalizeProbeResponse(raw);
              this.states.set(url, { status: 'ready', probe });
            } catch (e) {
              this.states.set(url, { status: 'error', message: e instanceof Error && e.message ? e.message : '探测失败' });
            }
            this.onChange();
          },
          e => {
            if (generation !== this.generation) return;
            this.states.set(url, { status: 'error', message: e instanceof Error && e.message ? e.message : '探测失败' });
            this.onChange();
          },
        ).finally(() => {
          if (generation === this.generation && this.pending.get(url) === pending) this.pending.delete(url);
        });
        this.pending.set(url, pending);
      }
      waits.push(pending);
    }
    if (started) this.onChange();
    return Promise.all(waits).then(() => undefined);
  }
}
