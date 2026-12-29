import { describe, expect, it } from 'vitest';
import { firstGroqKey, firstNvidiaKey, firstNonEmpty, mergeServerEnv } from '../../server/serverEnv';

describe('server environment provider credentials', () => {
  it('uses the first non-empty key and does not let empty request values erase it', () => {
    const merged = mergeServerEnv({ GROQ_API_KEY_02: ' valid-groq ', NVIDIA_API_KEY: ' valid-nvidia ' }, { GROQ_API_KEY_02: '', NVIDIA_API_KEY: '  ' });
    expect(firstGroqKey(merged)).toBe('valid-groq');
    expect(firstNvidiaKey(merged)).toBe('valid-nvidia');
  });

  it('supports both Groq key names and selects the first non-empty configured value', () => {
    expect(firstGroqKey({ GROQ_API_KEY_02: '', GROQ_API_KEY: 'groq-backup' })).toBe('groq-backup');
    expect(firstGroqKey({ GROQ_API_KEY_02: 'groq-primary', GROQ_API_KEY: 'groq-backup' })).toBe('groq-primary');
  });

  it('trims quoted configuration values and preserves server secrets for backend use', () => {
    expect(firstNonEmpty('', ' " model/name " ')).toBe('model/name');
    expect(mergeServerEnv({ NVIDIA_API_KEY: 'secret-value' }).NVIDIA_API_KEY).toBe('secret-value');
  });
});
