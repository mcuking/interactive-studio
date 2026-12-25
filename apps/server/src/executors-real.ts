/**
 * 真实模型 executor（queue 按 kind 选择，覆盖 mock）。
 *
 * 可灵走北京官方域 https://api-beijing.klingai.com 的 v1 原生 API：
 * - 图像：POST /v1/images/generations，GET /v1/images/generations/{task_id}
 * - 图生视频：POST /v1/videos/image2video，GET /v1/videos/image2video/{task_id}
 * 一次执行只 POST 一次，之后只 GET 查询；可灵错误标记 retryable=false，队列不自动重提。
 * API key 不落地、不进入错误文本；所有错误只携带清洗后的有限摘要。
 */
import './env.js';
import type { GenerationTask } from '@interactive-studio/shared';
import type { Executor, ExecuteContext } from './executors.js';

export const KLING_DEFAULT_BASE_URL = 'https://api-beijing.klingai.com';
/** 仅启用已验证认证与文档的北京官方域；未实测的域名不加入 allowlist。 */
export const KLING_OFFICIAL_HOSTS = ['api-beijing.klingai.com'] as const;
export const KLING_IMAGE_MODELS = ['kling-v2-1', 'kling-v3'] as const;
export const KLING_VIDEO_MODELS = ['kling-v2-5-turbo', 'kling-v2-6', 'kling-v3'] as const;
export type KlingImageModel = typeof KLING_IMAGE_MODELS[number];
export type KlingVideoModel = typeof KLING_VIDEO_MODELS[number];
export type KlingVideoMode = 'std' | 'pro';
export const KLING_IMAGE_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'] as const;
export const KLING_DEFAULT_POLL_INTERVAL_MS = 5000;
export const KLING_DEFAULT_TIMEOUT_MS = 900_000;
export const KLING_MAX_PROMPT_CHARS = 2500;
export const KLING_MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export interface KlingConfig {
  apiKey: string;
  baseUrl: string;
  imageModel: KlingImageModel;
  videoModel: KlingVideoModel;
  videoMode: KlingVideoMode;
  pollIntervalMs: number;
  timeoutMs: number;
}
export type KlingFetch = typeof fetch;
export type KlingSleep = (ms: number, signal?: AbortSignal) => Promise<void>;
export interface KlingRuntimeDependencies {
  fetchImpl?: KlingFetch;
  sleep?: KlingSleep;
  now?: () => number;
}

export type KlingErrorKind =
  | 'config' | 'validation' | 'http' | 'api' | 'protocol' | 'task' | 'network' | 'timeout' | 'aborted';

/** 可灵真实执行的非重试错误；不保留原始 cause/响应，避免密钥随异常日志扩散。 */
export class KlingError extends Error {
  readonly retryable = false as const;
  readonly kind: KlingErrorKind;
  readonly uncertain: boolean;
  constructor(message: string, kind: KlingErrorKind, readonly httpStatus?: number, uncertain = false) {
    super(message);
    this.name = 'KlingError';
    this.kind = kind;
    this.uncertain = uncertain;
  }
}

const configError = (message: string) => new KlingError(message, 'config');
const validationError = (message: string) => new KlingError(message, 'validation');
const protocolError = (message: string) => new KlingError(message, 'protocol');
const TIMEOUT_MESSAGE = '可灵任务超时，结果尚未确认；任务可能已提交并仍在平台处理中，请先在可灵平台核对，勿盲目重复提交。';
const ABORTED_MESSAGE = '可灵任务已取消；若请求已提交，平台可能仍会生成结果，请先在可灵平台核对，勿盲目重复提交。';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function envString(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return undefined;
  return raw.trim();
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) throw configError(`${name} 必须是正整数（毫秒）。`);
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw configError(`${name} 超出允许范围（1–${max} 毫秒）。`);
  return value;
}

