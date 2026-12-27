<template>
  <div class="editor card" :data-testid="'timeline-editor-' + (nodeId ?? 'none')">
    <div class="head">
      <h3>剪辑 · {{ nodeTitle }}</h3>
      <div class="head-actions">
        <button class="ghost sm" :disabled="!timeline || saving || (timeline.tracks.length >= 32)" @click="addTrack('audio')">+ 音轨</button>
        <button class="ghost sm" :disabled="!timeline || saving || (timeline.tracks.length >= 32)" @click="addTrack('subtitle')">+ 字幕轨</button>
        <template v-if="conflict">
          <button v-if="!confirmReload" class="ghost sm" data-testid="timeline-reload" :disabled="saving" @click="confirmReload = true">重新载入服务器版本</button>
          <template v-else>
            <span class="err-text">重新载入会丢弃本页未保存的修改。</span>
            <button class="ghost sm danger-text" data-testid="timeline-confirm-reload" :disabled="saving" @click="reloadServerVersion">确认放弃修改并载入</button>
            <button class="ghost sm" data-testid="timeline-cancel-reload" :disabled="saving" @click="confirmReload = false">取消</button>
          </template>
        </template>
        <button class="sm" data-testid="timeline-save" :disabled="!timeline || !dirty || saving || !!validationError || materialSummary.checking || materialSummary.errors.length > 0" @click="save">保存时间轴</button>
      </div>
    </div>
    <p class="muted">编辑决策列表（EDL）：浏览器实时拼播主视频轨（cut / fade / dissolve 与 wipe / slide / push 方向预览）；服务端成片导出还会合成多轨画面、字幕、配乐、混音与转场。</p>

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
      <p v-if="materialSummary.checking && materialUrls.length > 0" class="muted" role="status" data-testid="material-checking">正在向服务端探测素材真实时长；全部媒体片段校验完成前不能保存。</p>
      <div v-if="materialSummary.errors.length > 0" class="error-box" role="alert" data-testid="material-validation">
        <span>素材时长校验未通过，修正来源或入出点后才能保存：{{ materialSummary.errors.join('；') }}</span>
        <button class="ghost sm" @click="retryMaterialProbes">重新探测</button>
      </div>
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
            <p v-if="track.kind === 'interaction'" class="hint">仅保存决策数据，当前成片不执行互动触发。</p>
            <p v-else-if="track.kind !== 'video'" class="hint">浏览器实时预览不显示此轨；保存后参与服务端素材合成（图片 / 配乐 / 字幕）。</p>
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
                <p v-if="materialFor(clip.id)" class="material-line" :class="materialFor(clip.id)!.status" :data-status="materialFor(clip.id)!.status" data-testid="clip-material-status">{{ materialText(clip.id) }}</p>
                <label class="field">
                  <span>{{ track.kind === 'video' ? '素材地址' : '素材引用（仅记录）' }}</span>
                  <input v-model.trim="clip.sourceUrl" class="mono source" :placeholder="track.kind === 'video' || track.kind === 'image' || track.kind === 'audio' ? '素材 URL（http/blob/data 或 /api/media 本地地址）' : track.kind === 'subtitle' ? '字幕引用可留空，但必须填写字幕文字' : '互动素材引用'" spellcheck="false" />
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
                      <option value="wipe-left">擦除 · wipe-left</option>
                      <option value="wipe-right">擦除 · wipe-right</option>
                      <option value="slide-left">滑动 · slide-left</option>
                      <option value="slide-right">滑动 · slide-right</option>
                      <option value="push-left">推移 · push-left</option>
                      <option value="push-right">推移 · push-right</option>
                    </select>
                  </label>
                  <label v-if="clip.transition !== 'cut'" title="留空使用默认 0.5 秒；范围 0–10 秒">效果时长 <input :value="clip.transitionSec ?? ''" data-field="transitionSec" type="number" step="0.1" min="0" max="10" placeholder="默认 0.5" @input="setOptionalNumber(clip, 'transitionSec', $event)" /></label>
                  <span class="muted clip-id mono">{{ clip.id }}</span>
                </div>
                <div class="clip-row second">
                  <label title="片段在成片时间轴上的开始位置；留空表示 0">开始时间 <input :value="clip.startSec ?? ''" data-field="startSec" type="number" step="0.1" min="0" placeholder="0" @input="setOptionalNumber(clip, 'startSec', $event)" /></label>
                  <label>淡入 <input :value="clip.fadeInSec ?? ''" data-field="fadeInSec" type="number" step="0.1" min="0" placeholder="0" @input="setOptionalNumber(clip, 'fadeInSec', $event)" /></label>
                  <label>淡出 <input :value="clip.fadeOutSec ?? ''" data-field="fadeOutSec" type="number" step="0.1" min="0" placeholder="0" @input="setOptionalNumber(clip, 'fadeOutSec', $event)" /></label>
                </div>
              </div>
              <p v-if="!track.clips.length" class="muted empty">空轨道</p>
            </div>
          </div>
          <p v-if="!timeline.tracks.length" class="muted empty">还没有轨道。可添加仅记录的音频/字幕轨；主视频轨可重新打开节点载入。</p>
        </div>
      </fieldset>
      <p class="muted footnote">浏览器实时预览播放主视频轨的 cut / fade / dissolve，以及 wipe / slide / push 的入场方向效果，并按决策列表应用音量与音频淡变；图片、额外视频轨、配乐、字幕与混合布局仅保存为 EDL，并在服务端 FFmpeg 成片中合成。浏览器把 slide 与 push 预览为相同的平移，成片中的 push 使用 FFmpeg slide 兼容渲染；最终限幅、编码与准确成片时长以服务端导出为准。互动轨当前仅保存决策数据，转场与音量不会写回源视频。</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue';
