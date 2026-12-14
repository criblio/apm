# Service Map health and trends

In APM 0.20.5, a single visit to the installed map showed a Watch service with a yellow halo in Graph and Isometric and a teal marker in 3D. All three used the same health calculation. The 3D renderer reused the host color for Watch, and its inspector showed a single unlabeled latency chart.

## How to read the map

The 0.20.6 candidate uses the same service health palette across all three views. Yellow Watch means errors were observed. It does not count toward services needing attention. Elevated error rates remain amber, and critical errors remain red. Host and database peer colors stay separate.

Click a 3D service sphere or label to keep requests, error rate and p95 latency in the right-hand inspector. On narrow screens the inspector sits below the map. Selecting another service returns the inspector to the top, even if you scrolled down to the previous service’s dependencies. Refreshing the same service preserves your scroll position.

![Shipping selected with three charts in the right-hand inspector after the pointer left the map, using synthetic data](screenshots/2026-12-14-map-health-trends/selected-service.png)

Hover over another service or focus its label with the keyboard to compare its trends with the selection. Escape or orbiting dismisses the preview and leaves the selection intact. With fewer than two usable samples, a trend shows “Insufficient samples.”

| Light | Dark |
| --- | --- |
| ![Light preview with synthetic data](screenshots/2026-12-14-map-health-trends/preview-light.png) | ![Dark preview with synthetic data](screenshots/2026-12-14-map-health-trends/preview-dark.png) |

## Verification

- Compared all three views in one Cribl host session using live data and the candidate assets in an isolated browser. In a later window the same service had moved to elevated errors. All three showed the same amber color. Verified that each trend had a plotted line in the inspector and preview, including dark mode.
- Checked the yellow Watch state with fixed telemetry in Chromium. Exercised sphere and label hover, selection, dragging, keyboard focus, Escape, missing p95 data, and both SVG views. No extra queries or Copilot calls were made by the 3D previews.
- The installed-app evaluation checks the selected service's three plotted lines in the inspector, in the hover card and again in the inspector after dismissing the card. It caught the missing charts in the installed 0.20.5 build and passed with the 0.20.6 assets in a separate browser session. Use a service with at least two usable samples for each trend.
- Reproduced the inspector retaining its previous scroll offset after switching services. Added browser coverage for a scrolled panel and for clicking a sphere, moving away and hovering another service while the original three charts stay visible.
- Passed 636 unit tests, 38 local browser tests, lint, TypeScript, build, packaging, archive inspection and static security checks. Provisioning dry run reported 34 unchanged saved searches and current acceleration.
