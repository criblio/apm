import { PerspectiveCamera, Raycaster, Vector2, Vector3, WebGLRenderer } from 'three';
import { build, palette, type Pin } from './scene.js';
import { OVERVIEW_YAW, OVERVIEW_PITCH, progress, type Selection, type World } from './model';
import s from './SpatialMap.module.css';
interface Drag {
  start: Vector2;
  rotation: number;
  pitch: number;
  pan: Vector3;
  panning: boolean;
  zoomLevel: number;
  spacing: number;
  moved?: boolean;
}
export interface Preview {
  id: string;
  x: number;
  y: number;
}
type Motion = { from: number; to: number; start: number };
interface Label extends Pin {
  caption: HTMLElement;
  line?: HTMLElement;
  button: HTMLElement;
  width: number;
  height: number;
}

const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function connectLabel(line: HTMLElement, x: number, y: number, endX: number, endY: number) {
  line.hidden = false;
  line.style.width = Math.hypot(endX - x, endY - y) + 'px';
  line.style.transform =
    'translate(' + x + 'px,' + y + 'px) rotate(' + Math.atan2(endY - y, endX - x) + 'rad)';
}

// Fit the actual 3D extents, including perspective at the near end of a path.
// The fit stays fixed during orbit so dragging never changes magnification.
function framing(points: Vector3[], yaw: number, tilt: number) {
  const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  const eye = new Vector3(Math.sin(yaw) * Math.cos(tilt), Math.sin(tilt), Math.cos(yaw) * Math.cos(tilt));
  const up = eye.clone().cross(right);
  const center = new Vector3();
  for (const axis of [right, up, eye]) {
    const values = points.map((p) => p.dot(axis));
    center.addScaledVector(axis, (Math.max(...values) + Math.min(...values)) / 2);
  }
  const offsets = points.map((p) => p.clone().sub(center));
  function fit(aspect: number) {
    const target = center.clone();
    let span = Math.max(13, 17 / aspect);
    for (const [axis, scale, padding] of [
      [right, aspect, 3.4],
      [up, 1, 3.6],
    ] as const) {
      // The nearer end of a wide graph occupies more screen space.
      // Center between its projected limits without warping world positions.
      let lo = -Infinity,
        hi = -Infinity;
      for (const p of offsets) {
        const reach = 0.394 * scale * p.dot(eye),
          position = p.dot(axis);
        lo = Math.max(lo, reach - position);
        hi = Math.max(hi, reach + position);
      }
      target.addScaledVector(axis, (hi - lo) / 2);
      span = Math.max(span, (lo + hi + 2 * padding) / scale);
    }
    return { center: target, span };
  }
  return fit;
}

const PATH_YAW = 0.49,
  PATH_PITCH = 0.16;

