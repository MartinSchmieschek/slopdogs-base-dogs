---
'@martinschmieschek/slopdogs-dogs-hue': minor
---

- Plugin `hue`, for a server in your home network: with `HUE_BRIDGE_HOST` and `HUE_BRIDGE_USER` set, the server keeps reading the state of all lights from the bridge and can play animated light layers over your floor plan, also with no page open. Nothing moves until someone presses start. Without the two variables nothing changes: no routes, no requests to the bridge. Needs a server whose plugins have storage and pages (0.5.0 or newer; tested with 0.18.0).
- Page `/api/hue` (German): layers (wave, breathing, campfire, sunrise, clouds and more) per room, and a planner for rooms, lights, light strips, sockets and furniture, as a plan and in 3D. Saved on the server, the same for every device.
- A light without power (wall switch off) gets no commands; once power is back it is the first to get the brightness that applies at that moment. A light somebody switched off by hand stays off until a layer starts in its room. Stopping the layers brings back what was there before.
- `HuePlaygroundRetriever`: lights now carry `room` and `reachable`.
