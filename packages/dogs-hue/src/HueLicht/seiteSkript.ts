/**
 * Das Skript der Seite `/api/hue`: Licht (Ebenen) und Einrichten (Raeume, Lampen, Moebel), je als Plan und in 3D. Laeuft nur im Browser,
 * darum als Text; `EB` und `SZ` sind dieselbe Rechnung wie im Takt (`seite.ts`). Keine Backticks und kein `${` im Skript.
 *
 * Texte aus der Wohnung und von der Bridge gehen immer durch `rein()`, bevor sie in HTML stehen; Kennungen, Arten und Zahlen prueft der
 * Server beim Speichern (`sauber.ts`).
 */
export const SEITE_SKRIPT = String.raw`function $(i) {
    return document.getElementById(i);
}
function rein(t) {
    return String(t).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
}
function meter(v) {
    return (v / 100).toFixed(2).replace('.', ',') + ' m';
}
var szene = { raeume: [], lampen: {}, moebel: [] },
    ebenen = [],
    geladen = false,
    modus = 'licht',
    ansicht = 'plan',
    wahl = null,
    eb = null,
    menue = '',
    lampen = [],
    an = false,
    melder = [],
    aktiv = {},
    zeit = 0,
    davor = 0,
    alter = null,
    gelesen = 0,
    fehl = '',
    hinweis = '',
    nr = 0,
    offenSpeichern = 0,
    speichert = false;
var W = 0,
    H = 0,
    k = 1,
    ox = 0,
    oy = 0,
    gr = [0, 0, 940, 790],
    griff = null,
    finger = {},
    zurueck = [],
    plan = $('plan'),
    cv = $('feld'),
    cx = cv.getContext('2d'),
    klein = document.createElement('canvas'),
    kx = klein.getContext('2d'),
    RW = 0,
    RH = 0,
    pix,
    raster = [],
    drei = null,
    netzAlt = true;
function raum(id) {
    return szene.raeume.filter(function (r) {
        return r.id === id;
    })[0];
}
function raumNr(id) {
    return szene.raeume.findIndex(function (r) {
        return r.id === id;
    });
}
function moebel(id) {
    return szene.moebel.filter(function (m) {
        return m.id === id;
    })[0];
}
function alleRaeume() {
    return szene.raeume.map(function (r) {
        return r.id;
    });
}
function ebene() {
    return (
        ebenen.filter(function (e) {
            return e.id === eb;
        })[0] || null
    );
}
function hue(id) {
    return lampen.filter(function (l) {
        return String(l.id) === String(id);
    })[0];
}
function ids() {
    return lampen
        .map(function (l) {
            return String(l.id);
        })
        .filter(function (i) {
            return szene.lampen[i];
        });
}
function waechter(id) {
    return melder.filter(function (m) {
        return m.id === id;
    })[0];
}
function laufende() {
    return an ? EB.laufende(ebenen, aktiv) : ebenen;
}
// Farbe zum Anzeigen: volle Helligkeit, etwas weicher als das reine Licht; 0..1
function hell(f) {
    var m = Math.max(f[0], f[1], f[2], 1);
    return [0.2 + (0.8 * f[0]) / m, 0.2 + (0.8 * f[1]) / m, 0.2 + (0.8 * f[2]) / m];
}
function rgb(f) {
    return (
        'rgb(' +
        hell(f).map(function (v) {
            return Math.round(v * 255);
        }) +
        ')'
    );
}
var ART = { color: 'Farblampe', ambiance: 'Weiß, warm bis kalt', white: 'Weiß, nur Helligkeit', plug: 'Steckdose' };
function X(x) {
    return ox + x * k;
}
function Y(y) {
    return oy + y * k;
}
function planOrt(px, py) {
    return [(px - ox) / k, (py - oy) / k];
}

// ---- Speichern: im Server, gilt fuer alle Geraete
function rufe(methode, pfad, daten) {
    return fetch('/api/hue' + pfad, {
        method: methode,
        cache: 'no-store',
        headers: daten ? { 'content-type': 'application/json' } : {},
        body: daten ? JSON.stringify(daten) : undefined,
    });
}
function nimm(d) {
    szene = d.szene;
    ebenen = d.ebenen || [];
    an = !!d.an;
    nr = d.nr;
    if (!ebene()) eb = ebenen.length ? ebenen[ebenen.length - 1].id : null;
    if (wahl && !(wahl.typ === 'raum' ? raum(wahl.id) : ding(wahl))) wahl = null;
    zurueck = [];
}
function merke() {
    if (!geladen) return;
    clearTimeout(offenSpeichern);
    offenSpeichern = setTimeout(schicke, 400);
}
function schicke() {
    if (speichert) {
        offenSpeichern = setTimeout(schicke, 300);
        return Promise.resolve();
    }
    clearTimeout(offenSpeichern);
    speichert = true;
    offenSpeichern = 0;
    return rufe('PUT', '/wohnung', { nr: nr, szene: szene, ebenen: ebenen })
        .then(function (a) {
            if (a.status === 409) {
                hinweis = 'Auf einem anderen Gerät geändert, neuer Stand geladen';
                return holeWohnung();
            }
            if (a.status === 413 || a.status === 400) {
                hinweis =
                    a.status === 413 ? 'Zu viel für eine Wohnung: bitte Möbel entfernen' : 'Diese Änderung kann nicht gespeichert werden';
                return;
            }
            if (!a.ok) throw new Error();
            return a.json().then(function (j) {
                nr = j.nr;
                hinweis = '';
            });
        })
        .catch(function () {
            hinweis = 'Nicht gespeichert, versuche es wieder';
            if (!offenSpeichern) offenSpeichern = setTimeout(schicke, 4000);
        })
        .then(function () {
            speichert = false;
            kopf();
        });
}
function holeWohnung() {
    return rufe('GET', '/wohnung')
        .then(function (a) {
            if (!a.ok) throw new Error('Die Wohnung ist nicht lesbar');
            return a.json();
        })
        .then(function (j) {
            nimm(j);
            SZ.ergaenze(szene, lampen);
            SZ.ergaenzeMelder(szene, melder);
            geladen = true;
            geaendert();
            alles();
        });
}
// Erst Ungespeichertes sichern, dann schalten: sonst liefe die alte Fassung
function schalte(pfad, daten) {
    var davor = offenSpeichern ? schicke() : Promise.resolve();
    return davor
        .then(function () {
            return rufe('POST', pfad, daten || {});
        })
        .then(function (a) {
            if (!a.ok) throw new Error();
            hinweis = '';
            return holeWohnung();
        })
        .catch(function () {
            hinweis = 'Das hat nicht geklappt, bitte noch einmal';
            kopf();
        })
        .then(function () {
            lies();
        });
}

// ---- Lampenstand, kommt fertig gerechnet vom Takt
var liest = false,
    griffUnten = 0;
function lies() {
    if (document.hidden || liest) return;
    liest = true;
    rufe('GET', '/stand')
        .then(function (a) {
            if (a.status === 401) throw new Error('Bitte zuerst bei SlopDogs anmelden');
            if (!a.ok) throw new Error('Der Server meldet Fehler ' + a.status);
            return a.json();
        })
        .then(function (j) {
            var wechsel = false;
            if (Math.abs(j.zeit - zeit) > 0.25) zeit = j.zeit;
            alter = j.alter;
            gelesen = Date.now();
            if (!j.lights.length) throw new Error(j.fehler ? 'Die Hue-Bridge antwortet nicht' : 'Lese die Lampen');
            lampen = j.lights.map(function (l) {
                var v = hue(l.id);
                if (!v || v.reachable !== l.reachable || v.hand !== l.hand) wechsel = true;
                return l;
            });
            var w = function (m, a) {
                return JSON.stringify([
                    Object.keys(a),
                    m.map(function (x) {
                        return [x.id, x.bewegung, x.reachable, x.dunkel];
                    }),
                ]);
            };
            if (w(j.melder, j.aktiv) !== w(melder, aktiv)) wechsel = true;
            melder = j.melder;
            aktiv = j.aktiv;
            fehl = j.fehler ? 'Die Hue-Bridge antwortet nicht' : '';
            if (!geladen) return holeWohnung();
            if (SZ.ergaenze(szene, lampen) | SZ.ergaenzeMelder(szene, melder)) {
                geaendert();
                alles();
            }
            if ((j.nr !== nr || j.an !== an) && !offenSpeichern && !speichert && !griff) return holeWohnung();
            if (wechsel && Date.now() - griffUnten > 3000 && (document.activeElement || {}).id !== 'eigen' && (menue === 'stand' || (wahl ? wahl.typ !== 'raum' : modus === 'licht' && !menue))) unten();
        })
        .catch(function (x) {
            fehl = x.name === 'TypeError' ? 'Der Server antwortet nicht' : x.message;
        })
        .then(function () {
            liest = false;
            kopf();
            clearTimeout(lies.t);
            lies.t = setTimeout(lies, 1000);
        });
}
function ist(l) {
    if (!l.reachable) return 0;
    if (l.ziel == null) return l.von;
    return l.von + (l.ziel - l.von) * Math.max(0, Math.min(1, (zeit - l.start) / l.dauer));
}

function farbeIst(l) {
    var q = l.ziel == null ? 1 : Math.max(0, Math.min(1, (zeit - l.start) / l.dauer));
    return l.farbe.map(function (v, i) {
        return l.vonFarbe[i] + (v - l.vonFarbe[i]) * q;
    });
}

// ---- Plan
function geaendert(fertig) {
    netzAlt = true;
    if (fertig !== false) {
        gr = SZ.grenzen(szene);
        masse();
    }
    rastern();
}
function rastern() {
    RW = Math.min(200, Math.ceil((gr[2] - gr[0]) / 10) + 1);
    RH = Math.min(200, Math.ceil((gr[3] - gr[1]) / 10) + 1);
    klein.width = RW;
    klein.height = RH;
    pix = kx.createImageData(RW, RH);
    raster = [];
    for (var j = 0; j < RH; j++) for (var i = 0; i < RW; i++) raster.push(SZ.raumAn(szene, gr[0] + i * 10 + 5, gr[1] + j * 10 + 5));
}
function masse() {
    W = plan.clientWidth;
    H = plan.clientHeight;
    var b = gr[2] - gr[0],
        t = gr[3] - gr[1],
        r = modus === 'bau' ? 16 : 6;
    k = Math.max(0.05, Math.min((W - 2 * r) / b, (H - 2 * r) / t));
    ox = (W - b * k) / 2 - gr[0] * k;
    oy = (H - t * k) / 2 - gr[1] * k;
    var d = Math.min(2, devicePixelRatio || 1);
    cv.width = W * d;
    cv.height = H * d;
    cx.setTransform(d, 0, 0, d, 0, 0);
    zeichne();
}
function drin(r) {
    if (modus === 'bau') return wahl && wahl.typ === 'raum' && wahl.id === r.id ? ' aktiv' : '';
    var e = ebene();
    return e && e.raeume.indexOf(r.id) >= 0 ? ' drin' : '';
}
function zeichne() {
    var b = $('bild');
    b.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var h = szene.raeume
        .map(function (r) {
            var x0 = Math.min.apply(
                    0,
                    r.p.map(function (q) {
                        return q[1];
                    }),
                ),
                o = r.p
                    .filter(function (q) {
                        return q[1] < x0 + 1;
                    })
                    .sort(function (a, c) {
                        return a[0] - c[0];
                    })[0];
            return (
                '<g class="raum' +
                drin(r) +
                '" data-raum="' +
                r.id +
                '" role="button" tabindex="0" aria-pressed="' +
                !!drin(r) +
                '" aria-label="' +
                rein(r.name) +
                '"><polygon class="umriss" points="' +
                r.p
                    .map(function (q) {
                        return X(q[0]).toFixed(1) + ',' + Y(q[1]).toFixed(1);
                    })
                    .join(' ') +
                '"/><text class="rn" x="' +
                (X(o[0]) + 8) +
                '" y="' +
                (Y(o[1]) + 18) +
                '">' +
                rein(r.name) +
                '</text></g>'
            );
        })
        .join('');
    h +=
        '<g id="dinge">' +
        szene.moebel
            .slice()
            .sort(function (a, c) {
                return a.z + a.h - (c.z + c.h);
            })
            .map(function (M) {
                var F = SZ.FORM[M.art],
                    g = wahl && wahl.typ === 'moebel' && wahl.id === M.id,
                    w = M.b * k,
                    t = Math.max(4, M.t * k);
                return (
                    '<g transform="translate(' +
                    X(M.x).toFixed(1) +
                    ' ' +
                    Y(M.y).toFixed(1) +
                    ') rotate(' +
                    M.w +
                    ')"><rect x="' +
                    -w / 2 +
                    '" y="' +
                    -t / 2 +
                    '" width="' +
                    w +
                    '" height="' +
                    t +
                    '" rx="' +
                    Math.min(5, t / 4) +
                    '" fill="rgb(' +
                    F.f +
                    ')" fill-opacity="' +
                    (modus === 'bau' ? 0.8 : 0.3) +
                    '" stroke="' +
                    (g ? '#8fb8ff' : '#e4e0d7') +
                    '" stroke-opacity="' +
                    (g ? 1 : 0.45) +
                    '" stroke-width="' +
                    (g ? 3 : 1) +
                    '"/>' +
                    (F.teile && !F.wand && M.t * k > 14
                        ? '<path d="M' + -w / 2 + ' ' + (-t / 2 + t * 0.26) + 'h' + w + '" stroke="#e4e0d7" stroke-opacity=".3"/>'
                        : '') +
                    '</g>'
                );
            })
            .join('') +
        '</g><g id="lampen"></g><g id="griffe">' +
        griffe() +
        '</g>';
    b.innerHTML = h;
}
function punkt(x, y, r, f) {
    return (
        '<circle cx="' +
        X(x).toFixed(1) +
        '" cy="' +
        Y(y).toFixed(1) +
        '" r="' +
        r +
        '" fill="' +
        f +
        '" stroke="#0d0f14" stroke-width="2"/>'
    );
}
function griffe() {
    if (modus !== 'bau' || !wahl) return '';
    var h = '';
    if (wahl.typ === 'raum') {
        var r = raum(wahl.id);
        if (!r) return '';
        r.p.forEach(function (a, i) {
            var b = r.p[(i + 1) % r.p.length],
                l = Math.hypot(b[0] - a[0], b[1] - a[1]),
                w = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
            if (l * k > 54)
                h +=
                    '<g transform="translate(' +
                    X((a[0] + b[0]) / 2) +
                    ' ' +
                    Y((a[1] + b[1]) / 2) +
                    ') rotate(' +
                    w +
                    ')"><rect x="-15" y="-5" width="30" height="10" rx="5" fill="#8fb8ff" stroke="#0d0f14" stroke-width="2"/></g>';
            var mi = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
            if (!SZ.innen(r.p, (a[0] + b[0]) / 2 + mi[0], (a[1] + b[1]) / 2 + mi[1])) mi = [-mi[0], -mi[1]];
            mi = [mi[0] * 34, mi[1] * 17];
            if (l * k > 90)
                h +=
                    '<text class="rn mass" text-anchor="middle" x="' +
                    (X((a[0] + b[0]) / 2) + mi[0]) +
                    '" y="' +
                    (Y((a[1] + b[1]) / 2) + mi[1] + 4) +
                    '">' +
                    meter(l) +
                    '</text>';
            h += punkt(a[0], a[1], 7, '#fff');
        });
    } else if (wahl.typ === 'lampe') {
        var L = szene.lampen[wahl.id];
        if (L && L.typ === 'streifen')
            L.p.forEach(function (q) {
                h += punkt(q[0], q[1], 8, '#8fb8ff');
            });
    }
    return h;
}
var feldTon = [0, 0, 0];
function maleFeld() {
    var laufen = laufende();
    if (modus === 'bau') {
        for (var n = 0; n < raster.length; n++) {
            var r = raster[n],
                o = n * 4;
            if (!r) {
                pix.data[o + 3] = 0;
                continue;
            }
            pix.data[o] = r.f[0] * 0.62;
            pix.data[o + 1] = r.f[1] * 0.62;
            pix.data[o + 2] = r.f[2] * 0.62;
            pix.data[o + 3] = 255;
        }
    } else
        for (n = 0; n < raster.length; n++) {
            r = raster[n];
            o = n * 4;
            if (!r) {
                pix.data[o + 3] = 0;
                continue;
            }
            var v = EB.licht(laufen, r.id, gr[0] + (n % RW) * 10 + 5, gr[1] + Math.floor(n / RW) * 10 + 5, zeit, 120, gr, feldTon),
                h = v == null ? 0 : v,
                g = 0.2 + 0.25 * h;
            pix.data[o] = r.f[0] * g + feldTon[0] * 0.72 * h;
            pix.data[o + 1] = r.f[1] * g + feldTon[1] * 0.72 * h;
            pix.data[o + 2] = r.f[2] * g + feldTon[2] * 0.72 * h;
            pix.data[o + 3] = 255;
        }
    kx.putImageData(pix, 0, 0);
    cx.clearRect(0, 0, W, H);
    cx.save();
    cx.beginPath();
    szene.raeume.forEach(function (r) {
        r.p.forEach(function (q, i) {
            cx[i ? 'lineTo' : 'moveTo'](X(q[0]), Y(q[1]));
        });
        cx.closePath();
    });
    cx.clip();
    cx.drawImage(klein, X(gr[0]), Y(gr[1]), RW * 10 * k, RH * 10 * k);
    cx.restore();
}
function maleLampen() {
    var h = '',
        R = Math.max(7, Math.min(11, k * 17)),
        K = R * 0.55;
    ids().forEach(function (id) {
        var L = szene.lampen[id],
            l = hue(id),
            x = X(L.x).toFixed(1),
            y = Y(L.y).toFixed(1),
            g = wahl && wahl.typ === 'lampe' && wahl.id === id,
            v = ist(l),
            rand = g ? '#8fb8ff' : l.reachable ? (l.zurueck && Date.now() - l.zurueck < 4000 ? '#8ff0a8' : '#fff') : '#8b8f9a',
            kreuz = l.reachable
                ? ''
                : '<path d="M' +
                  (x - K) +
                  ' ' +
                  (+y + K) +
                  'L' +
                  (+x + K) +
                  ' ' +
                  (y - K) +
                  '" stroke="#ffb48a" stroke-width="2.5" stroke-linecap="round"/>';
        if (L.typ === 'steckdose') {
            h +=
                '<rect x="' +
                (x - R * 0.75) +
                '" y="' +
                (y - R * 0.75) +
                '" width="' +
                R * 1.5 +
                '" height="' +
                R * 1.5 +
                '" rx="4" fill="' +
                (steckAn(id) && l.reachable ? '#5d9a68' : '#12151b') +
                '" stroke="' +
                rand +
                '" stroke-width="2"/>' +
                (kreuz ||
                    '<circle cx="' +
                        (x - 3) +
                        '" cy="' +
                        y +
                        '" r="1.5" fill="#fff"/><circle cx="' +
                        (+x + 3) +
                        '" cy="' +
                        y +
                        '" r="1.5" fill="#fff"/>');
            return;
        }
        if (L.typ === 'streifen') {
            var d =
                'M' +
                L.p
                    .map(function (q) {
                        return X(q[0]).toFixed(1) + ' ' + Y(q[1]).toFixed(1);
                    })
                    .join('L');
            h +=
                '<g fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="' +
                d +
                '" stroke="' +
                rand +
                '" stroke-width="10"/><path d="' +
                d +
                '" stroke="#12151b" stroke-width="7"/><path d="' +
                d +
                '" stroke="' +
                rgb(farbeIst(l)) +
                '" stroke-width="5" opacity="' +
                v.toFixed(2) +
                '"/></g>';
            if (!l.reachable) {
                var m = SZ.orte(L, 1)[0];
                h += '<g transform="translate(' + (X(m[0]) - x) + ' ' + (Y(m[1]) - y) + ')">' + kreuz + '</g>';
            }
            return;
        }
        h +=
            '<circle cx="' +
            x +
            '" cy="' +
            y +
            '" r="' +
            R +
            '" fill="#12151b" stroke="' +
            rand +
            '" stroke-width="' +
            (g ? 3 : 2) +
            '"/>' +
            (l.reachable
                ? '<circle cx="' + x + '" cy="' + y + '" r="' + (R - 3) + '" fill="' + rgb(farbeIst(l)) + '" opacity="' + v.toFixed(2) + '"/>'
                : kreuz);
        if (modus === 'bau' && l.kind === 'color')
            ['#ff6b5e', '#5fd47a', '#6d8cff'].forEach(function (f, i) {
                h +=
                    '<path d="M0 ' +
                    -(R + 3.5) +
                    'A' +
                    (R + 3.5) +
                    ' ' +
                    (R + 3.5) +
                    ' 0 0 1 ' +
                    (R + 3.5) * 0.87 +
                    ' ' +
                    (R + 3.5) * 0.5 +
                    '" transform="translate(' +
                    x +
                    ' ' +
                    y +
                    ') rotate(' +
                    i * 120 +
                    ')" fill="none" stroke="' +
                    f +
                    '" stroke-width="3"/>';
            });
    });
    melder.forEach(function (m) {
        var q = szene.melder && szene.melder[m.id];
        if (!q) return;
        var x = X(q.x).toFixed(1),
            y = Y(q.y).toFixed(1),
            g = wahl && wahl.typ === 'melder' && wahl.id === m.id,
            f = !m.reachable ? '#8b8f9a' : m.bewegung ? '#8ff0a8' : '#7fd1ff';
        h +=
            '<g transform="translate(' +
            x +
            ' ' +
            y +
            ')" fill="none" stroke="' +
            f +
            '"><circle r="' +
            R * 0.8 +
            '" fill="#12151b" stroke="' +
            (g ? '#8fb8ff' : f) +
            '" stroke-width="' +
            (g ? 3 : 2) +
            '"/><circle r="2.2" fill="' +
            f +
            '" stroke="none"/>' +
            (m.bewegung ? '<circle r="' + (R + (zeit % 1.5) * 14) + '" stroke-width="2" opacity="' + (1 - (zeit % 1.5) / 1.5) + '"/>' : '') +
            '</g>';
    });
    var e = modus === 'licht' && ebene(),
        A = e && EB.ARTEN[e.art];
    if (A && A.ort)
        h +=
            '<circle cx="' +
            X(e.x) +
            '" cy="' +
            Y(e.y) +
            '" r="20" fill="none" stroke="#8fb8ff" stroke-width="3"/><circle cx="' +
            X(e.x) +
            '" cy="' +
            Y(e.y) +
            '" r="4" fill="#8fb8ff"/>';
    if (A && A.richtung) {
        var mx = W / 2,
            my = H / 2,
            c = Math.cos(e.winkel) * 40,
            s = Math.sin(e.winkel) * 40;
        h +=
            '<g stroke="#8fb8ff" stroke-width="4" stroke-linecap="round" fill="none"><path d="M' +
            (mx - c) +
            ' ' +
            (my - s) +
            'L' +
            (mx + c) +
            ' ' +
            (my + s) +
            '"/><path d="M' +
            (mx + c - c * 0.3 - s * 0.25) +
            ' ' +
            (my + s - s * 0.3 + c * 0.25) +
            'L' +
            (mx + c) +
            ' ' +
            (my + s) +
            'L' +
            (mx + c - c * 0.3 + s * 0.25) +
            ' ' +
            (my + s - s * 0.3 - c * 0.25) +
            '"/></g>';
    }
    $('lampen').innerHTML = h;
}
function steckAn(id) {
    var l = hue(id);
    return !!(l && l.on);
}

// ---- Kopf und Bedienfeld
function kopf() {
    var ab = lampen.filter(function (x) {
            return !x.reachable;
        }),
        s = alter == null ? 0 : Math.round((alter + Date.now() - gelesen) / 1000),
        f = function (x) {
            return rein(x.name.trim());
        },
        laut = fehl || hinweis;
    $('stand').innerHTML =
        (!an ? 'Ebenen angehalten' : ebenen.length && !laufende().length ? 'Wartet auf Bewegung' : 'Ebenen laufen') +
        '<small' +
        (laut || ab.length ? ' class="warn"' : '') +
        '>' +
        (laut
            ? rein(laut)
            : !lampen.length
              ? 'Lese die Lampen'
              : ab.length
                ? (ab.length < 3 ? ab.map(f).join(', ') : ab.length + ' von ' + lampen.length) + ' ohne Strom'
                : 'Alle ' + lampen.length + ' haben Strom') +
        (s > 25 ? ', Stand vor ' + s + ' s' : '') +
        '</small>';
    $('stand').setAttribute('aria-expanded', menue === 'stand');
    document.querySelectorAll('#modus button').forEach(function (b) {
        b.setAttribute('aria-pressed', b.dataset.m === modus);
    });
    document.querySelectorAll('#ansicht button').forEach(function (b) {
        b.setAttribute('aria-pressed', b.dataset.a === ansicht);
    });
}
function regler(n, t, v, a, z, s, e) {
    return (
        '<label class="zeile"><span>' +
        t +
        '</span><input type="range" min="' +
        a +
        '" max="' +
        z +
        '" step="' +
        s +
        '" value="' +
        v +
        '" data-k="' +
        n +
        '"><output>' +
        e(v) +
        '</output></label>'
    );
}
function grad(v) {
    return v + '°';
}
function prozent(v) {
    return v + ' %';
}
function schalter(id, an, name) {
    return (
        '<button class="schalter" id="' +
        id +
        '" role="switch" aria-checked="' +
        !!an +
        '" aria-label="' +
        rein(name) +
        '"><i></i></button>'
    );
}
function seit(t) {
    if (!t) return 'ohne Strom';
    return 'ohne Strom seit ' + new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}
function uhr(t) {
    return new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}
function melderText(m) {
    return (
        (!m.reachable
            ? 'nicht erreichbar'
            : m.bewegung
              ? 'sieht gerade Bewegung'
              : m.zuletzt
                ? 'zuletzt Bewegung um ' + uhr(m.zuletzt)
                : 'keine Bewegung') +
        (m.dunkel == null ? '' : m.dunkel ? ', dunkel' : ', hell') +
        (m.akku == null ? '' : ', Batterie ' + m.akku + ' %')
    );
}
// Die Stufen des Reglers fuer den Nachlauf, in Sekunden
var NACH = [10, 30, 60, 120, 180, 300, 600, 900, 1800, 3600];
function nachText(i) {
    var s = NACH[i];
    return s < 60 ? s + ' s' : s < 3600 ? s / 60 + ' min' : '1 h';
}
function nachStufe(s) {
    var b = 0;
    NACH.forEach(function (v, i) {
        if (Math.abs(v - s) < Math.abs(NACH[b] - s)) b = i;
    });
    return b;
}
var TOENE = [
    ['Kerzenlicht', EB.kelvin(2200)],
    ['Warmweiß', EB.kelvin(2700)],
    ['Neutralweiß', EB.kelvin(4000)],
    ['Kaltweiß', EB.kelvin(6500)],
    ['Rot', [255, 30, 15]],
    ['Orange', [255, 110, 15]],
    ['Gelb', [255, 210, 40]],
    ['Grün', [40, 255, 70]],
    ['Türkis', [0, 230, 210]],
    ['Blau', [35, 70, 255]],
    ['Violett', [150, 40, 255]],
    ['Rosa', [255, 60, 150]],
];
function wahlReihe(name, feld, jetzt, werte) {
    return (
        '<div class="zeile"><span>' +
        name +
        '</span><div class="seg" role="group" aria-label="' +
        name +
        '">' +
        werte
            .map(function (w) {
                return '<button data-' + feld + '="' + w[0] + '" aria-pressed="' + (w[0] === jetzt) + '">' + w[1] + '</button>';
            })
            .join('') +
        '</div></div>'
    );
}
function hex(f) {
    return (
        '#' +
        f
            .map(function (v) {
                return ('0' + Math.round(v).toString(16)).slice(-2);
            })
            .join('')
    );
}
function feldFarbe(e) {
    var A = EB.ARTEN[e.art],
        bunt = lampen.filter(function (l) {
            return l.kind === 'color';
        }).length,
        weiss = lampen.filter(function (l) {
            return l.kind === 'ambiance' || l.kind === 'white';
        }).length,
        eigen = true,
        h = '';
    if (!A.bunt && !A.dunkel) {
        h = TOENE.map(function (t) {
            var g = String(t[1]) === String(e.farbe);
            if (g) eigen = false;
            return (
                '<button data-farbe="' +
                t[1] +
                '" aria-label="' +
                t[0] +
                '" title="' +
                t[0] +
                '" aria-pressed="' +
                g +
                '"><svg viewBox="0 0 30 30"><circle cx="15" cy="15" r="13" fill="' +
                rgb(t[1]) +
                '"/></svg></button>'
            );
        }).join('');
        h =
            '<div class="zeile oben"><span>Farbe</span><div class="farben">' +
            h +
            '<label class="' +
            (eigen ? 'an' : '') +
            '" title="Eigene Farbe"><input type="color" id="eigen" aria-label="Eigene Farbe" value="' +
            hex(e.farbe) +
            '"></label></div></div>';
    }
    if ((bunt && weiss) || e.nur !== 'alle')
        h += wahlReihe('Lampen', 'nur', e.nur, [
            ['alle', 'Alle'],
            ['farbe', 'Farbige'],
            ['weiss', 'Weiße'],
        ]);
    return h;
}
function feldWann(e) {
    var h = wahlReihe('Leuchtet', 'wann', e.wann, [
        ['immer', 'Immer'],
        ['bewegung', 'Bei Bewegung'],
    ]);
    if (e.wann !== 'bewegung') return h;
    if (!melder.length) return h + '<p class="wort">Deine Hue-Bridge kennt noch keinen Bewegungsmelder.</p>';
    return (
        h +
        '<div class="zeile oben"><span>Melder</span><div class="chips">' +
        melder
            .map(function (m) {
                return (
                    '<button data-melder="' + rein(m.id) + '" aria-pressed="' + (e.melder.indexOf(m.id) >= 0) + '">' + rein(m.name) + '</button>'
                );
            })
            .join('') +
        '</div></div>' +
        regler('nachlauf', 'Danach', nachStufe(e.nachlauf), 0, NACH.length - 1, 1, nachText) +
        '<div class="zeile"><span class="breit">Nur wenn es dunkel ist</span>' +
        schalter('dunkel', e.dunkel, 'Nur wenn es dunkel ist') +
        '</div><div class="zeile"><span class="breit">' +
        (!e.melder.length
            ? 'Wähle einen Melder.'
            : !an
              ? 'Wartet erst nach „Starten“.'
              : aktiv[e.id] !== undefined
                ? 'Leuchtet gerade.'
                : 'Wartet auf Bewegung.') +
        '</span><button id="testen"' +
        (an && e.an ? '' : ' disabled') +
        '>Testen</button></div>'
    );
}
function feldStand() {
    return (
        '<div class="titel"><div><b>Lampen, Steckdosen und Melder</b><small>Ohne Strom heißt: Die Bridge erreicht sie nicht, meist ist der Wandschalter aus. Sobald der Strom wieder da ist, passt sich die Lampe an.</small></div><button data-zu="1">Fertig</button></div><ul class="liste">' +
        lampen
            .slice()
            .sort(function (a, b) {
                return a.reachable - b.reachable;
            })
            .map(function (l) {
                return (
                    '<li class="' +
                    (l.reachable ? '' : 'ab') +
                    '"><span>' +
                    rein(l.name.trim()) +
                    '<small>' +
                    (!l.reachable ? seit(l.weg) : l.hand ? 'selbst ausgeschaltet, bleibt aus' : 'hat Strom') +
                    ', ' +
                    ART[l.kind] +
                    '</small></span></li>'
                );
            })
            .join('') +
        melder
            .map(function (m) {
                return (
                    '<li class="' + (m.reachable ? '' : 'ab') + '"><span>' + rein(m.name) + '<small>' + melderText(m) + '</small></span></li>'
                );
            })
            .join('') +
        '</ul>'
    );
}
function feldLicht() {
    var e = ebene(),
        h =
            '<div class="reihe"><button id="lauf" class="' +
            (an ? '' : 'start') +
            '"' +
            (an || ebenen.length ? '' : ' disabled') +
            '>' +
            (an ? 'Anhalten' : 'Starten') +
            '</button>' +
            ebenen
                .map(function (x) {
                    return (
                        '<button data-e="' +
                        x.id +
                        '" class="' +
                        (x.id === eb && !menue && !wahl ? 'gewaehlt' : '') +
                        (x.an ? '' : ' still') +
                        '">' +
                        EB.ARTEN[x.art].name +
                        (x.an ? '' : ' (aus)') +
                        '</button>'
                    );
                })
                .join('') +
            '<button data-menue="ebene"' +
            (menue === 'ebene' ? ' class="gewaehlt"' : '') +
            '>+ Ebene</button><button id="aus">Alles aus</button></div>';
    if (menue === 'ebene')
        return (
            h +
            '<div class="wahl">' +
            Object.keys(EB.ARTEN)
                .map(function (a) {
                    return '<button data-art="' + a + '"><b>' + EB.ARTEN[a].name + '</b><small>' + EB.ARTEN[a].text + '</small></button>';
                })
                .join('') +
            '</div>'
        );
    if (wahl && wahl.typ === 'lampe' && szene.lampen[wahl.id]) {
        var l = hue(wahl.id);
        if (l)
            return (
                h +
                '<div class="titel"><div><b>' +
                rein(l.name.trim()) +
                '</b><small>' +
                (l.reachable ? 'Steckdose, von den Ebenen unberührt' : seit(l.weg)) +
                '</small></div>' +
                schalter('steck', steckAn(wahl.id), l.name) +
                '</div>'
            );
    }
    if (!e) return h + '<div class="titel"><div><b>Keine Ebene</b><small>Lege mit „+ Ebene“ eine an.</small></div></div>';
    var A = EB.ARTEN[e.art];
    return (
        h +
        '<div class="titel"><div><b>' +
        A.name +
        '</b><small>' +
        (ansicht === 'raum'
            ? A.ort || A.richtung
                ? (A.ort ? 'Verschieben' : 'Richtung ändern') + ' geht im Plan. '
                : ''
            : A.ort
              ? 'Ziehen: verschieben. '
              : A.richtung
                ? 'Ziehen: Richtung. '
                : '') +
        'Raum antippen: dazu oder weg.</small></div><button id="weg">Entfernen</button>' +
        schalter('sch', e.an, A.name) +
        '</div>' +
        A.regler
            .map(function (q) {
                return regler(q, { staerke: 'Stärke', tempo: 'Tempo', groesse: 'Größe' }[q], Math.round(e[q] * 100), 0, 100, 1, prozent);
            })
            .join('') +
        feldFarbe(e) +
        feldWann(e)
    );
}
function feldBau() {
    var h =
            '<div class="reihe"><button data-menue="moebel"' +
            (menue === 'moebel' ? ' class="gewaehlt"' : '') +
            '>+ Möbel</button><button id="raumneu">+ Raum</button><button id="rueck"' +
            (zurueck.length ? '' : ' disabled') +
            '>Rückgängig</button></div>',
        w = wahl;
    if (menue === 'moebel')
        return (
            h +
            '<div class="wahl">' +
            Object.keys(SZ.FORM)
                .map(function (a) {
                    return '<button data-form="' + a + '">' + SZ.FORM[a].name + '</button>';
                })
                .join('') +
            '</div>'
        );
    if (w && w.typ === 'lampe' && szene.lampen[w.id]) {
        var L = szene.lampen[w.id],
            l = hue(w.id),
            r = SZ.raumAn(szene, L.x, L.y);
        h +=
            '<div class="titel"><div><b>' +
            rein(l ? l.name.trim() : 'Lampe') +
            '</b><small>' +
            (l && L.typ !== 'steckdose' ? ART[l.kind] + '. ' : '') +
            (L.typ === 'streifen' ? 'Ziehen: verschieben. Im Plan die blauen Punkte ziehen: Verlauf.' : 'Ziehen: verschieben.') +
            '</small></div></div>';
        if (L.typ !== 'steckdose')
            h +=
                '<div class="reihe"><button data-typ="lampe" class="' +
                (L.typ === 'lampe' ? 'gewaehlt' : '') +
                '">Lampe</button><button data-typ="streifen" class="' +
                (L.typ === 'streifen' ? 'gewaehlt' : '') +
                '">Lichtstreifen</button>' +
                (L.typ === 'streifen'
                    ? '<button data-ecke="1">+ Ecke</button><button data-ecke="0"' +
                      (L.p.length > 2 ? '' : ' disabled') +
                      '>Ecke weg</button>'
                    : '') +
                '</div>';
        return h + regler('z', 'Höhe', L.z, 0, r ? r.h : 250, 5, meter);
    }
    if (w && w.typ === 'melder' && ding(w) && waechter(w.id))
        return (
            h +
            '<div class="titel"><div><b>' +
            rein(waechter(w.id).name) +
            '</b><small>Bewegungsmelder, ' +
            melderText(waechter(w.id)) +
            '. Ziehen: verschieben. Was er auslöst, stellst du bei der Ebene ein.</small></div></div>' +
            regler('z', 'Höhe', ding(w).z, 0, 300, 5, meter)
        );
    if (w && w.typ === 'moebel' && moebel(w.id)) {
        var M = moebel(w.id),
            F = SZ.FORM[M.art];
        h +=
            '<div class="titel"><div><b>' +
            F.name +
            '</b><small>Ziehen: verschieben' +
            (F.wand ? ', bleibt in der Wand' : '') +
            '.</small></div><button id="kopie">Kopieren</button><button id="weg">Entfernen</button></div>';
        return (
            h +
            (F.wand ? '' : regler('w', 'Drehung', M.w, 0, 345, 15, grad)) +
            regler('b', 'Breite', M.b, 20, 400, 5, meter) +
            (F.wand ? '' : regler('t', 'Tiefe', M.t, 5, 300, 5, meter)) +
            regler('h', 'Höhe', M.h, M.art === 'teppich' ? 1 : 10, 250, M.art === 'teppich' ? 1 : 5, meter) +
            regler('z', 'Ab Boden', M.z, 0, 220, 5, meter)
        );
    }
    if (w && w.typ === 'raum' && raum(w.id)) {
        r = raum(w.id);
        return (
            h +
            '<div class="titel"><input type="text" id="name" maxlength="30" aria-label="Name des Raums" value="' +
            rein(r.name) +
            '"><button id="weg">Entfernen</button></div><p class="wort">' +
            (ansicht === 'raum' ? 'Wände und Ecken verschiebst du im Plan. ' : 'Wand oder Ecke ziehen, in der Mitte den ganzen Raum. ') +
            (SZ.flaeche(r.p) / 1e4).toFixed(1).replace('.', ',') +
            ' m²</p>' +
            regler('h', 'Höhe', r.h, 180, 400, 5, meter) +
            '<div class="reihe"><button data-ecke="1">+ Ecke</button><button data-ecke="0"' +
            (r.p.length > 3 ? '' : ' disabled') +
            '>Ecke weg</button></div>'
        );
    }
    return (
        h +
        '<p class="wort">Tippe einen Raum, eine Lampe oder ein Möbel an, um es zu ändern.' +
        (ansicht === 'raum' ? ' Ziehen dreht die Ansicht, zwei Finger oder das Mausrad zoomen.' : '') +
        '</p>'
    );
}
var feldAlt = '';
function unten() {
    var u = $('unten'),
        a = u.querySelector('.reihe'),
        l = a ? a.scrollLeft : 0,
        t = u.scrollTop,
        n = menue + modus + JSON.stringify(wahl) + eb;
    u.innerHTML = menue === 'stand' ? feldStand() : modus === 'licht' ? feldLicht() : feldBau();
    a = u.querySelector('.reihe');
    if (a) a.scrollLeft = l;
    u.scrollTop = n === feldAlt ? t : 0;
    feldAlt = n;
}
function alles() {
    unten();
    zeichne();
    kopf();
    netzAlt = true;
}
function halte() {
    var t = JSON.stringify(szene);
    if (zurueck[zurueck.length - 1] !== t) zurueck.push(t);
    if (zurueck.length > 60) zurueck.shift();
}
function fertig() {
    var n = ansicht === 'plan' && modus === 'bau';
    geaendert(n || undefined);
    alles();
    merke();
}
function waehle(w) {
    wahl = w;
    menue = '';
    alles();
}
$('stand').onclick = function () {
    menue = menue === 'stand' ? '' : 'stand';
    alles();
};
$('modus').onclick = function (ev) {
    var m = ev.target.dataset.m;
    if (!m) return;
    modus = m;
    wahl = null;
    menue = '';
    masse();
    alles();
};
$('ansicht').onclick = function (ev) {
    var a = ev.target.dataset.a;
    if (!a) return;
    if (a === 'raum' && !drei) {
        try {
            drei = Raum3D($('drei'));
        } catch (x) {
            drei = null;
        }
        if (!drei) {
            hinweis = '3D geht in diesem Browser nicht';
            kopf();
            return;
        }
    }
    ansicht = a;
    $('drei').hidden = a !== 'raum';
    $('feld').hidden = a === 'raum';
    $('bild').style.display = a === 'raum' ? 'none' : '';
    if (drei) drei.neu();
    masse();
    alles();
};
$('unten').addEventListener('click', function (ev) {
    var b = ev.target.closest('button');
    if (!b || b.disabled) return;
    var d = b.dataset,
        w = wahl,
        M,
        r,
        e;
    if (d.zu) menue = '';
    else if (d.menue) menue = menue === d.menue ? '' : d.menue;
    else if (d.e) {
        eb = d.e;
        menue = '';
        wahl = null;
    } else if (d.art) {
        e = EB.neu(d.art, alleRaeume(), zeit);
        e.x = (gr[0] * 2 + gr[2]) / 3;
        e.y = (gr[1] * 2 + gr[3]) / 3;
        ebenen.push(e);
        eb = e.id;
        wahl = null;
        menue = '';
        merke();
    } else if (b.id === 'lauf' || b.id === 'aus') {
        b.disabled = true;
        schalte(b.id === 'aus' ? '/aus' : '/lauf', b.id === 'aus' ? null : { an: !an }).then(unten);
        return;
    } else if (b.id === 'sch') {
        e = ebene();
        e.an = !e.an;
        e.seit = zeit;
        merke();
    } else if (d.farbe || d.nur || d.wann || d.melder || b.id === 'dunkel') {
        e = ebene();
        if (d.farbe) e.farbe = d.farbe.split(',').map(Number);
        else if (d.nur) e.nur = d.nur;
        else if (b.id === 'dunkel') e.dunkel = !e.dunkel;
        else if (d.melder) {
            var mi = e.melder.indexOf(d.melder);
            if (mi < 0) e.melder.push(d.melder);
            else e.melder.splice(mi, 1);
        } else {
            e.wann = d.wann;
            if (d.wann === 'bewegung' && !e.melder.length) {
                // Vorschlag: die Melder in den Raeumen der Ebene, sonst alle
                var da = melder.filter(function (x) {
                    var q = szene.melder[x.id],
                        r = q && SZ.raumAn(szene, q.x, q.y);
                    return r && e.raeume.indexOf(r.id) >= 0;
                });
                e.melder = (da.length ? da : melder).map(function (x) {
                    return x.id;
                });
            }
        }
        merke();
    } else if (b.id === 'testen') {
        b.disabled = true;
        schalte('/bewegung', { ebene: eb }).then(unten);
        return;
    } else if (b.id === 'steck') {
        b.disabled = true;
        schalte('/schalten', { id: w.id, on: !steckAn(w.id) }).then(unten);
        return;
    } else if (b.id === 'rueck') {
        szene = JSON.parse(zurueck.pop());
        wahl = null;
        SZ.ergaenze(szene, lampen);
        SZ.ergaenzeMelder(szene, melder);
        ebenen.forEach(raeumeAuf);
        return fertig();
    } else if (b.id === 'raumneu') {
        halte();
        var alt = alleRaeume();
        r = SZ.raumNeu(szene);
        ebenen.forEach(function (x) {
            if (
                alt.every(function (i) {
                    return x.raeume.indexOf(i) >= 0;
                })
            )
                x.raeume.push(r.id);
        });
        wahl = { typ: 'raum', id: r.id };
        menue = '';
        return fertig();
    } else if (d.form) {
        halte();
        var o = (w && w.typ === 'raum' && raum(w.id)) || szene.raeume[0],
            m = o ? SZ.mitte(o.p) : [0, 0];
        if (ansicht === 'raum' && !(w && w.typ === 'raum')) {
            var q = drei.aufEbene(W / 2, H / 2, 0);
            if (q && SZ.raumAn(szene, q[0], q[1])) m = q;
        }
        M = SZ.moebelNeu(szene, d.form, m[0], m[1]);
        wahl = { typ: 'moebel', id: M.id };
        menue = '';
        return fertig();
    } else if (b.id === 'kopie') {
        halte();
        M = SZ.kopie(moebel(w.id));
        M.id += Math.floor(Math.random() * 1e4).toString(36);
        SZ.moebelSetzen(szene, M, M.x + 40, M.y + 40);
        szene.moebel.push(M);
        wahl = { typ: 'moebel', id: M.id };
        return fertig();
    } else if (b.id === 'weg' && modus === 'licht') {
        ebenen = ebenen.filter(function (x) {
            return x.id !== eb;
        });
        eb = ebenen.length ? ebenen[ebenen.length - 1].id : null;
        merke();
    } else if (b.id === 'weg') {
        halte();
        if (w.typ === 'moebel')
            szene.moebel = szene.moebel.filter(function (x) {
                return x.id !== w.id;
            });
        else
            szene.raeume = szene.raeume.filter(function (x) {
                return x.id !== w.id;
            });
        wahl = null;
        return fertig();
    } else if (d.typ) {
        halte();
        var L = szene.lampen[w.id];
        if (d.typ === 'streifen') SZ.alsStreifen(L);
        else L.typ = 'lampe';
        return fertig();
    } else if (d.ecke) {
        halte();
        var p = w.typ === 'raum' ? raum(w.id).p : szene.lampen[w.id].p;
        if (d.ecke === '1') SZ.eckeDazu(p, w.typ === 'lampe');
        else eckeWeg(p, w.typ === 'lampe');
        if (w.typ === 'lampe') mitteLampe(szene.lampen[w.id]);
        return fertig();
    }
    alles();
});
function raeumeAuf(e) {
    e.raeume = e.raeume.filter(function (i) {
        return raum(i);
    });
}
// Die Ecke, die am wenigsten ausmacht
function eckeWeg(p, offen) {
    var m = 1e9,
        b = -1;
    p.forEach(function (q, i) {
        if (offen && (!i || i === p.length - 1)) return;
        var n = SZ.naechsterPunkt(p[(i + p.length - 1) % p.length], p[(i + 1) % p.length], q[0], q[1]),
            d = Math.hypot(n[0] - q[0], n[1] - q[1]);
        if (d < m) {
            m = d;
            b = i;
        }
    });
    if (b >= 0) p.splice(b, 1);
}
function mitteLampe(L) {
    var m = SZ.orte(L, 1)[0];
    L.x = Math.round(m[0]);
    L.y = Math.round(m[1]);
}
var reglerVor = null;
$('unten').addEventListener('input', function (ev) {
    var t = ev.target,
        q = t.dataset.k;
    if (t.id === 'name') {
        if (reglerVor !== 'name') {
            halte();
            reglerVor = 'name';
        }
        raum(wahl.id).name = t.value.trim() || 'Raum';
        zeichne();
        merke();
        return;
    }
    if (t.id === 'eigen') {
        griffUnten = Date.now();
        ebene().farbe = [1, 3, 5].map(function (i) {
            return parseInt(t.value.slice(i, i + 2), 16);
        });
        merke();
        return;
    }
    if (!q) return;
    griffUnten = Date.now();
    var v = +t.value;
    if (modus === 'licht') {
        var e = ebene();
        e[q] = q === 'nachlauf' ? NACH[v] : v / 100;
        if (q === 'tempo') e.seit = zeit;
        t.nextElementSibling.textContent = q === 'nachlauf' ? nachText(v) : prozent(v);
        merke();
        return;
    }
    if (reglerVor !== q) {
        halte();
        reglerVor = q;
        $('rueck').disabled = false;
    }
    var o = ding(wahl) || raum(wahl.id);
    o[q] = v;
    if (wahl.typ === 'moebel' && SZ.FORM[o.art].wand && q === 'b') SZ.moebelSetzen(szene, o, o.x, o.y);
    t.nextElementSibling.textContent = q === 'w' ? grad(v) : meter(v);
    netzAlt = true;
    zeichne();
    merke();
});
$('unten').addEventListener('change', function (ev) {
    reglerVor = null;
    griffUnten = 0;
    if (ev.target.id === 'eigen') unten();
});

// ---- Antippen und Ziehen, im Plan und in 3D
function trifftPlan(px, py) {
    var q = planOrt(px, py),
        d = function (x, y) {
            return Math.hypot(X(x) - px, Y(y) - py);
        },
        b = null,
        m;
    if (modus === 'bau' && wahl) {
        if (wahl.typ === 'raum' && raum(wahl.id)) {
            var p = raum(wahl.id).p;
            m = 20;
            p.forEach(function (a, i) {
                if (d(a[0], a[1]) < m) {
                    m = d(a[0], a[1]);
                    b = { typ: 'ecke', i: i };
                }
            });
            if (b) return b;
            m = 20;
            p.forEach(function (a, i) {
                var e = p[(i + 1) % p.length],
                    n = SZ.naechsterPunkt(a, e, q[0], q[1]);
                if (d((a[0] + e[0]) / 2, (a[1] + e[1]) / 2) < 24 && d(n[0], n[1]) < m) {
                    m = d(n[0], n[1]);
                    b = { typ: 'wand', i: i };
                }
            });
            if (b) return b;
        }
        if (wahl.typ === 'lampe' && szene.lampen[wahl.id].typ === 'streifen') {
            m = 20;
            szene.lampen[wahl.id].p.forEach(function (a, i) {
                if (d(a[0], a[1]) < m) {
                    m = d(a[0], a[1]);
                    b = { typ: 'punkt', i: i };
                }
            });
            if (b) return b;
        }
    }
    m = 20;
    ids().forEach(function (id) {
        var L = szene.lampen[id],
            p =
                L.typ === 'streifen'
                    ? L.p
                    : [
                          [L.x, L.y],
                          [L.x, L.y],
                      ];
        for (var i = 1; i < p.length; i++) {
            var n = SZ.naechsterPunkt(p[i - 1], p[i], q[0], q[1]);
            if (d(n[0], n[1]) < m) {
                m = d(n[0], n[1]);
                b = { typ: 'lampe', id: id };
            }
        }
    });
    if (modus === 'bau')
        melder.forEach(function (x) {
            var a = szene.melder && szene.melder[x.id];
            if (a && d(a.x, a.y) < m) {
                m = d(a.x, a.y);
                b = { typ: 'melder', id: x.id };
            }
        });
    if (b) return b;
    m = 1e9;
    szene.moebel.forEach(function (M) {
        if (M.b * M.t < m && SZ.imMoebel(M, q[0], q[1], (SZ.FORM[M.art].wand ? 10 : 4) / k)) {
            m = M.b * M.t;
            b = { typ: 'moebel', id: M.id };
        }
    });
    if (b && modus === 'bau') return b;
    var r = SZ.raumAn(szene, q[0], q[1]);
    return r ? { typ: 'raum', id: r.id } : null;
}
function stelle(ev) {
    var b = plan.getBoundingClientRect();
    return [ev.clientX - b.left, ev.clientY - b.top];
}
function ding(t) {
    return t.typ === 'lampe' ? szene.lampen[t.id] : t.typ === 'moebel' ? moebel(t.id) : t.typ === 'melder' ? (szene.melder || {})[t.id] : null;
}
plan.addEventListener('pointerdown', function (ev) {
    if (ev.button) return;
    var s = stelle(ev);
    finger[ev.pointerId] = s;
    try {
        plan.setPointerCapture(ev.pointerId);
    } catch (x) {}
    var n = Object.keys(finger);
    if (n.length === 2 && ansicht === 'raum') {
        if (griff && griff.zug) ende(griff);
        griff = { zwei: true, d: abstand(), weit: drei.kamera.weit, m: mitteFinger() };
        return;
    }
    if (griff || n.length > 1) return;
    var t = ansicht === 'plan' ? trifftPlan(s[0], s[1]) : drei.trifft(szene, s[0], s[1]);
    if (
        ansicht === 'raum' &&
        modus === 'licht' &&
        t &&
        (t.typ === 'moebel' || t.typ === 'melder' || (t.typ === 'lampe' && szene.lampen[t.id].typ !== 'steckdose'))
    ) {
        var q = drei.aufEbene(s[0], s[1], 0),
            r = q && SZ.raumAn(szene, q[0], q[1]);
        t = r ? { typ: 'raum', id: r.id } : null;
    }
    if (ansicht === 'plan' && modus === 'licht' && t && t.typ === 'lampe' && szene.lampen[t.id].typ !== 'steckdose') {
        q = planOrt(s[0], s[1]);
        r = SZ.raumAn(szene, q[0], q[1]);
        t = r ? { typ: 'raum', id: r.id } : null;
    }
    griff = { z: ev.pointerId, x: s[0], y: s[1], lx: s[0], ly: s[1], t: t };
});
function abstand() {
    var f = Object.keys(finger).map(function (i) {
        return finger[i];
    });
    return Math.hypot(f[0][0] - f[1][0], f[0][1] - f[1][1]) || 1;
}
function mitteFinger() {
    var f = Object.keys(finger).map(function (i) {
        return finger[i];
    });
    return [(f[0][0] + f[1][0]) / 2, (f[0][1] + f[1][1]) / 2];
}
function schieb(dx, dy) {
    var K = drei.kamera,
        f = ((gr[2] - gr[0]) / Math.max(200, W)) * K.weit * 1.3,
        c = Math.cos(K.dreh),
        n = Math.sin(K.dreh);
    K.mx -= (dx * c + dy * n) * f;
    K.my -= (-dx * n + dy * c) * f;
}
plan.addEventListener('pointermove', function (ev) {
    if (!finger[ev.pointerId]) return;
    var s = stelle(ev);
    finger[ev.pointerId] = s;
    if (!griff) return;
    if (griff.zwei) {
        if (Object.keys(finger).length < 2) return;
        drei.kamera.weit = Math.max(0.2, Math.min(2.2, (griff.weit * griff.d) / abstand()));
        var m = mitteFinger();
        schieb(m[0] - griff.m[0], m[1] - griff.m[1]);
        griff.m = m;
        return;
    }
    if (ev.pointerId !== griff.z) return;
    if (!griff.zug) {
        if (Math.hypot(s[0] - griff.x, s[1] - griff.y) < 8) return;
        griff.zug = true;
        beginn();
    }
    zieh(s);
});
function beginn() {
    var t = griff.t;
    griff.art = '';
    if (modus === 'licht') {
        griff.art = ansicht === 'raum' ? 'dreh' : 'ebene';
        return;
    }
    if (t && ding(t)) {
        griff.art = 'ding';
        wahl = t;
    } else if (t && (t.typ === 'ecke' || t.typ === 'wand' || t.typ === 'punkt')) griff.art = t.typ;
    else if (ansicht === 'raum') {
        griff.art = 'dreh';
        return;
    } else if (t && wahl && wahl.typ === 'raum' && wahl.id === t.id) griff.art = 'raum';
    else return;
    halte();
    griff.vor = SZ.kopie(szene);
    griff.z0 = ansicht === 'raum' && ding(t) ? ding(t).z || 0 : 0;
    griff.p = ort(griff.x, griff.y);
    alles();
}
function ort(x, y) {
    return ansicht === 'plan' ? planOrt(x, y) : drei.aufEbene(x, y, griff.z0);
}
function zieh(s) {
    var a = griff.art,
        dx = s[0] - griff.lx,
        dy = s[1] - griff.ly;
    griff.lx = s[0];
    griff.ly = s[1];
    if (a === 'dreh') {
        var K = drei.kamera;
        K.dreh -= dx * 0.008;
        K.hoch = Math.max(0.15, Math.min(1.5, K.hoch + dy * 0.006));
        return;
    }
    if (a === 'ebene') {
        var e = ebene();
        if (!e || wahl) return;
        var A = EB.ARTEN[e.art],
            q = planOrt(s[0], s[1]);
        if (A.ort) {
            e.x = Math.max(gr[0], Math.min(gr[2], q[0]));
            e.y = Math.max(gr[1], Math.min(gr[3], q[1]));
        } else if (A.richtung) e.winkel = Math.atan2(s[1] - griff.y, s[0] - griff.x);
        return;
    }
    if (!a) return;
    var p = ort(s[0], s[1]),
        n = null,
        v = griff.vor,
        w = wahl;
    if (!p || !griff.p) return;
    dx = p[0] - griff.p[0];
    dy = p[1] - griff.p[1];
    if (a === 'wand') n = SZ.wandZiehen(v, raumNr(w.id), griff.t.i, dx, dy);
    else if (a === 'ecke') {
        var c = v.raeume[raumNr(w.id)].p[griff.t.i];
        n = SZ.eckeZiehen(v, raumNr(w.id), griff.t.i, c[0] + dx, c[1] + dy);
    } else if (a === 'raum') n = SZ.raumZiehen(v, raumNr(w.id), dx, dy);
    else {
        n = SZ.kopie(v);
        if (a === 'punkt') {
            var L = n.lampen[w.id];
            c = L.p[griff.t.i];
            c = [Math.round((c[0] + dx) / 5) * 5, Math.round((c[1] + dy) / 5) * 5];
            [griff.t.i - 1, griff.t.i + 1].forEach(function (j) {
                var o = L.p[j];
                if (o)
                    [0, 1].forEach(function (q) {
                        if (Math.abs(o[q] - c[q]) < 12) c[q] = o[q];
                    });
            });
            L.p[griff.t.i] = c;
            mitteLampe(L);
        } else if (w.typ === 'lampe' || w.typ === 'melder') {
            L = w.typ === 'lampe' ? n.lampen[w.id] : n.melder[w.id];
            var x = Math.max(gr[0], Math.min(gr[2], L.x + dx)),
                y = Math.max(gr[1], Math.min(gr[3], L.y + dy));
            SZ.verschiebe(L, Math.round(x / 5) * 5 - L.x, Math.round(y / 5) * 5 - L.y);
        } else {
            var M = n.moebel.filter(function (o) {
                return o.id === w.id;
            })[0];
            SZ.moebelSetzen(n, M, Math.max(gr[0], Math.min(gr[2], M.x + dx)), Math.max(gr[1], Math.min(gr[3], M.y + dy)));
        }
    }
    if (!n) return;
    szene = n;
    if (a === 'wand' || a === 'ecke' || a === 'raum') rastern();
    netzAlt = true;
    zeichne();
}
function ende(g) {
    if (g.art === 'ebene') merke();
    else if (g.art && g.art !== 'dreh') fertig();
}
function los(ev) {
    if (!finger[ev.pointerId]) return;
    delete finger[ev.pointerId];
    var g = griff;
    if (!g) return;
    if (g.zwei) {
        if (!Object.keys(finger).length) griff = null;
        return;
    }
    if (ev.pointerId !== g.z) return;
    griff = null;
    if (g.zug) {
        ende(g);
        return;
    }
    if (ev.type !== 'pointerup') return;
    tipp(g.t);
}
function tipp(t) {
    if (modus === 'licht') {
        if (!t) return;
        if (t.typ === 'lampe') {
            waehle(t);
            return;
        }
        if (wahl) {
            waehle(null);
            return;
        }
        raumWechsel(t.id);
        return;
    }
    if (!t) waehle(null);
    else if (t.typ === 'ecke' || t.typ === 'wand' || t.typ === 'punkt') return;
    else waehle(t);
}
plan.addEventListener('pointerup', los);
plan.addEventListener('pointercancel', los);
plan.addEventListener(
    'wheel',
    function (ev) {
        if (ansicht !== 'raum') return;
        ev.preventDefault();
        drei.kamera.weit = Math.max(0.2, Math.min(2.2, drei.kamera.weit * Math.exp(ev.deltaY * 0.001)));
    },
    { passive: false },
);
function raumWechsel(id) {
    var e = ebene();
    if (!e) return;
    var i = e.raeume.indexOf(id);
    if (i < 0) e.raeume.push(id);
    else e.raeume.splice(i, 1);
    zeichne();
    merke();
}
plan.addEventListener('keydown', function (ev) {
    var r = ev.target.closest('.raum'),
        a = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] }[ev.key];
    if (r && (ev.key === 'Enter' || ev.key === ' ')) {
        ev.preventDefault();
        var id = r.dataset.raum;
        tipp({ typ: 'raum', id: id });
        var z = plan.querySelector('[data-raum="' + id + '"]');
        if (z) z.focus();
        return;
    }
    if (a && modus === 'bau' && wahl && ding(wahl)) {
        ev.preventDefault();
        halte();
        var o = ding(wahl);
        if (wahl.typ !== 'moebel') SZ.verschiebe(o, a[0], a[1]);
        else if (!SZ.FORM[o.art].wand) {
            o.x += a[0];
            o.y += a[1];
        }
        fertig();
    }
});

function leuchten() {
    return ids().map(function (id) {
        var l = hue(id),
            p = szene.lampen[id];
        return { wert: ist(l), ton: hell(farbeIst(l)), da: l.reachable, steckdose: p.typ === 'steckdose', an: l.reachable && steckAn(id) };
    });
}
function bild(jetzt) {
    var d = Math.min(1, (jetzt - davor) / 1000 || 0);
    davor = jetzt;
    zeit += d;
    if (ansicht === 'raum' && drei) {
        if (netzAlt) {
            drei.netz(szene, ids(), modus === 'bau' || wahl ? wahl : null);
            netzAlt = false;
        }
        drei.male(szene, ids(), leuchten(), modus === 'bau' ? 0.62 : 0.22);
    } else {
        maleFeld();
        maleLampen();
    }
    requestAnimationFrame(bild);
}
geaendert();
alles();
new ResizeObserver(function () {
    if (plan.clientWidth !== W || plan.clientHeight !== H) masse();
}).observe(plan);
lies();
setInterval(kopf, 1000);
document.addEventListener('visibilitychange', function () {
    if (!document.hidden) lies();
});
requestAnimationFrame(bild);
`;
