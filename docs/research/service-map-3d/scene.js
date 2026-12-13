import {
  BoxGeometry,
  BufferAttribute,
  CanvasTexture,
  Color,
  ConeGeometry,
  CubicBezierCurve3,
  CylinderGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PlaneGeometry,
  RingGeometry,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  TubeGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { links, callers } from './fixture.mjs';

const tau = Math.PI * 2;
const up = new Vector3(0, 1, 0);
const at = (u, d, y = 0) => new Vector3(0.8 * u + 0.6 * d, y, -0.6 * u + 0.8 * d);
const color = (hex, scale = 1) => new Color(hex).multiplyScalar(scale);
const offset = (p, x, y, z) => new Vector3(p.x + x, p.y + y, p.z + z);
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const palettes = {
  dark: {
    grid: '#498ca2',
    base: '#132939',
    top: '#27445c',
    body: '#2f5371',
    trim: '#688dac',
    glass: '#102538',
    trace: '#56839e',
    ink: '#142636',
    cool: '#7bcedc',
    route: '#79e7fc',
    critical: '#ff624b',
    warn: '#ffba53',
    peer: '#b89cfa',
  },
  light: {
    grid: '#478aa4',
    base: '#526e8a',
    top: '#c7e4ef',
    body: '#88aecd',
    trim: '#e9f8ff',
    glass: '#294766',
    trace: '#6588a4',
    ink: '#526b83',
    cool: '#208ca1',
    route: '#007f9d',
    critical: '#ea402c',
    warn: '#ba6800',
    peer: '#8155c0',
  },
};

// Bake three levels of face shading into reusable geometry. All the window
// strips, vents, decks, rails and rack slots share a single draw per shape.
function faceted(geometry) {
  const normal = geometry.getAttribute('normal');
  const tones = new Float32Array(normal.count * 3);
  for (let i = 0; i < normal.count; i++) {
    const brightness = clamp(
      0.62 + normal.getY(i) * 0.52 - normal.getX(i) * 0.35 + normal.getZ(i) * 0.21,
      0.19,
      1.18,
    );
    tones.set([brightness * 0.98, brightness, brightness * 1.06], i * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(tones, 3));
  return geometry;
}

function radial() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [st, a] of [
    [0, 1],
    [0.3, 0.66],
    [0.65, 0.16],
    [1, 0],
  ])
    g.addColorStop(st, 'rgba(255,255,255,' + a + ')');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new CanvasTexture(c);
}

