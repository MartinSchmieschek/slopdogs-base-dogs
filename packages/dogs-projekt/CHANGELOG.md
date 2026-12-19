# @martinschmieschek/slopdogs-dogs-projekt

## 0.1.0

### Minor Changes

- First release. `ProjektDog` lets a kennel run read and write the project its kennel is bound to (nodes: bereich, aufgabe, frage, entscheidung, eingang; events). The package decides nothing: project, binding, role, gates and transitions are the server's (`kontext.projekt()`, core 0.3.10). The dog cleans the request (`ProjektAnfrage`: known fields per operation, lengths capped, a project id in body or query dropped), hands it to `IProjektLauf.handle` and turns the structured data into text (`ProjektText`, budget 3500 characters, `+N weitere`, `fortsetzung`).
- Views without a body: `ueberblick`, `wartet`, `knoten`, `detail`, `verlauf`. Writing only with a body `{ op, ... }`.
- `cacheClass = 'live'`, no `ICacheable`.
- Plugin `projekt` (routes `/api/projekt`, all `anmeldung: 'pflicht'` and browser session only): list, create, view, change title and settings, bind, rebind, unbind, delete. They only call `host.projekte` (core 0.3.10); without it they answer 404 `nicht_verfuegbar`. No storage, no tools, no system kennel.
- `detail` carries no user id of the holder: instead of `nimmtVon` the node has `genommen` (a worker holds it) and `vonDir` (the reader is the holder); the text shows `(genommen)` or `(genommen, von dir)` after the node line.
- Still builds against core 0.3.0; the core 0.3.10 contracts are structural copies in `src/Projekt/typen.ts`, which also documents the data shapes the server delivers.
