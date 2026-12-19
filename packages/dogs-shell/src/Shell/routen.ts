/**
 * =========================================================================
 *  ROUTEN — Shell des Kennel-Prototyps
 * =========================================================================
 *
 *   POST /intern/seite/:kennelId   NUR fuer den Server (kein HTTP-Pfad): die Shell-Seite um das HTML, das der Lauf von /k/<id>
 *                                  geliefert hat (Body { srcdoc, marke, protokoll }); der Server ruft sie, wenn der Lauf HTML liefert
 *                                  und der Kennel Faehigkeiten angemeldet hat. Antwort mit Seite: `json: { protokoll }`.
 *   GET /skript                    JavaScript der Seite (unter /api/shell/skript)
 *   GET /stil                      CSS der Seite (unter /api/shell/stil)
 *   POST /pruefe                   Vor jedem Start ohne Karte (unter /api/shell/pruefe), Body { kennel, faehigkeit, konto?, erlaubnis?,
 *                                  ohneKarte }: 200 { ok: true }, 409 { fehler: 'konto_gewechselt' | 'karte_noetig' }. Der Server
 *                                  rechnet frisch (host.shellStartPruefen); fehlt die Methode oder wirft sie, gilt ohne Karte nie.
 *   POST /lauf                     Faehigkeit `kennel_lauf` (unter /api/shell/lauf, `anmeldung: 'pflicht'`, `nurSitzung`): Body
 *                                  { kennel, ziel, query?, body? }. kennel und ziel nach SHELL_KENNEL_ID_RX, query flach (hoechstens
 *                                  20 Schluessel, Werte Strings bis 500 Zeichen), body JSON bis 8 KB (serialisiert, UTF-8). Der Host
 *                                  (`host.shellLauf`) prueft Shell-Kennel, Ziel und Rechte und laesst das Ziel laufen; seine Antwort
 *                                  (Status, JSON) geht unveraendert zurueck, hoechstens 64 KB. Ohne Host-Methode 404 nicht_verfuegbar.
 *
 * Anmeldung `frei` (ausser /lauf): die Seite haengt nur an dem, was der Server liefert; die Rechte am Kennel hat der Server schon beim Lauf
 * geprueft. Ist der Kennel fuer den Besucher nicht ausfuehrbar (keine Auskunft) oder hat er keine Faehigkeit angemeldet, gibt es
 * keine Seite (404) — der Server antwortet dann wie ohne Shell.
 *
 * Protokoll-Handschlag (SHELL_PROTOKOLL): Server und Plugin muessen zusammenpassen (Bindung per `shell:geladen`, Links per
 * `<base target=_top>`, Konto-Marke). Ein neues Plugin an einem alten Server erkennt das Plugin am fehlenden `body.protokoll` und gibt
 * keine Seite (404 `protokoll`); einen neuen Server mit altem Plugin erkennt der Server am fehlenden `json.protokoll` der Antwort. In
 * beiden Faellen kommt der Kennel roh mit Sandbox, nie eine Shell, die nur halb funktioniert.
 */

import {
    filtereFaehigkeiten,
    permissionsPolicy,
    SHELL_KENNEL_ID_RX,
    SHELL_LAUF_ANTWORT_MAX,
    SHELL_LAUF_BODY_MAX,
    SHELL_LAUF_QUERY_MAX,
    SHELL_LAUF_SCHLUESSEL_RX,
    SHELL_LAUF_WERT_MAX,
} from './faehigkeiten';
import { kopfAusKennel } from './kopf';
import { SHELL_ERLAUBNIS_RX, SHELL_MARKE_RX, SHELL_SKRIPT, SHELL_STIL, shellHtml, type ShellKennelInfo } from './shellSeite';
import {
    SHELL_PROTOKOLL,
    type ShellLaufAnfrage,
    type ShellPluginAntwort,
    type ShellPluginHost,
    type ShellPluginRoute,
    type ShellStartPruefung,
    type ShellStartUrteil,
} from './typen';

const NO_STORE = { 'cache-control': 'no-store' } as const;

const utf8Laenge = (text: string): number => new TextEncoder().encode(text).length;

function fehler(status: number, code: string): ShellPluginAntwort {
    return { status, json: { fehler: code }, kopf: NO_STORE };
}

