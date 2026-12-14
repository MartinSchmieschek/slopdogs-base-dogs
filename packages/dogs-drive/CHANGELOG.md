# @martinschmieschek/slopdogs-dogs-drive

## 0.1.0

### Minor Changes

- New package: files in the user's own Google Drive, folder "SlopDogs" (scope `drive.file`: SlopDogs only sees what it created).
  - `DriveClient`: Drive v3 through a `fetch`-like connection, never holds a token. Finds or creates the folder by an appProperty marker (`slopdogs=ordner`), files carry `slopdogs=datei`; files without the marker or in the trash count as missing. List (newest first, paged), metadata, content with a single `Range`, upload in one multipart call up to 4 MiB and resumable in 4 MiB pieces above (at most one piece in memory; the last piece with the total size is only sent once the stream ended, so exceeding the 25 MB limit cancels the session and leaves nothing in Drive; replacing keeps the old content), replace by Drive id, delete into the Drive trash, set/remove the public `/f/` address as appProperty `slopdogsOeffentlich` (display only — the server table is the truth). Errors as `DriveFehler` with a stable `code` and status, never Google's body. Hosts: only `https://www.googleapis.com` (`/drive/v3/files`, `/upload/drive/v3/files`).
  - `DriveDateienRetriever`: base dog with `static anmeldung = [{ art: 'google', rechte: ['drive.file'] }]` and `setLaufKontext` (core 0.3.4). Read-only in a kennel run: list, metadata, text of text-like files up to 1 MB. No write, delete or share — not even by parameter. Without a connection (anonymous, not connected, foreign kennel, expired) it answers `verbunden: false` with `grund` and `verbindenPfad` instead of failing. Personal cache (namespace per user from core), 30 s, only successes cached. Under core < 0.3.4 it answers `kein_kontext`.
