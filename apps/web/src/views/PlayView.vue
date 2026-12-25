<template>
  <div class="player" v-if="current">
    <div class="screen" :class="projectAspect">
      <img v-if="visual" :src="visual" class="frame" />
      <div class="caption">
        <div class="scene-tag">{{ current.sceneNo }} · {{ current.title }}</div>
        <p v-for="(d, i) in current.dialogues" :key="i" class="line">{{ d.text }}</p>
      </div>

      <div v-if="showOptions" class="options">
        <button
          v-for="o in current.options" :key="o.id"
          class="choice" @click="choose(o.id)"
        >{{ o.text }}</button>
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
      <button class="ghost" @click="back">← 返回工作台</button>
    </aside>
  </div>
  <div v-else class="loading">加载中…</div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import type { StoryNode, Project } from '@interactive-studio/shared';

const route = useRoute();
const router = useRouter();
const projectId = route.params.id as string;

const nodes = ref<StoryNode[]>([]);
const current = ref<StoryNode | null>(null);
const showOptions = ref(false);
const path = ref<{ nodeId: string; title: string; choiceText?: string }[]>([]);
const aspect = ref('16:9');

const visual = computed(() => current.value?.videoUrl ?? current.value?.storyboardUrl ?? null);
const projectAspect = computed(() => aspect.value === '9:16' ? 'vertical' : 'horizontal');

onMounted(async () => {
  const [play, proj] = await Promise.all([
    api.get<{ nodes: StoryNode[]; entryNodeId: string }>(`/projects/${projectId}/play`),
    api.get<Project>(`/projects/${projectId}`),
  ]);
  nodes.value = play.nodes;
  aspect.value = proj.aspect;
  enter(play.entryNodeId);
});

function enter(nodeId: string, choiceText?: string) {
  const n = nodes.value.find(x => x.id === nodeId);
  if (!n) return;
  current.value = n;
  showOptions.value = false;
  path.value.push({ nodeId: n.id, title: `${n.sceneNo} ${n.title}`, choiceText });
}

/** 模拟播放：片段"播完"后出现选项（真实环境按视频时长定时） */
function advance() {
  if (!current.value) return;
  if (current.value.isEnding || current.value.options.length > 0) {
    showOptions.value = true;
  }
}

function choose(optionId: string) {
  const opt = current.value?.options.find(o => o.id === optionId);
  if (!opt) return;
  if (opt.targetNodeId) {
    enter(opt.targetNodeId, opt.text);
  } else {
    // 顺序往下：取画布中下一个（按 y 排序的近似）
    const next = nodes.value
      .filter(n => n.position.y > current.value!.position.y)
      .sort((a, b) => a.position.y - b.position.y)[0];
    if (next) enter(next.id, opt.text);
    else showOptions.value = true;
  }
}

function restart() {
  path.value = [];
  const start = nodes.value.find(n => n.isStart);
  if (start) enter(start.id);
}
function back() { router.push(`/studio/${projectId}`); }
</script>

<style scoped>
.player { height: 100vh; display: flex; gap: 16px; padding: 20px; align-items: flex-start; justify-content: center; }
.screen {
  position: relative; background: #000; border-radius: 12px; overflow: hidden;
  border: 1px solid var(--border);
}
.screen.horizontal { width: min(860px, 70vw); aspect-ratio: 16/9; }
.screen.vertical { width: min(380px, 40vw); aspect-ratio: 9/16; }
.frame { width: 100%; height: 100%; object-fit: cover; }
.caption {
  position: absolute; left: 0; right: 0; bottom: 0;
  background: linear-gradient(transparent, rgba(0,0,0,.85));
  padding: 40px 24px 20px;
}
.scene-tag { color: var(--dim); font-size: 12px; font-family: monospace; }
.line { color: #fff; margin: 6px 0 0; font-size: 16px; text-shadow: 0 1px 4px #000; }
.options {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 12px; background: rgba(0,0,0,.45);
}
.choice {
  min-width: 220px; padding: 12px 20px; font-size: 15px; border-radius: 8px;
  background: rgba(23,26,33,.92); border: 1px solid var(--accent); color: var(--text);
}
.choice:hover { background: var(--accent); }
.next {
  position: absolute; right: 16px; bottom: 90px; border-radius: 20px; padding: 8px 18px;
}
.ending-mark { text-align: center; color: var(--warn); }
.path { width: 260px; flex-shrink: 0; display: flex; flex-direction: column; gap: 8px; }
.step { font-size: 13px; }
.acc-text { color: var(--accent); }
.loading { color: var(--dim); padding: 60px; text-align: center; }
</style>
