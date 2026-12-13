# Exploring the service map in three dimensions

The default view in APM 0.20.0 follows the [second prototype](https://github.com/criblio/apm/blob/d5d50baa0d78ee7808c374cbe86e24b2eead31f8/docs/sessions/2026-12-13-spatial-service-map.md). These captures use the candidate assets in the staging Cribl iframe with live demo telemetry. The browser supplied the shell's theme messages for the light and dark checks.

## Find the affected service

Open **Service Map**. Choose a node or use the picker to see request count, error rate, p95, the prior window, and the measured dependencies. The selected service's callers are highlighted. Health uses the same comparison as the rest of APM. Database peers show client observations.

![Service overview with the upstream route to payment highlighted](screenshots/2026-12-13-spatial-map-implementation/host-map.png)

Choose **Callers** to look along the call path. Depth represents dependency stages. Cycles share a stage. These edges summarize observed calls across a window and cannot prove causation or a single trace's execution order.

![A rotated view of the upstream path in Capra dark mode](screenshots/2026-12-13-spatial-map-implementation/host-callers.png)

Drag to orbit, shift-drag to pan and scroll or pinch to zoom. Focus the canvas to use the arrow keys, plus, minus and Home. Motion starts paused and the camera respects reduced motion. Graph and Isometric still accept their previous URLs. Graph handles WebGL 2 failure.

## Follow an instance

**Placement** starts two cancellable Search reads for entry spans and optional utilization ratios. The depth slider moves between service, instance and host. The service summary uses RED metrics while instance p95 uses observed entry spans, so the values can differ. A PID appears only when telemetry reports one.

**Inside host** shows other instances with overlapping first-to-last observations on that machine. The map requires a host ID, node UID or cluster UID with node name, scoped by environment. A bare hostname or PID cannot establish shared placement. This shows possible co-residency. Background processes without entry spans may be missing. Missing or ambiguous gauges display **No sample**. The demo did not supply matching utilization in these captures.

![Placement for payment and other instances observed on the same host](screenshots/2026-12-13-spatial-map-implementation/host-residents.png)

## Bounds and validation

- The scene shows up to 32 entities and 80 links, prioritizing the selected service and its neighborhood. Use the picker to refocus. Each placement read keeps up to 1,000 groups and signals truncation. The scene compares up to three instances and shows up to twelve inside a host. Use the inspector to select others.
- **Map guide** uses the Investigator's client transport. Submitting a question sends its text, visible service names and summary measurements to Cribl Copilot. Host IDs, process IDs, pod names and raw spans stay out of the generated context. The only accepted result is a single validated navigation action. Undo, manual navigation and cancellation remain local. Tests used simulated responses and sent no live questions.
- Three.js loads in a separate chunk when a populated 3D view opens. The renderer creates geometry and textures locally. The lazy JavaScript measured 153.33 kB gzipped. The local archive grew from 1,517,907 bytes for 0.19.9 to 1,666,292 for 0.20.0, about 145 KiB. Vite still warns about chunks over 500 kB before compression.
- Node 24 verification passed 613 unit tests, lint, type checking, build, audit, static security and package inspection. Browser checks cover both themes, keyboard navigation, placement on demand, denied and empty results, replicas, Copilot navigation and WebGL loss. Staging preview showed 20 entities and hosts with up to 12 visible instances. No new permissions, saved searches, external proxies or backend handlers are needed.
