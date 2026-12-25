/**
 * LLM 网关（§2.3 LLM Gateway 的落地实现）
 * 职责：结构化输出（JSON Schema 约束）、失败重试、Mock 自动回退。
 * 未配置 LLM_API_KEY 时 USE_MOCK=true，所有调用方透明回退到 Mock 实现。
 */
import './env.js';

export const LLM_CONFIG = {
  apiKey: process.env.LLM_API_KEY ?? '',
  baseURL: process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1',
  model: process.env.LLM_MODEL ?? 'gpt-4o',
};

export const USE_MOCK_LLM = !LLM_CONFIG.apiKey;

interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

async function chat(messages: ChatMessage[], responseFormat?: object): Promise<string> {
  const resp = await fetch(`${LLM_CONFIG.baseURL}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${LLM_CONFIG.apiKey}`,
    },
    body: JSON.stringify({
      model: LLM_CONFIG.model,
      messages,
      ...(responseFormat ? { response_format: responseFormat } : {}),
      temperature: 0.7,
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`LLM ${resp.status}: ${text.slice(0, 200)}`);
  }
  const data = await resp.json() as { choices: { message: { content: string } }[] };
  return data.choices[0].message.content;
}

/**
 * 结构化生成：JSON Schema 约束输出，解析失败自动重试（把错误反馈给模型修正）。
 * 对应方案 §2.3：结构化输出契约 + 自动重试。
 */
export async function generateStructured<T>(params: {
  system: string;
  user: string;
  schema: Record<string, unknown>;
  schemaName: string;
  retries?: number;
}): Promise<T> {
  if (USE_MOCK_LLM) throw new Error('USE_MOCK_LLM'); // 调用方 catch 后走 Mock

  const maxAttempts = (params.retries ?? 2) + 1;
  const messages: ChatMessage[] = [
    { role: 'system', content: params.system },
    { role: 'user', content: params.user },
  ];
  let lastErr: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const content = await chat(messages, {
        type: 'json_schema',
        json_schema: { name: params.schemaName, schema: params.schema, strict: true },
      });
      return JSON.parse(content) as T;
    } catch (e) {
      lastErr = e as Error;
      // 把失败原因反馈给模型让它修正（方案 §2.3 校验失败自动重试）
      messages.push(
        { role: 'assistant', content: '(输出格式有误)' },
        { role: 'user', content: `上次输出无法解析：${(e as Error).message}。请严格按 JSON Schema 重新输出，不要输出多余文字。` },
      );
    }
  }
  throw lastErr;
}

/**
 * 自由文本生成（NPC 对话用）。
 */
export async function generateText(params: {
  system: string;
  history: ChatMessage[];
  user: string;
}): Promise<string> {
  if (USE_MOCK_LLM) throw new Error('USE_MOCK_LLM');
  return chat([
    { role: 'system', content: params.system },
    ...params.history,
    { role: 'user', content: params.user },
  ]);
}