function grid(tone) {
  const plane = new Mesh(
    new PlaneGeometry(160, 160),
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { ink: { value: color(tone) } },
      vertexShader: `varying vec2 point;
      void main(){ point = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      fragmentShader: `varying vec2 point; uniform vec3 ink;
      void main(){
        vec2 p=point*.55;
        vec2 w=max(fwidth(p),vec2(.00001));
        vec2 d=abs(fract(p+.5)-.5)/w;
        float line=1.-smoothstep(0.,1.,min(d.x,d.y));
        float dotLight=1.-smoothstep(0.,2.,length(d));
        float vignette=1.-smoothstep(5.,28.,length(point));
        gl_FragColor=vec4(ink, (.24*line+.65*dotLight)*vignette);
        #include <colorspace_fragment>
      }`,
    }),
  );
  plane.rotation.x = -Math.PI / 2;
  return plane;
}

export function build(data, state, light) {
  const { mode, id, index } = state;
  const slice = mode === 'cutaway';
  const selected = data.find((e) => e.id === id);
  const p = palettes[light ? 'light' : 'dark'];
  const tones = (e) => p[e.status] ?? (e.peer ? p.peer : p.cool);
  const context = callers(id);
  const focused = mode === 'callers';
  const scene = new Scene();
  const labels = [],
    hits = [],
    traffic = [];
  const floor = grid(p.grid);
  floor.position.y = slice ? -7.7 : -0.12;
  scene.add(floor);
  const dot = radial();
  const pieces = new Map();
  const dummy = new Object3D();
  function part(shape, v, w, h, l, tone, rotation = 0) {
    dummy.position.copy(v);
    dummy.scale.set(w, h, l);
    dummy.rotation.set(0, rotation, 0);
    dummy.updateMatrix();
    if (!pieces.has(shape)) pieces.set(shape, []);
    pieces.get(shape).push([dummy.matrix.clone(), color(tone)]);
  }
  const box = (v, x, y, z, w, h, l, c, rot) => part('block', offset(v, x, y, z), w, h, l, c, rot);
  const drum = (v, y, r, h, c) => part('drum', offset(v, 0, y, 0), r, h, r, c);

  function glow(v, size, tone, opacity = 0.5) {
    const m = new Mesh(
      new PlaneGeometry(size, size),
      new MeshBasicMaterial({
        map: dot,
        color: tone,
        transparent: true,
        opacity,
        depthWrite: false,
      }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.copy(v);
    m.renderOrder = 1;
    scene.add(m);
  }
  function ring(v, r, w, c, start = 0, arc = tau) {
    const mesh = new Mesh(new RingGeometry(r, r + w, 96, 1, start, arc), new MeshBasicMaterial({ color: c }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.copy(v);
    scene.add(mesh);
  }
  function radar(v, tone, r) {
    ring(offset(v, 0, 0.02, 0), r, 0.041, tone);
    for (let i = 0; i < 4; i++) ring(offset(v, 0, 0.023, 0), r + 0.17, 0.07, tone, (i * tau) / 4 + 0.2, 0.6);
    glow(offset(v, 0, 0.015, 0), r * 4, tone, light ? 0.4 : 0.65);
  }
  function pick(v, w, h, l, action) {
    const m = new Mesh(new BoxGeometry(w, h, l), new MeshBasicMaterial({ visible: false }));
    m.position.copy(offset(v, 0, h / 2, 0));
    m.updateMatrixWorld();
    m.userData = action;
    hits.push(m);
  }
  function label(v, name, entity, extra, active, index, priority = 0) {
    const tone = tones(entity);
    labels.push({ v, name, id: entity.id, extra, active, index, tone, priority });
  }

  // Luminous one-way paths. The tapered arrows carry direction even at rest.
  function path(a, b, tone, strong = false, async = false, lift = 0.8, down = false) {
    const mid = (a.y + b.y) / 2;
    const curve = new CubicBezierCurve3(
      a,
      down ? new Vector3(a.x, mid, a.z) : a.clone().lerp(b, 0.28).addScaledVector(up, lift),
      down ? new Vector3(b.x, mid, b.z) : a.clone().lerp(b, 0.72).addScaledVector(up, lift),
      b,
    );
    const width = strong ? 0.075 : 0.038;
    if (async) {
      for (let i = 1; i < 24; i += 2) {
        const v = curve.getPoint(i / 25);
        const next = curve.getPoint((i + 1.15) / 25);
        const direction = next.clone().sub(v);
        const center = v.clone().lerp(next, 0.5);
        const m = new Mesh(
          new CylinderGeometry(width, width, direction.length(), 5),
          new MeshBasicMaterial({ color: tone }),
        );
        m.quaternion.setFromUnitVectors(up, direction.normalize());
        m.position.copy(center);
        scene.add(m);
      }
    } else {
      const cable = new Mesh(new TubeGeometry(curve, 36, width, 6), new MeshBasicMaterial({ color: tone }));
      scene.add(cable);
      if (strong)
        for (const scale of [2, 4]) {
          scene.add(
            new Mesh(
              new TubeGeometry(curve, 32, width * scale, 6),
              new MeshBasicMaterial({
                color: tone,
                transparent: true,
                opacity: 0.33 / scale,
                depthWrite: false,
              }),
            ),
          );
        }
    }
    const pos = down ? 0.47 : 0.56;
    const arrow = new Mesh(
      new ConeGeometry(strong ? 0.24 : 0.162, strong ? 0.6 : 0.45, 8),
      new MeshBasicMaterial({ color: tone }),
    );
    arrow.position.copy(curve.getPoint(pos));
    arrow.quaternion.setFromUnitVectors(up, curve.getTangent(pos));
    scene.add(arrow);
    if (strong) {
      const point = new Mesh(
        new SphereGeometry(0.103, 10, 8),
        new MeshBasicMaterial({ color: light ? tone : '#fffdeb' }),
      );
      point.position.copy(curve.getPoint(0.37));
      scene.add(point);
      traffic.push({ point, curve });
    }
  }

  function pad(v, tone, picked, w = 2.94, l = w) {
    glow(offset(v, 0.1, -0.065, 0.12), Math.max(w, l) * 2.06, '#031426', light ? 0.39 : 0.93);
    box(v, 0, 0.12, 0, w, 0.22, l, p.base);
    box(v, 0, 0.25, 0, w - 0.05, 0.055, l - 0.05, tone);
    box(v, 0, 0.34, 0, w - 0.02, 0.13, l - 0.02, p.top);
    box(v, 0, 0.42, 0, w - 0.34, 0.04, l - 0.34, p.ink);
    for (const i of [-1, 1])
      for (const j of [-1, 1]) {
        box(v, i * (w * 0.5 - 0.13), 0.431, j * (l * 0.5 - 0.3), 0.05, 0.04, 0.36, picked ? tone : p.trim);
        box(v, i * (w * 0.5 - 0.3), 0.431, j * (l * 0.5 - 0.13), 0.36, 0.04, 0.05, picked ? tone : p.trim);
      }
  }

  function building(v, e, h, chosen, dim) {
    const danger = !!e.status;
    // Preserve the footprint of the wider system without competing with a
    // focused route. Darkening meshes on a light background makes them louder.
    if (dim) {
      const base = light ? '#cedfe8' : '#152c3e',
        top = light ? '#dfedf4' : '#1e3547';
      if (e.peer) {
        drum(v, 0.1, 1.34, 0.18, base);
        drum(v, 0.22, 1.08, 0.12, top);
      } else {
        box(v, 0, 0.1, 0, 2.75, 0.2, 2.75, base);
        box(v, 0, 0.22, 0, 2.5, 0.08, 2.5, top);
        for (let k = 0; k < 3; k++) box(v, -0.64 + 0.65 * k, 0.29, 0, 0.42, 0.075, 1.7, base);
      }
      return 0.3;
    }
    const tone = color(tones(e));
    const face = color(p.body);
    const glass = color(p.glass);
    if (chosen) radar(v, tone, 2.28);
    if (e.peer) {
      drum(v, 0.15, 1.44, 0.24, p.base);
      drum(v, 0.31, 1.41, 0.08, tone);
      drum(v, 0.42, 1.4, 0.16, p.top);
      for (let j = 0; j < 3; j++) {
        drum(v, 0.64 + j * 0.38, 0.96, 0.36, face);
        drum(v, 0.78 + j * 0.38, 0.985, 0.09, tone);
      }
      drum(v, 1.64, 0.98, 0.09, glass);
      drum(v, 1.7, 0.86, 0.08, tone);
      return 1.74;
    }
    pad(v, tone, chosen);
    // Alternate silhouettes at equivalent heights. Shape is decorative,
    // only the top floor encodes p95.
    const style = [...e.id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 3;
    const floors = Math.ceil(h / 0.32);
    if (!danger && style === 1) {
      const trim = color(tone, 0.78);
      for (let side = 0; side < 2; side++) {
        const x = side === 0 ? -0.55 : 0.52,
          height = side === 0 ? h : h * 0.62;
        const z = side === 0 ? -0.28 : 0.24;
        box(v, x, 0.48 + height / 2, z, 0.95, height, 1.58, glass);
        for (let j = 1; j <= floors; j++) {
          const roof = j === floors;
          box(v, x, 0.48 + (height * j) / floors, z, 1.03, 0.085, 1.66, roof ? trim : face);
        }
        for (let j = 0; j < 4; j++)
          box(
            v,
            x - 0.36 + j * 0.24,
            0.48 + height / 2,
            z + 0.82,
            0.075,
            height,
            0.05,
            j === 1 ? trim : face,
          );
        box(v, x, 0.56 + height, z, 0.83, 0.09, 1.38, p.trim);
        box(v, x, 0.63 + height, z - 0.2, 0.56, 0.09, 0.6, face);
      }
      box(v, -0.59, 0.64, 0.92, 0.96, 0.38, 0.45, p.top);
      for (let j = 0; j < 3; j++) box(v, -0.88 + j * 0.26, 0.86, 0.92, 0.13, 0.06, 0.4, p.trim);
      return h + 0.8;
    }
    if (!danger && style === 2) {
      const levels = Math.max(3, Math.round(h / 0.48));
      for (let j = 0; j < levels; j++) {
        const y = 0.48 + (j * h) / levels;
        const width = 2.05 - (j >= levels - 2 ? 0.55 : 0);
        box(v, 0, y + 0.22, 0, width, h / levels, 1.63, glass);
        box(v, 0, y + h / levels, 0, width + 0.11, 0.095, 1.75, j === levels - 1 ? tone : p.trim);
        for (let k = 0; k < 5; k++)
          box(
            v,
            (k - 2) * width * 0.18,
            y + 0.18,
            0.827,
            width * 0.116,
            0.12,
            0.035,
            (j + k) % 3 === 1 ? tone : face,
          );
        box(v, width / 2 + 0.016, y + 0.18, 0, 0.035, 0.12, 1.24, j % 2 === 0 ? face : tone);
      }
      box(v, 0, 0.62 + h, 0, 1.24, 0.18, 1.41, face);
      box(v, -0.29, 0.8 + h, -0.26, 0.46, 0.22, 0.57, glass);
      for (let j = 0; j < 8; j++) box(v, -0.94 + j * 0.27, 0.57, 1.07, 0.096, 0.15, 0.26, face);
      return h + 0.96;
    }
    const baseY = 0.48,
      w = 1.53,
      depth = 1.34;
    const frame = danger ? color(tone, 0.49) : face;
    box(v, -0.29, baseY + h / 2, -0.14, w, h, depth, frame);
    // Tall recessed glass façades, mullions, alternating illuminated floors.
    for (let k = 0; k < floors; k++) {
      const y = baseY + ((k + 0.45) * h) / floors;
      const bright = (k + e.id.length) % 4 === 1 || danger;
      const pane = bright ? color(tone, danger ? 0.88 : 0.56) : glass;
      box(v, -0.29, y, 0.54, w - 0.18, 0.144, 0.04, pane);
      box(v, 0.49, y, -0.14, 0.06, 0.14, depth - 0.16, bright ? color(tone, 0.49) : glass);
      box(v, -0.66 + (k % 3) * 0.37, y, 0.57, 0.2, 0.113, 0.036, color(tone, 1.3));
      if (danger) {
        box(
          v,
          -0.66 + ((k + 1) % 3) * 0.37,
          y,
          0.571,
          0.19,
          0.11,
          0.036,
          k % 2 === 0 ? '#ffce91' : color(tone, 1.65),
        );
        box(v, 0.531, y, -0.52 + (k % 4) * 0.25, 0.02, 0.092, 0.134, color(tone, 0.9));
      }
    }
    for (let k = 0; k < 3; k++) box(v, -0.65 + 0.36 * k, baseY + h / 2, 0.595, 0.047, h, 0.054, frame);
    box(v, -0.29, baseY + h, -0.14, w + 0.09, 0.135, depth + 0.09, tone);
    box(v, -0.29, baseY + h + 0.1, -0.14, w - 0.05, 0.1, depth - 0.05, glass);
    box(v, -0.44, baseY + h + 0.21, -0.23, 0.72, 0.17, 0.66, face);
    for (let i = 0; i < 4; i++) box(v, -0.68 + 0.16 * i, baseY + h + 0.318, -0.23, 0.079, 0.06, 0.5, p.trim);
    // Low mechanical wing and illuminated utility shaft.
    box(v, 0.84, baseY + h * 0.31, -0.11, 0.47, h * 0.62, 1.3, glass);
    for (let i = 0; i < 3; i++)
      box(v, 0.68 + 0.155 * i, baseY + h * 0.31, 0.565, 0.07, h * 0.62, 0.052, frame);
    box(v, 0.84, baseY + h * 0.62, -0.11, 0.5, 0.09, 1.32, tone);
    if (danger) {
      box(v, 0.84, baseY + h * 0.31, -0.11, 0.47, h * 0.62, 1.3, color(tone, 0.22));
      for (let k = 1; k < 7; k++)
        box(v, 1.09, baseY + h * 0.083 * k, -0.11, 0.028, 0.08, 1.1, color(tone, 0.78));
      for (const x of [-1.045, 0.456]) box(v, x, baseY + h / 2, 0.56, 0.047, h, 0.047, tone);
    }
    box(v, -0.27, baseY + h * 0.14, 0.93, 1.63, h * 0.28, 0.54, face);
    for (let k = 0; k < 5; k++)
      box(v, -0.91 + 0.32 * k, baseY + h * 0.14, 1.21, 0.15, h * 0.17, 0.035, glass);
    box(v, -0.27, baseY + h * 0.28, 0.93, 1.69, 0.056, 0.56, p.trim);
    for (let k = 0; k < 3; k++) box(v, 0.87, 0.52, 0.74 + k * 0.15, 0.42, 0.19, 0.09, face);
    if (chosen || danger) {
      glow(offset(v, 0, 0.45, 0), 5.4, tone, 0.42);
      box(v, 0.37, baseY + h + 0.42, -0.55, 0.05, 0.85, 0.05, tone);
      box(v, 0.37, baseY + h + 0.9, -0.55, 0.12, 0.13, 0.12, '#fffbdb');
      ring(offset(v, 0.37, baseY + h + 0.9, -0.55), 0.21, 0.035, tone);
      glow(offset(v, 0.37, baseY + h + 0.9, -0.55), 2.31, tone, 0.85);
    }
    return baseY + h + (chosen || danger ? 0.94 : 0.37);
  }
  function city() {
    const centers = new Map();
    for (const e of data) {
      const v = at(e.u, e.d);
      const chosen = e.id === id;
      const dim = focused && !context.has(e.id);
      const height = building(v, e, 1 + 4 * Math.sqrt(e.p95 / 850), chosen, dim);
      centers.set(e.id, v);
      pick(v, 2.84, height, 2.84, { id: e.id });
      if (!dim)
        label(
          offset(v, 0, height + 0.63, 0),
          e.id,
          e,
          chosen || e.status ? e.p95 + ' ms' : '',
          chosen,
          undefined,
          e.status ? 3 : e.peer ? 0 : 1,
        );
    }
    for (const link of links) {
      const before = context.has(link.parent) && context.has(link.child);
      if (focused && !before) continue;
      const highlighted = before || link.parent === id;
      const v1 = centers.get(link.parent),
        v2 = centers.get(link.child);
      const delta = v2.clone().sub(v1).normalize();
      const a = offset(v1, 0, 0.5, 0).addScaledVector(delta, 1.45);
      const b = offset(v2, 0, 0.5, 0).addScaledVector(delta, -1.45);
      const shade =
        link.kind === 'database'
          ? p.peer
          : link.child === id
            ? tones(selected)
            : highlighted
              ? p.route
              : p.trace;
      path(a, b, shade, highlighted, link.kind === 'messaging', highlighted ? 1.65 : 0.7);
    }
  }

  function cutaway() {
    const tone = tones(selected);
    const apex = at(0, -0.5, 4.35);
    const roof = building(apex, selected, 2.18, true, false);
    label(offset(apex, 0, roof + 0.66, 0), id, selected, selected.p95 + ' ms', true, undefined, 4);
    // Stable columns keep each process with the host where it was observed.
    selected.instances.forEach((r, j) => {
      const x = (j - 1) * 8.05;
      const chosen = index === j;
      const heat = r.cpu >= 90;
      const hotHost = r.hostCPU >= 90;
      const chip = at(x, 1, -0.95);
      const server = at(x, 1, -7.1);
      const hue = heat ? p.critical : p.cool;
      const stripe = hotHost ? p.critical : p.cool;
      const active = chosen || heat;
      const here = { ...selected, status: heat ? 'critical' : null };
      path(offset(apex, 0, 0.1, 0), offset(chip, 0, 1.32, 0), hue, active, false, 0, true);
      path(chip, offset(server, 0, 2, 0), stripe, chosen || hotHost, false, 0, true);
      pad(chip, hue, chosen, 3.95, 3.12);
      const action = { id, index: j };
      pick(chip, 4, 1.8, 3, action);
      pick(server, 4.7, 2.2, 3.4, action);
      if (chosen) {
        radar(chip, hue, 2.54);
        radar(server, stripe, 3);
      }
      // A package on a circuit board, with pins and a finned heat sink.
      box(chip, 0, 0.56, 0, 2.62, 0.25, 2.23, p.body);
      box(chip, 0, 0.75, 0, 2.23, 0.18, 1.91, hue);
      box(chip, 0, 0.91, 0, 2.11, 0.13, 1.77, p.ink);
      for (let k = 0; k < 11; k++) {
        box(chip, -0.92 + k * 0.185, 1.09, 0, 0.1, 0.3, 1.58, heat ? color(hue, 0.8) : p.trim);
        for (const side of [-1, 1]) {
          box(chip, -1.19 + k * 0.235, 0.5, 1.22 * side, 0.11, 0.07, 0.23, hue);
          box(chip, 1.45 * side, 0.5, -0.96 + k * 0.19, 0.25, 0.07, 0.1, hue);
        }
      }
      // Horizontal server chassis, individual drive bays and status lights.
      pad(server, stripe, chosen, 4.75, 3.52);
      for (let k = 0; k < 3; k++) {
        const y = 0.73 + k * 0.49;
        box(server, 0, y, 0, 4.07, 0.44, 2.84, p.body);
        box(server, 0, y, 1.45, 3.9, 0.34, 0.06, p.glass);
        for (let n = 0; n < 10; n++) {
          box(server, -1.71 + 0.3 * n, y, 1.5, 0.22, 0.21, 0.08, p.top);
          box(server, 2.045, y, -1.15 + 0.247 * n, 0.06, 0.19, 0.115, p.ink);
        }
        box(server, 1.59, y, 1.51, 0.4, 0.1, 0.09, stripe);
        box(server, 0, y + 0.213, 0, 4.12, 0.036, 2.88, k === 2 ? stripe : p.trim);
      }
      box(server, 0, 1.97, 0, 3.88, 0.11, 2.58, p.top);
      for (let k = 0; k < 12; k++) box(server, -1.24 + k * 0.218, 2.04, 0, 0.105, 0.035, 1.6, p.ink);
      const chipLabel = at(x, 1, -0.95).addScaledVector(at(0, 1), 4.43);
      const hostLabel = at(x, 1, -7.1).addScaledVector(at(0, 1), 4.82);
      label(chipLabel, r.id, here, r.p95.toLocaleString('en-US') + ' ms', chosen, j, 2);
      label(
        hostLabel,
        r.host,
        { ...here, status: hotHost ? 'critical' : null },
        r.hostCPU + '% CPU',
        false,
        j,
        2,
      );
    });
  }
  if (slice) cutaway();
  else city();

  for (const [shape, items] of pieces) {
    const geometry = faceted(shape === 'block' ? new BoxGeometry() : new CylinderGeometry(1, 1, 1, 40));
    const mesh = new InstancedMesh(geometry, new MeshBasicMaterial({ vertexColors: true }), items.length);
    items.forEach(([matrix, tint], i) => {
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, tint);
    });
    scene.add(mesh);
  }
  // Batch immutable, opaque cables, rings and arrows into one draw. Leave
  // translucent halos sorted by Three and moving particles independent.
  const fixed = scene.children.filter(
    (m) => !m.isInstancedMesh && !m.material.transparent && !traffic.some((t) => t.point === m),
  );
  if (fixed.length > 1) {
    const geometries = fixed.map((m) => {
      const g = m.geometry;
      m.updateMatrix();
      g.applyMatrix4(m.matrix);
      const n = g.getAttribute('position').count;
      const flat = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) m.material.color.toArray(flat, 3 * i);
      g.setAttribute('color', new BufferAttribute(flat, 3));
      return g;
    });
    const combined = mergeGeometries(geometries);
    if (combined) {
      scene.add(new Mesh(combined, new MeshBasicMaterial({ vertexColors: true })));
      for (const m of fixed) {
        scene.remove(m);
        m.geometry.dispose();
        m.material.dispose();
      }
    }
  }
  return { scene, hits, labels, traffic, dot };
}
