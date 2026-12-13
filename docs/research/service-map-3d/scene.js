import {
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CubicBezierCurve3,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshBasicMaterial,
  Points,
  PointsMaterial,
  RingGeometry,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  TubeGeometry,
  Vector3,
} from 'three';
import { links, callers, depth, residents, defaultInstance } from './fixture.mjs';

const tau = Math.PI * 2;
const vec = (...xyz) => new Vector3(...xyz);
const offset = (origin, ...xyz) => origin.clone().add(vec(...xyz));
const smooth = (a, b, v) => {
  const x = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return x * x * (3 - 2 * x);
};
const point = (e) => vec(e.x, e.y, (depth.get(e.id) - 2) * 4.1);
const ms = (n) => n.toLocaleString('en-US') + ' ms';

function haloTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [t, o] of [
    [0, 1],
    [0.19, 0.68],
    [0.42, 0.21],
    [0.7, 0.04],
    [1, 0],
  ])
    grad.addColorStop(t, 'rgba(255,255,255,' + o + ')');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  return new CanvasTexture(c);
}

// Transparent boundaries keep their contents visible from either side.
// Both the glass rim and the solid process cores use view-dependent light.
function surface(tone, core, light) {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      tint: { value: new Color(tone) },
      fade: { value: 1 },
      solid: { value: core },
      day: { value: light },
    },
    vertexShader: `
      varying vec3 n;
      varying vec3 eye;
      varying vec3 unit;
      void main(){
        vec4 p=modelViewMatrix*vec4(position,1.);
        eye=-p.xyz;
        n=normalMatrix*normal;
        unit=normalize(position);
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader: `
      varying vec3 n;
      varying vec3 eye;
      varying vec3 unit;
      uniform float fade;
      uniform vec3 tint;
      uniform bool solid,day;
      void main(){
        vec3 N=normalize(n);
        vec3 E=normalize(eye);
        float f=1.-max(0.,dot(N,E));
        float edge=pow(f,2.8);
        float lighting=max(0.,dot(N,normalize(vec3(-.55,.74,.37))));
        float glint=pow(max(0.,dot(normalize(vec3(-.45,.61,.67)),N)),56.);
        float band=pow(abs(sin(22.*unit.y)),60.);
        float grid=step(.986,cos(91.*unit.y))*step(.87,cos(48.*atan(unit.z,unit.x)));
        float rim=pow(max(0.,1.-abs(f-.63)*4.),4.);
        vec3 c=tint;
        float a;
        if(solid){
          c=tint*(.33+1.1*lighting)+vec3(.7)*glint+edge*.74;
          a=1.;
        }else{
          c=mix(tint*.44,tint,lighting+edge*.92)+tint*(rim*.68+grid*.45);
          c+=vec3(1.)*(.8*glint+.65*pow(f,5.))*(day?.28:1.);
          a=.06+1.06*edge+.19*lighting*lighting+glint*.64+band*.042+grid*.32+rim*.30;
        }
        gl_FragColor=vec4(c,fade*min(1.,a));
        #include <colorspace_fragment>
      }`,
  });
}

export function build(data, view, light) {
  const scene = new Scene(),
    dot = haloTexture(),
    labels = [],
    hits = [],
    traffic = [];
  const selected = data.find((e) => e.id === view.id);
  const active = selected.instances[view.index];
  const route = callers(view.id);

  const origin = point(selected);
  const colors = light
    ? {
        primary: '#007c92',
        cool: '#14758e',
        line: '#527f9c',
        amber: '#c16b00',
        red: '#ed4221',
        peer: '#763abb',
        host: '#464eae',
        pale: '#255a7b',
      }
    : {
        primary: '#64f3fb',
        cool: '#5cc8ef',
        line: '#6498bf',
        amber: '#ffb750',
        red: '#ff654b',
        peer: '#bc91ff',
        host: '#9296ff',
        pale: '#c4f9ff',
      };
  const tint = (e) =>
    e.status === 'critical'
      ? colors.red
      : e.status
        ? colors.amber
        : e.peer
          ? colors.peer
          : route.has(e.id)
            ? colors.primary
            : colors.cool;
  const processTone = (r) => (r.cpu >= 90 ? colors.red : colors.primary);
  const layers = [];
  function layer(fn) {
    const g = new Group();
    scene.add(g);
    layers.push([g, fn]);
    return g;
  }
  let side = 0;
  const orbits = layer((t) => side * (1 - smooth(0.03, 0.26, t)));
  const overview = layer((t) => 1 - smooth(0.04, 0.36, t));
  const context = layer((t) => (1 - smooth(0.04, 0.36, t)) * (1 - smooth(0, 0.7, side)));
  const selectedShell = layer((t) => 1 - smooth(0.59, 0.88, t));
  const strands = layer((t) => smooth(0.12, 0.38, t) * (1 - smooth(0.58, 0.91, t)));
  const tracked = layer(() => 1);
  const sphere = new SphereGeometry(1, 48, 32);
  const coreGeom = new SphereGeometry(1, 24, 16);
  const diamond = new IcosahedronGeometry(1, 0);
  const arrowGeom = new ConeGeometry(1, 1, 12);
  const up = vec(0, 1, 0);
  const on = (g, m, v, r, order = 1) => {
    g.add(m);
    m.position.copy(v);
    m.scale.setScalar(r);
    m.renderOrder = order;
    return m;
  };
  function flat(tone, opacity = 1) {
    return new MeshBasicMaterial({
      color: tone,
      transparent: true,
      opacity,
      depthWrite: false,
      side: DoubleSide,
    });
  }
  function glow(g, v, r, tone, opacity) {
    const m = new Sprite(
      new SpriteMaterial({ map: dot, color: tone, depthWrite: false, opacity: opacity * (light ? 0.45 : 1) }),
    );
    return on(g, m, v, r, 0);
  }
  function ring(g, v, r, stroke, tone, alpha, normal, arc = tau, start = 0) {
    const m = new Mesh(
      new RingGeometry(r, r + stroke, Math.max(8, Math.ceil((110 * arc) / tau)), 1, start, arc),
      flat(tone, alpha),
    );
    on(g, m, v, 1, 4);
    m.quaternion.setFromUnitVectors(vec(0, 0, 1), normal.clone().normalize());
    return m;
  }
  function boundary(g, v, r, tone, focused = false, peer = false) {
    glow(g, v, r * 5.1, tone, focused ? 0.38 : 0.18);
    on(g, new Mesh(peer ? diamond : sphere, surface(tone, false, light)), v, r, 3);
    if (peer)
      on(
        g,
        new Mesh(
          diamond,
          new MeshBasicMaterial({ color: tone, transparent: true, opacity: 0.7, wireframe: true }),
        ),
        v,
        r,
        4,
      );
    if (focused) {
      const dir = vec(-0.48, 0.36, 0.95);
      ring(g, v, r * 1.21, 0.014, tone, 0.64, dir);
      for (let i = 0; i < 4; i++) ring(g, v, r * 1.25, 0.05, tone, 0.85, dir, 0.24, (tau * i) / 4 + 0.08);
    }
  }
  function core(g, v, r, tone, focus = false) {
    const ball = new Group();
    g.add(ball);
    ball.position.copy(v);
    on(ball, new Mesh(coreGeom, surface(tone, true, light)), vec(), r, 2);
    glow(ball, vec(), r * 6.3, tone, 0.54);
    if (focus) {
      const normal = vec(-0.6, 0.2, 1);
      ring(ball, vec(), r * 1.49, r * 0.055, tone, 1, normal);
      ring(ball, vec(), r * 1.8, r * 0.034, tone, 0.76, vec(-0.87, -0.56, 0.43), 4.9);
    }
    return ball;
  }
  // Hit volumes are independent of the translucent surfaces.
  function target(v, r, action, show, details) {
    const mesh = new Mesh(coreGeom, new MeshBasicMaterial({ visible: false }));
    mesh.scale.setScalar(r);
    mesh.userData = action;
    mesh.position.copy(v);
    hits.push({ mesh, show, v });
    if (details) labels.push({ ...details, v, r, action, show });
  }
  function strand(g, curve, tone, r, alpha, arrow = false, dashed = false) {
    const geo = new TubeGeometry(curve, 48, r, 6, false);
    if (dashed) {
      const old = geo.index.array;
      geo.setIndex(Array.from(old).filter((_, i) => Math.floor(i / (36 * 3)) % 2 === 0));
    }
    const tube = new Mesh(geo, flat(tone, alpha));
    g.add(tube);
    if (arrow) {
      const t = 0.61;
      const head = new Mesh(arrowGeom, flat(tone, Math.min(1, alpha + 0.3)));
      on(g, head, curve.getPoint(t), 1, 1);
      head.scale.set(0.117, 0.36, 0.117);
      head.quaternion.setFromUnitVectors(up, curve.getTangent(t));
    }
  }
  function motion(g, curve, tone) {
    const spark = on(g, new Mesh(coreGeom, flat(tone)), curve.getPoint(0.42), 0.09, 5);
    traffic.push({ curve, spark });
    spark.visible = false;
  }

  // Background reference points make perspective and parallax apparent on orbit.
  const particles = [];
  for (let i = 0; i < 1300; i++) {
    const r = 28 + 12 * Math.sin(i * 1.71);
    const y = 2 * ((i * 0.75487766) % 1) - 1;
    const a = i * 2.39996;
    particles.push(r * Math.sqrt(1 - y * y) * Math.cos(a), r * y, r * Math.sqrt(1 - y * y) * Math.sin(a));
  }
  const dots = new BufferGeometry();
  dots.setAttribute('position', new Float32BufferAttribute(particles, 3));
  scene.add(
    new Points(
      dots,
      new PointsMaterial({
        size: 0.044,
        color: colors.line,
        transparent: true,
        depthWrite: false,
        opacity: light ? 0.36 : 0.62,
      }),
    ),
  );

  // A turn toward the depth axis reveals the actual dependency stages.
  // The guides share the same coordinates as the front view.
  const stages = new Map();
  for (const e of data) {
    if (!route.has(e.id)) continue;
    const d = depth.get(e.id);
    if (!stages.has(d)) stages.set(d, []);
    stages.get(d).push(e);
  }
  for (const [d, members] of stages) {
    const xs = members.map((e) => e.x),
      ys = members.map((e) => e.y);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const y = (Math.min(...ys) + Math.max(...ys)) / 2;
    const z = point(members[0]).z;
    const rx = 2.4 + Math.max(...xs) - x,
      ry = 2.4 + Math.max(...ys) - y;
    const enabled = members.includes(selected);
    const hue = enabled ? colors.primary : colors.line;
    const center = vec(x, y, z);
    const normal = vec(0, 0, 1);
    const plane = ring(orbits, center, 0, 1, hue, light ? 0.055 : 0.065, normal);
    plane.renderOrder = -2;
    plane.scale.set(rx, ry, 1);
    ring(orbits, center, 1, 0.039 / ry, hue, 0.7, normal).scale.set(rx, ry, 1);
    labels.push({
      v: offset(center, 0, ry + 0.32, 0),
      r: 0.05,
      kind: 'stage',
      priority: 3,
      tone: hue,
      name: d ? 'Stage ' + d : 'Entry',
      show: (t) => side > 0.55 && t < 0.14,
    });
  }
  const coords = new Map(data.map((e) => [e.id, point(e)]));
  for (const { parent, child, kind } of links) {
    const hot = route.has(parent) && route.has(child);

    const a = coords.get(parent),
      b = coords.get(child);
    const curve = new CubicBezierCurve3(a, offset(a, 0, 0.5, 1.8), offset(b, 0, 0.5, -1.8), b);
    const tone = kind === 'database' ? colors.peer : hot ? colors.primary : colors.line;
    strand(
      hot ? overview : context,
      curve,
      tone,
      hot ? 0.049 : 0.024,
      hot ? 1 : 0.68,
      true,
      kind === 'messaging',
    );
    if (hot) motion(overview, curve, colors.pale);
  }
  const paths = [];
  const sizeOf = (e) => (e.peer ? 0.73 : 1.06);
  const frame = new Mesh(
    new IcosahedronGeometry(0.65, 1),
    new MeshBasicMaterial({ color: tint(selected), transparent: true, wireframe: true, opacity: 0.42 }),
  );
  on(strands, frame, origin, 1, 2);
  const iris = vec(-0.76, 0.21, 0.38);
  ring(strands, origin, 1.27, 0.019, tint(selected), 0.82, iris);
  ring(strands, origin, 1.37, 0.046, tint(selected), 0.94, iris, 1.36, 0.25);
  ring(strands, origin, 1.37, 0.046, tint(selected), 0.94, iris, 1.36, 3.4);
  // Each core has exactly one position as the camera travels between
  // service membership and runtime placement.
  const start = (e, i) =>
    offset(
      point(e),
      ...[
        [0.16, 0.56, -0.26],
        [-0.42, 0, 0.44],
        [0.3, -0.48, -0.14],
      ][i],
    );
  for (const e of data) {
    const chosen = e === selected;
    const v = coords.get(e.id);
    const tone = tint(e);
    const r = sizeOf(e);
    const cluster = chosen ? selectedShell : route.has(e.id) ? overview : context;
    boundary(cluster, v, r, tone, chosen, e.peer);
    if (e.peer) core(cluster, v, 0.23, tone);
    else if (!chosen) e.instances.forEach((item, i) => core(cluster, start(e, i), 0.205, processTone(item)));
    target(
      v,
      r * 1.08,
      {
        id: e.id,
        index: chosen ? view.index : defaultInstance(e.id),
        mode: chosen && !e.peer ? 'placement' : 'services',
      },
      (t) => (t < 0.29 && (side < 0.35 || route.has(e.id))) || (chosen && t < 0.68),
      {
        name: e.id,
        tone,
        extra: chosen || e.status ? ms(e.p95) : '',
        active: chosen,
        priority: chosen ? 12 : e.status ? 9 : route.has(e.id) ? 7 : 2,
        kind: 'service',
      },
    );
  }

  let destination;
  selected.instances.forEach((item, index) => {
    const picked = item === active;
    // The three hosts surround the service-to-infrastructure axis at
    // different radii and angles. Siblings retain a stable slot by ID.
    const host = offset(
      origin,
      ...[
        [-1.35, 3.18, 9.3],
        [2.7, 0, 10.2],
        [-1.4, -3.12, 8.8],
      ][index],
    );
    if (picked) destination = host;
    const members = residents(item.host);
    const shade = item.hostCPU >= 90 ? colors.red : colors.host;
    const group = layer((t) => smooth(0.16, 0.4, t) * (picked ? 1 : 1 - smooth(0.59, 0.83, t)));
    const radius = 1.34;
    boundary(group, host, radius, shade);
    const normal = vec(-0.48, 0.1, 0.89);
    ring(group, host, 1.49, 0.054, shade, 0.24, normal);
    // Graduations on a second ring stay aligned to the host CPU arc.
    const ticks = ring(group, host, 1.556, 0.064, shade, 0.76, normal);
    const indices = ticks.geometry.index.array;
    ticks.geometry.setIndex(Array.from(indices).filter((_, i) => Math.floor(i / 6) % 2 === 0));
    const arc = (tau * item.hostCPU) / 100;
    ring(group, host, 1.49, 0.054, shade, 0.95, normal, arc, Math.PI / 2 - arc);
    const hostAction = { id: selected.id, index, mode: 'host' };
    target(host, radius, hostAction, (t) => t >= 0.29 && t < 0.73, {
      name: item.host,
      tone: shade,
      extra: item.hostCPU + '% CPU',
      priority: picked ? 11 : 8,
      kind: 'machinePin',
    });
    for (const [i, entry] of members.entries()) {
      const { item: r } = entry;
      const isSource = r === item;
      const theta = 1.03 + (tau * i) / members.length;
      const end =
        members.length === 1
          ? host
          : offset(host, 0.77 * Math.cos(theta), 0.77 * Math.sin(theta), i % 2 ? 0.47 : -0.47);
      const tone = processTone(r);
      const pos = core(
        isSource ? (picked ? tracked : selectedShell) : group,
        end,
        0.24,
        tone,
        picked && isSource,
      );
      if (isSource) {
        const a = start(selected, index);
        const curve = new CubicBezierCurve3(
          a,
          offset(a, -0.36, (1 - index) * 1.8, 3.65),
          offset(end, -0.74, 0, -3.65),
          end,
        );
        paths.push({ curve, pos });
        strand(strands, curve, tone, picked ? 0.054 : 0.027, 1);
        strand(strands, curve, tone, picked ? 0.148 : 0.08, 0.16);
      }
      const action = { id: entry.id, index: entry.index, mode: 'host' };
      if (isSource) {
        target(pos.position, 0.44, action, (t) => t >= 0.29 && t < 0.73, {
          name: r.id,
          tone,
          active: picked,
          extra: ms(r.p95),
          priority: picked ? 14 : 9,
          kind: 'process',
        });
      }
      if (picked)
        target(pos.position, 0.27, action, (t) => t >= 0.73, {
          name: r.id,
          tone,
          active: isSource,
          extra: r.cpu + '% CPU',
          priority: isSource ? 14 : 10,
          kind: 'resident',
        });
    }
  });

  for (const [g] of layers)
    g.traverse((o) => {
      if (o.material) o.userData.alpha = o.material.opacity;
    });
  const visibleHits = [];
  function update(t, angle) {
    side = angle;
    for (const [g, alpha] of layers) {
      const opacity = alpha(t);
      g.visible = opacity > 0.001;
      if (g.visible && g.userData.opacity !== opacity)
        g.traverse((o) => {
          if (!o.material) return;
          if (o.material.uniforms) o.material.uniforms.fade.value = opacity;
          else o.material.opacity = opacity * o.userData.alpha;
        });
      g.userData.opacity = opacity;
    }
    for (const { pos, curve } of paths) pos.position.copy(curve.getPoint(t));
    visibleHits.length = 0;
    for (const { mesh, v, show } of hits)
      if (show(t)) {
        mesh.position.copy(v);
        mesh.updateMatrixWorld();
        visibleHits.push(mesh);
      }
  }
  function dispose() {
    const resources = new Set([dot, sphere, coreGeom, diamond, arrowGeom]);
    function collect(o) {
      if (o.geometry && !o.isSprite) resources.add(o.geometry);
      if (o.material) resources.add(o.material);
    }
    for (const h of hits) collect(h.mesh);
    scene.traverse(collect);
    for (const resource of resources) resource.dispose();
  }
  const bounds = [...route].map((id) => coords.get(id));
  const low = bounds.reduce((v, p) => v.min(p), bounds[0].clone());
  const high = bounds.reduce((v, p) => v.max(p), bounds[0].clone());
  const span = high.clone().sub(low);
  return {
    scene,
    mid: low.lerp(high, 0.5),
    span,
    origin,
    destination,
    labels,
    visibleHits,
    traffic,
    update,
    dispose,
  };
}
