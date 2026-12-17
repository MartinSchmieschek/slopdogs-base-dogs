# @martinschmieschek/slopdogs-dogs-gemini

## 0.3.0

Proposed version: **0.3.0** (minor). The package is in 0.x. Under semver and changesets a minor bump marks new behaviour and new
public API, and this release brings both. New behaviour: the owner path gets different limits, and every user gets an emergency brake
he sets himself. New API: the routes GET/PUT `/api/gemini/notbremse` and POST `/api/gemini/notbremse/entriegeln`, the MCP tool
`gemini_notbremse`, the class `GeminiNotbremse` and its types, the constants `GEMINI_EIGEN_SICHER_LIMIT` and `GEMINI_NOTBREMSE*`, the
types `GeminiBremse` and `GeminiRatenlimitAblehnung`, and the new required field `fenster` on every rejection returned by
`GeminiRatenlimit`, so code that builds such a rejection itself no longer compiles. The token JSON contract only grows (`fehler` codes
and status codes are unchanged), so callers such as dogs-shell 0.2.0 keep working.

### Minor Changes

- **The owner at home gets his own limits instead of the per-user limit.** This covers the signed-in owner with his own `gemini` key
  in his own, safe kennel: a request with `{ kennel }` for which `host.kennelEigenSicher` answers `true` (the condition for the
  30-minute token, and it stays fail-safe). He pays through his own Google quota, so Google's 429 (`gemini_kontingent`) is the normal
  limit there. As guards against loops there are a minute window of **12** requests (`GEMINI_EIGEN_SICHER_LIMIT`, no daily window)
  and his emergency brake (below). Before, he had the per-user bucket: 6 per minute, and 60 units per day = 10 long tokens. Each
  voice change in gemini-gespraech is a new token, so ten changes used up the day.
    - Order for a signed-in request with `{ kennel }`: the account-mark check (unchanged), then the minute window (one bucket per
      user), then the own key (`host.schluessel`), then `host.kennelEigenSicher` (asked only when there is an own key, once per
      request), and only on the owner path then the emergency brake. For the owner path that is the whole limit: nothing goes into the per-user bucket, so use at
      home does not drain the user's budget for foreign kennels, and a full per-user bucket does not block him at home. After that
      comes the `ohneKarte` check (unchanged), then a 30-minute token.
    - Everyone else takes the old path with unchanged numbers: 6/min and 60 units/day per user or source, the owner-key buckets
      3/min and 10/day per visitor and kennel, and 20/min and 200/day per kennel. This also covers the own key in a foreign or
      unsafe kennel, a host without `kennelEigenSicher` or one that throws, the owner without an own key, visitors, and requests
      without `kennel`. The minute window also limits the two host lookups, which now happen before the per-user bucket: at most
      12 per user and minute (that is the only bound for them; the per-user bucket behind them is unchanged). An empty own key
      counts as none (the owner key steps in, as before). When the minute window is full, the answer is `429 slopdogs_minute` with
      its wait, also when the per-user bucket behind it is full too.
    - Small changes in order on the signed-in kennel path, both only for broken hosts: `host.schluessel` is asked before the
      per-user bucket, so if it throws, `503 nicht_verfuegbar` now comes before a `429`. `kennelEigenSicher` is now also asked for
      an own key whose token turns out short; before, the same single call came after the bucket.
