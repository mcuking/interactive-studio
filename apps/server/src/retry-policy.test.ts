import { describe, expect, it } from 'vitest';
import { KlingError } from './executors-real.js';
import { isRetryableError } from './retry-policy.js';

describe('队列重试策略', () => {
  it('KlingError 与任何显式 retryable=false 的对象均不可重试', () => {
    expect(isRetryableError(new KlingError('可灵失败摘要', 'api'))).toBe(false);
    expect(isRetryableError({ retryable: false })).toBe(false);
    expect(isRetryableError({ retryable: false, kind: 'network', uncertain: true })).toBe(false);
  });

  it('普通 Error、无标记对象与空值仍保持原有可重试行为', () => {
    expect(isRetryableError(new Error('temporary'))).toBe(true);
    expect(isRetryableError({ retryable: true })).toBe(true);
    expect(isRetryableError({ message: 'plain object' })).toBe(true);
    expect(isRetryableError({ retryable: undefined })).toBe(true);
    expect(isRetryableError('offline')).toBe(true);
    expect(isRetryableError(null)).toBe(true);
    expect(isRetryableError(undefined)).toBe(true);
  });
});
