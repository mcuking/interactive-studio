<template>
  <div class="player" v-if="current">
    <div class="screen" :class="projectAspect">
      <div class="viewport">
        <!-- 当前节点自己的 EDL：草稿来自 /projects/:id/play，发布来自冻结快照，互不回退。 -->
        <TimelinePlayer
          v-if="activeTimeline"
          ref="timelinePlayer"
          :key="current.id + ':' + activeTimeline.updatedAt + ':' + playbackVisit"
          :timeline="activeTimeline"
          autoplay
          @timeupdate="onPlaybackTime"
          @ended="onPlaybackEnded"
        />
        <!-- 仅旧快照没有 timelines 字段时才回退到旧素材。 -->
        <video v-else-if="legacyVisual && legacyIsVideo" :src="legacyVisual" class="frame legacy-video" controls playsinline></video>
        <img v-else-if="legacyVisual" :src="legacyVisual" class="frame" />

        <div class="stage-ui" :class="{ 'with-timeline': !!activeTimeline, 'with-legacy-controls': !activeTimeline && legacyIsVideo }">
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

          <!-- 自由对话：本离线版本未接入真实 NPC 回复，不发送任何 provider 请求。 -->
          <div v-else-if="dialog" class="dialog-overlay">
            <div class="dialog-box">
              <div class="dialog-head">
                <b>{{ dialog.npcName }}</b>
                <span class="muted">自由对话 · 第 {{ dialog.turn }} 轮</span>
              </div>
              <p class="dialog-offline-note">离线 Mock 模式：自由对话尚未接入真实 NPC 回复，不会调用真实模型。可点「结束对话」按既定出口继续。</p>
              <div class="dialog-history">
                <div v-for="(m, i) in dialog.history" :key="i" :class="['msg', m.role]">
                  {{ m.content }}
                </div>
              </div>
              <div class="dialog-input">
                <input disabled placeholder="离线 Mock：输入对话暂不可用" />
                <button disabled title="离线 Mock 未接入真实 NPC 对话">发送（未接入）</button>
                <button class="ghost" @click="exitDialog">结束对话</button>
              </div>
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
            <button v-if="visibleOptions.length === 0 && !current.isEnding" class="ghost choice" @click="showOptions = false">返回</button>
          </div>
          <button v-else class="next" @click="advance">继续 ▸</button>
        </div>
      </div>
      <div class="mode-bar" data-testid="play-mode">
        <b :class="playbackMode === 'release' ? 'mode-release' : 'mode-draft'">{{ modeLabel }}</b>
        <span class="mode-hint">{{ modeHint }}</span>
      </div>
    </div>

    <aside class="path card">
      <h3>分支路径</h3>
      <div v-for="(p, i) in path" :key="i" class="step">
        <span class="muted">{{ i + 1 }}.</span> {{ p.title }}
        <span v-if="p.choiceText" class="acc-text"> · 选「{{ p.choiceText }}」</span>
      </div>
      <div class="row">
        <button v-if="hasSave" class="ghost" data-testid="resume-save" @click="resume">继续上次</button>
        <button class="ghost" @click="back">← 工作台</button>
      </div>
    </aside>
  </div>
  <div v-else-if="loadError" class="loading error-screen" role="alert">
    <p>{{ loadError }}</p>
    <div class="row">
      <button @click="loadPlayback">重试</button>
      <button class="ghost" @click="back">← 返回</button>
    </div>
  </div>
  <div v-else class="loading">加载中…</div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, toRaw } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { nanoid } from '../utils';
import TimelinePlayer from '../components/TimelinePlayer.vue';
import {
  evalExpr, applyEffects, buildTimelinePlan, isVideoSource,
  type StoryNode, type Project, type VariableDecl, type Release, type Timeline,
  type StoryOption, type QTEInteraction, type FreeDialogInteraction, type PlayState,
} from '@interactive-studio/shared';

const route = useRoute();
const router = useRouter();
const isDirectRelease = route.path.startsWith('/release/');
const projectId = ref(isDirectRelease ? '' : route.params.id as string);
const directReleaseId = ref(isDirectRelease ? route.params.id as string : '');
// 普通 /play/:id 保持旧语义：有发布则看最新快照，否则草稿；Studio 入口显式传 ?mode=draft。
const forceDraft = route.query.mode === 'draft';

