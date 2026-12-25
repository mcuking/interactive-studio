/**
 * 内容审核（方案 §10.1）：机审 Mock 版。
 * 真实环境接内容安全模型（文本/图/视频抽帧）；Mock 版用关键词表走通
 * 「机审打标 → 通过/驳回 → 人审队列」的状态机。
 */
import type { StoryNode } from '@interactive-studio/shared';

// 极简示例词表（真实环境是安全模型，不是关键词）
const BLOCKED_WORDS = ['赌博', '毒品交易教程', '恐怖主义'];

export interface ReviewResult {
  status: 'approved' | 'rejected';
  notes: string[];
}

export function machineReview(title: string, synopsis: string, nodes: StoryNode[]): ReviewResult {
  const notes: string[] = [];
  const texts: [string, string][] = [
    ['标题', title], ['简介', synopsis],
    ...nodes.flatMap((n): [string, string][] => [
      [`节点${n.sceneNo}场景`, n.sceneDesc],
      ...n.dialogues.map((d, i): [string, string] => [`节点${n.sceneNo}对白${i + 1}`, d.text]),
      ...n.options.map((o): [string, string] => [`节点${n.sceneNo}选项`, o.text]),
    ]),
  ];
  for (const [where, text] of texts) {
    for (const w of BLOCKED_WORDS) {
      if (text.includes(w)) notes.push(`${where}命中敏感词「${w}」`);
    }
  }
  // 结构性检查：无画面节点过多
  const emptyVisual = nodes.filter(n => !n.storyboardUrl && !n.videoUrl);
  if (emptyVisual.length > nodes.length / 2) {
    notes.push(`${emptyVisual.length}/${nodes.length} 个节点缺少画面（示意图/视频），建议先生成再发布`);
  }
  return { status: notes.length ? 'rejected' : 'approved', notes };
}
