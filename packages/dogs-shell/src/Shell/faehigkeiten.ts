/**
 * Die Faehigkeiten, die ein Kennel anmelden kann. Genau diese Namen kennt auch der Server (Feld `shellFaehigkeiten` am Kennel);
 * alles andere wird abgewiesen. Neue Namen kommen ans Ende (die Reihenfolge geht in den Erlaubnis-Schluessel des Servers ein).
 * Die meisten sind Browser-Funktionen, die der Kennel ueber die Shell anfragt. `bewertbar` und `anmeldung` sind Menue-Faehigkeiten:
 * `bewertbar` zeigt Bewertung und Favorit im Menue, `anmeldung` Anmelden/Konto und erlaubt dem Kennel die Frage "angemeldet?" und
 * die Anmelde-Karte. Keine von beiden schaltet eine Browser-Funktion frei.
 * `kennel_lauf` (0.3.0) ist ebenfalls keine Browser-Funktion: die Seite laesst die Shell einen der Ziel-Kennels laufen, die der Server
 * beim Seitenbau nennt (`ShellKennelInfo.laufZiele`, Spalte `shellLaufZiele` des Shell-Kennels, nur der Besitzer setzt sie), mit der
 * Sitzung des Besuchers ueber `POST /api/shell/lauf`.
 * `standort_verfolgen` (0.4.0) zeichnet eine Fahrt als GPS-Spur auf: ein Strom von Punkten (`shell:standort`) statt einer Lesung; die
 * Shell haelt dabei den Bildschirm selbst wach. Jeder Start braucht einen Tipp, auch gemerkt.
 */
export const SHELL_FAEHIGKEITEN = [
    'microphone',
    'camera',
    'screen',
    'datei',
    'zwischenablage',
    'benachrichtigung',
    'wachhalten',
    'vollbild',
    'standort',
    'token:gemini',
    'bewertbar',
    'anmeldung',
    'kennel_lauf',
    'standort_verfolgen',
] as const;

export type ShellFaehigkeit = (typeof SHELL_FAEHIGKEITEN)[number];

export const SHELL_KENNEL_ID_RX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Hoechstens so viele Ziele nimmt die Shell fuer `kennel_lauf` (wie die Spalte `shellLaufZiele` des Servers). */
export const SHELL_LAUF_ZIELE_MAX = 10;
/** Grenzen fuer `kennel_lauf`, gleich in der Route `/lauf` und im Skript der Seite: Query (Schluessel, Wert), Body und Antwort in Bytes (UTF-8). */
export const SHELL_LAUF_QUERY_MAX = 20;
export const SHELL_LAUF_WERT_MAX = 500;
export const SHELL_LAUF_BODY_MAX = 8 * 1024;
export const SHELL_LAUF_ANTWORT_MAX = 64 * 1024;
/** Schluessel der Query: kurz und ohne Sonderzeichen (ansicht, auf, knoten, ...). */
export const SHELL_LAUF_SCHLUESSEL_RX = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Die Ziele fuer `kennel_lauf` aus der Auskunft des Servers: nur Kennel-IDs in Form (SHELL_KENNEL_ID_RX), ohne Doppelte, hoechstens
 * SHELL_LAUF_ZIELE_MAX; Ungueltiges faellt weg. Ohne angemeldetes `kennel_lauf` keine.
 */
export function laufZieleAus(faehigkeiten: readonly ShellFaehigkeit[], roh: readonly unknown[] | undefined): string[] {
    if (!faehigkeiten.includes('kennel_lauf') || !Array.isArray(roh)) return [];
    const ziele = roh.filter((z): z is string => typeof z === 'string' && SHELL_KENNEL_ID_RX.test(z));
    return [...new Set(ziele)].slice(0, SHELL_LAUF_ZIELE_MAX);
}

/** Nur bekannte Namen, ohne Doppelte, in fester Reihenfolge. */
export function filtereFaehigkeiten(roh: readonly unknown[]): ShellFaehigkeit[] {
    return SHELL_FAEHIGKEITEN.filter((f) => roh.includes(f));
}

/** Permissions-Policy-Funktionen je Faehigkeit; was der Kennel nicht angemeldet hat, steht auf `()` (aus). */
const POLICY: Readonly<Record<ShellFaehigkeit, readonly string[]>> = {
    microphone: ['microphone'],
    camera: ['camera'],
    screen: ['display-capture'],
    datei: [],
    zwischenablage: ['clipboard-read', 'clipboard-write'],
    benachrichtigung: [],
    wachhalten: ['screen-wake-lock'],
    vollbild: ['fullscreen'],
    standort: ['geolocation'],
    'token:gemini': [],
    bewertbar: [],
    anmeldung: [],
    kennel_lauf: [],
    standort_verfolgen: ['geolocation', 'screen-wake-lock'],
};
const ALLE_POLICY = [...new Set(Object.values(POLICY).flat())];
/** Weitere maechtige Browser-Funktionen: die Shell-Seite braucht keine, also fest aus (leere Liste), nie angemeldet. */
const IMMER_AUS = [
    'payment',
    'usb',
    'serial',
    'hid',
    'bluetooth',
    'midi',
    'publickey-credentials-get',
    'publickey-credentials-create',
    'xr-spatial-tracking',
    'idle-detection',
    'local-fonts',
    'window-management',
];

/** Der Wert des Kopfes `Permissions-Policy`: angemeldet = `(self)`, sonst `()`. */
export function permissionsPolicy(faehigkeiten: readonly ShellFaehigkeit[]): string {
    const an = new Set(faehigkeiten.flatMap((f) => POLICY[f]));
    return [...ALLE_POLICY.map((name) => `${name}=${an.has(name) ? '(self)' : '()'}`), ...IMMER_AUS.map((name) => `${name}=()`)].join(', ');
}
