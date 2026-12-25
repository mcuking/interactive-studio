<template>
  <div class="pipeline card">
    <h3>剧本流水线</h3>
    <ol class="steps">
      <li :class="{ active: step === 'plans', done: hasSelectedPlan }">
        <span>① 策划案</span>
      </li>
      <li :class="{ active: step === 'outline', done: hasOutline }"><span>② 大纲</span></li>
      <li :class="{ active: step === 'script', done: hasScript }"><span>③ 剧本·剧情树</span></li>
    </ol>

    <!-- ① 策划案 -->
    <div v-if="step === 'plans'" class="stage">
      <button :disabled="loading" @click="genPlans">{{ plans.length ? '重新生成 3 份策划案' : '生成 3 份策划案' }}</button>
      <div v-for="p in plans" :key="p.id" class="plan" :class="{ sel: p.selected }" @click="selectPlan(p.id)">
        <div class="row"><b>{{ p.genre }}</b><span class="tag">{{ p.tone }}</span><span class="tag">{{ p.scale }}</span></div>
        <p class="muted">{{ p.synopsis }}</p>
        <p class="muted">互动设计：{{ p.interactivityFocus }}</p>
      </div>
      <button v-if="hasSelectedPlan" @click="step = 'outline'">下一步：大纲 →</button>
    </div>

    <!-- ② 大纲 -->
    <div v-else-if="step === 'outline'" class="stage">
      <template v-if="!hasOutline">
        <p class="muted">回答几个关键问题，AI 据此生成互动叙事大纲：</p>
        <div v-for="(q, i) in questions" :key="i" class="q">
          <div class="muted">{{ q }}</div>
          <input v-model="answers[i]" placeholder="你的回答（可留空用默认）" />
        </div>
        <button :disabled="loading" @click="genOutline">生成大纲</button>
      </template>
      <template v-else>
        <div class="outline">
          <p><b>故事前提</b></p><p class="muted">{{ outline?.premise }}</p>
          <p><b>主线</b></p>
          <p v-for="(m, i) in outline?.mainline" :key="i" class="muted">{{ i + 1 }}. {{ m }}</p>
          <p><b>结局方向</b></p>
          <p v-for="(e, i) in outline?.endings" :key="i" class="muted">· {{ e }}</p>
        </div>
        <button :disabled="loading" @click="genScript">生成剧本与剧情树 →</button>
      </template>
    </div>

    <!-- ③ 剧本完成 -->
    <div v-else class="stage">
      <p class="muted">剧情树已生成，在画布上编辑节点/分支，右侧可跑生成流水线。</p>
      <button class="ghost" @click="step = 'plans'">← 返回重新规划（会重置剧情树）</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '../api';
import type { Plan, Outline, StoryNode, Script } from '@interactive-studio/shared';

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ (e: 'tree-generated'): void }>();

const step = ref<'plans' | 'outline' | 'script'>('plans');
const plans = ref<Plan[]>([]);
const outline = ref<Outline | null>(null);
const questions = ref<string[]>([]);
const answers = ref<string[]>([]);
const loading = ref(false);
const hasSelectedPlan = ref(false);
const hasOutline = ref(false);
const hasScript = ref(false);

onMounted(async () => {
  plans.value = await api.get<Plan[]>(`/projects/${props.projectId}/plans`);
  hasSelectedPlan.value = plans.value.some(p => p.selected);
  try {
    outline.value = await api.get<Outline>(`/projects/${props.projectId}/outline`);
    hasOutline.value = true;
    step.value = 'script';
  } catch { /* 大纲未生成 */ }
  try {
    await api.get<Script>(`/projects/${props.projectId}/script`);
    hasScript.value = true;
    step.value = 'script';
  } catch { /* 剧本未生成 */ }
  if (hasSelectedPlan.value && !hasOutline.value) {
    step.value = 'outline';
    questions.value = await api.get<string[]>(`/projects/${props.projectId}/outline/questions`);
    answers.value = questions.value.map(() => '');
  }
});

async function genPlans() {
  loading.value = true;
  try {
    plans.value = await api.post<Plan[]>(`/projects/${props.projectId}/plans`);
  } finally { loading.value = false; }
}
async function selectPlan(id: string) {
  plans.value = await api.post<Plan[]>(`/projects/${props.projectId}/plans/${id}/select`);
  hasSelectedPlan.value = true;
  questions.value = await api.get<string[]>(`/projects/${props.projectId}/outline/questions`);
  answers.value = questions.value.map(() => '');
}
async function genOutline() {
  loading.value = true;
  try {
    const qa = questions.value.map((q, i) => ({ question: q, answer: answers.value[i] || '按你认为最合适的处理' }));
    outline.value = await api.post<Outline>(`/projects/${props.projectId}/outline`, { answers: qa });
    hasOutline.value = true;
  } finally { loading.value = false; }
}
async function genScript() {
  loading.value = true;
  try {
    await api.post<{ script: Script; nodes: StoryNode[] }>(`/projects/${props.projectId}/script`);
    hasScript.value = true;
    step.value = 'script';
    emit('tree-generated');
  } finally { loading.value = false; }
}
</script>

<style scoped>
.pipeline { margin-bottom: 12px; }
.steps { display: flex; gap: 14px; list-style: none; padding: 0; margin: 0 0 12px; }
.steps li { color: var(--dim); font-size: 13px; }
.steps li.active { color: var(--accent); font-weight: 600; }
.steps li.done { color: var(--ok); }
.stage { display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
.plan { border: 1px solid var(--border); border-radius: 8px; padding: 10px; width: 100%; cursor: pointer; }
.plan.sel { border-color: var(--accent); }
.plan .row { display: flex; gap: 8px; align-items: center; }
.plan p { margin: 6px 0 0; }
.q { width: 100%; }
.q input { margin-top: 4px; }
.outline p { margin: 4px 0; }
</style>
