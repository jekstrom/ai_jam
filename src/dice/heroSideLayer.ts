import * as THREE from 'three';
import { requestHeroDieModel, type HeroDieModel } from './heroDieModels.ts';
import { getDieShape } from './nFaceGeometry.ts';

export type SideRotation = 'combat' | 'hydra';

interface SideBucket {
  mesh: THREE.Mesh;
  geometry: THREE.InstancedBufferGeometry;
  pos: Float32Array;
  quat: Float32Array;
  posAttr: THREE.InstancedBufferAttribute;
  quatAttr: THREE.InstancedBufferAttribute;
  capacity: number;
  count: number;
  scale: number;
}

/** One material per die type, shared by the live and baked side-view layers. */
const materials = new Map<number, THREE.ShaderMaterial>();
const targetQuats = new Map<number, Float32Array>();

function sharedMaterial(model: HeroDieModel): THREE.ShaderMaterial {
  const existing = materials.get(model.faces);
  if (existing) return existing;
  const material = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: model.texture } },
    vertexShader: /* glsl */ `
      uniform sampler2D uMap;
      attribute vec4 aPosScale;
      attribute vec4 aQuat;
      varying vec2 vUv;
      varying vec3 vNormal;
      vec3 rotate(vec4 q, vec3 v) {
        vec3 t = 2.0 * cross(q.xyz, v);
        return v + q.w * t + cross(q.xyz, t);
      }
      void main() {
        vUv = uv;
        vNormal = normalize(rotate(aQuat, normal));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(rotate(aQuat, position) * aPosScale.w + aPosScale.xyz, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      varying vec2 vUv;
      varying vec3 vNormal;
      void main() {
        vec3 n = normalize(vNormal);
        float key = max(dot(n, normalize(vec3(0.45, 0.82, 0.65))), 0.0);
        vec3 base = texture2D(uMap, vUv).rgb;
        gl_FragColor = vec4(base * (0.62 + 0.55 * key), 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  materials.set(model.faces, material);
  return material;
}

function targetsFor(faces: number): Float32Array {
  const existing = targetQuats.get(faces);
  if (existing) return existing;
  const shape = getDieShape(faces);
  const out = new Float32Array((faces + 1) * 4);
  // The side-view camera looks along -Z, so turn the rolled result toward it.
  const towardCamera = new THREE.Vector3(0, 0.18, 1).normalize();
  for (let f = 0; f < faces; f++) {
    const value = shape.faceValues[f] ?? f + 1;
    if (value < 1 || value > faces) continue;
    const normal = new THREE.Vector3(shape.faceNormals[f * 3], shape.faceNormals[f * 3 + 1], shape.faceNormals[f * 3 + 2]).normalize();
    if (faces === 4) {
      // Show a side face carrying the rolled vertex at its top.
      const opposite = (f + 1) % 4;
      const z = new THREE.Vector3(shape.faceNormals[opposite * 3], shape.faceNormals[opposite * 3 + 1], shape.faceNormals[opposite * 3 + 2]).normalize().negate();
      const y = normal.clone().addScaledVector(z, -normal.dot(z)).normalize();
      const x = new THREE.Vector3().crossVectors(y, z).normalize();
      // The transpose maps the local basis onto the camera basis.
      const basis = new THREE.Matrix4().makeBasis(x, y, z).transpose();
      new THREE.Quaternion().setFromRotationMatrix(basis).toArray(out, value * 4);
    } else {
      new THREE.Quaternion().setFromUnitVectors(normal, towardCamera).toArray(out, value * 4);
    }
  }
  targetQuats.set(faces, out);
  return out;
}

function makeAttr(array: Float32Array): THREE.InstancedBufferAttribute {
  const attr = new THREE.InstancedBufferAttribute(array, 4);
  attr.setUsage(THREE.DynamicDrawUsage);
  return attr;
}

/** Instanced hero-die models for the side-view combat and Hydra scenes. */
export class HeroSideLayer {
  private readonly buckets: Array<SideBucket | undefined> = [];
  private readonly pending = new Uint8Array(101);
  private disposed = false;
  private readonly matrix = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly target = new THREE.Quaternion();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly rotation: SideRotation,
  ) {}

  request(faces: number): void {
    if (this.disposed || faces < 4 || faces > 100 || this.pending[faces] || this.buckets[faces]) return;
    this.pending[faces] = 1;
    requestHeroDieModel(faces, (model) => {
      if (this.disposed) return;
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setIndex(model.geometry.index);
      geometry.setAttribute('position', model.geometry.getAttribute('position'));
      geometry.setAttribute('normal', model.geometry.getAttribute('normal'));
      geometry.setAttribute('uv', model.geometry.getAttribute('uv'));
      const capacity = 128;
      const pos = new Float32Array(capacity * 4);
      const quat = new Float32Array(capacity * 4);
      const posAttr = makeAttr(pos);
      const quatAttr = makeAttr(quat);
      geometry.setAttribute('aPosScale', posAttr);
      geometry.setAttribute('aQuat', quatAttr);
      geometry.instanceCount = 0;
      const mesh = new THREE.Mesh(geometry, sharedMaterial(model));
      mesh.frustumCulled = false;
      mesh.visible = false;
      model.geometry.computeBoundingSphere();
      const radius = model.geometry.boundingSphere?.radius || 0.52;
      // Bounding sphere center is near the origin for these aligned dice.
      const shape = getDieShape(faces);
      let engineRadius = 0;
      for (let i = 0; i < shape.positions.length; i += 3) {
        engineRadius = Math.max(engineRadius, Math.hypot(shape.positions[i]!, shape.positions[i + 1]!, shape.positions[i + 2]!));
      }
      // Match the plain polyhedron this hero die replaces. Combat and Hydra draw
      // d5 and d6 as cubes and d7 and d8 as octahedra.
      const sideRadius = faces <= 4 ? 1 : faces <= 6 ? 1.42 * Math.sqrt(3) / 2 : faces <= 8 ? 1.05 : 1;
      targetsFor(faces);
      this.buckets[faces] = {
        mesh, geometry, pos, quat, posAttr, quatAttr, capacity, count: 0,
        scale: sideRadius / (engineRadius || radius),
      };
      this.scene.add(mesh);
    });
  }

  begin(): void {
    for (let k = 0; k < this.buckets.length; k++) {
      const b = this.buckets[k];
      if (b) b.count = 0;
    }
  }

  ready(faces: number): boolean {
    return faces >= 4 && faces <= 100 && this.buckets[faces] !== undefined;
  }

  add(faces: number, x: number, y: number, z: number, scale: number, rx: number, ry: number, rz: number, value = 0, settle = 0): void {
    const b = this.buckets[faces];
    if (!b) return;
    if (b.count >= b.capacity) this.grow(b);
    const o = b.count * 4;
    b.pos[o] = x;
    b.pos[o + 1] = y;
    b.pos[o + 2] = z;
    b.pos[o + 3] = scale * b.scale;

    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    const e = this.matrix.elements;
    if (this.rotation === 'combat') {
      e[0] = cy * cz;       e[4] = cy * sz;                       e[8] = -sy;
      e[1] = sx * sy * cz - cx * sz; e[5] = sx * sy * sz + cx * cz; e[9] = sx * cy;
      e[2] = cx * sy * cz + sx * sz; e[6] = cx * sy * sz - sx * cz; e[10] = cx * cy;
    } else {
      e[0] = cy * cz;                e[4] = -cy * sz;                e[8] = sy;
      e[1] = cx * sz + sx * sy * cz; e[5] = cx * cz - sx * sy * sz;  e[9] = -sx * cy;
      e[2] = sx * sz - cx * sy * cz; e[6] = sx * cz + cx * sy * sz;  e[10] = cx * cy;
    }
    this.q.setFromRotationMatrix(this.matrix);
    if (value >= 1 && value <= faces && settle > 0) {
      const targets = targetQuats.get(faces);
      if (targets) {
        const t = value * 4;
        this.target.set(targets[t]!, targets[t + 1]!, targets[t + 2]!, targets[t + 3]!);
        const u = Math.min(1, settle);
        this.q.slerp(this.target, u * u * (3 - 2 * u));
      }
    }
    b.quat[o] = this.q.x;
    b.quat[o + 1] = this.q.y;
    b.quat[o + 2] = this.q.z;
    b.quat[o + 3] = this.q.w;
    b.count++;
  }

  end(): number {
    let draws = 0;
    for (let k = 0; k < this.buckets.length; k++) {
      const b = this.buckets[k];
      if (!b) continue;
      b.geometry.instanceCount = b.count;
      b.mesh.visible = b.count > 0;
      if (b.count > 0) {
        draws++;
        b.posAttr.clearUpdateRanges();
        b.quatAttr.clearUpdateRanges();
        b.posAttr.addUpdateRange(0, b.count * 4);
        b.quatAttr.addUpdateRange(0, b.count * 4);
        b.posAttr.needsUpdate = true;
        b.quatAttr.needsUpdate = true;
      }
    }
    return draws;
  }

  private grow(b: SideBucket): void {
    const capacity = b.capacity * 2;
    const pos = new Float32Array(capacity * 4);
    const quat = new Float32Array(capacity * 4);
    pos.set(b.pos);
    quat.set(b.quat);
    b.pos = pos;
    b.quat = quat;
    b.capacity = capacity;
    b.posAttr = makeAttr(pos);
    b.quatAttr = makeAttr(quat);
    b.geometry.setAttribute('aPosScale', b.posAttr);
    b.geometry.setAttribute('aQuat', b.quatAttr);
  }

  dispose(): void {
    this.disposed = true;
    for (const b of this.buckets) {
      if (!b) continue;
      this.scene.remove(b.mesh);
      b.geometry.dispose();
    }
    this.buckets.length = 0;
  }
}
