<template>
  <div class="editor card" :data-testid="'timeline-editor-' + (nodeId ?? 'none')">
    <div class="head">
      <h3>剪辑 · {{ nodeTitle }}</h3>
      <div class="head-actions">
        <button class="ghost sm" :disabled="!timeline || saving || (timeline.tracks.length >= 32)" @click="addTrack('audio')">+ 音轨</button>
        <button class="ghost sm" :disabled="!timeline || saving || (timeline.tracks.length >= 32)" @click="addTrack('subtitle')">+ 字幕轨</button>
        <button v-if="conflict" class="ghost sm" data-testid="timeline-reload" :disabled="saving" @click="load(props.nodeId)">重新载入服务器版本</button>
        <button class="sm" data-testid="timeline-save" :disabled="!timeline || !dirty || saving || !!validationError" @click="save">保存时间轴</button>
      </div>
    </div>
    <p class="muted">编辑决策列表（EDL）：浏览器实时拼播当前可播放的主视频轨（cut / fade / dissolve）；服务端成片导出还会合成多轨画面、字幕、配乐与转场。</p>

    <div v-if="loadError" class="error-box" role="alert">
      <span>{{ loadError }}</span>
      <button class="ghost sm" @click="load(props.nodeId)">重试</button>
    </div>
    <p v-else-if="loading || !timeline" class="muted">时间轴加载中…</p>

    <template v-else>
      <div class="preview" data-testid="timeline-preview">
        <TimelinePlayer ref="player" :timeline="timeline" @timeupdate="onTime" @durationchange="onDuration" />
      </div>
      <div class="transport">
        <span>播放头 <b class="mono">{{ formatTime(previewTime) }}</b><span class="muted"> / {{ formatTime(plan.duration) }}</span></span>
        <span v-if="selectedClip && activeSource !== null" class="acc-text">源位置 {{ formatTime(activeSource) }}</span>
        <span v-else-if="selectedClip" class="muted">播放头不在所选片段内</span>
      </div>
      <div v-if="selectedClip" class="clip-actions" data-testid="clip-actions">
        <div class="chosen">已选片段 <span class="mono">{{ selectedClip.id }}</span></div>
        <div class="action-row">
          <button class="ghost sm" title="将所选片段的入点移到当前播放头" :disabled="saving || activeSource === null" @click="setIn">入点 = 播放头</button>
          <button class="ghost sm" title="将所选片段的出点移到当前播放头" :disabled="saving || activeSource === null" @click="setOut">出点 = 播放头</button>
          <button class="sm" title="在所选片段的当前播放头处分成两段" :disabled="saving || activeSource === null" @click="splitAtPlayhead">分割</button>
        </div>
      </div>
      <p v-if="notice" class="notice-line" role="status">{{ notice }}</p>
      <p v-if="validationError" class="err-text validation" role="alert">{{ validationError }}</p>
      <p v-if="saveError" class="err-text validation" role="alert">{{ saveError }}</p>
      <div class="meta">
        <span>原生 video 实时拼播 · 主视频轨按顺序生效</span>
        <span data-testid="timeline-save-status" :class="dirty ? 'dirty-text' : 'ok-text'">{{ saveStatus }}</span>
      </div>

      <fieldset class="plain" :disabled="saving">
        <div class="tracks">
          <div v-for="track in timeline.tracks" :key="track.id" class="track" :data-track-kind="track.kind">
            <div class="track-head">
              <span class="tag" :class="track.kind === 'video' ? 'acc' : ''">{{ kindText(track.kind) }}</span>
              <label class="muted inline"><input type="checkbox" v-model="track.muted" /> {{ track.kind === 'video' ? '静音 / 隐藏' : '标记静音' }}</label>
              <span class="spacer"></span>
              <button class="ghost sm" :disabled="track.clips.length >= 500" @click="addClip(track)">+ 片段</button>
              <button v-if="track.kind !== 'video'" class="ghost sm danger-text" @click="removeTrack(track.id)">删轨</button>
            </div>
            <p v-if="track.kind !== 'video'" class="hint">仅保存决策数据，不参与画面、混音、字幕或互动渲染。</p>
            <div class="clips">
              <div
                v-for="(clip, ci) in track.clips" :key="clip.id"
                class="clip" :class="{ selected: clip.id === selectedClipId, invalid: invalidClipIds.has(clip.id) }"
                :data-clip-id="clip.id" @click="selectClip(clip)"
              >
                <div class="clip-top">
                  <span class="clip-name">#{{ ci + 1 }} · {{ sourceLabel(clip.sourceUrl) }}</span>
                  <span class="muted mono">{{ clipDurationText(clip) }}</span>
                  <span class="spacer"></span>
                  <button class="mini" title="上移片段" :disabled="ci === 0" @click.stop="moveClip(track, ci, -1)">↑</button>
                  <button class="mini" title="下移片段" :disabled="ci === track.clips.length - 1" @click.stop="moveClip(track, ci, 1)">↓</button>
                  <button class="mini danger-text" title="删除片段" @click.stop="removeClip(track, clip.id)">删</button>
                </div>
                <label class="field">
                  <span>{{ track.kind === 'video' ? '素材地址' : '素材引用（仅记录）' }}</span>
                  <input v-model.trim="clip.sourceUrl" class="mono source" :placeholder="track.kind === 'video' ? '视频 URL，例如 /api/media/mock-video.mp4' : '输入非空的素材引用标识'" spellcheck="false" />
                </label>
                <div class="clip-row">
                  <label>入点 <input v-model.number="clip.in" data-field="in" type="number" step="0.1" min="0" /></label>
                  <label>出点 <input v-model.number="clip.out" data-field="out" type="number" step="0.1" min="0" /></label>
                  <label class="volume">音量 <input v-model.number="clip.volume" data-field="volume" type="range" min="0" max="1" step="0.05" /><span class="mono">{{ volumeText(clip.volume) }}</span></label>
                </div>
                <div class="clip-row second">
                  <label>入场效果
                    <select v-model="clip.transition">
                      <option value="cut">硬切</option>
                      <option value="fade">淡入 / 淡出（黑场过渡）</option>
                      <option value="dissolve">叠化（与前片段重叠）</option>
                    </select>
                  </label>
                  <span class="muted clip-id mono">{{ clip.id }}</span>
                </div>
              </div>
              <p v-if="!track.clips.length" class="muted empty">空轨道</p>
            </div>
          </div>
          <p v-if="!timeline.tracks.length" class="muted empty">还没有轨道。可添加仅记录的音频/字幕轨；主视频轨可重新打开节点载入。</p>
        </div>
      </fieldset>
      <p class="muted footnote">效果作用于片段入场：首段的淡入、叠化从黑场淡入；「淡入 / 淡出」会让前段淡出、后段淡入。转场和音量仅实时作用于预览，不会写回源视频。</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, toRaw, watch } from 'vue';
