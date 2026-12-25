/**
 * Executor 接口与 Mock 实现（方案 §4：一切生成皆任务，executor 插件化）。
 * 接真实模型时新写一个 executor 注册进 registry 即可，队列/计费/重试不变。
 */
import type { GenerationTask, Shot } from '@interactive-studio/shared';
import { MOCK_VIDEO_DURATION_SEC, MOCK_VIDEO_URL } from './mock-media.js';

export interface ExecuteContext {
  onProgress: (pct: number) => void;
  signal?: AbortSignal;
}

export interface Executor {
  name: string;
  kind: GenerationTask['kind'];
  /** 预估成本（积分/灵感点单位） */
  estimate(task: GenerationTask): number;
  execute(task: GenerationTask, ctx: ExecuteContext): Promise<{ url?: string; text?: string; data?: unknown }>;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** 用 SVG data URI 生成占位图：示意图/定稿图不需要真实模型也能跑通全链路 */
function placeholderImage(label: string, seedText: string, w = 960, h = 540): string {
  let hash = 0;
  for (const ch of seedText) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const hue = Math.abs(hash) % 360;
  const bg = `hsl(${hue}, 45%, 28%)`;
  const fg = `hsl(${(hue + 40) % 360}, 60%, 75%)`;
  const short = label.length > 24 ? label.slice(0, 24) + '…' : label;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <rect width="100%" height="100%" fill="${bg}"/>
  <rect x="24" y="24" width="${w - 48}" height="${h - 48}" fill="none" stroke="${fg}" stroke-width="2" stroke-dasharray="8 6"/>
  <text x="50%" y="46%" fill="${fg}" font-size="34" text-anchor="middle" font-family="sans-serif">${escapeXml(short)}</text>
  <text x="50%" y="58%" fill="${fg}" font-size="16" text-anchor="middle" font-family="monospace" opacity="0.7">[mock image]</text>
</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}
function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
}

// ---------- Mock LLM：分镜脚本 ----------
const FRAMINGS = ['远景', '全景', '中景', '近景', '特写'];
const MOVEMENTS = ['固定镜头', '缓慢推近', '跟拍', '横移', '俯拍下摇'];

export const mockShotScriptExecutor: Executor = {
  name: 'mock-shot-script',
  kind: 'text',
  estimate: () => 2,
  async execute(task, ctx) {
    ctx.onProgress(30);
    await sleep(300);
    const sceneDesc = String(task.input.params.sceneDesc ?? '');
    const dialogues = (task.input.params.dialogues ?? []) as { text: string }[];
    const shotCount = Math.min(4, Math.max(2, dialogues.length + 1));
    const shots: Shot[] = Array.from({ length: shotCount }, (_, i) => ({
      no: i + 1,
      framing: FRAMINGS[(i + sceneDesc.length) % FRAMINGS.length],
      movement: MOVEMENTS[(i * 2 + sceneDesc.length) % MOVEMENTS.length],
      desc: i === 0
        ? `建立镜头：${sceneDesc}`
        : dialogues[i - 1]
          ? `${dialogues[i - 1].text.slice(0, 40)}`
          : `反应镜头：${sceneDesc.slice(0, 40)}`,
      durationSec: 3 + (i % 3),
    }));
    ctx.onProgress(90);
    await sleep(200);
    ctx.onProgress(100);
    return { data: shots };
  },
};

// ---------- Mock 图片 ----------
export const mockImageExecutor: Executor = {
  name: 'mock-image',
  kind: 'image',
  estimate: () => 5,
  async execute(task, ctx) {
    for (const p of [20, 55, 85]) { ctx.onProgress(p); await sleep(250); }
    ctx.onProgress(100);
    return { url: placeholderImage(task.label, task.resolvedPrompt ?? task.input.prompt) };
  },
};

// ---------- Mock 视频：随仓库分发的真实 H.264/MP4 小样片（真实环境换成视频模型 URL） ----------
export const mockVideoExecutor: Executor = {
  name: 'mock-video',
  kind: 'video',
  estimate: () => 20,
  async execute(task, ctx) {
    // 视频是长任务：多分几段进度，让排队面板可观察
    for (let p = 10; p <= 90; p += 16) { ctx.onProgress(p); await sleep(400); }
    ctx.onProgress(100);
    const requestedDurationSec = Number(task.input.params.durationSec ?? 5);
    return {
      // 真实可离线播放的 MP4（非占位图）；data.durationSec 是素材实际长度，而非请求值。
      url: MOCK_VIDEO_URL,
      data: { durationSec: MOCK_VIDEO_DURATION_SEC, requestedDurationSec, mock: true },
    };
  },
};

// ---------- Registry ----------
const registry = new Map<string, Executor>();
for (const e of [mockShotScriptExecutor, mockImageExecutor, mockVideoExecutor]) {
  registry.set(e.name, e);
}
export function getExecutor(name: string): Executor | undefined {
  return registry.get(name);
}

/** 按 kind 找可用的真实 executor（配置了 key 才注册）；找不到返回 undefined */
export function getRealExecutorByKind(kind: string): Executor | undefined {
  for (const e of registry.values()) {
    if (e.kind === kind && !e.name.startsWith('mock-')) return e;
  }
  return undefined;
}

/** 注册真实 executor（覆盖同 kind 的默认选择） */
export function registerExecutor(e: Executor) {
  registry.set(e.name, e);
}
export { placeholderImage };
