import type { ExportErrorCode } from '@interactive-studio/shared';

/** 导出链路可读错误：code 供 UI/重试策略分类，message 直接展示给创作者。 */
export class ExportError extends Error {
  code: ExportErrorCode;
  retryable: boolean;
  constructor(code: ExportErrorCode, message: string, retryable = false) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
    this.retryable = retryable;
  }
}

export function toExportError(err: unknown): ExportError {
  if (err instanceof ExportError) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (/ENOENT|not found/i.test(message) && /ffmpeg|ffprobe/i.test(message)) {
    return new ExportError('ffmpeg_missing', '未找到 FFmpeg/FFprobe 可执行文件，请检查安装或设置 FFMPEG_PATH / FFPROBE_PATH。');
  }
  return new ExportError('internal', `成片导出失败：${message}`);
}

export function killReasonMessage(signal?: AbortSignal): ExportError | null {
  if (!signal?.aborted) return null;
  const reason = signal.reason as unknown;
  if (reason instanceof ExportError) return reason;
  return new ExportError('cancelled', '导出任务已取消。');
}
