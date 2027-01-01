// ProjektLauscherLauf — der Lauf eines Lauscher-Kennels fuer den Melder. Der Melder (ProjektMelder) entscheidet, WANN gemeldet
// wird; diese Klasse prueft, OB und als WER, und laesst den Kennel ueber den Server laufen.
//
// `pruefe` (vor jedem Lauf frisch, nichts gemerkt):
//   1. Das Projekt gibt es, die Bindung ist eine Lauscher-Bindung und lebt (ProjektRollen.lebt).
//   2. Der Kennel ist nicht eingefroren.
//   3. Der Ausfuehrende ist immer der Besitzer des Lauscher-Kennels, und er selbst hat ihn gebunden.
//   4. Der Binder hat im Projekt heute noch mindestens `leser`.
//   5. Der Server laesst den Kennel als seinen Besitzer laufen (`pruefeEigenlauf`: keine Editoren, eigene bestaetigte Hand).
// `laufe`: der Server prueft Punkt 5 noch einmal am selben Stand, den er laufen laesst, und stellt den Lauf an wie jeden anderen.
import type { IProjektStore, ProjektZugangZeile } from '../ablage/IProjektStore';
import type { IPluginKennels } from '../host';
import type { ProjektMelderLaufErgebnis, ProjektMelderPruefung, ProjektMeldung } from './ProjektMelder';
import { ProjektRollen, type ProjektKennelAuskunft } from './ProjektRollen';
import { ProjektRang } from './projektTypen';

export interface ProjektLauscherLaufOptionen {
    readonly store: Pick<IProjektStore, 'kopf' | 'zugaenge'>;
    readonly kennels: ProjektKennelAuskunft & Pick<IPluginKennels, 'pruefeEigenlauf' | 'laufeAlsBesitzer'>;
}

export class ProjektLauscherLauf {
    constructor(private readonly optionen: ProjektLauscherLaufOptionen) {}

    /** Darf der Lauscher-Kennel dieser Bindung jetzt laufen, und als wer? (siehe Kopf) */
    async pruefe(zugang: ProjektZugangZeile): Promise<ProjektMelderPruefung> {
        if (zugang.art !== 'lauscher') return ProjektLauscherLauf.nein('keine_lauscher_bindung');
        const projekt = await this.optionen.store.kopf(zugang.pid);
        if (!projekt) return ProjektLauscherLauf.nein('kein_projekt');
        const rollen = new ProjektRollen(this.optionen.kennels, projekt.besitzerId, await this.optionen.store.zugaenge(zugang.pid));
        const stand = await rollen.lebt(zugang);
        if (!stand.lebt) return ProjektLauscherLauf.nein(`bindung_tot:${stand.grund}`);
        if (stand.kennel.eingefroren) return ProjektLauscherLauf.nein('eingefroren');
        const besitzer = ProjektLauscherLauf.echterNutzer(stand.kennel.besitzerId);
        if (!besitzer) return ProjektLauscherLauf.nein('ohne_besitzer');
        // Der Lauf traegt die Identitaet des Kennel-Besitzers (Schluessel, Verbindungen). Ausloesen darf das nur eine Bindung,
        // die er selbst gesetzt hat — ein Editor, der den fremden Kennel als Lauscher bindet, startet keine Laeufe als dieser.
        if (zugang.gebundenVon !== besitzer) return ProjektLauscherLauf.nein('binder_nicht_besitzer');
        if (!ProjektRang.mindestens(await rollen.projektRolle(zugang.gebundenVon), 'leser')) {
            return ProjektLauscherLauf.nein('binder_ohne_rolle');
        }
        const eigen = await this.optionen.kennels.pruefeEigenlauf(zugang.kennelId, besitzer);
        return eigen.ok ? { ok: true, ausfuehrender: besitzer } : eigen;
    }

    /** Der Lauf als `ausfuehrender` (Besitzer laut `pruefe`) mit der Meldung als Body; wirft nie. */
    async laufe(
        zugang: ProjektZugangZeile,
        ausfuehrender: string,
        body: ProjektMeldung,
        signal: AbortSignal,
    ): Promise<ProjektMelderLaufErgebnis> {
        if (zugang.art !== 'lauscher') return { ok: false, grund: 'keine_lauscher_bindung' };
        const nutzerId = ProjektLauscherLauf.echterNutzer(ausfuehrender);
        if (!nutzerId) return { ok: false, grund: 'ohne_besitzer' };
        return this.optionen.kennels.laufeAlsBesitzer(zugang.kennelId, nutzerId, { body, vorgabe: zugang.pid, signal });
    }

    private static nein(grund: string): ProjektMelderPruefung {
        return { ok: false, grund };
    }

    /** Eine echte Nutzer-ID (keine Dog-Identitaet, keine leere), sonst null. */
    private static echterNutzer(id: unknown): string | null {
        return typeof id === 'string' && id.length > 0 && !id.includes(':') ? id : null;
    }
}
