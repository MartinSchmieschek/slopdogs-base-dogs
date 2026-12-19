# @martinschmieschek/slopdogs-dogs-projekt

A project that kennels are bound to, and the dog that works on it.

- **`ProjektDog`** — base dog. In a run of a bound kennel it reads and writes the project (nodes and events). It decides nothing: the server (core 0.3.10, `kontext.projekt()`) checks binding, role, gates and transitions. The dog cleans the request, calls `IProjektLauf.handle` and builds a short text (at most 3500 characters, `weitere`, `fortsetzung`). `cacheClass = 'live'`.
- **Plugin `projekt`** — routes `/api/projekt` (browser session only) to create, view, change, bind, rebind, unbind and delete a project. They only call `host.projekte`.

Views need no body (`ansicht`: `ueberblick`, `wartet`, `knoten`, `detail`, `verlauf`); writing works only with a body `{ op, ... }`. A project id in body or query is ignored: the project comes only from the binding. The data shapes the server delivers are documented in `src/Projekt/typen.ts`.
