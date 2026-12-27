/**
 * 真实成片渲染器（FFmpeg）：主视频轨切/淡/叠化、外挂音频混音、多视频/图片画中画、
 * ASS 字幕烧录、AAC 补静音、H.264/AAC MP4 封装与 -progress 进度。
 * 所有时间点均来自 EDL；素材时长/可解码性由 ffprobe 实际探测。
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ExportQuality, OverlayLayout, SubtitleStyle, TimelineClip, TimelineTrack } from '@interactive-studio/shared';
import { buildTimelinePlan } from '@interactive-studio/shared';
import { ExportError, killReasonMessage } from './export-errors.js';
import { ffmpegPath, ffprobePath, materializeMedia, probeMediaFile, runCapture, type ProcessResult } from './media.js';

export interface RenderProgress { stage: 'rendering' | 'verifying'; fraction: number }

/**
 * 把共享时间轴的转场枚举映射到 ffmpeg-static 的 xfade 选项。
 * 该二进制不识别 pushleft/pushright；slideleft/slideright 会同时平移出、入场画面，
 * 与“推移”的视觉语义一致，因此作为 push 的兼容映射（不能把不存在的选项交给 FFmpeg）。
 */
export function xfadeEffectFor(transition: string): string {
  switch (transition) {
    case 'wipe-left': return 'wipeleft';
    case 'wipe-right': return 'wiperight';
    case 'slide-left':
    case 'push-left': return 'slideleft';
    case 'slide-right':
    case 'push-right': return 'slideright';
    case 'dissolve': return 'fade';
    default: return 'fade';
  }
}
export interface RenderOptions {
  tracks: TimelineTrack[];
  outputPath: string;
  workDir: string;
  quality: ExportQuality;
  onProgress?: (progress: RenderProgress) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface RenderArtifacts { probe: Awaited<ReturnType<typeof probeMediaFile>>; sizeBytes: number }

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
function mediaDurationError(label: string, needed: number, available: number | null): void {
  if (available === null) throw new ExportError('invalid_input', `${label}无法确定素材时长，不能安全校验入出点。`);
  if (needed > available + 0.05) {
    throw new ExportError('invalid_input', `${label}的出点超出素材真实时长（素材 ${available.toFixed(2)} 秒，需要到 ${needed.toFixed(2)} 秒）。`);
  }
}
function envMs(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function defaultFont(): string {
  if (process.env.EXPORT_SUBTITLE_FONT?.trim()) return process.env.EXPORT_SUBTITLE_FONT.trim();
  if (process.platform === 'darwin') return 'PingFang SC';
  if (process.platform === 'win32') return 'Microsoft YaHei';
  return 'Noto Sans CJK SC';
}
function assTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const cc = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cc).padStart(2, '0')}`;
}
function assColor(hex: string): string {
  const h = hex.replace('#', '').toUpperCase();
  return `&H${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`;
}
function escapeAssText(text: string): string {
  // ASS/Libass consumes backslash sequences inside text as well as override blocks.
  // A doubled backslash is NOT an escape in Libass (\\N still breaks the line), so a
  // zero-width space separates every author-supplied backslash from the next glyph.
  // Braces are escaped separately so text cannot open {...} tags. Only the line
  // separators inserted by this function are real ASS controls.
  return text.replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/\\/g, '\\\u200B').replace(/{/g, '\\{').replace(/}/g, '\\}')).join('\\N');
}
/** 生成 ASS 字幕文件（PlayRes = 成片画布；字幕样式以 720p 基准等比缩放）。 */
export async function writeAssSubtitle(filePath: string, tracks: TimelineTrack[], width: number, height: number, duration: number): Promise<boolean> {
  const events: string[] = [];
  const scale = height / 720;
  const margin = Math.max(8, Math.round(height * 0.06));
  for (const track of tracks) {
    if (track.kind !== 'subtitle' || track.muted) continue;
    for (const clip of track.clips) {
      const text = typeof clip.text === 'string' ? clip.text.trim() : '';
      if (!text) continue;
      const start = clip.startSec ?? 0;
      const end = Math.min(duration, start + (clip.out - clip.in));
      if (end <= start) continue;
      const st: SubtitleStyle = clip.style ?? {};
      const font = st.fontFamily ?? defaultFont();
      const fontSize = Math.round((st.fontSize ?? 44) * scale);
      const color = assColor(st.color ?? '#FFFFFF');
      const outlineColor = assColor(st.outlineColor ?? '#000000');
      const outline = ((st.outlineWidth ?? 3) * scale).toFixed(2);
      const pos = st.position ?? 'bottom';
      const align = st.align ?? 'center';
      const an = (pos === 'top' ? 7 : pos === 'middle' ? 4 : 1) + (align === 'left' ? 0 : align === 'center' ? 1 : 2);
      const tags = `{\\fn${font}\\fs${fontSize}\\c${color}\\3c${outlineColor}\\bord${outline}\\b${st.bold ? 1 : 0}\\i${st.italic ? 1 : 0}\\an${an}}`;
      events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${tags}${escapeAssText(text)}`);
    }
  }
  if (!events.length) return false;
  const ass = [
    '[Script Info]', 'ScriptType: v4.00+', 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', `PlayResX: ${width}`, `PlayResY: ${height}`, '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${defaultFont()},${Math.round(44 * scale)},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,0,2,${margin},${margin},${margin},1`, '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', ...events, '',
  ].join('\n');
  await fs.writeFile(filePath, ass, 'utf8');
  return true;
}

export function overlayGeometry(W: number, H: number, layout: OverlayLayout | undefined, isImage: boolean): { w: number; h: number; x: number; y: number; opacity: number } {
  const defaults = isImage ? { widthPct: 100, xPct: 0, yPct: 0, opacity: 1 } : { widthPct: 32, xPct: 66, yPct: 66, opacity: 1 };
  const merged = { ...defaults, ...(layout ?? {}) };
  const rawW = W * merged.widthPct / 100;
  const w = Math.max(2, Math.min(W, Math.round(rawW / 2) * 2));
  const h = Math.max(2, Math.min(H, Math.round((rawW * H / W) / 2) * 2));
  const x = Math.max(0, Math.min(W - w, Math.round(W * merged.xPct / 100)));
  const y = Math.max(0, Math.min(H - h, Math.round(H * merged.yPct / 100)));
  return { w, h, x, y, opacity: merged.opacity };
}

interface SpawnResult { result: ProcessResult; outTimeSec: number }
function spawnFfmpegProgress(command: string, args: string[], cwd: string, durationSec: number, onProgress: ((p: RenderProgress) => void) | undefined, signal?: AbortSignal, timeoutMs = 900000): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const aborted = killReasonMessage(signal);
    if (aborted) { reject(aborted); return; }
    let child;
    try { child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (err) { reject(new ExportError('ffmpeg_missing', `无法启动 FFmpeg：${err instanceof Error ? err.message : String(err)}`)); return; }
    let stdoutBuf = '';
    let stderr = '';
    let outTimeSec = 0;
    let killedBy: ExportError | null = null;
    let settled = false;
    let killTimer: NodeJS.Timeout | null = null;
    let lastReport = 0;
    const cleanup = () => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
    };
    const settle = (fn: () => void) => { if (settled) return; settled = true; cleanup(); fn(); };
    const finishKill = (err: ExportError) => {
      if (killedBy) return;
      killedBy = err;
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 2000);
      killTimer.unref();
    };
    const timer = setTimeout(() => finishKill(new ExportError('timeout', '成片渲染超时，任务已终止；可稍后重试或降低输出规格。', true)), timeoutMs);
    timer.unref();
    const onAbort = () => finishKill(killReasonMessage(signal) ?? new ExportError('cancelled', '导出任务已取消。'));
    signal?.addEventListener('abort', onAbort, { once: true });
    const consumeLine = (line: string) => {
      const eq = line.indexOf('=');
      if (eq < 0) return;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      const us = Number(val);
      if ((key === 'out_time_us' || key === 'out_time_ms') && Number.isFinite(us) && us >= 0) {
        outTimeSec = Math.max(outTimeSec, us / 1_000_000);
      } else if (key === 'out_time') {
        const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(val);
        if (m) outTimeSec = Math.max(outTimeSec, Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
      } else if (key === 'progress') {
        const now = Date.now();
        if (now - lastReport >= 180 || val === 'end') {
          lastReport = now;
          onProgress?.({ stage: 'rendering', fraction: durationSec > 0 ? Math.max(0, Math.min(1, outTimeSec / durationSec)) : 0 });
        }
      }
    };
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() ?? '';
      lines.forEach(consumeLine);
    });
    child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-12000); });
    child.on('error', (err: NodeJS.ErrnoException) => {
      settle(() => reject(new ExportError('ffmpeg_missing', err.code === 'ENOENT' ? '未找到 FFmpeg 可执行文件，请检查 FFMPEG_PATH。' : `无法启动 FFmpeg：${err.message}`)));
    });
    child.on('close', (code) => {
      settle(() => {
        if (killedBy) { reject(killedBy); return; }
        resolve({ result: { stdout: stdoutBuf, stderr, code }, outTimeSec });
      });
    });
  });

}

function classifyFfmpegFailure(stderr: string): ExportError {
  const tail = stderr.trim().split('\n').slice(-4).join(' ').slice(-700);
  if (/No such file or directory|Error opening input|Invalid argument|Option .* not found/i.test(tail)) {
    return new ExportError('invalid_input', `FFmpeg 无法处理素材或参数：${tail}`);
  }
  if (/Unknown encoder|Decoder .* not found|unsupported codec|Invalid data found|Error while decoding|Error initializing output stream|Could not open encoder/i.test(tail)) {
    return new ExportError('unsupported_media', `素材编码不受当前 FFmpeg 支持或已损坏：${tail}`);
  }
  return new ExportError('render_failed', `FFmpeg 合成失败：${tail || '未知错误'}`, true);
}

export async function verifyOutput(filePath: string, expectedDuration: number, opts: { signal?: AbortSignal }): Promise<RenderArtifacts> {
  const probe = await probeMediaFile(filePath, { signal: opts.signal, timeoutMs: 30000 });
  if (!probe.hasVideo || !probe.hasAudio) {
    throw new ExportError('render_failed', `成片校验失败：缺少${probe.hasVideo ? '音频' : '视频'}流。`, true);
  }
  if (!probe.durationSec || probe.durationSec <= 0) throw new ExportError('render_failed', '成片校验失败：时长无效。', true);
  if (Math.abs(probe.durationSec - expectedDuration) > 0.5) {
    throw new ExportError('render_failed', `成片校验失败：实际时长 ${probe.durationSec.toFixed(2)}s 与时间轴 ${expectedDuration.toFixed(2)}s 不一致。`, true);
  }
  const stat = await fs.stat(filePath);
  if (!stat.size) throw new ExportError('render_failed', '成片校验失败：输出文件为空。', true);
  return { probe, sizeBytes: stat.size };
}

/** 渲染单条时间轴为 H.264/AAC MP4，校验视频/音频流与时长后原子落盘。 */
export async function renderTimeline(opts: RenderOptions): Promise<RenderArtifacts> {
  const { tracks, quality: q, workDir, outputPath } = opts;
  const plan = buildTimelinePlan({ tracks });
  if (!plan.clips.length) throw new ExportError('invalid_timeline', '时间轴没有可导出的主视频片段。');
  if (plan.duration <= 0) throw new ExportError('invalid_timeline', '时间轴时长无效。');
  const D = round6(plan.duration);
  const W = q.width, H = q.height, FPS = q.fps;
  const checkAbort = () => { const e = killReasonMessage(opts.signal); if (e) throw e; };
  opts.onProgress?.({ stage: 'rendering', fraction: 0 });
  // 调用方可能只传入尚不存在的临时工作目录；物化素材与滤镜脚本都依赖它。
  await fs.mkdir(workDir, { recursive: true });
  const outputDir = path.dirname(outputPath);
  await fs.mkdir(outputDir, { recursive: true });
  const inputArgs: string[] = [];
  let inputCount = 0;
  const addInput = (pre: string[], filePath: string): number => {
    const idx = inputCount++;
    inputArgs.push(...pre, '-i', filePath);
    return idx;
  };
  const fileCache = new Map<string, string>();
  const probeCache = new Map<string, Awaited<ReturnType<typeof probeMediaFile>>>();
  let mediaCounter = 0;
  const prepare = async (url: string, label: string) => {
    checkAbort();
    let filePath = fileCache.get(url);
    if (!filePath) {
      try { filePath = await materializeMedia(url, workDir, `media-${mediaCounter++}`, { signal: opts.signal }); }
      catch (err) {
        if (err instanceof ExportError) throw new ExportError(err.code, `${label}：${err.message}`, err.retryable);
        throw err;
      }
      fileCache.set(url, filePath);
    }
    let probe = probeCache.get(url);
    if (!probe) {
      probe = await probeMediaFile(filePath, { signal: opts.signal, url });
      probeCache.set(url, probe);
    }
    return { filePath, probe };
  };

  const filters: string[] = [];
  const audioLabels: string[] = [];
  const primaryTrack = tracks.find(t => t.kind === 'video');
  const primaryId = primaryTrack?.id;
  // 1) 主视频轨：真实裁剪/缩放/帧率统一/转场（cut concat、fade 黑场包络、重叠转场 xfade）。
  const primaryInfo = [] as Array<{ idx: number; probe: Awaited<ReturnType<typeof probeMediaFile>>; clip: typeof plan.clips[number] }>;
  for (let i = 0; i < plan.clips.length; i++) {
    const clip = plan.clips[i]!;
    const label = `主视频轨第 ${i + 1} 段`;
    const { filePath, probe } = await prepare(clip.sourceUrl, label);
    if (!probe.hasVideo) throw new ExportError('invalid_input', `${label}的素材没有视频流（${clip.sourceUrl.slice(0, 100)}）。`);
    if (clip.in < 0 || clip.in >= (probe.durationSec ?? 0) - 0.001) throw new ExportError('invalid_input', `${label}的入点 ${clip.in}s 超出素材时长 ${probe.durationSec?.toFixed(2) ?? '未知'}s。`);
    mediaDurationError(label, clip.out, probe.durationSec);
    const idx = addInput(['-ss', String(clip.in), '-t', String(round6(clip.duration))], filePath);
    primaryInfo.push({ idx, probe, clip });
  }
  let baseVideo: string;
  if (plan.muted) {
    filters.push(`color=c=black:s=${W}x${H}:r=${FPS}:d=${D},format=yuv420p,setsar=1[vbase]`);
    baseVideo = '[vbase]';
  } else {
    const segLabels: string[] = [];
    for (let i = 0; i < primaryInfo.length; i++) {
      const { idx, clip } = primaryInfo[i]!;
      const dur = clip.duration;
      const steps = [
        `[${idx}:v:0]trim=start=0:duration=${round6(dur)}`,
        'setpts=PTS-STARTPTS', `fps=${FPS}`,
        `scale=${W}:${H}:force_original_aspect_ratio=decrease`,
        `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`, 'setsar=1', 'format=yuv420p', `settb=1/${FPS}`,
      ];
      if (clip.fadeIn > 0.001) steps.push(`fade=t=in:st=0:d=${round6(Math.min(clip.fadeIn, dur / 2))}`);
      if (clip.fadeOut > 0.001) steps.push(`fade=t=out:st=${round6(Math.max(0, dur - clip.fadeOut))}:d=${round6(Math.min(clip.fadeOut, dur / 2))}`);
      const outLabel = `vp${i}`;
      filters.push(`${steps.join(',')}[${outLabel}]`);
      segLabels.push(outLabel);
    }
    let current = segLabels[0]!;
    for (let i = 1; i < segLabels.length; i++) {
      const clip = plan.clips[i]!;
      let next: string;
      if (clip.dissolveIn > 0.001) {
        next = `vx${i}`;
        const offset = round6(clip.timelineStart);
        filters.push(`[${current}][${segLabels[i]!}]xfade=transition=${xfadeEffectFor(clip.transition)}:duration=${round6(clip.dissolveIn)}:offset=${offset}[${next}]`);
      } else {
        next = `vc${i}`;
        filters.push(`[${current}][${segLabels[i]!}]concat=n=2:v=1:a=0[${next}]`);
      }
      current = next;
    }
    baseVideo = `[${current}]`;
  }
  // 主轨音频：每段独立裁剪/增益/淡入淡出，再按成片时间放置；无音轨的输入自动留静音。
  if (!plan.muted) {
    for (let i = 0; i < primaryInfo.length; i++) {
      const { idx, probe, clip } = primaryInfo[i]!;
      if (!probe.hasAudio || clip.volume <= 0) continue;
      const dur = clip.duration;
      const steps = [
        `[${idx}:a:0]atrim=start=0:duration=${round6(dur)}`, 'asetpts=PTS-STARTPTS',
        'aresample=48000', 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo',
        `volume=${clip.volume}`,
      ];
      if (clip.fadeIn > 0.001) steps.push(`afade=t=in:st=0:d=${round6(Math.min(clip.fadeIn, dur / 2))}`);
      if (clip.dissolveIn > 0.001) steps.push(`afade=t=in:st=0:d=${round6(Math.min(clip.dissolveIn, dur / 2))}`);
      if (clip.fadeOut > 0.001) steps.push(`afade=t=out:st=${round6(Math.max(0, dur - clip.fadeOut))}:d=${round6(Math.min(clip.fadeOut, dur / 2))}`);
      if (clip.dissolveOut > 0.001) steps.push(`afade=t=out:st=${round6(Math.max(0, dur - clip.dissolveOut))}:d=${round6(Math.min(clip.dissolveOut, dur / 2))}`);
      const delay = Math.round(clip.timelineStart * 1000);
      steps.push(`adelay=${delay}:all=1`);
      const outLabel = `ap${i}`;
      filters.push(`${steps.join(',')}[${outLabel}]`);
      audioLabels.push(outLabel);
    }
  }
  // 2) 非主轨：外挂音频混音、图片/额外视频轨道叠加、字幕烧录。
  const overlayOps: Array<{ label: string; x: number; y: number; start: number; end: number }> = [];
  const fadeAudioSteps = (steps: string[], clip: TimelineClip, dur: number) => {
    const fi = Math.min(clip.fadeInSec ?? 0, dur / 2);
    const fo = Math.min(clip.fadeOutSec ?? 0, dur / 2);
    if (fi > 0.001) steps.push(`afade=t=in:st=0:d=${round6(fi)}`);
    if (fo > 0.001) steps.push(`afade=t=out:st=${round6(Math.max(0, dur - fo))}:d=${round6(fo)}`);
  };
  let overlaySeq = 0;
  for (const track of tracks) {
    if (track.id === primaryId && track.kind === 'video') continue;
    if (track.kind === 'interaction') continue;
    if (track.muted) continue;
    const trackName = track.name ?? ({ audio: '音频轨', image: '图片轨', video: '叠加视频轨', subtitle: '字幕轨' }[track.kind] ?? '轨道');
    for (let ci = 0; ci < track.clips.length; ci++) {
      const clip = track.clips[ci]!;
      const label = `${trackName}第 ${ci + 1} 段`;
      checkAbort();
      if (track.kind === 'subtitle') continue; // 字幕在 ASS 阶段统一生成
      const start = clip.startSec ?? 0;
      const dur = round6(clip.out - clip.in);
      if (dur <= 0) continue;
      if (track.kind === 'image') {
        const { filePath, probe } = await prepare(clip.sourceUrl, label);
        if (!probe.hasVideo) throw new ExportError('invalid_input', `${label}的素材不是可解码的图片/视频。`);
        if (start >= D) continue;
        if (probe.durationSec === null) {
          if (clip.in > 0.001) throw new ExportError('invalid_input', `${label}是静态图片，入点必须为 0（没有可裁剪的时长）。`);
        } else {
          if (clip.in < 0 || clip.in >= probe.durationSec - 0.001) throw new ExportError('invalid_input', `${label}的入点 ${clip.in}s 超出素材时长 ${probe.durationSec.toFixed(2)}s。`);
          mediaDurationError(label, clip.out, probe.durationSec);
        }
        const shown = round6(Math.min(dur, D - start));
        const animated = probe.kind !== 'image' && probe.durationSec !== null;
        const idx = animated
          ? addInput(['-ss', String(clip.in), '-t', String(shown)], filePath)
          : addInput(['-loop', '1', '-framerate', String(FPS), '-t', String(shown)], filePath);
        const geo = overlayGeometry(W, H, clip.layout, true);
        const steps = [
          `[${idx}:v:0]trim=start=0:duration=${shown}`, 'setpts=PTS-STARTPTS', `fps=${FPS}`,
          `scale=${geo.w}:${geo.h}:force_original_aspect_ratio=decrease:force_divisible_by=2`, 'format=rgba',
          `pad=${geo.w}:${geo.h}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
          `colorchannelmixer=aa=${geo.opacity}`,
        ];
        const fi = Math.min(clip.fadeInSec ?? 0, shown / 2);
        const fo = Math.min(clip.fadeOutSec ?? 0, shown / 2);
        if (fi > 0.001) steps.push(`fade=t=in:st=0:d=${round6(fi)}:alpha=1`);
        if (fo > 0.001) steps.push(`fade=t=out:st=${round6(Math.max(0, shown - fo))}:d=${round6(fo)}:alpha=1`);
        steps.push(`setpts=PTS-STARTPTS+${round6(start)}/TB`);
        const outLabel = `ov${overlaySeq++}`;
        filters.push(`${steps.join(',')}[${outLabel}]`);
        overlayOps.push({ label: outLabel, x: geo.x, y: geo.y, start, end: start + shown });
      } else if (track.kind === 'video') {
        const { filePath, probe } = await prepare(clip.sourceUrl, label);
        if (!probe.hasVideo) throw new ExportError('invalid_input', `${label}的素材没有视频流。`);
        if (clip.in < 0 || clip.in >= (probe.durationSec ?? 0) - 0.001) throw new ExportError('invalid_input', `${label}的入点 ${clip.in}s 超出素材时长 ${probe.durationSec?.toFixed(2) ?? '未知'}s。`);
        mediaDurationError(label, clip.out, probe.durationSec);
        if (start >= D) continue;
        const shown = round6(Math.min(dur, D - start));
        const idx = addInput(['-ss', String(clip.in), '-t', String(round6(dur))], filePath);
        const geo = overlayGeometry(W, H, clip.layout, false);
        const steps = [
          `[${idx}:v:0]trim=start=0:duration=${shown}`, 'setpts=PTS-STARTPTS', `fps=${FPS}`,
          `scale=${geo.w}:${geo.h}:force_original_aspect_ratio=decrease:force_divisible_by=2`, 'format=rgba',
          `pad=${geo.w}:${geo.h}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
          `colorchannelmixer=aa=${geo.opacity}`, `setsar=1`,
        ];
        const fi = Math.min(clip.fadeInSec ?? 0, shown / 2);
        const fo = Math.min(clip.fadeOutSec ?? 0, shown / 2);
        if (fi > 0.001) steps.push(`fade=t=in:st=0:d=${round6(fi)}:alpha=1`);
        if (fo > 0.001) steps.push(`fade=t=out:st=${round6(Math.max(0, shown - fo))}:d=${round6(fo)}:alpha=1`);
        steps.push(`setpts=PTS-STARTPTS+${round6(start)}/TB`);
        const outLabel = `ov${overlaySeq++}`;
        filters.push(`${steps.join(',')}[${outLabel}]`);
        overlayOps.push({ label: outLabel, x: geo.x, y: geo.y, start, end: start + shown });
        if (probe.hasAudio && clip.volume > 0) {
          const asteps = [
            `[${idx}:a:0]atrim=start=0:duration=${shown}`, 'asetpts=PTS-STARTPTS',
            'aresample=48000', 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo', `volume=${clip.volume}`,
          ];
          fadeAudioSteps(asteps, clip, shown);
          asteps.push(`adelay=${Math.round(start * 1000)}:all=1`);
          const aLabel = `av${overlaySeq++}`;
          filters.push(`${asteps.join(',')}[${aLabel}]`);
          audioLabels.push(aLabel);
        }
      } else if (track.kind === 'audio') {
        const { filePath, probe } = await prepare(clip.sourceUrl, label);
        if (!probe.hasAudio) throw new ExportError('invalid_input', `${label}的素材没有音频流，无法混入成片。`);
        mediaDurationError(label, clip.out, probe.durationSec);
        if (clip.in < 0 || clip.in >= (probe.durationSec ?? 0) - 0.001) throw new ExportError('invalid_input', `${label}的入点 ${clip.in}s 超出素材时长 ${probe.durationSec?.toFixed(2) ?? '未知'}s。`);
        if (start >= D || clip.volume <= 0) continue;
        const idx = addInput(['-ss', String(clip.in), '-t', String(dur)], filePath);
        const shown = round6(Math.min(dur, D - start));
        const asteps = [
          `[${idx}:a:0]atrim=start=0:duration=${shown}`, 'asetpts=PTS-STARTPTS',
          'aresample=48000', 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo', `volume=${clip.volume}`,
        ];
        fadeAudioSteps(asteps, clip, shown);
        asteps.push(`adelay=${Math.round(start * 1000)}:all=1`);
        const aLabel = `ax${overlaySeq++}`;
        filters.push(`${asteps.join(',')}[${aLabel}]`);
        audioLabels.push(aLabel);
      }
    }
  }
  // 3) 画中画/图片逐层 overlay（以主轨为底；enable 精确到片段的成片时间窗）。
  let currentVideo = baseVideo;
  for (const op of overlayOps) {
    const outLabel = `vo${overlaySeq++}`;
    filters.push(`${currentVideo}[${op.label}]overlay=x=${op.x}:y=${op.y}:enable='between(t,${round6(op.start)},${round6(op.end)})':eof_action=pass:format=auto[${outLabel}]`);
    currentVideo = `[${outLabel}]`;
  }
  // 4) ASS 字幕烧录：必须先于最终 yuv420p 输出，cwd 使用无空格临时目录。
  let assWritten = false;
  const assPath = path.join(workDir, 'subtitles.ass');
  if (tracks.some(t => t.kind === 'subtitle' && !t.muted && t.clips.some(c => c.text?.trim()))) {
    assWritten = await writeAssSubtitle(assPath, tracks, W, H, D);
    if (assWritten) {
      const outLabel = `vs${overlaySeq++}`;
      filters.push(`${currentVideo}ass=filename=subtitles.ass[${outLabel}]`);
      currentVideo = `[${outLabel}]`;
    }
  }
  // 5) 最终音频混合：统一 48k 立体声；无任何音源时补真实静音 AAC，保证成片始终带音轨。
  if (audioLabels.length === 0) {
    filters.push(`anullsrc=r=48000:cl=stereo,atrim=0:${D},asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[aout]`);
  } else if (audioLabels.length === 1) {
    filters.push(`[${audioLabels[0]}]alimiter=limit=0.95:level=false,apad=whole_dur=${D},atrim=0:${D},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[aout]`);
  } else {
    filters.push(`${audioLabels.map(l => `[${l}]`).join('')}amix=inputs=${audioLabels.length}:duration=longest:normalize=0:dropout_transition=0,alimiter=limit=0.95:level=false,apad=whole_dur=${D},atrim=0:${D},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[aout]`);
  }
  const filterScript = filters.join(';\n');
  await fs.writeFile(path.join(workDir, 'filter.ffgraph'), filterScript, 'utf8');
  const partPath = `${outputPath}.part.mp4`;
  const args = [
    '-hide_banner', '-y', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats',
    ...inputArgs,
    '-filter_complex', filterScript,
    '-map', currentVideo, '-map', '[aout]',
    '-t', String(D), '-r', String(FPS),
    '-c:v', 'libx264', '-preset', q.preset, '-crf', String(q.crf), '-pix_fmt', 'yuv420p', '-profile:v', 'high',
    '-c:a', 'aac', '-b:a', `${q.audioBitrateKbps}k`, '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', '-max_muxing_queue_size', '2048', partPath,
  ];
  const timeoutMs = opts.timeoutMs ?? envMs('EXPORT_TIMEOUT_MS', 15 * 60 * 1000);
  let spawnResult: SpawnResult;
  try {
    spawnResult = await spawnFfmpegProgress(ffmpegPath(), args, workDir, D, opts.onProgress, opts.signal, timeoutMs);
  } catch (err) {
    await fs.rm(partPath, { force: true }).catch(() => {});
    throw err;
  }
  if (spawnResult.result.code !== 0) {
    await fs.rm(partPath, { force: true }).catch(() => {});
    throw classifyFfmpegFailure(spawnResult.result.stderr);
  }
  opts.onProgress?.({ stage: 'verifying', fraction: 1 });
  try {
    await fs.access(partPath);
    const artifacts = await verifyOutput(partPath, D, { signal: opts.signal });
    checkAbort();
    await fs.rename(partPath, outputPath);
    return artifacts;
  } catch (err) {
    await fs.rm(partPath, { force: true }).catch(() => {});
    throw err instanceof ExportError ? err : new ExportError('render_failed', `成片校验失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

/**
 * 项目合并成片：按顺序读取 concat demuxer 的 MP4 段，将时间戳归零后以同一交付编码规格封装。
 * 不能直接 `-c copy`：实测 H.264 段的 B 帧负 DTS 经流复制会被重写为 21ms 起的视频流，
 * 与 0 起的音频错位。重新编码前显式重置音视频 PTS，保持帧数（不补帧/丢帧）。
 * AAC 段解码后还会带出末帧编码补齐的静音（至 1024 样本帧边界）；concat 会把它计入
 * 下一段起点。传入各段时间轴时长时，按样本裁回计划长度后再拼接，避免逐场累积偏移。
 */
export interface ConcatSegmentOptions {
  onProgress?: (p: RenderProgress) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  quality?: ExportQuality;
  /** 各中间段的计划时长（秒）。用于裁掉 AAC 末帧补齐，须与 segmentPaths 一一对应。 */
  segmentDurations?: number[];
}

/** 生成项目合并滤镜图；有段时长时逐段裁掉 AAC 帧补齐，无时长时保留旧版直通行为。 */
export function buildConcatFilterGraph(segmentCount: number, fps: number, segmentDurations?: number[]): string {
  const video = `[0:v:0]setpts=PTS-STARTPTS,fps=${fps},format=yuv420p[v]`;
  if (segmentDurations === undefined) {
    return `${video};[0:a:0]asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0[a]`;
  }
  if (segmentDurations.length !== segmentCount || !segmentDurations.every(d => Number.isFinite(d) && d > 0)) {
    throw new ExportError('invalid_input', '合并成片的段时长与片段数量不一致。');
  }
  const splits: string[] = [];
  const trims: string[] = [];
  const inputs: string[] = [];
  let decodedCursor = 0;
  for (let i = 0; i < segmentCount; i++) {
    // 中间段固定为 AAC 48 kHz，解码器每帧输出 1024 样本；末帧由编码器补零至帧边界。
    const wanted = Math.round(segmentDurations[i]! * 48000);
    if (wanted <= 0) throw new ExportError('invalid_input', '合并成片的段时长无效。');
    const start = decodedCursor;
    splits.push(`[cin${i}]`);
    trims.push(`[cin${i}]atrim=start_sample=${start}:end_sample=${start + wanted},asetpts=PTS-STARTPTS[aout${i}]`);
    inputs.push(`[aout${i}]`);
    decodedCursor += Math.ceil(wanted / 1024) * 1024;
  }
  return `${video};[0:a:0]asetpts=PTS-STARTPTS,asplit=${segmentCount}${splits.join('')};${trims.join(';')};${inputs.join('')}concat=n=${segmentCount}:v=0:a=1[a]`;
}

export async function concatSegments(segmentPaths: string[], outputPath: string, workDir: string, expectedDuration: number, opts: ConcatSegmentOptions = {}): Promise<RenderArtifacts> {
  await fs.mkdir(workDir, { recursive: true });
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const listPath = path.join(workDir, 'concat.txt');
  const safePath = (p: string) => p.replace(/'/g, "'\\''");
  await fs.writeFile(listPath, segmentPaths.map(p => `file '${safePath(p)}'`).join('\n') + '\n', 'utf8');
  const partPath = `${outputPath}.part.mp4`;
  opts.onProgress?.({ stage: 'rendering', fraction: 0 });
  const timeoutMs = opts.timeoutMs ?? envMs('EXPORT_TIMEOUT_MS', 15 * 60 * 1000);
  const fps = opts.quality?.fps ?? 30;
  const preset = opts.quality?.preset ?? 'veryfast';
  const crf = opts.quality?.crf ?? 23;
  const audioKbps = opts.quality?.audioBitrateKbps ?? 160;
  const graph = buildConcatFilterGraph(segmentPaths.length, fps, opts.segmentDurations);
  const args = [
    '-hide_banner', '-y', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats',
    '-f', 'concat', '-safe', '0', '-i', listPath,
    '-filter_complex', graph, '-map', '[v]', '-map', '[a]', '-fps_mode', 'passthrough', '-t', String(round6(expectedDuration)),
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p', '-profile:v', 'high',
    '-c:a', 'aac', '-b:a', `${audioKbps}k`, '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', '-max_muxing_queue_size', '2048', partPath,
  ];
  let result: SpawnResult;
  try {
    result = await spawnFfmpegProgress(ffmpegPath(), args, workDir, expectedDuration, opts.onProgress, opts.signal, timeoutMs);
  } catch (err) {
    await fs.rm(partPath, { force: true }).catch(() => {});
    throw err;
  }
  if (result.result.code !== 0) {
    await fs.rm(partPath, { force: true }).catch(() => {});
    throw classifyFfmpegFailure(result.result.stderr);
  }
  opts.onProgress?.({ stage: 'verifying', fraction: 1 });
  try {
    await fs.access(partPath);
    const artifacts = await verifyOutput(partPath, expectedDuration, { signal: opts.signal });
    const aborted = killReasonMessage(opts.signal);
    if (aborted) throw aborted;
    await fs.rename(partPath, outputPath);
    return artifacts;
  } catch (err) {
    await fs.rm(partPath, { force: true }).catch(() => {});
    throw err instanceof ExportError ? err : new ExportError('render_failed', `合并成片校验失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

/** 轻量结构检查（同步入队前可读错误）：主视频轨至少一段合法片段。 */
export function primaryClipCount(tracks: TimelineTrack[]): number {
  const track = tracks.find(t => t.kind === 'video');
  return track ? track.clips.length : 0;
}
export type { TimelineClip, TimelineTrack };
