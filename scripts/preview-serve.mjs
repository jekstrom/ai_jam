#!/usr/bin/env node
// Builds the release bundle and serves it on all network interfaces so it can be
// opened from a phone or another machine (e.g. over Tailscale).
//
//   npm run preview:serve                    # build, then serve dist/ on port 4173
//   npm run preview:serve -- --port 8080
//   npm run preview:serve -- --dev           # serve the Vite dev server instead (HMR, dev tools)
//   npm run preview:serve -- --no-build      # serve the existing dist/ without rebuilding
//
// Prints the local and network URLs as JSON-ish lines. Does not change firewall or network settings.
import { execFileSync, spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const args = process.argv.slice(2);
const dev = args.includes('--dev');
const noBuild = args.includes('--no-build');
const portIdx = args.indexOf('--port');
const port = portIdx >= 0 ? Number(args[portIdx + 1]) : dev ? 5173 : 4173;
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  console.error(JSON.stringify({ ok: false, error: { code: 'INVALID_INPUT', message: `Invalid --port ${args[portIdx + 1]}` } }));
  process.exit(1);
}

if (!dev && !noBuild) execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });

const viteArgs = dev
  ? ['vite', '--host', '0.0.0.0', '--port', String(port), '--strictPort']
  : ['vite', 'preview', '--host', '0.0.0.0', '--port', String(port), '--strictPort'];
const child = spawn('npx', viteArgs, { cwd: root, stdio: 'inherit' });

const urls = [`http://localhost:${port}/`];
for (const list of Object.values(networkInterfaces())) {
  for (const i of list ?? []) {
    if (i.family === 'IPv4' && !i.internal) urls.push(`http://${i.address}:${port}/`);
  }
}
let tailscale = [];
try {
  const out = execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const self = JSON.parse(out).Self ?? {};
  if (self.DNSName) tailscale.push(`http://${String(self.DNSName).replace(/\.$/, '')}:${port}/`);
  for (const ip of self.TailscaleIPs ?? []) if (!ip.includes(':')) tailscale.push(`http://${ip}:${port}/`);
} catch { /* tailscale CLI not installed on this machine */ }

setTimeout(() => {
  console.log(`\nPreview (${dev ? 'dev server' : 'release build'}) listening on 0.0.0.0:${port}`);
  for (const u of urls) console.log('  ' + u);
  if (tailscale.length) for (const u of tailscale) console.log('  tailnet: ' + u);
  else console.log('  tailnet: run "tailscale status" on this machine to get its MagicDNS name, then open http://<name>:' + port + '/');
}, 1500);

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { child.kill(); process.exit(0); });
child.on('exit', (code) => process.exit(code ?? 0));
