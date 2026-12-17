/**
 * =========================================================================
 *  KOPF DES KENNELS — Titel, Link-Vorschau und Icon fuer die Shell-Seite
 * =========================================================================
 *
 * Die Shell-Antwort ersetzt fuer den Browser das HTML des Kennels. Link-Vorschauen (Telegram, Messenger), der Tab-Titel, das Icon
 * und der Zoom auf dem Handy lesen aber nur den Kopf des Top-Dokuments. Darum uebernimmt die Shell aus dem Kennel-HTML genau eine
 * feste Auswahl: `<title>`, `<meta name="description|theme-color">`, `<meta property="og:*">`, `<meta name="twitter:*">`, das erste
 * Icon als data:image/-URL und die harmlosen Teile des Viewports. Nie `http-equiv` (refresh, CSP, Cookies), nie Skript, nie andere Elemente.
 *
 * Die Werte sind fremder Inhalt: dieses Modul liefert nur Text (Entitaeten aufgeloest), das Schreiben in die Seite macht allein
 * `kopfHtml` mit `maskiereAttribut`. Schluesselnamen kommen nur durch, wenn sie auf ein enges Muster passen.
 */

/** Eine uebernommene Meta-Angabe: Attributname (property oder name), Schluessel und Inhalt. */
export interface KennelMeta {
    readonly attribut: 'property' | 'name';
    readonly schluessel: string;
    readonly inhalt: string;
}

export interface KennelKopf {
    readonly titel?: string;
    readonly icon?: string;
    readonly meta: readonly KennelMeta[];
    /** Zusaetze zum festen Viewport `width=device-width, initial-scale=1` (nur aus einer festen Liste). */
    readonly viewportZusatz: readonly string[];
}

const LEER: KennelKopf = Object.freeze({ meta: [], viewportZusatz: [] });

/** Bis hierhin wird gesucht: der Kopf steht vorne; ein mehrere MB grosses Spiel wird nicht ganz durchsucht. */
const SUCHE_MAX = 512 * 1024;
const TITEL_MAX = 200;
const INHALT_MAX = 1000;
const META_MAX = 30;
const ICON_MAX = 16 * 1024;

const OG_RX = /^og:[a-z0-9_:.-]{1,40}$/i;
const TWITTER_RX = /^twitter:[a-z0-9_:.-]{1,40}$/i;
const NAMEN = new Set(['description', 'theme-color']);
/** Was der Kennel am Viewport mitbestimmen darf: nichts, was Griff oder Karte verkleinert (keine Breite, keine Skalierung < 1). */
const VIEWPORT_ZUSATZ: Readonly<Record<string, string>> = {
    'viewport-fit=cover': 'viewport-fit=cover',
    'user-scalable=no': 'user-scalable=no',
    'user-scalable=0': 'user-scalable=no',
    'maximum-scale=1': 'maximum-scale=1',
    'maximum-scale=1.0': 'maximum-scale=1',
    'interactive-widget=resizes-content': 'interactive-widget=resizes-content',
    'interactive-widget=overlays-content': 'interactive-widget=overlays-content',
};

const BENANNT: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Zeichenverweise aufloesen (numerisch und die haeufigen benannten); Unbekanntes bleibt stehen. */
function entitaeten(text: string): string {
    return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (ganz, kern: string) => {
        if (kern[0] === '#') {
            const n = kern[1] === 'x' || kern[1] === 'X' ? parseInt(kern.slice(2), 16) : parseInt(kern.slice(1), 10);
            return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ganz;
        }
        return BENANNT[kern.toLowerCase()] ?? ganz;
    });
}

/** Steuerzeichen raus, Leerraum zusammen, gekappt. */
function saeubere(text: string, max: number): string {
    return text
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
}

/**
 * Kommentare und Rohtext-Elemente (ausser title) durch Leerzeichen gleicher Laenge ersetzen. Alle Muster hier duerfen bis zum Textende
 * laufen (`|$`): ein Fehlschlag am Ende liesse die Suche an jedem `<` neu bis ans Ende laufen (quadratisch; ein Kennel ohne `>`
 * hielte den Server an).
 */
function maskiere(html: string): string {
    const leer = (t: string): string => ' '.repeat(t.length);
    return html
        .replace(/<!--[\s\S]*?(?:-->|$)/g, leer)
        .replace(/<(script|style|textarea|xmp|noscript|iframe|noembed|noframes|template|svg)\b[^>]*(?:>|$)[\s\S]*?(?:<\/\1\s*>|$)/gi, leer);
}

/** Ein Tag `<name ...>`; jede Stelle passt (bis `>` oder Textende, auch ein offenes Anfuehrungszeichen): linear. Ohne `>` kein Tag. */
function tagMuster(name: string): RegExp {
    return new RegExp('<' + name + '\\b((?:"[^"]*(?:"|$)|\'[^\']*(?:\'|$)|[^>"\'])*)(?:>|$)', 'gi');
}

