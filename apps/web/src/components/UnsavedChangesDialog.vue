<template>
  <Teleport to="body">
    <div class="unsaved-backdrop" @click.self="$emit('cancel')">
      <div
        class="unsaved-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-dialog-title"
        aria-describedby="unsaved-dialog-message"
        data-testid="timeline-unsaved-dialog"
      >
        <h3 id="unsaved-dialog-title">{{ prompt.title }}</h3>
        <p id="unsaved-dialog-message">{{ prompt.message }}</p>
        <div class="unsaved-actions">
          <button ref="cancelButton" class="ghost" data-testid="timeline-unsaved-cancel" @click="$emit('cancel')">继续编辑</button>
          <button class="danger" data-testid="timeline-unsaved-confirm" @click="$emit('confirm')">{{ prompt.confirmLabel }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { DiscardPrompt } from '../unsaved-guard';

const props = defineProps<{ prompt: DiscardPrompt }>();
const emit = defineEmits<{ (e: 'confirm'): void; (e: 'cancel'): void }>();
const cancelButton = ref<HTMLButtonElement | null>(null);

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  emit('cancel');
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown);
  // 默认聚焦“继续编辑”，避免误按 Enter 直接丢弃草稿。
  await nextTick();
  cancelButton.value?.focus();
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<style scoped>
.unsaved-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(5, 6, 9, .72);
}
.unsaved-dialog {
  width: min(440px, 100%);
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--panel);
  box-shadow: 0 18px 48px rgba(0, 0, 0, .48);
}
.unsaved-dialog h3 { margin: 0 0 10px; font-size: 17px; }
.unsaved-dialog p { margin: 0; color: var(--text); font-size: 13px; line-height: 1.65; }
.unsaved-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
</style>
