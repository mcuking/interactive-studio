/**
 * 队列重试策略：真实执行器明确声明不可重试时，绝不自动新建任务。
 * 不依赖具体错误类，普通 Error（Mock 等）仍保持原有重试行为。
 */
export function isRetryableError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return true;
  return (error as { retryable?: unknown }).retryable !== false;
}
