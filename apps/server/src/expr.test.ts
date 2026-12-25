import { describe, it, expect } from 'vitest';
import { evalExpr, applyEffects } from '@interactive-studio/shared';

describe('条件表达式求值器', () => {
  const vars = { courage: 3, truth_found: false, name: 'Kael' };

  it('比较与逻辑运算', () => {
    expect(evalExpr('courage >= 3', vars)).toBe(true);
    expect(evalExpr('courage > 3', vars)).toBe(false);
    expect(evalExpr('courage >= 2 && !truth_found', vars)).toBe(true);
    expect(evalExpr('truth_found || courage >= 3', vars)).toBe(true);
    expect(evalExpr('name == "Kael"', vars)).toBe(true);
  });

  it('算术与括号', () => {
    expect(evalExpr('(courage + 1) * 2 == 8', vars)).toBe(true);
    expect(evalExpr('-courage < 0', vars)).toBe(true);
  });

  it('未声明变量报错（不用 eval，不存在注入）', () => {
    expect(() => evalExpr('evil_fn()', vars)).toThrow();
    expect(() => evalExpr('process', vars)).toThrow('未声明的变量');
  });

  it('语法错误报中文提示', () => {
    expect(() => evalExpr('courage >=', vars)).toThrow();
  });
});

describe('effects 应用', () => {
  it('set 与 add', () => {
    const r = applyEffects([
      { op: 'set', variable: 'truth_found', value: true },
      { op: 'add', variable: 'courage', delta: 2 },
    ], { courage: 3, truth_found: false });
    expect(r).toEqual({ courage: 5, truth_found: true });
  });
});
