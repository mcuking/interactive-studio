import { computed, ref } from 'vue';
import type { ExportJob } from '@interactive-studio/shared';
import { api } from './api';

type ExportKind = 'node' | 'project' | 'release';

/**
 * 导出面板的异步状态。每次项目切换、重新轮询或销毁都会作废旧请求；
 * 提交/取消失败与轮询失败分开保存，旧项目的慢响应不能清空新项目状态。
 */
export function createExportJobs() {
  const jobs = ref<ExportJob[]>([]);
  const actionError = ref('');
  const pollError = ref('');
  const notice = ref('');
  const busy = ref(false);
  const mounted = ref(false);
  const active = computed(() => jobs.value.some(j => j.status === 'queued' || j.status === 'running'));
  const error = computed(() => actionError.value || pollError.value);
  let projectId = '';
  let epoch = 0;
  let fetchSeq = 0;
  let actionSeq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const alive = (atEpoch: number) => mounted.value && epoch === atEpoch;
  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }
  function message(e: unknown) { return e instanceof Error ? e.message : String(e); }
  function schedule(atEpoch = epoch) {
    clearTimer();
    if (!alive(atEpoch) || !active.value) return;
    timer = setTimeout(() => {
      timer = null;
      if (alive(atEpoch)) void refresh();
    }, 800);
  }

  async function refresh() {
    if (!alive(epoch) || !projectId) return;
    const atEpoch = epoch;
    const requestId = ++fetchSeq;
    clearTimer();
    try {
      const next = await api.get<ExportJob[]>(`/projects/${encodeURIComponent(projectId)}/exports`);
      if (!alive(atEpoch) || requestId !== fetchSeq) return;
      if (!Array.isArray(next)) throw new Error('服务器返回的导出任务列表格式无效。');
      jobs.value = next;
      pollError.value = '';
      schedule(atEpoch);
    } catch (e) {
      if (!alive(atEpoch) || requestId !== fetchSeq) return;
      pollError.value = `读取导出任务失败：${message(e)}`;
      clearTimer();
      if (!alive(atEpoch)) return;
      timer = setTimeout(() => {
        timer = null;
        if (alive(atEpoch)) void refresh();
      }, 2500);
    }
  }

  function setProject(id: string) {
    if (id === projectId) return;
    epoch += 1;
    fetchSeq += 1;
    actionSeq += 1;
    projectId = id;
    clearTimer();
    jobs.value = [];
    actionError.value = '';
    pollError.value = '';
    notice.value = '';
    busy.value = false;
    if (mounted.value) void refresh();
  }

  function mount() {
    if (mounted.value) return;
    mounted.value = true;
    void refresh();
  }

  function dispose() {
    if (!mounted.value) return;
    mounted.value = false;
    epoch += 1;
    fetchSeq += 1;
    actionSeq += 1;
    clearTimer();
  }

  async function start(kind: ExportKind, nodeId: string | null | undefined, releaseId: string | undefined) {
    if (!mounted.value || busy.value || !projectId) return;
    if (kind === 'node' && !nodeId) return;
    if (kind === 'release' && !releaseId) return;
    const atEpoch = epoch;
    const actionId = ++actionSeq;
    const project = projectId;
    busy.value = true;
    actionError.value = '';
    notice.value = '';
    try {
      if (kind === 'node') {
        await api.post<ExportJob>(`/nodes/${encodeURIComponent(nodeId!)}/export`, { quality: '720p' });
        if (!alive(atEpoch) || actionId !== actionSeq) return;
        notice.value = '已提交当前节点导出。';
      } else {
        const release = kind === 'release' ? releaseId : undefined;
        await api.post<ExportJob>(`/projects/${encodeURIComponent(project)}/export`, {
          quality: '720p', ...(release ? { releaseId: release } : {}),
        });
        if (!alive(atEpoch) || actionId !== actionSeq) return;
        notice.value = kind === 'release' ? '已提交最新发布快照导出。' : '已提交项目草稿导出。';
      }
      await refresh();
    } catch (e) {
      if (alive(atEpoch) && actionId === actionSeq) actionError.value = `提交导出失败：${message(e)}`;
    } finally {
      if (alive(atEpoch) && actionId === actionSeq) busy.value = false;
    }
  }

  async function act(id: string, action: 'retry' | 'cancel') {
    if (!mounted.value || busy.value || !projectId) return;
    const atEpoch = epoch;
    const actionId = ++actionSeq;
    busy.value = true;
    actionError.value = '';
    try {
      await api.post<ExportJob>(`/exports/${encodeURIComponent(id)}/${action}`);
      if (!alive(atEpoch) || actionId !== actionSeq) return;
      notice.value = action === 'retry' ? '已创建新的重试任务，原任务记录保留。' : '已请求取消导出任务。';
      await refresh();
    } catch (e) {
      if (alive(atEpoch) && actionId === actionSeq) actionError.value = `操作失败：${message(e)}`;
    } finally {
      if (alive(atEpoch) && actionId === actionSeq) busy.value = false;
    }
  }

  return { jobs, error, pollError, notice, busy, active, refresh, setProject, mount, dispose, start, act };
}