import { api, ApiError } from '../api';
import { nanoid } from '../utils';
import TimelinePlayer from './TimelinePlayer.vue';
import {
  activeClipsAt, buildTimelinePlan, isVideoSource, MOCK_VIDEO_DURATION_SEC, TIMELINE_TRACK_KINDS, TIMELINE_TRANSITIONS,
  type Timeline, type TimelineClip, type TimelineTrack,
} from '@interactive-studio/shared';

const props = defineProps<{ nodeId: string | null; nodeTitle: string; videoUrl?: string | null }>();

const MOCK_VIDEO_URL = '/api/media/mock-video.mp4';
const MAX_TRACKS = 32;
const MAX_CLIPS = 500;
const MIN_CLIP_SEC = 0.05;

const EMPTY_TIMELINE: Timeline = { nodeId: '', tracks: [], updatedAt: 0 };
const timeline = ref<Timeline | null>(null);
const player = ref<InstanceType<typeof TimelinePlayer> | null>(null);
const loading = ref(false);
const loadError = ref('');
const saving = ref(false);
const saveError = ref('');
const conflict = ref(false);
const notice = ref('');
const dirty = ref(false);
const editRevision = ref(0);
const savedAt = ref<number | null>(null);
const previewTime = ref(0);
const selectedClipId = ref<string | null>(null);
let loadToken = 0;
let hydrating = false;

