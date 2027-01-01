# @martinschmieschek/slopdogs-dogs-hue

## 0.4.0

### Minor Changes

- Plugin `hue`, for a server in your home network: with `HUE_BRIDGE_HOST` and `HUE_BRIDGE_USER` set, the server keeps reading the state of all lights from the bridge and can play animated light layers over your floor plan, also with no page open. Nothing moves until someone presses start. Without the two variables nothing changes: no routes, no requests to the bridge. Needs a server whose plugins have storage and pages (0.5.0 or newer; tested with 0.18.0).
- Page `/api/hue` (German): layers (wave, breathing, campfire, sunrise, clouds and more) per room, and a planner for rooms, lights, light strips, sockets and furniture, as a plan and in 3D. Saved on the server, the same for every device.
- A light without power (wall switch off) gets no commands; once power is back it is the first to get the brightness that applies at that moment. A light somebody switched off by hand stays off until a layer starts in its room. Stopping the layers brings back what was there before.
- Color: every layer has a color or white tone. Color lights show it, lights with adjustable white show the nearest white, plain white lights only follow the brightness; a layer can also be limited to color or to white lights.
- Motion sensors: a layer can shine only on motion, with an afterglow and, if wanted, only when it is dark at the sensor.
- `HuePlaygroundRetriever`: lights now carry `room`, `reachable`, `kind` (`color`, `ambiance`, `white`, `plug`) and `xy` or `ct`.
