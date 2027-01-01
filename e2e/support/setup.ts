import { afterAll } from 'vitest';

// Each e2e file sets DEVLOOP_URL when it starts its dev server.
// Do not inherit another agent's dev server from the calling shell.
const original = process.env.DEVLOOP_URL;
delete process.env.DEVLOOP_URL;

afterAll(() => {
  if (original === undefined) delete process.env.DEVLOOP_URL;
  else process.env.DEVLOOP_URL = original;
});
