# @martinschmieschek/slopdogs-dogs-geo

## 0.4.0

### Minor Changes

- The API key comes from the user, not from the server.
  - BloodhoundRouteRetriever and BloodhoundIsochroneRetriever declares `static anmeldung = [{ art: 'apiKey', alias: 'ors', domains, wozu }]` and takes the key per run from the run context (`setLaufKontext`, core >= 0.3.6). The dog never sees the plain value: it calls `schluessel.fetch` with the placeholder `{{key:ors}}` in URL, header values or body, and the server swaps it in.
  - Removed: the server environment variable `ORS_API_KEYS` (the package now exports an empty `envVars`). The constructor no longer throws; the dog always stands up.
  - Without a key the dog answers `schluessel_fehlt:ors` with a clear message (Keys & connections, set_key), before any cache lookup and without a network call. Under core < 0.3.6 it answers `kein_kontext` (message mentions `core < 0.3.6`).
  - The module-wide key rotation and the retry with another key are gone (`calculateRoute(points, profile, schluessel?)`, `calculateIsochrone(lat, lng, profile, range, schluessel?)`; the old `retry` parameter is removed). A non-ok answer fails with `OpenRouteService failed: <status> <text>`.
- The movement `profile` comes from the run query and stands in the ORS URL path: only the known profiles (`foot-walking`, `foot-hiking`, `driving-car`, `driving-hgv`, `cycling-*`, `wheelchair`) pass, URL-encoded; anything else fails with `unbekanntes_profil` before any network call. Before, a query could switch the path (`../../geocode/...`) and carry the key to another ORS endpoint.
