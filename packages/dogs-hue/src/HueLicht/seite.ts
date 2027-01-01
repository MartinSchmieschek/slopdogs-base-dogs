/**
 * Die Seite `/api/hue`: HTML, Style und Skript als eigene Routen, denn die CSP des Servers erlaubt nichts Inline. Sie enthaelt keine
 * Daten; alles holt das Skript ueber die Routen daneben.
 */

import { erzeugeEbenen } from './ebenen';
import { RAUM3D_SKRIPT } from './raum3d';
import { SEITE_SKRIPT } from './seiteSkript';
import { SEITE_STIL } from './seiteStil';
import { erzeugeSzene } from './szene';
import type { HuePluginRoute } from './typen';

const HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0d0f14">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<title>Licht in der Wohnung</title>
<link rel="stylesheet" href="/api/hue/stil">
</head>
<body>
<header><button id="stand" aria-expanded="false"></button>
<div class="seg" id="modus"><button data-m="licht">Licht</button><button data-m="bau">Einrichten</button></div>
<div class="seg" id="ansicht"><button data-a="plan">Plan</button><button data-a="raum">3D</button></div></header>
<div id="plan" tabindex="0" aria-label="Grundriss der Wohnung"><canvas id="feld"></canvas><svg id="bild"></svg><canvas id="drei" hidden></canvas></div>
<div id="unten"></div>
<script src="/api/hue/skript"></script>
</body>
</html>
`;

/** Takt und Seite rechnen mit derselben Quelle: die Seite bekommt den uebersetzten Text der beiden Funktionen. */
export function seitenSkript(): string {
    return [`var EB = (${erzeugeEbenen.toString()})();`, `var SZ = (${erzeugeSzene.toString()})();`, RAUM3D_SKRIPT, SEITE_SKRIPT].join(
        '\n',
    );
}

export function seitenRouten(): HuePluginRoute[] {
    const route = (pfad: string, art: 'html' | 'javascript' | 'css', inhalt: string): HuePluginRoute => ({
        methode: 'GET',
        pfad,
        anmeldung: 'pflicht',
        nurSitzung: true,
        behandle: async () => ({ status: 200, json: null, seite: { art, inhalt } }),
    });
    return [route('', 'html', HTML), route('/skript', 'javascript', seitenSkript()), route('/stil', 'css', SEITE_STIL)];
}
