/**
 * =========================================================================
 *  ROUTEN — Shell des Kennel-Prototyps
 * =========================================================================
 *
 *   POST /intern/seite/:kennelId   NUR fuer den Server (kein HTTP-Pfad): die Shell-Seite um das HTML, das der Lauf von /k/<id>
 *                                  geliefert hat (Body { srcdoc, marke }); der Server ruft sie, wenn der Lauf HTML liefert und der
 *                                  Kennel Faehigkeiten angemeldet hat
 *   GET /skript                    JavaScript der Seite (unter /api/shell/skript)
 *   GET /stil                      CSS der Seite (unter /api/shell/stil)
 *
 * Anmeldung `frei`: die Seite haengt nur an dem, was der Server liefert; die Rechte am Kennel hat der Server schon beim Lauf
 * geprueft. Hat der Kennel (inzwischen) nichts angemeldet oder ist er fuer den Besucher nicht ausfuehrbar, gibt es keine Seite
 * (404) — der Server antwortet dann wie ohne Shell.
 */

import { filtereFaehigkeiten, permissionsPolicy, SHELL_KENNEL_ID_RX } from './faehigkeiten';
import { SHELL_MARKE_RX, SHELL_SKRIPT, SHELL_STIL, shellHtml, type ShellKennelInfo } from './shellSeite';
import type { ShellPluginAntwort, ShellPluginHost, ShellPluginRoute } from './typen';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function seite(
    art: 'html' | 'javascript' | 'css',
    inhalt: string,
    kopf: Record<string, string> = {},
    kennelInhalt = false,
): ShellPluginAntwort {
    return {
        status: 200,
        json: null,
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
        ];
    }

    private async shell(kennelId: string, nutzerId: string | null, body: unknown): Promise<ShellPluginAntwort> {
        if (!SHELL_KENNEL_ID_RX.test(kennelId)) return { status: 400, json: { fehler: 'kennel_ungueltig' }, kopf: NO_STORE };
        const srcdoc = body && typeof body === 'object' ? (body as { srcdoc?: unknown }).srcdoc : undefined;
        if (typeof srcdoc !== 'string') return { status: 400, json: { fehler: 'srcdoc_fehlt' }, kopf: NO_STORE };
        const marke = (body as { marke?: unknown }).marke;
        if (typeof marke !== 'string' || !SHELL_MARKE_RX.test(marke))
            return { status: 400, json: { fehler: 'marke_fehlt' }, kopf: NO_STORE };
        let info: ShellKennelInfo | null = null;
        try {
            info = (await this.host.shellKennel?.(kennelId, nutzerId)) ?? null;
        } catch {
            info = null;
        }
        const faehigkeiten = info ? filtereFaehigkeiten(info.faehigkeiten) : [];
        // Keine Shell noetig (oder nicht ausfuehrbar): keine Seite — der Server antwortet dann wie ohne Shell.
        if (!info || faehigkeiten.length === 0) return { status: 404, json: { fehler: 'keine_shell' }, kopf: NO_STORE };
        return seite(
            'html',
            shellHtml({ ...info, faehigkeiten }, srcdoc, marke),
            { 'permissions-policy': permissionsPolicy(faehigkeiten) },
            true,
        );
    }
}
