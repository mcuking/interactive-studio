import { describe, expect, it } from 'vitest';
import {
  activeClipsAt, buildTimelinePlan, previewTransitionStyles,
  type TimelineClip, type TimelinePlan, type TimelineTrack,
} from '@interactive-studio/shared';

type Transition = NonNullable<TimelineClip['transition']>;

function clip(id: string, transition: Transition = 'cut', transitionSec?: number): TimelineClip {
  return { id, sourceUrl: `data:video/mp4;base64,${id}`, in: 0, out: 2, volume: 1, transition, ...(transitionSec === undefined ? {} : { transitionSec }) };
}

function planFor(clips: TimelineClip[], muted = false): TimelinePlan {
  const tracks: TimelineTrack[] = [{ id: 'main', kind: 'video', muted, clips }];
  return buildTimelinePlan({ tracks });
}

/** 两段 2 秒素材，第二段以 0.6 秒转场进入，从 1.4 秒开始重叠。 */
function twoClipPlan(transition: Transition, muted = false): TimelinePlan {
  return planFor([clip('outgoing'), clip('incoming', transition, 0.6)], muted);
}

describe('directional transition preview styles', () => {
  it.each<[Transition, string, string]>([
    ['push-left', 'translateX(-50%)', 'translateX(50%)'],
    ['slide-left', 'translateX(-50%)', 'translateX(50%)'],
    ['push-right', 'translateX(50%)', 'translateX(-50%)'],
    ['slide-right', 'translateX(50%)', 'translateX(-50%)'],
  ])('%s keeps both layers opaque and slides them in the rendered direction', (transition, outgoingShift, incomingShift) => {
    const plan = twoClipPlan(transition);
    const active = activeClipsAt(plan, 1.7);
    expect(active.map(a => a.clip.id)).toEqual(['outgoing', 'incoming']);
    expect(active.map(a => a.opacity)).toEqual([1, 1]);
    expect(active[1]!.visual).toBe(transition);
    expect(active[1]!.transitionProgress).toBeCloseTo(0.5, 6);

    const styles = previewTransitionStyles(active);
    expect(styles.size).toBe(2);
    expect(styles.get('outgoing')).toEqual({ clipPath: 'none', transform: outgoingShift });
    expect(styles.get('incoming')).toEqual({ clipPath: 'none', transform: incomingShift });
  });

  it.each<[Transition, number, string]>([
    ['push-left', 1.4, 'translateX(0%)'],
    ['slide-right', 1.4, 'translateX(0%)'],
  ])('%s starts with the old frame in place and the incoming frame fully offstage', (transition, t, outgoingStart) => {
    const active = activeClipsAt(twoClipPlan(transition), t);
    const styles = previewTransitionStyles(active);
    const offstage = transition === 'push-left' ? 'translateX(100%)' : 'translateX(-100%)';
    expect(styles.get('outgoing')).toEqual({ clipPath: 'none', transform: outgoingStart });
    expect(styles.get('incoming')).toEqual({ clipPath: 'none', transform: offstage });
  });

  it.each<[Transition, string, string]>([
    ['push-left', 'translateX(-99.9983%)', 'translateX(0.0017%)'],
    ['slide-right', 'translateX(99.9983%)', 'translateX(-0.0017%)'],
  ])('%s approaches the end position without a jump, then drops both transforms once the old clip ends', (transition, outgoingNearEnd, incomingNearEnd) => {
    const plan = twoClipPlan(transition);
    const almostDone = activeClipsAt(plan, 2 - 1e-5);
    const endStyles = previewTransitionStyles(almostDone);
    expect(endStyles.get('outgoing')?.transform).toBe(outgoingNearEnd);
    expect(endStyles.get('incoming')?.transform).toBe(incomingNearEnd);

    const done = activeClipsAt(plan, 2);
    expect(done.map(a => a.clip.id)).toEqual(['incoming']);
    expect(done[0]!.visual).toBe('none');
    expect(previewTransitionStyles(done).size).toBe(0);
  });

  it('wipe-right reveals the incoming frame from the left while the outgoing layer stays fixed', () => {
    const plan = twoClipPlan('wipe-right');
    const expected = [
      { t: 1.55, clipPath: 'inset(0 75% 0 0)' },
      { t: 1.7, clipPath: 'inset(0 50% 0 0)' },
      { t: 1.85, clipPath: 'inset(0 25% 0 0)' },
    ];
    for (const { t, clipPath } of expected) {
      const active = activeClipsAt(plan, t);
      expect(active.map(a => a.clip.id)).toEqual(['outgoing', 'incoming']);
      expect(active.map(a => a.opacity)).toEqual([1, 1]);
      const styles = previewTransitionStyles(active);
      expect(styles.get('incoming')).toEqual({ clipPath, transform: 'none' });
      expect(styles.has('outgoing')).toBe(false);
    }
  });

  it('wipe-left reveals the incoming frame from the right and grows its visible region', () => {
    const plan = twoClipPlan('wipe-left');
    const expected = [
      { t: 1.55, clipPath: 'inset(0 0 0 75%)' },
      { t: 1.7, clipPath: 'inset(0 0 0 50%)' },
      { t: 1.85, clipPath: 'inset(0 0 0 25%)' },
    ];
    for (const { t, clipPath } of expected) {
      const active = activeClipsAt(plan, t);
      expect(active.map(a => a.clip.id)).toEqual(['outgoing', 'incoming']);
      const styles = previewTransitionStyles(active);
      expect(styles.get('incoming')).toEqual({ clipPath, transform: 'none' });
      expect(styles.has('outgoing')).toBe(false);
    }
  });

  it('leaves dissolve and fade to the existing opacity preview without clipping or translating layers', () => {
    const dissolve = activeClipsAt(twoClipPlan('dissolve'), 1.7);
    expect(dissolve.map(a => a.clip.id)).toEqual(['outgoing', 'incoming']);
    expect(dissolve[1]!.visual).toBe('fade');
    expect(previewTransitionStyles(dissolve).size).toBe(0);

    const fadePlan = planFor([clip('outgoing'), clip('incoming', 'fade', 0.5)]);
    const fadingIn = activeClipsAt(fadePlan, 2.25);
    expect(fadingIn.map(a => a.clip.id)).toEqual(['incoming']);
    expect(fadingIn[0]!.visual).toBe('fade');
    expect(fadingIn[0]!.opacity).toBeCloseTo(0.5, 6);
    expect(previewTransitionStyles(fadingIn).size).toBe(0);
  });

  it('does not reveal or move hidden-track layers during a muted transition', () => {
    const active = activeClipsAt(twoClipPlan('push-left', true), 1.7);
    expect(active.map(a => a.clip.id)).toEqual(['outgoing', 'incoming']);
    expect(active.map(a => a.opacity)).toEqual([0, 0]);
    expect(active.map(a => a.visual)).toEqual(['none', 'none']);
    expect(previewTransitionStyles(active).size).toBe(0);
  });
});
