# @martinschmieschek/slopdogs-dogs-projekt

## 0.2.0

### Minor Changes

- `ProjektBeispiel`: a fixed example page for projects (sample entries, the text `ProjektDog` would answer, how to start your own). Pure, cache class `static`; reads and writes no project, needs no login.
- Plugin `projekt` brings the system kennel `projekt-beispiel` (lead `base:ProjektBeispiel`). The server creates it at start when it is missing; without `ProjektBeispiel` in the config it is skipped with a warning. `ProjektDog` is unchanged.

## 0.1.0

### Minor Changes

- First release. `ProjektDog` lets a kennel run read and write the project its kennel is bound to (nodes: bereich, aufgabe, frage, entscheidung, eingang; events). The package decides nothing: project, binding, role, gates and transitions are the server's (`kontext.projekt()`, core 0.3.10). The dog cleans the request (`ProjektAnfrage`: known fields per operation, lengths capped, a project id in body or query dropped), hands it to `IProjektLauf.handle` and turns the structured data into text (`ProjektText`, budget 3500 characters, `+N weitere`, `fortsetzung`).
- Views without a body: `ueberblick`, `wartet`, `knoten`, `detail`, `verlauf`. Writing only with a body `{ op, ... }`.
- `cacheClass = 'live'`, no `ICacheable`.
- Plugin `projekt` (routes `/api/projekt`, all `anmeldung: 'pflicht'` and browser session only): list, create, view, change title and settings, bind, rebind, unbind, delete. They only call `host.projekte` (core 0.3.10); without it they answer 404 `nicht_verfuegbar`. No storage, no tools, no system kennel.
- `detail` carries no user id of the holder: instead of `nimmtVon` the node has `genommen` (a worker holds it) and `vonDir` (the reader is the holder); the text shows `(genommen)` or `(genommen, von dir)` after the node line.
- Still builds against core 0.3.0; the core 0.3.10 contracts are structural copies in `src/Projekt/typen.ts`, which also documents the data shapes the server delivers.
- `wartet` rows carry `kurz` (shown after the title) and `geaendert`; `n` is honoured (default 30, at most 50) and the view continues with `fortsetzung { vor, am }` (query `vor` and `am`, text `weiter: vor=… am=…`). When the budget drops rows, the continuation points after the last row shown.
- `versionen` from `fertig` (event `gebaut`) show as `gebaut: <lineageId>@<versionId, 8 chars>` in `detail` of a task and in `wartet` rows of tasks in `abnahme`; the server sends them only to editors and owners.
- Inbox items the reader may not see (anonymous, reader) appear only as a number in the list header (`verborgeneEingaenge`, `N Eingaenge nicht sichtbar`).
- An `op` only in the query (GET `/k/…?op=…`, MCP `query`) is never run: the dog answers `kein_anfrage_body` (grund `op_in_query`) with how to write (body via MCP `execute_kennel`, POST with a bearer token, or the shell), instead of silently returning a view.
- Documented kennel order: `ProjektDog` first (lead) or behind your own page dog, `base:BodyRetriever` after it — a BodyRetriever as lead only echoes the body.
- Contract copies follow core 0.3.10: `ProjektEinstellung` without `freigebenGemini`, `ProjektBindungSicht.lauscher` (`ProjektLauscherZustand`).
