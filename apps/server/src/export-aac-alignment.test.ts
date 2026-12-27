import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ffmpegPath } from './media.js';
import { concatSegments } from './render.js';
import { EXPORT_QUALITY_PRESETS } from '@interactive-studio/shared';

const root = mkdtempSync(path.join(tmpdir(), 'interactive-studio-aac-align-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function ff(args: string[]): Buffer {
  const r = spawnSync(ffmpegPath(), args, { maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`ffmpeg ${r.status}: ${r.stderr.toString()}`);
  return r.stdout;
}
function monoF32(file: string): Float32Array {
  const pcm = ff(['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'f32le', '-ac', '2', '-ar', '48000', '-']);
  const out = new Float32Array(pcm.length / 8);
  for (let i = 0; i < out.length; i++) out[i] = (pcm.readFloatLE(i * 8) + pcm.readFloatLE(i * 8 + 4)) / 2;
  return out;
}
/** 在目标附近找模板的最佳整数样本位置，并返回归一化相关值。 */
function locate(final: Float32Array, template: Float32Array, center: number): { pos: number; corr: number } {
  let bestPos = center, best = -1;
  const n = 4096;
  const squared = (start: number) => {
    let s = 0;
    for (let j = 0; j < n; j++) { const v = template[start + j]!; s += v * v; }
    return s;
  };
  const aa = squared(0);
  for (let p = Math.max(0, center - 2500); p <= center + 5000 && p + n <= final.length; p++) {
    let ab = 0, bb = 0;
    for (let j = 0; j < n; j++) {
      const b = final[p + j]!;
      ab += template[j]! * b;
      bb += b * b;
    }
    const corr = ab / Math.sqrt(aa * bb);
    if (corr > best) { best = corr; bestPos = p; }
  }
  return { pos: bestPos, corr: best };
}

describe('项目合并的 AAC 逐场同步', () => {
  it('裁掉中间段末帧补齐后，各场响标相对计划场界无累计漂移', { timeout: 120_000 }, async () => {
    const work = path.join(root, 'work');
    const segments = path.join(root, 'segments');
    mkdirSync(segments, { recursive: true });
    const durations = [1.0, 0.81, 0.97, 1.1];
    const freqs = [440, 660, 880, 1320];
    const paths: string[] = [];
    for (let i = 0; i < durations.length; i++) {
      // 独立编码的真实 H.264/AAC 段；每段以可区分频率的持续音作为响标。
      const out = path.join(segments, `s${i}.mp4`);
      ff(['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x${['204060', '602040', '406020', '604860'][i]}:s=160x90:r=30:d=${durations[i]}`,
        '-f', 'lavfi', '-i', `sine=frequency=${freqs[i]}:sample_rate=48000:duration=${durations[i]}`,
        '-af', 'aeval=val(0)|val(0)', '-t', String(durations[i]), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', out]);
      paths.push(out);
    }
    const templates = paths.map(monoF32);
    // 中间编码的尾部样本不是交付内容：实际解码长度向上取整到 1024 样本 AAC 帧。
    for (let i = 0; i < durations.length; i++) expect(templates[i]!.length).toBe(Math.ceil(Math.round(durations[i]! * 48000) / 1024) * 1024);

    const result = await concatSegments(paths, path.join(root, 'final.mp4'), work, durations.reduce((a, b) => a + b, 0), {
      quality: EXPORT_QUALITY_PRESETS['540p'], segmentDurations: durations,
    });
    expect(result.probe.hasVideo && result.probe.hasAudio).toBe(true);
    const actual = monoF32(path.join(root, 'final.mp4'));
    let plannedPrefix = 0;
    const found: { pos: number; corr: number }[] = [];
    for (let i = 0; i < durations.length; i++) {
      const m = locate(actual, templates[i]!, plannedPrefix);
      expect(m.corr, `响标 ${i} 相关`).toBeGreaterThan(0.8);
      found.push(m);
      plannedPrefix += Math.round(durations[i]! * 48000);
    }
    // 最终 AAC 重编码可有统一的常数延迟；关键是不随场号增加。旧拼接在第 2/3/4 场
    // 会分别多出约 128/160/704 样本（约为 2.7/3.3/14.7 ms）。
    const offsets = found.map(m => m.pos - found[0]!.pos);
    const expected = [0, 48000, 86880, 133440];
    for (let i = 0; i < expected.length; i++) {
      expect(Math.abs(offsets[i]! - expected[i]!), `场 ${i + 1} 相对首场偏移 ${offsets[i]}，应接近 ${expected[i]}`).toBeLessThanOrEqual(32);
    }
    expect(actual.length).toBeGreaterThanOrEqual(durations.reduce((a, b) => a + b, 0) * 48000);
    expect(actual.length).toBeLessThan(durations.reduce((a, b) => a + b, 0) * 48000 + 4096);
  });
});
