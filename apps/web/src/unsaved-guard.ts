/** 时间轴草稿的未保存状态；保存中的请求也受保护，避免切换后看不到失败或冲突结果。 */
export interface UnsavedState {
  dirty: boolean;
  saving: boolean;
}

/** 需要用户明确决定的放弃修改提示。 */
export interface DiscardPrompt {
  id: number;
  reason: string;
  title: string;
  message: string;
  confirmLabel: string;
}

interface ActiveDiscard {
  prompt: DiscardPrompt;
  resolve: (allowed: boolean) => void;
}

export function needsUnsavedGuard(state: UnsavedState): boolean {
  return state.dirty || state.saving;
}

/**
 * 未保存修改的离开闸门。
 *
 * 没有未保存修改（且不在保存中）时立即放行；否则挂起操作，直到用户确认放弃或继续编辑。
 * 同一时间只保留一个待确认操作：弹窗打开期间的重复导航/切换一律取消，避免确认后误执行多个动作。
 * 本类不依赖 Vue 或路由，调用方在状态变化时通过 subscribe 同步弹窗。
 */
export class UnsavedGuard {
  private active: ActiveDiscard | null = null;
  private sequence = 0;
  private readonly listeners = new Set<() => void>();
  private disposed = false;

  constructor(private readonly readState: () => UnsavedState) {}

  get pending(): DiscardPrompt | null {
    return this.active?.prompt ?? null;
  }

  /** 当前是否有需要保护的内容；每次实时读取编辑器的 dirty/saving。 */
  needsProtection(): boolean {
    return needsUnsavedGuard(this.readState());
  }

  /**
   * 请求执行一个可能丢弃草稿的操作。
   * 返回 true 表示可以继续；false 表示用户选择继续编辑、已有待确认操作或闸门已销毁。
   */
  requestDiscard(reason: string): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    const state = this.readState();
    if (!needsUnsavedGuard(state)) return Promise.resolve(true);
    if (this.active) return Promise.resolve(false);

    const action = reason.trim() || '离开当前编辑';
    const prompt: DiscardPrompt = {
      id: ++this.sequence,
      reason: action,
      title: '放弃未保存的时间轴修改？',
      message: state.saving
        ? `时间轴正在保存，${action}可能无法确认本次保存结果；本页尚未完成的修改也会丢失。`
        : `${action}会丢弃本页尚未保存的时间轴草稿；服务器上已保存的版本不会改变。`,
      confirmLabel: '放弃修改并继续',
    };
    return new Promise<boolean>(resolve => {
      this.active = { prompt, resolve };
      this.notify();
    });
  }

  /** 用户确认放弃：只兑现当前这一条操作。 */
  confirmDiscard(): void {
    this.settle(true);
  }

  /** 用户选择继续编辑，或按 Escape/点击遮罩关闭：当前操作不执行。 */
  cancelDiscard(): void {
    this.settle(false);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** 宿主销毁时取消尚未确认的操作，绝不在卸载后继续导航。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.settle(false);
    this.listeners.clear();
  }

  private settle(allowed: boolean): void {
    const active = this.active;
    if (!active) return;
    // 先摘除活动项再 resolve，等待恢复后立即发起的新请求可以创建下一条提示。
    this.active = null;
    active.resolve(allowed);
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/** beforeunload 是否应触发浏览器的离开确认。 */
export function shouldWarnBeforeUnload(state: UnsavedState): boolean {
  return needsUnsavedGuard(state);
}

/** 统一设置浏览器关闭/刷新提示所需的两个字段；未受保护时不干预。 */
export function handleBeforeUnload(
  event: Pick<BeforeUnloadEvent, 'preventDefault' | 'returnValue'>,
  state: UnsavedState,
): boolean {
  if (!shouldWarnBeforeUnload(state)) return false;
  event.preventDefault();
  // 部分浏览器仍要求设置 returnValue 才会显示原生离开确认。
  event.returnValue = '';
  return true;
}