const plan = computed(() => buildTimelinePlan(timeline.value ?? EMPTY_TIMELINE));
const activeSource = computed<number | null>(() => {
  const id = selectedClipId.value;
  if (!id || !timeline.value) return null;
  return activeClipsAt(plan.value, previewTime.value).find(a => a.clip.id === id)?.sourceTime ?? null;
});
const selectedClip = computed<TimelineClip | null>(() => {
  const id = selectedClipId.value;
  if (!id || !timeline.value) return null;
  for (const t of timeline.value.tracks) {
    const c = t.clips.find(x => x.id === id);
    if (c) return c;
  }
  return null;
});

watch(() => props.nodeId, id => { void load(id); }, { immediate: true });
watch(() => timeline.value?.tracks, () => {
  if (hydrating) return;
  editRevision.value += 1;
  dirty.value = true;
}, { deep: true });

// 生成完成或切换节点素材后，仅在用户没有未保存修改且主轨为空时自动放入新素材。
watch(() => props.videoUrl, url => {
  if (!isVideoSource(url) || !timeline.value || hydrating || dirty.value) return;
  const main = timeline.value.tracks.find(t => t.kind === 'video');
  if (!main || main.clips.length > 0) return;
  const clip = newClip(main);
  main.clips.push(clip);
  selectedClipId.value = clip.id;
  notice.value = '已把节点新视频加入时间轴草稿，请预览、调整并保存。';
  void focusClip(clip.id);
});

function errorText(e: unknown): string { return e instanceof Error ? e.message : String(e); }
function roundSec(n: number): number { return Math.round(n * 100) / 100; }
function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const tenths = Math.floor(safe * 10 + 1e-6);
  const m = Math.floor(tenths / 600);
  const s = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}

function kindText(k: string): string {
  return ({ video: '视频轨（主轨）', image: '图片轨', audio: '音频轨', subtitle: '字幕轨', interaction: '互动轨' } as Record<string, string>)[k] ?? k;
}
function sourceLabel(url: string): string {
  if (!url) return '未设置素材';
  if (url.startsWith('data:')) return url.slice(0, 24) + '…';
  if (url === MOCK_VIDEO_URL) return 'Mock 示例视频';
  try {
    const u = new URL(url, window.location.origin);
    const base = u.pathname.split('/').filter(Boolean).pop() ?? url;
    return base.length > 30 ? base.slice(0, 30) + '…' : base;
  } catch { return url.length > 30 ? url.slice(0, 30) + '…' : url; }
}
function clipDurationText(clip: TimelineClip): string {
  const d = Number(clip.out) - Number(clip.in);
  return Number.isFinite(d) && d > 0 ? `${d.toFixed(2).replace(/\.([0-9]*?)0+$/, '.$1').replace(/\.$/, '')}s` : '无效时长';
}
function volumeText(v: unknown): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(2) : '无效';
}

const invalidClipIds = computed(() => {
  const ids = new Set<string>();
  if (!timeline.value) return ids;
  for (const t of timeline.value.tracks) for (const c of t.clips) {
    const badNum = typeof c.in !== 'number' || typeof c.out !== 'number' || !Number.isFinite(c.in) || !Number.isFinite(c.out);
    if (badNum || c.in < 0 || c.out <= c.in || !c.sourceUrl.trim() || typeof c.volume !== 'number' || !Number.isFinite(c.volume) || c.volume < 0 || c.volume > 1 || !TIMELINE_TRANSITIONS.includes(c.transition)) ids.add(c.id);
  }
  return ids;
});

