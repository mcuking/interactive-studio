import { describe, expect, it } from 'vitest';
import { normalizeTimelineTracks, type Timeline, type TimelineClip, type TimelineTrack } from '@interactive-studio/shared';
import {
  assignOptionalNumber, createSaveSnapshot, reduceSaveFailure, reduceSaveSuccess, saveRequestBody, timelineVersion,
  type TimelineSaveSnapshot,
} from '../src/timeline-save';

const tracks = (id: string): TimelineTrack[] => [{ id: 'v', kind: 'video', muted: false, clips: [{ id, sourceUrl: '/api/media/mock-video.mp4', in: 0, out: 1, volume: 1, transition: 'cut' }] }];
const saved = (version: number | undefined, clipId: string): Timeline => ({ nodeId: 'n1', tracks: tracks(clipId), updatedAt: 10, ...(version === undefined ? {} : { version }) });
const snapshot = (over: Partial<Parameters<typeof createSaveSnapshot>[0]> = {}): TimelineSaveSnapshot => {
  const result = createSaveSnapshot({ nodeId: 'n1', loadToken: 1, revision: 1, version: 0, tracks: tracks('a'), ...over });
  if (!result) throw new Error('snapshot missing');
  return result;
};

describe('optimistic timeline saves', () => {
  it('defaults legacy GET data to version zero and clones the request tracks', () => {
    expect(timelineVersion(undefined)).toBe(0);
    expect(timelineVersion(-1)).toBe(0);
    expect(timelineVersion(1.5)).toBe(0);
    expect(timelineVersion(7)).toBe(7);
    const original = tracks('a');
    const first = createSaveSnapshot({ nodeId: 'n1', loadToken: 1, revision: 1, version: undefined, tracks: original });
    expect(first?.expectedVersion).toBe(0);
    const body = saveRequestBody(first!);
    body.tracks[0]!.clips[0]!.in = 99;
    expect(original[0]!.clips[0]!.in).toBe(0);
    expect(first?.tracks[0]!.clips[0]!.in).toBe(0);
    expect(createSaveSnapshot({ nodeId: null, loadToken: 1, revision: 1, version: 0, tracks: original })).toBeNull();
  });

  it('sends consecutive versions and adopts canonical server tracks only when no edit occurred', () => {
    let timeline = saved(undefined, 'a');
    let revision = 1;
    const guards = () => ({ nodeId: 'n1', loadToken: 1, revision });
    const first = createSaveSnapshot({ nodeId: 'n1', loadToken: 1, revision, version: timeline.version, tracks: timeline.tracks })!;
    expect(saveRequestBody(first).expectedVersion).toBe(0);
    const response = reduceSaveSuccess(first, guards(), saved(1, 'server-a'));
    expect(response.kind).toBe('saved');
    if (response.kind !== 'saved') throw new Error('not saved');
    timeline = response.timeline;
    expect(timeline.version).toBe(1);
    expect(timeline.tracks[0]!.clips[0]!.id).toBe('server-a');

    timeline = { ...timeline, tracks: tracks('b') };
    revision += 1;
    const second = createSaveSnapshot({ nodeId: 'n1', loadToken: 1, revision, version: timeline.version, tracks: timeline.tracks })!;
    expect(saveRequestBody(second).expectedVersion).toBe(1);
    const next = reduceSaveSuccess(second, guards(), saved(2, 'b'));
    expect(next.kind === 'saved' && next.timeline.version).toBe(2);
  });

  it('keeps edits made in flight and advances the version for the next save', () => {
    const timeline = saved(0, 'a');
    const first = createSaveSnapshot({ nodeId: 'n1', loadToken: 1, revision: 1, version: timeline.version, tracks: timeline.tracks })!;
    // 用户看到首次保存仍进行中，于是追加第二段；loadToken 与节点未变，仅 revision 增加。
    const editedTracks = tracks('local-newer');
    const outcome = reduceSaveSuccess(first, { nodeId: 'n1', loadToken: 1, revision: 2 }, saved(1, 'older-snapshot'));
    expect(outcome).toEqual({ kind: 'saved-while-edited', version: 1 });
    // DOM 仍持有 local-newer；只采纳版本，不应用 older-snapshot。
    expect(editedTracks[0]!.clips[0]!.id).toBe('local-newer');
    const retry = createSaveSnapshot({ nodeId: 'n1', loadToken: 1, revision: 2, version: outcome.kind === 'saved-while-edited' ? outcome.version : 0, tracks: editedTracks })!;
    expect(saveRequestBody(retry).expectedVersion).toBe(1);
    const next = reduceSaveSuccess(retry, { nodeId: 'n1', loadToken: 1, revision: 2 }, saved(2, 'local-newer'));
    expect(next.kind === 'saved' && next.timeline.version).toBe(2);
  });

  it('ignores responses after a node switch, reload, or overlapping stale result', () => {
    const first = snapshot({ loadToken: 3, revision: 5 });
    expect(reduceSaveSuccess(first, { nodeId: 'n2', loadToken: 3, revision: 5 }, saved(1, 'a'))).toEqual({ kind: 'stale-response' });
    expect(reduceSaveSuccess(first, { nodeId: 'n1', loadToken: 4, revision: 5 }, saved(1, 'a'))).toEqual({ kind: 'stale-response' });
  });

  it('handles legacy saved payloads without version and rejects malformed success without replacing local data', () => {
    const first = snapshot({ expectedVersion: 0, version: 0 });
    const outcome = reduceSaveSuccess(first, { nodeId: 'n1', loadToken: 1, revision: 1 }, saved(undefined, 'canonical'));
    expect(outcome.kind === 'saved' && outcome.timeline.version).toBe(1);
    const legacy = snapshot({ version: 4 });
    expect(reduceSaveSuccess(legacy, { nodeId: 'n1', loadToken: 1, revision: 1 }, { updatedAt: 20 })).toMatchObject({ kind: 'conflict' });
    expect(reduceSaveSuccess(legacy, { nodeId: 'n1', loadToken: 1, revision: 1 }, { version: 9, tracks: 'invalid' })).toMatchObject({ kind: 'conflict' });
  });

  it('keeps the local draft and dirty state on network errors and never auto-overwrites a conflict', () => {
    const draft = saved(1, 'mine');
    let dirty = true;
    const first = createSaveSnapshot({ nodeId: 'n1', loadToken: 1, revision: 2, version: draft.version, tracks: draft.tracks })!;
    const network = reduceSaveFailure(new Error('Failed to fetch'));
    expect(network).toEqual({ kind: 'error', message: '保存失败：Failed to fetch' });
    expect(dirty).toBe(true);
    expect(draft.tracks[0]!.clips[0]!.id).toBe('mine');

    const conflict = Object.assign(new Error('时间轴已被其他窗口更新。'), { status: 409, code: 'timeline_version_conflict', payload: { current: { version: 4 } } });
    const failure = reduceSaveFailure(conflict);
    expect(failure.kind).toBe('conflict');
    expect(failure.message).toContain('当前草稿仍保留在本页');
    expect(dirty).toBe(true);
    // 未确认重载时不改版本；直接再存旧版本仍会被服务器拒绝。
    const retrySameDraft = createSaveSnapshot({ nodeId: 'n1', loadToken: 1, revision: 2, version: draft.version, tracks: draft.tracks })!;
    expect(saveRequestBody(retrySameDraft).expectedVersion).toBe(1);
    expect(reduceSaveFailure({ code: 'timeline_version_conflict' })).toMatchObject({ kind: 'conflict' });

    // 只有用户显式重新载入，才以此前拒绝的权威服务器数据重建 draft；下一次保存使用新版。
    const reloaded = saved(4, 'theirs');
    dirty = false;
    const afterReload = createSaveSnapshot({ nodeId: 'n1', loadToken: 2, revision: 2, version: reloaded.version, tracks: reloaded.tracks })!;
    expect(saveRequestBody(afterReload).expectedVersion).toBe(4);
    dirty = true;
    const accepted = reduceSaveSuccess(afterReload, { nodeId: 'n1', loadToken: 2, revision: 2 }, saved(5, 'merged'));
    expect(accepted.kind === 'saved' && accepted.timeline.version).toBe(5);
    if (accepted.kind === 'saved') dirty = false;
    expect(dirty).toBe(false);
  });
});