/** Die Attribute eines Tags (Namen klein); Werte mit aufgeloesten Entitaeten. */
function attribute(roh: string): Map<string, string> {
    const a = new Map<string, string>();
    const rx = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (let m = rx.exec(roh); m; m = rx.exec(roh)) {
        const name = m[1].toLowerCase();
        if (!a.has(name)) a.set(name, entitaeten(m[2] ?? m[3] ?? m[4] ?? ''));
    }
    return a;
}

/**
 * Ein Icon-Ziel, das die Shell setzen darf: nur ein Bild als data-URL. Das Icon laedt das Top-Dokument der Shell auf dem echten
 * Origin, bei jedem Besuch und ohne Klick: ein GET mit den Cookies des Besuchers. Ein relatives Ziel waere ein Pfad des eigenen
 * Origins, den der Kennel waehlt (z. B. /k/<anderer>?...); auch eine https-Adresse kann auf den eigenen Origin zeigen oder dorthin
 * umleiten. Ein roher Kennel kann das aus seiner Sandbox nicht. Alles andere: Standard-Favicon.
 */
function iconErlaubt(href: string): boolean {
    if (!href || href.length > ICON_MAX || /[\u0000-\u001f\\]/.test(href)) return false;
    return /^data:image\//i.test(href);
}

/** Titel, Meta-Angaben, Icon und Viewport-Zusaetze aus dem Kopf des Kennel-HTML. */
export function kopfAusKennel(html: string): KennelKopf {
    if (typeof html !== 'string' || html.length === 0) return LEER;
    let roh = maskiere(html.slice(0, SUCHE_MAX));
    const koerper = /<body[\s>]/i.exec(roh);
    if (koerper) roh = roh.slice(0, koerper.index);

    const t = /<title\b[^>]*(?:>|$)/i.exec(roh);
    const titelAb = t && t[0].endsWith('>') ? t.index + t[0].length : -1;
    const titelBis = titelAb < 0 ? -1 : roh.slice(titelAb).search(/<\/title\s*>/i);
    const titel = titelBis < 0 ? '' : saeubere(entitaeten(roh.slice(titelAb, titelAb + titelBis)), TITEL_MAX);

    const meta: KennelMeta[] = [];
    const gesehen = new Set<string>();
    let viewport: string | null = null;
    const metaRx = tagMuster('meta');
    for (let m = metaRx.exec(roh); m && meta.length < META_MAX; m = metaRx.exec(roh)) {
        if (!m[0].endsWith('>')) continue;
        const a = attribute(m[1]);
        if (a.has('http-equiv')) continue;
        const inhalt = a.get('content');
        if (inhalt === undefined) continue;
        const eigenschaft = a.get('property') ?? '';
        const name = (a.get('name') ?? '').toLowerCase();
        if (name === 'viewport') {
            viewport ??= inhalt;
            continue;
        }
        let eintrag: KennelMeta | null = null;
        if (OG_RX.test(eigenschaft)) eintrag = { attribut: 'property', schluessel: eigenschaft.toLowerCase(), inhalt };
        else if (TWITTER_RX.test(name)) eintrag = { attribut: 'name', schluessel: name, inhalt };
        else if (NAMEN.has(name)) eintrag = { attribut: 'name', schluessel: name, inhalt };
        if (!eintrag) continue;
        const kennung = eintrag.attribut + ' ' + eintrag.schluessel;
        // og:image u. ae. duerfen mehrfach vorkommen; title/description nur einmal.
        if (gesehen.has(kennung) && !/^og:(image|video|audio)/.test(eintrag.schluessel)) continue;
        gesehen.add(kennung);
        meta.push({ ...eintrag, inhalt: saeubere(eintrag.inhalt, INHALT_MAX) });
    }

    let icon = '';
    const linkRx = tagMuster('link');
    for (let m = linkRx.exec(roh); m && !icon; m = linkRx.exec(roh)) {
        if (!m[0].endsWith('>')) continue;
        const a = attribute(m[1]);
        const rel = (a.get('rel') ?? '').toLowerCase().split(/\s+/);
        if (!rel.includes('icon') && !rel.includes('apple-touch-icon')) continue;
        const href = (a.get('href') ?? '').trim();
        if (iconErlaubt(href)) icon = href;
    }

    const viewportZusatz: string[] = [];
    if (viewport !== null) {
        for (const teil of viewport.toLowerCase().split(/[,;]/)) {
            const z = VIEWPORT_ZUSATZ[teil.replace(/\s+/g, '')];
            if (z && !viewportZusatz.includes(z)) viewportZusatz.push(z);
        }
    }
    return {
        ...(titel ? { titel } : {}),
        ...(icon ? { icon } : {}),
        meta,
        viewportZusatz,
    };
}
