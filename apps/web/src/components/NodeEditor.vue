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
      <div class="opt-line">
        <input v-model="o.text" placeholder="选项文案" />
        <select v-model="o.targetNodeId">
          <option :value="null">（顺序往下）</option>
          <option v-for="n in otherNodes" :key="n.id" :value="n.id">{{ n.sceneNo }} {{ n.title }}</option>
        </select>
        <button class="ghost" @click="draft.options.splice(i, 1)">删</button>
      </div>
      <div class="opt-line sub">
        <input v-model="o.condition" placeholder="条件表达式（可选，如 courage >= 3）" class="mono" />
        <input v-model="effectsText[i]" placeholder="效果（可选，如 courage+1; truth_found=true）" class="mono" @blur="parseEffects(i)" />
      </div>
    </div>
    <button class="ghost" @click="addOption">+ 加选项</button>

    <label class="muted">互动组件</label>
    <div v-for="(it, i) in draft.interactions" :key="i" class="interaction">
      <div class="opt-line">
        <span class="tag warn">QTE 限时点击</span>
        <button class="ghost" @click="draft.interactions.splice(i, 1)">删</button>
      </div>
      <template v-if="it.kind === 'qte'">
        <input v-model="it.prompt" placeholder="提示文案，如：快速点击闪避！" />
        <div class="opt-line sub">
          <input v-model.number="it.durationMs" type="number" placeholder="时限(ms)" />
          <select v-model="it.onSuccess">
            <option v-for="n in otherNodes" :key="n.id" :value="n.id">成功→{{ n.sceneNo }}</option>
          </select>
          <select v-model="it.onFail">
            <option v-for="n in otherNodes" :key="n.id" :value="n.id">失败→{{ n.sceneNo }}</option>
          </select>
        </div>
      </template>
      <template v-else-if="it.kind === 'free-dialog'">
        <input v-model="it.greeting" placeholder="NPC 开场白" />
        <input v-model="it.systemPrompt" placeholder="NPC 人设（system prompt）" />
        <div class="opt-line sub">
          <input v-model="it.exitCondition" placeholder="退出条件，如 talk_turns >= 3" class="mono" />
          <select v-model="it.onExit">
            <option v-for="n in otherNodes" :key="n.id" :value="n.id">退出→{{ n.sceneNo }}</option>
          </select>
        </div>
      </template>
    </div>
    <div class="opt-line">
      <button class="ghost" @click="addQte" :disabled="otherNodes.length < 2">+ 加 QTE</button>
      <button class="ghost" @click="addDialog" :disabled="!otherNodes.length">+ 加自由对话</button>
    </div>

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

    <p v-if="error" class="err-text" role="alert">{{ error }}</p>
    <p class="muted mock-note">离线 Mock 模式：分镜脚本、示意图为模拟产物；生成视频返回随仓库附带的 8 秒 MP4 小样，不依赖分镜图，也不会调用真实模型。</p>
    <div class="actions">
      <button @click="save">保存</button>
      <button class="ghost" @click="gen('script')">生成分镜脚本（Mock）</button>
      <button class="ghost" @click="gen('image')">生成示意图（Mock）</button>
      <button class="ghost" @click="gen('video')">生成 Mock 视频</button>
      <button class="danger" :disabled="removing" @click="remove">删除节点</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, computed } from 'vue';
import { api } from '../api';
import type { StoryNode, GenerationTask, Effect } from '@interactive-studio/shared';
import { nanoid } from '../utils';

const props = defineProps<{
  node: StoryNode | null;
  allNodes: StoryNode[];
  /** 可选的删除前确认（例如当前节点的未保存时间轴）；返回 false 时不发删除请求。 */
  canRemove?: () => boolean | Promise<boolean>;
}>();
const emit = defineEmits<{
  (e: 'changed'): void;
  (e: 'deleted', nodeId: string): void;
  (e: 'remove-settled'): void;
}>();

