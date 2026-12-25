<template>
  <div class="home">
    <header>
      <h1>Interactive Studio</h1>
      <p class="muted">AI 互动影游创作平台 · 剧本 → 资产 → 分镜 → 视频 → 互动 → 发布</p>
    </header>

    <section class="card create">
      <h2>创建项目</h2>
      <input v-model="title" placeholder="作品标题，如：雨夜追凶" />
      <textarea v-model="idea" rows="3" placeholder="一句话创意，如：侦探在雨夜发现一枚神秘符号，被卷入十年前的悬案"></textarea>
      <div class="row">
        <select v-model="aspect">
          <option value="16:9">16:9 横屏</option>
          <option value="9:16">9:16 竖屏</option>
        </select>
        <input v-model="style" placeholder="全局画风，如：冷峻电影感" />
        <button :disabled="!title || !idea || creating" @click="create">
          {{ creating ? '创建中…' : '创建' }}
        </button>
      </div>
    </section>

    <section v-if="feed.length">
      <h2>作品广场</h2>
      <div class="grid">
        <div v-for="r in feed" :key="r.id" class="card proj" @click="playRelease(r.id)">
          <div v-if="r.coverUrl" class="cover"><img :src="r.coverUrl" /></div>
          <div class="title">{{ r.title }}</div>
          <div class="muted">{{ r.synopsis }}</div>
          <div class="meta"><span class="tag ok">v{{ r.version }} 已上架</span></div>
        </div>
      </div>
    </section>

    <section>
      <h2>我的项目</h2>
      <div class="grid">
        <div v-for="p in projects" :key="p.id" class="card proj" @click="open(p.id)">
          <div class="title">{{ p.title }}</div>
          <div class="muted">{{ p.idea }}</div>
          <div class="meta">
            <span class="tag acc">{{ p.aspect }}</span>
            <span class="tag">{{ p.style }}</span>
            <span class="muted">{{ new Date(p.updatedAt).toLocaleString() }}</span>
          </div>
        </div>
        <p v-if="!projects.length" class="muted">还没有项目，先创建一个吧。</p>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';
import type { Project } from '@interactive-studio/shared';

interface FeedItem { id: string; projectId: string; title: string; synopsis: string; coverUrl: string | null; version: number }

const router = useRouter();
const projects = ref<Project[]>([]);
const feed = ref<FeedItem[]>([]);
const title = ref('');
const idea = ref('');
const aspect = ref<'16:9' | '9:16'>('16:9');
const style = ref('写实电影感');
const creating = ref(false);

onMounted(async () => {
  [projects.value, feed.value] = await Promise.all([
    api.get<Project[]>('/projects'),
    api.get<FeedItem[]>('/feed'),
  ]);
});

async function create() {
  creating.value = true;
  try {
    const p = await api.post<Project>('/projects', {
      title: title.value, idea: idea.value, aspect: aspect.value, style: style.value,
    });
    router.push(`/studio/${p.id}`);
  } finally {
    creating.value = false;
  }
}
function open(id: string) { router.push(`/studio/${id}`); }
function playRelease(id: string) { router.push(`/release/${id}`); }
</script>

<style scoped>
.home { max-width: 960px; margin: 0 auto; padding: 40px 24px; }
header h1 { margin: 0; font-size: 28px; }
header { margin-bottom: 28px; }
.create { display: flex; flex-direction: column; gap: 10px; margin-bottom: 28px; }
.create .row { display: flex; gap: 10px; }
.create select { width: 130px; flex-shrink: 0; }
.create button { flex-shrink: 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 12px; }
.proj { cursor: pointer; transition: border-color .15s; }
.proj:hover { border-color: var(--accent); }
.proj .title { font-size: 16px; font-weight: 600; margin-bottom: 6px; }
.proj .meta { display: flex; gap: 6px; align-items: center; margin-top: 10px; }
.cover { margin: -14px -14px 10px; }
.cover img { width: 100%; height: 120px; object-fit: cover; border-radius: 10px 10px 0 0; display: block; }
section { margin-bottom: 28px; }
</style>
