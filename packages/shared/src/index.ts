/**
 * 共享类型契约：剧情树 / 资产 / 生成任务 / 播放器
 * 前后端共用，保持与 docs/tech-design.md §2.2、§3.1、§4.2 一致
 */

// ---------- 项目 ----------
export interface Project {
  id: string;
  title: string;
  idea: string;                 // 一句话创意
  aspect: '16:9' | '9:16';
  style: string;                // 全局画风 token
  variables: VariableDecl[];    // 游戏变量声明（M4）
  status: 'draft' | 'published';
  createdAt: number;
  updatedAt: number;
}

// ---------- 剧本三级产物 ----------
export interface Plan {
  id: string;
  projectId: string;
  genre: string;                // 题材
  tone: string;                 // 基调
  scale: string;                // 篇幅规模
  synopsis: string;             // 简介
  interactivityFocus: string;   // 互动选择权设计
  selected: boolean;
}

export interface Outline {
  projectId: string;
  premise: string;              // 故事前提
  mainline: string[];           // 主线节点摘要
  endings: string[];            // 结局方向
  qa: { question: string; answer: string }[]; // 前置提问
}

export interface Script {
  projectId: string;
  raw: string;                  // 完整剧本纯文本（场号+场景+对白+选项）
}

// ---------- 剧情树（DAG） ----------
export interface Dialogue {
  characterAssetId: string | null;
  text: string;
  emotion?: string;
}

export type { Effect } from './expr.js';
import type { Effect } from './expr.js';

// ---------- 互动组件（§6.1）：叠加在节点上的可序列化组件，播放器运行时解释执行 ----------
export interface QTEInteraction {
  kind: 'qte';
  durationMs: number;           // 限时
  prompt: string;               // 提示文案（如「快速点击闪避！」）
  onSuccess: string;            // 成功跳转节点 id
  onFail: string;               // 失败跳转节点 id
}
export interface VarSetInteraction {
  kind: 'var-set';
  effects: Effect[];            // 进入节点时生效
}
export interface FreeDialogInteraction {
  kind: 'free-dialog';
  npcAssetId: string;
  systemPrompt: string;
  exitCondition: string;        // 表达式（如 talk_turns >= 3）
  greeting: string;
  onExit: string;               // 退出对话后跳转节点 id
}
export type Interaction = QTEInteraction | VarSetInteraction | FreeDialogInteraction;

export interface StoryOption {
  id: string;
  text: string;
  targetNodeId: string | null;  // null = 顺序往下
  condition?: string;           // 条件表达式（如 "courage >= 3"），不满足的选项置灰
  effects?: Effect[];           // 选中该选项时生效
}

// ---------- 项目变量声明（状态驱动分支的基础） ----------
export interface VariableDecl {
  name: string;
  type: 'number' | 'boolean' | 'string';
  initial: number | boolean | string;
  label?: string;
}

export type NodeStatus = 'draft' | 'script_ready' | 'image_ready' | 'video_ready';

export interface StoryNode {
  id: string;
  projectId: string;
  sceneNo: string;              // 场号 1.1 / 1.2
  title: string;
  sceneDesc: string;            // 场景描述
  dialogues: Dialogue[];
  options: StoryOption[];
  isStart: boolean;
  isEnding: boolean;
  position: { x: number; y: number };
  status: NodeStatus;
  interactions: Interaction[];  // 互动组件列表（M4）
  // 分镜产物
  shotScript: Shot[] | null;
  storyboardUrl: string | null; // 示意图
  videoUrl: string | null;      // 视频（mock 为占位地址）
}

export interface Shot {
  no: number;
  framing: string;              // 景别：远景/中景/特写...
  movement: string;             // 运镜
  desc: string;                 // 画面描述（@引用原文）
  durationSec: number;
}

// ---------- 资产 ----------
export type AssetType = 'character' | 'scene' | 'prop';

export interface AssetImage {
  id: string;
  url: string;
  prompt: string;
  createdAt: number;
}

export interface Asset {
  id: string;
  projectId: string;
  type: AssetType;
  name: string;                 // @引用标识符
  description: string;
  finalImages: AssetImage[];
  primaryImageId: string | null;
  extraNotes: string;
}

// ---------- 生成任务（统一抽象，§4.2） ----------
export type TaskKind = 'text' | 'image' | 'video' | 'tts' | 'bgm' | 'subtitle';
export type TaskStatus = 'queued' | 'running' | 'success' | 'failed' | 'cancelled';

export interface GenerationTask {
  id: string;
  projectId: string;
  kind: TaskKind;
  executor: string;             // mock-llm / mock-image / mock-video ...
  nodeId?: string;
  assetId?: string;
  label: string;                // 人类可读名（"节点1.1 示意图"）
  input: {
    prompt: string;
    refImages: string[];
    params: Record<string, unknown>;
  };
  resolvedPrompt?: string;      // @引用装配后的最终 prompt
  status: TaskStatus;
  progress: number;             // 0-100
  costEstimate: number;
  costActual?: number;
  error?: string;
  retryOf?: string;              // 重试链：指向被重试的任务 id
  result?: { url?: string; text?: string; data?: unknown };
  createdAt: number;
  finishedAt?: number;
}

