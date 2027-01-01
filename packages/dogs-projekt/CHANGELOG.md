# @martinschmieschek/slopdogs-dogs-projekt

## 0.5.0

### Minor Changes

- The whole project system now lives in this package: rules, roles, transitions, views, listeners, workers and storage. The server only lends a plugin storage with transactions (`host.transaktionsSpeicher()`), facts about kennels and runs as their owner (`host.kennels`, only for packages its config names under `pluginRechte`). Without them there are no projects and the routes answer 404. Needs a server with these host functions (0.18.0).
- Projects from the server's earlier tables move into the plugin's storage at the first start, each exactly once; the old tables are only read. A project deleted afterwards does not come back, and a failed one is tried again at the next start.
- Worker pool: workers belong to the account, not to a project. Connect a program once, then choose per project who works there, with the same key. Projects take turns, tasks at the same time count over all projects. New routes `/pool` (list, add, change, new key, remove); `/:pid/worker/:wid` now adds to (`PUT`) and takes out of (`DELETE`) a project. A worker in several projects names the `project` of the work when handing in, extending or returning it, so a result never lands in another project.
- Page `/api/projekt/verwaltung`: projects, workers, connected kennels, rights and deleting in one place, in the browser.

## 0.4.0

### Minor Changes

- Workers: any MCP program with any model can fetch work from a project and hand in results. The endpoint `/api/projekt/worker` is a small MCP server of its own (streamable HTTP, one JSON answer per POST) with `fetch_work`, `deliver_work`, `extend_work`, `return_work` and `read_project`. Only the worker's key counts there (`Authorization: Bearer sdworker_…`), never a session or a user token; at most 120 calls a minute per key. Everything a worker reads is English; texts from the project stand between two random marks.
- Routes for the project owner (browser session only): `/:pid/worker` list and add, `/:pid/worker/:wid` change and remove, `/:pid/worker/:wid/schluessel` new key. The answer that makes a key carries ready lines for Claude Code, OpenCode and other programs.
- Models and levels: the list of workers comes with model names to pick from (`modelle`), planners say which level and abilities a task needs, reviews and builds go to workers that fit, and a new role `research` answers a planner's questions. Answers from research are never shown as a person's. A worker can hold several pieces (`task` on `extend_work` and `return_work`), and `fetch_work` can wait up to 45 seconds.
- `ProjektDog`: a task with a level or needs shows them on a line of its own (`Worker: ab stark, web`), events of a worker show it in brackets (`[Worker Claude Opus]`, the model only for editors), and `freigeben` and `pruefen` take `stufe`.
- Assign and compare: `freigeben` takes `worker` (names). One name: only that worker builds the task. Two to six: each builds its own variant from the same text without seeing the others; `abnehmen` of one variant finishes the task and discards the rest, `zuruecksetzen` on the task stops the comparison. New views `vergleich {knoten}` (variants side by side: worker, model, time, result, reviews) and `worker` (who can be named). Every line of a report in `vergleich` starts with `| `, so none can pose as a review; `detail` names the assigned worker.
- Weaker models: a made-up task number on the first `fetch_work` brings new work instead of an error, numbers and lists may come as text, arguments wrapped once more in `arguments` are unwrapped, and a missing list of questions is explained. Reviewers are told to go through every example themselves. Lines for OpenCode with a free model.
- What a worker reads quotes every project text with `> `; older rounds and questions beyond a fixed size are left out, with a note.
- `ProjektDog`: titles and summaries always stay on one line, and lines of a long text that look like the view's own lines start with `| `, so no text can pass for another node.
- Needs `host.projekte.worker` (server 0.18.0); on an older server these routes answer 404.

## 0.3.0

### Minor Changes

- Tools for the user's AI (MCP and Actions): `projekt_liste` (with `pid`: one project and its bound kennels), `projekt_anlegen`, `projekt_umbenennen`, `projekt_binden` (`erneuern: true` renews a dead binding), `projekt_loesen`. They need a signed-in user and call `host.projekte`, so the server checks the same roles, kennel rights and limits as for the account page. `projekt_binden` passes `nurEigenerPrivater` (server 0.17.0 or newer): only an own, private, unshared kennel, no listeners. Settings, deleting and every binding that shares the project stay on the website. Answers carry no user ids. The project history records these changes like changes on the website.
- `ProjektBeispiel`: "Start your own" no longer sends you to a settings page.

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
