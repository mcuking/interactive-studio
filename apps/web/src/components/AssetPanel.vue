<template>
  <div class="assets card">
    <h3>资产库</h3>
    <div class="row">
      <input v-model="name" placeholder="资产名（@引用名）" />
      <select v-model="type">
        <option value="character">角色</option>
        <option value="scene">场景</option>
        <option value="prop">道具</option>
      </select>
      <button :disabled="!name" @click="create">+ 建</button>
    </div>

    <div v-for="a in assets" :key="a.id" class="asset">
      <div class="head">
        <span class="tag acc">{{ typeText(a.type) }}</span>
        <b>@{{ a.name }}</b>
        <button class="ghost sm" @click="genImage(a)">定稿图</button>
        <button class="ghost sm danger-text" @click="del(a.id)">删</button>
      </div>
      <textarea v-model="a.description" rows="2" @blur="save(a)" placeholder="外貌/氛围描述，嵌套引用可写 @其他资产"></textarea>
      <div v-if="a.finalImages.length" class="imgs">
        <img
          v-for="img in a.finalImages" :key="img.id" :src="img.url"
          :class="{ primary: img.id === a.primaryImageId }"
          title="点击设为主图（@引用时作为参考图）"
          @click="setPrimary(a, img.id)"
        />
      </div>
      <p v-else class="muted">还没有定稿图，点「定稿图」生成。</p>
    </div>
    <p v-if="!assets.length" class="muted">暂无资产。生成剧本时会自动创建「主角」，也可以手动添加。</p>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { api } from '../api';
import type { Asset, AssetType } from '@interactive-studio/shared';

const props = defineProps<{ projectId: string; assets: Asset[] }>();
const emit = defineEmits<{ (e: 'changed'): void }>();

const name = ref('');
const type = ref<AssetType>('character');

function typeText(t: AssetType) {
  return { character: '角色', scene: '场景', prop: '道具' }[t];
}

async function create() {
  await api.post(`/projects/${props.projectId}/assets`, { name: name.value, type: type.value });
  name.value = '';
  emit('changed');
}
async function save(a: Asset) {
  await api.put(`/projects/${props.projectId}/assets/${a.id}`, { description: a.description });
}
async function genImage(a: Asset) {
  await api.post(`/projects/${props.projectId}/assets/${a.id}/generate-image`);
  emit('changed');
}
async function setPrimary(a: Asset, imgId: string) {
  await api.put(`/projects/${props.projectId}/assets/${a.id}`, { primaryImageId: imgId });
  emit('changed');
}
async function del(id: string) {
  await api.del(`/projects/${props.projectId}/assets/${id}`);
  emit('changed');
}
</script>

<style scoped>
.assets { display: flex; flex-direction: column; gap: 10px; overflow-y: auto; }
.row { display: flex; gap: 6px; }
.row select { width: 76px; flex-shrink: 0; }
.row button { flex-shrink: 0; }
.asset { border: 1px solid var(--border); border-radius: 8px; padding: 8px; }
.head { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; }
.head b { flex: 1; }
button.sm { padding: 2px 8px; font-size: 11px; }
.danger-text { color: var(--err); }
.imgs { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
.imgs img { width: 72px; height: 72px; object-fit: cover; border-radius: 6px; cursor: pointer; border: 2px solid transparent; }
.imgs img.primary { border-color: var(--ok); }
</style>
