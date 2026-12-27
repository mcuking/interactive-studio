import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ffmpegPath, probeMediaFile } from './media.js';

describe('静态图片的真实探测分类', () => {
  let dir = '';
  let png = '';
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'is-still-probe-'));
    png = path.join(dir, 'still.png');
    const generated = spawnSync(ffmpegPath(), ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x22c55e:s=32x18', '-frames:v', '1', '-update', '1', png], { encoding: 'utf8', timeout: 20000 });
    if (generated.status !== 0) throw new Error(`无法生成本地 PNG 测试样本：${generated.stderr}`);
  });
  afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  it('即使 URL 已脱敏为 data:inline，仍按真实 PNG 流判为无持续时长的 image', async () => {
    const info = await probeMediaFile(png, { url: 'data:inline' });
    expect(info).toMatchObject({ ok: true, kind: 'image', durationSec: null, hasVideo: true, hasAudio: false, videoCodec: 'png', width: 32, height: 18 });
  });
});
