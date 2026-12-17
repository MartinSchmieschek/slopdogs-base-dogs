/**
 * =========================================================================
 *  KONSTANTEN — Modell, Lebensdauern, Pfade und Grenzen des Plugins `gemini`
 * =========================================================================
 *
 * Alles fest im Paket: der Client bestimmt weder Modell noch Zeiten noch Nutzungen. Exportiert, damit Berichte und
 * Tests dieselben Werte nennen.
 */

/** Name des Plugins: Routen unter `/api/gemini`. */
export const GEMINI_PLUGIN_NAME = 'gemini';
/** Alias des Schluessels im Key-Store (der Server reserviert ihn fuer dieses Paket). */
export const GEMINI_ALIAS = 'gemini';
/** Der einzige Host, fuer den der Schluessel gilt. */
export const GEMINI_DOMAIN = 'generativelanguage.googleapis.com';

/** Das Live-Modell, fuer das ein Token gilt (fest; der Client waehlt nichts). */
export const GEMINI_MODELL = 'gemini-4-live';
/** Wie das Modell in `bidiGenerateContentSetup.model` steht. */
export const GEMINI_MODELL_PFAD = `models/${GEMINI_MODELL}`;
/**
 * `fieldMask` des Tokens (`AuthToken.fieldMask`, Format google-fieldmask: Pfade mit Komma, camelCase): nur `model` aus
 * `bidiGenerateContentSetup` ueberschreibt das Setup der Verbindung. Alles andere (Systemanweisung, generationConfig,
 * Werkzeuge, Transkription, realtimeInputConfig) kommt aus dem Setup, das die Seite sendet. Ohne Maske gaelte allein das
 * Setup des Tokens, und Google verwuerfe das der Seite.
 */
export const GEMINI_TOKEN_FELDMASKE = 'model';

/**
 * Wie lange ein Token gilt (`expireTime`), je Weg (B1). Laenger lebt damit nur die laufende Sitzung samt Wiederaufnahmen: mit
 * demselben Token darf sich die Seite bis `expireTime` wieder verbinden (Wiederaufnahme zaehlt nicht als Nutzung). Eine neue
 * Sitzung muss weiter binnen einer Minute beginnen (`newSessionExpireTime`), und `uses` bleibt 1 — ein abgegriffenes Token
 * oeffnet keine zweite Sitzung.
 *
 * Lang, 30 Minuten (der Standard von Google, Referenz `AuthToken.expireTime`: ohne Angabe 30 Minuten, hoechstens unter
 * 20 Stunden) — nur, wo kein fremder Code das Token in die Hand bekommt:
 *   - eigener Key im eigenen, sicheren Kennel (`host.kennelEigenSicher(kennel, nutzerId) === true`: Besucher ist Besitzer,
 *     Kennel und alle eigenen Dogs bestaetigt, keine fremden Haende);
 *   - eigener Key ohne `kennel` im Body: kein Kennel-Code ist beteiligt. Die Sitzungs-Route verlangt Sitzung und eigenen Origin
 *     (`nurSitzung`, Same-Origin-Schutz des Servers); Kennel-Code laeuft mit Origin null (Shell-Rahmen ohne
 *     allow-same-origin, sonst CSP `sandbox`) und erreicht sie nicht — ausser vertrauten (System-)Kennels, die der Server ohne
 *     Sandbox auf dem echten Origin ausliefert; die gelten ohnehin als vertraut. Die Shell sendet stets `{ kennel }`. Das Token geht an
 *     den, dem der Key gehoert.
 */
export const GEMINI_TOKEN_LEBENSDAUER_MS = 30 * 60_000;
/**
 * Kurz, 10 Minuten: der Besitzer-Key (auch auf der Besucher-Route) und der eigene Key im fremden oder nicht sicheren Kennel —
 * und fail-safe, wenn der Host `kennelEigenSicher` nicht kennt, wirft oder nicht `true` liefert. Die Seite erneuert ohnehin
 * (`gemini-gespraech`).
 */