function seite(
    art: 'html' | 'javascript' | 'css',
    inhalt: string,
    kopf: Record<string, string> = {},
    kennelInhalt = false,
): ShellPluginAntwort {
    return {
        status: 200,
        // Nur die Shell-Seite nennt ihr Protokoll; Skript und Stil tragen keine Antwort-Daten.
        json: kennelInhalt ? { protokoll: SHELL_PROTOKOLL } : null,
        kopf: { ...NO_STORE, ...kopf },
        seite: { art, inhalt, ...(kennelInhalt ? { kennelInhalt: true } : {}) },
    };
}

export class ShellRouten {
    constructor(private readonly host: ShellPluginHost) {}

    liste(): ShellPluginRoute[] {
        return [
            // Interne Seiten: der Server liefert sie unter /k/<id> selbst aus (nie als HTTP-Route unter /api/shell).
            {
                methode: 'POST',
                pfad: '/intern/seite/:kennelId',
                anmeldung: 'frei',
                behandle: (a) => this.shell(a.params.kennelId ?? '', a.nutzerId, a.body),
            },
            { methode: 'GET', pfad: '/skript', anmeldung: 'frei', behandle: async () => seite('javascript', SHELL_SKRIPT) },
            { methode: 'GET', pfad: '/stil', anmeldung: 'frei', behandle: async () => seite('css', SHELL_STIL) },
            { methode: 'POST', pfad: '/pruefe', anmeldung: 'frei', behandle: (a) => this.pruefe(a.nutzerId, a.body) },
            // kennel_lauf: nur mit Sitzung und vom eigenen Origin (der sandboxed Rahmen mit Origin null kommt hier nie an).
            { methode: 'POST', pfad: '/lauf', anmeldung: 'pflicht', nurSitzung: true, behandle: (a) => this.lauf(a.nutzerId, a.body) },
        ];
    }

    /**
     * Die Anfrage eines Laufs in Form, oder der Fehler-Code. Die Query nur flach mit String-Werten, der Body als JSON bis
     * SHELL_LAUF_BODY_MAX; was fehlt, fehlt auch in der Anfrage an den Host (kein leerer Body: der Server leitet `anfrageBody` ab).
     */
    static laufAnfrageAus(
        body: Record<string, unknown>,
    ): { kennel: string; anfrage: ShellLaufAnfrage } | { fehler: string; status: number } {
        const { kennel, ziel, query } = body;
        if (typeof kennel !== 'string' || !SHELL_KENNEL_ID_RX.test(kennel)) return { fehler: 'kennel_ungueltig', status: 400 };
        if (typeof ziel !== 'string' || !SHELL_KENNEL_ID_RX.test(ziel)) return { fehler: 'ziel_ungueltig', status: 400 };
        let flach: Record<string, string> | undefined;
        if (query !== undefined && query !== null) {
            if (typeof query !== 'object' || Array.isArray(query)) return { fehler: 'query_ungueltig', status: 400 };
            const paare = Object.entries(query as Record<string, unknown>);
            const gueltig = paare.every(
                ([k, v]) => SHELL_LAUF_SCHLUESSEL_RX.test(k) && typeof v === 'string' && v.length <= SHELL_LAUF_WERT_MAX,
            );
            if (paare.length > SHELL_LAUF_QUERY_MAX || !gueltig) return { fehler: 'query_ungueltig', status: 400 };
            flach = Object.fromEntries(paare as [string, string][]);
        }
        const mitBody = body.body !== undefined;
        if (mitBody && utf8Laenge(JSON.stringify(body.body)) > SHELL_LAUF_BODY_MAX) return { fehler: 'body_zu_gross', status: 413 };
        return { kennel, anfrage: { ziel, ...(flach ? { query: flach } : {}), ...(mitBody ? { body: body.body } : {}) } };
    }

    private async lauf(nutzerId: string | null, body: unknown): Promise<ShellPluginAntwort> {
        if (!this.host.shellLauf) return fehler(404, 'nicht_verfuegbar');
        // Der Server laesst ohne Sitzung niemanden herein (`pflicht`); das Plugin prueft trotzdem selbst.
        if (!nutzerId) return fehler(401, 'anmeldung_noetig');
        if (!body || typeof body !== 'object' || Array.isArray(body)) return fehler(400, 'body_ungueltig');
        const form = ShellRouten.laufAnfrageAus(body as Record<string, unknown>);
        if ('fehler' in form) return fehler(form.status, form.fehler);
        let status: number;
        let json: unknown;
        try {
            ({ status, json } = await this.host.shellLauf(form.kennel, nutzerId, form.anfrage));
        } catch {
            return fehler(502, 'lauf_fehler');
        }
        if (!Number.isInteger(status) || status < 200 || status > 599) return fehler(502, 'lauf_fehler');
        let laenge: number;
        try {
            laenge = utf8Laenge(JSON.stringify(json) ?? 'null');
        } catch {
            return fehler(502, 'lauf_fehler');
        }
        if (laenge > SHELL_LAUF_ANTWORT_MAX) return fehler(502, 'zu_gross');
        return { status, json: json === undefined ? null : json, kopf: NO_STORE };
    }

