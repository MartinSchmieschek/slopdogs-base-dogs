/**
 * =========================================================================
 *  ANFRAGE — Body und Query eines Laufs, bereinigt, bevor der Server sie sieht
 * =========================================================================
 *
 * Nur bekannte Felder je Operation (Tabelle unten), Laengen gekappt, Zahlen ganz und > 0, Aufzaehlungen nur mit
 * bekanntem Wert. `pid` und `projekt` aus Body oder Query verschwinden: das Projekt kommt nie vom Aufrufer, nur aus der
 * Bindung des Kennels. Der Server prueft danach alles noch einmal (Rolle, Uebergang, Version); diese Klasse ist nur die
 * erste Reinigung und entscheidet nichts ueber Rechte.
 *
 * Eine Operation, die es nicht gibt, bleibt als `{ op: 'unbekannt' }` stehen: der Server meldet dafuer `ungueltig`.
 * Ein `op` nur in der Query (kein `op` im Body) wird nie weitergereicht: `opNurInQuery` erkennt den Schreibversuch ohne Body,
 * der Dog antwortet dann `kein_anfrage_body` statt still eine Ansicht zu liefern.
 */

/** Die Operationen mit Body (wie `PROJEKT_OPS` in core, ohne die Ansicht). */
const FELDER_JE_OP: Readonly<Record<string, readonly string[]>> = {
    anlegen: ['art', 'titel', 'kurz', 'text', 'eltern'],
    aendern: ['knoten', 'ver', 'titel', 'kurz', 'text'],
    vorlegen: ['knoten', 'ver'],
    antworten: ['knoten', 'ver', 'text', 'kurz'],
    verwerfen: ['knoten', 'ver'],
    erledigen: ['knoten', 'ver'],
    einwerfen: ['titel', 'kurz', 'text'],
    eingang_uebernehmen: ['knoten', 'ver', 'als', 'eltern'],
    freigeben: ['knoten', 'ver', 'stufe', 'worker'],
    pruefen: ['knoten', 'ver', 'ergebnis', 'fragen', 'befund', 'stufe'],
    uebernehmen: ['knoten', 'ver'],
    fertig: ['knoten', 'ver', 'ergebnis', 'fragen', 'befund', 'versionen'],
    abnehmen: ['knoten', 'ver', 'kurz'],
    zurueckweisen: ['knoten', 'ver', 'kurz', 'text'],
    zuruecksetzen: ['knoten'],
};

/** Felder der Ansichten (ohne `op`); `am` gehoert mit `vor` zur Fortsetzung von `wartet`. */
const FELDER_ANSICHT: readonly string[] = ['ansicht', 'auf', 'knoten', 'tiefe', 'ab', 'vor', 'am', 'n'];

const GRENZE_TITEL = 120;
const GRENZE_KURZ = 280;
const GRENZE_TEXT = 20000;
const GRENZE_KENNUNG = 100;
const GRENZE_FRAGEN = 10;
const GRENZE_VERSIONEN = 10;
/** Mehr Namen als der Server vergleicht (6): einer darueber reicht, damit er ablehnt statt still zu kuerzen. */
const GRENZE_WORKER = 7;

const GRENZE_JE_TEXTFELD: Readonly<Record<string, number>> = {
    titel: GRENZE_TITEL,
    kurz: GRENZE_KURZ,
    text: GRENZE_TEXT,
    befund: GRENZE_TEXT,
};

const ZAHLENFELDER: ReadonlySet<string> = new Set(['knoten', 'ver', 'eltern', 'ab', 'vor', 'am', 'n', 'tiefe', 'stufe']);

const WERTE_JE_FELD: Readonly<Record<string, readonly string[]>> = {
    art: ['bereich', 'aufgabe', 'frage', 'entscheidung', 'eingang'],
    als: ['frage', 'aufgabe'],
    ergebnis: ['bereit', 'fragen', 'erledigt', 'gescheitert'],
    ansicht: ['ueberblick', 'wartet', 'knoten', 'detail', 'verlauf', 'vergleich', 'worker'],
    auf: ['mensch', 'worker'],
};

type Roh = Readonly<Record<string, unknown>>;

export class ProjektAnfrage {
    /**
     * Die bereinigte Anfrage. `body` = was der Lauf als Body bekam (beliebig), `query` = rohe Query-Werte (null, wenn
     * es sie nicht gibt). Ohne `op` im Body ist es eine Ansicht: ihre Felder kommen aus dem Body, ersatzweise aus der Query.
     */
    static bereinige(body: unknown, query?: (name: string) => string | null): Record<string, unknown> {
        const roh: Roh = istObjekt(body) ? body : {};
        const op = roh.op;
        if (op === undefined || op === null) return ProjektAnfrage.ansicht(roh, query);
        if (typeof op !== 'string' || !Object.hasOwn(FELDER_JE_OP, op)) return { op: 'unbekannt' };
        return { op, ...ProjektAnfrage.felder(roh, FELDER_JE_OP[op]) };
    }

