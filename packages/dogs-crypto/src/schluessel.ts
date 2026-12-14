/**
 * =========================================================================
 *  SCHLUESSEL — der Vertrag aus core 0.3.6, hier strukturell nachgebildet
 * =========================================================================
 *
 * core 0.3.6 bringt `static anmeldung` mit `art: 'apiKey'` und `kontext.schluessel(alias)`. Die Pakete dieses Repos
 * bauen und testen gemeinsam gegen genau einen core (noch 0.3.0, Test „genau ein core“); deshalb stehen die Typen
 * hier als Struktur-Kopie (gleicher Inhalt in jedem Paket, das einen Schluessel braucht). core prueft zur Laufzeit
 * nur die Form, nicht die Herkunft der Typen. Laeuft das Paket unter core < 0.3.6, fehlt `kontext.schluessel` (oder
 * der ganze Kontext) und der Dog antwortet `kein_kontext`. Der Dog sieht nie den Klartext: `fetch` ersetzt den
 * Platzhalter `{{key:<alias>}}` in URL, Kopfzeilen-Werten und Rumpf serverseitig.
 */

/** Ein API-Schluessel, den der Dog je Lauf braucht (`static anmeldung`). */
export interface ApiKeyAnmeldung {
    readonly art: 'apiKey';
    readonly alias: string;
    readonly domains: readonly string[];
    readonly wozu: string;
}

/** Wie `SchluesselAnfrage` in core. */
export interface SchluesselAnfrage {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly signal?: AbortSignal;
}

export type SchluesselHerkunft = 'eigener' | 'besitzer';

/** Wie `ISchluessel` in core: nur `fetch` und ein Fingerabdruck, nie der Wert. */
export interface Schluessel {
    readonly art: 'apiKey';
    readonly alias: string;
    readonly herkunft: SchluesselHerkunft;
    /** Kurzer Hex-Fingerabdruck des Werts — fuer Cache-Schluessel, nie der Wert selbst. */
    readonly fingerabdruck: string;
    fetch(url: string, init?: SchluesselAnfrage): Promise<Response>;
}

/** Der Teil von `IBaseDogLaufKontext`, den dieses Paket braucht. */
export interface SchluesselLaufKontext {
    readonly nutzerId: string | null;
    readonly anonym: boolean;
    schluessel?(alias: string): Promise<Schluessel | null>;
}

/** Der Platzhalter, den der Server durch den Schluessel ersetzt. */
export function schluesselPlatzhalter(alias: string): string {
    return `{{key:${alias}}}`;
}

export class SchluesselFehlt extends Error {
    readonly code: 'schluessel_fehlt' | 'kein_kontext';
    readonly alias: string;

    constructor(code: 'schluessel_fehlt' | 'kein_kontext', alias: string, message: string) {
        super(message);
        this.name = 'SchluesselFehlt';
        this.code = code;
        this.alias = alias;
    }
}

/** Die Meldung, wenn der Nutzer keinen Schluessel hinterlegt hat. */
export function schluesselFehltMeldung(dog: string, anmeldung: ApiKeyAnmeldung): string {
    const { alias, wozu, domains } = anmeldung;
    return (
        `schluessel_fehlt:${alias} — ${dog} needs an API key "${alias}" (${wozu}) for ${domains.join(', ')}. ` +
        `Add your own under Keys & connections (/account?tab=keys) or with the MCP tool set_key ` +
        `(alias "${alias}", allowedDomains ${JSON.stringify(domains)}). ` +
        `A kennel owner can also share a key for visitors of his own kennels.`
    );
}

/** Holt den Schluessel aus dem Lauf-Kontext oder scheitert mit einer klaren Meldung. */
export async function holeSchluessel(
    kontext: SchluesselLaufKontext | undefined,
    dog: string,
    anmeldung: ApiKeyAnmeldung,
): Promise<Schluessel> {
    if (!kontext || typeof kontext.schluessel !== 'function') {
        throw new SchluesselFehlt(
            'kein_kontext',
            anmeldung.alias,
            `${dog}: this server gives base dogs no API keys (core < 0.3.6). Update the SlopDogs server.`,
        );
    }
    const schluessel = await kontext.schluessel(anmeldung.alias);
    if (!schluessel) {
        throw new SchluesselFehlt('schluessel_fehlt', anmeldung.alias, schluesselFehltMeldung(dog, anmeldung));
    }
    return schluessel;
}
