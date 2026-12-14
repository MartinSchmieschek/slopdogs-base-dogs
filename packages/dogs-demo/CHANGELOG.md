# @martinschmieschek/slopdogs-dogs-demo

## 0.4.0

### Minor Changes

- The API key comes from the user, not from the server.
  - FoodPornRetriever declares `static anmeldung = [{ art: 'apiKey', alias: 'youtube', domains, wozu }]` and takes the key per run from the run context (`setLaufKontext`, core >= 0.3.6). The dog never sees the plain value: it calls `schluessel.fetch` with the placeholder `{{key:youtube}}` in URL, header values or body, and the server swaps it in.
  - Removed: the server environment variable `YOUTUBE_API_KEY` (the package now exports an empty `envVars`). The constructor no longer throws; the dog always stands up.
  - Without a key the dog answers `schluessel_fehlt:youtube` with a clear message (Keys & connections, set_key), before any cache lookup and without a network call. Under core < 0.3.6 it answers `kein_kontext` (message mentions `core < 0.3.6`).
  - `FoodPornRetriever` now URL-encodes the search text (`q`), so a recipe name with `&` or spaces cannot bend the URL. Still not cacheable.
