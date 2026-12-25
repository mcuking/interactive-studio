import { describe, it, expect } from 'vitest';
import { detectCycle, validateTree } from './graph.js';
import { assemblePrompt } from './prompt-assembler.js';
import type { StoryNode, Asset } from '@interactive-studio/shared';

function node(id: string, targets: string[], extra: Partial<StoryNode> = {}): StoryNode {
  return {
    id, projectId: 'p', sceneNo: id, title: id, sceneDesc: '', dialogues: [],
    options: targets.map((t, i) => ({ id: `${id}-o${i}`, text: `to ${t}`, targetNodeId: t })),
    isStart: false, isEnding: false, position: { x: 0, y: 0 },
    status: 'draft', shotScript: null, storyboardUrl: null, videoUrl: null,
    interactions: [],
    ...extra,
  };
}

describe('剧情树图算法', () => {
  it('无环 DAG 通过检测', () => {
    const nodes = [node('a', ['b', 'c'], { isStart: true }), node('b', ['d']), node('c', ['d']), node('d', [], { isEnding: true })];
    expect(detectCycle(nodes)).toBeNull();
    expect(validateTree(nodes).filter(i => i.level === 'error')).toHaveLength(0);
  });

  it('检测出循环并报出回路边', () => {
    const nodes = [node('a', ['b'], { isStart: true }), node('b', ['c']), node('c', ['a'])];
    const cycle = detectCycle(nodes);
    expect(cycle).not.toBeNull();
    expect(validateTree(nodes).some(i => i.message.includes('循环'))).toBe(true);
  });

  it('检出不可达节点与悬空引用', () => {
    const nodes = [
      node('a', ['b'], { isStart: true }),
      node('b', [], { isEnding: true }),
      node('orphan', ['ghost']),
    ];
    const issues = validateTree(nodes);
    expect(issues.some(i => i.message.includes('不可达'))).toBe(true);
    expect(issues.some(i => i.message.includes('不存在的节点'))).toBe(true);
  });
});

describe('PromptAssembler @引用注入', () => {
  const assets: Asset[] = [
    {
      id: 'a1', projectId: 'p', type: 'character', name: 'Kael',
      description: '冷峻的侦探，黑色风衣', extraNotes: '',
      finalImages: [{ id: 'i1', url: 'http://img/kael.png', prompt: '', createdAt: 0 }],
      primaryImageId: 'i1',
    },
    {
      id: 'a2', projectId: 'p', type: 'scene', name: '雨巷',
      description: '狭窄巷道，霓虹反光，@Kael 常来', extraNotes: '',
      finalImages: [{ id: 'i2', url: 'http://img/alley.png', prompt: '', createdAt: 0 }],
      primaryImageId: 'i2',
    },
  ];

  it('展开 @引用并携带主参考图', () => {
    const r = assemblePrompt('@Kael 走进 @雨巷', assets);
    expect(r.text).toContain('冷峻的侦探');
    expect(r.text).toContain('狭窄巷道');
    expect(r.referenceImages).toContain('http://img/kael.png');
    expect(r.referenceImages).toContain('http://img/alley.png');
  });

  it('嵌套引用递归展开且不成环', () => {
    const r = assemblePrompt('@雨巷 的深处', assets);
    expect(r.text).toContain('冷峻的侦探'); // 嵌套展开
  });

  it('未命中资产时保留原文', () => {
    const r = assemblePrompt('@不存在的人 出现', assets);
    expect(r.text).toContain('@不存在的人');
  });
});
