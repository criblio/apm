import { OrthographicCamera, Raycaster, Vector2, Vector3, WebGLRenderer } from 'three';
import { build } from './scene.js';

const initialYaw = Math.atan2(0.6, 0.8);
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

export function mount(canvas, overlay, onSelect, onLoss) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 230);
  const ray = new Raycaster();
  let rotation = 0,
    pitch = 0.58,
    scale = 1,
    animation = 0,
    model,
    moved,
    pointer,
    view;
  const controller = new AbortController();
  function listen(type, handler) {
    canvas.addEventListener(type, handler, { signal: controller.signal });
  }
  const center = new Vector3();
  function draw() {
    if (!model) return;
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (!width || !height) return;
    const cut = view.mode === 'cutaway';
    const span = Math.max(cut ? 26 : 33.4, ((cut ? 21 : 20.7) * width) / height) / scale;
    const a = initialYaw + rotation;
    const focused = scale > 1 && !cut ? model.labels.find((l) => l.active)?.v : undefined;
    center.set(0, cut ? 0.4 : 0, 0);
    if (focused)
      center.lerp(focused.clone().multiply(new Vector3(1, 0.42, 1)), Math.min(1, (scale - 1) * 1.12));
    camera.position.set(Math.sin(a) * Math.cos(pitch), Math.sin(pitch), Math.cos(a) * Math.cos(pitch));
    camera.position.multiplyScalar(76).add(center);
    camera.lookAt(center);
    camera.left = -span / 2;
    camera.right = span / 2;
    camera.top = ((span / 2) * height) / width;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    renderer.render(model.scene, camera);
    const boxes = [];
    for (const l of model.labels) {
      const q = l.v.clone().project(camera);
      const x = ((q.x + 1) * width) / 2,
        y = ((1 - q.y) * height) / 2;
      const w = l.width / 2,
        h = l.height;
      const hidden =
        x < 0 ||
        y < 0 ||
        x > width ||
        y > height + h ||
        boxes.some((b) => Math.abs(b.x - x) < w + b.w + 5 && y - h - 3 < b.y && b.y - b.h - 3 < y);
      l.button.style.visibility = hidden ? 'hidden' : 'visible';
      if (hidden) continue;
      const left = clamp(x - w, 4, width - 2 * w - 4);
      const top = clamp(y - h, 5, height - h - 5);
      l.button.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)';
      boxes.push({ x: left + w, y: top + h, w, h });
    }
  }
  function measure() {
    for (const l of model?.labels || []) {
      l.width = l.button.offsetWidth;
      l.height = l.button.offsetHeight;
    }
    draw();
  }
  function resize() {
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    measure();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  document.fonts.ready.then(() => {
    if (!controller.signal.aborted) measure();
  });
  function selectAt(event) {
    const b = canvas.getBoundingClientRect();
    ray.setFromCamera(
      new Vector2(((event.clientX - b.left) / b.width) * 2 - 1, 1 - ((event.clientY - b.top) / b.height) * 2),
      camera,
    );
    return model && ray.intersectObjects(model.hits, false)[0]?.object.userData;
  }
  listen('pointerdown', (e) => {
    if (!e.isPrimary) return;
    canvas.setPointerCapture(e.pointerId);
    pointer = { x: e.clientX, y: e.clientY, rotation, pitch };
    moved = false;
  });
  listen('pointermove', (e) => {
    if (!e.isPrimary) return;
    if (!pointer) {
      canvas.style.cursor = selectAt(e) ? 'pointer' : 'grab';
      return;
    }
    const dx = e.clientX - pointer.x,
      dy = e.clientY - pointer.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
    if (!moved) return;
    canvas.style.cursor = 'grabbing';
    rotation = pointer.rotation - dx * 0.006;
    pitch = clamp(pointer.pitch + dy * 0.004, 0.29, 1.29);
    draw();
  });
  listen('pointercancel', () => {
    pointer = null;
  });
  listen('pointerup', (e) => {
    if (!pointer || !e.isPrimary) return;
    pointer = null;
    if (!moved) {
      const selected = selectAt(e);
      if (selected) onSelect(selected);
    }
  });
  listen('webglcontextlost', (e) => {
    e.preventDefault();
    onLoss();
  });
  function reset() {
    rotation = 0;
    pitch = 0.58;
    scale = 1;
    draw();
  }
  function zoom(factor) {
    scale = clamp(scale * factor, 0.7, 2.8);
    draw();
  }
  listen('keydown', (e) => {
    if (e.key === 'ArrowLeft') rotation += 0.2;
    else if (e.key === 'ArrowRight') rotation -= 0.2;
    else if (e.key === 'ArrowUp') pitch = clamp(pitch + 0.1, 0.29, 1.29);
    else if (e.key === 'ArrowDown') pitch = clamp(pitch - 0.1, 0.29, 1.29);
    else if (e.key === '+' || e.key === '=') return zoom(1.2);
    else if (e.key === '-') return zoom(1 / 1.2);
    else if (e.key === 'Home') return reset();
    else return;
    e.preventDefault();
    draw();
  });
  function dispose() {
    if (!model) return;
    model.dot.dispose();
    function release(m) {
      m.geometry?.dispose();
      m.material?.dispose();
      if (m.isInstancedMesh) m.dispose();
    }
    model.hits.forEach(release);
    model.scene.traverse(release);
    overlay.replaceChildren();
    model = null;
  }
  function show(data, state, light) {
    dispose();
    model = build(data, state, light);
    model.labels.sort((a, b) => Number(b.active) - Number(a.active) || b.priority - a.priority);
    for (const l of model.labels) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pin' + (l.active ? ' active' : '');
      const key = document.createElement('i');
      key.style.background = l.tone;
      button.append(key, document.createTextNode(l.name));
      if (l.extra) {
        const speed = document.createElement('b');
        speed.style.color = l.tone;
        speed.textContent = l.extra;
        button.append(speed);
      }
      button.onclick = () => onSelect({ id: l.id, index: l.index });
      overlay.append(button);
      l.button = button;
    }
    if (view?.mode !== state.mode) {
      pitch = 0.58;
      scale = 1;
      rotation = 0;
    }
    view = state;
    resize();
    canvas.dataset.draws = String(renderer.info.render.calls);
    canvas.dataset.triangles = String(renderer.info.render.triangles);
    canvas.dataset.ready = state.mode;
  }
  function play(value) {
    cancelAnimationFrame(animation);
    if (!value) return;
    let last = 0;
    function step(time) {
      if (model && !document.hidden && time - last > 33) {
        for (const { point, curve } of model.traffic)
          point.position.copy(curve.getPoint((time % 2400) / 2400));
        renderer.render(model.scene, camera);
        last = time;
      }
      animation = requestAnimationFrame(step);
    }
    animation = requestAnimationFrame(step);
  }
  return {
    show,
    reset,
    zoom,
    play,
    destroy() {
      play(false);
      controller.abort();
      observer.disconnect();
      dispose();
      renderer.dispose();
    },
  };
}
