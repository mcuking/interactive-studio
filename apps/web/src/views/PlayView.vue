<template>
  <div class="player" v-if="current">
    <div class="screen" :class="projectAspect">
      <img v-if="visual" :src="visual" class="frame" />
      <div class="caption">
        <div class="scene-tag">{{ current.sceneNo }} · {{ current.title }}</div>
        <p v-for="(d, i) in current.dialogues" :key="i" class="line">{{ d.text }}</p>
      </div>

      <!-- 变量 HUD -->
      <div v-if="declaredVars.length" class="hud">
        <span v-for="v in declaredVars" :key="v.name" class="tag">
          {{ v.label ?? v.name }}: {{ variables[v.name] }}
        </span>
      </div>

      <!-- QTE 覆盖层 -->
      <div v-if="qte" class="qte-overlay">
        <div class="qte-box" @click="qteSuccess">
          <p>{{ qte.prompt }}</p>
          <div class="qte-bar"><div class="qte-fill" :style="{ width: qteProgress + '%' }"></div></div>
          <p class="muted">点击！剩余 {{ (qteRemaining / 1000).toFixed(1) }}s</p>
        </div>
      </div>

      <!-- 分支选项 -->
      <div v-else-if="showOptions" class="options">
        <button
          v-for="o in visibleOptions" :key="o.id"
          class="choice" :disabled="!condMet(o)"
          @click="choose(o.id)"
        >
          {{ o.text }}
          <span v-if="!condMet(o)" class="muted">（需 {{ o.condition }}）</span>
        </button>
        <div v-if="current.isEnding" class="ending-mark">
          <p>—— 本支线完 ——</p>
          <button @click="restart">再玩一次</button>
        </div>
      </div>
      <button v-else class="next" @click="advance">继续 ▸</button>
    </div>

    <aside class="path card">
      <h3>分支路径</h3>
      <div v-for="(p, i) in path" :key="i" class="step">
        <span class="muted">{{ i + 1 }}.</span> {{ p.title }}
        <span v-if="p.choiceText" class="acc-text"> · 选「{{ p.choiceText }}」</span>
      </div>
      <div class="row">
        <button v-if="hasSave" class="ghost" @click="resume">继续上次</button>
        <button class="ghost" @click="back">← 工作台</button>
      </div>
    </aside>
  </div>
  <div v-else class="loading">加载中…</div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { nanoid } from '../utils';
import {
  evalExpr, applyEffects,
  type StoryNode, type Project, type VariableDecl,
  type StoryOption, type QTEInteraction, type PlayState,
} from '@interactive-studio/shared';

const route = useRoute();
const router = useRouter();
const projectId = route.params.id as string;

const nodes = ref<StoryNode[]>([]);
const current = ref<StoryNode | null>(null);
const showOptions = ref(false);
const path = ref<{ nodeId: string; title: string; choiceText?: string }[]>([]);
const variables = ref<Record<string, number | boolean | string>>({});
const declaredVars = ref<VariableDecl[]>([]);
const aspect = ref('16:9');

// QTE 运行时状态
const qte = ref<QTEInteraction | null>(null);
const qteProgress = ref(100);
const qteRemaining = ref(0);
let qteTimer: ReturnType<typeof setInterval> | null = null;

// 存档
const playerKey = localStorage.getItem('istudio-player') ?? (() => {
  const k = nanoid(12); localStorage.setItem('istudio-player', k); return k;
})();
const releaseId = ref<string | null>(null);
const hasSave = ref(false);
let saveTimer: ReturnType<typeof setInterval> | null = null;

const visual = computed(() => current.value?.videoUrl ?? current.value?.storyboardUrl ?? null);
const projectAspect = computed(() => aspect.value === '9:16' ? 'vertical' : 'horizontal');

const visibleOptions = computed(() => current.value?.options ?? []);
function condMet(o: StoryOption): boolean {
  if (!o.condition) return true;
  try { return Boolean(evalExpr(o.condition, variables.value)); }
  catch { return false; }
}

