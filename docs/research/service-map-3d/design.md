# What 3D should let an on-call engineer see

**Second proposal** · Retain Graph as the default. Test **3D** alongside Graph and Isometric. A process belongs to a service and runs on a host. Moving the same process between these two groupings should let the responder identify a slow replica, discover its neighbors and return to the dependency graph without losing its identity.

[Open the visual walkthrough](../../sessions/2026-12-13-spatial-service-map.md) · [Run the offline study](README.md)

## Start with the human task

A responder needs to distinguish an unusual change from background noise, find the affected request path and choose the next observation. The design should still work when the original alert is wrong. A high p95 or busy CPU alone cannot establish the cause of an incident.

| Question | First visible clue | Evidence to reveal on demand |
|---|---|---|
| What changed? | Selected service, warning glyph, last and previous periods | Absolute error rates, traffic, sample counts, p50/p95/p99, missing intervals and alert history |
| Who might be affected? | Directed callers with stable positions | Matching operations, call volume, errors, client or consumer timing and traces in the same window |
| Is one replica different? | Process paths and sibling bars | Request share, per-instance p95, errors, version, restarts, deployment time |
| What competes for resources? | Host enclosing the confirmed processes | Process CPU, resident memory, host utilization, run queue, memory pressure and co-resident workloads |
| What should I do next? | One reversible selection | Open the scoped existing Service Detail, Traces, Metrics or Investigator surface with the time range preserved |

The first column drives the study. The final column includes proposed live details. The demo shows a subset and has no production links.

## Research translated into choices

