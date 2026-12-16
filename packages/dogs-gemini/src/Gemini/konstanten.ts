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

/** Wie lange ein Token gilt (`expireTime`): 5 Minuten ab Praegung. */
export const GEMINI_TOKEN_LEBENSDAUER_MS = 5 * 60_000;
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

/** Ratenlimit je Nutzer (im Speicher dieses Prozesses): so viele Anfragen je Minute und je 24 Stunden. */
export const GEMINI_RATENLIMIT_PRO_MINUTE = 6;
export const GEMINI_RATENLIMIT_PRO_TAG = 60;

/** Ist der Key der des Kennel-Besitzers (Kennel-Shell): je Besucher und Kennel, und je Kennel insgesamt, enger als der eigene Key. */
export const GEMINI_BESITZER_LIMIT_BESUCHER = { proMinute: 3, proTag: 10 } as const;
export const GEMINI_BESITZER_LIMIT_KENNEL = { proMinute: 20, proTag: 200 } as const;
/** Form einer Kennel-ID im Body der Token-Anfrage (wie die Shell sie prueft). */
export const GEMINI_KENNEL_ID_RX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
