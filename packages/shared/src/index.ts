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

export type Effect =
  | { op: 'set'; variable: string; value: number | boolean | string }
  | { op: 'add'; variable: string; delta: number };

export interface StoryOption {
  id: string;
  text: string;
  targetNodeId: string | null;  // null = 顺序往下
  condition?: string;           // 条件表达式（M4，预留）
  effects?: Effect[];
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

// ---------- 播放器 ----------
export interface PlayState {
  nodeId: string;
  path: { nodeId: string; optionId?: string }[];
  variables: Record<string, number | boolean | string>;
}

// ---------- API 协议 ----------
export interface ApiOk<T> { ok: true; data: T }
export interface ApiErr { ok: false; error: string }
export type ApiResp<T> = ApiOk<T> | ApiErr;
