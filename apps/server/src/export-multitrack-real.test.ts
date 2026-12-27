import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExportQuality, TimelineTrack } from '@interactive-studio/shared';
import { ffmpegPath } from './media.js';
import { renderTimeline } from './render.js';

// 这些回归测试直接调用真实 FFmpeg 渲染器并解码成片，不 mock 滤镜或混音。
const root = mkdtempSync(path.join(tmpdir(), 'interactive-studio-multitrack-real-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const quality: ExportQuality = { width: 320, height: 180, fps: 30, crf: 28, preset: 'ultrafast', audioBitrateKbps: 192 };
const asset = (name: string) => path.join(root, name);
const dataUrls = new Map<string, string>();

function ff(args: string[]): Buffer {
  const r = spawnSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`ffmpeg exit ${r.status}: ${r.stderr.toString()}`);
  return r.stdout;
}

function dataUrl(name: string): string {
  const cached = dataUrls.get(name);
  if (cached) return cached;
  const mime = name.endsWith('.wav') ? 'audio/wav' : 'video/mp4';
  const url = `data:${mime};base64,${readFileSync(asset(name)).toString('base64')}`;
  dataUrls.set(name, url);
  return url;
}

beforeAll(() => {
  ff(['-f', 'lavfi', '-i', 'color=c=0xff0000:s=320x180:r=30:d=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', asset('red.mp4')]);
  // 画中画素材自带一条 880Hz 音轨；渲染器应同时叠加画面与混入其声音。
  ff([
    '-f', 'lavfi', '-i', 'color=c=0x0000ff:s=320x180:r=30:d=1.2',
    '-f', 'lavfi', '-i', 'aevalsrc=0.8*sin(2*PI*880*t):s=48000:d=1.2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', asset('blue-tone.mp4'),
  ]);
  for (const [name, expression] of [['tone440.wav', '0.4*sin(2*PI*440*t)'], ['tone660.wav', '0.4*sin(2*PI*660*t)'], ['loud440.wav', '0.9*sin(2*PI*440*t)']] as const) {
    ff(['-f', 'lavfi', '-i', `aevalsrc=${expression}:s=48000:d=1.2`, '-c:a', 'pcm_s16le', asset(name)]);
  }
});

async function render(name: string, tracks: TimelineTrack[]) {
  const outputPath = asset(`${name}.mp4`);
  const artifacts = await renderTimeline({ tracks, outputPath, workDir: asset(`work-${name}`), quality });
  return { outputPath, artifacts };
}

/** 解码 AAC 成片的双声道 PCM；返回左声道样本，并保留声道数供总样本数校验。 */
function decodeAudio(file: string) {
  const pcm = ff(['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'f32le', '-ac', '2', '-ar', '48000', '-']);
  const left = new Float32Array(pcm.length / 8);
  for (let i = 0; i < left.length; i++) left[i] = pcm.readFloatLE(i * 8);
  return { left, decodedStereoFrames: pcm.length / 8 };
}

function rms(samples: Float32Array, startSec: number, endSec: number): number {
  const start = Math.max(0, Math.round(startSec * 48000));
  const end = Math.min(samples.length, Math.round(endSec * 48000));
  let sum = 0;
  for (let i = start; i < end; i++) sum += samples[i]! * samples[i]!;
  return Math.sqrt(sum / Math.max(1, end - start));
}

function maxAbs(samples: Float32Array, startSec: number, endSec: number): number {
  let peak = 0;
  for (let i = Math.round(startSec * 48000); i < Math.min(samples.length, Math.round(endSec * 48000)); i++) peak = Math.max(peak, Math.abs(samples[i]!));
  return peak;
}

/** 单频正弦在窗口内的幅度估计（2/N 投影），用于区分成片里实际存在哪些声源。 */
function toneAmplitude(samples: Float32Array, startSec: number, endSec: number, freq: number): number {
  const start = Math.round(startSec * 48000), end = Math.round(endSec * 48000);
  let cos = 0, sin = 0;
  for (let i = start; i < end; i++) {
    const phase = (2 * Math.PI * freq * i) / 48000;
    cos += samples[i]! * Math.cos(phase);
    sin += samples[i]! * Math.sin(phase);
  }
  return (2 * Math.sqrt(cos * cos + sin * sin)) / (end - start);
}

function mainRed(): TimelineTrack {
  return { id: 'main', kind: 'video', muted: false, clips: [{ id: 'red', sourceUrl: dataUrl('red.mp4'), in: 0, out: 3, volume: 1, transition: 'cut' }] };
}

function audioTrack(id: string, name: string, options: { out?: number; startSec?: number; volume?: number; fadeInSec?: number; fadeOutSec?: number } = {}): TimelineTrack {
  const { out = 0.8, startSec = 0, volume = 1, fadeInSec, fadeOutSec } = options;
  return {
    id, kind: 'audio', muted: false,
    clips: [{ id: `${id}-clip`, sourceUrl: dataUrl(name), in: 0, out, volume, startSec, ...(fadeInSec === undefined ? {} : { fadeInSec }), ...(fadeOutSec === undefined ? {} : { fadeOutSec }) }],
  };
}

describe('多轨真实渲染：声音定位、混音、限幅与画中画淡入淡出', () => {
  it('外挂音频按成片起点延后出声，并在主轨时长内补足头尾静音', async () => {
    const { outputPath, artifacts } = await render('delayed', [
      mainRed(),
      audioTrack('voice', 'tone440.wav', { out: 0.5, startSec: 0.8, volume: 0.8, fadeInSec: 0.05, fadeOutSec: 0.05 }),
    ]);
    expect(artifacts.probe.durationSec).toBeCloseTo(3, 2);
    expect(artifacts.probe.hasAudio).toBe(true);
    expect(artifacts.probe.hasVideo).toBe(true);
    const { left, decodedStereoFrames } = decodeAudio(outputPath);
    expect(decodedStereoFrames).toBeGreaterThanOrEqual(3 * 48000);
    expect(decodedStereoFrames).toBeLessThan(3 * 48000 + 2048);
    // 0.4 振幅单声道上混后每声道稳态 RMS = 0.4 × 0.8 / 2 = 0.16；窗口完全位于两段淡变之间的平台。
    expect(rms(left, 0.9, 1.2)).toBeGreaterThan(0.145);
    expect(rms(left, 0.9, 1.2)).toBeLessThan(0.175);
    expect(Math.abs(toneAmplitude(left, 0.9, 1.2, 440) - 0.226)).toBeLessThan(0.025);
    // 起点 0.8s 之前必须无抢先出声；0.5s 片段结束于 1.3s，其后直到 3s 都应是补出的静音。
    expect(rms(left, 0.02, 0.72)).toBeLessThan(0.004);
    expect(maxAbs(left, 0.02, 0.72)).toBeLessThan(0.012);
    expect(rms(left, 1.42, 2.95)).toBeLessThan(0.004);
    expect(maxAbs(left, 1.42, 2.95)).toBeLessThan(0.012);
  }, 120000);

  it('多路外挂音频按各自起点与音量相加而不被平均，成片窗口可区分 440Hz 与 660Hz 声源', async () => {
    const { outputPath, artifacts } = await render('mix', [
      mainRed(),
      audioTrack('a440', 'tone440.wav', { out: 0.8, startSec: 0.4, volume: 1 }),
      audioTrack('a660', 'tone660.wav', { out: 0.8, startSec: 0.9, volume: 1 }),
    ]);
    expect(artifacts.probe.durationSec).toBeCloseTo(3, 2);
    const { left, decodedStereoFrames } = decodeAudio(outputPath);
    expect(decodedStereoFrames).toBeGreaterThanOrEqual(3 * 48000);
    // 两个 0.4 振幅单声道上混后，每路每声道幅度约 0.2828、RMS 约 0.2；amix normalize=0 使两路交叠能量相加。
    const only440 = rms(left, 0.5, 0.72);
    expect(only440).toBeGreaterThan(0.18);
    expect(only440).toBeLessThan(0.22);
    expect(toneAmplitude(left, 0.5, 0.72, 440)).toBeGreaterThan(0.25);
    expect(toneAmplitude(left, 0.5, 0.72, 660)).toBeLessThan(0.02);

    const overlap = rms(left, 1.0, 1.18);
    expect(overlap).toBeGreaterThan(0.255);
    expect(overlap).toBeLessThan(0.31);
    expect(toneAmplitude(left, 1.0, 1.18, 440)).toBeGreaterThan(0.25);
    expect(toneAmplitude(left, 1.0, 1.18, 660)).toBeGreaterThan(0.25);

    expect(toneAmplitude(left, 1.35, 1.55, 440)).toBeLessThan(0.02);
    expect(toneAmplitude(left, 1.35, 1.55, 660)).toBeGreaterThan(0.25);
    expect(rms(left, 1.35, 1.55)).toBeGreaterThan(0.18);
    expect(rms(left, 1.35, 1.55)).toBeLessThan(0.22);

    expect(maxAbs(left, 0.02, 0.35)).toBeLessThan(0.012);
    expect(maxAbs(left, 1.82, 2.95)).toBeLessThan(0.012);
  }, 120000);

  it('同相双路高电平经过最终限幅而不削波溢出，且单路不会被错误归一化', async () => {
    const { outputPath } = await render('limited', [
      mainRed(),
      audioTrack('loud-a', 'loud440.wav', { out: 1, startSec: 0.5, volume: 1 }),
      audioTrack('loud-b', 'loud440.wav', { out: 1, startSec: 0.5, volume: 1 }),
    ]);
    const { left, decodedStereoFrames } = decodeAudio(outputPath);
    expect(decodedStereoFrames).toBeGreaterThanOrEqual(3 * 48000);
    // 限幅前每路每声道幅度约 0.636，两路相加峰值约 1.273；最终 alimiter=0.95 后稳态 RMS 应接近 0.95/√2≈0.672。
    // normalize=1 的混音会把 RMS 压回约 0.45，缺少限幅则约 0.9，因此这个窗口能区分两种错误实现。
    const limited = rms(left, 0.8, 1.3);
    expect(limited).toBeGreaterThan(0.64);
    expect(limited).toBeLessThan(0.7);
    const peak = maxAbs(left, 0.8, 1.3);
    expect(peak).toBeGreaterThan(0.9);
    expect(peak).toBeLessThan(1.03);
    expect(maxAbs(left, 0.02, 0.42)).toBeLessThan(0.012);
    expect(maxAbs(left, 1.56, 2.95)).toBeLessThan(0.012);
  }, 120000);

  it('叠加视频按布局与不透明度合成，其内嵌音轨同时延后、按音量衰减并在可见时长内淡入淡出', async () => {
    const pip: TimelineTrack = {
      id: 'pip', kind: 'video', muted: false,
      clips: [{
        id: 'pip-clip', sourceUrl: dataUrl('blue-tone.mp4'), in: 0, out: 1.2, startSec: 0.8, volume: 0.35,
        layout: { widthPct: 50, xPct: 25, yPct: 25, opacity: 0.5 }, fadeInSec: 0.2, fadeOutSec: 0.2,
      }],
    };
    const { outputPath, artifacts } = await render('pip', [mainRed(), pip]);
    expect(artifacts.probe.durationSec).toBeCloseTo(3, 2);
    expect(artifacts.probe.width).toBe(320);
    expect(artifacts.probe.height).toBe(180);
    const raw = ff(['-v', 'error', '-i', outputPath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    const frameSize = 320 * 180 * 3;
    expect(raw.length).toBe(90 * frameSize);
    const average = (frame: number, x0: number, y0: number, x1: number, y1: number) => {
      const sums = [0, 0, 0];
      let n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = frame * frameSize + (y * 320 + x) * 3;
        sums[0]! += raw[i]!; sums[1]! += raw[i + 1]!; sums[2]! += raw[i + 2]!;
        n++;
      }
      return sums.map(v => v / n) as [number, number, number];
    };
    // 0.6s 叠加未开始；1.4s 为完全不透明窗口（蓝 50% 叠在红上）；2.5s 已结束并回到纯红主轨。
    const before = average(18, 120, 70, 200, 110);
    expect(before[0]).toBeGreaterThan(220);
    expect(before[1]).toBeLessThan(20);
    expect(before[2]).toBeLessThan(20);
    const steady = average(42, 120, 70, 200, 110);
    expect(steady[0]).toBeGreaterThan(95);
    expect(steady[0]).toBeLessThan(160);
    expect(steady[1]).toBeLessThan(20);
    expect(steady[2]).toBeGreaterThan(95);
    expect(steady[2]).toBeLessThan(160);
    const outside = average(42, 10, 10, 60, 35);
    expect(outside[0]).toBeGreaterThan(220);
    expect(outside[1]).toBeLessThan(20);
    expect(outside[2]).toBeLessThan(20);
    const after = average(75, 120, 70, 200, 110);
    expect(after[0]).toBeGreaterThan(220);
    expect(after[1]).toBeLessThan(20);
    expect(after[2]).toBeLessThan(20);
    // 0.9s 处于 0.8–1.0s 淡入中，画面应比稳态更接近红色而非瞬间出现或立刻全量。
    const fading = average(27, 120, 70, 200, 110);
    expect(fading[0]).toBeGreaterThan(steady[0] + 25);
    expect(fading[0]).toBeLessThan(before[0] - 10);
    expect(fading[2]).toBeLessThan(steady[2] - 10);
    expect(fading[2]).toBeGreaterThan(steady[2] * 0.25);

    const { left, decodedStereoFrames } = decodeAudio(outputPath);
    expect(decodedStereoFrames).toBeGreaterThanOrEqual(3 * 48000);
    // 0.8 振幅内嵌音源 × 0.35 音量，单路稳态每声道 RMS≈0.14。线性淡入/淡出从 0.8s、1.8s 起各持续 0.2s。
    const steadyAudio = rms(left, 1.1, 1.7);
    expect(steadyAudio).toBeGreaterThan(0.13);
    expect(steadyAudio).toBeLessThan(0.15);
    const fadeIn = [rms(left, 0.83, 0.86), rms(left, 0.89, 0.92), rms(left, 0.95, 0.98)];
    expect(fadeIn[0]).toBeGreaterThan(0.02);
    expect(fadeIn[0]).toBeLessThan(steadyAudio * 0.4);
    expect(fadeIn[1]).toBeGreaterThan(fadeIn[0] * 1.8);
    expect(fadeIn[2]).toBeGreaterThan(fadeIn[1] * 1.35);
    expect(fadeIn[2]).toBeLessThan(steadyAudio * 0.9);
    const fadeOut = [rms(left, 1.83, 1.86), rms(left, 1.89, 1.92), rms(left, 1.95, 1.98)];
    expect(fadeOut[0]).toBeLessThan(steadyAudio * 0.9);
    expect(fadeOut[1]).toBeLessThan(fadeOut[0] * 0.75);
    expect(fadeOut[2]).toBeLessThan(fadeOut[1] * 0.55);
    expect(fadeOut[2]).toBeGreaterThan(0.015);
    expect(maxAbs(left, 0.02, 0.72)).toBeLessThan(0.012);
    expect(maxAbs(left, 2.04, 2.95)).toBeLessThan(0.012);
  }, 120000);
});
