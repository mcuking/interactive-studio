<template>
  <div class="exports card" data-testid="export-panel">
    <div class="head">
      <h3>成片导出</h3>
      <span class="muted">服务端 FFmpeg 多轨合成</span>
    </div>
    <div class="actions">
      <button class="sm" data-testid="export-node" :disabled="!nodeId || busy" @click="start('node')">导出当前节点</button>
      <button class="ghost sm" data-testid="export-project" :disabled="busy" @click="start('project')">导出项目草稿</button>
      <button v-if="releaseId" class="ghost sm" data-testid="export-release" :disabled="busy" @click="start('release')">导出最新发布快照</button>
    </div>
    <p v-if="notice" class="notice-line" role="status">{{ notice }}</p>
    <p v-if="error" class="err-text" role="alert">{{ error }}</p>
    <div v-if="jobs.length" class="list">
      <div v-for="j in jobs" :key="j.id" class="job" :data-job-id="j.id" :data-job-status="j.status">
        <div class="row">
          <span class="tag" :class="statusClass(j.status)">{{ statusText(j) }}</span>
          <span class="label" :title="j.label">{{ j.label }}</span>
          <span v-if="j.progress > 0" class="muted">{{ j.progress }}%</span>
        </div>
        <div class="bar"><div class="fill" :class="j.status" :style="{ width: j.progress + '%' }"></div></div>
        <div class="row">
          <span class="muted">
            {{ stageText(j) }}
            <template v-if="j.status === 'success' && j.durationSec"> · {{ j.durationSec.toFixed(1) }}s · {{ j.width }}×{{ j.height }}</template>
          </span>
          <span class="spacer"></span>
          <template v-if="j.status === 'queued' || j.status === 'running'">
            <button class="ghost sm" :disabled="busy" @click="act(j.id, 'cancel')">取消</button>
          </template>
          <template v-if="j.status === 'failed' || j.status === 'cancelled'">
            <button class="ghost sm" :disabled="busy" @click="act(j.id, 'retry')">重试</button>
          </template>
          <a v-if="j.status === 'success' && j.outputUrl" class="download" :href="downloadUrl(j)" :download="filename(j)">下载 MP4</a>
        </div>
        <p v-if="j.error" class="err-text">{{ j.error }}</p>
      </div>
    </div>
    <p v-else class="muted">还没有导出任务。草稿导出读取已保存的时间轴；发布快照导出不会随草稿变化。</p>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue';
import type { ExportJob } from '@interactive-studio/shared';
import { createExportJobs } from '../use-export-jobs';

const props = defineProps<{ projectId: string; nodeId?: string | null; releaseId?: string }>();
const { jobs, error, notice, busy, start: submit, act, refresh, setProject, mount, dispose } = createExportJobs();
const start = (kind: 'node' | 'project' | 'release') => submit(kind, props.nodeId, props.releaseId);
function statusText(j: ExportJob): string {
  if (j.status === 'running' && j.attempts > 1) return `进行中 · 第 ${j.attempts} 次尝试`;
  return { queued: '排队', running: '进行中', success: '完成', failed: '失败', cancelled: '已取消' }[j.status] ?? j.status;
}
function statusClass(status: ExportJob['status']) {
  return { queued: 'acc', running: 'warn', success: 'ok', failed: 'err', cancelled: '' }[status] ?? '';
}
function stageText(j: ExportJob): string {
  if (j.status !== 'running') return kindText(j.kind);
  return { queued: '排队', preparing: '准备素材', rendering: '合成渲染', mixing: '混音', verifying: '校验成片', done: '完成' }[j.stage ?? 'queued'] ?? j.stage ?? '';
}
function kindText(kind: ExportJob['kind']) { return kind === 'node' ? '节点成片' : '项目成片'; }
function downloadUrl(j: ExportJob) { return `${j.outputUrl}?download=1`; }
function filename(j: ExportJob) { return `${j.label.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || j.id}.mp4`; }

watch(() => props.projectId, id => setProject(id));
onMounted(mount);
onUnmounted(dispose);
</script>

<style scoped>
.exports { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.head, .row { display: flex; gap: 6px; align-items: center; }
.head { justify-content: space-between; flex-wrap: wrap; }
.head h3 { margin: 0; }
.actions { display: flex; gap: 6px; flex-wrap: wrap; }
button.sm { padding: 3px 8px; font-size: 11px; }
.list { display: flex; flex-direction: column; gap: 8px; max-height: 320px; overflow-y: auto; }
.job { border: 1px solid var(--border); border-radius: 8px; padding: 8px; display: flex; flex-direction: column; gap: 5px; }
.label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
.spacer { flex: 1; }
.bar { height: 4px; background: #0c0e12; border-radius: 2px; overflow: hidden; }
.fill { height: 100%; background: var(--accent); transition: width .25s; }
.fill.success { background: var(--ok); }
.fill.failed, .fill.cancelled { background: var(--err); }
.err-text { color: var(--err); font-size: 11px; margin: 0; overflow-wrap: anywhere; }
.notice-line { font-size: 12px; margin: 0; color: var(--ok); }
.download { color: var(--accent); font-size: 12px; white-space: nowrap; }
.download:hover { text-decoration: underline; }
</style>