/** 客户端先给出明确错误，服务端仍会做最终白名单校验。 */
const validationError = computed<string | null>(() => {
  if (!timeline.value) return null;
  const tl = timeline.value;
  if (tl.tracks.length > MAX_TRACKS) return `最多 ${MAX_TRACKS} 条轨道`;
  const trackIds = new Set<string>();
  const clipIds = new Set<string>();
  for (const t of tl.tracks) {
    if (!TIMELINE_TRACK_KINDS.includes(t.kind)) return '存在未知轨道类型';
    if (trackIds.has(t.id)) return `轨道 id 重复：${t.id}`;
    trackIds.add(t.id);
    if (t.clips.length > MAX_CLIPS) return `${kindText(t.kind)}最多 ${MAX_CLIPS} 个片段`;
    for (let i = 0; i < t.clips.length; i++) {
      const c = t.clips[i];
      const where = `${kindText(t.kind)}第 ${i + 1} 段`;
      if (!c.id || clipIds.has(c.id)) return `${where}的片段 id 为空或重复`;
      clipIds.add(c.id);
      if (typeof c.sourceUrl !== 'string' || !c.sourceUrl.trim()) return `${where}：素材${t.kind === 'video' ? '地址' : '引用'}不能为空`;
      if (typeof c.in !== 'number' || !Number.isFinite(c.in)) return `${where}：入点必须是有效数字`;
      if (typeof c.out !== 'number' || !Number.isFinite(c.out)) return `${where}：出点必须是有效数字`;
      if (c.in < 0) return `${where}：入点不能小于 0`;
      if (c.out <= c.in) return `${where}：出点必须大于入点`;
      if (typeof c.volume !== 'number' || !Number.isFinite(c.volume) || c.volume < 0 || c.volume > 1) return `${where}：音量必须在 0 到 1 之间`;
      if (!TIMELINE_TRANSITIONS.includes(c.transition)) return `${where}：转场类型无效`;
    }
  }
  const videoTracks = tl.tracks.filter(t => t.kind === 'video');
  if (videoTracks.length > 1) return '只能保留一条主视频轨';
  return null;
});
const saveStatus = computed(() => {
  if (saving.value) return '保存中…';
  if (saveError.value) return '保存失败';
  if (dirty.value) return '有未保存修改';
  return savedAt.value ? '已保存' : '已载入';
});

async function load(id: string | null) {
  const token = ++loadToken;
  loadError.value = '';
  saveError.value = '';
  conflict.value = false;
  notice.value = '';
  dirty.value = false;
  saving.value = false;
  savedAt.value = null;
  selectedClipId.value = null;
  previewTime.value = 0;
  if (!id) { timeline.value = null; loading.value = false; return; }
  loading.value = true;
  timeline.value = null;
  try {
    const data = await api.get<Timeline>(`/nodes/${id}/timeline`);
    if (token !== loadToken || props.nodeId !== id) return;
    hydrating = true;
    timeline.value = structuredClone(data);
    await nextTick();
    hydrating = false;
    dirty.value = false;
  } catch (e) {
    if (token !== loadToken || props.nodeId !== id) return;
    timeline.value = null;
    loadError.value = `时间轴加载失败：${errorText(e)}`;
  } finally {
    if (token === loadToken) loading.value = false;
  }
}

function onTime(t: number) { if (Number.isFinite(t)) previewTime.value = t; }
function onDuration() { /* 时长由响应式 plan 计算，播放器负责上报自己的时长变化。 */ }

