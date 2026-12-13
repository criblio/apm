# A service map with an infrastructure drill-down

APM 0.20.1 extends the [second prototype](https://github.com/criblio/apm/blob/d5d50baa0d78ee7808c374cbe86e24b2eead31f8/docs/sessions/2026-12-13-spatial-service-map.md). These images show the candidate loaded in the staging iframe with live OpenTelemetry demo data. The browser supplied the shell's theme messages for the light and dark checks.

## Follow a call

Open **Service Map** and select a service. X follows the dependency stages. Branches spread around that axis, with cycles grouped into a stage. The opening camera looks across the graph at an angle. Drag to orbit, shift-drag to pan, scroll or pinch to zoom. Focus the canvas to use the arrow keys, plus, minus and Home. **Play** reveals depth with a gentle sweep. Motion starts paused and the camera respects reduced motion.

![A wide view of callers and dependencies for frontend](screenshots/2026-12-13-spatial-map-implementation/host-map.png)

Dense views prioritize labels on the selected path, direct dependencies and services with health changes. Use **All labels** to see more names, or use the picker to reach any entity. **Callers** isolates the upstream path. Edges summarize observations over a window. They cannot establish causation or a single trace's order. Database peer latency is measured at the caller.

![Upstream call stages in the dark shell theme](screenshots/2026-12-13-spatial-map-implementation/host-callers.png)

## Locate a workload

**Placement** starts two cancellable Search reads for entry spans and utilization. The service summary uses RED metrics and instance p95 uses entry spans. When resource attributes identify Kubernetes, the map follows the service's reported cluster, namespace, controllers, pods and container or process observations. A scope picker appears for multiple deployments or mixed runtimes. Controller identities come from [OpenTelemetry Kubernetes resource attributes](https://opentelemetry.io/docs/specs/semconv/resource/k8s/). Pod names are never parsed to infer ownership.

**Workload** groups pods by their reported controller. **Nodes** regroups the same pods by scheduling node. For frontend in this sample, two workers carried three observed pods. **Inside pod** only shows observations from this service and pod. Missing container metadata stays unknown. A pod name alone cannot join two observations. The map is limited to resources seen in telemetry during the chosen window.

![Three frontend pods across two Kubernetes nodes](screenshots/2026-12-13-spatial-map-implementation/host-residents.png)

Outside Kubernetes, **Inside host** shows other host instances with overlapping first-to-last observations. A bare hostname or PID cannot establish shared placement. Missing or ambiguous gauges stay unavailable. The demo returned no matching utilization ratios during these checks.

## Decide where to go next

**Map guide** sits below the viewport. Its suggestions use nearby calls, service health, observed errors and differences among replicas. Raw error counts on an edge are observations, independent of the alert threshold.

**Enable AI suggestions** opts into fresh suggestions as the selection or stage changes. Copilot receives map service names, relationships, health, summary metrics and opaque references for placement. Camera motion alone triggers no request. The client cancels stale responses and validates proposed destinations. Suggestions never move the camera on their own. **Ask Copilot** adds the user's question and can execute one validated navigation action. **Undo** returns to the prior position. The generated context excludes raw spans, host and pod names, PIDs and Kubernetes identifiers.

## Limits and validation

- The picker covers the inventory. The scene focuses on 32 entities and 80 links. Each placement read keeps up to 1,000 groups and signals truncation. The scene compares up to six Kubernetes pods or three native instances, with up to twelve observations at the deepest level. Use the inspector to refocus.
- Three.js loads separately with the populated 3D view. The lazy JavaScript measured 158 kB gzipped. Geometry and textures are generated locally. Graph and Isometric preserve their links. Graph handles WebGL 2 failure.
- Node 24 verification passed lint, type checking, 619 unit tests, 20 browser tests, build, static security and archive inspection. The tests cover geometry, overlapping and missing identities, mixed runtimes, opt-in, navigation and cancellation. Copilot responses were simulated. No staging telemetry was sent to an AI model during validation.