import { api } from '../api';
import { nanoid } from '../utils';
import TimelinePlayer from './TimelinePlayer.vue';
import { handleBeforeUnload, type UnsavedState } from '../unsaved-guard';
import {
  assignOptionalNumber, createSaveSnapshot, reduceSaveFailure, reduceSaveSuccess, saveRequestBody, timelineVersion,
} from '../timeline-save';
import { collectMaterialRefs, MediaProbeCache, summarizeMaterials } from '../material-duration';
import {
  activeClipsAt, buildTimelinePlan, isVideoSource, MOCK_VIDEO_DURATION_SEC, normalizeTimelineTracks, TIMELINE_TRANSITIONS,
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
const confirmReload = ref(false);
const notice = ref('');
const dirty = ref(false);
const editRevision = ref(0);
const savedAt = ref<number | null>(null);
const previewTime = ref(0);
const selectedClipId = ref<string | null>(null);
const mediaProbeRevision = ref(0);
// 探测结果也是异步 UI 状态：缓存不依赖 Vue，由 revision 通知 computed 重新汇总。
const mediaProbes = new MediaProbeCache(
  url => api.post<unknown>('/media/probe', { url }),
  () => { mediaProbeRevision.value += 1; },
);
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

const materialSummary = computed(() => {
  mediaProbeRevision.value;
  return summarizeMaterials(timeline.value?.tracks ?? [], url => mediaProbes.get(url));
});
const materialUrls = computed(() => collectMaterialRefs(timeline.value?.tracks ?? []).map(r => r.url));
watch(materialUrls, urls => { void mediaProbes.ensure(urls); }, { immediate: true });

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
/** 选填时间字段清空时删除属性，交给 shared 使用默认值；required 的入出点/音量不接受空值。 */
function setOptionalNumber(clip: TimelineClip, key: 'transitionSec' | 'startSec' | 'fadeInSec' | 'fadeOutSec', event: Event) {
  if (saving.value) return;
  assignOptionalNumber(clip, key, (event.target as HTMLInputElement).value);
}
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
function materialFor(clipId: string) { return materialSummary.value.byClipId.get(clipId); }
function materialText(clipId: string): string {
  const result = materialFor(clipId);
  if (!result) return '';
  if (result.status === 'checking') return '正在探测素材真实时长…';
  if (result.status === 'invalid') return result.message ?? '素材校验失败。';
  if (result.durationSec === null) return '静态图片 · 显示时长可自由设置，入点须为 0（最多允许 0.001s 舍入余量）';
  return `素材真实时长 ${Number(result.durationSec!.toFixed(3))}s · 入出点有效`;
}
function retryMaterialProbes() {
  mediaProbes.reset();
  void mediaProbes.ensure(materialUrls.value);
}

const invalidClipIds = computed(() => {
  const ids = new Set<string>();
  if (!timeline.value) return ids;
  for (const assessment of materialSummary.value.assessments) if (assessment.status === 'invalid') ids.add(assessment.clipId);
  for (const t of timeline.value.tracks) for (const c of t.clips) {
    const badNum = typeof c.in !== 'number' || typeof c.out !== 'number' || !Number.isFinite(c.in) || !Number.isFinite(c.out);
    const hasSource = typeof c.sourceUrl === 'string' && !!c.sourceUrl.trim();
    const hasTextOnlySubtitle = t.kind === 'subtitle' && !hasSource && typeof c.text === 'string' && !!c.text.trim();
    if (badNum || c.in < 0 || c.out <= c.in || (!hasSource && !hasTextOnlySubtitle) || typeof c.volume !== 'number' || !Number.isFinite(c.volume) || c.volume < 0 || c.volume > 1 || !TIMELINE_TRANSITIONS.includes(c.transition)) ids.add(c.id);
  }
  return ids;
});

/** 与保存接口共用 shared 的规范化规则，避免客户端比服务端更严或更松。 */
const validationError = computed<string | null>(() => {
  if (!timeline.value) return null;
  try {
    const normalized = normalizeTimelineTracks({ tracks: toRaw(timeline.value).tracks });
    return normalized.ok ? null : normalized.error;
  } catch (e) {
    return `时间轴无法校验：${errorText(e)}`;
  }
});
const saveStatus = computed(() => {
  if (saving.value) return '保存中…';
  if (saveError.value) return '保存失败';
  if (dirty.value) return '有未保存修改';
  return savedAt.value ? '已保存' : '已载入';
});

async function load(id: string | null) {
  const token = ++loadToken;
  // 换节点/重载后旧的异步探测不能把结果写给新草稿；同一 URL 也重新取真实素材信息。
  mediaProbes.reset();
  loadError.value = '';
  saveError.value = '';
  conflict.value = false;
  confirmReload.value = false;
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
    timeline.value.version = timelineVersion(data.version);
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
function reloadServerVersion() {
  if (saving.value) return;
  confirmReload.value = false;
  void load(props.nodeId);
}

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
  if (materialSummary.value.checking || materialSummary.value.errors.length > 0) return;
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
  const saveSnapshot = createSaveSnapshot({
    nodeId,
    loadToken: loadTokenAtSend,
    revision: revisionAtSend,
    version: timeline.value.version,
    tracks: toRaw(timeline.value.tracks),
  });
  if (!saveSnapshot) { saving.value = false; return; }
  try {
    const updated = await api.put<Timeline>(`/nodes/${nodeId}/timeline`, saveRequestBody(saveSnapshot));
    if (!timeline.value) return;
    const outcome = reduceSaveSuccess(saveSnapshot, {
      nodeId: props.nodeId, loadToken, revision: editRevision.value,
    }, updated);
    if (outcome.kind === 'stale-response') return;
    if (outcome.kind === 'conflict') { saveError.value = outcome.message; return; }
    if (outcome.kind === 'saved-while-edited') {
      // 服务器已接受旧快照并生成新版本；保留本地较新的轨道，但推进版本，避免下次保存误报自我冲突。
      hydrating = true;
      try { timeline.value.version = outcome.version; } finally { hydrating = false; }
      dirty.value = true;
      savedAt.value = Date.now();
      notice.value = '较早版本已保存，但保存期间又有新修改；当前草稿仍标为未保存，请再次保存。';
      return;
    }
    if (outcome.kind === 'saved') {
      hydrating = true;
      try {
        timeline.value = outcome.timeline;
        await nextTick();
      } finally { hydrating = false; }
      if (selectedClipId.value && !outcome.timeline.tracks.some(t => t.clips.some(c => c.id === selectedClipId.value))) selectedClipId.value = null;
      dirty.value = false;
      savedAt.value = Date.now();
      notice.value = '时间轴已保存。草稿试玩将使用这份 EDL；已发布快照不会改变。';
    }
  } catch (e) {
    if (props.nodeId === nodeId && loadToken === loadTokenAtSend) {
      const outcome = reduceSaveFailure(e);
      if (outcome.kind === 'conflict') {
        conflict.value = true;
        confirmReload.value = false;
        saveError.value = outcome.message;
      } else if (outcome.kind === 'error') saveError.value = outcome.message;
    }
  } finally {
    if (props.nodeId === nodeId && loadToken === loadTokenAtSend) saving.value = false;
  }
}

/** 供父级离开闸门读取实时状态：失败/冲突仍 dirty，保存中即使请求尚未结束也算受保护。 */
function unsavedState(): UnsavedState {
  return { dirty: dirty.value && timeline.value !== null, saving: saving.value };
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  handleBeforeUnload(event, unsavedState());
}

onMounted(() => window.addEventListener('beforeunload', onBeforeUnload));
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload);
  mediaProbes.reset();
});

defineExpose({ unsavedState });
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
.material-line { line-height: 1.45; font-size: 11px; overflow-wrap: anywhere; }
.material-line.valid { color: var(--ok); }
.material-line.invalid { color: var(--err); }
.empty { padding: 4px 0; }
.footnote { line-height: 1.55; }
.error-box { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px; border: 1px solid rgba(217, 85, 85, .55); border-radius: 8px; color: #ffb3b3; font-size: 12px; }
.err-text { color: var(--err); font-size: 12px; }
.danger-text { color: #ff9a9a; }
</style>