const nodes = ref<StoryNode[]>([]);
const timelines = ref<Record<string, Timeline>>({});
const current = ref<StoryNode | null>(null);
const showOptions = ref(false);
const path = ref<{ nodeId: string; title: string; choiceText?: string }[]>([]);
const variables = ref<Record<string, number | boolean | string>>({});
const declaredVars = ref<VariableDecl[]>([]);
const aspect = ref('16:9');
const loadError = ref('');
const playbackMode = ref<'draft' | 'release'>('draft');
const releaseVersion = ref(0);
const releaseStatus = ref('');
const timelinePlayer = ref<InstanceType<typeof TimelinePlayer> | null>(null);
// 每次进入节点（含同节点自循环、重开、恢复存档）都重挂载播放器，避免沿用上一轮进度或播放状态。
const playbackVisit = ref(0);
const playbackTime = ref(0);

// QTE 运行时状态
const qte = ref<QTEInteraction | null>(null);
const qteProgress = ref(100);
const qteRemaining = ref(0);
let qteTimer: ReturnType<typeof setInterval> | null = null;

// 自由对话运行时状态（当前离线 Mock 仅展示开场白与出口，不调用 chat）。
interface DialogState {
  cfg: FreeDialogInteraction;
  npcName: string;
  turn: number;
  history: { role: 'user' | 'npc'; content: string }[];
}
const dialog = ref<DialogState | null>(null);

// 存档（仅发布快照；草稿试玩不写发布存档）
const playerKey = localStorage.getItem('istudio-player') ?? (() => {
  const k = nanoid(12); localStorage.setItem('istudio-player', k); return k;
})();
const releaseId = ref<string | null>(null);
const hasSave = ref(false);
let saveTimer: ReturnType<typeof setInterval> | null = null;
let pendingSave: Promise<void> = Promise.resolve();
let restoreTarget: { nodeId: string; timeSec: number } | null = null;
// 异步加载/恢复/卸载可能交叠：只允许仍属于当前页面且未被新操作取代的结果落地。
let loadGeneration = 0;
let resumeToken = 0;
type SaveTask = { rid: string; state: PlayState };

const activeTimeline = computed(() => current.value ? timelines.value[current.value.id] ?? null : null);
const legacyVisual = computed(() => activeTimeline.value ? null : (current.value?.videoUrl ?? current.value?.storyboardUrl ?? null));
const legacyIsVideo = computed(() => !!legacyVisual.value && isVideoSource(legacyVisual.value));
const projectAspect = computed(() => aspect.value === '9:16' ? 'vertical' : 'horizontal');
const modeLabel = computed(() => {
  if (playbackMode.value === 'draft') return '草稿试玩（未发布）';
  const status = releaseStatus.value === 'approved' ? '只读冻结快照' : `快照状态：${releaseStatus.value || '未知'}`;
  return `发布快照 v${releaseVersion.value} · ${status}`;
});
const modeHint = computed(() => activeTimeline.value
  ? '原生 video 按 EDL 实时拼播 · 不转码 / 不合成 / 不导出'
  : '旧素材回退预览（该节点无 EDL）');

const visibleOptions = computed(() => current.value?.options ?? []);
function condMet(o: StoryOption): boolean {
  if (!o.condition) return true;
  try { return Boolean(evalExpr(o.condition, variables.value)); }
  catch { return false; }
}
function errorText(e: unknown): string { return e instanceof Error ? e.message : String(e); }

onMounted(() => { void loadPlayback(); });
onUnmounted(() => {
  // 使仍在途的加载/存档探测/恢复失效；不能在被卸载的实例上重新启动存档定时器。
  loadGeneration++;
  resumeToken++;
  if (saveTimer) clearInterval(saveTimer);
  saveTimer = null;
  void persistSave();
  clearQte();
});

