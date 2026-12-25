/**
 * Mock 剧本流水线（方案 §2.1 六级流程的 ②③④⑤）：
 * 真实环境换成 LLM + JSON Schema 约束输出；Mock 版用模板生成结构合法的内容，
 * 保证全链路（策划案→大纲→剧本→剧情树）可开发可测试。
 */
import { nanoid } from 'nanoid';
import type { Plan, Outline, StoryNode, StoryOption, Dialogue } from '@interactive-studio/shared';

const GENRES = ['悬疑推理', '都市情感', '古风武侠'];
const TONES = ['冷峻写实', '温暖治愈', '紧张压抑'];

export function mockPlans(idea: string): Omit<Plan, 'id' | 'projectId'>[] {
  return GENRES.map((genre, i) => ({
    genre,
    tone: TONES[i],
    scale: ['短篇（8-12 节点）', '中篇（15-20 节点）', '短篇（6-10 节点）'][i],
    synopsis: `以「${idea}」为核心的${genre}故事：主角被卷入事件，在关键抉择中走向不同结局。`,
    interactivityFocus: ['关键抉择驱动', '线索探索驱动', '情感关系驱动'][i],
    selected: false,
  }));
}

export function mockOutline(idea: string, plan: Plan, answers: { question: string; answer: string }[]): Outline {
  return {
    projectId: '',
    premise: `${plan.synopsis}（基调：${plan.tone}）`,
    mainline: ['开场建立悬念', '主角介入调查', '发现关键线索', '真相逼近·分支点', '结局'],
    endings: ['真相大白', '遗憾收场', '开放式悬念'],
    qa: answers,
  };
}

export function mockOutlineQuestions(plan: Plan): string[] {
  return [
    `你更倾向哪种结局风格？（如：${plan.tone}收束 / 开放式）`,
    '希望分支点出现在故事的什么位置？（前段/中段/后段）',
    '主角的失败结局应该有多沉重？',
  ];
}

/**
 * Mock 剧本 → 剧情树：4 节点骨架（开场 → 两个分支 → 汇合结局 + 隐藏结局），
 * 对白里带 @角色 引用，供下游资产/装配链路消费。
 */
export function mockStoryNodes(projectId: string, idea: string, characterName: string): StoryNode[] {
  const dlg = (text: string): Dialogue[] => [{ characterAssetId: null, text }];
  const node = (partial: Omit<StoryNode, 'id' | 'projectId' | 'status' | 'shotScript' | 'storyboardUrl' | 'videoUrl' | 'interactions'>): StoryNode => ({
    id: nanoid(10), projectId, status: 'draft',
    shotScript: null, storyboardUrl: null, videoUrl: null,
    interactions: [],
    ...partial,
  });

  const opening = node({
    sceneNo: '1.1', title: '开场',
    sceneDesc: `${idea}。雨夜，城市霓虹映在积水上，@主角 独自站在街口。`,
    dialogues: dlg('有些事情，一旦开始就没有回头路。'),
    options: [], isStart: true, isEnding: false,
    position: { x: 0, y: 0 },
  });
  const branchA = node({
    sceneNo: '1.2', title: '追查线索',
    sceneDesc: `@主角 走进旧仓库，手电扫过墙上的符号。`,
    dialogues: dlg('这些符号……我见过。'),
    options: [], isStart: false, isEnding: false,
    position: { x: -220, y: 200 },
  });
  const branchB = node({
    sceneNo: '1.3', title: '转身离开',
    sceneDesc: `@主角 拦下一辆出租车，后视镜里的人影越来越近。`,
    dialogues: dlg('师傅，麻烦开快点。'),
    options: [], isStart: false, isEnding: false,
    position: { x: 220, y: 200 },
  });
  const ending1 = node({
    sceneNo: '2.1', title: '结局·真相',
    sceneDesc: `天亮，@主角 站在天台，手里握着那枚符号徽章。`,
    dialogues: dlg('原来从一开始，答案就在我身上。'),
    options: [], isStart: false, isEnding: true,
    position: { x: -220, y: 420 },
  });
  const ending2 = node({
    sceneNo: '2.2', title: '结局·悬念',
    sceneDesc: '出租车驶入隧道，灯光一明一暗，后座的身影消失了。',
    dialogues: dlg('（后视镜里空无一人）'),
    options: [], isStart: false, isEnding: true,
    position: { x: 220, y: 420 },
  });

  const opt = (text: string, target: string): StoryOption => ({ id: nanoid(8), text, targetNodeId: target });
  opening.options = [opt('追查下去', branchA.id), opt('就此收手', branchB.id)];
  branchA.options = [opt('揭开真相', ending1.id)];
  branchB.options = [opt('接受未知', ending2.id)];

  // M4 示例：branchA 挂一个 QTE（手电快没电时限时点击）
  branchA.interactions = [{
    kind: 'qte', durationMs: 3000, prompt: '手电滑落！快捡起来！',
    onSuccess: ending1.id, onFail: ending2.id,
  }];

  return [opening, branchA, branchB, ending1, ending2];
}