- [Google SRE on monitoring](https://sre.google/sre-book/monitoring-distributed-systems/) emphasizes latency, traffic, errors and saturation. Place the first three on the service inspector. Reveal saturation at the resource that owns it. A 96% busy host and an elevated service error rate deserve distinct labels.
- [Shneiderman’s visual information-seeking framework](https://www.cs.umd.edu/~ben/papers/Shneiderman1996eyes.pdf) motivates starting with an overview, narrowing scope, then inspecting evidence. Leave the selected entity and its exact values visible while the scene changes.
- [ExplorViz](https://oceanrep.geomar.de/50471/1/ExplorViz2020.pdf) provides a precedent for a navigable software landscape and the software-city metaphor. The [first study](../../sessions/2026-12-13-service-map-3d.md) used tower height for latency. Product review identified a weak link between buildings and operations, and too much overlap with Isometric.
- [Research on preferred graph viewpoints](https://drops.dagstuhl.de/storage/00lipics/lipics-vol357-gd2025/html/LIPIcs.GD.2025.37/LIPIcs.GD.2025.37.html) links viewpoint preference to crossings, overlap and orientation. Preference does not establish faster diagnosis. Use predictable camera stops, optional orbit, a return to the home pose and unrotated HTML labels. The second study trades the first study’s orthographic projection for perspective and visible parallax during navigation. Keep the current graph as a control in testing.
- [Datadog Service Map](https://docs.datadoghq.com/tracing/services/services_map/) groups by application or team and scopes by facets and incident status. Plan filters for environment, ownership and changes before increasing node count.
- [Grafana Application Observability](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-applications/application-observability/manual/map/) makes services and edges routes to evidence, including traces. An edge should identify its observation point. Edge inspection is an important remaining gap in this prototype.
- [Dynatrace Smartscape](https://docs.dynatrace.com/latest/observe/smartscape/smartscape-views/smartscape-on-grail-view) links heterogeneous entities in scoped views. Keep calls, deployment membership and runtime placement distinct. Co-location is evidence for a question, never a dependency by itself.

### Design options

| Direction | Finding a path | Comparing instances | Orientation during refresh | Decision |
|---|---|---|---|---|
| Free 3D force graph | A path can disappear behind another branch | Hard to keep siblings aligned | Weak if the simulation moves | Skip as the primary view |
| City alone | Good with a highlighted route | A building conceals where its processes run | Good with persistent coordinates | Historical alternative |
| Always-visible stacked planes | Cross-plane lines quickly dominate | Good locally | Many occluded targets | Restrict to the selection |
| City plus cutaway | Keeps the overview and narrows to callers | Side-by-side processes with host context | Restore the previous map selection | First study |
| Perspective with process regrouping | Rotate to separate request stages | Follow a process from its service to its host | Requires stable service and process identities | Second study |

These are design judgments, pending a comparison with the current app.

## Visual language and scale

- **Services** places each service or peer on a depth axis ordered by dependency stage. A node takes the longest incoming path from any root in this acyclic fixture. Turning sideways exposes the stage boundaries and hides unrelated services. Arrows indicate calls, dashed paths indicate messaging and violet faceted shapes mark client-only peers. A possible path needs confirmation in a trace. Stage depth does not measure duration, actual request hops or severity.
- **Placement** draws the selected service’s processes along curves leading into the hosts where they run. Moving the slider switches grouping while keeping one solid core per selected process. The curves represent membership. A process never migrates in this example. The camera can stop and orbit between groups. Orbit direction and distance are visual choices.
- **Inside host** displays the selected process among other residents. The outer arc shows host CPU. Select a different resident and return to Placement to compare other instances of that service. Hosts are shown relative to each selected service. Their absolute positions have no geographic meaning.
- The overview uses APM’s [existing health function](../../../src/utils/health.ts) with prior-window comparison. Process and host CPU above or equal to 90% are colored for this fixture only. A service warning, process p95 and host CPU are separate observations. A busy host alone does not prove causality. Production needs additional symbols for stale, unknown, silent, low-volume and missing data.
- The sample uses three processes per service, one per instance, on distinct machines. A general layout must support arbitrary counts, multiple processes on a host and uncertain identity. Collapse cycles before computing stages. The study deliberately rejects cyclic inputs and uses hand-placed horizontal and vertical coordinates.
- In a large installation, group by observed namespace, application or team, then reveal direct neighbors around the selected change. Keep unassigned and disconnected entities findable. Show the visible and total counts, retain hidden affected counts on collapsed groups and provide a complete searchable list. Lay out a stable directed graph of groups, collapse cycles for ordering, reuse positions across refreshes and reserve room for newcomers. Keep users’ selection and avoid camera moves during refresh.
- Start a density experiment with at most 40 visible entities and 12 labels, always reserving space for the selection and the active path. Test these numbers at 100 and 1,000 entities. The study contains 15 service or peer positions. They do not validate a general layout algorithm.

## Connect only what telemetry supports

The current [Service Map](../../../src/routes/SystemArchPage.tsx) already has service summaries for two windows, time buckets, dependencies, database peers and a callback for operations. [Graph and Isometric](../../../src/components/IsometricGraph.tsx) share a layout. Reuse their range, refresh and navigation state. Draw the overview from the existing data, with **zero additional reads when switching into 3D**. Request a selected service’s [instance summaries](../../../src/api/search.ts) only after a deliberate drill-in. Those summaries do not currently establish process placement.

| Relationship | Proposed evidence | When evidence is absent |
|---|---|---|
| Service → service | Parent/child spans across services, with the existing [edge timing semantics](../../../src/api/types.ts) | Keep unconnected services in inventory |
| Producer → consumer | Compatible messaging system, destination and producer/consumer observations | Label the association as inferred. Consumer duration is not queue wait |
| Client → data store | Database client semantic attributes and observed peer | Show client-side measurements only. Omit a fictional server or host |
| Service → instance | Scope by dataset, environment, namespace, service and observed [service instance](https://opentelemetry.io/docs/specs/semconv/registry/entities/service/) | Preserve the service aggregate and explicitly mark instance coverage unknown |
| Process → host | Prefer an observed [host identity](https://opentelemetry.io/docs/specs/semconv/registry/entities/host/) with [process identity](https://opentelemetry.io/docs/specs/semconv/how-to-write-conventions/resource-and-entities/) including start time and PID in its namespace. Use pod or container identity when available. Require overlapping lifetimes | Stop at the deepest supported entity. Never join by PID alone, a shared service name or a reused hostname |
| Utilization → process or host | Scoped time-aligned samples with known units, denominator and temporality | Show “No sample” and coverage. Never fill gaps with zero or sum replica percentiles |

A deployment with identical service names across environments needs a scoped identity contract before it can claim separate infrastructure placement. When the source has already merged them, report mixed scope and suppress ambiguous joins. Use the app’s existing cancellation, stale-data and partial-failure handling. No new saved search, backend job, permission or domain is proposed in this study.

## Copilot as a navigator

The [client-side Investigator](../../../src/api/agent.ts) already exports the streaming transport and response parser. [The prototype](navigation.mjs) imports its parser, injects a simulated stream and validates one local `navigate_map` command. The browser computes the comparison and the explanation from the selected sample. Model prose does not control the scene.

For a future host experiment, inject the existing `streamAgent` only on deliberate submission. The proposed request contains the question, selected entity and a bounded summary of currently visible measurements. Prefer opaque references for infrastructure identities. Preview what will be sent and explain that the question can itself contain sensitive names. Exclude raw spans, logs, secrets, session IDs, prompts from instrumented applications, host metadata and PID values. Verify actual tool support, permissions and server-side behavior in the host first.

Allow one known target, one view and optionally an in-range instance index. Drop invalid, multiple, cancelled, stale and out-of-scope commands. Keep the camera, highlighter, evidence and undo in local code. Do not register arbitrary Search, investigation, incident, write or URL tools. The existing full investigation loop has a different tool set and remains separate. No live AI request was made.

## Delivery decision

[Three.js instancing](https://threejs.org/docs/pages/InstancedMesh.html) keeps repeated architecture inexpensive. The second study uses shared geometry, procedural shading and a capped pixel ratio. It renders on demand outside camera travel and opt-in playback. The 201 draw calls observed in Services are a regression from the first study’s 31. Batch the repeated process cores, halos and links for the next performance experiment. [WebGLRenderer requires WebGL 2](https://threejs.org/docs/pages/WebGLRenderer.html). Preserve the accessible inspector and a return to Graph across disabled WebGL, context loss and rendering errors. In the [Cribl iframe](https://docs.cribl.io/apps/builder-guide/), inherit the host theme and use Capra page controls. The study’s URL theme option is for offline review only.

A proposed **160 KiB compressed incremental budget** leaves little margin beyond the measured prototype. A lazy import protects startup, but the entire chunk still counts toward the archive. Compare real archives and first-route network requests on the same toolchain before shipping. Do not add fonts, model files, a physics library or a second AI client.

### Decision test before integration

Use the same time window, telemetry and seeded incident in Graph, Isometric and 3D. Alternate the order between participants. Record first correct selection, wrong turns, time to identify a slow replica, time to locate another process on its host, and unsupported causal claims. Include a steady-noise case, a missing host, a client-only peer, a cyclic topology, keyboard-only operation and a narrow viewport.

Proceed if regrouping processes measurably improves replica and co-location tasks without degrading basic caller tracing, keeps missing data honest, and fits the size budget. If the spatial overview distracts from those tasks, offer Placement directly from Service Detail. No production rollout is implied by this design review.
