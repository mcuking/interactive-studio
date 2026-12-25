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
