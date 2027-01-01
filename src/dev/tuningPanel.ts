/**
 * Dev-only live tuning panel (lil-gui). A view over the tunables registry:
 * every change goes through registry.set, the same path the bridge uses.
 * Excluded from release builds because main.ts imports it only when DEV.
 */
import GUI from 'lil-gui';
import type { Runtime } from '../devloop/runtime.ts';
import type { TunableDescriptor } from '../tuning/registry.ts';

export function mountTuningPanel(runtime: Runtime): () => void {
  const reg = runtime.tunables;
  const gui = new GUI({ title: 'Tunables (dev)' });
  gui.domElement.style.zIndex = '1000';
  // Left side, under the HUD stats, so it never covers the HUD buttons on the right.
  gui.domElement.style.top = '48px';
  gui.domElement.style.right = 'auto';
  gui.domElement.style.left = '8px';
  const proxy: Record<string, unknown> = { ...reg.all() };
  const controllers: { key: string; updateDisplay(): unknown }[] = [];

  const groups = new Map<string, GUI>();
  for (const d of reg.describe() as TunableDescriptor[]) {
    let folder = groups.get(d.group);
    if (!folder) {
      folder = gui.addFolder(d.group);
      groups.set(d.group, folder);
    }
    let c;
    if (d.kind === 'number') c = folder.add(proxy, d.key, d.min, d.max, d.step ?? (d.integer ? 1 : 0.01));
    else if (d.kind === 'enum') c = folder.add(proxy, d.key, d.options ?? []);
    else c = folder.add(proxy, d.key);
    c.name(d.key.split('.').slice(1).join('.')).onChange((v: unknown) => {
      try {
        reg.set(d.key, v);
      } catch (err) {
        runtime.flash(err instanceof Error ? err.message : String(err));
        proxy[d.key] = reg.all()[d.key];
        c.updateDisplay();
      }
    });
    c.domElement.title = d.description;
    controllers.push({ key: d.key, updateDisplay: () => c.updateDisplay() });
  }

  const actions = {
    save: () => {
      void fetch('/__devloop/tunables', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ values: reg.all() }),
      })
        .then(async (r) => {
          const body = (await r.json()) as { ok: boolean; path?: string; error?: { message: string } };
          runtime.flash(body.ok ? `wrote ${body.path}` : `write failed: ${body.error?.message}`);
        })
        .catch((e: unknown) => runtime.flash('write failed: ' + String(e)));
    },
    reset: () => reg.resetAll(),
  };
  gui.add(actions, 'save').name('Save to data/tunables.json');
  gui.add(actions, 'reset').name('Reset to defaults');
  // Start collapsed so the dev panel does not cover the playable fight trays.
  gui.close();

  const off = reg.onChange(() => {
    Object.assign(proxy, reg.all());
    for (const c of controllers) c.updateDisplay();
  });

  return () => {
    off();
    gui.destroy();
  };
}