    /**
     * Ein Schreibversuch ohne Body: `op` steht nur in der Query (GET /k/…?op=…, MCP `query`), der Body hat keins. Der Dog
     * reicht ihn nie weiter — ein `op` aus der Query wird nie ausgefuehrt.
     */
    static opNurInQuery(body: unknown, query?: (name: string) => string | null): boolean {
        const roh: Roh = istObjekt(body) ? body : {};
        if (roh.op !== undefined && roh.op !== null) return false;
        const op = query?.('op');
        return typeof op === 'string' && op.trim().length > 0;
    }

    private static ansicht(roh: Roh, query?: (name: string) => string | null): Record<string, unknown> {
        const quelle: Record<string, unknown> = {};
        for (const name of FELDER_ANSICHT) {
            const wert = roh[name] !== undefined ? roh[name] : (query?.(name) ?? undefined);
            if (wert !== undefined && wert !== null) quelle[name] = wert;
        }
        return ProjektAnfrage.felder(quelle, FELDER_ANSICHT);
    }

    private static felder(roh: Roh, erlaubt: readonly string[]): Record<string, unknown> {
        const aus: Record<string, unknown> = {};
        for (const name of erlaubt) {
            const wert = ProjektAnfrage.feld(name, roh[name]);
            if (wert !== undefined) aus[name] = wert;
        }
        return aus;
    }

    private static feld(name: string, wert: unknown): unknown {
        if (ZAHLENFELDER.has(name)) return ganzeZahl(wert);
        if (name in WERTE_JE_FELD) return typeof wert === 'string' && WERTE_JE_FELD[name].includes(wert) ? wert : undefined;
        if (name === 'fragen') return ProjektAnfrage.fragen(wert);
        if (name === 'versionen') return ProjektAnfrage.versionen(wert);
        if (name === 'worker') return ProjektAnfrage.worker(wert);
        return kappe(wert, GRENZE_JE_TEXTFELD[name]);
    }

    private static fragen(wert: unknown): unknown {
        if (!Array.isArray(wert)) return undefined;
        const fragen: Record<string, string>[] = [];
        for (const eintrag of wert.slice(0, GRENZE_FRAGEN)) {
            if (!istObjekt(eintrag)) continue;
            const frage: Record<string, string> = {};
            for (const name of ['titel', 'kurz', 'text']) {
                const text = kappe(eintrag[name], GRENZE_JE_TEXTFELD[name]);
                if (text !== undefined) frage[name] = text;
            }
            fragen.push(frage);
        }
        return fragen;
    }

    /** Namen von Workern. Unbrauchbares wird leer statt weggelassen: der Server lehnt ab, sonst gaelte die Freigabe fuer alle. */
    private static worker(wert: unknown): unknown {
        if (wert === undefined || wert === null) return undefined;
        const liste: readonly unknown[] = Array.isArray(wert) ? wert : [wert];
        return liste.every((n) => typeof n === 'string') ? liste.slice(0, GRENZE_WORKER).map((n) => kappe(n, GRENZE_KENNUNG)) : [];
    }

    private static versionen(wert: unknown): unknown {
        if (!Array.isArray(wert)) return undefined;
        const versionen: Record<string, string>[] = [];
        for (const eintrag of wert.slice(0, GRENZE_VERSIONEN)) {
            if (!istObjekt(eintrag)) continue;
            const eintragKopie: Record<string, string> = {};
            for (const name of ['lineageId', 'versionId']) {
                const text = kappe(eintrag[name], GRENZE_KENNUNG);
                if (text !== undefined) eintragKopie[name] = text;
            }
            versionen.push(eintragKopie);
        }
        return versionen;
    }
}

function istObjekt(wert: unknown): wert is Roh {
    return typeof wert === 'object' && wert !== null && !Array.isArray(wert);
}

/** Ein Text, auf `grenze` gekappt; kein Text = Feld faellt weg. */
function kappe(wert: unknown, grenze: number): string | undefined {
    return typeof wert === 'string' ? wert.slice(0, grenze) : undefined;
}

/** Ganze Zahl > 0 (auch als Ziffernfolge aus der Query); sonst faellt das Feld weg. */
function ganzeZahl(wert: unknown): number | undefined {
    const zahl = typeof wert === 'string' && /^\d{1,15}$/.test(wert.trim()) ? Number(wert.trim()) : wert;
    return typeof zahl === 'number' && Number.isSafeInteger(zahl) && zahl > 0 ? zahl : undefined;
}
