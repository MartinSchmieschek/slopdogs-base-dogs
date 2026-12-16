/**
 * =========================================================================
 *  KENNEL SHELL — nennt die Shell-Adresse eines Kennels und traegt das Plugin `shell`
 * =========================================================================
 */

import { Dog, type IHuntingDog } from '@martinschmieschek/slopdogs-core';
import { SHELL_PLUGIN } from './plugin';
import { SHELL_KENNEL_ID_RX } from './faehigkeiten';
import type { ShellDogPlugin } from './typen';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DogClass = new (...args: any[]) => IHuntingDog<unknown>;

export interface KennelShellErgebnis {
    muster: string;
    kennelIdMuster: string;
    hinweis: string;
}

export class KennelShell extends Dog<KennelShellErgebnis> {
    /** Plugin `shell`: Routen unter /api/shell. */
    static readonly plugin: ShellDogPlugin = SHELL_PLUGIN;

    static readonly cacheClass = 'static';

    static readonly mcpGuidance: string =
        'The shell wraps the kennel at its normal address GET /k/<kennelId>: when the run delivers HTML and the kennel has registered ' +
        'shellFaehigkeiten, the answer is the shell page and the kennel page runs in a sandboxed frame inside it (srcdoc, origin null — the ' +
        'same sandbox as under /k/ today). The kennel does not notice: relative addresses and POST to /k/<kennelId> work as before ' +
        '(the server sets a <base> and window.slopdogs = { kennel, pfad, query }; location itself is about:srcdoc, so read window.slopdogs ' +
        'instead). JSON and files are not wrapped. ' +
        'The page sends { typ: "shell:hallo" } to window.parent once; the shell answers with { typ: "shell:hallo-antwort", ' +
        'faehigkeiten } and a MessagePort (event.ports[0]) — every further message goes over that port: ' +
        '{ typ: "shell:anfrage", faehigkeit, optionen? }; answers shell:bereit / shell:abgelehnt / shell:beendet; WebRTC ' +
        'signalling shell:angebot, shell:antwort, shell:ice. Only a click in the shell bar triggers a capability. ' +
        'A second shell:hallo or any navigation of the frame (a link without target, location, a form without action) ends everything — a form POST ' +
        'lands unwrapped in the frame — so a kennel with capabilities stays one page and uses fetch; window.open and target="_blank" keep working. ' +
        'A HEAD request sees no shell (it runs nothing) and returns the headers of the kennel itself (CSP with sandbox), while a GET that delivers HTML returns the ' +
        'headers of the shell page (CSP only frame-ancestors, Permissions-Policy per capability, COOP, no-store): HEAD and GET headers differ. Outside the shell (shell:hallo stays ' +
        'unanswered, e.g. the page opened in another way) show "no shell" after about 1.5 s. Prototype.';

    get name(): string {
        return KennelShell.name;
    }
    get description(): string {
        return 'Shell address pattern for a kennel: /k/<kennelId>, served as a fixed page that frames the kennel and grants the capabilities it registered after a click.';
    }
    get icon(): string | undefined {
        return '🎙️';
    }
    get required(): DogClass[] {
        return [];
    }
    get optional(): DogClass[] {
        return [];
    }

    protected yieldCollectorFactory = async (): Promise<KennelShellErgebnis> => ({
        muster: '/k/<kennelId>',
        kennelIdMuster: SHELL_KENNEL_ID_RX.source,
        hinweis: 'Open the address in a browser; the bar shows the capabilities the kennel registered (shellFaehigkeiten).',
    });
}