async function loadPlayback() {
  const generation = ++loadGeneration;
  resumeToken++;
  if (saveTimer) clearInterval(saveTimer);
  saveTimer = null;
  loadError.value = '';
  current.value = null;
  releaseId.value = null;
  hasSave.value = false;
  restoreTarget = null;
  playbackTime.value = 0;
  timelines.value = {};
  path.value = [];
  showOptions.value = false;
  dialog.value = null;
  clearQte();
  try {
    if (directReleaseId.value) {
      // 直接打开发布链接与从工作台进入共用同一套快照/存档探测逻辑。
      await loadRelease(directReleaseId.value, true, generation);
      if (generation !== loadGeneration) return;
      try {
        const proj = await api.get<Project>(`/projects/${projectId.value}`);
        if (generation !== loadGeneration) return;
        aspect.value = proj.aspect;
      } catch { /* 快照独立可播，不依赖草稿项目 */ }
    } else {
      const proj = await api.get<Project>(`/projects/${projectId.value}`);
      if (generation !== loadGeneration) return;
      aspect.value = proj.aspect;
      declaredVars.value = proj.variables ?? [];
      resetVars();
      let releaseSummary: { id: string } | null = null;
      if (!forceDraft) {
        releaseSummary = await api.get<{ id: string }>(`/projects/${projectId.value}/releases`).catch(() => null);
        if (generation !== loadGeneration) return;
      }
      if (releaseSummary) {
        await loadRelease(releaseSummary.id, true, generation);
        if (generation !== loadGeneration) return;
      } else {
        const play = await api.get<{ nodes: StoryNode[]; entryNodeId: string; timelines?: Record<string, Timeline> }>(
          `/projects/${projectId.value}/play`);
        if (generation !== loadGeneration) return;
        playbackMode.value = 'draft';
        releaseId.value = null;
        releaseVersion.value = 0;
        releaseStatus.value = '';
        nodes.value = play.nodes;
        timelines.value = play.timelines ? structuredClone(play.timelines) : {};
        enter(play.entryNodeId);
        if (!current.value) loadError.value = '开始节点暂无可试玩的画面（请先在剪辑器保存可播放的 EDL，或为节点生成 Mock 视频）。';
      }
    }
    // 每 15s 自动存档（仅发布快照、仅当前节点自己的 EDL）
    if (generation === loadGeneration) saveTimer = setInterval(() => { void persistSave(); }, 15000);
  } catch (e) {
    if (generation !== loadGeneration) return;
    loadError.value = `加载失败：${errorText(e)}`;
    current.value = null;
  }
}

async function loadRelease(id: string, probeSaves: boolean, generation: number) {
  const { release } = await api.get<{ release: Release }>(`/releases/${id}/play`);
  if (generation !== loadGeneration) return;
  playbackMode.value = 'release';
  projectId.value = release.projectId;
  releaseId.value = release.id;
  releaseVersion.value = release.version;
  releaseStatus.value = release.status;
  nodes.value = release.nodes;
  timelines.value = release.timelines ? structuredClone(release.timelines) : {};
  declaredVars.value = release.variables ?? [];
  resetVars();
  if (probeSaves) {
    try {
      await api.get(`/releases/${release.id}/saves/${playerKey}`);
      if (generation !== loadGeneration) return;
      hasSave.value = true;
    } catch { /* 无存档 */ }
  }
  if (generation !== loadGeneration) return;
  // 初次进入只读取快照，不立即回写：已有存档必须保持原样，等玩家选择「继续上次」或实际推进后再保存。
  enter(release.entryNodeId, undefined, { skipPersist: true });
  void api.post(`/releases/${release.id}/stats`, { play: true });
}

function resetVars() {
  variables.value = Object.fromEntries(declaredVars.value.map(v => [v.name, v.initial]));
}

function enter(nodeId: string, choiceText?: string, opts?: { pushPath?: boolean; skipPersist?: boolean; skipEffects?: boolean; leaveSave?: SaveTask | null }) {
  const n = nodes.value.find(x => x.id === nodeId);
  if (!n) return;
  // 任何实际换场/重进都使之前尚未返回的“继续上次”读取作废。
  resumeToken++;
  // 先同步捕获离开前的节点/路径/变量/播放进度，再改任何响应式状态；选择选项前已捕获的存档优先。
  if (!opts?.skipPersist) {
    const leaving = opts && 'leaveSave' in opts ? opts.leaveSave : captureSave();
    if (leaving) void enqueueSave(leaving);
  }
  clearQte();
  dialog.value = null;
  playbackVisit.value += 1;
  current.value = n;
  showOptions.value = false;
  playbackTime.value = 0;
  if (opts?.pushPath !== false) path.value.push({ nodeId: n.id, title: `${n.sceneNo} ${n.title}`, choiceText });

  // 进入节点：应用 var-set 互动效果；恢复存档时变量已包含入场效果，不再重复应用。
  if (!opts?.skipEffects) {
    for (const it of n.interactions ?? []) {
      if (it.kind === 'var-set') variables.value = applyEffects(it.effects, variables.value);
    }
  }
  if (!opts?.skipPersist) void persistSave();
}

