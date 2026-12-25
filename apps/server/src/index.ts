import Fastify from 'fastify';
import cors from '@fastify/cors';
import { registerRoutes } from './routes.js';

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

app.get('/api/health', () => ({ ok: true, service: 'interactive-studio-server' }));

registerRoutes(app);

const port = Number(process.env.PORT ?? 3199);
await app.listen({ port, host: '127.0.0.1' });
console.log(`server ready: http://127.0.0.1:${port}`);
