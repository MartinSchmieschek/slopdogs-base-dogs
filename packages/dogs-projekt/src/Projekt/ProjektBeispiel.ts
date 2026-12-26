/**
 * =========================================================================
 *  PROJEKT BEISPIEL — so sieht ein Projekt aus, ohne eines anzulegen
 * =========================================================================
 *
 * Lead des System-Kennels `projekt-beispiel`, den das Plugin `projekt` mitbringt: der Server legt ihn beim Start an, sobald
 * `ProjektDog` und dieser Dog in der Config stehen. Feste Beispieldaten, kein Projekt dahinter: der Dog liest und schreibt
 * nichts, ruft kein Netz und braucht weder Anmeldung noch Bindung. Den Text der Ansichten baut derselbe `ProjektText` wie
 * bei `ProjektDog`, damit das Beispiel zeigt, was wirklich ankommt. Die Seite kommt ohne Skript aus.
 */

import { Dog, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import { ProjektText } from './ansicht/text';
import type { ProjektKnotenArt, ProjektListeDaten, ProjektWartetAuf, ProjektZeile } from './typen';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

/** Ein Punkt des Beispiels; `unter` = Nummer des Eltern-Punkts (0 = oberste Ebene). */
interface BeispielPunkt {
    readonly nr: number;
    readonly unter: number;
    readonly art: ProjektKnotenArt;
    readonly status: string;
    readonly wartetAuf: ProjektWartetAuf;
    readonly titel: string;
    readonly text: string;
}

const TITEL = 'Balcony garden';

/** Absichtlich nicht der Reihe nach: ein verworfener Weg, eine offene Wahl und Arbeit daneben. */
const PUNKTE: readonly BeispielPunkt[] = [
    {
        nr: 1,
        unter: 0,
        art: 'bereich',
        status: 'offen',
        wartetAuf: '',
        titel: 'Fresh herbs from May',
        text: 'What the project is for. Everything else hangs below it.',
    },
    {
        nr: 2,
        unter: 1,
        art: 'frage',
        status: 'beantwortet',
        wartetAuf: '',
        titel: 'How much sun does the balcony get?',
        text: 'Answer: from noon to six, the left corner stays in the shade.',
    },
    {
        nr: 3,
        unter: 1,
        art: 'bereich',
        status: 'offen',
        wartetAuf: '',
        titel: 'Planting',
        text: 'Two layouts were tried side by side, one was dropped.',
    },
    {
        nr: 4,
        unter: 3,
        art: 'aufgabe',
        status: 'verworfen',
        wartetAuf: '',
        titel: 'Hanging baskets',
        text: 'Dropped: too windy. It stays in the history, so nobody tries it again by accident.',
    },
    {
        nr: 5,
        unter: 3,
        art: 'frage',
        status: 'offen',
        wartetAuf: 'mensch',
        titel: 'Raised bed or single pots?',
        text: 'A · Raised bed: more room, heavy. B · Single pots: easy to move, dry out faster. A link to a comparison page would sit here.',
    },
    {
        nr: 6,
        unter: 1,
        art: 'aufgabe',
        status: 'abnahme',
        wartetAuf: 'mensch',
        titel: 'Watering plan',
        text: 'An agent has built it. Now a person looks at it and accepts it or sends it back.',
    },
    {
        nr: 7,
        unter: 1,
        art: 'aufgabe',
        status: 'freigegeben',
        wartetAuf: 'worker',
        titel: 'Shopping list',
        text: 'Approved. The next agent that asks for work picks it up.',
    },
];

const STAND: Readonly<Record<string, string>> = {
    offen: 'open',
    beantwortet: 'answered',
    verworfen: 'dropped',
    abnahme: 'built, waiting for acceptance',
    freigegeben: 'approved',
};

export class ProjektBeispiel extends Dog<string> {
    /** Immer dieselbe Seite. */
    static readonly cacheClass = 'static';

    get name(): string {
        return ProjektBeispiel.name;
    }
    get description(): string {
        return (
            'Example page for projects (system kennel projekt-beispiel): a fixed sample project with open questions, a dropped attempt and work ' +
            'waiting for acceptance, the same text ProjektDog would answer, and how to start your own. Reads and writes nothing, needs no project and no login.'
        );
    }
    get icon(): string | undefined {
        return '🌱';
    }
    get required(): DogClass[] {
        return [];
    }
    get optional(): DogClass[] {
        return [];
    }

    protected yieldCollectorFactory = async (): Promise<string> => ProjektBeispielSeite.html();
}

/** Baut die Seite aus den festen Beispieldaten. */
export class ProjektBeispielSeite {
    /** Die Ansichten des Beispiels in der Form, die der Server liefert. */
    static daten(ansicht: 'ueberblick' | 'wartet'): ProjektListeDaten {
        const punkte = ansicht === 'wartet' ? PUNKTE.filter((p) => p.wartetAuf === 'mensch') : PUNKTE.filter((p) => p.unter <= 1);
        return {
            ansicht,
            titel: TITEL,
            knoten: null,
            weitere: 0,
            ...(ansicht === 'wartet' ? { auf: 'mensch' as const } : {}),
            zeilen: punkte.map((p) => ProjektBeispielSeite.zeile(p, ansicht === 'wartet')),
        };
    }

    static html(): string {
        const wartet = PUNKTE.filter((p) => p.wartetAuf === 'mensch');
        const text = ProjektText.aus(ProjektBeispielSeite.daten('wartet'))?.text ?? '';
        return (
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
            `<title>Example project: ${sicher(TITEL)}</title><style>${STIL}</style></head><body><main>` +
            `<p class="leise">Example project. Nothing here is saved.</p><h1>${sicher(TITEL)}</h1>` +
            `<h2>Waiting for you (${wartet.length})</h2>${wartet.map((p) => ProjektBeispielSeite.punkt(p, false)).join('')}` +
            `<h2>All entries</h2>${ProjektBeispielSeite.unter(0)}` +
            '<h2>What your AI reads</h2><p>A project kennel answers in plain text. This is the answer to “what is waiting for me?”:</p>' +
            `<pre>${sicher(text)}</pre>` +
            '<h2>Start your own</h2><ol><li>Tell your AI, connected to SlopDogs: <q>Create a private kennel with base:ProjektDog first and base:BodyRetriever second.</q></li>' +
            '<li>Then: <q>Create a project and bind the kennel to it.</q> Your AI does both, you need no settings page. Who may do what, and deleting a project, stay with you: account page, tab “Projects”.</li>' +
            '<li>Tell your AI what you want to achieve. It writes questions and tasks into the project, you answer, approve and accept.</li></ol>' +
            '<p class="leise">The project only holds entries, their state and their history. Pages that show it, such as comparisons or plans, are kennels of their own and are linked from the entry they belong to.</p>' +
            '</main></body></html>'
        );
    }

    private static zeile(p: BeispielPunkt, mitPfad: boolean): ProjektZeile {
        return {
            nr: p.nr,
            art: p.art,
            status: p.status,
            wartetAuf: p.wartetAuf,
            titel: p.titel,
            ver: 1,
            ...(mitPfad ? { pfad: ProjektBeispielSeite.pfad(p), kurz: p.text } : {}),
        };
    }

    private static pfad(p: BeispielPunkt): Array<{ nr: number; titel: string }> {
        const eltern = PUNKTE.find((x) => x.nr === p.unter);
        return eltern ? [...ProjektBeispielSeite.pfad(eltern), { nr: eltern.nr, titel: eltern.titel }] : [];
    }

    private static unter(nr: number): string {
        return PUNKTE.filter((p) => p.unter === nr)
            .map((p) => ProjektBeispielSeite.punkt(p, true))
            .join('');
    }

    private static punkt(p: BeispielPunkt, mitKindern: boolean): string {
        const klasse = p.wartetAuf === 'mensch' ? ' class="dran"' : p.status === 'verworfen' ? ' class="weg"' : '';
        const stand = p.wartetAuf === 'mensch' && p.art === 'frage' ? 'question for you' : (STAND[p.status] ?? p.status);
        const kinder = mitKindern ? ProjektBeispielSeite.unter(p.nr) : '';
        return (
            `<details${klasse}${kinder ? ' open' : ''}><summary><small>${sicher(stand)}</small><b>${sicher(p.titel)}</b></summary>` +
            `<p>${sicher(p.text)}</p>${kinder}</details>`
        );
    }
}

function sicher(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const STIL =
    ':root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#1b1712;color:#f0e6c8;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    'main{max-width:720px;margin:auto;padding:20px 16px 48px}h1{font-size:26px;line-height:1.2;margin:4px 0 0}h2{font-size:18px;margin:28px 0 8px}' +
    '.leise,small{color:#b5a98c}small{font-size:13px}details{background:#262019;border:1px solid #4a3f32;border-radius:10px;margin:8px 0;padding:0 12px}' +
    'summary{min-height:48px;padding:9px 0;cursor:pointer}summary:focus-visible{outline:2px solid #ff6a00;outline-offset:2px}summary::marker{color:#ff6a00}summary b{display:block}' +
    'details p{margin:0 0 12px}.dran{border-color:#ff6a00}.dran>summary small{color:#ffab6e}.weg>summary b{text-decoration:line-through;color:#b5a98c}' +
    'pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#262019;border:1px solid #4a3f32;border-radius:10px;padding:12px;font-size:14px}ol{padding-left:22px}li{margin:8px 0}';
