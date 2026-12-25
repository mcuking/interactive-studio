<template>
  <div class="story-canvas">
    <VueFlow
      v-model:nodes="flowNodes"
      v-model:edges="flowEdges"
      :default-viewport="{ x: 400, y: 60, zoom: 0.9 }"
      :min-zoom="0.3"
      :max-zoom="1.6"
      fit-view-on-init
      @connect="onConnect"
      @node-click="onNodeClick"
    >
      <Controls />
      <template #node-story="{ data }">
        <div class="snode" :class="{ start: data.isStart, ending: data.isEnding, sel: data.id === selectedId }">
          <div class="head">
            <span class="scene">{{ data.sceneNo }}</span>
            <b>{{ data.title }}</b>
            <span class="tag" :class="statusTag(data.status)">{{ statusText(data.status) }}</span>
          </div>
          <p class="desc">{{ data.sceneDesc }}</p>
          <div v-if="data.storyboardUrl" class="thumb"><img :src="data.storyboardUrl" /></div>
          <div class="opts">
            <div v-for="o in data.options" :key="o.id" class="opt">→ {{ o.text }}</div>
            <div v-if="data.isEnding" class="opt end">（结局）</div>
          </div>
        </div>
      </template>
    </VueFlow>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { VueFlow, type Node, type Edge, type Connection, type NodeMouseEvent } from '@vue-flow/core';
import { Controls } from '@vue-flow/controls';
import '@vue-flow/core/dist/style.css';
import '@vue-flow/core/dist/theme-default.css';
import '@vue-flow/controls/dist/style.css';
import type { StoryNode } from '@interactive-studio/shared';

const props = defineProps<{ nodes: StoryNode[] }>();
const emit = defineEmits<{
  (e: 'select', node: StoryNode): void;
  (e: 'connect', sourceId: string, targetId: string): void;
}>();

const selectedId = ref<string | null>(null);

const flowNodes = computed<Node[]>(() =>
  props.nodes.map(n => ({
    id: n.id,
    type: 'story',
    position: n.position,
    data: { ...n, id: n.id },
  })),
);

// 边从 options 派生：targetNodeId 非空的选项即一条有向边
const flowEdges = computed<Edge[]>(() =>
  props.nodes.flatMap(n =>
    n.options
      .filter(o => o.targetNodeId)
      .map(o => ({
        id: `e-${o.id}`,
        source: n.id,
        target: o.targetNodeId!,
        label: o.text,
        animated: true,
        style: { stroke: '#4f8cff' },
        labelStyle: { fill: '#8b93a3', fontSize: 11 },
        labelBgStyle: { fill: '#171a21' },
      })),
  ),
);

watch(() => props.nodes, () => { /* computed 自动刷新 */ }, { deep: true });

function onNodeClick(ev: NodeMouseEvent) {
  const found = props.nodes.find(n => n.id === ev.node.id);
  if (found) {
    selectedId.value = found.id;
    emit('select', found);
  }
}
function onConnect(conn: Connection) {
  if (conn.source && conn.target) emit('connect', conn.source, conn.target);
}

function statusText(s: string) {
  return { draft: '草稿', script_ready: '脚本✓', image_ready: '示意图✓', video_ready: '视频✓' }[s] ?? s;
}
function statusTag(s: string) {
  return { draft: '', script_ready: 'acc', image_ready: 'warn', video_ready: 'ok' }[s] ?? '';
}
</script>

<style scoped>
.story-canvas { width: 100%; height: 100%; background: #0c0e12; }
.snode {
  width: 240px; background: var(--panel); border: 1px solid var(--border);
  border-radius: 10px; padding: 10px; font-size: 12px;
}
.snode.start { border-color: var(--ok); }
.snode.ending { border-color: var(--warn); }
.snode.sel { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(79,140,255,.3); }
.snode .head { display: flex; gap: 6px; align-items: center; }
.snode .scene { color: var(--dim); font-family: monospace; }
.snode .desc { color: var(--dim); margin: 6px 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.snode .thumb img { width: 100%; border-radius: 6px; display: block; }
.snode .opts { margin-top: 6px; }
.snode .opt { color: var(--accent); font-size: 11px; }
.snode .opt.end { color: var(--warn); }
:deep(.vue-flow__node-story) { border: none; background: transparent; padding: 0; }
:deep(.vue-flow__handle) { width: 8px; height: 8px; background: var(--accent); }
</style>
