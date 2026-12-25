import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerRoutes } from './routes.js';
import { parseByteRange, MOCK_VIDEO_URL } from './mock-media.js';

const assetPath = fileURLToPath(new URL('../assets/mock-video.mp4', import.meta.url));
const size = statSync(assetPath).size;
const full = readFileSync(assetPath);

describe('parseByteRange', () => {
  it('无 Range 返回 null', () => {
    expect(parseByteRange(undefined, size)).toBeNull();
    expect(parseByteRange('', size)).toBeNull();
  });
  it.each([
    ['bytes=0-99', { start: 0, end: 99 }],
    ['bytes=100-', { start: 100, end: size - 1 }],
    ['bytes=-100', { start: size - 100, end: size - 1 }],
    ['bytes=-999999999', { start: 0, end: size - 1 }],
    ['bytes=0-999999999', { start: 0, end: size - 1 }],
    [`bytes=${size - 1}-${size - 1}`, { start: size - 1, end: size - 1 }],
    [`  bytes=0-${size - 1}  `, { start: 0, end: size - 1 }],
  ])('合法单段 %s', (header, expected) => {
    expect(parseByteRange(header, size)).toEqual(expected);
  });
  it.each([
    'bytes=-', 'bytes=--1', 'bytes=abc-def', 'bytes=0-1,2-3', 'bytes=0-1,', 'items=0-1',
    'bytes=0', `bytes=${size}-`, `bytes=${size}-${size + 1}`, 'bytes=10-9', 'bytes=-0',
    'bytes=99999999999999999-', 'bytes=-99999999999999999', 'bytes=0-99999999999999999',
    'bytes=1.5-2', 'bytes= 1-2',
  ])('非法或不支持的多段 %s → invalid', header => {
    expect(parseByteRange(header, size)).toBe('invalid');
  });
  it('空文件任何 Range 都无效', () => {
    expect(parseByteRange('bytes=0-0', 0)).toBe('invalid');
    expect(parseByteRange(undefined, 0)).toBeNull();
  });
});

describe('离线 Mock 视频 HTTP 媒体服务', () => {
  let app: ReturnType<typeof Fastify>;
  beforeAll(async () => {
    app = Fastify();
    registerRoutes(app);
    await app.ready();
  });
  afterAll(async () => { await app.close(); });

  it('素材是真实非空 MP4，带 ftyp box', () => {
    expect(size).toBeGreaterThan(100_000);
    expect(full.subarray(4, 8).toString('ascii')).toBe('ftyp');
    expect(full.subarray(8, 12).toString('ascii')).toMatch(/^(isom|iso2|mp41|mp42|avc1)$/);
  });

  it('GET 无 Range：200 + 全量、可缓存、支持 Range', async () => {
    const res = await app.inject({ method: 'GET', url: MOCK_VIDEO_URL });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('video/mp4');
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['content-length']).toBe(String(size));
    expect(res.headers['cache-control']).toBe('public, max-age=3600');
    expect(res.headers['content-range']).toBeUndefined();
    expect(res.rawPayload.length).toBe(size);
    expect(res.rawPayload.equals(full)).toBe(true);
  });

  it.each([
    ['bytes=0-99', 0, 99],
    ['bytes=100-209', 100, 209],
    [`bytes=${size - 10}-`, size - 10, size - 1],
    ['bytes=-16', size - 16, size - 1],
    ['bytes=0-999999999', 0, size - 1],
  ])('GET %s → 206 且内容为对应字节', async (range, start, end) => {
    const res = await app.inject({ method: 'GET', url: MOCK_VIDEO_URL, headers: { range } });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-type']).toBe('video/mp4');
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['content-range']).toBe(`bytes ${start}-${end}/${size}`);
    expect(res.headers['content-length']).toBe(String(end - start + 1));
    expect(res.rawPayload.length).toBe(end - start + 1);
    expect(res.rawPayload.equals(full.subarray(start, end + 1))).toBe(true);
  });

  it.each(['bytes=999999999-', 'bytes=20-10', 'bytes=-0', 'bytes=0-1,2-3', 'items=0-1'])('非法 Range %s → 416', async range => {
    const res = await app.inject({ method: 'GET', url: MOCK_VIDEO_URL, headers: { range } });
    expect(res.statusCode).toBe(416);
    expect(res.headers['content-range']).toBe(`bytes */${size}`);
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.json()).toEqual({ ok: false, error: '请求的字节范围无效' });
    expect(res.rawPayload.length).toBeLessThan(1000);
  });

  it('HEAD：200 与总长度，不发送正文；带 Range 时 206 只报告选中区间', async () => {
    const head = await app.inject({ method: 'HEAD', url: MOCK_VIDEO_URL });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-type']).toBe('video/mp4');
    expect(head.headers['accept-ranges']).toBe('bytes');
    expect(head.headers['content-length']).toBe(String(size));
    expect(head.rawPayload.length).toBe(0);
    const partial = await app.inject({ method: 'HEAD', url: MOCK_VIDEO_URL, headers: { range: 'bytes=0-99' } });
    expect(partial.statusCode).toBe(206);
    expect(partial.headers['content-range']).toBe(`bytes 0-99/${size}`);
    expect(partial.rawPayload.length).toBe(0);
  });

  it('只暴露 Mock 媒体路径，不存在的路由保持 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/media/../mock-media.ts' });
    expect(res.statusCode).toBe(404);
  });

});
