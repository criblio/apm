# A third view for Service Map

**Design review · December 13, 2026.** The working prototype uses synthetic OpenTelemetry-style data. It runs separately from APM. No install, credentials, cluster, live Copilot session or Cribl queries are needed to open the built file.

[Three views and a guided incident](../../sessions/2026-12-13-service-map-3d.md) · [Research and design decisions](design.md) · [Prototype controls](#try-it)

[![Landscape with checkout and payment highlighted](../../sessions/screenshots/2026-12-13-service-map-3d/landscape.png)](../../sessions/screenshots/2026-12-13-service-map-3d/landscape.png)

## Try it

Open `docs/research/service-map-3d/dist/review.html` from this workspace in a desktop browser with WebGL 2. The file is a generated local artifact. It can be opened offline. The default theme follows the browser preference. Append `?theme=dark` or `?theme=light&mode=cutaway` to the local URL for a particular review state.

On another checkout, use Node 24 and install the repository dependencies with `npm ci` at the root first. Then run these commands from the repository root.

```sh
cd docs/research/service-map-3d
npm ci
npm run build
```

Open `dist/review.html`. Alternatively `npm start` builds the standalone page and serves it on loopback.

- **Landscape** shows the active request path and nearby dependencies. Choose a label or building. Find entity also lists services and database peers obscured by the camera.
- **Callers** keeps upstream services in place and drops unrelated blocks to footprints. A direct caller is a potential impact path. It does not prove the caller failed.
- **Cutaway** connects service, process and host. Choose another instance or follow a process under **Also on** to see a shared host from a second service.
- **Map guide** simulates Copilot with a small vocabulary. Try `What changed around checkout?`, `Who calls payment?`, `Show hot host` or `Show worker-07`. The back arrow undoes a selection. No free-form AI answer is generated.
- **Camera** supports pointer drag, arrow keys, +, − and Home after focusing the scene. Play animates direction at an illustrative speed. It starts paused. With no WebGL 2 context the entity list and inspector remain usable.

## Reproduce the checks

With root and prototype dependencies installed and the repository's Playwright Chromium binary available, run `npm test`, `npm run build` and `npm run preview:check` from this directory. The last command opens the actual offline file, exercises the UI and writes frames under `dist/review/`. The root `npm run verify` is independent.

The standalone build includes its own copy of React, Capra, fonts and the entire 3D experiment. Its large-chunk warning is expected. `size.mjs` also measures a minified incremental bundle excluding dependencies APM already provides. Generated files and Three.js stay outside the shipped package. The model uses boxes, cylinders, rings, curves, vertex shading and a generated radial texture, with no downloaded models, environment maps or artwork.

This is a curated 13-service layout. It does not infer infrastructure placement, scores or causality from real traces. The [design review](design.md) describes where live evidence is still needed.
