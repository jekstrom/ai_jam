/** Property tests for the outbound network guard used by property tests and the fuzzer. */
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import { checkAsync } from './support/params.ts';
import { clearNetworkViolations, readNetworkViolations } from './networkGuard.ts';

describe('network guard properties', () => {
  it('blocks a real outbound fetch, names the host and the caller, and leaves localhost alone', async () => {
    await checkAsync('network.guard.fetch', fc.asyncProperty(
      fc.constantFrom('https://example.com/guard', 'https://example.org/guard'),
      async (url) => {
        clearNetworkViolations();
        let message = '';
        try {
          await fetch(url);
        } catch (err) {
          message = err instanceof Error ? err.message : String(err);
        }
        const host = new URL(url).host;
        const blocked = message.includes('Outbound network blocked') && message.includes(host) && message.includes('from ');
        const recorded = readNetworkViolations().some((line) => line.includes(host));
        clearNetworkViolations();
        const local = await fetch('http://127.0.0.1:9/').then(() => true, (err: unknown) => {
          const text = err instanceof Error ? err.message : String(err);
          return !text.includes('Outbound network blocked');
        });
        return blocked && recorded && local;
      },
    ), { numRuns: 4 });
  });

  it('blocks curl and butler child processes and guards node children', async () => {
    clearNetworkViolations();
    let curlBlocked = false;
    try {
      spawnSync('curl', ['https://example.com']);
    } catch (err) {
      curlBlocked = err instanceof Error && err.message.includes('curl');
    }
    let butlerBlocked = false;
    try {
      spawnSync('butler', ['version']);
    } catch (err) {
      butlerBlocked = err instanceof Error && err.message.includes('butler');
    }
    const child = spawnSync(process.execPath, ['-e', 'fetch("https://example.com/child").then(() => process.exit(0), (err) => { console.error(String(err)); process.exit(3); })'], { encoding: 'utf8' });
    const childBlocked = child.status === 3 && (child.stderr ?? '').includes('example.com');
    clearNetworkViolations();
    if (!curlBlocked || !butlerBlocked || !childBlocked) {
      throw new Error(JSON.stringify({ curlBlocked, butlerBlocked, childBlocked, stderr: child.stderr, status: child.status }));
    }
  });

  it('blocks raw https requests to hosts outside localhost', async () => {
    clearNetworkViolations();
    let blocked = false;
    try {
      httpsRequest();
    } catch (err) {
      blocked = err instanceof Error && err.message.includes('example.com');
    }
    clearNetworkViolations();
    if (!blocked) throw new Error('https.request to example.com was not blocked');
  });
});

function httpsRequest(): void {
  http.request('http://example.com/');
}