onMounted(async () => {
  const [proj, releaseResp] = await Promise.all([
    api.get<Project>(`/projects/${projectId}`),
    api.get<{ id: string }>(`/projects/${projectId}/releases`).catch(() => null),
  ]);
  aspect.value = proj.aspect;
  declaredVars.value = proj.variables ?? [];
  resetVars();

  // 有发布快照则玩快照（不可变），否则玩草稿
  if (releaseResp) {
    releaseId.value = releaseResp.id;
    const { release } = await api.get<{ release: { nodes: StoryNode[]; entryNodeId: string; variables: VariableDecl[] } }>(
      `/releases/${releaseResp.id}/play`);
    nodes.value = release.nodes;
    declaredVars.value = release.variables;
    resetVars();
    // 检查存档
    try {
      await api.get(`/releases/${releaseResp.id}/saves/${playerKey}`);
      hasSave.value = true;
    } catch { /* 无存档 */ }
    enter(release.entryNodeId);
  } else {
    const play = await api.get<{ nodes: StoryNode[]; entryNodeId: string }>(`/projects/${projectId}/play`);
    nodes.value = play.nodes;
    enter(play.entryNodeId);
  }

  // 每 15s 自动存档（§8.2）
  saveTimer = setInterval(persistSave, 15000);
});
onUnmounted(() => {
  if (saveTimer) clearInterval(saveTimer);
  clearQte();
});

function resetVars() {
  variables.value = Object.fromEntries(declaredVars.value.map(v => [v.name, v.initial]));
}

function enter(nodeId: string, choiceText?: string) {
  const n = nodes.value.find(x => x.id === nodeId);
  if (!n) return;
  clearQte();
  current.value = n;
  showOptions.value = false;
  path.value.push({ nodeId: n.id, title: `${n.sceneNo} ${n.title}`, choiceText });

  // 进入节点：应用 var-set 互动效果
  for (const it of n.interactions ?? []) {
    if (it.kind === 'var-set') variables.value = applyEffects(it.effects, variables.value);
  }
  void persistSave();
}

/** "继续"：触发 QTE 或展开选项 */
function advance() {
  if (!current.value) return;
  const qteIt = (current.value.interactions ?? []).find(i => i.kind === 'qte') as QTEInteraction | undefined;
  if (qteIt && !qte.value && !qteResolved.has(current.value.id)) {
    startQte(qteIt);
    return;
  }
  if (current.value.isEnding || current.value.options.length > 0) showOptions.value = true;
}

// QTE 已结算的节点（同一节点不重复触发）
const qteResolved = new Set<string>();

function startQte(it: QTEInteraction) {
  qte.value = it;
  qteRemaining.value = it.durationMs;
  qteProgress.value = 100;
  const tick = 50;
  qteTimer = setInterval(() => {
    qteRemaining.value -= tick;
    qteProgress.value = (qteRemaining.value / it.durationMs) * 100;
    if (qteRemaining.value <= 0) qteFail();
  }, tick);
}
function qteSuccess() {
  if (!qte.value || !current.value) return;
  const target = qte.value.onSuccess;
  qteResolved.add(current.value.id);
  clearQte();
  enter(target, 'QTE 成功');
}
function qteFail() {
  if (!qte.value || !current.value) return;
  const target = qte.value.onFail;
  qteResolved.add(current.value.id);
  clearQte();
  enter(target, 'QTE 失败');
}
function clearQte() {
  if (qteTimer) clearInterval(qteTimer);
  qteTimer = null;
  qte.value = null;
}

function choose(optionId: string) {
  const opt = current.value?.options.find(o => o.id === optionId);
  if (!opt || !condMet(opt)) return;
  // 应用选项 effects
  if (opt.effects?.length) variables.value = applyEffects(opt.effects, variables.value);
  if (opt.targetNodeId) {
    enter(opt.targetNodeId, opt.text);
  } else {
    const next = nodes.value
      .filter(n => n.position.y > current.value!.position.y)
      .sort((a, b) => a.position.y - b.position.y)[0];
    if (next) enter(next.id, opt.text);
    else showOptions.value = true;
  }
}

