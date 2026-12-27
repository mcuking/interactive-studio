import { describe, expect, it, vi } from 'vitest';
import { handleBeforeUnload, needsUnsavedGuard, shouldWarnBeforeUnload, UnsavedGuard, type UnsavedState } from '../src/unsaved-guard';

function setup(initial: UnsavedState) {
  const state = { ...initial };
  const guard = new UnsavedGuard(() => ({ ...state }));
  const snapshots: Array<string | null> = [];
  guard.subscribe(() => snapshots.push(guard.pending?.reason ?? null));
  return { state, guard, snapshots };
}

describe('unsaved timeline guard', () => {
  it('lets navigation continue without a prompt when the timeline is clean', async () => {
    const { guard, snapshots } = setup({ dirty: false, saving: false });
    expect(guard.needsProtection()).toBe(false);
    await expect(guard.requestDiscard('切换节点')).resolves.toBe(true);
    expect(guard.pending).toBeNull();
    expect(snapshots).toEqual([]);
  });

  it('holds a dirty navigation until the user explicitly discards it', async () => {
    const { guard, snapshots } = setup({ dirty: true, saving: false });
    const outcome = vi.fn();
    const pending = guard.requestDiscard('切换到节点 B');
    pending.then(outcome);
    expect(guard.pending).toMatchObject({
      id: 1, reason: '切换到节点 B', title: '放弃未保存的时间轴修改？', confirmLabel: '放弃修改并继续',
    });
    expect(guard.pending?.message).toContain('切换到节点 B');
    expect(guard.pending?.message).toContain('服务器上已保存的版本不会改变');
    expect(snapshots).toEqual(['切换到节点 B']);
    await Promise.resolve();
    expect(outcome).not.toHaveBeenCalled();

    guard.confirmDiscard();
    await expect(pending).resolves.toBe(true);
    expect(outcome).toHaveBeenCalledExactlyOnceWith(true);
    expect(guard.pending).toBeNull();
    expect(snapshots).toEqual(['切换到节点 B', null]);
  });

  it('keeps the current editor and draft when the user chooses to keep editing', async () => {
    const { guard, state } = setup({ dirty: true, saving: false });
    const pending = guard.requestDiscard('离开当前页面');
    guard.cancelDiscard();
    await expect(pending).resolves.toBe(false);
    expect(guard.pending).toBeNull();
    // 取消只取消导航，不清除 dirty；下一次离开仍须重新确认。
    expect(state.dirty).toBe(true);
    expect(guard.needsProtection()).toBe(true);
    const again = guard.requestDiscard('删除当前节点');
    expect(guard.pending?.id).toBe(2);
    guard.cancelDiscard();
    await expect(again).resolves.toBe(false);
  });

  it('protects an in-flight save even if only saving is reported', async () => {
    const { guard } = setup({ dirty: false, saving: true });
    expect(guard.needsProtection()).toBe(true);
    const pending = guard.requestDiscard('关闭当前节点');
    expect(guard.pending?.message).toContain('正在保存');
    expect(guard.pending?.message).toContain('无法确认本次保存结果');
    guard.cancelDiscard();
    await expect(pending).resolves.toBe(false);
  });

  it('protects failed saves and conflicts because their draft stays dirty', async () => {
    for (const state of [{ dirty: true, saving: false }, { dirty: true, saving: true }]) {
      const { guard } = setup(state);
      const pending = guard.requestDiscard('离开当前页面');
      expect(guard.pending).not.toBeNull();
      guard.confirmDiscard();
      await expect(pending).resolves.toBe(true);
    }
  });

  it('becomes clean and allows the next navigation after a successful save', async () => {
    const { guard, state } = setup({ dirty: true, saving: true });
    const pending = guard.requestDiscard('切换节点');
    guard.cancelDiscard();
    await expect(pending).resolves.toBe(false);
    // 保存成功：dirty/saving 都由编辑器的成功归约清除。
    state.dirty = false;
    state.saving = false;
    await expect(guard.requestDiscard('切换节点')).resolves.toBe(true);
    expect(guard.pending).toBeNull();
  });

  it('does not replay extra navigation attempts made while a prompt is already open', async () => {
    const { guard } = setup({ dirty: true, saving: false });
    const first = guard.requestDiscard('切换到节点 B');
    await expect(guard.requestDiscard('离开当前页面')).resolves.toBe(false);
    await expect(guard.requestDiscard('删除当前节点')).resolves.toBe(false);
    expect(guard.pending?.reason).toBe('切换到节点 B');
    expect(guard.pending?.id).toBe(1);

    guard.confirmDiscard();
    await expect(first).resolves.toBe(true);
    // 确认后重复调用是幂等的，不会意外放行第二条操作。
    guard.confirmDiscard();
    expect(guard.pending).toBeNull();
    // 闸门不会替编辑器清除 dirty：若草稿仍在，下一次新的操作必须重新确认。
    const next = guard.requestDiscard('继续尝试');
    expect(guard.pending).toMatchObject({ id: 2, reason: '继续尝试' });
    guard.cancelDiscard();
    await expect(next).resolves.toBe(false);
  });

  it('ignores cancel and confirm when no prompt is open', async () => {
    const { guard, snapshots } = setup({ dirty: true, saving: false });
    guard.cancelDiscard();
    guard.confirmDiscard();
    expect(guard.pending).toBeNull();
    expect(snapshots).toEqual([]);
  });

  it('resolves a pending prompt as cancelled when its host is disposed', async () => {
    const { guard, snapshots } = setup({ dirty: true, saving: false });
    const listener = vi.fn();
    guard.subscribe(listener);
    const pending = guard.requestDiscard('离开当前页面');
    guard.dispose();
    await expect(pending).resolves.toBe(false);
    expect(guard.pending).toBeNull();
    expect(snapshots).toEqual(['离开当前页面', null]);
    // 打开提示时通知一次，销毁时通知弹窗关闭一次，随后解除所有订阅。
    expect(listener).toHaveBeenCalledTimes(2);
    guard.dispose();
    expect(listener).toHaveBeenCalledTimes(2);
    await expect(guard.requestDiscard('离开当前页面')).resolves.toBe(false);
    expect(guard.pending).toBeNull();
  });

  it('uses a readable fallback for blank reasons and increments ids for new prompts', async () => {
    const { guard } = setup({ dirty: true, saving: false });
    const first = guard.requestDiscard('   ');
    expect(guard.pending).toMatchObject({ id: 1, reason: '离开当前编辑' });
    guard.cancelDiscard();
    await expect(first).resolves.toBe(false);
    const second = guard.requestDiscard('关闭标签页');
    expect(guard.pending?.id).toBe(2);
    guard.confirmDiscard();
    await expect(second).resolves.toBe(true);
  });

  it('only blocks tab close or refresh when dirty or saving', () => {
    expect(needsUnsavedGuard({ dirty: false, saving: false })).toBe(false);
    expect(needsUnsavedGuard({ dirty: true, saving: false })).toBe(true);
    expect(needsUnsavedGuard({ dirty: false, saving: true })).toBe(true);
    expect(needsUnsavedGuard({ dirty: true, saving: true })).toBe(true);
    expect(shouldWarnBeforeUnload({ dirty: true, saving: false })).toBe(true);

    const clean = { preventDefault: vi.fn(), returnValue: 'old' };
    expect(handleBeforeUnload(clean, { dirty: false, saving: false })).toBe(false);
    expect(clean.preventDefault).not.toHaveBeenCalled();
    expect(clean.returnValue).toBe('old');

    for (const state of [{ dirty: true, saving: false }, { dirty: false, saving: true }, { dirty: true, saving: true }]) {
      const event = { preventDefault: vi.fn(), returnValue: 'old' };
      expect(handleBeforeUnload(event, state)).toBe(true);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
      expect(event.returnValue).toBe('');
    }
  });
});
