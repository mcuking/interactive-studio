/**
 * 服务端媒体基础设施：静态 FFmpeg/FFprobe、输入物化、ffprobe 真实探测。
 * 非 http(s) 的远端协议与 blob: 一律拒绝；data: 与 http(s) 下载有大小和超时上限。
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { promises as fs, createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import type { MediaProbeInfo } from '@interactive-studio/shared';
import { ExportError, killReasonMessage } from './export-errors.js';

const require = createRequire(import.meta.url);
const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const MOCK_MEDIA_PATH = path.join(SERVER_ROOT, 'assets', 'mock-video.mp4');

export function ffmpegPath(): string {
  const value = process.env.FFMPEG_PATH?.trim() || (require('ffmpeg-static') as string | null);
  if (!value) throw new ExportError('ffmpeg_missing', '未配置 FFmpeg 可执行文件。');
  return value;
}
export function ffprobePath(): string {
  const value = process.env.FFPROBE_PATH?.trim() || (require('ffprobe-static') as { path: string }).path;
  if (!value) throw new ExportError('ffmpeg_missing', '未配置 FFprobe 可执行文件。');
  return value;
}

function envMs(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export interface ProcessResult { stdout: string; stderr: string; code: number | null }
/** 运行并完整收集输出（用于受控短命令：ffprobe、concat、校验）。 */
export function runCapture(command: string, args: string[], opts: { cwd?: string; signal?: AbortSignal; timeoutMs?: number; maxBytes?: number } = {}): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const aborted = killReasonMessage(opts.signal);
    if (aborted) { reject(aborted); return; }
    let child;
    try {
      child = spawn(command, args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      reject(new ExportError('ffmpeg_missing', `无法启动媒体程序：${err instanceof Error ? err.message : String(err)}`));
      return;
    }
    let stdout = '';
    let stderr = '';
    let killedBy: ExportError | null = null;
    let settled = false;
    let killTimer: NodeJS.Timeout | null = null;
    const maxBytes = opts.maxBytes ?? 4 * 1024 * 1024;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);
    };
    const settle = (fn: () => void) => { if (settled) return; settled = true; cleanup(); fn(); };
    const finishKill = (err: ExportError) => {
      if (killedBy) return;
      killedBy = err;
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } }, 1500);
      killTimer.unref();
    };
    const timer = opts.timeoutMs ? setTimeout(() => finishKill(new ExportError('timeout', '媒体处理超时，请检查素材大小或稍后重试。', true)), opts.timeoutMs) : null;
    timer?.unref();
    const onAbort = () => finishKill(killReasonMessage(opts.signal) ?? new ExportError('cancelled', '导出任务已取消。'));
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => { if (stdout.length < maxBytes) stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-12000); });
    child.on('error', (err: NodeJS.ErrnoException) => {
      settle(() => {
        if (err.code === 'ENOENT') reject(new ExportError('ffmpeg_missing', `未找到媒体程序 ${path.basename(command)}，请检查 FFmpeg/FFprobe 安装。`));
        else reject(new ExportError('ffmpeg_missing', `无法启动媒体程序：${err.message}`));
      });
    });
    child.on('close', (code) => {
      settle(() => {
        if (killedBy) { reject(killedBy); return; }
        resolve({ stdout, stderr, code });
      });
    });
  });

}