function nextAfter(n: StoryNode): StoryNode | undefined {
  return nodes.value
    .filter(x => x.position.y > n.position.y)
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)[0];
}

/** "继续"：触发 QTE / 自由对话 / 展开选项；普通线性节点按画布纵向顺序前进。 */
function advance() {
  if (!current.value) return;
  const its = current.value.interactions ?? [];
  const qteIt = its.find(i => i.kind === 'qte') as QTEInteraction | undefined;
  if (qteIt && !qte.value && !qteResolved.has(current.value.id)) {
    startQte(qteIt);
    return;
  }
  const dlgIt = its.find(i => i.kind === 'free-dialog') as FreeDialogInteraction | undefined;
  if (dlgIt && !dialog.value && !dialogResolved.has(current.value.id)) {
    void startDialog(dlgIt);
    return;
  }
  if (current.value.isEnding || current.value.options.length > 0) {
    showOptions.value = true;
    return;
  }
  const next = nextAfter(current.value);
  if (next) enter(next.id);
  else showOptions.value = true;
}

// QTE / 对话已结算的节点（同一节点不重复触发）
const qteResolved = new Set<string>();
const dialogResolved = new Set<string>();

// ---------- 自由对话（离线 Mock：不调用真实 provider） ----------
async function startDialog(cfg: FreeDialogInteraction) {
  const node = current.value;
  if (!node) return;
  timelinePlayer.value?.pause();
  let npcName = 'NPC';
  try {
    const assets = await api.get<{ id: string; name: string }[]>(`/projects/${projectId.value}/assets`);
    npcName = assets.find(a => a.id === cfg.npcAssetId)?.name ?? 'NPC';
  } catch { /* 忽略 */ }
  if (current.value?.id !== node.id) return;
  dialog.value = {
    cfg, npcName, turn: 0,
    history: [{ role: 'npc', content: cfg.greeting }],
  };
}

function exitDialog() {
  if (!dialog.value || !current.value) return;
  const target = dialog.value.cfg.onExit;
  dialogResolved.add(current.value.id);
  dialog.value = null;
  enter(target, '结束对话');
}

function startQte(it: QTEInteraction) {
  timelinePlayer.value?.pause();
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
  const node = current.value;
  const opt = node?.options.find(o => o.id === optionId);
  if (!node || !opt || !condMet(opt)) return;
  // 选择前的进度单独入队，避免把“选项效果”记到旧节点上造成恢复后重复结算。
  const leaveSave = captureSave();
  if (opt.effects?.length) variables.value = applyEffects(opt.effects, variables.value);
  if (releaseId.value) void api.post(`/releases/${releaseId.value}/stats`, { optionId });
  if (opt.targetNodeId) {
    enter(opt.targetNodeId, opt.text, { leaveSave });
  } else {
    const next = nextAfter(node);
    if (next) enter(next.id, opt.text, { leaveSave });
    else {
      void enqueueSave(leaveSave);
      showOptions.value = true;
    }
  }
  if (current.value?.isEnding && releaseId.value) {
    void api.post(`/releases/${releaseId.value}/stats`, { completion: true });
  }
}

// ---------- 发布快照存档（含可选的 EDL 断点进度） ----------
function captureSave(): SaveTask | null {
  if (!releaseId.value || !current.value) return null;
  const state: PlayState = {
    nodeId: current.value.id,
    path: path.value.map(p => ({ nodeId: p.nodeId })),
    // 必须在入队时深拷贝：排队期间响应式变量、路径和当前节点都可能已经改变。
    // variables 是响应式代理，structuredClone 不能直接克隆 Proxy；先取原始对象再快照。
    variables: structuredClone(toRaw(variables.value)),
  };
  const tl = activeTimeline.value;
  if (tl) {
    state.playbackTimeSec = Number.isFinite(playbackTime.value) ? Math.max(0, playbackTime.value) : 0;
    state.timelineUpdatedAt = tl.updatedAt;
  }
  return { rid: releaseId.value, state };
}

