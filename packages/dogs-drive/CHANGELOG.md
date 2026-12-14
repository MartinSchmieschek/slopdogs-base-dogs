# @martinschmieschek/slopdogs-dogs-drive

## 0.2.0

### Minor Changes

- Public files without the owner's connection.
  - `DriveClient.oeffentlichMachen(id)`: shares a SlopDogs file in Drive itself as "anyone with the link" (`type: anyone`, `role: reader`, `allowFileDiscovery: false`; `permissions.create` accepts the scope `drive.file`). Idempotent: an existing `anyone` permission is kept, no second one. Only files with the SlopDogs marker.
  - `DriveClient.oeffentlichEntziehen(id)`: deletes every `anyone` permission of the file (listed, then deleted by id). Idempotent; a permission already gone (404) counts as done.
  - `DriveClient.ladeOeffentlich(driveId, fetchFn, { range?, signal?, erwarteteGroesse?, erwarteterTyp?, kopfFristMs? })` (static): loads a shared file with no token, key or cookie from `https://drive.usercontent.google.com/download?id=<id>&export=download` — the only host, `redirect: 'manual'`, `credentials: 'omit'`, id checked by regex. Measured 14.12.: 200 without redirect, `Content-Disposition: attachment`, Range → 206 with `Content-Range`, out of range → 416, private/unknown → 404 (HTML). The answer is checked strictly and anything else fails with a `DriveFehler`, never returned as the file: any 3xx, 401/403/404 → `nicht_oeffentlich`; no `Content-Disposition: attachment`, HTML (`text/html`, `application/xhtml+xml`) unless exactly that type is expected, 206 without a range request, wrong start, total size or length → `keine_datei`; 429/503 → `drive_ausgelastet`; 416 → `bereich_ungueltig`. A deadline of 10 s applies until the headers arrive (not to the body). Messages never contain the Drive id. This download path is not officially documented by Google; callers keep a fallback.
  - The public download asks for `accept-encoding: identity` and refuses a packed answer (`content-encoding` other than identity) and a 206 that reaches past the requested end. No answer at all (network, header deadline) is `oeffentlich_nicht_erreichbar`, not `nicht_oeffentlich`: a slow Google says nothing about the sharing.
  - New error codes `nicht_oeffentlich`, `keine_datei`, `oeffentlich_nicht_erreichbar`; new type `OeffentlichFetch`.
  - `DriveDateienRetriever.dateiDienst` (`DriveDateiDienst`: `version`, `DriveClient`, `DriveFehler`, `maxBytes`): the server finds the file service on the dog class of its app config and never imports this package itself — a config without this dog has no file feature and does not load the package.
  - `DriveDateienRetriever.mcpGuidance`: public files stay reachable at `/f/` when the Google connection expires; uploading, deleting and sharing still need it; `freigeben:true` uploads as public.

## 0.1.0

### Minor Changes

- New package: files in the user's own Google Drive, folder "SlopDogs" (scope `drive.file`: SlopDogs only sees what it created).
  - `DriveClient`: Drive v3 through a `fetch`-like connection, never holds a token. Finds or creates the folder by an appProperty marker (`slopdogs=ordner`), files carry `slopdogs=datei`; files without the marker or in the trash count as missing. List (newest first, paged), metadata, content with a single `Range`, upload in one multipart call up to 4 MiB and resumable in 4 MiB pieces above (at most one piece in memory; the last piece with the total size is only sent once the stream ended, so exceeding the 25 MB limit cancels the session and leaves nothing in Drive; replacing keeps the old content), replace by Drive id, delete into the Drive trash, set/remove the public `/f/` address as appProperty `slopdogsOeffentlich` (display only — the server table is the truth). Errors as `DriveFehler` with a stable `code` and status, never Google's body. Hosts: only `https://www.googleapis.com` (`/drive/v3/files`, `/upload/drive/v3/files`).
  - `DriveDateienRetriever`: base dog with `static anmeldung = [{ art: 'google', rechte: ['drive.file'] }]` and `setLaufKontext` (core 0.3.4). Read-only in a kennel run: list, metadata, text of text-like files up to 1 MB. No write, delete or share — not even by parameter. Without a connection (anonymous, not connected, foreign kennel, expired) it answers `verbunden: false` with `grund` and `verbindenPfad` instead of failing. Personal cache (namespace per user from core), 30 s, only successes cached. Under core < 0.3.4 it answers `kein_kontext`.
