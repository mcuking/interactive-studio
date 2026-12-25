/**
 * 存档 state 的严格白名单校验/规范化（不信任客户端 JSON）。
 * 只保留已知字段与有限基础类型，拒绝原型相关键和未知字段；不修改入参。
 */
import type { PlayState } from '@interactive-studio/shared';

export const MAX_SAVED_PLAYBACK_SEC = 86_400;
const MAX_PATH_STEPS = 5_000;
const MAX_VARIABLES = 512;
const MAX_TEXT = 4_096;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const STATE_KEYS = new Set(['nodeId', 'path', 'variables', 'playbackTimeSec', 'timelineUpdatedAt']);
const PATH_KEYS = new Set(['nodeId', 'optionId']);

export type PlayStateValidation =
  | { ok: true; state: PlayState }
  | { ok: false; error: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function ownKeysOk(record: Record<string, unknown>, allowed: Set<string>): string {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEYS.has(key)) return `不允许的原型键：${key}`;
    if (!allowed.has(key)) return `不允许的字段：${key}`;
  }
  return '';
}
function boundedText(value: unknown, max = MAX_TEXT): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

export function validatePlayState(input: unknown): PlayStateValidation {
  if (!isPlainRecord(input)) return { ok: false, error: 'state 必须是对象' };
  const bad = ownKeysOk(input, STATE_KEYS);
  if (bad) return { ok: false, error: bad };
  if (!boundedText(input.nodeId, 200) || input.nodeId.trim() !== input.nodeId) {
    return { ok: false, error: 'state.nodeId 无效' };
  }
  if (!Array.isArray(input.path)) return { ok: false, error: 'state.path 必须是数组' };
  if (input.path.length > MAX_PATH_STEPS) return { ok: false, error: 'state.path 过长' };
  const path: PlayState['path'] = [];
  for (const step of input.path) {
    if (!isPlainRecord(step)) return { ok: false, error: 'state.path 的步骤必须是对象' };
    const stepBad = ownKeysOk(step, PATH_KEYS);
    if (stepBad) return { ok: false, error: `state.path：${stepBad}` };
    if (!boundedText(step.nodeId, 200) || step.nodeId.trim() !== step.nodeId) {
      return { ok: false, error: 'state.path.nodeId 无效' };
    }
    if (step.optionId !== undefined && (!boundedText(step.optionId, 200) || step.optionId.trim() !== step.optionId)) {
      return { ok: false, error: 'state.path.optionId 无效' };
    }
    path.push(step.optionId === undefined ? { nodeId: step.nodeId } : { nodeId: step.nodeId, optionId: step.optionId });
  }
  if (!isPlainRecord(input.variables)) return { ok: false, error: 'state.variables 必须是对象' };
  const varKeys = Object.keys(input.variables);
  if (varKeys.length > MAX_VARIABLES) return { ok: false, error: 'state.variables 变量过多' };
  const variables: PlayState['variables'] = {};
  for (const key of varKeys) {
    if (FORBIDDEN_KEYS.has(key)) return { ok: false, error: `state.variables 不允许原型键：${key}` };
    if (!boundedText(key, 200)) return { ok: false, error: 'state.variables 变量名无效' };
    const value = input.variables[key];
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return { ok: false, error: `state.variables.${key} 必须是有限数字` };
    } else if (typeof value !== 'string' && typeof value !== 'boolean') {
      return { ok: false, error: `state.variables.${key} 只能是数字、布尔或字符串` };
    }
    if (typeof value === 'string' && value.length > MAX_TEXT) return { ok: false, error: `state.variables.${key} 文本过长` };
    Object.defineProperty(variables, key, { value, enumerable: true, writable: true, configurable: true });
  }
  const state: PlayState = { nodeId: input.nodeId, path, variables };
  // 进度是可选新增字段：旧存档缺少它们仍合法，由客户端从该节点 0 秒开始。
  if (input.playbackTimeSec !== undefined) {
    if (typeof input.playbackTimeSec !== 'number' || !Number.isFinite(input.playbackTimeSec) || input.playbackTimeSec < 0) {
      return { ok: false, error: 'state.playbackTimeSec 必须是大于等于 0 的有限数字' };
    }
    state.playbackTimeSec = Math.min(input.playbackTimeSec, MAX_SAVED_PLAYBACK_SEC);
  }
  if (input.timelineUpdatedAt !== undefined) {
    if (typeof input.timelineUpdatedAt !== 'number' || !Number.isSafeInteger(input.timelineUpdatedAt) || input.timelineUpdatedAt < 0) {
      return { ok: false, error: 'state.timelineUpdatedAt 必须是非负整数' };
    }
    state.timelineUpdatedAt = input.timelineUpdatedAt;
  }
  return { ok: true, state };
}

/** 存档请求体顶层同样只允许 playerKey + state。 */
export function validateSaveRequest(input: unknown): { ok: true; playerKey: string; state: PlayState } | { ok: false; error: string } {
  if (!isPlainRecord(input)) return { ok: false, error: '请求体必须是对象' };
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(key) || !['playerKey', 'state'].includes(key)) return { ok: false, error: `不允许的字段：${key}` };
  }
  const { playerKey, state } = input;
  if (typeof playerKey !== 'string' || playerKey.length === 0 || playerKey.length > 160 || playerKey.trim() !== playerKey) {
    return { ok: false, error: 'playerKey 无效' };
  }
  if (state === undefined) return { ok: false, error: 'playerKey 和 state 必填' };
  const checked = validatePlayState(state);
  if (!checked.ok) return checked;
  return { ok: true, playerKey, state: checked.state };
}