// ---------- Prompt 装配结果（§3.2） ----------
export interface ResolvedPrompt {
  text: string;
  referenceImages: string[];
}

// ---------- 发布快照（§10.1）：发布后不可变，播放器只读 Release ----------
export type ReleaseStatus = 'reviewing' | 'approved' | 'rejected';

export interface Release {
  id: string;
  projectId: string;
  version: number;
  title: string;
  synopsis: string;
  coverUrl: string | null;
  nodes: StoryNode[];
  entryNodeId: string;
  variables: VariableDecl[];
  status: ReleaseStatus;        // 审核状态（§10.1 机审+人审）
  reviewNotes: string[];        // 机审判定理由
  /** 发布时冻结的各节点时间轴 EDL（旧快照没有该字段，播放器按旧素材回退）。 */
  timelines?: Record<string, Timeline>;
  createdAt: number;
}

// ---------- 播放统计（§10.2 创作者数据） ----------
export interface PlayStats {
  releaseId: string;
  plays: number;                          // 播放量
  completions: number;                    // 到达结局数
  optionCounts: Record<string, number>;   // optionId → 被选次数（分支选择分布）
}

// ---------- 剪辑器（§7）：编辑决策列表 EDL；浏览器按 EDL 原生预览 ----------
/** 烧录字幕样式。字号以 720p 画布为基准，导出其他分辨率时等比缩放。 */
export interface SubtitleStyle {
  fontFamily?: string;
  fontSize?: number;
  color?: string;
  outlineColor?: string;
  outlineWidth?: number;
  bold?: boolean;
  italic?: boolean;
  position?: 'top' | 'middle' | 'bottom';
  align?: 'left' | 'center' | 'right';
}
/** 画中画/图片叠加布局，均为相对成片画布的百分比。 */
export interface OverlayLayout {
  widthPct?: number;
  xPct?: number;
  yPct?: number;
  opacity?: number;
}
export interface TimelineClip {
  id: string;
  sourceUrl: string;            // 素材地址
  in: number;                   // 素材内入点（秒）
  out: number;                  // 素材内出点
  volume: number;               // 0-1
  transition?: 'cut' | 'fade' | 'dissolve' | 'wipe-left' | 'wipe-right' | 'slide-left' | 'slide-right' | 'push-left' | 'push-right';
  /** 转场期望时长（秒）；仅对到场的非 cut 转场生效，实际时长受相邻片段时长一半约束。 */
  transitionSec?: number;
  /** 片段在成片时间轴上的起点（秒）；主视频轨忽略，由顺序自动排程。 */
  startSec?: number;
  /** 字幕文字，仅 subtitle 轨生效；换行即多行。 */
  text?: string;
  style?: SubtitleStyle;
  layout?: OverlayLayout;
  /** 外挂音频/画中画视频的淡入、淡出秒数；主视频轨由 transition 驱动。 */
  fadeInSec?: number;
  fadeOutSec?: number;
}
export interface TimelineTrack {
  id: string;
  kind: 'video' | 'image' | 'audio' | 'subtitle' | 'interaction';
  clips: TimelineClip[];
  muted: boolean;
  name?: string;
  locked?: boolean;
}
export interface Timeline {
  nodeId: string;
  tracks: TimelineTrack[];
  updatedAt: number;
  /** 服务端保存时生成的单调乐观锁版本；旧草稿缺省。 */
  version?: number;
}

// ---------- 自由对话（M6） ----------
export interface FreeDialogConfig {
  npcAssetId: string;
  systemPrompt: string;
  exitCondition: string;        // 表达式，满足后退出对话（如 talk_turns >= 3）
  greeting: string;
}

// ---------- 播放器 ----------
export interface PlayState {
  nodeId: string;
  path: { nodeId: string; optionId?: string }[];
  variables: Record<string, number | boolean | string>;
  /** 当前节点的 EDL 播放位置（秒）。旧存档缺省时从 0 开始。 */
  playbackTimeSec?: number;
  /** 该节点的时间轴标识，防止同一节点的新旧 EDL 混用播放进度。 */
  timelineUpdatedAt?: number;
}

export interface SaveData {
  id: string;
  releaseId: string;
  playerKey: string;            // 匿名玩家标识（localStorage 生成）
  state: PlayState;
  updatedAt: number;
}

// ---------- API 协议 ----------
export interface ApiOk<T> { ok: true; data: T }
export interface ApiErr { ok: false; error: string }
export type ApiResp<T> = ApiOk<T> | ApiErr;

export * from './expr.js';
export * from './timeline.js';
export * from './exports.js';