const draft = ref<StoryNode | null>(null);
const effectsText = ref<string[]>([]);
const error = ref('');
const removing = ref(false);

watch(() => props.node, n => {
  draft.value = n ? JSON.parse(JSON.stringify(n)) : null;
  effectsText.value = (n?.options ?? []).map(o => effectsToText(o.effects ?? []));
  error.value = '';
}, { immediate: true });

function effectsToText(effects: Effect[]): string {
  return effects.map(e => e.op === 'set' ? `${e.variable}=${JSON.stringify(e.value)}` : `${e.variable}+${e.delta}`).join('; ');
}
function parseEffects(i: number) {
  if (!draft.value) return;
  const text = effectsText.value[i]?.trim();
  if (!text) { draft.value.options[i].effects = undefined; return; }
  const effects: Effect[] = [];
  for (const part of text.split(';')) {
    const p = part.trim();
    if (!p) continue;
    const add = p.match(/^([\w一-龥]+)\+(-?\d+(?:\.\d+)?)$/);
    const set = p.match(/^([\w一-龥]+)=(.+)$/);
    if (add) effects.push({ op: 'add', variable: add[1], delta: parseFloat(add[2]) });
    else if (set) {
      let v: string | number | boolean = set[2].trim();
      if (v === 'true' || v === 'false') v = v === 'true';
      else if (!Number.isNaN(Number(v))) v = Number(v);
      else v = v.replace(/^["']|["']$/g, '');
      effects.push({ op: 'set', variable: set[1], value: v });
    }
  }
  draft.value.options[i].effects = effects.length ? effects : undefined;
}

function addQte() {
  if (!draft.value || otherNodes.value.length < 2) return;
  draft.value.interactions.push({
    kind: 'qte', durationMs: 3000, prompt: '快速反应！',
    onSuccess: otherNodes.value[0].id, onFail: otherNodes.value[1].id,
  });
}
function addDialog() {
  if (!draft.value || !otherNodes.value.length) return;
  draft.value.interactions.push({
    kind: 'free-dialog', npcAssetId: '', greeting: '……你来了。',
    systemPrompt: '你是故事中的关键证人，知道一些内情但有所保留。',
    exitCondition: 'talk_turns >= 3', onExit: otherNodes.value[0].id,
  });
}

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
      interactions: draft.value.interactions,
    });
    emit('changed');
  } catch (e) {
    error.value = (e as Error).message; // 例如环路检测拒绝
  }
}

async function gen(stage: 'script' | 'image' | 'video') {
  if (!props.node) return;
  try {
    await api.post<GenerationTask>(`/projects/${props.node.projectId}/nodes/${props.node.id}/generate/${stage}`);
    emit('changed');
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function remove() {
  if (!props.node || removing.value) return;
  const node = props.node;
  error.value = '';
  removing.value = true;
  try {
    if (props.canRemove && !(await props.canRemove())) return;
    await api.del(`/projects/${node.projectId}/nodes/${node.id}`);
    emit('deleted', node.id);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    removing.value = false;
    emit('remove-settled');
  }
}
</script>

<style scoped>
.node-editor { display: flex; flex-direction: column; gap: 8px; overflow-y: auto; }
label.muted { margin-top: 6px; }
.dlg, .opt { display: flex; gap: 6px; flex-direction: column; }
.opt-line { display: flex; gap: 6px; }
.opt-line.sub input { font-size: 12px; }
.opt-line select { width: 140px; flex-shrink: 0; }
.mono { font-family: monospace; }
.interaction { border: 1px dashed var(--warn); border-radius: 8px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.dlg button, .opt button { flex-shrink: 0; }
.row { display: flex; align-items: center; gap: 10px; }
.chk { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.chk input { width: auto; }
.shots { border-top: 1px solid var(--border); padding-top: 8px; }
.shot { padding: 3px 0; font-size: 12px; }
.mock-note { font-size: 12px; margin: 4px 0 0; line-height: 1.5; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.err-text { color: var(--err); font-size: 12px; margin: 0; }
</style>
