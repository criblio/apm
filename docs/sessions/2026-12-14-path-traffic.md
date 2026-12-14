# Reading traffic on the 3D Service Map

Open **Service Map → 3D**. Pick a service and use **Callers** to follow
incoming requests. **Traffic** animates request volume while **Orbit**
moves the camera separately. For a stationary comparison, pause both
and read the selected service's **Dependencies** list.

The simulated example below has a healthy frontend. Its path to checkout
shows 12 errors in 120 calls and 240 ms p95. The busier path to catalog
has no reported p95. A failure on checkout does not turn other paths red.

![Synthetic service map with separate frontend paths and dependency measurements](screenshots/2026-12-14-path-traffic/paths.png)

## What the signals mean

- Dots move toward the receiver. Speed compares aggregate counts for
  the same lookback across the displayed graph. The scale uses the middle
  positive count as a reference and compresses extremes. Dots travel a
  distance along the curve each second. Longer paths can show more dots
  to maintain spacing. One dot does not represent one request.
- Wave height grows with p95 and reaches half its maximum at 30 ms.
  Short paths have a smaller maximum to keep waves close to the route.
  Zero or missing latency adds no wave and shows a dash in the inspector.
- The same error-rate bands as the 2D graph apply to each direction.
  Yellow means some errors below 1%, amber starts at 1% and red at 5%.
  These colors can show background errors even when an alert would be
  inappropriate. The service health and alert rules are unchanged.
- Messaging paths are dashed. Their signals come from topic-level
  observations and can be shared across producers. Database timings
  come from the client. Placement links describe infrastructure.

## Verification

Tests check the speed ordering, distance on different curves, latency
scaling, error bands, parallel paths, empty samples, pause and resume,
keyboard operation and reduced motion. The browser fixture checks that
the canvas changes while the selected label stays still and that toggling
motion makes no new queries. Both themes and a narrow viewport were
checked with synthetic data. A private browser also loaded the candidate
in the Cribl host and exercised the 3D inspector, hover trends, Traffic
and Callers using the existing homelab telemetry.

The implementation adds no assets or dependencies to the application.
Against the 0.20.7 master CI artifact, the lazy map JavaScript and CSS
grew by about 2.6 kB combined with gzip level 6. Traffic uses at most
two instanced draws. With a stationary camera it skips label layout
and limits drawing to about 30 frames per second.
