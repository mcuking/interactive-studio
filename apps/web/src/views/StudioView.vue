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
        <button class="ghost" @click="addNode">+ 节点</button>
        <button class="ghost" @click="publish" :disabled="!store.nodes.length">发布</button>
        <button class="ghost" @click="goPlay" :disabled="!playable">试玩 ▶</button>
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
        <TimelineEditor v-if="selected" :node-id="selected.id" :node-title="selected.sceneNo + ' ' + selected.title" />
        <QueuePanel :project-id="projectId" :tasks="store.tasks" @changed="reload" />
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { useStudioStore } from '../store';
import { nanoid } from '../utils';
import PipelinePanel from '../components/PipelinePanel.vue';
import AssetPanel from '../components/AssetPanel.vue';
import StoryCanvas from '../components/StoryCanvas.vue';
import NodeEditor from '../components/NodeEditor.vue';
import TimelineEditor from '../components/TimelineEditor.vue';
import QueuePanel from '../components/QueuePanel.vue';
import type { StoryNode } from '@interactive-studio/shared';

const route = useRoute();
const router = useRouter();
const store = useStudioStore();
const projectId = route.params.id as string;

const selected = ref<StoryNode | null>(null);
const issues = ref<{ level: string; message: string }[]>([]);
const playable = computed(() => store.nodes.some(n => n.storyboardUrl || n.videoUrl));

let timer: ReturnType<typeof setInterval>;

onMounted(async () => {
  await store.loadAll(projectId);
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
  if (selected.value) {
    selected.value = store.nodes.find(n => n.id === selected.value!.id) ?? null;
  }
  await validate();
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
    const r = await api.post<{ version: number; status: string; reviewNotes: string[] }>(`/projects/${projectId}/publish`);
    if (r.status === 'approved') {
      alert(`已发布 v${r.version}（机审通过，快照不可变）`);
    } else {
      alert(`发布未通过机审：\n${r.reviewNotes.join('\n') || '无具体原因'}`);
    }
    await reload();
  } catch (e) {
    alert((e as Error).message);
  }
}
function goPlay() { router.push(`/play/${projectId}`); }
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
