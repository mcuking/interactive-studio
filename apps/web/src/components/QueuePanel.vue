<template>
  <div class="queue card">
    <div class="head">
      <h3>生成流水线</h3>
      <div class="batch">
        <button class="ghost sm" @click="genAll('script')">① 全部脚本</button>
        <button class="ghost sm" @click="genAll('image')">② 全部示意图</button>
        <button class="ghost sm" @click="genAll('video')">③ 全部视频</button>
      </div>
    </div>

    <div class="stats">
      <span class="tag acc">{{ counts.queued }} 排队</span>
      <span class="tag warn">{{ counts.running }} 进行</span>
      <span class="tag ok">{{ counts.success }} 完成</span>
      <span class="tag err">{{ counts.failed }} 失败</span>
    </div>

    <div class="list">
      <div v-for="t in tasks" :key="t.id" class="task">
        <div class="trow">
          <span class="tag">{{ kindText(t.kind) }}</span>
          <span class="label">{{ t.label }}</span>
          <span class="muted">{{ t.costEstimate }} 灵感点</span>
        </div>
        <div class="bar">
          <div class="fill" :class="t.status" :style="{ width: t.progress + '%' }"></div>
        </div>
        <div class="trow">
          <span class="muted">{{ statusText(t) }}</span>
          <span v-if="t.error" class="err-text">{{ t.error }}</span>
          <button v-if="t.status === 'failed'" class="ghost sm" @click="retry(t.id)">重试</button>
          <button v-if="t.status === 'queued'" class="ghost sm" @click="cancel(t.id)">取消</button>
        </div>
      </div>
      <p v-if="!tasks.length" class="muted">还没有生成任务。</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { api } from '../api';
import type { GenerationTask } from '@interactive-studio/shared';

const props = defineProps<{ projectId: string; tasks: GenerationTask[] }>();
const emit = defineEmits<{ (e: 'changed'): void }>();

const counts = computed(() => ({
  queued: props.tasks.filter(t => t.status === 'queued').length,
  running: props.tasks.filter(t => t.status === 'running').length,
  success: props.tasks.filter(t => t.status === 'success').length,
  failed: props.tasks.filter(t => t.status === 'failed').length,
}));

function kindText(k: string) {
  return { text: '脚本', image: '图', video: '视频', tts: '配音', bgm: '配乐', subtitle: '字幕' }[k] ?? k;
}
function statusText(t: GenerationTask) {
  return { queued: '排队中', running: `生成中 ${t.progress}%`, success: '完成', failed: '失败', cancelled: '已取消' }[t.status];
}

async function genAll(stage: 'script' | 'image' | 'video') {
  await api.post(`/projects/${props.projectId}/generate/${stage}`);
  emit('changed');
}
async function retry(id: string) {
  await api.post(`/tasks/${id}/retry`);
  emit('changed');
}
async function cancel(id: string) {
  await api.post(`/tasks/${id}/cancel`);
  emit('changed');
}
</script>

<style scoped>
.queue { display: flex; flex-direction: column; gap: 8px; overflow-y: auto; }
.head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px; }
.batch { display: flex; gap: 6px; }
button.sm { padding: 3px 8px; font-size: 11px; }
.stats { display: flex; gap: 6px; }
.list { display: flex; flex-direction: column; gap: 8px; }
.task { border: 1px solid var(--border); border-radius: 8px; padding: 8px; }
.trow { display: flex; gap: 8px; align-items: center; }
.trow .label { flex: 1; font-size: 12px; }
.bar { height: 4px; background: #0c0e12; border-radius: 2px; margin: 6px 0; overflow: hidden; }
.fill { height: 100%; background: var(--accent); transition: width .3s; }
.fill.success { background: var(--ok); }
.fill.failed { background: var(--err); }
.err-text { color: var(--err); font-size: 11px; }
</style>