function newClip(track: TimelineTrack): TimelineClip {
  const previous = track.kind === 'video' ? timeline.value?.tracks.find(t => t.kind === 'video')?.clips.at(-1)?.sourceUrl : undefined;
  // 只继承可作视频的素材；旧 storyboard 占位图不能变成视频源。
  const existingSource = isVideoSource(previous) ? previous : null;
  const generated = isVideoSource(props.videoUrl) ? props.videoUrl : null;
  const source = track.kind === 'video' ? (existingSource || generated || MOCK_VIDEO_URL) : '';
  const isMock = source === MOCK_VIDEO_URL || source.includes('/api/media/mock-video.mp4');
  return {
    id: nanoid(8), sourceUrl: source, in: 0,
    out: track.kind !== 'video' ? 3 : isMock ? MOCK_VIDEO_DURATION_SEC : 5,
    volume: 1, transition: 'cut',
  };
}
function addTrack(kind: TimelineTrack['kind']) {
  if (!timeline.value || saving.value) return;
  if (timeline.value.tracks.length >= MAX_TRACKS) { notice.value = `最多 ${MAX_TRACKS} 条轨道`; return; }
  timeline.value.tracks.push({ id: nanoid(8), kind, clips: [], muted: false });
  notice.value = '';
}
function removeTrack(id: string) {
  if (!timeline.value || saving.value) return;
  const i = timeline.value.tracks.findIndex(t => t.id === id);
  if (i < 0) return;
  const [removed] = timeline.value.tracks.splice(i, 1);
  if (removed?.clips.some(c => c.id === selectedClipId.value)) selectedClipId.value = null;
  notice.value = '已删除轨道（保存后生效）。';
}
function addClip(track: TimelineTrack) {
  if (!timeline.value || saving.value || track.clips.length >= MAX_CLIPS) return;
  const clip = newClip(track);
  track.clips.push(clip);
  selectedClipId.value = clip.id;
  notice.value = track.kind === 'video'
    ? '已添加视频片段，可预览、裁剪、分割并保存。'
    : '已添加仅记录的片段：请填写素材引用后保存（不参与播放或混音）。';
  void focusClip(clip.id);
}
function removeClip(track: TimelineTrack, clipId: string) {
  if (saving.value) return;
  const i = track.clips.findIndex(c => c.id === clipId);
  if (i < 0) return;
  track.clips.splice(i, 1);
  if (selectedClipId.value === clipId) selectedClipId.value = null;
  notice.value = '已删除片段（保存后生效）。';
}
async function moveClip(track: TimelineTrack, index: number, delta: number) {
  const to = index + delta;
  if (saving.value || to < 0 || to >= track.clips.length) return;
  const [moved] = track.clips.splice(index, 1);
  if (!moved) return;
  track.clips.splice(to, 0, moved);
  notice.value = '已调整片段顺序（保存后生效）。';
  if (moved.id === selectedClipId.value) await focusClip(moved.id);
}
function selectClip(clip: TimelineClip) {
  if (selectedClipId.value === clip.id) return;
  selectedClipId.value = clip.id;
  notice.value = '';
  saveError.value = '';
  void focusClip(clip.id);
}

/** 将播放头定位到片段在时间轴上的起点附近，并让该片段成为当前活跃片段。 */
async function focusClip(clipId: string) {
  await nextTick();
  if (!timeline.value) return;
  const currentPlan = buildTimelinePlan(timeline.value);
  const target = currentPlan.clips.find(c => c.id === clipId);
  if (!target) return;
  const t = Math.min(currentPlan.duration, target.timelineStart + Math.min(0.01, target.duration / 2));
  player.value?.seek(t);
  previewTime.value = t;
}

