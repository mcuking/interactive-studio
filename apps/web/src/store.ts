/** 项目级状态：当前项目、节点树、资产、任务队列 */
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from './api';
import type { Project, StoryNode, Asset, GenerationTask } from '@interactive-studio/shared';

export const useStudioStore = defineStore('studio', () => {
  const project = ref<Project | null>(null);
  const nodes = ref<StoryNode[]>([]);
  const assets = ref<Asset[]>([]);
  const tasks = ref<GenerationTask[]>([]);

  async function loadAll(projectId: string) {
    const [p, ns, as, ts] = await Promise.all([
      api.get<Project>(`/projects/${projectId}`),
      api.get<StoryNode[]>(`/projects/${projectId}/nodes`),
      api.get<Asset[]>(`/projects/${projectId}/assets`),
      api.get<GenerationTask[]>(`/projects/${projectId}/tasks`),
    ]);
    project.value = p;
    nodes.value = ns;
    assets.value = as;
    tasks.value = ts;
  }

  async function refreshNodes(pid: string) { nodes.value = await api.get(`/projects/${pid}/nodes`); }
  async function refreshAssets(pid: string) { assets.value = await api.get(`/projects/${pid}/assets`); }
  async function refreshTasks(pid: string) { tasks.value = await api.get(`/projects/${pid}/tasks`); }

  return { project, nodes, assets, tasks, loadAll, refreshNodes, refreshAssets, refreshTasks };
});
