<template>
  <div class="node-editor card" v-if="node && draft">
    <h3>节点 {{ draft.sceneNo }} · {{ draft.title }}</h3>
    <label class="muted">标题</label>
    <input v-model="draft.title" />
    <label class="muted">场景描述（支持 @资产名 引用，生成时自动注入资产描述与参考图）</label>
    <textarea v-model="draft.sceneDesc" rows="3"></textarea>

    <label class="muted">对白</label>
    <div v-for="(d, i) in draft.dialogues" :key="i" class="dlg">
      <input v-model="d.text" placeholder="台词" />
      <button class="ghost" @click="draft.dialogues.splice(i, 1)">删</button>
    </div>
    <button class="ghost" @click="draft.dialogues.push({ characterAssetId: null, text: '' })">+ 加对白</button>

    <label class="muted">分支选项</label>
    <div v-for="(o, i) in draft.options" :key="o.id" class="opt">
      <input v-model="o.text" placeholder="选项文案" />
      <select v-model="o.targetNodeId">
        <option :value="null">（顺序往下）</option>
        <option v-for="n in otherNodes" :key="n.id" :value="n.id">{{ n.sceneNo }} {{ n.title }}</option>
      </select>
      <button class="ghost" @click="draft.options.splice(i, 1)">删</button>
    </div>
    <button class="ghost" @click="addOption">+ 加选项</button>

    <div class="row">
      <label class="chk"><input type="checkbox" v-model="draft.isEnding" /> 结局节点</label>
      <span class="tag" :class="node.status === 'video_ready' ? 'ok' : ''">{{ node.status }}</span>
    </div>

    <div v-if="node.shotScript" class="shots">
      <label class="muted">分镜脚本（{{ node.shotScript.length }} 镜）</label>
      <div v-for="s in node.shotScript" :key="s.no" class="shot">
        <span class="tag acc">{{ s.framing }}</span> <span class="tag">{{ s.movement }}</span>
        <span class="muted">{{ s.desc }}（{{ s.durationSec }}s）</span>
      </div>
    </div>

    <div class="actions">
      <button @click="save">保存</button>
      <button class="ghost" @click="gen('script')">生成分镜脚本</button>
      <button class="ghost" :disabled="!node.shotScript" @click="gen('image')">生成示意图</button>
      <button class="ghost" :disabled="!node.storyboardUrl" @click="gen('video')">生成视频</button>
      <button class="danger" @click="remove">删除节点</button>
    </div>
    <p v-if="error" class="err-text">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, computed } from 'vue';
import { api } from '../api';
import type { StoryNode, GenerationTask } from '@interactive-studio/shared';
import { nanoid } from '../utils';

const props = defineProps<{ node: StoryNode | null; allNodes: StoryNode[] }>();
const emit = defineEmits<{ (e: 'changed'): void; (e: 'deleted'): void }>();

const draft = ref<StoryNode | null>(null);
const error = ref('');

watch(() => props.node, n => {
  draft.value = n ? JSON.parse(JSON.stringify(n)) : null;
  error.value = '';
}, { immediate: true });

const otherNodes = computed(() => props.allNodes.filter(n => n.id !== props.node?.id));

function addOption() {
  draft.value?.options.push({ id: nanoid(8), text: '', targetNodeId: null });
}

async function save() {
  if (!draft.value) return;
  error.value = '';
  try {
    await api.put(`/projects/${draft.value.projectId}/nodes/${draft.value.id}`, {
      title: draft.value.title,
      sceneDesc: draft.value.sceneDesc,
      dialogues: draft.value.dialogues,
      options: draft.value.options,
      isEnding: draft.value.isEnding,
      position: draft.value.position,
    });
    emit('changed');
  } catch (e) {
    error.value = (e as Error).message; // 例如环路检测拒绝
  }
}

async function gen(stage: 'script' | 'image' | 'video') {
  if (!props.node) return;
  await api.post<GenerationTask>(`/projects/${props.node.projectId}/nodes/${props.node.id}/generate/${stage}`);
  emit('changed');
}

async function remove() {
  if (!props.node) return;
  await api.del(`/projects/${props.node.projectId}/nodes/${props.node.id}`);
  emit('deleted');
}
</script>

<style scoped>
.node-editor { display: flex; flex-direction: column; gap: 8px; overflow-y: auto; }
label.muted { margin-top: 6px; }
.dlg, .opt { display: flex; gap: 6px; }
.dlg button, .opt button { flex-shrink: 0; }
.opt select { width: 140px; flex-shrink: 0; }
.row { display: flex; align-items: center; gap: 10px; }
.chk { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.chk input { width: auto; }
.shots { border-top: 1px solid var(--border); padding-top: 8px; }
.shot { padding: 3px 0; font-size: 12px; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.err-text { color: var(--err); font-size: 12px; margin: 0; }
</style>