export function mediaKindFromUrl(url: string): MediaProbeInfo['kind'] {
  const clean = url.split(/[?#]/)[0]!.toLowerCase();
  if (/^data:image\//.test(url) || /\.(png|jpe?g|webp|gif|bmp|svg)$/.test(clean)) return 'image';
  if (/^data:audio\//.test(url) || /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/.test(clean)) return 'audio';
  if (/^data:video\//.test(url) || /\.(mp4|m4v|webm|mov|mkv|ogv|avi|3gp|flv|mpe?g)$/.test(clean)) return 'video';
  return undefined;
}

// ffprobe 对静态图片报告的是编解码器/管道格式（如 png_pipe），不含 image 字样；
// 请求地址又可能是剥离了 MIME 的 data:inline，因此以真实流信息识别单帧静图。
const STILL_IMAGE_FORMATS = new Set(['png_pipe', 'jpeg_pipe', 'jpeg2000_pipe', 'webp_pipe', 'bmp_pipe', 'tiff_pipe', 'gif', 'image2', 'image2pipe']);
const STILL_IMAGE_CODECS = new Set(['png', 'bmp', 'webp', 'tiff', 'gif', 'ppm', 'pgm', 'pbm', 'pcx', 'qoi', 'exr', 'jp2', 'jpeg2000', 'sgi', 'sunrast', 'xpm', 'dpx']);

/** ffprobe JSON -> 规范化真实媒体信息（时长不写死，完全来自容器/流）。 */
export async function probeMediaFile(filePath: string, opts: { signal?: AbortSignal; timeoutMs?: number; url?: string } = {}): Promise<MediaProbeInfo> {
  const timeoutMs = opts.timeoutMs ?? envMs('EXPORT_PROBE_TIMEOUT_MS', 20000);
  let result: ProcessResult;
  try {
    result = await runCapture(ffprobePath(), [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath,
    ], { signal: opts.signal, timeoutMs });
  } catch (err) {
    if (err instanceof ExportError) throw err;
    throw new ExportError('unsupported_media', '无法探测素材：素材可能已损坏或编码不受支持。', false);
  }
  if (result.code !== 0) {
    const detail = result.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 280);
    throw new ExportError('unsupported_media', `无法解析素材（不是可识别的媒体文件或已损坏）：${detail || 'ffprobe 返回错误'}`, false);
  }
  let parsed: { format?: { format_name?: string; duration?: string }; streams?: Array<Record<string, unknown>> };
  try { parsed = JSON.parse(result.stdout); } catch {
    throw new ExportError('unsupported_media', '媒体探测返回了无法解析的结果。', false);
  }
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find(s => s.codec_type === 'video' && (s.disposition as Record<string, unknown> | undefined)?.attached_pic !== 1);
  const audio = streams.find(s => s.codec_type === 'audio');
  const parsePositive = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const formatDuration = parsePositive(parsed.format?.duration);
  const streamDurations = streams.map(s => parsePositive(s.duration)).filter((n): n is number => n !== null);
  const durationSec = formatDuration ?? (streamDurations.length ? Math.max(...streamDurations) : null);
  const formatName = String(parsed.format?.format_name ?? '');
  const heuristic = mediaKindFromUrl(opts.url ?? filePath);
  const formatNames = formatName.split(',').map(name => name.trim()).filter(Boolean);
  const formatIsImage = formatNames.some(name => name.includes('image') || STILL_IMAGE_FORMATS.has(name));
  const codecIsStillImage = typeof video?.codec_name === 'string' && STILL_IMAGE_CODECS.has(video.codec_name.toLowerCase());
  const isStillImage = Boolean(video) && !audio && durationSec === null && (formatIsImage || heuristic === 'image' || codecIsStillImage);
  const kind: MediaProbeInfo['kind'] = video ? (isStillImage ? 'image' : 'video') : audio ? 'audio' : 'unknown';
  const rate = typeof video?.avg_frame_rate === 'string' && video.avg_frame_rate !== '0/0' ? video.avg_frame_rate : video?.r_frame_rate;
  let fps: number | undefined;
  if (typeof rate === 'string') {
    const [n, d] = rate.split('/').map(Number);
    if (Number.isFinite(n) && Number.isFinite(d) && d > 0 && n! > 0) fps = Math.round((n! / d) * 1000) / 1000;
  }
  const videoCodec = typeof video?.codec_name === 'string' ? video.codec_name : undefined;
  const audioCodec = typeof audio?.codec_name === 'string' ? audio.codec_name : undefined;
  const widthOk = typeof video?.width === 'number' && Number.isFinite(video.width) && video.width > 0;
  const heightOk = typeof video?.height === 'number' && Number.isFinite(video.height) && video.height > 0;
  const audioOk = !audio || (typeof audio.sample_rate === 'string' && Number(audio.sample_rate) > 0
    && typeof audio.channels === 'number' && audio.channels > 0);
  // 仅有容器/流标签不等于可解码：拒绝宽高为零、伪“视频”文本流和缺少基本参数的流。
  const videoOk = !video || (Boolean(videoCodec) && widthOk && heightOk
    && !['svg', 'ttml', 'ansi', 'tty'].includes(String(videoCodec)));
  return {
    url: opts.url ?? '',
    container: formatName || 'unknown',
    durationSec,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    videoCodec,
    audioCodec,
    width: typeof video?.width === 'number' ? video.width : undefined,
    height: typeof video?.height === 'number' ? video.height : undefined,
    fps,
    // SVG/ttml 等“图像/文本”流能被 ffprobe 列出，但 FFmpeg 并未提供可解码的视频流。
    ok: Boolean(video || audio) && videoOk && audioOk,
    kind,
  };
}

function dataUrlToBuffer(url: string, maxBytes: number): { buffer: Buffer; ext: string } {
  const comma = url.indexOf(',');
  if (comma < 0) throw new ExportError('invalid_input', 'data URL 格式无效。');
  const header = url.slice(5, comma);
  const payload = url.slice(comma + 1);
  const mime = header.split(';')[0]!.toLowerCase();
  let buffer: Buffer;
  try {
    buffer = header.includes(';base64') ? Buffer.from(payload, 'base64') : Buffer.from(decodeURIComponent(payload), 'utf8');
  } catch {
    throw new ExportError('invalid_input', 'data URL 内容无法解码。');
  }
  if (!buffer.length) throw new ExportError('invalid_input', 'data URL 素材为空。');
  if (buffer.length > maxBytes) throw new ExportError('invalid_input', `素材超过大小上限（${Math.round(maxBytes / 1024 / 1024)}MB）。`);
  const extMap: Record<string, string> = {
    'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/ogg': '.ogv',
    'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/ogg': '.ogg',
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/bmp': '.bmp',
  };
  return { buffer, ext: extMap[mime] ?? '.bin' };
}

/** 把 EDL 的素材地址安全落到本次导出临时目录，返回本地路径。 */
export async function materializeMedia(url: string, workDir: string, name: string, opts: { signal?: AbortSignal; timeoutMs?: number; maxBytes?: number } = {}): Promise<string> {
  const cleanUrl = url.trim();
  const aborted = killReasonMessage(opts.signal);
  if (aborted) throw aborted;
  const maxBytes = opts.maxBytes ?? envMs('EXPORT_MAX_MEDIA_BYTES', 300 * 1024 * 1024);
  const timeoutMs = opts.timeoutMs ?? envMs('EXPORT_MEDIA_TIMEOUT_MS', 60000);
  if (/^\/api\/media\/mock-video\.mp4(?:[?#].*)?$/.test(cleanUrl)) {
    try { await fs.access(MOCK_MEDIA_PATH); } catch { throw new ExportError('not_found', 'Mock 视频素材不存在。'); }
    return MOCK_MEDIA_PATH;
  }
  if (cleanUrl.startsWith('data:')) {
    const { buffer, ext } = dataUrlToBuffer(cleanUrl, maxBytes);
    const target = path.join(workDir, `${name}${ext}`);
    await fs.writeFile(target, buffer);
    return target;
  }
  if (/^https?:\/\//i.test(cleanUrl)) {
    let response: Response;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new ExportError('timeout', '下载素材超时，请检查网络或素材地址。', true)), timeoutMs);
    timer.unref();
    const combined = opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
    try {
      response = await fetch(cleanUrl, { signal: combined, redirect: 'follow', headers: { 'user-agent': 'interactive-studio-exporter/1.0' } });
    } catch (err) {
      clearTimeout(timer);
      const abortedNow = killReasonMessage(opts.signal);
      if (abortedNow) throw abortedNow;
      if (controller.signal.aborted) throw new ExportError('timeout', '下载素材超时，请检查网络或素材地址。', true);
      const cause = err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err);
      throw new ExportError('unreachable', `素材不可达（${cleanUrl.slice(0, 120)}）：${cause}`, true);
    }
    try {
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new ExportError('unreachable', `素材请求失败（HTTP ${response.status}，${cleanUrl.slice(0, 120)}）。`, response.status >= 500 || response.status === 429);
      }
      if (!response.body) throw new ExportError('invalid_input', '素材响应为空。');
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body.cancel().catch(() => {});
        throw new ExportError('invalid_input', `素材超过大小上限（${Math.round(maxBytes / 1024 / 1024)}MB）。`);
      }
      const contentType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      const extMap: Record<string, string> = {
        'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/ogg': '.ogg', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
      };
      const target = path.join(workDir, `${name}${extMap[contentType] ?? '.bin'}`);
      let received = 0;
      const limiter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          received += chunk.length;
          if (received > maxBytes) cb(new ExportError('invalid_input', `素材超过大小上限（${Math.round(maxBytes / 1024 / 1024)}MB）。`));
          else cb(null, chunk);
        },
      });
      try {
        await pipeline(Readable.fromWeb(response.body as never), limiter, createWriteStream(target));
      } catch (err) {
        await fs.rm(target, { force: true }).catch(() => {});
        if (err instanceof ExportError) throw err;
        const abortedNow = killReasonMessage(opts.signal);
        if (abortedNow) throw abortedNow;
        if (controller.signal.aborted) throw new ExportError('timeout', '下载素材超时，请检查网络或素材地址。', true);
        throw new ExportError('unreachable', `下载素材中断：${err instanceof Error ? err.message : String(err)}`, true);
      }
      return target;
    } finally {
      clearTimeout(timer);
    }
  }
  if (/^blob:/.test(cleanUrl)) throw new ExportError('invalid_input', 'blob: 地址只在浏览器内有效，无法用于服务端导出；请改用可访问的 http(s)、data: 或 /api/media/ 地址。');
  throw new ExportError('invalid_input', `不支持的素材地址协议：${cleanUrl.slice(0, 80)}`);
}

/** 供启动时确认导出目录可写。 */
export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export function defaultWorkRoot(): string {
  return process.env.EXPORT_TMP_DIR?.trim() || path.join(os.tmpdir(), 'interactive-studio-exports');
}
export { fs };
