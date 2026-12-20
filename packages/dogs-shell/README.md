# @martinschmieschek/slopdogs-dogs-shell

The kennel shell: the server wraps the HTML of a kennel that registers capabilities (`shellFaehigkeiten`) in a shell page. The kennel runs as a sandboxed `srcdoc` frame (origin `null`); devices, tokens, ratings and linked kennel runs reach it only through the shell, in the top document, after a tap by the visitor.

- **Plugin `shell`** (`SHELL_PLUGIN`), routes under `/api/shell`:
    - `POST /intern/seite/:kennelId` builds the shell page around the kennel's HTML (server internal, never an HTTP route; the server serves it under `/k/<id>`).
    - `GET /skript`, `GET /stil` deliver the shell script and style.
    - `POST /pruefe` asks the server before every start without a card (remembered permission, same account).
    - `POST /lauf` (since 0.3.0, `anmeldung: 'pflicht'`, browser session only) runs a linked kennel for the shell page, see below.
- **Capabilities** (`SHELL_FAEHIGKEITEN`): `microphone`, `camera`, `screen`, `datei`, `zwischenablage`, `benachrichtigung`, `wachhalten`, `vollbild`, `standort`, `token:gemini`, `bewertbar`, `anmeldung`, `kennel_lauf`, `standort_verfolgen`. `permissionsPolicy()` builds the `Permissions-Policy` header from them.
- **Protocol** (`SHELL_PROTOKOLL` 2): the kennel says `shell:hallo` over a `MessageChannel` port and asks with `shell:anfrage`; the shell shows a card ("Einmal", "Immer für diesen Kennel", "Nein") and answers with `shell:bereit`, `shell:abgelehnt` or, for `kennel_lauf`, `shell:lauf-antwort`.

## `kennel_lauf` (0.3.0)

A page can read and write a linked kennel (for example a project kennel with the `ProjektDog`) with the visitor's own session.

- The **targets** come only from the server: the shell kennel's owner sets `shellLaufZiele` (at most 10 kennel ids), the server passes them as `ShellKennelInfo.laufZiele`, and the page carries them as `data-lauf-ziele`. A target outside this list never reaches the network.
- The kennel sends `shell:anfrage { faehigkeit: 'kennel_lauf', optionen: { anfrage, ziel, query?, body? } }` and gets `shell:lauf-antwort { anfrage, ok, status?, json?, fehler? }` with the same id.
- On first use the shell shows one card per page; afterwards each run only flashes the handle.
- The shell posts `{ kennel, ziel, query?, body? }` to `/api/shell/lauf` with `credentials: 'same-origin'`; `kennel` comes from the shell's own path. Limits: query flat strings (20 keys, 500 characters), body 8 KB, answer 64 KB.
- The route checks the form and calls the optional host method `shellLauf(kennelId, nutzerId, { ziel, query?, body? })`. Only servers with the project stage (core 0.3.10) have it; without it the route answers 404 `nicht_verfuegbar`. The server checks the rest: the capability and targets of the shell kennel, the user's own confirmed kennel, and access to the target.

## `standort_verfolgen` (0.4.0)

A page can record a GPS track, for example a Onewheel ride.

- Every start needs a tap on the card, also when "Immer für diesen Kennel" is remembered (then the card only offers "Starten").
- After `shell:bereit` the shell sends `shell:standort { faehigkeit: 'standort_verfolgen', punkt: { lat, lon, genauigkeit, hoehe, tempo, richtung, zeit } }` at most once per second; in between only the newest point is kept. `hoehe`, `tempo` (m/s) and `richtung` are `null` when the device does not know them; `zeit` is in ms.
- The track ends with `shell:stopp`, the red stop button or "Aus" in the menu (`shell:beendet`). Revoked location rights end it with `grund: 'nutzer_abgelehnt'`; a missing fix (tunnel, timeout) ends nothing.
- While it runs the shell keeps the screen awake with its own wake lock and takes it again when the page becomes visible; without a wake lock the track still runs. `Permissions-Policy`: `geolocation` and `screen-wake-lock`.

See `CHANGELOG.md` for the details of each version.
