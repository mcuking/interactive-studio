import './env.js';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { registerRoutes } from './routes.js';
import { registerExecutor } from './executors.js';
import { realExecutors } from './executors-real.js';
import { USE_MOCK_LLM } from './llm.js';
import { exportService } from './export-service.js';

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

app.get('/api/health', () => ({ ok: true, service: 'interactive-studio-server' }));

// 注册真实 executor（配置了 API key 才会出现）；未配置时全部走 mock
for (const e of realExecutors()) {
  registerExecutor(e);
  console.log(`[executor] registered real: ${e.name} (${e.kind})`);
}
if (USE_MOCK_LLM) {
  console.log('[llm] LLM_API_KEY 未配置，剧本/NPC 对话走 Mock');
}

registerRoutes(app);
// 启动时恢复持久化的导出任务；关闭时终止活跃 FFmpeg 并等待半成品清理。
exportService.start();
app.addHook('onClose', async () => { exportService.shutdown(); await exportService.whenIdle(); });

const port = Number(process.env.PORT ?? 3199);
await app.listen({ port, host: '127.0.0.1' });
console.log(`server ready: http://127.0.0.1:${port}`);
