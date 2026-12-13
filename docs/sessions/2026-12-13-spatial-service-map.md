# Service Map · Follow a process into its host

**Second design study · December 13, 2026**

[Open the prototype locally](../research/service-map-3d/README.md) · [Research and design choices](../research/service-map-3d/design.md) · [Narrow layout](screenshots/2026-12-13-spatial-service-map/mobile.png) · [First study](2026-12-13-service-map-3d.md)

The city used height for latency, which was already easy to read in the inspector. This version uses perspective and depth to answer two questions. Where does a service sit in the call chain? Which processes run on the same machine?

## Follow a single process

Start on **Placement**. Drag the slider all the way left, then slowly to the right. Each solid sphere represents one observed process. Watch the red one leave the payment group and join three other processes on a shared host. Stop halfway and rotate the scene with a drag. The upper and lower hosts sit at different depths from the selected one.

![The three payment processes connect to three hosts. A single process is slow and runs on the busiest host.](screenshots/2026-12-13-spatial-service-map/placement.png)

The slider changes grouping. Time stays at 14:00–14:15 UTC. Nothing has migrated. The three curves show where each process runs. The payment service has an 842 ms p95. Its second process has a 1,240 ms p95, while its siblings are at 97 and 112 ms.

## Stay on the machine while changing services

Select **worker-07**. Its outer arc shows 96% host CPU. Compare the four residents and choose **frontend-02**. The host and other residents stay in view while the inspector changes. Choose **Compare instances** to see the other machines running frontend. Co-location alone cannot explain the slowdown.

![Four resident processes inside worker-07, including the selected payment-02 process at 93 percent CPU.](screenshots/2026-12-13-spatial-service-map/host.png)

## Look along the call chain

Choose **What changed?** to return to payment in the service overview. Then choose **Turn sideways** or **Trace callers**. The camera turns to expose the dependency stages. The other services recede to make the path legible. **Show all** restores the overview.

![An upstream path through gateway, frontend and checkout to payment, viewed along the depth of the dependency graph.](screenshots/2026-12-13-spatial-service-map/callers.png)

Stage numbers reflect the longest incoming path in the synthetic graph. They carry no duration or severity. A possible route through aggregated service edges still needs trace evidence to confirm a particular request.

## Review notes

- This remains an isolated prototype. All data is synthetic. The guide uses the Investigator parser with simulated replies. No live telemetry, AI or backend is connected.
- The fixture has 13 services, two peers, 39 processes and 17 hosts. The three-process layout, hand-positioned service coordinates and acyclic graph are study constraints.
- The camera uses perspective, supports orbit, pan, zoom and keyboard controls, and skips automatic travel for reduced motion. **Play** animates calls in the overview and orbits in the other views.
- The measured incremental estimate is 159,384 bytes gzip, about 156 KiB. The existing APM package gained zero bytes. The estimate excludes the libraries already in APM. The standalone review file includes its own runtime and fonts.
- Chromium recorded 201 draw calls for all services, 75 for the payment caller path, 80 for placement and 21 for the selected host. The first study used 31 in its overview. Profile on integrated graphics, batch repeated geometry and bound visible detail before scaling up.
- The root verification suite passed with 599 tests. Eight prototype tests cover stage ordering, process identity and navigation. Browser checks covered both themes, the 390 px layout, motion, undo, host switching, keyboard navigation, a client-only peer and WebGL loss.

The next comparison should time how quickly responders can identify the slow replica, name another process on the same host and return to the caller path. Track incorrect causal conclusions as well as speed.
