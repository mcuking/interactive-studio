/** Mock NPC 回应（M6）：规则式回应占位，真实环境由 LLM 网关接管 */
export function mockNpcReply(
  message: string,
  npcName: string,
  npcDesc: string,
  systemPrompt: string,
  historyLen: number,
): string {
  const m = message.trim();
  if (/你是谁|介绍/.test(m)) return `我是${npcName}。${npcDesc.slice(0, 30)}……你问这个做什么？`;
  if (/符号|徽章|线索/.test(m)) return `（${npcName} 神色一变）你从哪看到这个符号的？十年前的事，不该有人再提起。`;
  if (/真相|凶手|是谁/.test(m)) return '真相比你想象的更近……也更危险。你确定要知道吗？';
  if (/再见|离开|走/.test(m)) return '……去吧。记住，有些事知道了就回不去了。';
  const fallbacks = [
    `（${npcName} 沉默了片刻）……你为什么会这么问？`,
    '这不是你该关心的事。',
    `（${npcName} 望向窗外）雨还在下啊。`,
    '我劝你，别再查下去了。',
  ];
  return fallbacks[historyLen % fallbacks.length];
}
