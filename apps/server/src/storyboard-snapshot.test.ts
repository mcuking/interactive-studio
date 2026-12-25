import { describe, expect, it } from 'vitest';
import { withStoryboardSnapshot } from './storyboard-snapshot.js';

describe('视频任务首帧快照', () => {
  it('有非空白分镜图时冻结原始字符串（不 trim）并保留 durationSec', () => {
    const padded = '  https://cdn.example.test/storyboard.png?size=2  ';
    const params = { durationSec: 7 };
    const snapshot = withStoryboardSnapshot(params, padded);
    expect(snapshot).toEqual({ durationSec: 7, storyboardUrl: padded });
    expect(snapshot).not.toBe(params);
    expect(snapshot.storyboardUrl).toBe(padded);
    expect(params).toEqual({ durationSec: 7 });
  });

  it.each([
    ['空字符串', ''],
    ['纯空白', ' \t\n '],
    ['null', null],
    ['undefined', undefined],
    ['数字', 0],
    ['对象', { url: 'https://cdn.example.test/a.png' }],
  ])('%s 不写占位字段', (_name, value) => {
    const params = { durationSec: 5 };
    const snapshot = withStoryboardSnapshot(params, value);
    expect(snapshot).toEqual({ durationSec: 5 });
    expect(snapshot).not.toBe(params);
    expect('storyboardUrl' in snapshot).toBe(false);
    expect(params).toEqual({ durationSec: 5 });
  });

  it('仅展开 params：不修改入参，也不凭空生成首帧', () => {
    const params = { durationSec: 10, nested: { untouched: true } };
    const snapshot = withStoryboardSnapshot(params, null);
    expect(snapshot).toEqual(params);
    expect(snapshot.nested).toBe(params.nested);
    expect(snapshot).not.toBe(params);
    expect(params).not.toHaveProperty('storyboardUrl');
  });
});
