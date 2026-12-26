# @martinschmieschek/slopdogs-dogs-projekt

A project that kennels are bound to, and the dog that works on it.

- **`ProjektDog`** — base dog. In a run of a bound kennel it reads and writes the project (nodes and events). It decides nothing: the server (core 0.3.10, `kontext.projekt()`) checks binding, role, gates and transitions. The dog cleans the request, calls `IProjektLauf.handle` and builds a short text (at most 3500 characters, `weitere`, `fortsetzung`). `cacheClass = 'live'`.
- **`ProjektBeispiel`** — base dog, lead of the system kennel `projekt-beispiel`: a fixed example page, no project behind it.
- **Plugin `projekt`** — brings that example kennel (register `ProjektBeispiel` next to `ProjektDog`) and the routes `/api/projekt` (browser session only) to create, view, change, bind, rebind, unbind and delete a project. They only call `host.projekte`.

Views need no body (`ansicht`: `ueberblick`, `wartet`, `knoten`, `detail`, `verlauf`); writing works only with a body `{ op, ... }`. A project id in body or query is ignored: the project comes only from the binding. The data shapes the server delivers are documented in `src/Projekt/typen.ts`.

Kennel order: put `base:ProjektDog` first (lead), or behind your own page dog that reads it, and `base:BodyRetriever` after it. A BodyRetriever as lead only echoes the body. Anonymous callers and readers never see inbox items (`eingang`), only their number. An `op` in the query is never run (`kein_anfrage_body`).
