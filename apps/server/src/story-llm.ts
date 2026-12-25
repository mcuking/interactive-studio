/**
 * LLM 真实剧本生成（对齐 mock-story.ts 的同函数签名，routes.ts 里按 USE_MOCK_LLM 分派）
 * 对应方案 §2.1：策划案 → 大纲 → 剧本，每步结构化输出 + 校验重试。
 */
import { generateStructured } from './llm.js';
import type { Plan, Outline, StoryNode, Dialogue, Effect } from '@interactive-studio/shared';
import { nanoid } from './store.js';

// ---------- 策划案（对齐 mockPlans 签名） ----------
const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    genre: { type: 'string', description: '题材，如悬疑推理' },
    tone: { type: 'string', description: '基调，如冷峻现实向' },
    scale: { type: 'string', description: '篇幅规模，如 8-12 节点' },
    synopsis: { type: 'string', description: '剧情简介，100 字内' },
    interactivityFocus: { type: 'string', description: '互动选择权设计说明' },
  },
  required: ['genre', 'tone', 'scale', 'synopsis', 'interactivityFocus'],
  additionalProperties: false,
};

export async function llmPlans(idea: string): Promise<Omit<Plan, 'id' | 'projectId'>[]> {
  const raw = await generateStructured<{ plans: (Omit<Plan, 'id' | 'projectId' | 'selected'> & { selected?: boolean })[] }>({
    system: '你是互动影游策划。基于用户创意给出 3 个方向明显不同的策划案（题材/基调/篇幅至少有一个维度不同）。输出 {"plans": [...]}。',
    user: `创意：${idea}`,
    schema: {
      type: 'object',
      properties: { plans: { type: 'array', items: PLAN_SCHEMA, minItems: 3, maxItems: 3 } },
      required: ['plans'],
      additionalProperties: false,
    },
    schemaName: 'plans',
  });
  return raw.plans.map(p => ({ ...p, selected: false }));
}

// ---------- 大纲前置提问（对齐 mockOutlineQuestions 签名） ----------
export async function llmOutlineQuestions(plan: Plan): Promise<string[]> {
  const raw = await generateStructured<{ questions: string[] }>({
    system: '你是互动影游策划。基于策划案提出 3-5 个会实质改变剧情走向的前置问题（核心悬念、主角动机、风格尺度等）。输出 {"questions": [...]}。',
    user: `策划案：${plan.synopsis}（${plan.genre}/${plan.tone}）`,
    schema: {
      type: 'object',
      properties: { questions: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 5 } },
      required: ['questions'],
      additionalProperties: false,
    },
    schemaName: 'outline_questions',
  });
  return raw.questions;
}

// ---------- 大纲（对齐 mockOutline 签名） ----------
const OUTLINE_SCHEMA = {
  type: 'object',
  properties: {
    premise: { type: 'string', description: '故事前提' },
    mainline: { type: 'array', items: { type: 'string' }, description: '主线节点摘要（按顺序）' },
    endings: { type: 'array', items: { type: 'string' }, description: '结局方向（至少 2 个）' },
  },
  required: ['premise', 'mainline', 'endings'],
  additionalProperties: false,
};

export async function llmOutline(idea: string, plan: Plan, answers: { question: string; answer: string }[]): Promise<Outline> {
  const qaText = answers.map(a => `Q: ${a.question}\nA: ${a.answer}`).join('\n');
  const raw = await generateStructured<Omit<Outline, 'projectId' | 'qa'>>({
    system: '你是互动影游编剧。生成故事大纲：一句话前提 + 主线节点摘要 + 至少 2 个结局方向。输出严格 JSON。',
    user: `创意：${idea}\n策划案：${plan.synopsis}（${plan.genre}/${plan.tone}）\n用户选择：\n${qaText}`,
    schema: OUTLINE_SCHEMA,
    schemaName: 'outline',
  });
  return { projectId: plan.projectId, ...raw, qa: answers };
}

// ---------- 剧本 → 剧情树（对齐 mockStoryNodes 签名） ----------
const STORY_SCHEMA = {
  type: 'object',
  properties: {
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          sceneNo: { type: 'string', description: '场号，如 1.1' },
          title: { type: 'string' },
          sceneDesc: { type: 'string', description: '场景描述' },
          dialogues: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                speaker: { type: 'string', description: '说话人名字；引用角色资产用 @名字' },
                text: { type: 'string' },
                emotion: { type: 'string', description: '情绪，如冷静/激动/悲伤；可空字符串' },
              },
              required: ['speaker', 'text', 'emotion'],
              additionalProperties: false,
            },
          },
          options: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: { type: 'string' },
                targetSceneNo: { type: 'string', description: '跳转到目标场号；空字符串表示顺序往下' },
                condition: { type: 'string', description: '条件表达式，如 courage >= 3；空字符串表示无条件' },
                effects: { type: 'array', items: { type: 'string' }, description: '效果，如 ["courage+1", "truth_found=true"]' },
              },
              required: ['text', 'targetSceneNo', 'condition', 'effects'],
              additionalProperties: false,
            },
            description: '玩家选项；结局节点为空数组',
          },
          isStart: { type: 'boolean' },
          isEnding: { type: 'boolean' },
        },
        required: ['sceneNo', 'title', 'sceneDesc', 'dialogues', 'options', 'isStart', 'isEnding'],
        additionalProperties: false,
      },
    },
    variables: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          type: { type: 'string', enum: ['number', 'boolean', 'string'] },
          initial: { type: ['number', 'boolean', 'string'] },
          label: { type: 'string' },
        },
        required: ['name', 'type', 'initial', 'label'],
        additionalProperties: false,
      },
    },
  },
  required: ['nodes', 'variables'],
  additionalProperties: false,
};