export const GEMINI_TOKEN_LEBENSDAUER_KURZ_MS = 10 * 60_000;
/**
 * Eine Einheit der Tageslimits: 5 Minuten Token-Laufzeit (die Laufzeit bis 0.2.0). Ein Token wiegt `ceil(Lebensdauer / Einheit)`
 * Einheiten — 30 min = 6, 10 min = 2 —, damit das Tagesbudget in Minuten nicht steigt, wenn ein Token laenger lebt.
 */
export const GEMINI_TOKEN_EINHEIT_MS = 5 * 60_000;
/** Bis wann mit dem Token eine Sitzung beginnen muss (`newSessionExpireTime`): 1 Minute ab Praegung. */
export const GEMINI_SITZUNGSSTART_MS = 60_000;
/** Wie oft ein Token eine Sitzung oeffnen darf (`uses`). */
export const GEMINI_TOKEN_NUTZUNGEN = 1;

/** Endpunkt zum Praegen (Gemini API v1beta, `auth_tokens.create`). */
export const GEMINI_TOKEN_URL = `https://${GEMINI_DOMAIN}/v1beta/auth_tokens`;
/** So lange darf Google fuer die Antwort brauchen. */
export const GEMINI_ANFRAGE_TIMEOUT_MS = 10_000;
/** Laengste Antwort von Google, die gelesen wird (ein Token ist viel kuerzer). */
export const GEMINI_ANTWORT_MAX_ZEICHEN = 64 * 1024;
/** Laengstes Token, das weitergegeben wird. */
export const GEMINI_TOKEN_MAX_ZEICHEN = 2048;

/** Pfad der Route im Plugin und voll unter `/api`. */
export const GEMINI_TOKEN_ROUTE = '/token';
export const GEMINI_TOKEN_PFAD = `/api/${GEMINI_PLUGIN_NAME}${GEMINI_TOKEN_ROUTE}`;
/** Wo der Nutzer seinen Schluessel hinterlegt (Key-Liste der Kontoseite). */
export const GEMINI_KEY_PFAD = '/account?tab=keys';

/**
 * Ratenlimits (im Speicher dieses Prozesses), gleitend: das Minutenfenster zaehlt ANFRAGEN (Burst-Schutz, auch Versuche ohne
 * Key), das Tagesfenster (24 Stunden) summiert EINHEITEN (`GEMINI_TOKEN_EINHEIT_MS`, Gewicht je Token nach Laufzeit). Die Zahlen
 * sind dieselben wie bis 0.2.0, damals Tokens zu 5 Minuten — darum bleibt das Budget in Minuten gleich:
 *
 *   Eimer                                   Tag      vorher (0.2.0)          jetzt
 *   je Nutzer / anonymer Quelle             60 E.    60 x 5 min = 300 min    lang: 10 x 30 min = 300 min; kurz: 30 x 10 min = 300 min
 *   Besitzer-Key je Besucher und Kennel     10 E.    10 x 5 min =  50 min    5 x 10 min = 50 min (Besitzer-Weg ist immer kurz)
 *   Besitzer-Key je Kennel                 200 E.   200 x 5 min = 1000 min   100 x 10 min = 1000 min
 *
 * Jeder Versuch kostet im Nutzer-Eimer mindestens 1 Einheit (auch ohne Key); ein Token kostet dort sein ganzes Gewicht.
 */
export const GEMINI_RATENLIMIT_PRO_MINUTE = 6;
export const GEMINI_RATENLIMIT_PRO_TAG = 60;

/**
 * Ist der Key der des Kennel-Besitzers (Kennel-Shell): je Besucher und Kennel, und je Kennel insgesamt, enger als der eigene Key.
 * `proMinute` in Anfragen, `proTag` in Einheiten (siehe oben).
 */
export const GEMINI_BESITZER_LIMIT_BESUCHER = { proMinute: 3, proTag: 10 } as const;
export const GEMINI_BESITZER_LIMIT_KENNEL = { proMinute: 20, proTag: 200 } as const;
/** Form einer Kennel-ID im Body der Token-Anfrage (wie die Shell sie prueft). */
export const GEMINI_KENNEL_ID_RX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