function normalizeOfficialBase(raw: string | undefined): string {
  const candidate = raw === undefined || raw.trim() === '' ? KLING_DEFAULT_BASE_URL : raw.trim();
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    // 不回显 candidate：错误配置里可能误贴了带凭据的 URL。
    throw configError('KLING_BASE_URL 不是有效的 HTTPS 地址。');
  }
  const allowedHost = (KLING_OFFICIAL_HOSTS as readonly string[]).includes(url.hostname);
  const rootOnly = (url.pathname === '/' || url.pathname === '') && url.search === '' && url.hash === '';
  if (url.protocol !== 'https:' || !allowedHost || rootOnly === false || url.username !== '' || url.password !== '' || url.port !== '') {
    throw configError('KLING_BASE_URL 仅支持可灵官方 HTTPS 域名（不带路径、端口或凭据），默认北京域。');
  }
  return url.origin;
}

/**
 * 只在调用时读取环境。缺 Key 返回配置错误；未知模型/模式、非官方域直接拒绝，不静默回退。
 * 只读调用方传入的对象，不修改 process.env。
 */
export function resolveKlingConfig(env: NodeJS.ProcessEnv = process.env): KlingConfig {
  const apiKey = env.KLING_API_KEY?.trim() ?? '';
  if (!apiKey) throw configError('未配置 KLING_API_KEY，无法启用可灵真实执行器。');
  const baseUrl = normalizeOfficialBase(env.KLING_BASE_URL);

  const imageModel = envString(env, 'KLING_IMAGE_MODEL') ?? 'kling-v2-1';
  if (!(KLING_IMAGE_MODELS as readonly string[]).includes(imageModel)) {
    throw configError(`KLING_IMAGE_MODEL 不受支持，仅可选：${KLING_IMAGE_MODELS.join('、')}。`);
  }
  const videoModel = envString(env, 'KLING_VIDEO_MODEL') ?? 'kling-v2-6';
  if (!(KLING_VIDEO_MODELS as readonly string[]).includes(videoModel)) {
    throw configError(`KLING_VIDEO_MODEL 不受支持，仅可选：${KLING_VIDEO_MODELS.join('、')}。`);
  }
  const videoMode = envString(env, 'KLING_VIDEO_MODE') ?? 'std';
  if (videoMode !== 'std' && videoMode !== 'pro') {
    throw configError('KLING_VIDEO_MODE 仅可选：std、pro（本集成不开放 4k）。');
  }
  const pollIntervalMs = parsePositiveInt(env.KLING_POLL_INTERVAL_MS, KLING_DEFAULT_POLL_INTERVAL_MS, 'KLING_POLL_INTERVAL_MS', 3_600_000);
  const timeoutMs = parsePositiveInt(env.KLING_TIMEOUT_MS, KLING_DEFAULT_TIMEOUT_MS, 'KLING_TIMEOUT_MS', 86_400_000);

  return {
    apiKey, baseUrl,
    imageModel: imageModel as KlingImageModel,
    videoModel: videoModel as KlingVideoModel,
    videoMode,
    pollIntervalMs, timeoutMs,
  };
}

/** 错误文本清洗：去控制字符、截断、脱敏密钥/授权头；永不读取响应原文或 headers。 */
function sanitizeText(value: unknown, secrets: readonly string[], maxLength = 200): string {
  if (typeof value !== 'string') return '';
  let text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const secret of secrets) {
    if (!secret) continue;
    text = text.split(secret).join('[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) text = text.split(encoded).join('[REDACTED]');
  }
  text = text
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/api-key-kling-[A-Za-z0-9._-]+/gi, '[REDACTED]')
    .replace(/\bBasic\s+[A-Za-z0-9+/]{4,}={0,2}/gi, 'Basic [REDACTED]')
    .replace(/(authorization\s*[:=]\s*)(?:(?:bearer|basic|digest|api-key)\s+)?[^\s,;]+(?:\s+\[REDACTED\])?/gi, '$1[REDACTED]');
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function safeCode(code: unknown): string {
  if (typeof code === 'number' && Number.isSafeInteger(code)) return String(code);
  return '';
}

