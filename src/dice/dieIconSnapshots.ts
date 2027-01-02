/**
 * Offscreen 3D GLB -> transparent PNG icon snapshots for UI dice buttons (Hand, Attack, Parry).
 *
 * Uses the exact same textured polyhedral models (`public/assets/models/hero_d{4,6,8,10,12,20}.glb`)
 * rendered on the combat floor so d4, d8, d10, d12, and d20 dice in the hand/trays unmistakably
 * match their true polyhedral geometry and carved-bone aesthetic.
 */
import * as THREE from 'three';
import { HERO_MODEL_FACES, requestHeroDieModel, type HeroDieModel } from './heroDieModels.ts';

const ICON_SIZE = 128;

const snapshotCache = new Map<number, string>();
const pendingListeners = new Map<number, Array<(url: string) => void>>();

let sharedRenderer: THREE.WebGLRenderer | null = null;
let sharedScene: THREE.Scene | null = null;
let sharedCamera: THREE.PerspectiveCamera | null = null;
let sharedDirKey: THREE.DirectionalLight | null = null;
let sharedDirRim: THREE.DirectionalLight | null = null;
let sharedAmbient: THREE.AmbientLight | null = null;

/** Maps any face count to the closest available textured GLB polyhedron. */
export function canonicalDieIconFaces(faces: number): 4 | 6 | 8 | 10 | 12 | 20 {
  if (faces <= 4) return 4;
  if (faces <= 6) return 6;
  if (faces <= 8) return 8;
  if (faces <= 10) return 10;
  if (faces <= 12) return 12;
  return 20;
}

/** Lightweight shape-accurate SVG data URI shown for ~1 frame while the GLB snapshot loads. */
export function fallbackPolyhedronSvgUrl(faces: number): string {
  const canonical = canonicalDieIconFaces(faces);
  let shape = '';
  switch (canonical) {
    case 4:
      shape = '<polygon points="64,14 114,106 14,106" fill="url(#g)" stroke="#e5c88c" stroke-width="4"/><line x1="64" y1="14" x2="64" y2="78" stroke="#6f5330" stroke-width="2.5"/><line x1="64" y1="78" x2="14" y2="106" stroke="#6f5330" stroke-width="2.5"/><line x1="64" y1="78" x2="114" y2="106" stroke="#6f5330" stroke-width="2.5"/>';
      break;
    case 8:
      shape = '<polygon points="64,10 112,64 64,118 16,64" fill="url(#g)" stroke="#e5c88c" stroke-width="4"/><polygon points="64,10 92,64 64,118 36,64" fill="rgba(255,245,215,0.22)" stroke="#6f5330" stroke-width="2.5"/><line x1="16" y1="64" x2="112" y2="64" stroke="#6f5330" stroke-width="2.5"/>';
      break;
    case 10:
      shape = '<polygon points="64,10 110,54 96,94 64,118 32,94 18,54" fill="url(#g)" stroke="#e5c88c" stroke-width="4"/><polygon points="64,10 88,64 64,96 40,64" fill="rgba(255,245,215,0.22)" stroke="#6f5330" stroke-width="2.5"/>';
      break;
    case 12:
      shape = '<polygon points="64,10 108,36 114,82 82,116 46,116 14,82 20,36" fill="url(#g)" stroke="#e5c88c" stroke-width="4"/><polygon points="64,28 94,50 82,86 46,86 34,50" fill="rgba(255,245,215,0.2)" stroke="#6f5330" stroke-width="2.5"/>';
      break;
    case 20:
      shape = '<polygon points="64,8 112,36 112,92 64,120 16,92 16,36" fill="url(#g)" stroke="#e5c88c" stroke-width="4"/><polygon points="64,24 98,84 30,84" fill="rgba(255,245,215,0.22)" stroke="#6f5330" stroke-width="2.5"/>';
      break;
    default:
      shape = '<rect x="18" y="18" width="92" height="92" rx="16" fill="url(#g)" stroke="#e5c88c" stroke-width="4"/>';
      break;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#d8bf93"/><stop offset="100%" stop-color="#7c5e3a"/></linearGradient></defs>${shape}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function ensureOffscreenRenderer(): THREE.WebGLRenderer | null {
  if (typeof document === 'undefined') return null;
  if (sharedRenderer) return sharedRenderer;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = ICON_SIZE;
    canvas.height = ICON_SIZE;
    sharedRenderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'default',
    });
    sharedRenderer.setSize(ICON_SIZE, ICON_SIZE, false);
    sharedRenderer.setPixelRatio(1);
    sharedRenderer.setClearColor(0x000000, 0);
    sharedRenderer.outputColorSpace = THREE.SRGBColorSpace;

    sharedScene = new THREE.Scene();
    sharedCamera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
    sharedCamera.position.set(0, 0.15, 3.35);
    sharedCamera.lookAt(0, 0, 0);

    sharedAmbient = new THREE.AmbientLight(0xdcc8a6, 0.95);
    sharedDirKey = new THREE.DirectionalLight(0xfff1d6, 1.55);
    sharedDirKey.position.set(2.4, 3.2, 3.0);
    sharedDirRim = new THREE.DirectionalLight(0x8ec5ff, 0.55);
    sharedDirRim.position.set(-2.8, 1.2, -1.5);
    sharedScene.add(sharedAmbient, sharedDirKey, sharedDirRim);
    return sharedRenderer;
  } catch {
    return null;
  }
}

