<template>
  <div class="tp" :class="{ 'is-empty': !duration }" data-testid="timeline-player">
    <div class="stage">
      <video
        v-for="slot in slots"
        :key="slot.index"
        :ref="el => setVideoRef(slot.index, el)"
        class="frame"
        preload="auto"
        playsinline
        muted
        :style="{ opacity: slot.opacity, zIndex: slot.zIndex, clipPath: slot.clipPath, transform: slot.transform }"
        @loadedmetadata="onReady(slot.index)"
        @canplay="onReady(slot.index)"
        @error="onMediaError(slot.index)"
      ></video>
      <div v-if="errorMessage" class="notice error" role="alert">{{ errorMessage }}</div>
      <div v-else-if="loading" class="notice">正在加载视频…</div>
      <div v-else-if="blocked" class="notice" role="status">浏览器阻止了自动播放，请点击播放</div>
      <div v-else-if="emptyMessage" class="notice muted-notice">{{ emptyMessage }}</div>
    </div>
    <div class="controls" data-testid="player-controls">
      <button
        class="play-btn"
        type="button"
        :disabled="!duration"
        :aria-label="playing ? '暂停' : '播放'"
        :title="playing ? '暂停' : '播放'"
        @click="toggle"
      >{{ playing ? '暂停' : '播放' }}</button>
      <span class="clock" data-testid="player-time">{{ formatTime(time) }} / {{ formatTime(duration) }}</span>
      <input
        class="seek"
        type="range"
        min="0"
        :max="duration || 0"
        step="0.01"
        :value="time"
        :disabled="!duration"
        aria-label="播放进度"
        @input="onScrubInput"
      />
      <button
        v-if="duration"
        class="sound-btn"
        type="button"
        :aria-label="userMuted ? '取消静音' : '静音'"
        :title="userMuted ? '取消静音' : '静音'"
        @click="userMuted = !userMuted"
      >{{ userMuted ? '取消静音' : '静音' }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 浏览器原生双 <video> 的 EDL 预览器（只消费主视频轨，不转码、不合成文件）。
 * 墙钟驱动时间轴；视频槽只负责按计划 seek、播放和呈现透明度/音量。
 */
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import {
  activeClipsAt, buildTimelinePlan, isVideoSource, previewTransitionStyles,
  type ActiveClip, type Timeline,
} from '@interactive-studio/shared';

const props = withDefaults(defineProps<{ timeline: Timeline; autoplay?: boolean }>(), { autoplay: false });
const emit = defineEmits<{
  (e: 'timeupdate', time: number): void;
  (e: 'ended'): void;
  (e: 'durationchange', duration: number): void;
}>();

interface VideoSlot {
  index: number;
  clipId: string | null;
  sourceUrl: string;
  opacity: number;
  zIndex: number;
  /** 方向擦除的裁剪区域；普通图层为 none。 */
  clipPath: string;
  /** 滑动/推入的位移；普通图层为 none。 */
  transform: string;
  ready: boolean;
  failed: boolean;
  error: string;
  pendingSeek: boolean;
  playPending: boolean;
  /** 每次重新装载/停止递增，使迟到的 play() Promise 不能影响新片段。 */
  generation: number;
}

const slots = reactive<VideoSlot[]>([0, 1].map(index => ({
  index, clipId: null, sourceUrl: '', opacity: 0, zIndex: index, clipPath: 'none', transform: 'none',
  ready: false, failed: false, error: '', pendingSeek: false, playPending: false, generation: 0,
})));
const videoEls: [HTMLVideoElement | null, HTMLVideoElement | null] = [null, null];
const plan = computed(() => buildTimelinePlan(props.timeline));
const duration = computed(() => plan.value.duration);
const time = ref(0);
const playing = ref(false);
const userMuted = ref(false);
const blocked = ref(false);

const DRIFT_TOLERANCE = 0.18;
let raf = 0;
let wallAnchor = 0;
let anchorTime = 0;
let lastEmitAt = -Infinity;
let lastEmittedTime = -Infinity;
let prevActiveIds: string[] = [];
let destroyed = false;

/** 画面中真正可解码的视频片段（旧 SVG 占位图不能当视频播放）。 */
const visualPlan = computed(() => {
  const base = plan.value;
  return { ...base, clips: base.clips.filter(c => isVideoSource(c.sourceUrl)) };
});

const activeNow = computed(() => activeClipsAt(visualPlan.value, time.value));
const activeIds = computed(() => new Set(activeNow.value.map(a => a.clip.id)));
const failedActive = computed(() => slots.find(s => s.failed && s.clipId !== null && activeIds.value.has(s.clipId)));
const loading = computed(() =>
  !failedActive.value && activeNow.value.some(a => a.opacity > 0)
  && activeNow.value.some(a => {
    const slot = slots.find(s => s.clipId === a.clip.id);
    return !!slot && !slot.ready;
  }));
const errorMessage = computed(() => failedActive.value?.error ?? '');
const emptyMessage = computed(() => {
  if (!plan.value.clips.length) return '暂无视频素材：请在下方添加节点视频片段';
  if (!visualPlan.value.clips.length) return '当前时间轴没有可播放的视频素材（旧占位图不能作为视频播放）';
  if (plan.value.muted) return '视频轨已静音 / 隐藏：当前为黑场';
  return '';
});

watch(duration, (next, old) => {
  if (next !== old) emit('durationchange', next);
});

watch(plan, next => {
  const end = next.duration;
  if (time.value > end) {
    time.value = end;
    emitTime(true);
  }
  if (playing.value) {
    if (end <= 0 || time.value >= end) {
      stopPlayback(true);
      return;
    }
    // tick 以 anchorTime + (now - wallAnchor) 计算进度，wallAnchor 只记录起跑时刻。
    wallAnchor = performance.now();
    anchorTime = time.value;
  }
  renderFrame(time.value, false);
});

// 切到另一 EDL 快照（另一节点或同一节点的新草稿版本）必须清空上一份素材与时钟。
watch(() => [props.timeline.nodeId, props.timeline.updatedAt], (next, old) => {
  if (next[0] !== old[0] || next[1] !== old[1]) resetForNode();
});
watch(userMuted, () => { if (!destroyed) renderFrame(time.value, false); });
watch(() => props.timeline.tracks, () => {
  // 轨道数组被替换（加载完成/切节点）时，计划监听可能尚未触发；下一帧重新呈现。
  queueMicrotask(() => { if (!destroyed) renderFrame(time.value, false); });
});

function setVideoRef(index: number, el: unknown) {
  videoEls[index] = (el as HTMLVideoElement | null) ?? null;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const rounded = Math.floor(seconds * 10 + 1e-6) / 10;
  const mins = Math.floor(rounded / 60);
  const secs = rounded - mins * 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
}

function emitTime(force = false) {
  const now = performance.now();
  if (!force && time.value === lastEmittedTime) return;
  if (!force && now - lastEmitAt < 32) return;
  lastEmitAt = now;
  lastEmittedTime = time.value;
  emit('timeupdate', time.value);
}

function setPlaybackTime(next: number) {
  const end = duration.value;
  const clamped = Math.min(Math.max(0, Number.isFinite(next) ? next : 0), Math.max(0, end));
  time.value = clamped;
}

function assignSlot(slot: VideoSlot, clip: { id: string; sourceUrl: string }) {
  slot.clipId = clip.id;
  slot.sourceUrl = clip.sourceUrl;
  slot.opacity = 0;
  slot.ready = false;
  slot.failed = false;
  slot.error = '';
  slot.pendingSeek = true;
  slot.playPending = false;
  slot.zIndex = slot.index;
  slot.clipPath = 'none';
  slot.transform = 'none';
  slot.generation++;
  const el = videoEls[slot.index];
  if (!el) return;
  el.pause();
  el.muted = true;
  el.volume = 0;
  el.src = clip.sourceUrl;
  el.load();
}

/** 给当前活跃片段绑定视频槽，并提前把下一片段装到空闲槽做预加载。 */
function reconcileSlots(active: ActiveClip[]) {
  const previous = prevActiveIds;
  const activeIdsNow = new Set(active.map(a => a.clip.id));
  // 先保留上一帧已经活跃且仍活跃的绑定，避免无谓重载。
  for (const a of active) {
    const existing = slots.find(s => s.clipId === a.clip.id);
    if (existing) {
      // 同一片段仍活跃但素材地址被编辑：重新装载，不能继续显示旧素材。
      if (existing.sourceUrl !== a.clip.sourceUrl) assignSlot(existing, a.clip);
    } else {
      const occupied = new Set(active.map(x => x.clip.id));
      const candidates = slots.filter(s => !occupied.has(s.clipId ?? ''));
      const rank = (s: VideoSlot) => s.clipId && previous.includes(s.clipId) ? previous.indexOf(s.clipId) : -1;
      candidates.sort((aSlot, bSlot) => rank(aSlot) - rank(bSlot) || aSlot.index - bSlot.index);
      const target = candidates[0];
      if (target) assignSlot(target, a.clip);
    }
  }
  // 预加载下一个片段（若有空闲槽、且不是当前活跃片段）。
  if (active.length < 2) {
    const lastIndex = active.length ? active[active.length - 1].clip.index : -1;
    const next = visualPlan.value.clips.find(c => c.index > lastIndex && c.timelineStart >= time.value - 1e-6);
    if (next) {
      const existing = slots.find(s => s.clipId === next.id);
      if (existing) {
        if (existing.sourceUrl !== next.sourceUrl) assignSlot(existing, next);
      } else {
        const free = slots.filter(s => !activeIdsNow.has(s.clipId ?? ''));
        const rank = (s: VideoSlot) => s.clipId && previous.includes(s.clipId) ? previous.indexOf(s.clipId) : -1;
        free.sort((aSlot, bSlot) => rank(aSlot) - rank(bSlot) || aSlot.index - bSlot.index);
        if (free[0]) assignSlot(free[0], next);
      }
    }
  }
  prevActiveIds = active.map(a => a.clip.id);
}

function onReady(index: number) {
  const slot = slots[index];
  const el = videoEls[index];
  if (destroyed || !slot || !el || !slot.clipId || (!el.currentSrc && !el.src)) return;
  // 错误是终态，迟到的 loadedmetadata/canplay 不能把失败槽复活为可播。
  if (slot.failed) return;
  if (!slot.ready) {
    slot.ready = true;
    slot.error = '';
    slot.pendingSeek = true;
    el.pause();
  }
  if (!destroyed) renderFrame(time.value, false);
}

function onMediaError(index: number) {
  if (destroyed) return;
  const slot = slots[index];
  if (!slot || !slot.clipId) return;
  const el = videoEls[index];
  const code = el?.error?.code;
  slot.ready = false;
  slot.failed = true;
  slot.playPending = false;
  slot.generation++;
  slot.error = code === 3
    ? '视频解码失败：素材可能已损坏或编码不受支持'
    : '视频加载失败：素材不可访问、格式不受支持或网络错误';
  el?.pause();
  // 错误可能来自预加载或暂停状态；立即重绘隐藏失败槽并显示错误提示。
  // 若失败素材正是当前需要的画面，墙钟必须停下，不能继续播过坏片段。
  const needed = playing.value && activeClipsAt(visualPlan.value, time.value)
    .some(a => a.clip.id === slot.clipId && !a.clip.hidden && a.opacity > 0.0001);
  renderFrame(time.value, false);
  if (needed && playing.value) {
    stopPlayback(false);
    emitTime(true);
  }
}

/** 检查当前可见片段是否真的可继续解码；慢加载/seek 时由墙钟等待，不能空跑越过画面。 */
function mediaState(t: number): 'ready' | 'buffering' | 'failed' {
  if (!playing.value) return 'ready';
  for (const a of activeClipsAt(visualPlan.value, t)) {
    if (a.clip.hidden || a.opacity <= 0.0001) continue;
    const slot = slots.find(s => s.clipId === a.clip.id);
    if (!slot || slot.failed) return 'failed';
    const el = videoEls[slot.index];
    if (!el || el.error) return 'failed';
    // 4 = HAVE_ENOUGH_DATA，3 = HAVE_FUTURE_DATA；低于 3 时解码器还没有下一帧可呈现。
    if (!slot.ready || el.readyState < 3) return 'buffering';
  }
  return 'ready';
}

function renderFrame(t: number, forceSeek: boolean) {
  if (destroyed) return;
  const active = activeClipsAt(visualPlan.value, t);
  reconcileSlots(active);
  const activeMap = new Map(active.map(a => [a.clip.id, a]));
  const transitionStyles = previewTransitionStyles(active);
  for (const slot of slots) {
    const el = videoEls[slot.index];
    if (!el) continue;
    const a = slot.clipId ? activeMap.get(slot.clipId) : undefined;
    if (!a || slot.failed) {
      if (!el.paused) el.pause();
      if (slot.opacity !== 0) slot.opacity = 0;
      el.muted = true;
      if (el.volume !== 0) el.volume = 0;
      if (slot.clipPath !== 'none') slot.clipPath = 'none';
      if (slot.transform !== 'none') slot.transform = 'none';
      continue;
    }
    // 叠化时下层保持不透明，由上层透明度 0→1 覆盖，避免两层半透明叠加发灰。
    let visualOpacity = a.opacity;
    if (active.length === 2 && a.clip.index === active[0].clip.index
      && active[0].clip.dissolveOut > 0 && active[1].clip.dissolveIn > 0) {
      visualOpacity = 1;
    }
    if (slot.opacity !== visualOpacity) slot.opacity = visualOpacity;
    slot.zIndex = 10 + a.clip.index;
    // 方向转场只改呈现，不干扰解码、时间同步和下一片段的预加载。
    const transition = transitionStyles.get(a.clip.id);
    const clipPath = transition?.clipPath ?? 'none';
    const transform = transition?.transform ?? 'none';
    if (slot.clipPath !== clipPath) slot.clipPath = clipPath;
    if (slot.transform !== transform) slot.transform = transform;
    const effectiveGain = userMuted.value ? 0 : a.gain;
    const targetVolume = Math.min(1, Math.max(0, effectiveGain));
    if (Math.abs(el.volume - targetVolume) > 1e-4) el.volume = targetVolume;
    const shouldMute = targetVolume <= 0.0005;
    if (el.muted !== shouldMute) el.muted = shouldMute;
    if (!slot.ready) continue;
    const desired = a.sourceTime;
    if (forceSeek || slot.pendingSeek) {
      if (Math.abs(el.currentTime - desired) > 0.004) el.currentTime = desired;
      slot.pendingSeek = false;
    } else if (playing.value && Math.abs(el.currentTime - desired) > DRIFT_TOLERANCE) {
      el.currentTime = desired;
    } else if (!playing.value && Math.abs(el.currentTime - desired) > 0.04) {
      el.currentTime = desired;
    }
    if (playing.value && !a.clip.hidden && visualOpacity > 0.0001) {
      if (el.paused && !slot.playPending) {
        slot.playPending = true;
        const generation = slot.generation;
        void el.play().then(() => {
          // 已换素材、暂停/卸载或重新装载：旧 Promise 的成功回调只能被丢弃。
          if (destroyed || slot.generation !== generation) return;
          slot.playPending = false;
        }).catch((error: unknown) => {
          if (destroyed || slot.generation !== generation) return;
          slot.playPending = false;
          const name = (error as { name?: string })?.name;
          if (name === 'AbortError') return;
          if (name === 'NotAllowedError') {
            blocked.value = true;
            stopPlayback(false);
            return;
          }
          slot.ready = false;
          slot.failed = true;
          slot.error = name === 'NotSupportedError'
            ? '视频无法播放：素材格式不受支持'
            : '视频无法播放：解码失败或素材不可读';
          slot.generation++;
          renderFrame(time.value, false);
          if (playing.value) {
            stopPlayback(false);
            emitTime(true);
          }
        });
      }
    } else if (!el.paused) {
      el.pause();
    }
  }
}

function stopPlayback(emitEnded: boolean) {
  const wasPlaying = playing.value;
  playing.value = false;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  for (const slot of slots) {
    const el = videoEls[slot.index];
    if (el && !el.paused) el.pause();
    slot.playPending = false;
    slot.generation++;
  }
  if (emitEnded && wasPlaying) emit('ended');
}

function tick(now: number) {
  if (!playing.value || destroyed) return;
  const waiting = mediaState(time.value);
  if (waiting === 'failed') {
    renderFrame(time.value, false);
    emitTime(true);
    stopPlayback(false);
    return;
  }
  if (waiting === 'buffering') {
    // 保留当前显示时间并重锚，等 canplay/数据充足后再从同一时刻继续。
    wallAnchor = now;
    anchorTime = time.value;
    renderFrame(time.value, false);
    raf = requestAnimationFrame(tick);
    return;
  }
  const elapsed = Math.max(0, (now - wallAnchor) / 1000);
  const next = anchorTime + elapsed;
  const end = duration.value;
  if (!Number.isFinite(next) || next >= end - 1e-4) {
    setPlaybackTime(end);
    renderFrame(end, true);
    emitTime(true);
    stopPlayback(true);
    return;
  }
  setPlaybackTime(next);
  renderFrame(next, false);
  emitTime(false);
  raf = requestAnimationFrame(tick);
}

function play() {
  if (destroyed || duration.value <= 0 || playing.value) return;
  blocked.value = false;
  if (time.value >= duration.value - 0.01) {
    setPlaybackTime(0);
    renderFrame(0, true);
    emitTime(true);
  }
  playing.value = true;
  anchorTime = time.value;
  wallAnchor = performance.now();
  renderFrame(time.value, false);
  if (raf) cancelAnimationFrame(raf);
  raf = requestAnimationFrame(tick);
}

function pause() {
  if (!playing.value) return;
  stopPlayback(false);
  renderFrame(time.value, true);
  emitTime(true);
}

function toggle() {
  if (playing.value) pause();
  else play();
}

function seek(target: number) {
  if (!Number.isFinite(target)) return;
  setPlaybackTime(target);
  if (playing.value) {
    if (time.value >= duration.value - 1e-4 && duration.value > 0) {
      // 拖到尾部时保持媒体暂停在末帧，再点播放会从头开始。
      stopPlayback(false);
    } else {
      anchorTime = time.value;
      wallAnchor = performance.now();
    }
  }
  renderFrame(time.value, true);
  emitTime(true);
}

function onScrubInput(event: Event) {
  seek(Number((event.target as HTMLInputElement).value));
}

function resetForNode() {
  stopPlayback(false);
  blocked.value = false;
  prevActiveIds = [];
  setPlaybackTime(0);
  for (const slot of slots) {
    const el = videoEls[slot.index];
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    slot.clipId = null;
    slot.sourceUrl = '';
    slot.opacity = 0;
    slot.zIndex = slot.index;
    slot.clipPath = 'none';
    slot.transform = 'none';
    slot.ready = false;
    slot.failed = false;
    slot.error = '';
    slot.pendingSeek = false;
    slot.playPending = false;
    slot.generation++;
  }
  renderFrame(0, false);
  emitTime(true);
}

onMounted(() => {
  renderFrame(0, false);
  if (props.autoplay) play();
});
onUnmounted(() => {
  destroyed = true;
  stopPlayback(false);
  for (const el of videoEls) {
    if (!el) continue;
    el.pause();
    el.removeAttribute('src');
    el.load();
  }
  videoEls[0] = null;
  videoEls[1] = null;
});

defineExpose({ play, pause, toggle, seek });
</script>

<style scoped>
.tp { position: relative; width: 100%; height: 100%; min-height: 0; display: flex; flex-direction: column; background: #050609; color: var(--text); }
.stage { position: relative; flex: 1; min-height: 0; overflow: hidden; background: #000; }
.frame { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000; pointer-events: none; }
.notice { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); max-width: 84%; padding: 8px 12px; border-radius: 8px; background: rgba(12, 14, 18, .86); color: var(--text); font-size: 12px; text-align: center; z-index: 100000; }
.notice.error { color: #ffb3b3; border: 1px solid rgba(217, 85, 85, .55); }
.notice.muted-notice { color: var(--dim); }
.controls { flex-shrink: 0; height: 42px; display: flex; align-items: center; gap: 8px; padding: 0 10px; background: #10131a; border-top: 1px solid var(--border); z-index: 100001; }
.controls button { border: 1px solid var(--border); background: #1d2330; color: var(--text); border-radius: 6px; padding: 4px 9px; font-size: 12px; cursor: pointer; }
.controls button:hover:not(:disabled) { border-color: var(--accent); }
.controls button:disabled { opacity: .4; cursor: not-allowed; }
.play-btn { min-width: 48px; }
.clock { flex-shrink: 0; font-family: monospace; font-size: 11px; color: var(--dim); white-space: nowrap; }
.seek { flex: 1; min-width: 40px; height: 4px; accent-color: var(--accent); cursor: pointer; padding: 0; margin: 0; }
.seek:disabled { cursor: not-allowed; opacity: .4; }
.sound-btn { font-size: 11px !important; }
</style>
