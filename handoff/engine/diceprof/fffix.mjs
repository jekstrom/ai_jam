import fs from 'node:fs';
const root='/workspace/repos/ai_jam-spike/';
function edit(file, pairs){
 let s=fs.readFileSync(root+file,'utf8');
 for(const [a,b] of pairs){
   if(!s.includes(a)) throw new Error('missing in '+file+': '+a);
   s=s.replace(a,()=>b);
 }
 fs.writeFileSync(root+file,s);
}
edit('.github/workflows/ci.yml',[[
`      - name: End-to-end tests
        run: npm run test:e2e`,
`      - name: End-to-end tests
        # Firefox cannot create a WebGL2 context on Linux when there is no X display.
        run: xvfb-run -a -s "-screen 0 1280x720x24" npm run test:e2e`
]]);
edit('e2e/dice-renderer-spike.e2e.test.ts',[
[`  const errors: string[] = [];

  beforeAll(async () => {
    browser = await launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  });`,
`  const errors: string[] = [];
  const consoleMessages: string[] = [];

  beforeAll(async () => {
    browser = await launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') {
        consoleMessages.push(msg.type() + ': ' + msg.text());
        if (consoleMessages.length > 30) consoleMessages.shift();
      }
    });
  });`],
[`    await page.goto(base + '/?spike=dice&tier1=500&fluid=0', { waitUntil: 'domcontentloaded' });

    await expect.poll(async () => {
      return page.evaluate(() => {
        const spike = (window as unknown as { __diceSpike?: { getStats(): { drawCalls: number; tier1Count: number } } }).__diceSpike;
        if (!spike) return false;
        const st = spike.getStats();
        return st.drawCalls > 0 && st.tier1Count === 500;
      });
    }, { timeout: 35000, interval: 250 }).toBe(true);`,
`    await page.goto(base + '/?spike=dice&tier1=500&fluid=0', { waitUntil: 'domcontentloaded' });

    try {
      await expect.poll(async () => {
        return page.evaluate(() => {
          const spike = (window as unknown as { __diceSpike?: { getStats(): { drawCalls: number; tier1Count: number } } }).__diceSpike;
          if (!spike) return false;
          const st = spike.getStats();
          return st.drawCalls > 0 && st.tier1Count === 500;
        });
      }, { timeout: 35000, interval: 250 }).toBe(true);
    } catch (err) {
      const details = await page.evaluate(() => {
        const spike = (window as unknown as { __diceSpike?: { getStats(): unknown } }).__diceSpike;
        const probe = document.createElement('canvas');
        let contextError: string | null = null;
        probe.addEventListener('webglcontextcreationerror', (e) => {
          contextError = (e as WebGLContextEvent).statusMessage;
        });
        const gl = probe.getContext('webgl2');
        const webgl2 = gl !== null;
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        return { mounted: Boolean(spike), stats: spike?.getStats() ?? null, webgl2, contextError };
      }).catch((e: unknown) => ({ diagnosticError: String(e) }));
      console.error('[dice-spike ' + name + '] did not render:', JSON.stringify({
        display: process.env.DISPLAY ?? null,
        ...details,
        errors,
        consoleMessages,
      }));
      throw err;
    }`]
]);
const log=root+'docs/AI_LOG.md';
fs.appendFileSync(log,'| 2026-12-31 | code | Grok Bot (Jam Engine Programmer) | Ran CI end-to-end tests under a virtual X display so Firefox can create WebGL2 contexts, and added renderer failure diagnostics to the dice renderer e2e test | Pending review by James |\n');
