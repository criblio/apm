# A third view for Service Map

**Second design review · December 13, 2026.** The working prototype uses synthetic OpenTelemetry-style data. It runs separately from APM. No install, credentials, cluster, live Copilot session or Cribl queries are needed to open the built file.

[Follow a process into a shared host](../../sessions/2026-12-13-spatial-service-map.md) · [Research and design decisions](design.md) · [Prototype controls](#try-it)

[![Three payment processes and their hosts](../../sessions/screenshots/2026-12-13-spatial-service-map/placement.png)](../../sessions/screenshots/2026-12-13-spatial-service-map/placement.png)

## Try it

Open `docs/research/service-map-3d/dist/review.html` from this workspace in a desktop browser with WebGL 2. The file is a generated local artifact. It can be opened offline. The default theme follows the browser preference. Append `?theme=dark` or `?theme=light&mode=services` to the local URL for a particular review state.

On another checkout, use Node 24 and install the repository dependencies with `npm ci` at the root first. Then run these commands from the repository root.

```sh
cd docs/research/service-map-3d
npm ci
npm run build
```

Open `dist/review.html`. Alternatively `npm start` builds the standalone page and serves it on loopback.

- **Services** shows the dependency graph. Small cores belong to each service. Select a service and use **Turn sideways** to see its incoming stages. **Show all** restores the overview.
- **Placement** opens by default. Drag the slider from left to right to regroup processes by host. The time window stays fixed. Stop partway through to inspect each relationship from different angles.
- **Inside host** shows the selected process next to other residents. Click one, then choose **Compare instances** to see the machines running that service.
- **Map guide** simulates Copilot with a small vocabulary. Try `What changed around checkout?`, `Who calls payment?`, `Show hot host` or `What shares this host?`. The back arrow undoes a selection.
- **Camera** supports drag to orbit, Shift-drag to pan, wheel or pinch to zoom, and arrow keys, +, − and Home when focused. Playback shows request direction or orbits a placement. Reduced motion skips automatic camera travel. With no WebGL 2 context the entity list and inspector remain usable.

The [first city study](https://github.com/criblio/apm/tree/5748ff2dc0901614b15dcdd2e7221fe42b6c620b/docs/research/service-map-3d) is available for comparison.

## Reproduce the checks

With root and prototype dependencies installed and the repository's Playwright Chromium binary available, run `npm test`, `npm run build` and `npm run preview:check` from this directory. The last command opens the actual offline file, exercises the UI and writes frames under `dist/review/`. The root `npm run verify` is independent.

The standalone build includes its own copy of React, Capra, fonts and the entire 3D experiment. Its large-chunk warning is expected. `size.mjs` also measures a minified incremental bundle excluding dependencies APM already provides. Generated files and Three.js stay outside the shipped package. The model uses procedural meshes, curved paths, shader-based glass surfaces and a generated radial texture, with no downloaded models, environment maps or artwork.

This is a curated 13-service layout. It does not infer infrastructure placement, scores or causality from real traces. The [design review](design.md) describes where live evidence is still needed.