async function parseKlingResponse(response: Response, apiKey: string, action: string): Promise<Record<string, unknown>> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // 非 JSON（网关 HTML、空响应等）只报状态，不回显正文。
  }
  const object = isRecord(body) ? body : null;
  if (!response.ok) {
    const code = safeCode(object?.code);
    const message = sanitizeText(object?.message ?? object?.msg, [apiKey]);
    const details = [code ? `业务码 ${code}` : '', message].filter(Boolean).join('，');
    throw new KlingError(`可灵${action}失败（HTTP ${response.status}${details ? `：${details}` : ''}）。`, 'http', response.status);
  }
  if (!object) throw protocolError(`可灵${action}返回了非 JSON 对象响应（HTTP ${response.status}）。`);
  if (object.code === undefined || object.code === null) throw protocolError(`可灵${action}响应缺少 code，无法确认结果。`);
  if (typeof object.code !== 'number' || !Number.isFinite(object.code)) throw protocolError(`可灵${action}响应的 code 类型异常，无法确认结果。`);
  if (object.code !== 0) {
    const code = safeCode(object.code) || '未知';
    const message = sanitizeText(object.message ?? object.msg, [apiKey]);
    throw new KlingError(`可灵${action}失败（业务码 ${code}${message ? `：${message}` : ''}）。`, 'api');
  }
  return object;
}

