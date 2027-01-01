import { afterAll } from 'vitest';
import { readNetworkViolations } from './networkGuard.ts';

afterAll(() => {
  const violations = readNetworkViolations();
  if (violations.length > 0) {
    throw new Error('Tests attempted outbound network access: ' + violations.join(' ; '));
  }
});
