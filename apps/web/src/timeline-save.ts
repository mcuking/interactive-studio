import type { Timeline, TimelineClip, TimelineTrack } from '@interactive-studio/shared';

/** 一次保存所对应的编辑身份；响应只能回到同一节点、同一次载入且仍为同一草稿。 */
export interface TimelineSaveSnapshot {
  nodeId: string;
  loadToken: number;
  revision: number;
  expectedVersion: number;
  tracks: TimelineTrack[];
}

export interface TimelineSaveGuards {
  nodeId: string | null;
  loadToken: number;
  revision: number;
}

export type TimelineSaveOutcome =
  | { kind: 'saved'; version: number; timeline: Timeline }
  | { kind: 'saved-while-edited'; version: number }
  | { kind: 'stale-response' }
  | { kind: 'conflict'; message: string }
  | { kind: 'error'; message: string };

export function timelineVersion(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** 与 GET/PUT 共用版本零点；未带版本的历史草稿首次保存发送 0。 */
export function createSaveSnapshot(input: {
  nodeId: string | null; loadToken: number; revision: number; version: unknown; tracks: TimelineTrack[];
}): TimelineSaveSnapshot | null {
  if (!input.nodeId) return null;
  return {
    nodeId: input.nodeId,
    loadToken: input.loadToken,
    revision: input.revision,
    expectedVersion: timelineVersion(input.version),
    tracks: structuredClone(input.tracks),
  };
}

export function saveRequestBody(snapshot: TimelineSaveSnapshot): { tracks: TimelineTrack[]; expectedVersion: number } {
  return { tracks: structuredClone(snapshot.tracks), expectedVersion: snapshot.expectedVersion };
}

export function successVersion(saved: unknown, expectedVersion: number): number {
  const raw = saved && typeof saved === 'object' ? (saved as { version?: unknown }).version : undefined;
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : expectedVersion + 1;
}

/**
 * 只接纳当前节点的响应。保存期间有新编辑时保留本地 tracks，只推进下一次保存的版本；
 * 服务端返回的历史草稿即使缺 version，也推进到 expected+1，防止连续保存回退。
 */
export function reduceSaveSuccess(snapshot: TimelineSaveSnapshot, guards: TimelineSaveGuards, saved: unknown): TimelineSaveOutcome {
  if (guards.nodeId !== snapshot.nodeId || guards.loadToken !== snapshot.loadToken) return { kind: 'stale-response' };
  const version = successVersion(saved, snapshot.expectedVersion);
  if (guards.revision !== snapshot.revision) return { kind: 'saved-while-edited', version };
  if (!saved || typeof saved !== 'object' || !Array.isArray((saved as { tracks?: unknown }).tracks)) {
    return { kind: 'conflict', message: '保存失败：服务器返回的时间轴格式无效，当前草稿仍保留，请重试。' };
  }
  const timeline = structuredClone(saved) as Timeline;
  timeline.version = version;
  return { kind: 'saved', version, timeline };
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function reduceSaveFailure(e: unknown): TimelineSaveOutcome {
  const candidate = e && typeof e === 'object' ? e as { status?: unknown; code?: unknown } : {};
  if (candidate.status === 409 || candidate.code === 'timeline_version_conflict') {
    return {
      kind: 'conflict',
      message: `${errorText(e)} 当前草稿仍保留在本页，可复制需要的内容后确认重新载入。`,
    };
  }
  return { kind: 'error', message: `保存失败：${errorText(e)}` };
}

export type OptionalTimingKey = 'transitionSec' | 'startSec' | 'fadeInSec' | 'fadeOutSec';

/** 时间轴数值输入：留空移除选填属性，让 shared 使用默认值；非空保留数值供 shared 校验范围。 */
export function assignOptionalNumber(clip: TimelineClip, key: OptionalTimingKey, raw: string): void {
  const fields = clip as unknown as Partial<Record<OptionalTimingKey, number>>;
  const trimmed = raw.trim();
  if (trimmed === '') delete fields[key];
  else fields[key] = Number(trimmed);
}
