/**
 * 服务端环境变量引导：先加载 apps/server/.env，再由业务模块读取 process.env。
 * 路径相对本模块定位，不依赖启动 cwd；不覆盖调用方已显式设置的变量；不打印配置内容。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

export const SERVER_ENV_PATH = fileURLToPath(new URL('../.env', import.meta.url));

/** 返回是否读到文件；缺失文件是正常的纯 Mock 启动方式。 */
export function loadEnvFile(filePath: string = SERVER_ENV_PATH, env: NodeJS.ProcessEnv = process.env): boolean {
  let content: string;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new Error('无法读取环境配置文件。');
  }

  let parsed: Record<string, string | undefined>;
  try {
    parsed = parseEnv(content);
  } catch {
    // 解析错误不附带原文，避免把密钥写进启动日志。
    throw new Error('无法解析环境配置文件。');
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (value !== undefined && env[key] === undefined) env[key] = value;
  }
  return true;
}

export const SERVER_ENV_LOADED = loadEnvFile();
