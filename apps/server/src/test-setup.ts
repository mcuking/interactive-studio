import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

// Offline test guard: dummy credentials and an in-memory DB only. No test may read real keys or call a real provider.
process.env.KLING_API_KEY = 'test-kling-dummy-DO-NOT-USE';
process.env.KLING_BASE_URL = 'https://api-beijing.klingai.com';
process.env.KLING_IMAGE_MODEL = 'kling-v2-1';
process.env.KLING_VIDEO_MODEL = 'kling-v2-6';
process.env.KLING_VIDEO_MODE = 'std';
delete process.env.KLING_POLL_INTERVAL_MS;
delete process.env.KLING_TIMEOUT_MS;
process.env.LLM_API_KEY = '';
process.env.IMAGE_API_KEY = '';
process.env.DB_PATH = ':memory:';

// 导出测试保护：旧路由测试不隐式启动真实 FFmpeg；需要自动导出的用例自行显式开启并等待。
process.env.EXPORT_AUTO_ON_PUBLISH = '0';
process.env.EXPORT_MAX_ATTEMPTS = '1';

const testExportRoot = mkdtempSync(path.join(tmpdir(), 'interactive-studio-test-exports-'));
process.env.EXPORT_DIR = path.join(testExportRoot, 'output');
process.env.EXPORT_TMP_DIR = path.join(testExportRoot, 'work');
afterAll(() => { rmSync(testExportRoot, { recursive: true, force: true }); });
