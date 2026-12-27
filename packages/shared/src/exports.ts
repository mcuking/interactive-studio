/** 服务端成片导出契约（任务持久化在 SQLite，产物为可 Range 播放的 MP4）。 */
export type ExportStatus = 'queued' | 'running' | 'success' | 'failed' | 'cancelled';
export type ExportKind = 'node' | 'project';
export type ExportStage = 'queued' | 'preparing' | 'rendering' | 'mixing' | 'verifying' | 'done';
export type ExportErrorCode =
  | 'invalid_timeline' | 'invalid_input' | 'not_found' | 'unreachable'
  | 'unsupported_media' | 'ffmpeg_missing' | 'render_failed' | 'timeout'
  | 'cancelled' | 'internal';

export interface ExportJob {
  id: string;
  projectId: string;
  kind: ExportKind;
  nodeId?: string;
  releaseId?: string;
  label: string;
  status: ExportStatus;
  /** 0–100。 */
  progress: number;
  stage?: ExportStage;
  error?: string;
  errorCode?: ExportErrorCode;
  retryable?: boolean;
  attempts: number;
  retryOf?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  durationSec?: number;
  width?: number;
  height?: number;
  fps?: number;
  sizeBytes?: number;
  /** 成功后可播放/下载的相对地址。 */
  outputUrl?: string;
  /** 导出冻结的节点时间轴版本（用于 UI 判断草稿/发布是否有更新）。 */
  sourceUpdatedAt?: number;
  includedNodes?: Array<{ nodeId: string; title: string; durationSec: number }>;
}

export interface ExportQuality {
  width: number;
  height: number;
  fps: number;
  /** libx264 CRF 0–51，越小越清晰。 */
  crf: number;
  preset: 'ultrafast' | 'superfast' | 'veryfast' | 'faster' | 'fast' | 'medium';
  audioBitrateKbps: number;
}

export const EXPORT_QUALITY_PRESETS = {
  '720p': { width: 1280, height: 720, fps: 30, crf: 23, preset: 'veryfast', audioBitrateKbps: 160 },
  '1080p': { width: 1920, height: 1080, fps: 30, crf: 21, preset: 'veryfast', audioBitrateKbps: 192 },
  '540p': { width: 960, height: 540, fps: 30, crf: 24, preset: 'veryfast', audioBitrateKbps: 128 },
} as const satisfies Record<string, ExportQuality>;
export type ExportQualityPreset = keyof typeof EXPORT_QUALITY_PRESETS;

export interface ExportRequest {
  /** 导出规格；默认 720p（9:16 项目自动竖屏）。 */
  quality?: Partial<Pick<ExportQuality, 'width' | 'height' | 'fps' | 'crf' | 'preset' | 'audioBitrateKbps'>> | ExportQualityPreset;
  /** 对已发布快照导出时可指定 releaseId；否则导出当前草稿。 */
  releaseId?: string;
}

export interface MediaProbeInfo {
  url: string;
  container: string;
  durationSec: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  fps?: number;
  /** 是否可交给 FFmpeg 解码参与成片；图片/音频也可为 true。 */
  ok: boolean;
  kind?: 'video' | 'audio' | 'image' | 'unknown';
}