/** Hero 3/4 angles chosen so each polyhedron's distinct silhouette & face numbers read clearly. */
function heroRotationFor(faces: number): [number, number, number] {
  switch (faces) {
    case 4: return [0.28, 0.55, 0.12];
    case 8: return [0.34, 0.62, 0.14];
    case 10: return [0.36, 0.42, 0.12];
    case 12: return [0.32, 0.48, 0.1];
    case 20: return [0.26, 0.52, 0.12];
    default: return [0.42, 0.58, 0.12];
  }
}

function renderModelSnapshot(model: HeroDieModel): string | null {
  const renderer = ensureOffscreenRenderer();
  if (!renderer || !sharedScene || !sharedCamera) return null;

  model.geometry.computeBoundingSphere();
  const radius = model.geometry.boundingSphere?.radius || 0.55;
  const center = model.geometry.boundingSphere?.center ?? new THREE.Vector3();

  const mat = new THREE.MeshStandardMaterial({
    map: model.texture,
    roughness: 0.68,
    metalness: 0.08,
  });
  const mesh = new THREE.Mesh(model.geometry, mat);
  const normScale = 0.88 / radius;
  mesh.scale.setScalar(normScale);
  mesh.position.set(-center.x * normScale, -center.y * normScale, -center.z * normScale);

  const pivot = new THREE.Group();
  const [rx, ry, rz] = heroRotationFor(model.faces);
  pivot.rotation.set(rx, ry, rz);
  pivot.add(mesh);

  sharedScene.add(pivot);
  renderer.clear();
  renderer.render(sharedScene, sharedCamera);
  const dataUrl = renderer.domElement.toDataURL('image/png');
  sharedScene.remove(pivot);
  mat.dispose();
  return dataUrl;
}

/**
 * Returns the cached PNG data URL for the given die face count if already rendered,
 * or null while loading (and invokes `onReady` once the GLB snapshot is generated).
 */
export function getDieIconSnapshot(
  faces: number,
  onReady?: (dataUrl: string) => void,
): string | null {
  const canonical = canonicalDieIconFaces(faces);
  const cached = snapshotCache.get(canonical);
  if (cached) return cached;

  if (onReady) {
    const list = pendingListeners.get(canonical);
    if (list) list.push(onReady);
    else pendingListeners.set(canonical, [onReady]);
  }

  requestHeroDieModel(canonical, (model) => {
    let url = snapshotCache.get(canonical);
    if (!url) {
      url = renderModelSnapshot(model) ?? undefined;
      if (url) snapshotCache.set(canonical, url);
    }
    const listeners = pendingListeners.get(canonical);
    pendingListeners.delete(canonical);
    if (url && listeners) {
      for (const cb of listeners) cb(url);
    }
  });
  return null;
}

/** Warm-caches all polyhedral die icon snapshots at startup. */
export function preloadDieIconSnapshots(): void {
  for (const f of HERO_MODEL_FACES) {
    if (f !== 6) getDieIconSnapshot(f);
  }
}