const STORY_SYSTEM = `你是互动影游编剧。输出严格 JSON。
硬性规则：
1. 剧情树是有向无环图（DAG），分支必须最终收束到结局节点，禁止成环。
2. 场号按 章.场 编号（1.1、1.2、2.1……），每章一幕。
3. 说话人引用角色资产时用 @名字，未声明的角色直接用名字。
4. 选项的 targetSceneNo 必须是已存在的场号；结局节点 options 为空数组。
5. 恰有一个 isStart=true 节点，所有节点从起点可达。
6. 变量在 variables 里声明后才能在 condition/effects 里用。
7. 全剧至少 2 个结局（isEnding=true）。`;

function parseEffect(text: string): Effect | null {
  const add = /^(\w+)\s*([+-])\s*(\d+)$/.exec(text.trim());
  if (add) return { op: 'add', variable: add[1], delta: (add[2] === '+' ? 1 : -1) * Number(add[3]) };
  const set = /^(\w+)\s*=\s*(.+)$/.exec(text.trim());
  if (!set) return null;
  const raw = set[2].trim();
  const value = raw === 'true' ? true : raw === 'false' ? false : isNaN(Number(raw)) ? raw.replace(/^["']|["']$/g, '') : Number(raw);
  return { op: 'set', variable: set[1], value };
}

export async function llmStoryNodes(
  projectId: string,
  outline: Outline,
  characterAssets: { id: string; name: string }[],
): Promise<{ nodes: StoryNode[]; variables: { name: string; type: 'number' | 'boolean' | 'string'; initial: number | boolean | string; label: string }[] }> {
  const assetNames = characterAssets.map(a => `@${a.name}`).join('、') || '（暂无角色资产）';
  const raw = await generateStructured<{
    nodes: {
      sceneNo: string; title: string; sceneDesc: string;
      dialogues: { speaker: string; text: string; emotion: string }[];
      options: { text: string; targetSceneNo: string; condition: string; effects: string[] }[];
      isStart: boolean; isEnding: boolean;
    }[];
    variables: { name: string; type: 'number' | 'boolean' | 'string'; initial: number | boolean | string; label: string }[];
  }>({
    system: STORY_SYSTEM,
    user: `大纲：\n前提：${outline.premise}\n主线：${outline.mainline.join(' → ')}\n结局：${outline.endings.join(' / ')}\n\n可用角色资产：${assetNames}\n\n生成剧情树节点（8-15 个）。`,
    schema: STORY_SCHEMA,
    schemaName: 'story_tree',
  });

  // 场号 → 内部 id；角色名 → 资产 id
  const idBySceneNo = new Map(raw.nodes.map(n => [n.sceneNo, nanoid(10)]));
  const assetByName = new Map(characterAssets.map(a => [a.name, a.id]));

  const nodes: StoryNode[] = raw.nodes.map((n, i) => {
    const dialogues: Dialogue[] = n.dialogues.map(d => {
      // @名字 → characterAssetId；否则 null（未声明角色）
      const ref = /^@(.+)$/.exec(d.speaker);
      return {
        characterAssetId: ref ? (assetByName.get(ref[1]) ?? null) : null,
        text: d.text,
        emotion: d.emotion || undefined,
      };
    });
    return {
      id: idBySceneNo.get(n.sceneNo)!,
      projectId,
      sceneNo: n.sceneNo,
      title: n.title,
      sceneDesc: n.sceneDesc,
      dialogues,
      options: n.options.map(o => ({
        id: nanoid(8),
        text: o.text,
        targetNodeId: o.targetSceneNo ? (idBySceneNo.get(o.targetSceneNo) ?? null) : null,
        condition: o.condition || undefined,
        effects: o.effects.map(parseEffect).filter((e): e is Effect => e !== null),
      })),
      isStart: n.isStart,
      isEnding: n.isEnding,
      position: { x: 120 + (i % 4) * 260, y: 80 + Math.floor(i / 4) * 180 },
      status: 'draft' as const,
      shotScript: null,
      storyboardUrl: null,
      videoUrl: null,
      interactions: [],
    };
  });
  return { nodes, variables: raw.variables };
}