export function mount(
  canvas: HTMLCanvasElement,
  overlay: HTMLDivElement,
  onSelect: (v: Selection) => void,
  onLoss: () => void,
  onPreview: (preview: Preview | null) => void,
) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  const camera = new PerspectiveCamera(43, 1, 0.04, 150);
  const ray = new Raycaster();
  const controller = new AbortController();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const pan = new Vector3();
  const pointers = new Map<number, Vector2>();
  let showAll = false,
    hover: string | undefined;
  let anchor: HTMLElement | undefined;
  function dismiss() {
    if (!anchor) return;
    anchor.removeAttribute('aria-describedby');
    anchor = undefined;
    onPreview(null);
  }
  function preview(id: string, target: HTMLElement, x: number, y: number) {
    dismiss();
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    anchor = target;
    target.setAttribute('aria-describedby', 'map-service-preview');
    onPreview({ id, x: (x - rect.left) / rect.width, y: (y - rect.top) / rect.height });
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') dismiss();
    },
    { signal: controller.signal },
  );
  let current: World | undefined,
    labels: Label[] = [];
  let sweep = 0,
    flowTime = 0,
    flowing = false;
  let last = 0,
    side = 0,
    turn: Motion | null,
    rotation = 0,
    pitch = 0,
    zoomLevel = 1,
    model: ReturnType<typeof build>,
    view: Selection,
    frame: number | undefined,
    position = 0,
    travel: (Motion & { duration: number }) | null,
    playing = false,
    drag: Drag | null;
  function listen<K extends keyof HTMLElementEventMap>(
    type: K,
    handler: (e: HTMLElementEventMap[K]) => void,
    options: AddEventListenerOptions = {},
  ) {
    canvas.addEventListener(type, handler, { ...options, signal: controller.signal });
  }
  // The fixed stages are camera keyframes in one continuous world.
  // Orbit and dolly remain available at intermediate depths.
  let fleet: ReturnType<typeof framing>, path: ReturnType<typeof framing>;
  function draw() {
    if (!model) return;
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (!width || !height) return;
    const t = position;
    const a = clamp(t * 2, 0, 1),
      b = clamp(t * 2 - 1, 0, 1);
    const aspect = width / height;
    const full = fleet(aspect),
      route = path(aspect);
    const kube = !!current?.placement.active?.kube;
    const center = full.center
      .lerp(route.center, side)
      .lerp(model.origin.clone().add(kube ? new Vector3(3.1, 0.28, 6.25) : new Vector3(0, 0, 4.9)), a);
    if (model.destination) center.lerp(model.destination, b);
    center.add(pan);
    const span = mix(
      mix(mix(full.span, route.span, side), Math.max(13.2, (kube ? 22 : 16) / aspect), a),
      Math.max(4.55, 5.3 / aspect),
      b,
    );
    const distance = span / (2 * Math.tan((camera.fov * Math.PI) / 360) * zoomLevel);
    const yaw = rotation - 1.11 * a * (1 - b) + mix(OVERVIEW_YAW, PATH_YAW, side) * (1 - a);
    const tilt = clamp(
      pitch + 0.13 * a * (1 - b) + mix(OVERVIEW_PITCH, PATH_PITCH, side) * (1 - a),
      -1.54,
      1.54,
    );
    camera.aspect = aspect;
    camera.position.set(Math.sin(yaw) * Math.cos(tilt), Math.sin(tilt), Math.cos(yaw) * Math.cos(tilt));
    camera.position.multiplyScalar(distance).add(center);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    model.update(t, side);
    renderer.render(model.scene, camera);
    canvas.dataset.depth = String(Math.round(t * 100));
    const boxes: { left: number; right: number; top: number; bottom: number }[] = [];
    const residents: { l: Label; x: number; y: number }[] = [];
    // A tag must not cover another service or the center of a pod.
    for (const l of labels) {
      if (!l.show(t) || l.kind === 'stage' || l.kind === 'resident') continue;
      const p = l.v.clone().project(camera);
      if (Math.abs(p.z) > 1) continue;
      const x = ((p.x + 1) * width) / 2,
        y = ((1 - p.y) * height) / 2;
      const r =
        ((l.r * height * camera.projectionMatrix.elements[5]) /
          (-2 * l.v.clone().applyMatrix4(camera.matrixWorldInverse).z)) *
        0.74;
      boxes.push({ left: x - r, right: x + r, top: y - r, bottom: y + r });
    }
    for (const l of labels) {
      if (l.line) l.line.hidden = true;
      const background = l.kind === 'service' && l.priority === 2 && current!.data.length > 10 && side < 0.35;
      if (!l.show(t) || (background && !showAll && hover !== l.name)) {
        l.button.hidden = true;
        continue;
      }
      const q = l.v.clone().project(camera);
      const x = ((q.x + 1) * width) / 2,
        y = ((1 - q.y) * height) / 2;
      if (Math.abs(q.z) > 1 || x < 0 || x > width || y < 0 || y > height) {
        l.button.hidden = true;
        continue;
      }

      if (l.kind === 'resident' && width >= 530) {
        residents.push({ l, x, y });
        continue;
      }
      l.button.style.opacity = background && hover !== l.name ? '0.82' : '1';
      const screenRadius =
        (l.r * height * camera.projectionMatrix.elements[5]) /
        (-2 * l.v.clone().applyMatrix4(camera.matrixWorldInverse).z);
      const w = l.width,
        h = l.height;
      const d = screenRadius + 6;
      const bottom = [x - w / 2, y + d],
        above = [x - w / 2, y - h - d],
        right = [x + d + 6, y - h / 2],
        leftOf = [x - d - w - 6, y - h / 2];
      const candidates =
        (l.kind === 'pod' || l.kind === 'machinePin') && width >= 700
          ? [right, bottom, above, leftOf]
          : l.kind === 'controller' ||
              l.kind === 'stage' ||
              ((l.kind === 'resident' || l.kind === 'machinePin' || l.kind === 'process') &&
                y < height * 0.36)
            ? [above, bottom, right, leftOf]
            : [bottom, above, right, leftOf];
      const minTop = width < 480 ? 56 : 40;
      const maxBottom = height - (width < 330 ? 64 : width < 700 ? 44 : 26);
      const fits = ([left, top]: number[]) =>
        left > 3 &&
        left + w < width - 3 &&
        top > minTop &&
        top + h < maxBottom &&
        !boxes.some(
          (o) => left < o.right + 3 && left + w > o.left - 3 && top < o.bottom + 3 && top + h > o.top - 3,
        );
      let [left, top] =
        candidates.map(([x, y]) => [width < 700 ? clamp(x, 5, width - w - 5) : x, y]).find(fits) ?? [];
      // A selected service still needs a hover and keyboard target when all
      // four adjacent slots are crowded. Search a bounded grid for the nearest
      // free slot for this one label, keeping the other cores unobstructed.
      if (top === undefined && l.kind === 'service' && l.line) {
        let nearest = Infinity;
        for (let py = minTop + 1; py + h < maxBottom; py += Math.max(8, height / 40)) {
          for (let px = 4; px + w < width - 3; px += Math.max(8, width / 56)) {
            const distance = (px + w / 2 - x) ** 2 + (py + h / 2 - y) ** 2;
            if (distance >= nearest || !fits([px, py])) continue;
            nearest = distance;
            left = px;
            top = py;
          }
        }
        if (top !== undefined) {
          connectLabel(l.line, x, y, clamp(x, left, left + w), clamp(y, top, top + h));
        }
      }
      l.button.hidden = top === undefined;
      if (top !== undefined) {
        l.button.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)';
        boxes.push({ left, right: left + w, top, bottom: top + h });
      }
    }
    // Keep dense host labels outside the glass and place each column in
    // projected order. Lines remain anchored to the cores as the user orbits.
    for (const right of [false, true]) {
      const column = residents.filter((p) => p.x >= width / 2 === right).sort((a, b) => a.y - b.y);
      const gap = Math.min(62, (height - 72) / Math.max(1, column.length));
      column.forEach(({ l, x, y }, i) => {
        const cy = height / 2 + 12 + (i - (column.length - 1) / 2) * gap;
        const dx = Math.min(width * 0.24, width / 2 - l.width - 8);
        const end = width / 2 + (right ? dx : -dx);
        const left = right ? end : end - l.width;
        l.button.hidden = false;
        l.button.style.transform =
          'translate(' + Math.round(left) + 'px,' + Math.round(cy - l.height / 2) + 'px)';
        connectLabel(l.line!, x, y, end, cy);
      });
    }
  }
  function measure() {
    const compact = canvas.clientWidth < 820;
    for (const l of labels) {
      l.button.hidden = false;
      // Replica and worker names frequently differ only in their suffix.
      const limit =
        l.kind === 'pod' ? (compact ? 12 : 16) : l.kind === 'controller' ? (compact ? 19 : 30) : Infinity;
      const tail = l.kind === 'pod' ? 6 : 10;
      l.caption.textContent =
        l.name.length > limit ? l.name.slice(0, limit - tail - 1) + '…' + l.name.slice(-tail) : l.name;
    }
    for (const l of labels) {
      l.width = l.button.offsetWidth;
      l.height = l.button.offsetHeight;
    }
    draw();
  }
  function resize() {
    dismiss();
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    measure();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  document.fonts.ready.then(() => {
    if (!controller.signal.aborted) measure();
  });
  function selectAt(e: PointerEvent) {
    const b = canvas.getBoundingClientRect();
    ray.setFromCamera(
      new Vector2(((e.clientX - b.left) * 2) / b.width - 1, 1 - ((e.clientY - b.top) * 2) / b.height),
      camera,
    );
    return (
      model && (ray.intersectObjects(model.visibleHits, false)[0]?.object.userData as Selection | undefined)
    );
  }
  function spacing() {
    const [p, q] = pointers.values();
    return p.distanceTo(q);
  }
  listen('pointerdown', (e) => {
    if (e.button !== 0) return;
    dismiss();
    canvas.setPointerCapture(e.pointerId);
    const start = new Vector2(e.clientX, e.clientY);
    pointers.set(e.pointerId, start.clone());
    drag = {
      start,
      rotation,
      pitch,
      pan: pan.clone(),
      panning: e.shiftKey,
      zoomLevel,
      spacing: pointers.size > 1 ? spacing() : 0,
    };
  });
  listen('pointermove', (e) => {
    if (!drag) {
      const pick = selectAt(e);
      const service = pick && position < 0.29 && e.pointerType !== 'touch';
      canvas.title = service ? '' : (pick?.id ?? '');
      canvas.style.cursor = pick ? 'pointer' : 'grab';
      if (service && (hover !== pick.id || anchor !== canvas)) {
        preview(pick.id, canvas, e.clientX, e.clientY);
      } else if (!service) dismiss();
      if (hover !== pick?.id) {
        hover = pick?.id;
        draw();
      }
      return;
    }
    const p = pointers.get(e.pointerId);
    if (!p) return;
    p.set(e.clientX, e.clientY);
    if (drag.spacing) {
      if (pointers.size > 1) zoom((drag.zoomLevel * spacing()) / drag.spacing / zoomLevel);
      return;
    }
    const { x, y } = p.clone().sub(drag.start);
    if (Math.abs(x) + Math.abs(y) > 4) drag.moved = true;
    if (!drag.moved) return;
    canvas.style.cursor = 'grabbing';
    if (drag.panning) {
      const change = new Vector3(-x, y, 0).applyQuaternion(camera.quaternion);
      pan.copy(drag.pan).addScaledVector(change, (20 - 16 * position) / (canvas.clientHeight * zoomLevel));
    } else {
      rotation = drag.rotation - x * 0.008;
      pitch = clamp(drag.pitch + y * 0.007, -1.54, 1.54);
    }
    draw();
  });
  function release(e: PointerEvent) {
    if (!pointers.delete(e.pointerId) || pointers.size) return;
    const click = drag && !drag.moved && !drag.spacing && e.type === 'pointerup';
    drag = null;
    canvas.style.cursor = 'grab';
    if (click) {
      const picked = selectAt(e);
      if (picked) onSelect(picked);
    }
  }
  listen('pointercancel', release);
  listen('pointerleave', (e) => {
    if (anchor === canvas) dismiss();
    if (hover && !(e.relatedTarget instanceof Node && overlay.contains(e.relatedTarget))) {
      hover = undefined;
      draw();
    }
  });
  listen('pointerup', release);
  canvas.addEventListener(
    'webglcontextlost',
    (e) => {
      e.preventDefault();
      stop();
      onLoss();
    },
    { signal: controller.signal },
  );
  function revealSide(value: number) {
    rotation = pitch = 0;
    zoomLevel = 1;
    pan.set(0, 0, 0);
    if (reduced.matches) {
      side = Number(value);
    } else {
      turn = { from: side, to: Number(value), start: performance.now() };
      request();
    }
  }
  function home() {
    turn = null;
    sweep = 0;
    side = 0;
    rotation = pitch = 0;
    zoomLevel = 1;
    pan.set(0, 0, 0);
  }
  function reset() {
    dismiss();
    home();
    side = Number(view.mode === 'callers');
    draw();
  }
  function zoom(factor: number) {
    dismiss();
    zoomLevel = clamp(zoomLevel * factor, 0.58, 4.2);
    draw();
  }
  listen(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      zoom(Math.exp(-clamp(e.deltaY * (e.deltaMode === 1 ? 14 : 1), -180, 180) * 0.0017));
    },
    { passive: false },
  );
  listen('keydown', (e) => {
    if (e.key === 'ArrowLeft') rotation += 0.2;
    else if (e.key === 'ArrowRight') rotation -= 0.2;
    else if (e.key === 'ArrowUp') pitch = clamp(pitch + 0.14, -1.54, 1.54);
    else if (e.key === 'ArrowDown') pitch = clamp(pitch - 0.14, -1.54, 1.54);
    else if (e.key === '+' || e.key === '=') zoom(1.2);
    else if (e.key === '-') zoom(1 / 1.2);
    else if (e.key === 'Home') {
      e.preventDefault();
      reset();
      return;
    } else return;
    dismiss();
    e.preventDefault();
    draw();
  });
  function stop() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }
  function movingDots() {
    return flowing && position < 0.36 && model?.hasTraffic(side >= 0.7);
  }
  function animate(time: number) {
    frame = undefined;
    const movingCamera = !!(travel || turn || playing);
    const elapsed = clamp(time - last, 0, 60);
    // While the camera rests, leave the DOM labels and hit targets alone.
    if (!movingCamera && elapsed < 32) {
      request();
      return;
    }
    last = time;
    if (travel) {
      const u = clamp((time - travel.start) / travel.duration, 0, 1);
      position = mix(travel.from, travel.to, u * u * (3 - 2 * u));
      if (u === 1) travel = null;
    }
    if (turn) {
      const t = clamp((time - turn.start) / 960, 0, 1);
      side = mix(turn.from, turn.to, t * t * (3 - 2 * t));
      if (t === 1) turn = null;
    }
    const move = movingDots();
    if (move) {
      flowTime += elapsed / 1000;
      model.moveTraffic(flowTime);
    }
    if (playing) {
      for (const { curve, spark } of model.placementSparks)
        curve.getPoint((time % 2400) / 2400, spark.position);
      // Keep the service under the pointer while its trends are visible.
      if (!anchor && !drag && !turn && !travel) {
        if (position === 0) {
          const next = sweep + elapsed * 0.00055;
          rotation += 0.42 * (Math.sin(next) - Math.sin(sweep));
          sweep = next;
        } else rotation += elapsed * 0.00028;
      }
    }
    if (movingCamera) draw();
    else if (move) renderer.render(model.scene, camera);
    request();
  }
  function request() {
    if (frame == null && (travel || playing || turn || movingDots()) && !document.hidden)
      frame = requestAnimationFrame(animate);
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : request()), {
    signal: controller.signal,
  });
  function label(l: Pin): Label {
    const button = document.createElement(l.action ? 'button' : 'span');
    if (button instanceof HTMLButtonElement) button.type = 'button';
    if (l.kind === 'service') {
      button.onpointerenter = (e) => {
        if (e.pointerType !== 'touch') preview(l.name, button, e.clientX, e.clientY);
      };
      button.onpointerleave = button.onblur = () => {
        if (anchor === button) dismiss();
      };
      button.onfocus = () => {
        const box = button.getBoundingClientRect();
        preview(l.name, button, box.left + box.width / 2, box.top + box.height / 2);
      };
    } else button.title = [l.name, l.extra].filter(Boolean).join(' · ');
    button.className = s.pin;
    button.dataset.kind = l.kind;
    if (l.active) button.dataset.active = 'true';
    const key = document.createElement('i');
    button.style.setProperty('--tone', l.tone);
    const caption = document.createElement('span');
    button.append(key, caption);
    if (l.extra) {
      const metric = document.createElement('b');
      metric.textContent = l.extra;
      button.append(metric);
    }
    if (l.action) button.onclick = () => onSelect(l.action!);
    const linked = l.kind === 'resident' || (l.kind === 'service' && l.active);
    const line = linked ? document.createElement('span') : undefined;
    if (line) {
      line.className = s.leader;
      overlay.append(line);
    }
    overlay.append(button);
    return { ...l, button, caption, line, width: 0, height: 0 };
  }
  function show(data: World, state: Selection) {
    dismiss();
    hover = undefined;
    const target = progress(state) / 100;
    const first = !view;
    const change = current !== data;
    current = data;
    if (change) {
      model?.dispose();
      overlay.replaceChildren();
      model = build(data, state, palette(canvas));
      fleet = framing(model.fleet, OVERVIEW_YAW, OVERVIEW_PITCH);
      path = framing(model.path, PATH_YAW, PATH_PITCH);
      labels = model.labels.sort((a, b) => b.priority - a.priority).map(label);
      model.moveTraffic(flowTime);
      for (const { spark } of model.placementSparks) spark.visible = playing;
    }
    travel = null;
    const priorSide = side;
    if (state.position === undefined && (first || view.mode !== state.mode || change)) home();
    const goalSide = Number(state.mode === 'callers');
    if (state.position !== undefined) {
      turn = null;
      side = goalSide;
    } else if (priorSide === goalSide) {
      side = goalSide;
      turn = null;
    } else {
      side = priorSide;
      revealSide(goalSide);
    }
    if (first && target === 0.5 && !reduced.matches) {
      travel = { from: 0, to: 0.5, start: performance.now() + 240, duration: 2050 };
    } else if (
      first ||
      state.position !== undefined ||
      reduced.matches ||
      !model.destination ||
      Math.abs(position - target) < 0.015
    ) {
      position = target;
    } else {
      travel = {
        from: position,
        to: target,
        start: performance.now(),
        duration: 600 + 520 * Math.abs(position - target),
      };
    }
    view = state;

    if (change) resize();
    else draw();
    request();
    canvas.dataset.ready = state.mode;
  }
  function play(enabled: boolean) {
    playing = enabled;
    last = performance.now();
    for (const { spark } of model?.placementSparks || []) spark.visible = playing;
    draw();
    request();
  }
  const theme = new MutationObserver(() => {
    if (!current) return;
    const data = current;
    current = undefined;
    show(data, view);
  });
  theme.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  return {
    show,
    reset,
    setAllLabels(value: boolean) {
      showAll = value;
      draw();
    },
    zoom,
    play,
    setFlow(enabled: boolean) {
      flowing = enabled;
      last = performance.now();
      request();
    },
    destroy() {
      stop();
      controller.abort();
      observer.disconnect();
      theme.disconnect();
      model?.dispose();
      overlay.replaceChildren();
      renderer.dispose();
    },
  };
}
