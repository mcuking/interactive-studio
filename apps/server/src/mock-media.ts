/** 离线 Mock 视频：随服务端仓库提交的真实 H.264/MP4 小样片，支持 HTTP Range 供浏览器 seek。 */
import { createReadStream, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FastifyReply } from 'fastify';

export const MOCK_VIDEO_URL = '/api/media/mock-video.mp4';
export const MOCK_VIDEO_DURATION_SEC = 8;
const MOCK_VIDEO_PATH = fileURLToPath(new URL('../assets/mock-video.mp4', import.meta.url));

export interface ByteRange {
  start: number;
  end: number;
}

/** 解析单段 bytes Range；返回 null 表示没有 Range 头，'invalid' 表示应回 416。 */
export function parseByteRange(header: string | undefined, size: number): ByteRange | null | 'invalid' {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2]) || size <= 0) return 'invalid';
  if (!match[1]) {
    if (match[2].length > 16) return 'invalid';
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  if (match[1].length > 16 || match[2].length > 16) return 'invalid';
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start >= size) return 'invalid';
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) return 'invalid';
  return { start, end: Math.min(requestedEnd, size - 1) };
}

/** GET/HEAD /api/media/mock-video.mp4 的完整响应（含 206 / 416）。 */
export function sendMockVideo(rangeHeader: string | undefined, reply: FastifyReply) {
  let size: number;
  try {
    size = statSync(MOCK_VIDEO_PATH).size;
  } catch {
    return reply.code(404).send({ ok: false as const, error: 'Mock 视频素材不存在' });
  }
  return sendMediaFile(MOCK_VIDEO_PATH, size, rangeHeader, reply, { cacheControl: 'public, max-age=3600' });
}

/** 发送已存在的本地媒体文件，支持单段 Range 与 HEAD（调用方负责读取大小/校验归属）。 */
export function sendMediaFile(filePath: string, size: number, rangeHeader: string | undefined, reply: FastifyReply, opts: { cacheControl?: string; filename?: string } = {}) {
  reply
    .header('Accept-Ranges', 'bytes')
    .header('Content-Type', 'video/mp4')
    .header('Cache-Control', opts.cacheControl ?? 'private, max-age=3600');
  if (opts.filename) {
    const ascii = opts.filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || 'export.mp4';
    reply.header('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(opts.filename)}`);
  }
  const range = parseByteRange(rangeHeader, size);
  if (range === 'invalid') {
    return reply
      .code(416)
      .header('Content-Range', `bytes */${size}`)
      .header('Content-Type', 'application/json; charset=utf-8')
      .send({ ok: false as const, error: '请求的字节范围无效' });
  }
  if (range) {
    return reply
      .code(206)
      .header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
      .header('Content-Length', String(range.end - range.start + 1))
      .send(createReadStream(filePath, { start: range.start, end: range.end }));
  }
  return reply.header('Content-Length', String(size)).send(createReadStream(filePath));
}
