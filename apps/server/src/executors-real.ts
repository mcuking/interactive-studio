/**
 * 真实模型 executor（替换 mockExecutor 的同 kind 注册项）
 * 未配置 KEY 时不注册，queue 回退到 mockExecutor。
 * 接入新服务时仿照这里实现 Executor 接口即可（§4.2 executor 插件化）。
 */
import type { GenerationTask } from '@interactive-studio/shared';
import type { Executor } from './executors.js';

// ---------- 可灵（视频 + 图片） ----------
const KLING_KEY = process.env.KLING_API_KEY ?? '';
const KLING_BASE = process.env.KLING_BASE_URL ?? 'https://api.klingai.com';

async function klingRequest(path: string, body: object): Promise<{ id: string }> {
  const r = await fetch(`${KLING_BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${KLING_KEY}` },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`kling ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json() as Promise<{ id: string }>;
}

async function klingPoll(taskId: string, onProgress: (p: number) => void): Promise<{ url: string; duration?: number }> {
  for (let i = 0; i < 120; i++) { // 最长 10 分钟
    const r = await fetch(`${KLING_BASE}/v1/tasks/${taskId}`, {
      headers: { authorization: `Bearer ${KLING_KEY}` },
    });
    const d = await r.json() as { status: string; progress?: number; video_url?: string; duration?: number; error?: string };
    if (d.status === 'succeed') return { url: d.video_url!, duration: d.duration };
    if (d.status === 'failed') throw new Error(d.error ?? 'kling task failed');
    if (d.progress != null) onProgress(d.progress);
    await new Promise(r => setTimeout(r, 5000));
  }
  throw new Error('kling task timeout');
}

export const klingImageExecutor: Executor = {
  name: 'kling-image',
  kind: 'image',
  estimate: () => 5, // 每张 5 积分
  async execute(task: GenerationTask, ctx) {
    const refImages = (task.input.refImages as string[] | undefined) ?? [];
    const job = await klingRequest('/v1/images/generations', {
      prompt: task.resolvedPrompt,
      ...(refImages.length ? { reference_images: refImages } : {}),
      aspect_ratio: task.input.params.aspectRatio ?? '16:9',
      n: 1,
    });
    const result = await klingPoll(job.id, ctx.onProgress);
    return { url: result.url, data: {} };
  },
};

export const klingVideoExecutor: Executor = {
  name: 'kling-video',
  kind: 'video',
  estimate: (task) => Math.ceil(Number(task.input.params.durationSec ?? 5) / 5) * 20, // 每 5s 20 积分
  async execute(task: GenerationTask, ctx) {
    const refImages = (task.input.refImages as string[] | undefined) ?? [];
    const storyboardUrl = task.input.params.storyboardUrl as string | undefined;
    // 首尾帧（§3.3）：有示意图则用示意图做首帧，否则用第一张参考图
    const firstFrame = storyboardUrl ?? refImages[0];
    const job = await klingRequest('/v1/videos/image2video', {
      prompt: task.resolvedPrompt,
      ...(firstFrame ? { image: firstFrame } : {}),
      ...(refImages.length ? { reference_images: refImages } : {}),
      duration: String(task.input.params.durationSec ?? 5),
      aspect_ratio: task.input.params.aspectRatio ?? '16:9',
    });
    const result = await klingPoll(job.id, ctx.onProgress);
    return { url: result.url, data: { durationSec: result.duration ?? Number(task.input.params.durationSec ?? 5) } };
  },
};

// ---------- 通用 OpenAI 兼容图片（DALL·E / 通义万相 / 混元等） ----------
const IMG_KEY = process.env.IMAGE_API_KEY ?? '';
const IMG_BASE = process.env.IMAGE_BASE_URL ?? 'https://api.openai.com/v1';

export const openaiImageExecutor: Executor = {
  name: 'openai-image',
  kind: 'image',
  estimate: () => 5,
  async execute(task: GenerationTask, ctx) {
    ctx.onProgress(30);
    const r = await fetch(`${IMG_BASE}/images/generations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${IMG_KEY}` },
      body: JSON.stringify({
        model: process.env.IMAGE_MODEL ?? 'dall-e-3',
        prompt: task.resolvedPrompt,
        n: 1,
        size: task.input.params.aspectRatio === '9:16' ? '1024x1792' : '1792x1024',
      }),
    });
    if (!r.ok) throw new Error(`image ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const d = await r.json() as { data: { url: string }[] };
    ctx.onProgress(100);
    return { url: d.data[0].url, data: {} };
  },
};

/** 已配置的真实 executor 列表；注册时覆盖 mock */
export function realExecutors(): Executor[] {
  const list: Executor[] = [];
  if (KLING_KEY) {
    list.push(klingVideoExecutor);
    if (!IMG_KEY) list.push(klingImageExecutor); // 可灵同时管图
  }
  if (IMG_KEY) list.push(openaiImageExecutor);
  return list;
}