async function sendKlingJson(args: {
  config: KlingConfig;
  fetchImpl: KlingFetch;
  method: 'GET' | 'POST';
  path: string;
  action: string;
  signal: AbortSignal;
  body?: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const { config, fetchImpl, method, path, action, signal, body } = args;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${config.apiKey}`,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal,
      redirect: 'error', // 禁止把授权头带到重定向目标
    });
  } catch (error) {
    if (signal.aborted || error instanceof KlingError) throw error;
    // fetch 的原始异常可能包含请求细节；只给固定摘要。
    // 请求可能已到达平台并受理，结果不确定；不会自动重发。
    throw new KlingError(`可灵${action}请求未完成（网络异常或连接中断），结果尚未确认，请先在可灵平台核对勿盲目重复提交。`, 'network', undefined, true);
  }
  return parseKlingResponse(response, config.apiKey, action);
}

function extractTaskId(body: Record<string, unknown>): string {
  const data = body.data;
  if (!isRecord(data) || typeof data.task_id !== 'string' || data.task_id.trim() === '') {
    throw protocolError('可灵受理响应缺少 data.task_id，无法查询任务；请勿盲目重复提交。');
  }
  return data.task_id.trim();
}

function assertHttpUrl(value: unknown): string {
  if (typeof value !== 'string') throw protocolError('可灵任务成功但返回的产物地址为空或类型异常。');
  const raw = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw protocolError('可灵任务成功但返回的产物地址无效。');
  }
  if (raw === '' || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw protocolError('可灵任务成功但返回的产物地址不是 http/https。');
  }
  return raw;
}

function resultUrl(data: Record<string, unknown>, media: 'images' | 'videos'): string {
  const result = data.task_result;
  if (!isRecord(result)) throw protocolError(`可灵任务成功但缺少 task_result.${media}，无法取回产物。`);
  const list = result[media];
  if (!Array.isArray(list) || list.length === 0 || !isRecord(list[0])) {
    throw protocolError(`可灵任务成功但 task_result.${media}[0] 缺失。`);
  }
  return assertHttpUrl(list[0].url);
}

/** 默认可取消等待；正常完成或取消都会移除监听并清理定时器。 */
export const abortableSleep: KlingSleep = (ms, signal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) {
    reject(new Error('aborted'));
    return;
  }
  const onAbort = () => {
    clearTimeout(timer);
    reject(new Error('aborted'));
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
});

async function withDeadline<T>(
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    if (externalSignal?.aborted || timedOut) throw new Error('aborted');
    return await work(controller.signal);
  } catch (error) {
    if (timedOut) throw new KlingError(TIMEOUT_MESSAGE, 'timeout', undefined, true);
    if (externalSignal?.aborted) throw new KlingError(ABORTED_MESSAGE, 'aborted', undefined, true);
    if (error instanceof KlingError) throw error;
    throw new KlingError('可灵请求未完成（网络异常或响应中断）；若已提交请先在可灵平台核对，勿盲目重复提交。', 'network', undefined, true);
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

interface PollCallbacks {
  onProgress: (pct: number) => void;
  signal: AbortSignal;
}

async function pollKlingTask(args: {
  config: KlingConfig;
  fetchImpl: KlingFetch;
  sleepImpl: KlingSleep;
  now: () => number;
  media: 'images' | 'videos';
  label: string;
  taskId: string;
  callbacks: PollCallbacks;
}): Promise<string> {
  const { config, fetchImpl, sleepImpl, now, media, label, taskId, callbacks } = args;
  const { onProgress, signal } = callbacks;
  const deadline = now() + config.timeoutMs;
  const queryPath = `${media === 'images' ? '/v1/images/generations' : '/v1/videos/image2video'}/${encodeURIComponent(taskId)}`;
  let lastProgress = 5; // 与队列 running 初始进度衔接；只增不减

  for (;;) {
    if (signal.aborted) throw new Error('aborted');
    const body = await sendKlingJson({
      config, fetchImpl, method: 'GET', path: queryPath, action: `查询${label}任务`, signal,
    });
    if (signal.aborted) throw new Error('aborted');
    const data = body.data;
    if (!isRecord(data)) throw protocolError(`可灵查询${label}任务响应缺少 data 对象。`);
    const status = data.task_status;
    if (status === 'succeed') {
      const url = resultUrl(data, media);
      if (lastProgress < 100) {
        lastProgress = 100;
        onProgress(100);
      }
      return url;
    }
    if (status === 'failed') {
      const reason = sanitizeText(data.task_status_msg, [config.apiKey]) || '平台未提供失败原因';
      throw new KlingError(`可灵${label}任务失败：${reason}。`, 'task');
    }
    if (status !== 'submitted' && status !== 'processing') {
      throw protocolError(`可灵${label}任务返回未知状态，已停止轮询（不会重新提交）。`);
    }
    // 仅展示平台给出的数值进度；提交/处理阶段封顶 99，成功校验产物后才报 100。
    const rawProgress = typeof data.progress === 'number' && Number.isFinite(data.progress) ? Math.floor(data.progress) : null;
    if (rawProgress !== null) {
      const next = Math.min(99, Math.max(0, rawProgress));
      if (next > lastProgress) {
        lastProgress = next;
        onProgress(next);
      }
    }
    const remaining = deadline - now();
    if (remaining <= 0) throw new KlingError(TIMEOUT_MESSAGE, 'timeout', undefined, true);
    await sleepImpl(Math.min(config.pollIntervalMs, remaining), signal);
  }
}

function effectivePrompt(task: GenerationTask): string {
  // 只做 nullish 回退：显式空 resolvedPrompt 不能被原始 prompt 悄悄替换。
  const raw = task.resolvedPrompt ?? task.input.prompt;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw validationError('提示词不能为空：可灵生成（含图生图/图生视频）需要非空提示词。');
  }
  if ([...raw].length > KLING_MAX_PROMPT_CHARS) {
    throw validationError(`提示词超过可灵 ${KLING_MAX_PROMPT_CHARS} 字符上限，请精简后重试。`);
  }
  return raw;
}

/** 线性校验严格 raw base64（允许标准 padding 或省略 padding）；避免大图触发正则回溯/栈溢出。 */
function isStrictRawBase64(raw: string): boolean {
  const padding = raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0;
  const bodyLength = raw.length - padding;
  if (bodyLength <= 0 || bodyLength % 4 === 1) return false;
  if (padding > 0 && raw.length % 4 !== 0) return false;
  for (let i = 0; i < bodyLength; i++) {
    const code = raw.charCodeAt(i);
    const valid = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
      || (code >= 48 && code <= 57) || code === 43 || code === 47;
    if (!valid) return false;
  }
  return true;
}

/**
 * 可灵只接受公开 http/https URL 或严格 raw base64（jpg/jpeg/png）。
 * 本地能校验 URL 形态、base64/魔数/≤10MB；远程图实际尺寸、比例和可访问性由平台校验。
 */
function normalizeImageInput(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw validationError(`${label}必须是非空图片 URL 或 raw base64（jpg/jpeg/png，≤10MB）。`);
  }
  if (/[\s\u0000-\u001f]/.test(value)) {
    throw validationError(`${label}不能包含空白或控制字符：请提供原始 URL 或严格 raw base64。`);
  }
  const raw = value;
  if (/^https?:\/\//i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw validationError(`${label}不是有效的 http/https 图片 URL。`);
    }
    if (url.username !== '' || url.password !== '') {
      throw validationError(`${label} URL 不能包含用户名或密码，请提供公开可访问的图片地址。`);
    }
    return raw;
  }
  // 带协议头的 data:/blob:/file: 等一律拒绝；不偷偷剥离 data URI 前缀。
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    throw validationError(`${label}仅支持 http/https 图片 URL；data URI 等协议不受支持，请传 raw base64 或公开图片 URL。`);
  }
  const encodedLimit = Math.ceil(KLING_MAX_IMAGE_BYTES / 3) * 4;
  if (raw.length > encodedLimit) {
    throw validationError(`${label}解码后超过可灵 10MB 上限；请压缩图片后重试。`);
  }
  if (!isStrictRawBase64(raw)) {
    throw validationError(`${label}不是严格的 raw base64：不能含空白、data: 前缀、URL-safe 变体或其他字符。`);
  }
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.length === 0 || bytes.length > KLING_MAX_IMAGE_BYTES) {
    throw validationError(`${label}解码后为空或超过可灵 10MB 上限；请压缩图片后重试。`);
  }
  const isPng = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!isPng && !isJpeg) {
    throw validationError(`${label}的 raw base64 不是受支持的 jpg/jpeg/png（无法识别图片魔数；SVG/WebP/GIF/占位图不支持）。`);
  }
  return raw;
}

function inputRefs(task: GenerationTask): unknown[] {
  const refs: unknown = task.input.refImages;
  if (!Array.isArray(refs)) throw validationError('refImages 必须是图片输入数组。');
  return refs;
}

function buildImageRequest(task: GenerationTask, config: KlingConfig): Record<string, unknown> {
  const prompt = effectivePrompt(task);
  const params = task.input.params ?? {};
  const ratio = params.aspectRatio ?? params.aspect ?? '16:9';
  if (typeof ratio !== 'string' || !(KLING_IMAGE_RATIOS as readonly string[]).includes(ratio)) {
    throw validationError(`图像比例不受支持，仅可选：${KLING_IMAGE_RATIOS.join('、')}。`);
  }
  const refs = inputRefs(task);
  if (refs.length > 1) {
    throw validationError(`当前可灵图像 API 仅支持 1 张参考图，收到 ${refs.length} 张；请减少参考图后重试（不会静默丢弃）。`);
  }
  const payload: Record<string, unknown> = {
    model_name: config.imageModel,
    prompt,
    n: 1,
    aspect_ratio: ratio,
  };
  if (refs.length === 1) payload.image = normalizeImageInput(refs[0], '图像参考图');
  return payload;
}

function readRequestedDuration(task: GenerationTask): number {
  const raw = (task.input.params ?? {}).durationSec ?? 5;
  let value: number;
  if (typeof raw === 'number') value = raw;
  else if (typeof raw === 'string' && /^\d+$/.test(raw)) value = Number(raw);
  else throw validationError('视频时长必须是整数秒（3–15；v2 系列按 5/10 档位执行）。');
  if (!Number.isInteger(value) || value < 1 || value > 15) {
    throw validationError('视频时长必须是 1–15 的整数秒（v3 仅支持 3–15；v2 系列按 5/10 档位执行）。');
  }
  return value;
}

/**
 * 产品时长档位策略（不是宣称平台支持任意整数）：
 * - kling-v2-5-turbo / kling-v2-6 仅 5s、10s：1–5s 取 5s，6–15s 取 10s（向上取档并封顶 10s）。
 * - kling-v3 原生支持 3–15 整数秒，原样发送，不做档位改写。
 * 返回值 durationSec 是真正发给平台、也是成本估算使用的档位。
 */
export function normalizeVideoDuration(model: KlingVideoModel, requestedSec: number): { durationSec: number; normalized: boolean } {
  if (!Number.isInteger(requestedSec) || requestedSec < 1 || requestedSec > 15) {
    throw validationError('视频时长必须是 1–15 的整数秒（v3 仅支持 3–15；v2 系列按 5/10 档位执行）。');
  }
  if (model === 'kling-v3') {
    if (requestedSec < 3) throw validationError('kling-v3 视频时长必须是 3–15 的整数秒。');
    return { durationSec: requestedSec, normalized: false };
  }
  const durationSec = requestedSec <= 5 ? 5 : 10;
  return { durationSec, normalized: durationSec !== requestedSec };
}

function buildVideoRequest(task: GenerationTask, config: KlingConfig): { payload: Record<string, unknown>; durationSec: number } {
  const prompt = effectivePrompt(task);
  const normalized = normalizeVideoDuration(config.videoModel, readRequestedDuration(task));
  const params = task.input.params ?? {};
  const refs = inputRefs(task);
  const storyboard = params.storyboardUrl;
  // 路由在提交时把当前分镜图快照到 params.storyboardUrl；没有可用分镜才回退第一张参考图。
  // 其他参考图不发送到首帧字段（可灵 I2V 本集成只接受单首帧，不降级为文生视频）。
  const firstFrame = storyboard !== undefined && storyboard !== null && storyboard !== '' ? storyboard : refs[0];
  if (firstFrame === undefined || firstFrame === null) {
    throw validationError('可灵图生视频缺少首帧：请先生成并保存分镜图（或提供一张参考图）后重试；不会自动降级为文生视频。');
  }
  const image = normalizeImageInput(firstFrame, '视频首帧');
  return {
    payload: {
      model_name: config.videoModel,
      mode: config.videoMode,
      prompt,
      image,
      duration: String(normalized.durationSec),
      sound: 'off',
    },
    durationSec: normalized.durationSec,
  };
}

/**
 * 可灵图像 executor 工厂。默认参数只在创建时解析 process.env；测试/调用方可注入显式配置和依赖。
 * 支持文生图与单张参考图图生图；不支持多参考图、负向提示词、回调等字段。
 */
export function createKlingImageExecutor(
  config: KlingConfig = resolveKlingConfig(),
  deps: KlingRuntimeDependencies = {},
): Executor {
  const fetchImpl = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const sleepImpl = deps.sleep ?? abortableSleep;
  const now = deps.now ?? Date.now;
  return {
    name: 'kling-image',
    kind: 'image',
    estimate: () => 5,
    async execute(task: GenerationTask, ctx: ExecuteContext) {
      const payload = buildImageRequest(task, config);
      return withDeadline(config.timeoutMs, ctx.signal, async (signal) => {
        const created = await sendKlingJson({
          config, fetchImpl, method: 'POST', path: '/v1/images/generations', action: '提交图像任务', signal, body: payload,
        });
        const taskId = extractTaskId(created);
        const url = await pollKlingTask({
          config, fetchImpl, sleepImpl, now, media: 'images', label: '图像', taskId,
          callbacks: { onProgress: ctx.onProgress, signal },
        });
        return { url, data: {} };
      });
    },
  };
}

/** 可灵图生视频 executor 工厂；必须单首帧，按配置模式执行，只开放 std/pro。 */
export function createKlingVideoExecutor(
  config: KlingConfig = resolveKlingConfig(),
  deps: KlingRuntimeDependencies = {},
): Executor {
  const fetchImpl = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const sleepImpl = deps.sleep ?? abortableSleep;
  const now = deps.now ?? Date.now;
  return {
    name: 'kling-video',
    kind: 'video',
    estimate: (task) => {
      try {
        const { durationSec } = normalizeVideoDuration(config.videoModel, readRequestedDuration(task));
        return Math.ceil(durationSec / 5) * 20; // 每 5s 20 积分；v2 7s→10s 档即 40
      } catch {
        return 20;
      }
    },
    async execute(task: GenerationTask, ctx: ExecuteContext) {
      const { payload, durationSec } = buildVideoRequest(task, config);
      return withDeadline(config.timeoutMs, ctx.signal, async (signal) => {
        const created = await sendKlingJson({
          config, fetchImpl, method: 'POST', path: '/v1/videos/image2video', action: '提交视频任务', signal, body: payload,
        });
        const taskId = extractTaskId(created);
        const url = await pollKlingTask({
          config, fetchImpl, sleepImpl, now, media: 'videos', label: '视频', taskId,
          callbacks: { onProgress: ctx.onProgress, signal },
        });
        // 以真正发送并计费的档位回传，不把向上取档/封顶隐藏成原始请求时长。
        return { url, data: { durationSec } };
      });
    },
  };
}

// ---------- 通用 OpenAI 兼容图片（DALL·E / 通义万相 / 混元等） ----------
// 保持原行为；同样把环境读取延后到 execute，确保 env 引导模块已先执行。
export const openaiImageExecutor: Executor = {
  name: 'openai-image',
  kind: 'image',
  estimate: () => 5,
  async execute(task: GenerationTask, ctx) {
    const imgKey = (process.env.IMAGE_API_KEY ?? '').trim();
    if (!imgKey) throw new Error('OpenAI 兼容图像执行器未配置 IMAGE_API_KEY。');
    const imgBase = process.env.IMAGE_BASE_URL ?? 'https://api.openai.com/v1';
    ctx.onProgress(30);
    const r = await fetch(`${imgBase}/images/generations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${imgKey}` },
      body: JSON.stringify({
        model: process.env.IMAGE_MODEL ?? 'dall-e-3',
        prompt: task.resolvedPrompt,
        n: 1,
        size: task.input.params.aspectRatio === '9:16' ? '1024x1792' : '1792x1024',
      }),
    });
    if (!r.ok) {
      // 不透传第三方响应正文（可能回显 Key），仅返回 HTTP 状态。
      throw new Error(`OpenAI 兼容图像请求失败（HTTP ${r.status}）；请检查服务配置与账户额度。`);
    }
    let d: unknown;
    try {
      d = await r.json();
    } catch {
      throw new Error('OpenAI 兼容图像响应格式异常：不是有效 JSON。');
    }
    const first = isRecord(d) && Array.isArray(d.data) ? d.data[0] : undefined;
    if (!isRecord(first) || typeof first.url !== 'string') {
      throw new Error('OpenAI 兼容图像响应格式异常：缺少结果 URL。');
    }
    let url: string;
    try {
      url = assertHttpUrl(first.url);
    } catch {
      throw new Error('OpenAI 兼容图像响应格式异常：结果 URL 必须为 http/https。');
    }
    ctx.onProgress(100);
    return { url, data: {} };
  },
};

/**
 * 已配置的真实 executor 列表；每次调用读取当前环境，注册时覆盖 mock。
 * 可灵已配置时：视频用可灵；图片优先配了 IMAGE_API_KEY 的 OpenAI 兼容服务，否则用可灵图像。
 * 可灵配置无效时在此显式抛配置错误（启动失败），不静默退回 Mock 或发往非官方域。
 */
export function realExecutors(): Executor[] {
  const list: Executor[] = [];
  const hasKling = (process.env.KLING_API_KEY ?? '').trim() !== '';
  const hasOpenAIImage = (process.env.IMAGE_API_KEY ?? '').trim() !== '';
  if (hasKling) {
    list.push(createKlingVideoExecutor());
    if (!hasOpenAIImage) list.push(createKlingImageExecutor());
  }
  if (hasOpenAIImage) list.push(openaiImageExecutor);
  return list;
}
