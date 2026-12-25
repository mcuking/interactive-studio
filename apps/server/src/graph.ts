/**
 * 剧情树图算法：环路检测 / 可达性 / 结局校验（§2.2 DAG 约束）
 * + 互动组件校验（§6：QTE 跳转、条件表达式变量声明）
 */
import type { StoryNode, VariableDecl } from '@interactive-studio/shared';
import { evalExpr } from '@interactive-studio/shared';

export interface TreeIssue {
  level: 'error' | 'warning';
  nodeId?: string;
  message: string;
}

/** 出边表：option.targetNodeId 为空表示顺序往下（解析为同 project 按 sceneNo 的下一个节点） */
export function buildEdges(nodes: StoryNode[]): Map<string, string[]> {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges = new Map<string, string[]>();
  for (const n of nodes) {
    const targets: string[] = [];
    for (const opt of n.options) {
      if (opt.targetNodeId && byId.has(opt.targetNodeId)) targets.push(opt.targetNodeId);
    }
    edges.set(n.id, targets);
  }
  return edges;
}

/** DFS 检测环，返回成环路径（无环返回 null） */
export function detectCycle(nodes: StoryNode[]): string[] | null {
  const edges = buildEdges(nodes);
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map<string, number>(nodes.map(n => [n.id, WHITE]));
  const stack: string[] = [];

  function dfs(u: string): string[] | null {
    color.set(u, GRAY);
    stack.push(u);
    for (const v of edges.get(u) ?? []) {
      if (color.get(v) === GRAY) {
        return [...stack.slice(stack.indexOf(v)), v];
      }
      if (color.get(v) === WHITE) {
        const r = dfs(v);
        if (r) return r;
      }
    }
    stack.pop();
    color.set(u, BLACK);
    return null;
  }

  for (const n of nodes) {
    if (color.get(n.id) === WHITE) {
      const r = dfs(n.id);
      if (r) return r;
    }
  }
  return null;
}

/** 校验整棵树：单起点、无环、全可达、无悬空引用、有结局、互动组件合法 */
export function validateTree(nodes: StoryNode[], variables: VariableDecl[] = []): TreeIssue[] {
  const issues: TreeIssue[] = [];
  if (nodes.length === 0) return issues;

  const byId = new Map(nodes.map(n => [n.id, n]));
  const starts = nodes.filter(n => n.isStart);
  if (starts.length === 0) issues.push({ level: 'error', message: '缺少开始节点' });
  if (starts.length > 1) issues.push({ level: 'error', message: `开始节点只能有一个，当前 ${starts.length} 个` });

  const cycle = detectCycle(nodes);
  if (cycle) {
    const names = cycle.map(id => byId.get(id)?.sceneNo ?? id).join(' → ');
    issues.push({ level: 'error', message: `检测到循环：${names}` });
  }

  // 悬空引用
  for (const n of nodes) {
    for (const opt of n.options) {
      if (opt.targetNodeId && !byId.has(opt.targetNodeId)) {
        issues.push({ level: 'error', nodeId: n.id, message: `节点 ${n.sceneNo} 的选项「${opt.text}」指向不存在的节点` });
      }
    }
  }

  // 可达性（从开始节点 BFS）
  if (starts.length === 1) {
    const edges = buildEdges(nodes);
    const visited = new Set<string>();
    const queue = [starts[0].id];
    while (queue.length) {
      const u = queue.shift()!;
      if (visited.has(u)) continue;
      visited.add(u);
      queue.push(...(edges.get(u) ?? []));
    }
    for (const n of nodes) {
      if (!visited.has(n.id)) {
        issues.push({ level: 'warning', nodeId: n.id, message: `节点 ${n.sceneNo}「${n.title}」从开始节点不可达` });
      }
    }
  }

  const endings = nodes.filter(n => n.isEnding);
  if (endings.length === 0) issues.push({ level: 'warning', message: '没有任何结局节点' });

  // 非结局节点必须至少有一条出边或顺序后继
  for (const n of nodes) {
    if (!n.isEnding && n.options.length === 0) {
      issues.push({ level: 'warning', nodeId: n.id, message: `节点 ${n.sceneNo} 非结局但没有选项/后继` });
    }
  }

  // 互动组件校验
  const varNames = new Set(variables.map(v => v.name));
  for (const n of nodes) {
    for (const it of n.interactions ?? []) {
      if (it.kind === 'qte') {
        for (const [label, target] of [['onSuccess', it.onSuccess], ['onFail', it.onFail]] as const) {
          if (!byId.has(target)) {
            issues.push({ level: 'error', nodeId: n.id, message: `节点 ${n.sceneNo} 的 QTE ${label} 指向不存在的节点` });
          }
        }
        if (it.durationMs < 500 || it.durationMs > 30000) {
          issues.push({ level: 'warning', nodeId: n.id, message: `节点 ${n.sceneNo} 的 QTE 时限 ${it.durationMs}ms 超出合理范围(0.5s~30s)` });
        }
      }
    }
    // 条件表达式引用的变量必须已声明
    for (const opt of n.options) {
      if (opt.condition) {
        try {
          evalExpr(opt.condition, Object.fromEntries(variables.map(v => [v.name, v.initial])));
        } catch (e) {
          issues.push({ level: 'error', nodeId: n.id, message: `节点 ${n.sceneNo} 选项「${opt.text}」条件表达式错误：${(e as Error).message}` });
        }
        void varNames;
      }
    }
  }
  return issues;
}
