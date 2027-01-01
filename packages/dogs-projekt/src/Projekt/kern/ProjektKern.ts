// ProjektKern — setzt die Teile zusammen: Ablage im Speicher des Plugins, Dienst, Melder. Ein Server, der Speicher oder
// Kennel-Auskunft nicht gibt (zu alt, oder die Config vergibt das Recht `kennels` nicht), hat keine Projekte.
import { PluginProjektStore } from '../ablage/PluginProjektStore';
import { ProjektUmzug } from '../ablage/ProjektUmzug';
import type { ProjektPluginHost } from '../typen';
import { ProjektDienst } from './ProjektDienst';
import { ProjektLauscherLauf } from './ProjektLauscherLauf';
import { ProjektMelder } from './ProjektMelder';

export class ProjektKern {
    private constructor(
        readonly dienst: ProjektDienst,
        private readonly melder: ProjektMelder,
        private readonly umzug: ProjektUmzug,
    ) {}

    static ausHost(host: ProjektPluginHost): ProjektKern | null {
        const speicher = host.transaktionsSpeicher?.();
        const kennels = host.kennels;
        if (!speicher || !kennels) return null;
        const uhr = (): number => host.now?.() ?? Date.now();
        const umzug = new ProjektUmzug(speicher, new PluginProjektStore(speicher, uhr), host.altbestand, (stufe, text) =>
            host.log(stufe, text),
        );
        const store = umzug.hinterUmzug();
        const lauscher = new ProjektLauscherLauf({ store, kennels });
        const melder = new ProjektMelder({
            store,
            pruefe: (zugang) => lauscher.pruefe(zugang),
            laufe: (zugang, ausfuehrender, body, signal) => lauscher.laufe(zugang, ausfuehrender, body, signal),
        });
        const dienst = new ProjektDienst({
            store,
            kennels,
            uhr,
            beiAenderung: (pid) => melder.angestossen(pid),
            vergiss: (lineageId) => kennels.vergissErgebnisse(lineageId),
            lauscherPruefe: (zugang) => lauscher.pruefe(zugang),
        });
        return new ProjektKern(dienst, melder, umzug);
    }

    /** Nach dem Start des Servers: umziehen, dann melden, was vor dem Neustart liegen blieb. */
    async start(): Promise<void> {
        await this.umzug.bereit();
        void this.melder.startRunde();
    }

    schliesse(): Promise<void> {
        return this.melder.schliesse();
    }
}