async function setIn() {
  const clip = selectedClip.value;
  const at = activeSource.value;
  if (!clip || at === null) { notice.value = '请先将播放头移到所选片段内。'; return; }
  const next = roundSec(at);
  if (next < 0 || clip.out - next < MIN_CLIP_SEC) { notice.value = `入点必须小于出点，片段至少保留 ${MIN_CLIP_SEC} 秒。`; return; }
  const id = clip.id;
  clip.in = next;
  notice.value = `入点已设为 ${next.toFixed(2)}s，播放头已回到片段起点（记得保存）。`;
  await focusClip(id);
}
async function setOut() {
  const clip = selectedClip.value;
  const at = activeSource.value;
  if (!clip || at === null) { notice.value = '请先将播放头移到所选片段内。'; return; }
  const next = roundSec(at);
  if (next - clip.in < MIN_CLIP_SEC) { notice.value = `出点必须大于入点，片段至少保留 ${MIN_CLIP_SEC} 秒。`; return; }
  const id = clip.id;
  clip.out = next;
  notice.value = `出点已设为 ${next.toFixed(2)}s，播放头已回到片段起点（记得保存）。`;
  await focusClip(id);
}
async function splitAtPlayhead() {
  const clip = selectedClip.value;
  const at = activeSource.value;
  if (!timeline.value || !clip || at === null) { notice.value = '请先将播放头移到所选片段内再分割。'; return; }
  const cut = roundSec(at);
  if (cut - clip.in < MIN_CLIP_SEC || clip.out - cut < MIN_CLIP_SEC) {
    notice.value = `不能在片段边界分割：两侧均至少保留 ${MIN_CLIP_SEC} 秒。`;
    return;
  }
  const track = timeline.value.tracks.find(t => t.clips.some(c => c.id === clip.id));
  if (!track) return;
  let id = nanoid(8);
  const allIds = new Set(timeline.value.tracks.flatMap(t => t.clips.map(c => c.id)));
  while (allIds.has(id)) id = nanoid(8);
  const index = track.clips.findIndex(c => c.id === clip.id);
  const second: TimelineClip = { ...clip, id, in: cut, transition: 'cut' };
  clip.out = cut;
  track.clips.splice(index + 1, 0, second);
  selectedClipId.value = second.id;
  notice.value = `已在源时间 ${cut.toFixed(2)}s 处分成两段，第二段从硬切入场（记得保存）。`;
  await focusClip(second.id);
}

async function save() {
  if (!timeline.value || !props.nodeId || saving.value || validationError.value) return;
  if (!dirty.value) return;
  const nodeId = props.nodeId;
  // 保存期间若切换/重新载入节点，旧响应不能再写回新载入的草稿或改动其保存状态。
  const loadTokenAtSend = loadToken;
  saveError.value = '';
  notice.value = '';
  conflict.value = false;
  saving.value = true;
  const revisionAtSend = editRevision.value;
  // tracks 被 Vue 深度代理，structuredClone 不认识 Proxy；先取原始对象再生成保存快照。
  const snapshot = structuredClone(toRaw(timeline.value.tracks));
  try {
    const updated = await api.put<Timeline>(`/nodes/${nodeId}/timeline`, { tracks: snapshot });
    if (props.nodeId !== nodeId || !timeline.value || loadToken !== loadTokenAtSend) return;
    // 保存期间又发生编辑（如素材 watcher 追加片段）时，不能用旧响应覆盖较新的本地草稿。
    if (editRevision.value !== revisionAtSend) {
      // 服务器已接受旧快照并生成新版本；保留本地较新的轨道，但推进版本，避免下次保存误报自我冲突。
      hydrating = true;
      try { timeline.value.version = updated.version; } finally { hydrating = false; }
      savedAt.value = Date.now();
      notice.value = '较早版本已保存，但保存期间又有新修改；当前草稿仍标为未保存，请再次保存。';
      return;
    }
    hydrating = true;
    try {
      timeline.value = structuredClone(updated);
      await nextTick();
    } finally { hydrating = false; }
    if (selectedClipId.value && !updated.tracks.some(t => t.clips.some(c => c.id === selectedClipId.value))) selectedClipId.value = null;
    dirty.value = false;
    savedAt.value = Date.now();
    notice.value = '时间轴已保存。草稿试玩将使用这份 EDL；已发布快照不会改变。';
  } catch (e) {
    if (props.nodeId === nodeId && loadToken === loadTokenAtSend) {
      if (e instanceof ApiError && e.status === 409) {
        conflict.value = true;
        saveError.value = `${errorText(e)} 当前草稿仍保留在本页，可复制需要的内容后重新载入。`;
      } else saveError.value = `保存失败：${errorText(e)}`;
    }
  } finally {
    if (props.nodeId === nodeId && loadToken === loadTokenAtSend) saving.value = false;
  }
}
</script>

