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
          @select="selectNode"
          @connect="onConnect"
        />
      </main>

      <aside class="right">
        <NodeEditor
          :node="selected" :all-nodes="store.nodes"
          :can-remove="canRemoveSelectedNode"
          @changed="reload" @deleted="onDeleted" @remove-settled="onRemoveSettled"
        />
        <p v-if="orphanedNodeId && selected?.id === orphanedNodeId" class="orphan-warning" role="alert" data-testid="timeline-orphaned-warning">
          当前节点已不在服务器上，本页的时间轴草稿仍保留。可复制需要的内容；保存会失败，放弃草稿或切换节点后将关闭编辑器。
        </p>
        <TimelineEditor ref="timelineEditor" v-if="selected" :node-id="selected.id" :node-title="selected.sceneNo + ' ' + selected.title" :video-url="selected.videoUrl" />
        <ExportPanel :project-id="projectId" :node-id="selected?.id" :release-id="latestReleaseId" />
        <QueuePanel :project-id="projectId" :tasks="store.tasks" @changed="reload" />
      </aside>
    </div>
    <UnsavedChangesDialog
      v-if="discardPrompt"
      :prompt="discardPrompt"
      @confirm="unsavedGuard.confirmDiscard()"
      @cancel="unsavedGuard.cancelDiscard()"
    />
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { useStudioStore } from '../store';
import { nanoid } from '../utils';
import { UnsavedGuard, type DiscardPrompt } from '../unsaved-guard';
import PipelinePanel from '../components/PipelinePanel.vue';
import AssetPanel from '../components/AssetPanel.vue';
import StoryCanvas from '../components/StoryCanvas.vue';
import NodeEditor from '../components/NodeEditor.vue';
import TimelineEditor from '../components/TimelineEditor.vue';
import ExportPanel from '../components/ExportPanel.vue';
import QueuePanel from '../components/QueuePanel.vue';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog.vue';
import type { Release, StoryNode } from '@interactive-studio/shared';

const route = useRoute();
const router = useRouter();
const store = useStudioStore();
const projectId = route.params.id as string;

const selected = ref<StoryNode | null>(null);
const timelineEditor = ref<InstanceType<typeof TimelineEditor> | null>(null);
const discardPrompt = ref<DiscardPrompt | null>(null);
const orphanedNodeId = ref<string | null>(null);
let removingNodeId: string | null = null;
const unsavedGuard = new UnsavedGuard(() => timelineEditor.value?.unsavedState() ?? { dirty: false, saving: false });
const stopGuardSync = unsavedGuard.subscribe(() => { discardPrompt.value = unsavedGuard.pending; });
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
onUnmounted(() => {
  clearInterval(timer);
  stopGuardSync();
  unsavedGuard.dispose();
});

async function reload() {
  await store.loadAll(projectId);
  await refreshDraftPlayable();
  if (selected.value) {
    const id = selected.value.id;
    const fresh = store.nodes.find(n => n.id === id);
    if (fresh) {
      selected.value = fresh;
      if (orphanedNodeId.value === id) orphanedNodeId.value = null;
    } else if (removingNodeId === id) {
      // 删除请求尚未返回：保留编辑器，由 deleted 事件按节点 id 收尾。
    } else if (unsavedGuard.needsProtection()) {
      // 后台刷新发现节点已消失时不能静默卸载带草稿的编辑器；保留草稿并提示用户自行决定。
      orphanedNodeId.value = id;
    } else {
      selected.value = null;
      orphanedNodeId.value = null;
    }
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

async function selectNode(node: StoryNode) {
  if (removingNodeId || node.id === selected.value?.id) return;
  const allowed = await unsavedGuard.requestDiscard(`切换到「${node.sceneNo} ${node.title}」`);
  // 等待确认期间 store 可能已刷新；优先使用最新节点对象，但仅当目标 id 仍是用户选择的那一个。
  if (!allowed || removingNodeId) return;
  const fresh = store.nodes.find(n => n.id === node.id);
  selected.value = fresh ?? node;
  orphanedNodeId.value = null;
}

/** NodeEditor 在发出 DELETE 之前调用；只有用户明确放弃草稿才放行。 */
async function canRemoveSelectedNode(): Promise<boolean> {
  const node = selected.value;
  if (!node || removingNodeId) return false;
  const allowed = await unsavedGuard.requestDiscard(`删除当前节点「${node.sceneNo} ${node.title}」`);
  if (allowed) removingNodeId = node.id;
  return allowed;
}

function onRemoveSettled() {
  // 删除失败（或请求结束）后解除对节点切换的短暂锁定。
  removingNodeId = null;
}

function onDeleted(nodeId: string) {
  // 删除请求期间用户可能已经切换到其他节点；只关闭真正被删除的那个编辑器。
  if (selected.value?.id === nodeId) selected.value = null;
  if (orphanedNodeId.value === nodeId) orphanedNodeId.value = null;
  removingNodeId = null;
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

onBeforeRouteLeave(() => unsavedGuard.requestDiscard('离开当前页面'));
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
.orphan-warning {
  margin: 0; padding: 8px 10px; border: 1px solid rgba(217, 160, 54, .55); border-radius: 8px;
  color: #ffd58a; font-size: 12px; line-height: 1.6;
}
</style>