function enqueueSave(task: SaveTask | null): Promise<void> {
  if (!task) return Promise.resolve();
  const { rid, state } = task;
  pendingSave = pendingSave.catch(() => undefined).then(async () => {
    // 每个任务只写捕获时的 rid，因此切页/切快照后仍应完成旧快照的保存，不能按当前页面丢弃。
    try {
      await api.post(`/releases/${rid}/saves`, { playerKey, state: structuredClone(state) });
      if (releaseId.value === rid) hasSave.value = true;
    } catch { /* 静默，下个周期重试 */ }
  });
  return pendingSave;
}

function persistSave(): Promise<void> {
  return enqueueSave(captureSave());
}

function onPlaybackTime(t: number) {
  if (Number.isFinite(t)) playbackTime.value = t;
}
function onPlaybackEnded() {
  void persistSave();
}

async function resume() {
  if (!releaseId.value || !current.value) return;
  const rid = releaseId.value;
  const generation = loadGeneration;
  const token = ++resumeToken;
  const fromNodeId = current.value.id;
  try {
    const save = await api.get<{ state: PlayState }>(`/releases/${rid}/saves/${playerKey}`);
    if (token !== resumeToken || generation !== loadGeneration || releaseId.value !== rid || current.value?.id !== fromNodeId) return;
    const state = save.state;
    if (!state || typeof state !== 'object' || !state.nodeId || !Array.isArray(state.path)) return;
    const target = nodes.value.find(x => x.id === state.nodeId);
    if (!target) return;
    const defaults = Object.fromEntries(declaredVars.value.map(v => [v.name, v.initial]));
    variables.value = { ...defaults, ...(state.variables && typeof state.variables === 'object' ? state.variables : {}) };
    const restoredPath = state.path
      .filter(p => p && typeof p.nodeId === 'string' && nodes.value.some(n => n.id === p.nodeId))
      .map(p => {
        const n = nodes.value.find(x => x.id === p.nodeId)!;
        return { nodeId: p.nodeId, title: `${n.sceneNo} ${n.title}` };
      });
    if (!restoredPath.length || restoredPath[restoredPath.length - 1]?.nodeId !== target.id) {
      restoredPath.push({ nodeId: target.id, title: `${target.sceneNo} ${target.title}` });
    }
    path.value = restoredPath;

    // 只有存档的 EDL 标识与当前节点自己的时间轴一致，才恢复该节点的播放位置。
    let timeSec = 0;
    const tl = timelines.value[target.id];
    if (tl && typeof state.playbackTimeSec === 'number' && Number.isFinite(state.playbackTimeSec)
      && state.timelineUpdatedAt === tl.updatedAt) {
      const total = buildTimelinePlan(tl).duration;
      timeSec = Math.min(Math.max(0, state.playbackTimeSec), Math.max(0, total));
    }
    restoreTarget = { nodeId: target.id, timeSec };
    enter(target.id, undefined, { pushPath: false, skipPersist: true, skipEffects: true });
    const visit = playbackVisit.value;
    await nextTick();
    if (generation !== loadGeneration || visit !== playbackVisit.value || releaseId.value !== rid || current.value?.id !== target.id) return;
    if (restoreTarget?.nodeId === target.id && timelines.value[target.id]) {
      timelinePlayer.value?.seek(restoreTarget.timeSec);
      playbackTime.value = restoreTarget.timeSec;
    }
    restoreTarget = null;
  } catch { /* 存档可能已过期 */ }
}

function restart() {
  const leaveSave = captureSave();
  path.value = [];
  resetVars();
  qteResolved.clear();
  dialogResolved.clear();
  clearQte();
  dialog.value = null;
  restoreTarget = null;
  showOptions.value = false;
  const start = nodes.value.find(n => n.isStart);
  if (start) enter(start.id, undefined, { leaveSave });
}
async function back() {
  // 先让旧节点的当前进度入队并完成一次提交，再离开路由；卸载时还会再捕获一次以防仍有改动。
  await persistSave();
  router.push(projectId.value ? `/studio/${projectId.value}` : '/');
}
</script>

