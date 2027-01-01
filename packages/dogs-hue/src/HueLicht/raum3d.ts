/**
 * 3D-Ansicht der Wohnung fuer die Seite `/api/hue`: eigenes kleines WebGL2, keine Bibliothek. Laeuft nur im Browser, darum als Text.
 * Keine Backticks und kein `${` im Skript.
 */
export const RAUM3D_SKRIPT = String.raw`// 3D-Ansicht der Wohnung, eigenes kleines WebGL2 ohne Bibliothek. Welt: X = Plan-x, Y = Hoehe, Z = Plan-y, alles in cm.
// Jeder Raum wird nur von seinen eigenen Lampen beleuchtet. Waende sind nur von innen zu sehen, die vorderen verschwinden also von selbst.
function Raum3D(cv) {
    var gl = cv.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) return null;
    var INNEN = 100,
        MAXL = 32,
        MAXK = 64,
        P,
        Q,
        puffer,
        halo,
        anzahl = 0,
        vaoN,
        vaoH,
        ort = {},
        orth = {},
        kamera = { dreh: -0.45, hoch: 0.95, weit: 1, mx: 0, my: 0 },
        bb = [0, 0, 940, 790],
        blick = null;
    var VS =
        '#version 300 es\nprecision highp float;layout(location=0)in vec3 p;layout(location=1)in vec3 n;layout(location=2)in vec3 f;layout(location=3)in vec2 w;uniform mat4 m;uniform vec4 k[64];out vec3 vp;out vec3 vn;out vec3 vf;flat out int vr;flat out vec4 vk;void main(){gl_Position=m*vec4(p,1.);vp=p;vn=n;vf=f;vr=int(w.x);vk=w.y<0.?vec4(0.,0.,0.,-1.):k[int(w.y)];}';
    var FS =
        '#version 300 es\nprecision highp float;precision highp int;in vec3 vp;in vec3 vn;in vec3 vf;flat in int vr;flat in vec4 vk;uniform vec4 l[32];uniform vec3 f[32];uniform int r[32];uniform int c;uniform float grund;out vec4 o;void main(){if(vk.w>=0.){o=vec4(vk.rgb,1.);return;}vec3 s=vec3(0.);for(int i=0;i<c;i++){if(r[i]!=vr||l[i].w<=0.)continue;vec3 d=l[i].xyz-vp;float q=dot(d,d);s+=f[i]*l[i].w*(.18+.82*max(dot(normalize(d),vn),0.))/(1.+q/16000.);}vec3 h=s*2.1+vec3(.86,.93,1.1)*grund*(.72+.28*vn.y+.12*vn.x);vec3 b=vf*h;o=vec4(pow(1.-exp(-b*1.5),vec3(.85)),1.);}';
    var VH =
        '#version 300 es\nprecision highp float;layout(location=0)in vec4 p;layout(location=1)in vec4 f;uniform mat4 m;uniform float h;out vec4 vf;void main(){gl_Position=m*vec4(p.xyz,1.);gl_PointSize=clamp(p.w*h/gl_Position.w,2.,400.);vf=f;}';
    var FH =
        '#version 300 es\nprecision highp float;in vec4 vf;out vec4 o;void main(){float d=length(gl_PointCoord-.5)*2.;float a=max(0.,1.-d);o=vec4(vf.rgb*vf.a*a*a,0.);}';
    function prog(v, f) {
        var p = gl.createProgram();
        [
            [gl.VERTEX_SHADER, v],
            [gl.FRAGMENT_SHADER, f],
        ].forEach(function (x) {
            var s = gl.createShader(x[0]);
            gl.shaderSource(s, x[1]);
            gl.compileShader(s);
            if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
            gl.attachShader(p, s);
        });
        gl.linkProgram(p);
        return p;
    }
    function start() {
        P = prog(VS, FS);
        Q = prog(VH, FH);
        ['m', 'k', 'l', 'f', 'r', 'c', 'grund'].forEach(function (n) {
            ort[n] = gl.getUniformLocation(P, n);
        });
        ['m', 'h'].forEach(function (n) {
            orth[n] = gl.getUniformLocation(Q, n);
        });
        puffer = gl.createBuffer();
        vaoN = gl.createVertexArray();
        gl.bindVertexArray(vaoN);
        gl.bindBuffer(gl.ARRAY_BUFFER, puffer);
        [
            [0, 3, 0],
            [1, 3, 12],
            [2, 3, 24],
            [3, 2, 36],
        ].forEach(function (a) {
            gl.enableVertexAttribArray(a[0]);
            gl.vertexAttribPointer(a[0], a[1], gl.FLOAT, false, 44, a[2]);
        });
        halo = gl.createBuffer();
        vaoH = gl.createVertexArray();
        gl.bindVertexArray(vaoH);
        gl.bindBuffer(gl.ARRAY_BUFFER, halo);
        [
            [0, 0],
            [1, 16],
        ].forEach(function (a) {
            gl.enableVertexAttribArray(a[0]);
            gl.vertexAttribPointer(a[0], 4, gl.FLOAT, false, 32, a[1]);
        });
        gl.enable(gl.DEPTH_TEST);
        gl.enable(gl.CULL_FACE);
        gl.clearColor(0.051, 0.059, 0.078, 1);
    }
    start();
    cv.addEventListener('webglcontextlost', function (e) {
        e.preventDefault();
    });
    cv.addEventListener('webglcontextrestored', function () {
        start();
        if (letzte) netz.apply(null, letzte);
    });
    var letzte = null;
    function dreiecke(p) {
        var i = p.map(function (_, n) {
                return n;
            }),
            o = [],
            a =
                p.reduce(function (s, q, n) {
                    var z = p[(n + 1) % p.length];
                    return s + q[0] * z[1] - z[0] * q[1];
                }, 0) > 0
                    ? 1
                    : -1,
            wache = 0;
        function kr(a, b, c) {
            return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        }
        while (i.length > 3 && wache++ < 500) {
            var gut = false;
            for (var n = 0; n < i.length; n++) {
                var x = i[(n + i.length - 1) % i.length],
                    y = i[n],
                    z = i[(n + 1) % i.length];
                if (kr(p[x], p[y], p[z]) * a < 0) continue;
                if (
                    i.some(function (q) {
                        return (
                            q !== x &&
                            q !== y &&
                            q !== z &&
                            kr(p[x], p[y], p[q]) * a >= 0 &&
                            kr(p[y], p[z], p[q]) * a >= 0 &&
                            kr(p[z], p[x], p[q]) * a >= 0
                        );
                    })
                )
                    continue;
                o.push([x, y, z]);
                i.splice(n, 1);
                gut = true;
                break;
            }
            if (!gut) break;
        }
        o.push([i[0], i[1], i[2]]);
        return o;
    }
    // wahl: {typ,id}; lampen: Reihenfolge der Leuchtkoerper fuer male()
    function netz(s, ids, wahl) {
        letzte = [s, ids, wahl];
        bb = SZ.grenzen(s);
        var d = [];
        function dreieck(a, b, c, n, f, r, k) {
            var u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
                v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
                q = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            if (q[0] * n[0] + q[1] * n[1] + q[2] * n[2] < 0) {
                var t = b;
                b = c;
                c = t;
            }
            [a, b, c].forEach(function (e) {
                d.push(e[0], e[1], e[2], n[0], n[1], n[2], f[0], f[1], f[2], r, k);
            });
        }
        function viereck(a, b, c, e, n, f, r, k) {
            dreieck(a, b, c, n, f, r, k);
            dreieck(a, c, e, n, f, r, k);
        }
        // Kasten um (x,y) gedreht um w Grad; Anteile t, Masse b/t/h ab Hoehe z
        function kasten(x, y, z, b, t, h, w, q, f, r, k) {
            var c = Math.cos((w * Math.PI) / 180),
                s = Math.sin((w * Math.PI) / 180);
            function e(i, j, l) {
                var u = (q[i ? 3 : 0] - 0.5) * b,
                    v = (q[j ? 4 : 1] - 0.5) * t;
                return [x + u * c - v * s, z + q[l ? 5 : 2] * h, y + u * s + v * c];
            }
            viereck(e(0, 0, 1), e(1, 0, 1), e(1, 1, 1), e(0, 1, 1), [0, 1, 0], f, r, k);
            viereck(e(0, 0, 0), e(1, 0, 0), e(1, 0, 1), e(0, 0, 1), [s, 0, -c], f, r, k);
            viereck(e(0, 1, 0), e(1, 1, 0), e(1, 1, 1), e(0, 1, 1), [-s, 0, c], f, r, k);
            viereck(e(0, 0, 0), e(0, 1, 0), e(0, 1, 1), e(0, 0, 1), [-c, 0, -s], f, r, k);
            viereck(e(1, 0, 0), e(1, 1, 0), e(1, 1, 1), e(1, 0, 1), [c, 0, s], f, r, k);
            viereck(e(0, 0, 0), e(1, 0, 0), e(1, 1, 0), e(0, 1, 0), [0, -1, 0], f, r, k);
        }
        function kugel(x, y, z, R, f, r, k) {
            function o(i, j) {
                var a = (Math.PI * i) / 6,
                    b = (2 * Math.PI * j) / 10;
                return [Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b)];
            }
            function w(o) {
                return [x + o[0] * R, z + o[1] * R, y + o[2] * R];
            }
            for (var i = 0; i < 6; i++)
                for (var j = 0; j < 10; j++) {
                    var a = o(i, j),
                        b = o(i, j + 1),
                        c = o(i + 1, j + 1),
                        e = o(i + 1, j),
                        n = [a[0] + b[0] + c[0] + e[0], a[1] + b[1] + c[1] + e[1], a[2] + b[2] + c[2] + e[2]];
                    if (i) dreieck(w(a), w(b), w(c), n, f, r, k);
                    if (i < 5) dreieck(w(a), w(c), w(e), n, f, r, k);
                }
        }
        function farbe(f, m) {
            return f.map(function (v) {
                return Math.min(1, (v / 255) * (m || 1));
            });
        }
        var GANZ = [0, 0, 0, 1, 1, 1],
            BLAU = [0.56, 0.72, 1];
        s.raeume.forEach(function (r, ri) {
            var F = farbe(r.f, 1.5),
                W = farbe(
                    r.f.map(function (v) {
                        return v * 0.45 + 105;
                    }),
                    1,
                ),
                an = wahl && wahl.typ === 'raum' && wahl.id === r.id;
            if (an)
                F = F.map(function (v, i) {
                    return v * 0.6 + BLAU[i] * 0.4;
                });
            dreiecke(r.p).forEach(function (t) {
                dreieck(
                    [r.p[t[0]][0], 0, r.p[t[0]][1]],
                    [r.p[t[1]][0], 0, r.p[t[1]][1]],
                    [r.p[t[2]][0], 0, r.p[t[2]][1]],
                    [0, 1, 0],
                    F,
                    ri,
                    -1,
                );
            });
            r.p.forEach(function (a, i) {
                var b = r.p[(i + 1) % r.p.length],
                    l = Math.hypot(b[0] - a[0], b[1] - a[1]);
                if (l < 1) return;
                var u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l],
                    n = [-u[1], u[0]];
                if (!SZ.innen(r.p, (a[0] + b[0]) / 2 + n[0] * 0.5, (a[1] + b[1]) / 2 + n[1] * 0.5)) n = [-n[0], -n[1]];
                // Innenwaende nur huefthoch, sonst verdecken sie den Raum dahinter
                var hoch = SZ.wandGruppe(s, ri, i).length > 1 ? Math.min(r.h, INNEN) : r.h;
                viereck([a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], hoch, b[1]], [a[0], hoch, a[1]], [n[0], 0, n[1]], W, ri, -1);
                // Mauerkrone am Boden, damit auch vorn zu sehen ist, wo die Wand steht
                [0.4].concat(hoch < r.h ? [hoch] : []).forEach(function (v) {
                    var t = v > 1 ? 4 : 8;
                    viereck(
                        [a[0], v, a[1]],
                        [b[0], v, b[1]],
                        [b[0] - n[0] * t, v, b[1] - n[1] * t],
                        [a[0] - n[0] * t, v, a[1] - n[1] * t],
                        [0, 1, 0],
                        [0.62, 0.62, 0.66],
                        ri,
                        -1,
                    );
                });
                s.moebel.forEach(function (M) {
                    if (!SZ.FORM[M.art].wand) return;
                    var q = (M.x - a[0]) * u[0] + (M.y - a[1]) * u[1],
                        ab = Math.abs((M.x - a[0]) * n[0] + (M.y - a[1]) * n[1]),
                        sch = Math.abs(Math.sin((M.w * Math.PI) / 180 - Math.atan2(u[1], u[0])));
                    if (ab > 14 || sch > 0.1 || q < 0 || q > l) return;
                    var g = wahl && wahl.typ === 'moebel' && wahl.id === M.id;
                    function flach(x0, x1, z0, z1, v, f) {
                        x0 = Math.max(0, x0);
                        x1 = Math.min(l, x1);
                        z1 = Math.min(hoch, z1);
                        if (x1 <= x0 || z1 <= z0) return;
                        function e(t, z) {
                            return [a[0] + u[0] * t + n[0] * v, z, a[1] + u[1] * t + n[1] * v];
                        }
                        viereck(e(x0, z0), e(x1, z0), e(x1, z1), e(x0, z1), [n[0], 0, n[1]], f, ri, -1);
                    }
                    flach(q - M.b / 2 - 5, q + M.b / 2 + 5, Math.max(0, M.z - 5), M.z + M.h + 5, 1, g ? BLAU : [0.86, 0.85, 0.82]);
                    flach(q - M.b / 2, q + M.b / 2, M.z, M.z + M.h, 2, farbe(SZ.FORM[M.art].f, 1.1));
                    if (M.art === 'fenster') {
                        flach(q - 1.5, q + 1.5, M.z, M.z + M.h, 3, [0.86, 0.85, 0.82]);
                    } else flach(q + M.b / 2 - 14, q + M.b / 2 - 6, M.z + 98, M.z + 102, 3, [0.8, 0.8, 0.82]);
                });
            });
        });
        s.moebel.forEach(function (M) {
            var F = SZ.FORM[M.art];
            if (F.wand) return;
            var r = s.raeume.indexOf(SZ.raumAn(s, M.x, M.y)),
                f = farbe(F.f, 1.15),
                g = wahl && wahl.typ === 'moebel' && wahl.id === M.id;
            if (g)
                f = f.map(function (v, i) {
                    return v * 0.45 + BLAU[i] * 0.55;
                });
            (F.teile || [GANZ]).forEach(function (q, i) {
                kasten(
                    M.x,
                    M.y,
                    M.z || 0,
                    M.b,
                    M.t,
                    M.h,
                    M.w,
                    q,
                    f.map(function (v) {
                        return v * (i % 2 ? 0.92 : 1);
                    }),
                    r,
                    -1,
                );
            });
        });
        ids.forEach(function (id, k) {
            var L = s.lampen[id];
            if (!L || k >= MAXK) return;
            var R = SZ.raumAn(s, L.x, L.y),
                r = s.raeume.indexOf(R),
                h = R ? R.h : 250,
                g = wahl && wahl.typ === 'lampe' && wahl.id == id,
                grau = [0.5, 0.5, 0.53];
            if (L.typ === 'streifen') {
                for (var i = 1; i < L.p.length; i++) {
                    var a = L.p[i - 1],
                        b = L.p[i],
                        l = Math.hypot(b[0] - a[0], b[1] - a[1]);
                    if (l > 1)
                        kasten(
                            (a[0] + b[0]) / 2,
                            (a[1] + b[1]) / 2,
                            L.z - 2,
                            l,
                            4,
                            4,
                            (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI,
                            GANZ,
                            [1, 1, 1],
                            r,
                            k,
                        );
                }
            } else if (L.typ === 'steckdose') kasten(L.x, L.y, L.z - 4, 9, 9, 9, 0, GANZ, [1, 1, 1], r, k);
            else {
                kugel(L.x, L.y, L.z, 9, [1, 1, 1], r, k);
                var u = SZ.unter(s, L),
                    wand =
                        R &&
                        R.p.some(function (a, i) {
                            var q = SZ.naechsterPunkt(a, R.p[(i + 1) % R.p.length], L.x, L.y);
                            return Math.hypot(q[0] - L.x, q[1] - L.y) < 18;
                        });
                if (wand) {
                } else if (L.z > h * 0.62) {
                    if (h - L.z > 10) kasten(L.x, L.y, L.z + 8, 1.6, 1.6, h - L.z - 8, 0, GANZ, grau, r, -1);
                } else if (L.z - u > 12) {
                    kasten(L.x, L.y, u, 2.4, 2.4, L.z - u - 8, 0, GANZ, grau, r, -1);
                    kasten(L.x, L.y, u, 22, 22, 2, 0, GANZ, grau, r, -1);
                }
            }
            if (g) {
                var w = [[L.x, L.y]];
                if (L.typ === 'streifen') w = L.p;
                w.forEach(function (q) {
                    kasten(q[0], q[1], 0, 1.6, 1.6, Math.max(1, L.z - 3), 0, GANZ, BLAU, r, MAXK - 1);
                    kasten(q[0], q[1], 0.5, 16, 16, 1, 45, GANZ, BLAU, r, MAXK - 1);
                });
            }
        });
        Object.keys(s.melder || {}).forEach(function (id) {
            var m = s.melder[id],
                R = SZ.raumAn(s, m.x, m.y),
                g = wahl && wahl.typ === 'melder' && wahl.id === id;
            kasten(m.x, m.y, m.z - 5, 9, 9, 10, 0, GANZ, g ? BLAU : [0.5, 0.75, 0.85], s.raeume.indexOf(R), -1);
            if (g) kasten(m.x, m.y, 0.5, 16, 16, 1, 45, GANZ, BLAU, s.raeume.indexOf(R), -1);
        });
        anzahl = d.length / 11;
        gl.bindBuffer(gl.ARRAY_BUFFER, puffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(d), gl.DYNAMIC_DRAW);
    }
    var TAN = Math.tan(0.36);
    function sicht() {
        var w = cv.clientWidth || 1,
            h = cv.clientHeight || 1,
            se = w / h,
            cp = Math.cos(kamera.hoch),
            sp = Math.sin(kamera.hoch),
            cd = Math.cos(kamera.dreh),
            sd = Math.sin(kamera.dreh),
            rad = Math.hypot(bb[2] - bb[0], bb[3] - bb[1]) / 2,
            z = [(bb[0] + bb[2]) / 2 + kamera.mx, 70, (bb[1] + bb[3]) / 2 + kamera.my],
            e = (rad / TAN / Math.min(1, se)) * (se < 1.1 ? 1.12 : 1) * kamera.weit;
        var v = [-sd * cp, -sp, -cd * cp],
            r = [cd, 0, -sd],
            o = [r[1] * v[2] - r[2] * v[1], r[2] * v[0] - r[0] * v[2], r[0] * v[1] - r[1] * v[0]],
            a = [z[0] - v[0] * e, z[1] - v[1] * e, z[2] - v[2] * e];
        blick = { a: a, v: v, r: r, o: o, se: se, w: w, h: h, e: e };
        var n = Math.max(5, e - rad * 2.5),
            f = e + rad * 3,
            A = 1 / (TAN * se),
            B = 1 / TAN,
            C = (f + n) / (n - f),
            D = (2 * f * n) / (n - f);
        function p(q) {
            return q[0] * a[0] + q[1] * a[1] + q[2] * a[2];
        }
        var pr = -p(r),
            po = -p(o),
            pv = -p(v);
        return [
            A * r[0],
            B * o[0],
            -C * v[0],
            v[0],
            A * r[1],
            B * o[1],
            -C * v[1],
            v[1],
            A * r[2],
            B * o[2],
            -C * v[2],
            v[2],
            A * pr,
            B * po,
            -C * pv + D,
            pv,
        ];
    }
    // leuchten: je Lampe {wert 0..1, da, steckdose, an}
    function male(s, ids, leuchten, grund) {
        var dp = Math.min(1.5, devicePixelRatio || 1),
            w = Math.round(cv.clientWidth * dp),
            h = Math.round(cv.clientHeight * dp);
        if (!w || !h || gl.isContextLost()) return;
        if (cv.width !== w || cv.height !== h) {
            cv.width = w;
            cv.height = h;
        }
        gl.viewport(0, 0, w, h);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        var m = sicht(),
            k = new Float32Array(MAXK * 4),
            l = new Float32Array(MAXL * 4),
            f = new Float32Array(MAXL * 3),
            r = new Int32Array(MAXL),
            c = 0,
            ha = [];
        ids.forEach(function (id, i) {
            var L = s.lampen[id],
                x = leuchten[i];
            if (!L || i >= MAXK - 1) return;
            var v = x.wert,
                t = x.ton;
            k.set(
                x.steckdose
                    ? x.an
                        ? [0.5, 0.85, 0.55, 1]
                        : [0.42, 0.45, 0.52, 1]
                    : x.da
                      ? [0.2 + 0.8 * v * t[0], 0.2 + 0.8 * v * t[1], 0.2 + 0.8 * v * t[2], 1]
                      : [0.36, 0.37, 0.42, 1],
                i * 4,
            );
            if (v <= 0 || x.steckdose) return;
            var o = SZ.orte(L, 3);
            o.forEach(function (q) {
                var R = SZ.raumAn(s, q[0], q[1]);
                if (R && c < MAXL) {
                    l.set([q[0], L.z, q[1], v / Math.pow(o.length, 0.7)], c * 4);
                    f.set(t, c * 3);
                    r[c++] = s.raeume.indexOf(R);
                }
                ha.push(q[0], L.z, q[1], L.typ === 'streifen' ? 60 : 95, t[0], t[1], t[2], v * 0.55);
            });
        });
        k.set([0.56, 0.72, 1, 1], (MAXK - 1) * 4);
        gl.useProgram(P);
        gl.uniformMatrix4fv(ort.m, false, m);
        gl.uniform4fv(ort.k, k);
        gl.uniform4fv(ort.l, l);
        gl.uniform3fv(ort.f, f);
        gl.uniform1iv(ort.r, r);
        gl.uniform1i(ort.c, c);
        gl.uniform1f(ort.grund, grund);
        gl.disable(gl.BLEND);
        gl.depthMask(true);
        gl.bindVertexArray(vaoN);
        gl.drawArrays(gl.TRIANGLES, 0, anzahl);
        if (ha.length) {
            gl.useProgram(Q);
            gl.uniformMatrix4fv(orth.m, false, m);
            gl.uniform1f(orth.h, h / 2 / TAN);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            gl.depthMask(false);
            gl.bindVertexArray(vaoH);
            gl.bindBuffer(gl.ARRAY_BUFFER, halo);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ha), gl.DYNAMIC_DRAW);
            gl.drawArrays(gl.POINTS, 0, ha.length / 8);
            gl.depthMask(true);
        }
    }
    function strahl(px, py) {
        if (!blick) sicht();
        var b = blick,
            x = ((px / b.w) * 2 - 1) * TAN * b.se,
            y = (1 - (py / b.h) * 2) * TAN;
        return {
            a: b.a,
            d: [0, 1, 2].map(function (i) {
                return b.v[i] + b.r[i] * x + b.o[i] * y;
            }),
        };
    }
    // Punkt auf der waagerechten Ebene in Hoehe z, als Plan-Ort; null, wenn der Strahl sie nicht trifft
    function aufEbene(px, py, z) {
        var s = strahl(px, py),
            t = (z - s.a[1]) / s.d[1];
        return t > 0 && isFinite(t) ? [s.a[0] + s.d[0] * t, s.a[2] + s.d[2] * t] : null;
    }
    function schirm(x, y, z) {
        if (!blick) sicht();
        var b = blick,
            d = [x - b.a[0], z - b.a[1], y - b.a[2]],
            p = function (q) {
                return d[0] * q[0] + d[1] * q[1] + d[2] * q[2];
            },
            t = p(b.v);
        return [((p(b.r) / t / TAN / b.se + 1) / 2) * b.w, ((1 - p(b.o) / t / TAN) / 2) * b.h];
    }
    function trifft(s, px, py) {
        var b = null,
            m = 26;
        Object.keys(s.lampen).forEach(function (id) {
            var L = s.lampen[id];
            (L.typ === 'streifen' ? SZ.orte(L, 8) : [[L.x, L.y]]).forEach(function (q) {
                var o = schirm(q[0], q[1], L.z),
                    d = Math.hypot(o[0] - px, o[1] - py);
                if (d < m) {
                    m = d;
                    b = { typ: 'lampe', id: id };
                }
            });
        });
        Object.keys(s.melder || {}).forEach(function (id) {
            var q = s.melder[id],
                o = schirm(q.x, q.y, q.z),
                d = Math.hypot(o[0] - px, o[1] - py);
            if (d < m) {
                m = d;
                b = { typ: 'melder', id: id };
            }
        });
        if (b) return b;
        var S = strahl(px, py),
            t = 1e9;
        s.moebel.forEach(function (M) {
            var c = Math.cos((M.w * Math.PI) / 180),
                n = Math.sin((M.w * Math.PI) / 180),
                x = S.a[0] - M.x,
                y = S.a[2] - M.y,
                o = [x * c + y * n, S.a[1] - (M.z || 0) - M.h / 2, -x * n + y * c],
                d = [S.d[0] * c + S.d[2] * n, S.d[1], -S.d[0] * n + S.d[2] * c],
                g = [M.b / 2 + 2, M.h / 2 + 2, M.t / 2 + 2],
                e = -1e9,
                f = 1e9;
            for (var i = 0; i < 3; i++) {
                var u = (-g[i] - o[i]) / d[i],
                    v = (g[i] - o[i]) / d[i];
                e = Math.max(e, Math.min(u, v));
                f = Math.min(f, Math.max(u, v));
            }
            if (e <= f && f > 0 && e < t) {
                t = e;
                b = { typ: 'moebel', id: M.id };
            }
        });
        if (b) return b;
        var q = aufEbene(px, py, 0),
            r = q && SZ.raumAn(s, q[0], q[1]);
        return r ? { typ: 'raum', id: r.id } : null;
    }
    return {
        netz: netz,
        male: male,
        trifft: trifft,
        aufEbene: aufEbene,
        schirm: schirm,
        kamera: kamera,
        zahl: function () {
            return anzahl;
        },
        neu: function () {
            kamera.dreh = -0.45;
            kamera.hoch = 0.95;
            kamera.weit = 1;
            kamera.mx = kamera.my = 0;
        },
    };
}
`;
