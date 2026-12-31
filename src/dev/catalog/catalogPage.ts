/**
 * Dev-only content catalog page (catalog.html). Lists every content entry with generated
 * rules text and an asset thumbnail, with kind/tag/search filters and a Spawn button that
 * calls the typed hook registered by the game (see registerCatalogSpawnHook).
 * Not part of the release build: Vite builds only index.html.
 */
import { buildCatalog, getCatalogSpawnHook, type CatalogEntry } from './catalogModel.ts';

const entryModules = import.meta.glob('../../../content/entries/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const manifestModules = import.meta.glob('../../../content/assets/manifest.json', { eager: true, import: 'default' }) as Record<string, unknown>;

const rawEntries = Object.entries(entryModules)
  .map(([path, data]) => ({ source: path.replace(/^.*?content\//, ''), data }))
  .sort((a, b) => (a.source < b.source ? -1 : 1));
const rawManifest = Object.values(manifestModules)[0];

const root = document.getElementById('catalog-root') as HTMLElement;

const style = document.createElement('style');
style.textContent = `
  body { margin: 0; font: 14px system-ui, sans-serif; background: #161616; color: #e6e6e6; }
  header { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; padding: 12px 16px; background: #202020; position: sticky; top: 0; }
  h1 { font-size: 18px; margin: 0 12px 0 0; }
  select, input, button { font: inherit; background: #2c2c2c; color: #eee; border: 1px solid #444; border-radius: 4px; padding: 4px 8px; }
  button:disabled { opacity: 0.5; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 12px; padding: 16px; }
  .card { background: #222; border: 1px solid #333; border-radius: 6px; padding: 10px; display: flex; gap: 10px; }
  .thumb { width: 56px; height: 56px; flex: none; background: #333; display: flex; align-items: center; justify-content: center; font-size: 10px; color: #999; overflow: hidden; }
  .thumb img { width: 100%; height: 100%; object-fit: contain; image-rendering: pixelated; }
  .id { color: #9ab; font-family: monospace; font-size: 12px; }
  .tags span { display: inline-block; background: #333; border-radius: 3px; padding: 0 5px; margin: 2px 3px 0 0; font-size: 11px; }
  .rules { margin: 6px 0; padding-left: 16px; }
  .status { padding: 0 16px; color: #cb8; }
  .overlay { position: fixed; right: 12px; bottom: 12px; width: min(520px, 90vw); max-height: 80vh; overflow: auto; background: #1b1b1b; border: 1px solid #555; border-radius: 8px; box-shadow: 0 4px 20px #000a; z-index: 9999; }
`;
document.head.appendChild(style);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, children: Array<Node | string> = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) node.append(c);
  return node;
}

interface CatalogView {
  container: HTMLElement;
}

function renderCard(entry: CatalogEntry, status: HTMLElement): HTMLElement {
  const thumb = el('div', { className: 'thumb' });
  if (entry.asset && entry.asset.kind === 'image') {
    thumb.append(el('img', { src: `/${entry.asset.path}`, alt: entry.asset.id, loading: 'lazy' }));
  } else {
    thumb.textContent = entry.asset ? entry.asset.kind : 'no asset';
  }
  const body = el('div');
  body.append(
    el('strong', { textContent: entry.name }),
    el('div', { className: 'id', textContent: `${entry.id} · ${entry.kind}` }),
  );
  const tags = el('div', { className: 'tags' });
  for (const t of entry.tags) tags.append(el('span', { textContent: t }));
  body.append(tags);
  const rules = el('ul', { className: 'rules' });
  for (const r of entry.rulesText) rules.append(el('li', { textContent: r }));
  if (entry.rulesText.length === 0) rules.append(el('li', { textContent: '(no effects)' }));
  body.append(rules);
  const stats = Object.entries(entry.stats).map(([k, v]) => `${k}=${v}`).join(', ');
  if (stats) body.append(el('div', { className: 'id', textContent: stats }));

  const hook = getCatalogSpawnHook(window);
  const spawn = el('button', { textContent: 'Spawn', disabled: hook === null, title: hook ? 'Spawn via game hook' : 'Game has not registered a spawn hook' });
  spawn.addEventListener('click', async () => {
    const h = getCatalogSpawnHook(window);
    if (!h) return;
    try {
      const res = await h(entry.id);
      status.textContent = res.ok ? `Spawned ${entry.id}${res.message ? ': ' + res.message : ''}` : `Spawn failed for ${entry.id}${res.message ? ': ' + res.message : ''}`;
    } catch (err) {
      status.textContent = `Spawn error: ${err instanceof Error ? err.message : String(err)}`;
    }
  });
  body.append(spawn);
  return el('div', { className: 'card' }, [thumb, body]);
}

export function mountCatalog(container: HTMLElement): CatalogView {
  const all = buildCatalog(rawEntries, rawManifest);
  const kindSel = el('select', { ariaLabel: 'Filter by kind' });
  kindSel.append(el('option', { value: '', textContent: 'all kinds' }));
  for (const k of all.kinds) kindSel.append(el('option', { value: k, textContent: k }));
  const tagSel = el('select', { ariaLabel: 'Filter by tag' });
  tagSel.append(el('option', { value: '', textContent: 'all tags' }));
  for (const t of all.tags) tagSel.append(el('option', { value: t, textContent: t }));
  const search = el('input', { type: 'search', placeholder: 'search id, name, rules' });
  const count = el('span');
  const header = el('header', {}, [el('h1', { textContent: 'Content catalog (dev only)' }), kindSel, tagSel, search, count]);
  const status = el('div', { className: 'status' });
  const grid = el('div', { className: 'grid' });
  container.append(header, status, grid);

  const params = new URLSearchParams(location.search);
  if (params.get('kind')) kindSel.value = params.get('kind')!;
  if (params.get('tag')) tagSel.value = params.get('tag')!;

  const refresh = (): void => {
    const data = buildCatalog(rawEntries, rawManifest, {
      kind: kindSel.value || undefined,
      tag: tagSel.value || undefined,
      search: search.value || undefined,
    });
    grid.replaceChildren(...data.entries.map((e) => renderCard(e, status)));
    count.textContent = `${data.entries.length} / ${data.totalEntries}`;
    if (data.issues.length > 0) status.textContent = data.issues.map((i) => `${i.source}: ${i.message}`).join(' | ');
  };
  kindSel.addEventListener('change', refresh);
  tagSel.addEventListener('change', refresh);
  search.addEventListener('input', refresh);
  refresh();
  return { container };
}

if (root) mountCatalog(root);

/**
 * Optional overlay: any dev page can call this (e.g. from a dev-only dynamic import) to show
 * the catalog in a floating panel toggled by a hotkey.
 */
export function installCatalogOverlay(options: { hotkey?: string } = {}): void {
  const hotkey = options.hotkey ?? 'F8';
  let panel: HTMLElement | null = null;
  window.addEventListener('keydown', (e) => {
    if (e.key !== hotkey) return;
    e.preventDefault();
    if (panel) {
      panel.remove();
      panel = null;
      return;
    }
    panel = el('div', { className: 'overlay' });
    mountCatalog(panel);
    document.body.append(panel);
  });
}

(window as unknown as { __contentCatalog: unknown }).__contentCatalog = {
  build: (filter?: { kind?: string; tag?: string; search?: string }) => buildCatalog(rawEntries, rawManifest, filter ?? {}),
  installOverlay: installCatalogOverlay,
};