<style scoped>
.player { height: 100vh; display: flex; gap: 16px; padding: 20px; align-items: flex-start; justify-content: center; }
.screen { position: relative; background: #000; border-radius: 12px; overflow: hidden; border: 1px solid var(--border); display: flex; flex-direction: column; min-height: 0; }
.screen.horizontal { width: min(860px, 70vw); aspect-ratio: 16/9; }
.screen.vertical { width: min(380px, 40vw); aspect-ratio: 9/16; }
.viewport { position: relative; flex: 1; min-height: 0; overflow: hidden; background: #000; }
.viewport :deep(.tp) { height: 100%; }
.frame { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000; }
.legacy-video { z-index: 1; }
.stage-ui { position: absolute; inset: 0; z-index: 20; pointer-events: none; overflow: hidden; }
.stage-ui.with-timeline { bottom: 42px; }
.stage-ui.with-legacy-controls { bottom: 48px; }
.caption { position: absolute; left: 0; right: 0; bottom: 0; background: linear-gradient(transparent, rgba(0,0,0,.85)); padding: 40px 24px 20px; pointer-events: none; }
.scene-tag { color: var(--dim); font-size: 12px; font-family: monospace; }
.line { color: #fff; margin: 6px 0 0; font-size: 16px; text-shadow: 0 1px 4px #000; }
.hud { position: absolute; top: 12px; left: 12px; display: flex; gap: 6px; flex-wrap: wrap; }
.qte-overlay { position: absolute; inset: 0; background: rgba(0,0,0,.55); display: flex; align-items: center; justify-content: center; pointer-events: auto; }
.qte-box { text-align: center; padding: 30px 40px; background: rgba(23,26,33,.95); border: 2px solid var(--warn); border-radius: 12px; cursor: pointer; user-select: none; }
.qte-box p { font-size: 20px; margin: 0 0 12px; color: var(--warn); }
.qte-bar { width: 240px; height: 8px; background: #0c0e12; border-radius: 4px; overflow: hidden; margin: 0 auto 8px; }
.qte-fill { height: 100%; background: var(--warn); transition: width .05s linear; }
.options { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; background: rgba(0,0,0,.45); pointer-events: auto; overflow-y: auto; padding: 16px; }
.choice { min-width: 220px; padding: 12px 20px; font-size: 15px; border-radius: 8px; background: rgba(23,26,33,.92); border: 1px solid var(--accent); color: var(--text); }
.choice:hover:not(:disabled) { background: var(--accent); }
.choice:disabled { border-color: var(--border); opacity: .6; }
.next { position: absolute; right: 16px; bottom: 90px; border-radius: 20px; padding: 8px 18px; pointer-events: auto; }
.ending-mark { text-align: center; color: var(--warn); }
.ending-mark p { margin: 0 0 8px; }
.path { width: 260px; flex-shrink: 0; display: flex; flex-direction: column; gap: 8px; max-height: calc(100vh - 40px); overflow-y: auto; }
.step { font-size: 13px; }
.acc-text { color: var(--accent); }
.row { display: flex; gap: 8px; margin-top: 8px; }
.loading { color: var(--dim); padding: 60px; text-align: center; }
.error-screen { color: #ffb3b3; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.dialog-overlay { position: absolute; inset: 0; background: rgba(0,0,0,.6); display: flex; align-items: center; justify-content: center; pointer-events: auto; padding: 10px; }
.dialog-box { width: min(480px, 90%); max-height: 90%; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; display: flex; flex-direction: column; padding: 16px; gap: 10px; min-height: 0; }
.dialog-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.dialog-offline-note { margin: 0; color: var(--warn); font-size: 12px; line-height: 1.5; }
.dialog-history { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; min-height: 100px; }
.msg { padding: 8px 12px; border-radius: 10px; font-size: 14px; max-width: 85%; }
.msg.npc { background: #22262f; align-self: flex-start; }
.msg.user { background: var(--accent); align-self: flex-end; }
.dialog-input { display: flex; gap: 8px; flex-wrap: wrap; }
.dialog-input input { flex: 1; min-width: 120px; }
.dialog-input button:disabled { opacity: .45; cursor: not-allowed; }
.mode-bar { flex-shrink: 0; height: 28px; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 12px; font-size: 11px; color: var(--dim); background: #10131a; border-top: 1px solid var(--border); white-space: nowrap; overflow: hidden; }
.mode-release { color: #9fd8ff; }
.mode-draft { color: var(--warn); }
.mode-hint { overflow: hidden; text-overflow: ellipsis; }
@media (max-width: 760px) {
  .player { flex-direction: column; align-items: center; padding: 10px; gap: 10px; height: auto; min-height: 100vh; }
  .screen.horizontal { width: min(96vw, 860px); }
  .screen.vertical { width: min(92vw, 380px); }
  .path { width: min(96vw, 860px); max-height: none; }
}
</style>
