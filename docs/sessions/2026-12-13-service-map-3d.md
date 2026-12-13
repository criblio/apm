# Service Map in 3D · Follow a slow checkout to one process

**Design review · December 13, 2026**

[Run the interactive Three.js prototype](../research/service-map-3d/README.md) · [Research, alternatives and integration plan](../research/service-map-3d/design.md) · [Phone layout](screenshots/2026-12-13-service-map-3d/mobile.png)

Keep **Graph** as the default and offer **3D** beside **Isometric**. Within 3D, start with the landscape for a new investigation. If someone is already inspecting a service, give them a direct path into its infrastructure. The most useful question to test is whether an on-call engineer can isolate one slow process and see what else shares its host.

These frames come from a working prototype with synthetic measurements. It runs offline and makes no changes to APM or staging.

## 1. What changed?

Ask the map guide `What changed around checkout?`. Checkout p95 rose from 161 to 486 ms. The guide suggests inspecting **payment**. Select it to see its p95 rise from 106 to 842 ms and its error rate climb from 0.4% to 6.4%. The background error rates on the other services remain visible when selected.

![Landscape showing checkout and payment in a 13-service system. The payment inspector compares the current window with the prior 15 minutes.](screenshots/2026-12-13-service-map-3d/landscape.png)

Height represents service p95. Color and warning markers call attention to changes. The two cylinders represent data stores observed by clients. Choosing one shows where the available evidence ends.

## 2. Who might feel it?

With **payment** selected, choose **Trace callers**. Unrelated buildings recede to footprints, leaving the same landmarks in place. Follow gateway → frontend → checkout → payment. This is a potential impact path. Confirm a specific failing request in traces before drawing conclusions.

![Light theme showing the four services on the upstream route, with the other buildings reduced to footprints.](screenshots/2026-12-13-service-map-3d/callers.png)

## 3. Is the whole service slow?

Choose **Show hot host**. The middle instance, `payment-02`, has a p95 of **1,240 ms**. Its siblings are at **97 and 112 ms**. The Node process uses 93% CPU. Its host, `worker-07`, shows 96% CPU and 78% memory use.

![Cutaway from payment through three processes to their three hosts. The slow middle instance and its busy host are highlighted.](screenshots/2026-12-13-service-map-3d/cutaway.png)

Under **Also on worker-07**, choose `frontend-02` to compare another service on that host. Try `email-01` or `cart-03`, then use the back arrow to undo. Co-location suggests what to investigate next. It cannot establish the cause of the slowdown.

## What the guide does

The guide uses the [client Investigator’s response parser](../../src/api/agent.ts) and a **simulated** stream with a limited vocabulary. One validated command selects an existing entity and view. The UI computes the numbers from the sample. The prototype sends no prompts or telemetry. The proposed next experiment would use the existing client transport, with only navigation available to the model and manual controls always available to the user.

## Cost and evidence

| Review question | Result |
|---|---|
| What ships today? | Zero added bytes in APM. The study and its Three.js dependency stay under `docs/`. |
| What would integration cost? | Estimated 153 KiB gzip including scene, sample UI and styles, excluding dependencies already in APM. That is about 10% of the 0.19.9 archive. Measure the real archive before accepting the proposed 160 KiB budget. Load the renderer only on demand. |
| What did we draw? | 13 services, two peers, 18 relationships, 39 processes and 17 hosts in the sample. The landscape took 31 draw calls, callers 22 and the cutaway 21. Geometry, lighting effects and paths are generated in code. |
| What was checked? | APM verification passed with 599 tests. Five guide tests passed. Chromium exercised both themes, the offline file, a 390 px layout, keyboard controls, undo, a host pivot and WebGL context loss. |
| What remains open? | The layout is hand-positioned. Test larger topologies, missing infrastructure identity, actual device performance and the live Investigator contract in Cribl. Compare time and errors on identical tasks across all three map options before rollout. |