async function persistSave() {
  if (!releaseId.value || !current.value) return;
  const state: PlayState = {
    nodeId: current.value.id,
    path: path.value.map(p => ({ nodeId: p.nodeId })),
    variables: variables.value,
  };
  try {
    await api.post(`/releases/${releaseId.value}/saves`, { playerKey, state });
    hasSave.value = true;
  } catch { /* 静默 */ }
}

async function resume() {
  if (!releaseId.value) return;
  try {
    const save = await api.get<{ state: PlayState }>(`/releases/${releaseId.value}/saves/${playerKey}`);
    variables.value = save.state.variables;
    path.value = save.state.path.map(p => {
      const n = nodes.value.find(x => x.id === p.nodeId);
      return { nodeId: p.nodeId, title: n ? `${n.sceneNo} ${n.title}` : p.nodeId };
    });
    enter(save.state.nodeId);
  } catch { /* 存档可能已过期 */ }
}

function restart() {
  path.value = [];
  resetVars();
  qteResolved.clear();
  const start = nodes.value.find(n => n.isStart);
  if (start) enter(start.id);
}
function back() { router.push(`/studio/${projectId}`); }
</script>

<style scoped>
.player { height: 100vh; display: flex; gap: 16px; padding: 20px; align-items: flex-start; justify-content: center; }
.screen { position: relative; background: #000; border-radius: 12px; overflow: hidden; border: 1px solid var(--border); }
.screen.horizontal { width: min(860px, 70vw); aspect-ratio: 16/9; }
.screen.vertical { width: min(380px, 40vw); aspect-ratio: 9/16; }
.frame { width: 100%; height: 100%; object-fit: cover; }
.caption { position: absolute; left: 0; right: 0; bottom: 0; background: linear-gradient(transparent, rgba(0,0,0,.85)); padding: 40px 24px 20px; }
.scene-tag { color: var(--dim); font-size: 12px; font-family: monospace; }
.line { color: #fff; margin: 6px 0 0; font-size: 16px; text-shadow: 0 1px 4px #000; }
.hud { position: absolute; top: 12px; left: 12px; display: flex; gap: 6px; }
.qte-overlay { position: absolute; inset: 0; background: rgba(0,0,0,.55); display: flex; align-items: center; justify-content: center; }
.qte-box { text-align: center; padding: 30px 40px; background: rgba(23,26,33,.95); border: 2px solid var(--warn); border-radius: 12px; cursor: pointer; user-select: none; }
.qte-box p { font-size: 20px; margin: 0 0 12px; color: var(--warn); }
.qte-bar { width: 240px; height: 8px; background: #0c0e12; border-radius: 4px; overflow: hidden; margin: 0 auto 8px; }
.qte-fill { height: 100%; background: var(--warn); transition: width .05s linear; }
.options { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; background: rgba(0,0,0,.45); }
.choice { min-width: 220px; padding: 12px 20px; font-size: 15px; border-radius: 8px; background: rgba(23,26,33,.92); border: 1px solid var(--accent); color: var(--text); }
.choice:hover:not(:disabled) { background: var(--accent); }
.choice:disabled { border-color: var(--border); opacity: .6; }
.next { position: absolute; right: 16px; bottom: 90px; border-radius: 20px; padding: 8px 18px; }
.ending-mark { text-align: center; color: var(--warn); }
.path { width: 260px; flex-shrink: 0; display: flex; flex-direction: column; gap: 8px; }
.step { font-size: 13px; }
.acc-text { color: var(--accent); }
.row { display: flex; gap: 8px; margin-top: 8px; }
.loading { color: var(--dim); padding: 60px; text-align: center; }
</style>
