import { afterAll } from 'vitest';

const attempts: string[] = [];

globalThis.fetch = (async (input: RequestInfo | URL) => {
  attempts.push(String(input));
  throw new Error('Network access is disabled in tests');
}) as typeof fetch;

afterAll(() => {
  if (attempts.length > 0) throw new Error('Tests attempted network access: ' + attempts.join(', '));
});