    /** Konto-Marke und Erlaubnis-Schluessel nur in ihrer Form; alles andere fehlt (und deckt damit keinen Start ohne Karte). */
    static pruefungAus(body: Record<string, unknown>, faehigkeit: string): ShellStartPruefung {
        const form = (wert: unknown): string | undefined => (typeof wert === 'string' && SHELL_ERLAUBNIS_RX.test(wert) ? wert : undefined);
        const konto = form(body.konto);
        const erlaubnis = form(body.erlaubnis);
        return {
            ...(konto ? { konto } : {}),
            ...(erlaubnis ? { erlaubnis } : {}),
            ohneKarte: body.ohneKarte === true,
            faehigkeit,
        };
    }

    private async pruefe(nutzerId: string | null, body: unknown): Promise<ShellPluginAntwort> {
        const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
        const kennel = b.kennel;
        if (typeof kennel !== 'string' || !SHELL_KENNEL_ID_RX.test(kennel))
            return { status: 400, json: { fehler: 'kennel_ungueltig' }, kopf: NO_STORE };
        const faehigkeit = typeof b.faehigkeit === 'string' ? filtereFaehigkeiten([b.faehigkeit])[0] : undefined;
        if (!faehigkeit) return { status: 400, json: { fehler: 'faehigkeit_ungueltig' }, kopf: NO_STORE };
        const pruefung = ShellRouten.pruefungAus(b, faehigkeit);
        let urteil: ShellStartUrteil = 'karte_noetig';
        try {
            if (this.host.shellStartPruefen) urteil = await this.host.shellStartPruefen(kennel, nutzerId, pruefung);
            else if (!pruefung.ohneKarte) urteil = 'ok';
        } catch {
            urteil = 'karte_noetig';
        }
        if (urteil === 'ok') return { status: 200, json: { ok: true }, kopf: NO_STORE };
        return { status: 409, json: { fehler: urteil === 'konto_gewechselt' ? 'konto_gewechselt' : 'karte_noetig' }, kopf: NO_STORE };
    }

    private async shell(kennelId: string, nutzerId: string | null, body: unknown): Promise<ShellPluginAntwort> {
        if (!SHELL_KENNEL_ID_RX.test(kennelId)) return { status: 400, json: { fehler: 'kennel_ungueltig' }, kopf: NO_STORE };
        const srcdoc = body && typeof body === 'object' ? (body as { srcdoc?: unknown }).srcdoc : undefined;
        if (typeof srcdoc !== 'string') return { status: 400, json: { fehler: 'srcdoc_fehlt' }, kopf: NO_STORE };
        const marke = (body as { marke?: unknown }).marke;
        if (typeof marke !== 'string' || !SHELL_MARKE_RX.test(marke))
            return { status: 400, json: { fehler: 'marke_fehlt' }, kopf: NO_STORE };
        // Anderer Stand des Servers (alter Server ohne Feld): keine Seite, der Server liefert den Kennel roh mit Sandbox.
        if ((body as { protokoll?: unknown }).protokoll !== SHELL_PROTOKOLL)
            return { status: 404, json: { fehler: 'protokoll' }, kopf: NO_STORE };
        let info: ShellKennelInfo | null = null;
        try {
            info = (await this.host.shellKennel?.(kennelId, nutzerId)) ?? null;
        } catch {
            info = null;
        }
        // Unbekannt, fuer den Besucher nicht ausfuehrbar oder ohne Faehigkeiten: keine Seite — der Server antwortet dann wie ohne Shell.
        const faehigkeiten = filtereFaehigkeiten(info?.faehigkeiten ?? []);
        if (!info || faehigkeiten.length === 0) return { status: 404, json: { fehler: 'keine_shell' }, kopf: NO_STORE };
        return seite(
            'html',
            shellHtml({ ...info, faehigkeiten }, srcdoc, marke, kopfAusKennel(srcdoc)),
            { 'permissions-policy': permissionsPolicy(faehigkeiten) },
            true,
        );
    }
}
