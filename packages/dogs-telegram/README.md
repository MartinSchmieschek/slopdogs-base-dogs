# @martinschmieschek/slopdogs-dogs-telegram

The user's own Telegram bot as a SlopDogs plugin: key entry `telegram-bot` (the token from @BotFather), setup page `/api/telegram/einrichten`, webhook with secret header and chat binding by single-use code. All dogs act only in the runner's own run (logged in, own confirmed kennel, no dogs from other hands) and answer with `grund` and `hinweis` instead of failing.

- **`TelegramNachricht`** (live): sends `{ text, link?, knopf? }` (pact `TelegramNachrichtInput`) to the bound chats; 20 messages per 10 minutes.
- **`TelegramEingang`** (live, no key): reads what the bound chats sent (`seit`, `grenze`, `verbrauchen`); files only as metadata with `fileId`.
- **`TelegramDatei`** (live, since 0.2.0): downloads one file from the runner's own inbox.

## `TelegramDatei`

Kennel: `TelegramDatei` as lead (or as parent of your own dog), `base:BodyRetriever` after it. Body:

```json
{ "fileId": "<eingaenge[].datei.fileId from TelegramEingang>", "art": "inhalt" }
```

Answer:

```json
{ "ok": true, "fileId": "…", "art": "foto", "name": "file_3.jpg", "mime": "image/jpeg", "groesse": 48211, "base64": "…" }
```

- `art` of the file: `foto`, `sprache`, `dokument`, `video`, `sonstiges`. Text MIME types up to 1 MB also carry `text`.
- `"art": "meta"` asks Telegram only for the metadata: `{ ok: true, nurMeta: true, fileId, art, name?, mime, groesse }`.
- Only fileIds from an **open** entry of your own inbox: download before `verbrauchen` deletes the entry, and within 7 days. Anything else is `unbekannte_datei`.
- At most 8 MB of content; larger files answer `{ ok: false, grund: 'zu_gross', hinweis, fileId, art, name?, mime, groesse }`. Telegram serves bots files up to 20 MB.
- One download per user at a time (`beschaeftigt`); 30 downloads per 10 minutes per user (`ratenlimit`).
- Other reasons: `kein_kontext`, `anonym`, `fremder_kennel`, `fremde_dogs`, `nicht_bestaetigt`, `nicht_verfuegbar` (also on a server before 0.15.0), `file_id_fehlt`, `kein_schluessel`, `telegram_fehler`. No answer carries the token or a Telegram URL.
- Needs SlopDogs server 0.15.0: `getFile` and the download go through `schluessel.fetch` (the dog never sees the token), the bytes with `antwort: 'bytes'` as the Response body.
- Nothing is stored and nothing is cached (`cacheClass` live). Content and name are untrusted input from chat members.

See `CHANGELOG.md` for the details of each version.