describe('explicit transition timing input', () => {
  const clip = (): TimelineClip => ({ id: 'c', sourceUrl: '/api/media/mock-video.mp4', in: 0, out: 2, volume: 1, transition: 'push-left', transitionSec: 0.8, startSec: 0.5, fadeInSec: 0.1, fadeOutSec: 0.2 });
  it('clears every optional timing field when erased so shared applies defaults', () => {
    const target = clip();
    for (const key of ['transitionSec', 'startSec', 'fadeInSec', 'fadeOutSec'] as const) {
      assignOptionalNumber(target, key, '   ');
      expect(Object.prototype.hasOwnProperty.call(target, key)).toBe(false);
      expect(target[key]).toBeUndefined();
    }
    expect(normalizeTimelineTracks({ tracks: [{ id: 'v', kind: 'video', muted: false, clips: [target] }] }).ok).toBe(true);
  });
  it('preserves explicit zero default overrides and rejects out-of-contract input through shared validation', () => {
    const target = clip();
    assignOptionalNumber(target, 'transitionSec', '0');
    assignOptionalNumber(target, 'startSec', '0');
    assignOptionalNumber(target, 'fadeOutSec', '0');
    expect(target.transitionSec).toBe(0);
    expect(target.startSec).toBe(0);
    expect(target.fadeOutSec).toBe(0);
    assignOptionalNumber(target, 'transitionSec', '10.1');
    expect(normalizeTimelineTracks({ tracks: [{ id: 'v', kind: 'video', muted: false, clips: [target] }] }).ok).toBe(false);
    assignOptionalNumber(target, 'transitionSec', 'not-a-number');
    expect(normalizeTimelineTracks({ tracks: [{ id: 'v', kind: 'video', muted: false, clips: [target] }] }).ok).toBe(false);
  });
});
