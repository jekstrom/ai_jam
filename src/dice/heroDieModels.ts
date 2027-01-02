import type * as ThreeTypes from 'three';
import * as THREE from 'three';

export const HERO_MODEL_FACES = [4, 6, 8, 10, 12, 20] as const;
export const HERO_MODEL_MIN_FACES = 4;
export const HERO_MODEL_MAX_FACES = 100;

/** Dice promoted so far are listed here, so the game never requests a model that does not exist. */
export const AVAILABLE_HERO_MODELS = new Set<number>([4, 6, 8, 10, 12, 20]);

export interface HeroDieModel {
  readonly faces: number;
  readonly geometry: THREE.BufferGeometry;
  readonly texture: THREE.Texture;
}

const MODELS = HERO_MODEL_MAX_FACES + 1;
const ready: Array<HeroDieModel | null> = new Array<HeroDieModel | null>(MODELS).fill(null);
const started = new Uint8Array(MODELS);
const listeners: Array<Array<(model: HeroDieModel) => void>> = Array.from({ length: MODELS }, () => []);

/** Every whole face count from 4 to 100 has a hero model: a Tripo GLB or a generated one. */
export function isHeroModelFace(faces: number): boolean {
  return Number.isInteger(faces) && faces >= HERO_MODEL_MIN_FACES && faces <= HERO_MODEL_MAX_FACES;
}

/** Returns the shared model, or null while it is loading or when it is unavailable. */
export function getHeroDieModel(faces: number): HeroDieModel | null {
  return faces >= 0 && faces < MODELS ? ready[faces] ?? null : null;
}

function modelUrl(faces: number): string {
  const base = import.meta.env.BASE_URL || './';
  return (base.endsWith('/') ? base : base + '/') + 'assets/models/hero_d' + faces + '.glb';
}

async function load(faces: number): Promise<HeroDieModel> {
  const response = await fetch(modelUrl(faces));
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const bytes = await response.arrayBuffer();
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const gltf = await new GLTFLoader().parseAsync(bytes, '');
  let found: ThreeTypes.Mesh | null = null;
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((obj) => {
    if (found === null && (obj as ThreeTypes.Mesh).isMesh) found = obj as ThreeTypes.Mesh;
  });
  if (found === null) throw new Error('GLB has no mesh');
  const mesh: ThreeTypes.Mesh = found;
  const geometry = mesh.geometry;
  const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as ThreeTypes.MeshStandardMaterial | undefined;
  const texture = material?.map;
  if (!texture || !geometry.getAttribute('position') || !geometry.getAttribute('normal') || !geometry.getAttribute('uv')) {
    throw new Error('GLB is missing its texture, normals or UVs');
  }
  geometry.applyMatrix4(mesh.matrixWorld);
  const pos = geometry.getAttribute('position');
  const sphere = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const len = Math.hypot(x, y, z) || 1;
    sphere[i * 3] = (x / len) * 0.52;
    sphere[i * 3 + 1] = (y / len) * 0.52;
    sphere[i * 3 + 2] = (z / len) * 0.52;
  }
  geometry.setAttribute('aSpherePos', new THREE.BufferAttribute(sphere, 3));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  material?.dispose();
  return { faces, geometry, texture };
}

async function buildGenerated(faces: number): Promise<HeroDieModel> {
  const { buildHeroDieModel } = await import('./heroDieGenerator.ts');
  return buildHeroDieModel(faces);
}

/**
 * Starts loading a die model once and shares it between every renderer.
 * The callback runs immediately if the model is already loaded.
 */
export function requestHeroDieModel(faces: number, onReady: (model: HeroDieModel) => void): void {
  if (typeof window === 'undefined' || !isHeroModelFace(faces)) return;
  const fromGlb = AVAILABLE_HERO_MODELS.has(faces);
  const model = ready[faces];
  if (model) {
    onReady(model);
    return;
  }
  listeners[faces]!.push(onReady);
  if (started[faces]) return;
  started[faces] = 1;
  const job = fromGlb ? load(faces) : buildGenerated(faces);
  void job.then(
    (loaded) => {
      ready[faces] = loaded;
      const callbacks = listeners[faces]!;
      listeners[faces] = [];
      for (const cb of callbacks) cb(loaded);
    },
    (error: unknown) => {
      // Keep the plain polyhedra. A missing model is not retried during play.
      listeners[faces] = [];
      console.warn('Could not load hero d' + faces + ' model; using plain polyhedron.', error);
    },
  );
}
