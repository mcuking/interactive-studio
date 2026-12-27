/** 导出任务的服务端内部规格；不通过 API 暴露物理路径或内部快照。 */
import type { ExportJob, ExportQuality, TimelineTrack } from '@interactive-studio/shared';

export interface ExportSegmentSpec {
  nodeId: string;
  title: string;
  tracks: TimelineTrack[];
}
export interface ExportWorkSpec {
  aspect: '16:9' | '9:16';
  quality: ExportQuality;
  /** kind=node：单条节点时间轴（已 normalize 的冻结副本）。 */
  tracks?: TimelineTrack[];
  /** kind=project：按蒙太奇顺序冻结的每个节点时间轴。 */
  segments?: ExportSegmentSpec[];
  releaseId?: string;
  sourceLabel: string;
}
export interface StoredExportJob extends ExportJob {
  work: ExportWorkSpec;
  /** 导出目录内的产物文件名（仅 ${id}.mp4），永不返回给客户端。 */
  artifactFile?: string;
  /** 内部错误摘要（诊断用；公开 error 已做脱敏）。 */
  diagnostic?: string;
}
