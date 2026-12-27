/**
 * 存储层：SQLite 单文件，零配置起步。
 * 所有实体以 JSON 文档存 rows 表，业务索引列单独抽出。
 * 规模上来后可平滑迁 PG（数据访问都收在 store.ts 一个文件里）。
 */
import Database from 'better-sqlite3';
import { nanoid } from 'nanoid';
import type {
  Project, Plan, Outline, Script, StoryNode, Asset, GenerationTask, Release, SaveData,
  Timeline, PlayStats, ExportJob,
} from '@interactive-studio/shared';
import type { StoredExportJob } from './export-types.js';

const db = new Database(process.env.DB_PATH || 'interactive-studio.db');
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS outlines (
  project_id TEXT PRIMARY KEY, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scripts (
  project_id TEXT PRIMARY KEY, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, status TEXT NOT NULL,
  kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nodes_project ON nodes(project_id);
CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id, status);
CREATE TABLE IF NOT EXISTS releases (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, version INTEGER NOT NULL,
  data TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS saves (
  id TEXT PRIMARY KEY, release_id TEXT NOT NULL, player_key TEXT NOT NULL,
  data TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_releases_project ON releases(project_id);
CREATE INDEX IF NOT EXISTS idx_saves ON saves(release_id, player_key);
CREATE TABLE IF NOT EXISTS timelines (
  node_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stats (
  release_id TEXT PRIMARY KEY, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, status TEXT NOT NULL,
  kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exports_project ON exports(project_id, created_at);
`);

function get<T>(sql: string, ...args: unknown[]): T | null {
  const row = db.prepare(sql).get(...args) as { data: string } | undefined;
  return row ? JSON.parse(row.data) as T : null;
}
function all<T>(sql: string, ...args: unknown[]): T[] {
  const rows = db.prepare(sql).all(...args) as { data: string }[];
  return rows.map(r => JSON.parse(r.data) as T);
}

export const store = {
  // Project
  createProject(p: Omit<Project, 'id' | 'createdAt' | 'updatedAt'>): Project {
    const now = Date.now();
    const project: Project = { ...p, id: nanoid(10), createdAt: now, updatedAt: now };
    db.prepare('INSERT INTO projects (id, data, updated_at) VALUES (?, ?, ?)')
      .run(project.id, JSON.stringify(project), now);
    return project;
  },
  getProject: (id: string) => get<Project>('SELECT data FROM projects WHERE id = ?', id),
  listProjects: () => all<Project>('SELECT data FROM projects ORDER BY updated_at DESC'),
  updateProject(id: string, patch: Partial<Project>): Project | null {
    const cur = store.getProject(id);
    if (!cur) return null;
    const next = { ...cur, ...patch, id, updatedAt: Date.now() };
    db.prepare('UPDATE projects SET data = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(next), next.updatedAt, id);
    return next;
  },

  // Plan
  savePlans(projectId: string, plans: Omit<Plan, 'id' | 'projectId'>[]): Plan[] {
    db.prepare('DELETE FROM plans WHERE project_id = ?').run(projectId);
    const insert = db.prepare('INSERT INTO plans (id, project_id, data) VALUES (?, ?, ?)');
    const saved = plans.map(p => {
      const plan: Plan = { ...p, id: nanoid(10), projectId };
      insert.run(plan.id, projectId, JSON.stringify(plan));
      return plan;
    });
    return saved;
  },
  listPlans: (projectId: string) => all<Plan>('SELECT data FROM plans WHERE project_id = ?', projectId),
  selectPlan(projectId: string, planId: string): void {
    const plans = store.listPlans(projectId);
    const update = db.prepare('UPDATE plans SET data = ? WHERE id = ?');
    for (const p of plans) update.run(JSON.stringify({ ...p, selected: p.id === planId }), p.id);
  },

  // Outline / Script
  saveOutline(o: Outline): void {
    db.prepare('INSERT OR REPLACE INTO outlines (project_id, data) VALUES (?, ?)')
      .run(o.projectId, JSON.stringify(o));
  },
  getOutline: (projectId: string) => get<Outline>('SELECT data FROM outlines WHERE project_id = ?', projectId),
  saveScript(s: Script): void {
    db.prepare('INSERT OR REPLACE INTO scripts (project_id, data) VALUES (?, ?)')
      .run(s.projectId, JSON.stringify(s));
  },
  getScript: (projectId: string) => get<Script>('SELECT data FROM scripts WHERE project_id = ?', projectId),

  // StoryNode
  upsertNode(node: StoryNode): void {
    db.prepare('INSERT OR REPLACE INTO nodes (id, project_id, data) VALUES (?, ?, ?)')
      .run(node.id, node.projectId, JSON.stringify(node));
  },
  getNode: (id: string) => get<StoryNode>('SELECT data FROM nodes WHERE id = ?', id),
  listNodes: (projectId: string) => all<StoryNode>('SELECT data FROM nodes WHERE project_id = ?', projectId),
  deleteNode(id: string): void {
    db.prepare('DELETE FROM nodes WHERE id = ?').run(id);
  },
  replaceNodes(projectId: string, nodes: StoryNode[]): void {
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM nodes WHERE project_id = ?').run(projectId);
      const insert = db.prepare('INSERT INTO nodes (id, project_id, data) VALUES (?, ?, ?)');
      for (const n of nodes) insert.run(n.id, projectId, JSON.stringify(n));
    });
    tx();
  },

  // Asset
  upsertAsset(asset: Asset): void {
    db.prepare('INSERT OR REPLACE INTO assets (id, project_id, type, data) VALUES (?, ?, ?, ?)')
      .run(asset.id, asset.projectId, asset.type, JSON.stringify(asset));
  },
  getAsset: (id: string) => get<Asset>('SELECT data FROM assets WHERE id = ?', id),
  listAssets: (projectId: string) => all<Asset>('SELECT data FROM assets WHERE project_id = ?', projectId),
  deleteAsset(id: string): void {
    db.prepare('DELETE FROM assets WHERE id = ?').run(id);
  },

  // Task
  createTask(t: Omit<GenerationTask, 'id' | 'createdAt' | 'status' | 'progress'>): GenerationTask {
    const task: GenerationTask = {
      ...t, id: nanoid(10), status: 'queued', progress: 0, createdAt: Date.now(),
    };
    db.prepare('INSERT INTO tasks (id, project_id, status, kind, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(task.id, task.projectId, task.status, task.kind, JSON.stringify(task), task.createdAt);
    return task;
  },
  getTask: (id: string) => get<GenerationTask>('SELECT data FROM tasks WHERE id = ?', id),
  listTasks: (projectId: string) =>
    all<GenerationTask>('SELECT data FROM tasks WHERE project_id = ? ORDER BY created_at DESC', projectId),
  updateTask(id: string, patch: Partial<GenerationTask>): GenerationTask | null {
    const cur = store.getTask(id);
    if (!cur) return null;
    const next = { ...cur, ...patch, id };
    db.prepare('UPDATE tasks SET status = ?, data = ? WHERE id = ?')
      .run(next.status, JSON.stringify(next), id);
    return next;
  },
  nextQueuedTask(): GenerationTask | null {
    return get<GenerationTask>(
      "SELECT data FROM tasks WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1");
  },

  // Release（不可变快照）
  createRelease(projectId: string, data: Omit<Release, 'id' | 'projectId' | 'version' | 'createdAt'>): Release {
    const latest = get<Release>(
      'SELECT data FROM releases WHERE project_id = ? ORDER BY version DESC LIMIT 1', projectId);
    const version = (latest?.version ?? 0) + 1;
    const release: Release = {
      ...data, id: nanoid(10), projectId, version, createdAt: Date.now(),
    };
    db.prepare('INSERT INTO releases (id, project_id, version, data, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(release.id, projectId, version, JSON.stringify(release), release.createdAt);
    return release;
  },
  getRelease: (id: string) => get<Release>('SELECT data FROM releases WHERE id = ?', id),
  latestRelease(projectId: string): Release | null {
    return get<Release>('SELECT data FROM releases WHERE project_id = ? ORDER BY version DESC LIMIT 1', projectId);
  },

  // SaveData
  upsertSave(save: Omit<SaveData, 'id' | 'updatedAt'>): SaveData {
    const existing = get<SaveData>(
      'SELECT data FROM saves WHERE release_id = ? AND player_key = ?', save.releaseId, save.playerKey);
    const full: SaveData = existing
      ? { ...existing, state: save.state, updatedAt: Date.now() }
      : { ...save, id: nanoid(10), updatedAt: Date.now() };
    db.prepare('INSERT OR REPLACE INTO saves (id, release_id, player_key, data, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(full.id, full.releaseId, full.playerKey, JSON.stringify(full), full.updatedAt);
    return full;
  },
  getSave(releaseId: string, playerKey: string): SaveData | null {
    return get<SaveData>(
      'SELECT data FROM saves WHERE release_id = ? AND player_key = ?', releaseId, playerKey);
  },
  listSavesByRelease(releaseId: string): SaveData[] {
    return all<SaveData>('SELECT data FROM saves WHERE release_id = ?', releaseId);
  },

  // Timeline（剪辑器 EDL）
  getTimeline: (nodeId: string) =>
    get<Timeline>('SELECT data FROM timelines WHERE node_id = ?', nodeId),
  upsertTimeline(t: Timeline): void {
    db.prepare('INSERT OR REPLACE INTO timelines (node_id, data, updated_at) VALUES (?, ?, ?)')
      .run(t.nodeId, JSON.stringify(t), t.updatedAt);
  },
  /** 同步比较并递增单调版本，避免异步保存乱序或双端静默覆盖。expected 为 undefined 时保留旧客户端无条件写入行为。 */
  saveTimelineVersioned(t: Timeline, expected: number | undefined): { ok: true; timeline: Timeline } | { ok: false; current: Timeline | null } {
    return db.transaction(() => {
      const current = get<Timeline>('SELECT data FROM timelines WHERE node_id = ?', t.nodeId) ?? null;
      const currentVersion = current ? (current.version ?? 1) : 0;
      if (expected !== undefined && expected !== currentVersion) return { ok: false as const, current };
      const timeline: Timeline = { ...t, version: currentVersion + 1 };
      db.prepare('INSERT OR REPLACE INTO timelines (node_id, data, updated_at) VALUES (?, ?, ?)')
        .run(timeline.nodeId, JSON.stringify(timeline), timeline.updatedAt);
      return { ok: true as const, timeline };
    })();
  },

  // PlayStats（自增式聚合）
  bumpStats(releaseId: string, patch: { play?: boolean; completion?: boolean; optionId?: string }): PlayStats {
    const cur = store.getStats(releaseId) ?? {
      releaseId, plays: 0, completions: 0, optionCounts: {},
    };
    if (patch.play) cur.plays++;
    if (patch.completion) cur.completions++;
    if (patch.optionId) cur.optionCounts[patch.optionId] = (cur.optionCounts[patch.optionId] ?? 0) + 1;
    db.prepare('INSERT OR REPLACE INTO stats (release_id, data) VALUES (?, ?)')
      .run(releaseId, JSON.stringify(cur));
    return cur;
  },
  getStats(releaseId: string): PlayStats | null {
    return get<PlayStats>('SELECT data FROM stats WHERE release_id = ?', releaseId);
  },

  // 信息流：所有已上架 Release
  listPublishedReleases(): Release[] {
    return all<Release>("SELECT data FROM releases WHERE json_extract(data, '$.status') = 'approved'")
      .sort((a, b) => b.createdAt - a.createdAt);
  },
  updateReleaseStatus(id: string, status: Release['status'], notes: string[]): Release | null {
    const r = store.getRelease(id);
    if (!r) return null;
    const next = { ...r, status, reviewNotes: notes };
    db.prepare('UPDATE releases SET data = ? WHERE id = ?').run(JSON.stringify(next), id);
    return next;
  },

  // Export（真实成片任务；artifactFile 为内部字段，API 层剥离）
  insertExport(job: StoredExportJob): StoredExportJob {
    db.prepare('INSERT INTO exports (id, project_id, status, kind, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(job.id, job.projectId, job.status, job.kind, JSON.stringify(job), job.createdAt);
    return job;
  },
  getExport: (id: string) => get<StoredExportJob>('SELECT data FROM exports WHERE id = ?', id),
  listExports(projectId: string): StoredExportJob[] {
    return all<StoredExportJob>('SELECT data FROM exports WHERE project_id = ? ORDER BY created_at DESC, rowid DESC', projectId);
  },
  listRecoverableExports(): StoredExportJob[] {
    return all<StoredExportJob>("SELECT data FROM exports WHERE status IN ('queued', 'running') ORDER BY created_at ASC, rowid ASC");
  },
  updateExport(id: string, patch: Partial<StoredExportJob>): StoredExportJob | null {
    const cur = store.getExport(id);
    if (!cur) return null;
    const next = { ...cur, ...patch, id } as StoredExportJob;
    db.prepare('UPDATE exports SET status = ?, data = ? WHERE id = ?')
      .run(next.status, JSON.stringify(next), id);
    return next;
  },
};

export { nanoid };
