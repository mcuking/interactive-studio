/**
 * PromptAssembler：@引用注入协议的实现（方案 §3.2）
 * 把 "@资产名" 展开为 描述文本 + 参考图，是视觉一致性的核心机制。
 */
import type { Asset, ResolvedPrompt } from '@interactive-studio/shared';

const MAX_REF_DEPTH = 2;

export function assemblePrompt(
  input: string,
  assets: Asset[],
  depth = 0,
  seen: Set<string> = new Set(),
): ResolvedPrompt {
  const byName = new Map<string, Asset[]>();
  for (const a of assets) {
    const list = byName.get(a.name) ?? [];
    list.push(a);
    byName.set(a.name, list);
  }

  const refImages: string[] = [];
  // 支持 @name 语法（中文名也允许，直到空白或标点截止）
  const text = input.replace(/@([^\s@，。,.!?！？、:：;；()（）]+)/g, (raw, name: string) => {
    const candidates = byName.get(name);
    if (!candidates || candidates.length === 0) return raw; // 未命中资产，保留原文
    const asset = candidates[0];
    if (seen.has(asset.id) || depth >= MAX_REF_DEPTH) return asset.description;
    seen.add(asset.id);

    const primary = asset.finalImages.find(i => i.id === asset.primaryImageId)
      ?? asset.finalImages[0];
    if (primary) refImages.push(primary.url);

    // 嵌套引用递归展开（"始终由 @Kael 持有"）
    const desc = depth < MAX_REF_DEPTH
      ? assemblePrompt(asset.description, assets, depth + 1, seen).text
      : asset.description;
    return `${asset.name}（${desc}）`;
  });

  return { text, referenceImages: refImages };
}
