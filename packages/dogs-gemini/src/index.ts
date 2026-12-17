/**
 * =========================================================================
 *  DOGS-GEMINI — Gemini Live, Stufe 1: Key-Eintrag und Kurzzeit-Tokens
 * =========================================================================
 *
 * Teile, eine Quelle:
 *   - GeminiStatus: der Base-Dog. Traegt `static anmeldung` (Key-Eintrag `gemini`) und `static plugin` (Plugin
 *     `gemini`) und sagt im Lauf, ob der Ausfuehrende ein Token holen kann — ohne Netz.
 *   - Plugin `gemini`: POST /api/gemini/token praegt aus dem eigenen Key des angemeldeten Nutzers ein Ephemeral Token
 *     fuer die Gemini Live API (GeminiTokenDienst, GeminiTokenPraeger, GeminiRatenlimit).
 * Ein Sprach-Client und eine Seite folgen in Stufe 2.
 */

export * from './Gemini/typen';
export * from './Gemini/konstanten';
export * from './Gemini/ratenlimit';
export * from './Gemini/notbremse';
export * from './Gemini/tokenPraeger';
export * from './Gemini/tokenDienst';
export * from './Gemini/plugin';
export * from './Gemini/GeminiStatus';
