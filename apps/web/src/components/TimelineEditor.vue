<template>
  <div class="editor card" v-if="timeline">
    <div class="head">
      <h3>剪辑 · {{ nodeTitle }}</h3>
      <div>
        <button class="ghost sm" @click="addTrack('audio')">+ 音轨</button>
        <button class="ghost sm" @click="addTrack('subtitle')">+ 字幕轨</button>
        <button class="sm" @click="save">保存时间轴</button>
      </div>
    </div>
    <p class="muted">编辑决策列表（EDL）：预览实时拼播不转码，发布时才合成。</p>

    <div class="tracks">
      <div v-for="track in timeline.tracks" :key="track.id" class="track">
        <div class="track-head">
          <span class="tag" :class="track.kind === 'video' ? 'acc' : ''">{{ kindText(track.kind) }}</span>
          <label class="muted"><input type="checkbox" v-model="track.muted" /> 静音/隐藏</label>
          <button class="ghost sm" @click="addClip(track)">+ 片段</button>
          <button class="ghost sm danger-text" v-if="track.kind !== 'video'" @click="removeTrack(track.id)">删轨</button>
        </div>
        <div class="clips">
          <div v-for="clip in track.clips" :key="clip.id" class="clip">
            <div class="clip-row">
              <span class="muted mono">{{ clip.sourceUrl.slice(0, 32) }}…</span>
              <button class="ghost sm" @click="removeClip(track, clip.id)">删</button>
            </div>
            <div class="clip-row">
              <label>入点 <input v-model.number="clip.in" type="number" step="0.1" min="0" /></label>
              <label>出点 <input v-model.number="clip.out" type="number" step="0.1" min="0" /></label>
              <label>音量 <input v-model.number="clip.volume" type="range" min="0" max="1" step="0.1" /></label>
              <select v-model="clip.transition">
                <option value="cut">硬切</option>
                <option value="fade">淡入淡出</option>
                <option value="dissolve">叠化</option>
              </select>
            </div>
            <div class="clip-bar">
              <div class="clip-fill" :style="{ width: Math.min(100, (clip.out - clip.in) * 10) + '%' }"></div>
            </div>
          </div>
          <p v-if="!track.clips.length" class="muted">空轨道</p>
        </div>
      </div>
    </div>
    <p v-if="saved" class="ok-text">已保存</p>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { api } from '../api';
import { nanoid } from '../utils';
import type { Timeline, TimelineTrack, TimelineClip } from '@interactive-studio/shared';

const props = defineProps<{ nodeId: string | null; nodeTitle: string }>();
const timeline = ref<Timeline | null>(null);
const saved = ref(false);

watch(() => props.nodeId, async (id) => {
  if (!id) { timeline.value = null; return; }
  timeline.value = await api.get<Timeline>(`/nodes/${id}/timeline`);
  saved.value = false;
}, { immediate: true });

function kindText(k: string) {
  return { video: '视频轨', image: '图片轨', audio: '音频轨', subtitle: '字幕轨', interaction: '互动轨' }[k] ?? k;
}

function addTrack(kind: TimelineTrack['kind']) {
  if (!timeline.value) return;
  timeline.value.tracks.push({ id: nanoid(8), kind, clips: [], muted: false });
}
function removeTrack(id: string) {
  if (!timeline.value) return;
  timeline.value.tracks = timeline.value.tracks.filter(t => t.id !== id);
}
function addClip(track: TimelineTrack) {
  track.clips.push({ id: nanoid(8), sourceUrl: track.clips[0]?.sourceUrl ?? '', in: 0, out: 3, volume: 1, transition: 'cut' });
}
function removeClip(track: TimelineTrack, clipId: string) {
  track.clips = track.clips.filter(c => c.id !== clipId);
}

async function save() {
  if (!timeline.value || !props.nodeId) return;
  const { tracks } = timeline.value;
  timeline.value = await api.put<Timeline>(`/nodes/${props.nodeId}/timeline`, { tracks });
  saved.value = true;
  setTimeout(() => saved.value = false, 2000);
}
</script>

<style scoped>
.editor { display: flex; flex-direction: column; gap: 8px; }
.head { display: flex; justify-content: space-between; align-items: center; }
.head button { margin-left: 6px; }
button.sm { padding: 3px 8px; font-size: 11px; }
.tracks { display: flex; flex-direction: column; gap: 10px; }
.track { border: 1px solid var(--border); border-radius: 8px; padding: 8px; }
.track-head { display: flex; gap: 10px; align-items: center; margin-bottom: 8px; }
.track-head label { display: flex; align-items: center; gap: 4px; font-size: 12px; }
.track-head input[type=checkbox] { width: auto; }
.clips { display: flex; flex-direction: column; gap: 6px; }
.clip { background: #0c0e12; border-radius: 6px; padding: 6px 8px; }
.clip-row { display: flex; gap: 8px; align-items: center; margin-bottom: 4px; }
.clip-row label { font-size: 11px; color: var(--dim); display: flex; align-items: center; gap: 4px; }
.clip-row input[type=number] { width: 60px; padding: 2px 6px; }
.clip-row input[type=range] { width: 70px; }
.clip-row select { width: 90px; padding: 2px 6px; }
.clip-bar { height: 6px; background: #171a21; border-radius: 3px; overflow: hidden; }
.clip-fill { height: 100%; background: var(--accent); opacity: .7; }
.ok-text { color: var(--ok); font-size: 12px; margin: 0; }
.danger-text { color: var(--err); }
.mono { font-family: monospace; font-size: 11px; }
</style>
