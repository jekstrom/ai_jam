/**
 * Dev-only level debug view. Injected into index.html by levelDevPlugin (serve only),
 * so it never ships in the release build. Shows imported rooms and reloads on change.
 * Toggle with the "L" key or open with ?levelDebug=1.
 */
interface RoomLike {
  id: string;
  width: number;
  height: number;
  tags: string[];
  layers: Array<{ width: number; data: number[] }>;
  connectors: Array<{ direction: string; offset: number }>;
  markers: Array<{ kind: string; x: number; y: number }>;
}

const panel = document.createElement('div');
panel.id = 'ai-jam-level-debug';
panel.style.cssText =
  'position:fixed;right:8px;bottom:8px;z-index:9999;background:rgba(10,10,16,.9);color:#ddd;font:11px monospace;padding:6px;max-width:46vw;max-height:46vh;overflow:auto;border:1px solid #555;display:none';
document.body.appendChild(panel);

let visible = new URLSearchParams(location.search).get('levelDebug') === '1';
let status = 'waiting for changes';

function drawRoom(room: RoomLike): HTMLCanvasElement {
  const t = 6;
  const c = document.createElement('canvas');
  c.width = room.width * t;
  c.height = room.height * t;
  c.title = `${room.id} [${room.tags.join(', ')}]`;
  c.style.cssText = 'margin:2px;image-rendering:pixelated;border:1px solid #666';
  const g = c.getContext('2d');
  if (!g) return c;
  const layer = room.layers[0];
  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      const v = layer ? layer.data[y * layer.width + x] : 0;
      g.fillStyle = v === 0 ? '#3a3e4a' : '#1c1e26';
      g.fillRect(x * t, y * t, t, t);
    }
  }
  g.fillStyle = '#f5cd3c';
  for (const cn of room.connectors) {
    const horiz = cn.direction === 'north' || cn.direction === 'south';
    const x = horiz ? cn.offset : cn.direction === 'west' ? 0 : room.width - 1;
    const y = horiz ? (cn.direction === 'north' ? 0 : room.height - 1) : cn.offset;
    g.fillRect(x * t + 1, y * t + 1, t - 2, t - 2);
  }
  for (const m of room.markers) {
    g.fillStyle = m.kind === 'loot' ? '#3cdcdc' : '#e63ca0';
    g.fillRect(m.x * t + 1, m.y * t + 1, t - 2, t - 2);
  }
  return c;
}

async function refresh(): Promise<void> {
  try {
    const res = await fetch('/__ai_jam_levels');
    const data = (await res.json()) as { rooms: RoomLike[]; ldtk: string[] };
    panel.replaceChildren();
    const head = document.createElement('div');
    head.textContent = `levels: ${data.rooms.length} rooms, ${data.ldtk.length} ldtk — ${status} (L to hide)`;
    panel.appendChild(head);
    for (const room of data.rooms) panel.appendChild(drawRoom(room));
  } catch (err) {
    panel.textContent = `levels debug: ${String(err)}`;
  }
  panel.style.display = visible ? 'block' : 'none';
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'l' || e.key === 'L') {
    visible = !visible;
    void refresh();
  }
});

if (import.meta.hot) {
  import.meta.hot.on('ai-jam:levels-changed', (data: { file: string; imported?: { rooms: string[] } }) => {
    status = `reloaded after ${data.file}${data.imported ? ' (' + data.imported.rooms.join(', ') + ')' : ''}`;
    window.dispatchEvent(new CustomEvent('ai-jam:levels-changed', { detail: data }));
    void refresh();
  });
}

void refresh();
