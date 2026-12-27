<template>
  <div class="studio" v-if="store.project">
    <header class="top">
      <div>
        <b>{{ store.project.title }}</b>
        <span class="muted"> · {{ store.project.idea }}</span>
      </div>
      <div class="acts">
        <span v-if="issues.length" class="tag warn" :title="issues.map(i => i.message).join('\n')">
          树校验 {{ issues.length }} 项
        </span>
        <span v-else-if="store.nodes.length" class="tag ok">树校验通过</span>
        <span v-if="store.project.status === 'published'" class="tag ok">已发布</span>
        <button v-if="latestReleaseId" class="ghost" data-testid="open-release" @click="goRelease">查看发布快照</button>
        <button class="ghost" @click="addNode">+ 节点</button>
        <button class="ghost" @click="publish" :disabled="!store.nodes.length">发布</button>
        <button class="ghost" data-testid="play-draft" @click="goPlay" :disabled="!playable">试玩草稿 ▶</button>
      </div>
    </header>

    <div class="body">
      <aside class="left">
        <PipelinePanel :project-id="projectId" @tree-generated="reload" />
        <AssetPanel :project-id="projectId" :assets="store.assets" @changed="reload" />
      </aside>

      <main class="center">
        <StoryCanvas
          :nodes="store.nodes"
          @select="n => selected = n"
          @connect="onConnect"
        />
      </main>

      <aside class="right">
        <NodeEditor
          :node="selected" :all-nodes="store.nodes"
          @changed="reload" @deleted="onDeleted"
        />
        <TimelineEditor v-if="selected" :node-id="selected.id" :node-title="selected.sceneNo + ' ' + selected.title" :video-url="selected.videoUrl" />
        <ExportPanel :project-id="projectId" :node-id="selected?.id" :release-id="latestReleaseId" />
        <QueuePanel :project-id="projectId" :tasks="store.tasks" @changed="reload" />
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { useStudioStore } from '../store';
import { nanoid } from '../utils';
import PipelinePanel from '../components/PipelinePanel.vue';
import AssetPanel from '../components/AssetPanel.vue';
import StoryCanvas from '../components/StoryCanvas.vue';
import NodeEditor from '../components/NodeEditor.vue';
import TimelineEditor from '../components/TimelineEditor.vue';
import ExportPanel from '../components/ExportPanel.vue';
import QueuePanel from '../components/QueuePanel.vue';
import type { Release, StoryNode } from '@interactive-studio/shared';

const route = useRoute();
const router = useRouter();
const store = useStudioStore();
const projectId = route.params.id as string;

const selected = ref<StoryNode | null>(null);
const issues = ref<{ level: string; message: string }[]>([]);
// 仅以后端成功返回的草稿准入结果为准；失败时保守禁用，不用本地旧 videoUrl 推测。
const playable = ref(false);
let playableToken = 0;
const latestReleaseId = ref('');

let timer: ReturnType<typeof setInterval>;

onMounted(async () => {
  await store.loadAll(projectId);
  await Promise.all([refreshDraftPlayable(), refreshLatestRelease()]);
  await validate();
  // 轮询任务进度（真实环境换 WebSocket 推送）
  timer = setInterval(async () => {
    const running = store.tasks.some(t => t.status === 'queued' || t.status === 'running');
    if (running) await reload();
  }, 1500);
});
onUnmounted(() => clearInterval(timer));

async function reload() {
  await store.loadAll(projectId);
  await refreshDraftPlayable();
  if (selected.value) {
    selected.value = store.nodes.find(n => n.id === selected.value!.id) ?? null;
  }
  await validate();
}
async function refreshDraftPlayable() {
  const token = ++playableToken;
  // 每次重新核验先禁用，避免已删除/失效的 EDL 在请求期间仍可进入试玩。
  playable.value = false;
  try {
    const r = await api.get<{ nodes: StoryNode[]; entryNodeId: string }>(`/projects/${projectId}/play`);
    if (token !== playableToken) return;
    // 与 /projects/:id/play 的准入保持一致：开始节点必须可播，忽略仅存在于其他节点或旧字段的素材。
    playable.value = r.nodes.some(n => n.id === r.entryNodeId);
  } catch {
    // 网络/接口失败时保守禁用；本地节点缓存不是准入依据。
    if (token === playableToken) playable.value = false;
  }
}
async function refreshLatestRelease() {
  try {
    const r = await api.get<Release>(`/projects/${projectId}/releases`);
    latestReleaseId.value = r.id;
  } catch {
    latestReleaseId.value = '';
  }
}
async function validate() {
  if (!store.nodes.length) { issues.value = []; return; }
  issues.value = await api.get(`/projects/${projectId}/nodes/validate`);
}

async function onConnect(sourceId: string, targetId: string) {
  const src = store.nodes.find(n => n.id === sourceId);
  if (!src) return;
  const options = [...src.options, { id: nanoid(8), text: '继续', targetNodeId: targetId }];
  try {
    await api.put(`/projects/${projectId}/nodes/${sourceId}`, { options });
    await reload();
  } catch (e) {
    alert((e as Error).message); // 环路检测拒绝
  }
}

async function addNode() {
  const maxY = Math.max(0, ...store.nodes.map(n => n.position.y));
  await api.post<StoryNode>(`/projects/${projectId}/nodes`, {
    title: '新节点', sceneDesc: '', position: { x: 0, y: maxY + 220 },
  });
  await reload();
}

function onDeleted() {
  selected.value = null;
  void reload();
}
async function publish() {
  try {
    const r = await api.post<{
      id: string; version: number; status: string; reviewNotes: string[];
      autoExport?: { jobId?: string; skipped?: string };
    }>(`/projects/${projectId}/publish`);
    latestReleaseId.value = r.id;
    if (r.status === 'approved') {
      let exportStatus = '自动成片导出未入队，可在成片导出中手动提交。';
      if (r.autoExport?.jobId) exportStatus = '已自动创建成片导出任务，可在成片导出中查看进度。';
      else if (r.autoExport?.skipped === 'disabled') exportStatus = '当前已关闭发布后自动导出，可在成片导出中手动提交。';
      else if (r.autoExport?.skipped && r.autoExport.skipped !== 'enqueue_failed') exportStatus = `自动成片导出未入队：${r.autoExport.skipped}`;
      alert(`已发布 v${r.version}（机审通过，快照不可变）。\n${exportStatus}`);
    } else {
      alert(`发布未通过机审：\n${r.reviewNotes.join('\n') || '无具体原因'}`);
    }
    await reload();
  } catch (e) {
    alert((e as Error).message);
  }
}
function goPlay() { router.push(`/play/${projectId}?mode=draft`); }
function goRelease() { if (latestReleaseId.value) router.push(`/release/${latestReleaseId.value}`); }
</script>

<style scoped>
.studio { height: 100vh; display: flex; flex-direction: column; }
.top {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 16px; border-bottom: 1px solid var(--border);
}
.acts { display: flex; gap: 8px; align-items: center; }
.body { flex: 1; display: grid; grid-template-columns: 300px 1fr 340px; overflow: hidden; }
.left, .right { overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 12px; }
.left { border-right: 1px solid var(--border); }
.right { border-left: 1px solid var(--border); }
.center { overflow: hidden; }
</style>
