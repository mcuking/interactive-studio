/** 将节点 EDL / 项目分镜 / Release 快照冻结为可渲染的导出规格（不触碰磁盘或 FFmpeg）。 */
import {
  MOCK_VIDEO_DURATION_SEC, buildTimelinePlan, normalizeTimelineTracks,
  type ExportQuality, type Project, type Release, type StoryNode, type Timeline, type TimelineTrack,
} from '@interactive-studio/shared';
import { nanoid } from 'nanoid';
import { MOCK_VIDEO_URL } from './mock-media.js';
import type { ExportSegmentSpec, ExportWorkSpec } from './export-types.js';

/** 老节点的默认时间轴（与 GET /timeline 的兼容回退一致）。 */
export function defaultTimelineForNode(node: StoryNode): Timeline {
  const source = node.videoUrl && node.videoUrl !== '' && !node.videoUrl.startsWith('data:image/') ? node.videoUrl : null;
  const duration = source === MOCK_VIDEO_URL ? MOCK_VIDEO_DURATION_SEC : 5;
  return {
    nodeId: node.id, updatedAt: Date.now(),
    tracks: [{
      id: nanoid(8), kind: 'video', muted: false,
      clips: source ? [{ id: nanoid(8), sourceUrl: source, in: 0, out: duration, volume: 1, transition: 'cut' }] : [],
    }],
  };
}

export type NormalizedTimelineResult = { ok: true; tracks: TimelineTrack[]; duration: number }
  | { ok: false; error: string };

/** 服务端导出边界再次 normalize 并确认存在主视频片段。 */
export function normalizeForExport(raw: unknown): NormalizedTimelineResult {
  const checked = normalizeTimelineTracks(raw);
  if (!checked.ok) return { ok: false, error: checked.error };
  const tracks = checked.tracks as TimelineTrack[];
  const plan = buildTimelinePlan({ tracks });
  if (plan.clips.length === 0 || !(plan.duration > 0)) {
    return { ok: false, error: '时间轴没有可导出的主视频片段。' };
  }
  return { ok: true, tracks, duration: plan.duration };
}

/** 场号自然排序：1.2 在 1.10 之前；相同或非数字场号保持原稳定顺序。 */
export function sortBySceneNo<T extends { sceneNo: string }>(nodes: T[]): T[] {
  const key = (s: string) => s.trim().split(/(\d+)/).map(part => (/^\d+$/.test(part) ? [0, part.padStart(16, '0')] : [1, part]) as [number, string]);
  return nodes.map((node, index) => ({ node, index, key: key(node.sceneNo || '') })).sort((a, b) => {
    const n = Math.min(a.key.length, b.key.length);
    for (let i = 0; i < n; i++) {
      if (a.key[i][0] !== b.key[i][0]) return a.key[i][0] - b.key[i][0];
      if (a.key[i][1] !== b.key[i][1]) return a.key[i][1] < b.key[i][1] ? -1 : 1;
    }
    return a.key.length - b.key.length || a.index - b.index;
  }).map(x => x.node);
}

export function buildNodeWork(node: StoryNode, project: Project | undefined, saved: Timeline | null, quality: ExportQuality): { ok: true; work: ExportWorkSpec; label: string; sourceUpdatedAt: number; duration: number } | { ok: false; error: string } {
  const raw: unknown = saved ? { tracks: saved.tracks } : defaultTimelineForNode(node);
  const norm = normalizeForExport(raw);
  if (!norm.ok) return { ok: false, error: norm.error };
  const label = (node.title || node.sceneNo || '未命名节点').trim();
  return {
    ok: true, label, duration: norm.duration,
    sourceUpdatedAt: saved?.updatedAt ?? 0,
    work: {
      aspect: project?.aspect === '9:16' ? '9:16' : '16:9', quality, tracks: norm.tracks, sourceLabel: label,
    },
  };
}

export interface BuildProjectResult {
  work: ExportWorkSpec;
  label: string;
  sourceUpdatedAt: number;
  includedNodes: { nodeId: string; title: string; durationSec: number }[];
}

/** 当前草稿：优先已保存 EDL，无保存则兼容旧 videoUrl；有保存但无主视频则跳过。 */
export function buildProjectWork(project: Project, nodes: StoryNode[], getTimeline: (nodeId: string) => Timeline | null, quality: ExportQuality): { ok: true; result: BuildProjectResult } | { ok: false; error: string } {
  const segments: ExportSegmentSpec[] = [];
  const includedNodes: { nodeId: string; title: string; durationSec: number }[] = [];
  let sourceUpdatedAt = project.updatedAt ?? 0;
  for (const node of sortBySceneNo(nodes)) {
    const saved = getTimeline(node.id);
    if (saved) sourceUpdatedAt = Math.max(sourceUpdatedAt, saved.updatedAt ?? 0);
    const raw: unknown = saved ? { tracks: saved.tracks } : defaultTimelineForNode(node);
    const norm = normalizeForExport(raw);
    if (!norm.ok) continue;
    const title = (node.title || node.sceneNo || '未命名节点').trim();
    segments.push({ nodeId: node.id, title, tracks: norm.tracks });
    includedNodes.push({ nodeId: node.id, title, durationSec: Math.round(norm.duration * 1e6) / 1e6 });
  }
  if (!segments.length) return { ok: false, error: '项目中没有可导出的主视频节点（请先生成视频或保存含主视频的时间轴）。' };
  return {
    ok: true,
    result: {
      label: project.title, sourceUpdatedAt, includedNodes,
      work: { aspect: project.aspect === '9:16' ? '9:16' : '16:9', quality, segments, sourceLabel: project.title },
    },
  };
}

/** 已发布快照：严格使用该 Release 冻结的节点与时间轴，旧快照缺少 EDL 时仅回退其 videoUrl。 */
export function buildReleaseWork(release: Release, project: Project, quality: ExportQuality): { ok: true; result: BuildProjectResult } | { ok: false; error: string } {
  const segments: ExportSegmentSpec[] = [];
  const includedNodes: { nodeId: string; title: string; durationSec: number }[] = [];
  for (const node of sortBySceneNo(release.nodes)) {
    const saved = release.timelines?.[node.id] ?? null;
    const raw: unknown = saved ? { tracks: saved.tracks } : defaultTimelineForNode(node);
    const norm = normalizeForExport(raw);
    if (!norm.ok) continue;
    const title = (node.title || node.sceneNo || '未命名节点').trim();
    segments.push({ nodeId: node.id, title, tracks: norm.tracks });
    includedNodes.push({ nodeId: node.id, title, durationSec: Math.round(norm.duration * 1e6) / 1e6 });
  }
  if (!segments.length) return { ok: false, error: '该发布版本没有可导出的主视频节点。' };
  const label = `${project.title}（发布 v${release.version}）`;
  return {
    ok: true,
    result: {
      label, sourceUpdatedAt: release.createdAt, includedNodes,
      work: { aspect: project.aspect === '9:16' ? '9:16' : '16:9', quality, segments, releaseId: release.id, sourceLabel: label },
    },
  };
}
