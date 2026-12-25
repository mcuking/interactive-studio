import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvFile, SERVER_ENV_PATH } from './env.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-env-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('环境文件引导', () => {
  it('从绝对模块路径定位，不依赖启动 cwd', () => {
    expect(SERVER_ENV_PATH.endsWith('/apps/server/.env')).toBe(true);
  });

  it('解析引号/注释/等号，并只填充未定义的变量', () => {
    const file = join(tempDir(), '.env');
    writeFileSync(file, [
      '# comment',
      'STUDIO_TEST_PLAIN=hello',
      'STUDIO_TEST_QUOTED="value with = and # symbol"',
      'STUDIO_TEST_EXISTING=from-file',
      'STUDIO_TEST_EMPTY=from-file',
    ].join('\n'));
    const env: NodeJS.ProcessEnv = {
      STUDIO_TEST_EXISTING: 'from-caller',
      STUDIO_TEST_EMPTY: '',
    };
    expect(loadEnvFile(file, env)).toBe(true);
    expect(env.STUDIO_TEST_PLAIN).toBe('hello');
    expect(env.STUDIO_TEST_QUOTED).toBe('value with = and # symbol');
    expect(env.STUDIO_TEST_EXISTING).toBe('from-caller');
    expect(env.STUDIO_TEST_EMPTY).toBe('');
  });

  it('缺失文件返回 false，便于纯 Mock 启动', () => {
    const env: NodeJS.ProcessEnv = {};
    expect(loadEnvFile(join(tempDir(), 'absent.env'), env)).toBe(false);
    expect(env).toEqual({});
  });

  it('不可读目标抛脱敏错误，不回显文件内容', () => {
    const dir = tempDir();
    let message = '';
    try {
      loadEnvFile(dir, {});
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('无法读取环境配置文件');
    expect(message).not.toContain(dir);
  });
});
