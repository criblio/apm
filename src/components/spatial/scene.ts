import {
  CanvasTexture,
  Color,
  ConeGeometry,
  CubicBezierCurve3,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  TubeGeometry,
  Vector3,
  type Object3D,
} from 'three';
import { HEALTH, needsAttention } from '../../utils/health';
import { formatDurationUs } from '../../utils/spans';
import { inside, processLabel, type Positioned, type Selection, type World } from './model';
import { CallPath, flowDots, pathSignals } from './paths';

type Visible = (t: number) => boolean;
export interface Pin {
  name: string;
  extra?: string;
  tone: string;
  priority: number;
  kind: string;
  active?: boolean;
  action?: Selection;
  show: Visible;
  v: Vector3;
  r: number;
}
export function palette(canvas: HTMLCanvasElement) {
  const css = getComputedStyle(canvas);
  const value = (key: string) => css.getPropertyValue('--map-' + key).trim();
  return {
    primary: value('accent'),
    host: value('host'),
    line: value('line'),
    peer: value('peer'),
    pale: value('surface'),
  };
}

const tau = Math.PI * 2;
const vec = (...xyz: number[]) => new Vector3(...xyz);
const offset = (origin: Vector3, ...xyz: number[]) => origin.clone().add(vec(...xyz));
const smooth = (a: number, b: number, v: number) => {
  const x = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return x * x * (3 - 2 * x);
};
const point = (e: Positioned) => vec(e.x, e.y, e.z);

function haloTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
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
function surface(tone: string, core: boolean, light: boolean) {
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

export function build(world: World, view: Selection, colors: ReturnType<typeof palette>) {
  const { data, links, route } = world;
  const light = new Color(colors.pale).getHSL({ h: 0, s: 0, l: 0 }).l > 0.5;
  const scene = new Scene(),
    dot = haloTexture();
  const labels: Pin[] = [],
    hits: { mesh: Mesh; show: Visible; v: Vector3 }[] = [],
    placementSparks: { curve: CubicBezierCurve3; spark: Mesh }[] = [];
  const selected = data.find((e) => e.id === view.id)!;
  const origin = point(selected);
  function tint(e: Positioned) {
    return e.peer ? colors.peer : HEALTH[e.bucket].color;
  }
  const layers: [Group, (t: number) => number][] = [];
  function layer(fn: (t: number) => number) {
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
  const on = <T extends Object3D>(g: Group, m: T, v: Vector3, r: number, order = 1) => {
    g.add(m);
    m.position.copy(v);
    m.scale.setScalar(r);
    m.renderOrder = order;
    return m;
  };
  function flat(tone: string, opacity = 1) {
    return new MeshBasicMaterial({
      color: tone,
      transparent: true,
      forceSinglePass: true,
      opacity,
      depthWrite: false,
      side: DoubleSide,
    });
  }
  function glow(g: Group, v: Vector3, r: number, tone: string, opacity: number) {
    const m = new Sprite(
      new SpriteMaterial({ map: dot, color: tone, depthWrite: false, opacity: opacity * (light ? 0.45 : 1) }),
    );
    return on(g, m, v, r, 0);
  }
  function ring(
    g: Group,
    v: Vector3,
    r: number,
    stroke: number,
    tone: string,
    alpha: number,
    normal: Vector3,
    arc = tau,
    start = 0,
  ) {
    const m = new Mesh(
      new RingGeometry(r, r + stroke, Math.max(8, Math.ceil((110 * arc) / tau)), 1, start, arc),
      flat(tone, alpha),
    );
    on(g, m, v, 1, 4);
    m.quaternion.setFromUnitVectors(vec(0, 0, 1), normal.clone().normalize());
    return m;
  }
  function boundary(g: Group, v: Vector3, r: number, tone: string, focused = false, peer = false) {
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
  function core(g: Group, v: Vector3, r: number, tone: string, focus = false) {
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
  function target(
    v: Vector3,
    r: number,
    action: Selection,
    show: Visible,
    details: Omit<Pin, 'v' | 'r' | 'action' | 'show'>,
  ) {
    const mesh = new Mesh(coreGeom, new MeshBasicMaterial({ visible: false }));
    mesh.scale.setScalar(r);
    mesh.userData = action;
    mesh.position.copy(v);
    hits.push({ mesh, show, v });
    if (details) labels.push({ ...details, v, r, action, show });
  }
  function strand(
    g: Group,
    curve: CubicBezierCurve3,
    tone: string,
    r: number,
    alpha: number,
    arrow = false,
    dashed = false,
  ) {
    const geo = new TubeGeometry(curve, 48, r, 6, false);
    if (dashed) {
      const old = geo.index!.array;
      geo.setIndex(Array.from(old).filter((_, i) => Math.floor(i / (36 * 3)) % 2 === 0));
    }
    const tube = new Mesh(geo, flat(tone, alpha));
    g.add(tube);
    if (arrow) {
      const t = 0.61;
      const head = new Mesh(arrowGeom, flat(tone, Math.min(1, alpha + 0.3)));
      on(g, head, curve.getPointAt(t), 1, 1);
      head.scale.set(0.117, 0.36, 0.117);
      head.quaternion.setFromUnitVectors(up, curve.getTangentAt(t));
    }
  }
  function motion(g: Group, curve: CubicBezierCurve3, tone: string) {
    const spark = on(g, new Mesh(coreGeom, flat(tone)), curve.getPoint(0.42), 0.09, 5);
    placementSparks.push({ curve, spark });
    spark.visible = false;
  }

  const stages = new Map<number, Positioned[]>();
  for (const e of data) {
    if (!route.has(e.id)) continue;
    const d = e.level;
    if (!stages.has(d)) stages.set(d, []);
    stages.get(d)!.push(e);
  }
  for (const [d, members] of stages) {
    const xs = members.map((e) => e.x),
      ys = members.map((e) => e.y),
      zs = members.map((e) => e.z);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const y = (Math.min(...ys) + Math.max(...ys)) / 2;
    const z = (Math.min(...zs) + Math.max(...zs)) / 2;
    const rx = 2.4 + Math.max(...zs) - z,
      ry = 2.4 + Math.max(...ys) - y;
    const enabled = members.includes(selected);
    const hue = enabled ? colors.primary : colors.line;
    const center = vec(x, y, z);
    const normal = vec(1, 0, 0);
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
  const flows = [overview, context].map((group) => ({
    group,
    dots: [] as { sample: ReturnType<typeof flowDots>[number]; color: Color }[],
  }));
  for (const [i, { edge, error, speed, wave, lane }] of pathSignals(links).entries()) {
    const { parent, child, kind } = edge;
    const hot = route.has(parent) && route.has(child);
    const outbound = parent === selected.id;
    const flow = flows[hot ? 0 : 1];
    const curve = new CallPath(coords.get(parent)!, coords.get(child)!, wave, lane);
    const base = kind === 'database' ? colors.peer : hot || outbound ? colors.primary : colors.line;
    const tone = error?.color ?? base;
    strand(
      flow.group,
      curve,
      tone,
      hot ? 0.067 : error || outbound ? 0.052 : 0.031,
      hot || error ? 1 : outbound ? 0.8 : 0.55,
      true,
      kind === 'messaging',
    );
    const color = new Color(error?.color ?? (kind === 'database' ? colors.peer : colors.primary));
    if (light) color.multiplyScalar(0.42);
    else color.lerp(new Color(0xffffff), 0.48);
    for (const sample of flowDots(curve, speed, ((i + 1) * 0.618) % 1)) flow.dots.push({ sample, color });
  }
  // One draw per visible layer. Only the instance transforms change with time.
  const matrix = new Matrix4().makeScale(0.135, 0.135, 0.135);
  const targetPoint = vec();
  const batches = flows
    .filter(({ dots }) => dots.length)
    .map(({ group, dots }) => {
      const mesh = new InstancedMesh(coreGeom, flat('#ffffff'), dots.length);
      mesh.frustumCulled = false;
      mesh.renderOrder = 5;
      dots.forEach(({ color }, i) => mesh.setColorAt(i, color));
      group.add(mesh);
      return { mesh, dots };
    });
  function moveTraffic(seconds: number) {
    for (const { mesh, dots } of batches) {
      if (!mesh.parent?.visible) continue;
      for (let i = 0; i < dots.length; i++)
        mesh.setMatrixAt(i, matrix.setPosition(dots[i].sample(seconds, targetPoint)));
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
  moveTraffic(0);
  const paths: { curve: CubicBezierCurve3; pos: Group }[] = [];
  const sizeOf = (e: Positioned) => (e.peer ? 0.85 : e === selected ? 1.43 : 1.16);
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
  const { active, siblings, groups, byNode } = world.placement;
  const start = (e: Positioned, i: number, count: number) => {
    const theta = (tau * i) / count;
    return offset(point(e), 0.42 * Math.cos(theta), 0.48 * Math.sin(theta), -0.21 * Math.cos(theta));
  };
  const neighborhood = new Set(route);
  for (const e of links) if (e.parent === selected.id) neighborhood.add(e.child);
  for (const e of data) {
    const chosen = e.id === view.id;
    const v = coords.get(e.id)!;
    const tone = tint(e),
      r = sizeOf(e);
    const cluster = chosen ? selectedShell : route.has(e.id) ? overview : context;
    boundary(cluster, v, r, tone, chosen, e.peer);
    if (!chosen) {
      const visible = e.instances.slice(0, 3);
      visible.forEach((_, i) => core(cluster, start(e, i, visible.length), 0.18, tone));
    }
    const summary = e.summary;
    const action: Selection = { id: e.id, mode: chosen && !e.peer ? 'placement' : 'services' };
    target(
      v,
      r * 1.1,
      action,
      (t) => (t < 0.29 && (side < 0.35 || route.has(e.id))) || (chosen && t < 0.69),
      {
        name: e.id,
        tone,
        extra:
          summary && summary.p95Us > 0 && (chosen || needsAttention(e.bucket))
            ? formatDurationUs(summary.p95Us)
            : '',
        active: chosen,
        priority: chosen ? 12 : needsAttention(e.bucket) ? 9 : neighborhood.has(e.id) ? 7 : 2,
        kind: 'service',
      },
    );
  }

  let destination: Vector3 | undefined;
  if (active?.kube) {
    // The middle column is either observed controllers OR scheduling nodes.
    // They describe different relationships and never imply node ownership.
    const at = (forward: number, height: number, depth: number) =>
      offset(origin, 0.445 * forward - 0.895 * depth, height + 0.28, 0.895 * forward + 0.445 * depth);
    const hubs = new Map<string, Vector3>();
    const owners = groups.map(({ main }) => {
      const k = main.kube!;
      const owner = k.owners.at(-1);
      if (byNode) return k.node ? { key: main.hostKey || main.key, name: 'Node · ' + k.node } : null;
      return owner
        ? { key: owner.kind + (owner.uid || owner.name), name: owner.kind + ' · ' + owner.name }
        : null;
    });
    const unique = new Map(owners.flatMap((o) => (o ? [[o.key, o.name] as const] : [])));
    const offsetRow = (i: number, n: number) => ((n - 1) / 2 - i) * Math.min(3.45, 8 / Math.max(1, n - 1));
    function connect(a: Vector3, b: Vector3, tone: string, hot: boolean) {
      const curve = new CubicBezierCurve3(a, offset(a, 0.5, 0, 1.85), offset(b, -0.5, 0, -1.85), b);
      strand(strands, curve, tone, hot ? 0.052 : 0.034, hot ? 1 : 0.68);
      if (hot) motion(strands, curve, colors.pale);
    }
    for (const [i, [key, name]] of [...unique].entries()) {
      const hub = at(6.6, offsetRow(i, unique.size), i % 2 ? -0.85 : 0.85);
      hubs.set(key, hub);
      const tone = byNode ? colors.host : colors.primary;
      connect(origin, hub, tone, owners[siblings.indexOf(active)]?.key === key);
      on(strands, new Mesh(diamond, flat(tone, 0.26)), hub, 0.67, 2);
      on(
        strands,
        new Mesh(
          diamond,
          new MeshBasicMaterial({ color: tone, transparent: true, opacity: 0.73, wireframe: true }),
        ),
        hub,
        0.68,
        3,
      );
      labels.push({
        name,
        kind: 'controller',
        r: 0.7,
        v: hub,
        priority: 9,
        tone,
        show: (t) => t >= 0.29 && t < 0.73,
      });
    }
    for (const [i, { main, visible }] of groups.entries()) {
      const kube = main.kube!;
      const selectedPod = main === active;
      const two = groups.length > 3;
      const pod = at(
        two ? (i % 2 ? 15.1 : 10.7) : 13.4,
        offsetRow(two ? Math.floor(i / 2) : i, two ? Math.ceil(groups.length / 2) : groups.length),
        i % 2 ? -1.9 : 1.1,
      );
      const owner = owners[i];
      const tone = selectedPod ? tint(selected) : colors.primary;
      connect(owner ? hubs.get(owner.key)! : origin, pod, tone, selectedPod);
      const g = layer((t) => smooth(0.15, 0.4, t) * (selectedPod ? 1 : 1 - smooth(0.54, 0.8, t)));
      const r = two ? 1.04 : 1.24;
      boundary(g, pod, r, tone, selectedPod);
      if (selectedPod && kube.pod) destination = pod;
      const label = kube.pod || main.label;
      target(
        pod,
        r,
        { id: main.id, mode: inside(main), key: main.key, byNode },
        (t) => t >= 0.29 && t < 0.73,
        {
          name: label,
          kind: kube.pod ? 'pod' : 'process',
          priority: selectedPod ? 14 : 11,
          tone,
          active: selectedPod,
          extra:
            main.p95 !== undefined && visible.length === 1 ? formatDurationUs(main.p95 * 1000) : undefined,
        },
      );
      for (const [j, item] of visible.entries()) {
        const angle = (tau * j) / visible.length + 0.5;
        const p =
          visible.length === 1
            ? pod
            : offset(pod, 0.64 * Math.cos(angle), 0.64 * Math.sin(angle), j % 2 ? 0.26 : -0.26);
        const color = item === active ? tone : colors.primary;
        core(g, p, visible.length > 6 ? 0.14 : 0.23, color, item === active);
        if (selectedPod && kube.pod)
          target(p, 0.23, { id: item.id, key: item.key, mode: 'pod', byNode }, (t) => t >= 0.73, {
            name: processLabel(item),
            kind: 'resident',
            tone: color,
            priority: 12,
            active: item === active,
            extra: item.p95 === undefined ? undefined : formatDurationUs(item.p95 * 1000),
          });
      }
    }
  } else
    for (const [index, { main, focused, visible }] of groups.entries()) {
      const picked = main === active;
      const slot = index === 0 ? 0 : index === 1 ? 1 : -1;
      const host =
        groups.length === 2
          ? offset(origin, slot ? -0.9 : 1.7, slot ? 2.35 : -2.35, 9.45)
          : slot === 0
            ? offset(origin, 2.7, 0, 10.2)
            : offset(origin, -1.4, slot * 3.15, 9.2);
      if (picked) destination = host;
      const shade = main.hostKey ? colors.host : colors.line;
      const group = layer((t) => smooth(0.16, 0.4, t) * (picked ? 1 : 1 - smooth(0.59, 0.83, t)));
      if (main.hostKey) {
        boundary(group, host, 1.34, shade);
        const normal = vec(-0.48, 0.1, 0.89);
        ring(group, host, 1.49, 0.054, shade, 0.25, normal);
        if (main.hostCPU !== undefined && main.hostCPU > 0) {
          const arc = (tau * main.hostCPU) / 100;
          ring(group, host, 1.49, 0.054, shade, 0.95, normal, arc, Math.PI / 2 - arc);
        }
        target(host, 1.34, { id: main.id, key: main.key, mode: 'host' }, (t) => t >= 0.29 && t < 0.73, {
          name: main.host,
          tone: shade,
          extra: main.hostCPU === undefined ? undefined : main.hostCPU + '% CPU',
          priority: picked ? 11 : 8,
          kind: 'machinePin',
        });
      } else {
        // No host identity. Stop at the instance without inventing a machine.
        labels.push({
          name: 'Host unknown',
          tone: shade,
          v: host,
          r: 0.13,
          priority: 5,
          kind: 'unknown',
          show: (t) => t >= 0.29 && t < 0.73,
        });
      }
      for (const [i, r] of visible.entries()) {
        const isSource = focused.includes(r);
        const theta = 1.03 + (tau * i) / visible.length;
        const end =
          visible.length === 1
            ? host
            : offset(host, 0.83 * Math.cos(theta), 0.83 * Math.sin(theta), i % 2 ? 0.39 : -0.39);
        const tone = r === active ? tint(selected) : colors.primary;
        const pos = core(
          isSource ? (r === active ? tracked : selectedShell) : group,
          end,
          visible.length > 6 ? 0.16 : 0.24,
          tone,
          r === active,
        );
        const action: Selection = { id: r.id, key: r.key, mode: r.hostKey ? 'host' : 'placement' };
        if (isSource) {
          const j = siblings.indexOf(r);
          const a = start(selected, j, siblings.length);
          const bend =
            groups.length === 1 && siblings.length > 1 ? (j === 0 ? 0 : j === 1 ? 3 : -3) : slot * 1.5;
          const curve = new CubicBezierCurve3(
            a,
            offset(a, -0.36, bend, 3.65),
            offset(end, -0.74, bend * 0.55, -3.65),
            end,
          );
          paths.push({ curve, pos });
          strand(strands, curve, tone, r === active ? 0.054 : 0.027, 1);
          if (r === active) strand(strands, curve, tone, 0.148, 0.16);
          target(pos.position, 0.44, action, (t) => t >= 0.29 && t < 0.73, {
            name: r.label,
            tone,
            active: r === active,
            extra: r.p95 === undefined ? undefined : formatDurationUs(r.p95 * 1000),
            priority: r === active ? 14 : 9,
            kind: 'process',
          });
        }
        if (picked)
          target(pos.position, 0.25, action, (t) => t >= 0.73, {
            name: visible.some((other) => other !== r && other.id === r.id)
              ? r.label.startsWith(r.id)
                ? r.label
                : r.id + ' · ' + r.label
              : r.id,
            tone,
            active: r === active,
            extra: r.cpu === undefined ? undefined : r.cpu + '% CPU',
            priority: r === active ? 14 : 10,
            kind: 'resident',
          });
      }
    }
  for (const [g] of layers)
    g.traverse((o) => {
      if (o instanceof Mesh || o instanceof Sprite) o.userData.alpha = o.material.opacity;
    });
  const visibleHits: Mesh[] = [];
  function update(t: number, angle: number) {
    side = angle;
    for (const [g, alpha] of layers) {
      const opacity = alpha(t);
      g.visible = opacity > 0.001;
      if (g.visible && g.userData.opacity !== opacity)
        g.traverse((o) => {
          if (!(o instanceof Mesh || o instanceof Sprite)) return;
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
    const resources = new Set<{ dispose: () => void }>([dot, sphere, coreGeom, diamond, arrowGeom]);
    function collect(o: Object3D) {
      if (!(o instanceof Mesh || o instanceof Sprite)) return;
      if (o instanceof InstancedMesh) resources.add(o);
      if (o instanceof Mesh) resources.add(o.geometry);
      if (o.material) resources.add(o.material);
    }
    for (const h of hits) collect(h.mesh);
    scene.traverse(collect);
    for (const resource of resources) resource.dispose();
  }
  return {
    scene,
    fleet: [...coords.values()],
    path: [...route].map((id) => coords.get(id)!),
    origin,
    destination,
    labels,
    visibleHits,
    placementSparks,
    moveTraffic,
    hasTraffic: (callers: boolean) => (callers ? flows[0].dots.length > 0 : batches.length > 0),
    update,
    dispose,
  };
}
