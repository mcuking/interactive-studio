/**
 * 条件表达式求值器（方案 §6.1 条件分支）。
 * 安全子集：变量名、数字/布尔/字符串字面量、比较/逻辑/算术运算符、括号。
 * 不用 eval：手写 tokenizer + Pratt parser，变量表外的名字一律求值失败。
 */
export type Effect =
  | { op: 'set'; variable: string; value: number | boolean | string }
  | { op: 'add'; variable: string; delta: number };

type Token =
  | { t: 'num'; v: number } | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean } | { t: 'ident'; v: string }
  | { t: 'op'; v: string } | { t: 'lp' } | { t: 'rp' };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const isDigit = (c: string) => c >= '0' && c <= '9';
  const isIdentStart = (c: string) => /[A-Za-z_一-龥]/.test(c);
  const isIdent = (c: string) => /[A-Za-z0-9_一-龥]/.test(c);
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (isDigit(c) || (c === '.' && isDigit(src[i + 1] ?? ''))) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      tokens.push({ t: 'num', v: parseFloat(src.slice(i, j)) });
      i = j; continue;
    }
    if (c === '"' || c === "'") {
      const j = src.indexOf(c, i + 1);
      if (j < 0) throw new Error('字符串未闭合');
      tokens.push({ t: 'str', v: src.slice(i + 1, j) });
      i = j + 1; continue;
    }
    if (isIdentStart(c)) {
      let j = i;
      while (j < src.length && isIdent(src[j])) j++;
      const word = src.slice(i, j);
      if (word === 'true' || word === 'false') tokens.push({ t: 'bool', v: word === 'true' });
      else tokens.push({ t: 'ident', v: word });
      i = j; continue;
    }
    const two = src.slice(i, i + 2);
    if (['>=', '<=', '==', '!=', '&&', '||'].includes(two)) {
      tokens.push({ t: 'op', v: two }); i += 2; continue;
    }
    if (['>', '<', '+', '-', '*', '/', '!'].includes(c)) {
      tokens.push({ t: 'op', v: c }); i++; continue;
    }
    if (c === '(') { tokens.push({ t: 'lp' }); i++; continue; }
    if (c === ')') { tokens.push({ t: 'rp' }); i++; continue; }
    throw new Error(`无法识别的字符: ${c}`);
  }
  return tokens;
}

type Value = number | string | boolean;
export type VarTable = Record<string, number | boolean | string>;

export function evalExpr(src: string, vars: VarTable): Value {
  const tokens = tokenize(src);
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = () => tokens[pos++];

  function parseOr(): Value {
    let l = parseAnd();
    while (peek()?.t === 'op' && (peek() as { v: string }).v === '||') { eat(); const r = parseAnd(); l = Boolean(l) || Boolean(r); }
    return l;
  }
  function parseAnd(): Value {
    let l = parseCmp();
    while (peek()?.t === 'op' && (peek() as { v: string }).v === '&&') { eat(); const r = parseCmp(); l = Boolean(l) && Boolean(r); }
    return l;
  }
  function parseCmp(): Value {
    let l = parseAdd();
    const p = peek();
    if (p?.t === 'op' && ['>=', '<=', '==', '!=', '>', '<'].includes(p.v)) {
      eat();
      const r = parseAdd();
      switch (p.v) {
        case '>=': return l >= r; case '<=': return l <= r;
        case '>': return l > r; case '<': return l < r;
        case '==': return l === r; case '!=': return l !== r;
      }
    }
    return l;
  }
  function parseAdd(): Value {
    let l = parseMul();
    for (;;) {
      const p = peek();
      if (p?.t === 'op' && (p.v === '+' || p.v === '-')) {
        eat();
        const r = parseMul();
        l = p.v === '+' ? Number(l) + Number(r) : Number(l) - Number(r);
      } else return l;
    }
  }
  function parseMul(): Value {
    let l = parseUnary();
    for (;;) {
      const p = peek();
      if (p?.t === 'op' && (p.v === '*' || p.v === '/')) {
        eat();
        const r = parseUnary();
        l = p.v === '*' ? Number(l) * Number(r) : Number(l) / Number(r);
      } else return l;
    }
  }
  function parseUnary(): Value {
    const p = peek();
    if (p?.t === 'op' && p.v === '!') { eat(); return !parseUnary(); }
    if (p?.t === 'op' && p.v === '-') { eat(); return -Number(parseUnary()); }
    return parseAtom();
  }
  function parseAtom(): Value {
    const tk = eat();
    if (!tk) throw new Error('表达式意外结束');
    if (tk.t === 'num' || tk.t === 'str' || tk.t === 'bool') return tk.v;
    if (tk.t === 'ident') {
      if (!(tk.v in vars)) throw new Error(`未声明的变量: ${tk.v}`);
      return vars[tk.v];
    }
    if (tk.t === 'lp') {
      const v = parseOr();
      const close = eat();
      if (!close || close.t !== 'rp') throw new Error('括号未闭合');
      return v;
    }
    throw new Error('语法错误');
  }

  const result = parseOr();
  if (pos < tokens.length) throw new Error('表达式有多余内容');
  return result;
}

/** 应用 effects 到变量表（原地修改副本并返回） */
export function applyEffects(effects: Effect[], vars: VarTable): VarTable {
  const next = { ...vars };
  for (const e of effects) {
    if (e.op === 'set') next[e.variable] = e.value;
    else next[e.variable] = Number(next[e.variable] ?? 0) + e.delta;
  }
  return next;
}