<style scoped>
.editor { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.head h3 { margin: 0; }
.head-actions { display: flex; gap: 5px; flex-wrap: wrap; }
button.sm { padding: 3px 8px; font-size: 11px; }
button.mini { padding: 1px 6px; font-size: 11px; line-height: 1.5; }
button:disabled { opacity: .4; cursor: not-allowed; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
.muted { color: var(--dim); font-size: 12px; }
p { margin: 0; }
.preview { height: 176px; flex: 0 0 176px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: #050609; }
.transport { display: flex; justify-content: space-between; gap: 8px; align-items: center; font-size: 12px; flex-wrap: wrap; }
.acc-text { color: var(--accent); }
.chosen { color: var(--dim); font-size: 11px; margin-bottom: 5px; }
.chosen .mono { color: var(--text); }
.clip-actions { border: 1px solid rgba(79, 140, 255, .35); background: rgba(79, 140, 255, .07); border-radius: 8px; padding: 7px 8px; }
.action-row { display: flex; flex-wrap: wrap; gap: 5px; }
.notice-line { color: var(--warn); font-size: 12px; line-height: 1.45; }
.validation { line-height: 1.45; }
.meta { display: flex; justify-content: space-between; gap: 8px; align-items: center; font-size: 11px; color: var(--dim); }
.ok-text { color: var(--ok); white-space: nowrap; }
.dirty-text { color: var(--warn); white-space: nowrap; }
.plain { border: 0; margin: 0; padding: 0; min-width: 0; }
.tracks { display: flex; flex-direction: column; gap: 10px; }
.track { border: 1px solid var(--border); border-radius: 8px; padding: 8px; min-width: 0; }
.track-head { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-bottom: 8px; }
.spacer { flex: 1; }
.inline { display: inline-flex; align-items: center; gap: 4px; }
.hint { color: var(--dim); font-size: 11px; line-height: 1.5; margin-bottom: 7px; }
.clips { display: flex; flex-direction: column; gap: 6px; }
.clip { border: 1px solid transparent; border-radius: 7px; padding: 7px; background: #0c0e12; cursor: pointer; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.clip:hover { border-color: #3a4252; }
.clip.selected { border-color: var(--accent); box-shadow: 0 0 0 1px rgba(79, 140, 255, .25); }
.clip.invalid { border-color: rgba(217, 85, 85, .65); }
.clip-top { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.clip-name { font-size: 11px; font-weight: 600; overflow-wrap: anywhere; min-width: 0; }
.field { display: flex; flex-direction: column; gap: 3px; font-size: 10px; color: var(--dim); min-width: 0; }
.field input { width: 100%; padding: 5px 7px; font-size: 11px; min-width: 0; }
.clip-row { display: flex; gap: 6px; align-items: flex-end; flex-wrap: wrap; }
.clip label { display: flex; flex-direction: column; gap: 3px; font-size: 10px; color: var(--dim); }
.clip input[type="number"] { width: 66px; padding: 4px 6px; font-size: 11px; }
.clip select { width: 100%; padding: 4px 6px; font-size: 11px; min-width: 0; }
.clip-row.second { align-items: center; justify-content: space-between; }
.clip-row.second label { flex: 1; min-width: 0; }
.volume { flex: 1; min-width: 110px; flex-direction: row !important; flex-wrap: wrap; align-items: center; gap: 4px !important; }
.volume input { flex: 1; width: 70px; min-width: 50px; padding: 0; accent-color: var(--accent); }
.volume span { color: var(--text); width: 30px; text-align: right; }
.clip-id { overflow-wrap: anywhere; }
.empty { padding: 4px 0; }
.footnote { line-height: 1.55; }
.error-box { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px; border: 1px solid rgba(217, 85, 85, .55); border-radius: 8px; color: #ffb3b3; font-size: 12px; }
.err-text { color: var(--err); font-size: 12px; }
.danger-text { color: #ff9a9a; }
</style>