- **Emergency brake (`notbremse`), set by the user.** A daily bucket per signed-in user that counts units (1 unit = 5 minutes of
  token lifetime) on the owner path only: every request there costs 1 unit, with the 30-minute token 6 in all (without a token it
  falls back to 1). With the default of **500** units that is about 83 conversation starts before it engages. Requests in foreign
  or unsafe kennels count in the per-user bucket as before and never touch the brake, so a foreign kennel can neither trip it nor
  set it to "button only". It releases itself **at most once in 24 hours**: if it trips again within 24 hours of
  releasing itself, only the button releases it (`wartenSekunden` then stays out, the state shows `erneutGezogen: true`). A page that
  loops therefore gets at most twice the limit (with the default about 166 long tokens), then it stands until the user acts.
    - When it trips, every such request gets `429 { fehler: 'ratenlimit', bremse: 'notbremse', grenze, wartenSekunden?,
      entriegelnPfad, einstellenPfad }`. It stays engaged until it is released, even when the 24 hours would make room: by itself
      after `entriegelnNachMinuten` (default **60**; then `wartenSekunden` and `retry-after` say when, at most once in 24 hours as
      above), or, with `0`, only by the button (no `wartenSekunden`, no `retry-after`). Releasing empties the bucket. The button and
      saving lift the lock but keep the time of the last self-release, so within those 24 hours a new trip again waits for the button.
    - It only ever answers on the owner path, so its `grenze` and wait reach only the user's own safe kennel; and since that path
      skips the per-user bucket, the brake is then the lock that matters.
    - Settings (`GEMINI_NOTBREMSE`): `grenze` a whole number from 30 to 5000 or `null` (off: only the daily bucket goes, the minute
      window of 12 stays, and Google bills every token), `entriegelnNachMinuten` 0 to 1440. They live in the plugin storage of the
      user (`host.speicher`, core 0.3.9), are read again after 60 s at most, and saving lifts an engaged brake (the next request
      measures again). A read that started before a save never overwrites the saved value in the cache, and a read error or an
      invalid stored value keeps the last value read (the default only when there is none), so an error never loosens the brake. Without storage (older server) the default holds and saving answers 503. The counters stay in the memory of
      the process; a restart releases the brake.
    - Routes under `/api/gemini`: GET `/notbremse` (`pflicht`) returns `{ einstellung, verbraucht, gesperrt, gesperrtSeit,
      entriegeltUm, speicherbar }`; PUT `/notbremse` (settings, answers 400 `grenze_ungueltig` / `entriegeln_ungueltig` /
      `einstellung_fehlt`) and POST `/notbremse/entriegeln` (`{ entriegelt }` plus the state) are `pflicht` and `nurSitzung`, and
      they accept a request only when `Origin` is the own origin (the server's base or the `host` header) **and** `sec-fetch-site`
      is `same-origin`; otherwise `403 herkunft_abgelehnt`, in every mode. This is stricter than the server's same-origin guard,
      which lets requests without both headers through. A kennel page (sandbox, `Origin: null`) never gets through, and the user
      releases only his own bucket. Releasing is meant for the account page (Keys & connections) only; the kennel shell never calls
      it. Two limits: in local mode (no sign-in) any process in the LAN can set both headers itself, so "only the account page" does
      not hold there; and behind the `ng serve` dev proxy (own port, `Host` rewritten) the origin does not match — test it through
      the server port.
    - MCP tool `gemini_notbremse`: read only (state, settings, an explanation of the values).
- **Every 429 says who braked.** New field `bremse` (type `GeminiBremse`), and `wartenSekunden` where it is known (the same number
  as the `retry-after` header). `fehler` stays as it was, so older readers keep working:

    | `fehler` | `bremse` | `wartenSekunden` / `retry-after` | When |
    | --- | --- | --- | --- |
    | `ratenlimit` | `slopdogs_minute` | yes | minute window per user or source, or the minute window before the host lookups |
    | `ratenlimit` | `slopdogs_tag` | yes | daily window per user or source (also when the token's weight does not fit any more) |
    | `ratenlimit` | `notbremse` | only with auto release | the user's emergency brake (owner path only); also carries `grenze`, `entriegelnPfad`, `einstellenPfad` |
    | `ratenlimit` | `besitzer_limit` | yes | the owner-key buckets (per visitor and kennel, per kennel; minute or day) |
    | `besucher_limit_erreicht` | `besitzer_limit` | no | the owner's own daily limit for visitors on his key (counted by the server) |
    | `gemini_kontingent` | `google` | no | Google answered 429. Google's answer is still never read; no header of it is passed on |

    `GeminiRatenlimit.pruefe`, `zaehle` and `nachbuchen` name the full window in a rejection (`fenster: 'minute' | 'tag'`, type
    `GeminiRatenlimitAblehnung`). A `proTag` of `Infinity` means no daily window; such a bucket then keeps only the last minute of
    bookings in memory.
- dogs-shell 0.2.0 passes only `fehler` on to the page (as `shell:abgelehnt { grund, detail: 'HTTP 429' }`). `bremse`,
  `wartenSekunden` and `grenze` only reach the page once the shell passes them through.
- `vergissNutzer` also forgets the minute window and the brake.

## 0.2.1

### Patch Changes

- The token locks only the model. `auth_tokens.create` now also sends `fieldMask: "model"` (new constant `GEMINI_TOKEN_FELDMASKE`). Per the `AuthToken.fieldMask` reference, a non-empty mask means only the named fields of `bidiGenerateContentSetup` overwrite the setup of the Live connection. Without a mask, Google took the setup entirely from the token and ignored the page's setup (system instruction, `generationConfig` incl. `speechConfig`, `tools`, input/output audio transcription, `realtimeInputConfig`). The model stays fixed (`models/gemini-4-live`); everything else now comes from the page that opens the session. This also holds on the visitor route with the kennel owner's key: the kennel page decides prompt and tools, not the package. The client body is still never read.
- Token lifetime per path instead of 5 minutes for everyone (`expireTime`). With 5 minutes the running conversation died with close code 1011. Only the running session lives longer, including its resumptions (reconnecting with the same token works until `expireTime`; a resumption does not count as a use): `newSessionExpireTime` stays 1 minute and `uses` stays 1, so a leaked token still cannot open a second session.
    - **30 minutes** (`GEMINI_TOKEN_LEBENSDAUER_MS`, Google's default) only where no foreign code gets the token: the user's own key without `kennel` in the body (session route, same origin only; kennel code always runs with origin null and the shell always sends `{ kennel }`), and the user's own key in their own, safe kennel — new optional host method `kennelEigenSicher(kennelId, nutzerId): Promise<boolean>` (same rule as `DogRunPolicy.verbindungsLueckeGrund`: visitor is the owner, kennel and all own dogs confirmed, no foreign hands; the server attaches it only to the host of plugin `gemini`).
    - **10 minutes** (new `GEMINI_TOKEN_LEBENSDAUER_KURZ_MS`) for the kennel owner's key (session route without own key and the visitor route), for the own key in a foreign or not safe kennel, and fail-safe whenever the host lacks `kennelEigenSicher`, it throws (log `[gemini] token: eigen_sicher_unlesbar`, no text) or it answers anything but `true`.
    - `GeminiTokenPraeger.anfrage(jetztMs, lebensdauerMs = GEMINI_TOKEN_LEBENSDAUER_MS)` and `praege(key, abbruch?, lebensdauerMs?)`; `ablauf` in the answer mirrors the chosen lifetime. The `GeminiStatus` texts (key list `beschreibung`, ready hint, `mcpGuidance`) name the lifetime per path.
- Daily limits weighted by lifetime, so the daily budget in token minutes does not grow. New `GEMINI_TOKEN_EINHEIT_MS` (5 minutes, the old lifetime) and `geminiTokenGewicht(lebensdauerMs)` = `ceil(lifetime / unit)`: a 30-minute token weighs 6 units, a 10-minute token 2. The minute windows still count requests (6, 3, 20 per minute); the day windows now sum units with the same numbers as before:

    | Bucket (per 24 h) | Units | Before (0.2.0) | Now |
    | --- | --- | --- | --- |
    | per user / anonymous source | 60 | 60 × 5 min = 300 min | 10 × 30 min = 300 min, or 30 × 10 min = 300 min |
    | owner key per visitor and kennel | 10 | 10 × 5 min = 50 min | 5 × 10 min = 50 min |
    | owner key per kennel | 200 | 200 × 5 min = 1000 min | 100 × 10 min = 1000 min |

    `GeminiRatenlimit`: `zaehle(key, gewicht = 1)` returns a receipt (`beleg`), `pruefe(key, gewicht = 1)`, `buche(key, gewicht = 1)` returns the receipt, `gibZurueck(key, beleg)` takes the whole weight back, new synchronous `nachbuchen(key, beleg, plus)` checks only the day window for `plus` and raises the weight of that booking (check and book without `await` in between, N8). The day-window wait drops the oldest bookings until there is room (`retry-after`). The token service still counts every attempt first (1 unit, also without a key), then picks key and lifetime, then books the rest of the token's weight before minting; if the day has no room for it: `429 ratenlimit` with `retry-after` (the attempt stays booked, the owner buckets are released). The owner buckets are booked with the short weight right away. If Google gives no token, the weight falls back to the 1-unit attempt. Order and error codes are otherwise unchanged.
- Server side (not in this package): `SHELL_GEMINI_TAGESDECKEL` goes from 200 to 100 tokens (100 × 10 min = 1000 min, as 200 × 5 min before). The owner's own `tageslimitBesucher` of the key still counts tokens — one count is now one token of up to 10 minutes instead of 5.
- Still open: the token does not lock `tools` (the page's setup decides, also on the visitor route with the owner's key).
- **Kennel shell: account mark and start without a card** (Nira 6). With `{ kennel }` the token service now also reads `konto`, `erlaubnis` (both only in the form `^[A-Za-z0-9_-]{16,64}$`) and `ohneKarte` (only `true`); everything else of the body is still ignored. New optional host method `shellStartPruefen(kennelId, nutzerId, { konto?, erlaubnis?, ohneKarte, faehigkeit: 'token:gemini' })` (types `GeminiStartPruefung`, `GeminiStartUrteil`), the same as on the host of plugin `shell`.
    - An account mark is checked against the real user of the session (also on the visitor route) right after `400 kennel_fehlt` and before anything else, the rate limit included: `409 konto_gewechselt` (an open tab of another account never spends the new account's quota). Without the host method or when it throws, the mark is not checked.
    - `ohneKarte` is checked after the rate limit: `409 karte_noetig` when the server no longer covers it, and fail-safe without the host method, on a throw (log `[gemini] token: shell_pruefung_unlesbar`, no text) or any other answer.
- `vergissNutzer` also forgets the owner-key bucket per visitor and kennel (keys `<user>|<kennel>`; new `GeminiRatenlimit.vergissPraefix`). Before, the deleted user's entries stayed there until they expired.

## 0.2.0

### Minor Changes

- Kennel shell, second route `POST /api/gemini/token/besucher` (`anmeldung: 'frei'`): for visitors without login; needs `{ kennel }`, never uses an own key, only the kennel owner's shared key (`400 kennel_fehlt` without kennel; limit per source address). Daily limit of the key reached: `429 besucher_limit_erreicht` (every token counts as one visitor use). A signed-in caller gets `409 nutze_token_route`: the session route takes the own key first.
- Kennel shell: `POST /api/gemini/token` takes an optional `{ kennel }` (form `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, the only field read from the body). Whose key mints the token is decided on the server (`host.schluesselFuerKennel`, new optional host method): the visitor's own `gemini` key first and always; only without one the kennel owner's key, and only if the owner shared it with visitors (key use `besucher`, daily limit of the key) and confirmed the kennel for visitor keys. The owner key has narrower rate limits (3/min and 10/day per visitor and kennel, 20/min and 200/day per kennel); both buckets are charged together and only when the server actually handed out an owner key. Without any key: `409 kein_key`. Without `kennel` nothing changes. Older servers without the host method answer `503 nicht_verfuegbar` for a request with `kennel`.

## 0.1.0

### Minor Changes

- Gemini Live, stage 1: the key entry `gemini` and short-lived tokens from the user's own key. No voice client, no page, no tools yet (stage 2). Builds against core 0.3.0; the core 0.3.9 contracts (`IDogPlugin` with `IPluginHost.schluessel`, `IBaseDogLaufKontext` with `eigenerLauf`/`schluessel`, `ApiKeyAnmeldung` with catalogue fields) are structural copies (`src/Gemini/typen.ts`, prefix `Gemini`), checked against core 0.3.9.
    - **Base dog `GeminiStatus`** (no parents, `cacheClass: 'live'`). Carries `static anmeldung` — one `apiKey` entry, alias `gemini`, domain `generativelanguage.googleapis.com`, with `titel`, `beschreibung`, `hinweis` (EEA/Switzerland/UK: paid tier only) and `bezugUrl` (Google AI Studio) for the key list on the account page — and `static plugin` (plugin `gemini`). A run answers `{ bereit, grund?, hinweis, tokenPfad: '/api/gemini/token' }` and never throws: `bereit` only in the runner's own run (`kontext.eigenerLauf()` null) with the runner's own key (`kontext.schluessel('gemini')` with `herkunft: 'eigener'`; a key shared by the kennel owner does not count). Reasons: `kein_kontext`, `anonym`, `fremder_kennel`, `fremde_dogs`, `nicht_bestaetigt` (with `bestaetigenPfad` when the server names it), `nicht_verfuegbar` (no `eigenerLauf`/`schluessel` on an older server, an error, or an unexpected reason), `kein_schluessel`. The dog only asks whether the key exists; it never calls `fetch`.
    - **Plugin `gemini`**, route `POST /api/gemini/token` (`anmeldung: 'pflicht'`, `nurSitzung: true`; the server adds 401 without a user, 403 for foreign origins, 403 `sitzung_noetig` for bearer or personal tokens and `no-store`). Order: 401 without user → 503 `nicht_verfuegbar` without `host.schluessel` (older server) or when it throws → 429 `ratenlimit` (per user, in memory, sliding windows: 6 per minute, 60 per 24 h, with `retry-after`; attempts without a key count too) → 409 `kein_schluessel` (with `hinweis` and `keyPfad: '/account?tab=keys'`) → Google. The client body is never read: model, times and uses are fixed.
    - **Request to Google**, as documented for ephemeral tokens (`auth_tokens.create`): `POST https://generativelanguage.googleapis.com/v1beta/auth_tokens`, headers `x-goog-api-key` and `content-type: application/json` only, body at top level `{ uses: 1, expireTime: now + 5 min, newSessionExpireTime: now + 1 min, bidiGenerateContentSetup: { model: 'models/gemini-4-live' } }` (RFC 3339 UTC from `host.now()`), `redirect: 'error'`, 10 s deadline (also aborted when the client leaves). Constants are exported: `GEMINI_MODELL`, `GEMINI_MODELL_PFAD`, `GEMINI_TOKEN_LEBENSDAUER_MS`, `GEMINI_SITZUNGSSTART_MS`, `GEMINI_TOKEN_NUTZUNGEN`, `GEMINI_TOKEN_URL`, `GEMINI_ANFRAGE_TIMEOUT_MS`, `GEMINI_RATENLIMIT_PRO_MINUTE`, `GEMINI_RATENLIMIT_PRO_TAG`, `GEMINI_TOKEN_PFAD`.
    - **Answer**: 200 with exactly `{ token, ablauf, modell }` — `token` is `name` from Google's answer (string, 1..2048 chars, no control characters), `ablauf` the `expireTime` that was sent, `modell: 'gemini-4-live'`. Errors are fixed codes only: Google 429 → 429 `gemini_kontingent`; other 4xx (invalid key, region, tier) → 502 `gemini_abgelehnt` with Google's numeric `status`; 5xx, network, timeout → 502 `gemini_nicht_erreichbar`; an answer without a valid `name` or not JSON → 502 `gemini_antwort_ungueltig`. Error answers from Google are never read; no text, URL, header or body of Google's answer is passed on or logged. The key stands only in the request header — never in the URL, an answer, a log or storage; the token only in the answer to the user who owns the key. Logs carry fixed codes and the numeric status only.
