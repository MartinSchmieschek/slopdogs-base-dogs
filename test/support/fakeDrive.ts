/**
 * Eine Attrappe von Google Drive v3 fuer die Tests von dogs-drive: Ordner, Dateien mit appProperties, Liste mit q,
 * Inhalt mit Range, multipart und resumable Upload (308, Range, Abbruch per DELETE), Papierkorb, Berechtigungen
 * (`/permissions`). `fetch` spricht nur https://www.googleapis.com — alles andere ist ein Testfehler. Dazu
 * `oeffentlichFetch`: der Download ohne Anmeldung auf https://drive.usercontent.google.com, so wie am 14.12. gemessen
 * (200 mit attachment, Range → 206, 416, sonst 404 als HTML). Kein Netz. Die Liste versteht `'<id>' in parents`,
 * mehrere `appProperties has {…}` und `name='…'` (maskiert wie bei Google) — genug fuer die Kennel-Ablage.
 */

import { createHash } from 'node:crypto';

export interface FakeFile {
    id: string;
    name: string;
    mimeType: string;
    parents: string[];
    appProperties: Record<string, string>;
    trashed: boolean;
    content: Uint8Array;
    version: number;
    createdTime: string;
    modifiedTime: string;
    /** Gehoert jemand anderem und ist nur mit diesem Nutzer geteilt (ownedByMe false, faellt aus `'me' in owners`). */
    fremd?: boolean;
}

export interface FakePermission {
    id: string;
    type: string;
    role: string;
    allowFileDiscovery?: boolean;
}

interface Session {
    meta: Record<string, unknown>;
    replaceId: string | null;
    received: Uint8Array[];
    length: number;
}

export class FakeDrive {
    readonly files = new Map<string, FakeFile>();
    readonly calls: { method: string; url: string; headers: Record<string, string> }[] = [];
    readonly sessions = new Map<string, Session>();
    readonly permissions = new Map<string, FakePermission[]>();
    readonly oeffentlichCalls: { url: string; init: RequestInit }[] = [];
    /** Eine gezielte Stoerung des oeffentlichen Downloads (HTML-Seite, Umleitung …): ersetzt die normale Antwort. */
    oeffentlichStoerung: ((id: string) => Response | null) | null = null;
    /** Statt einer Antwort: dieser Status fuer jeden Aufruf (z. B. 401). */
    failWith: number | null = null;
    /** Bei einem PUT eines Stuecks nur so viele Bytes bestaetigen (Nachsenden testen). */
    acceptOnly: number | null = null;
    /** Eine gezielte Stoerung: liefert sie eine Antwort, gilt diese statt der normalen (z. B. Speicher voll beim Stueck). */
    stoerung: ((u: URL, method: string) => Response | null) | null = null;
    private next = 1;
    private clock = Date.parse('2026-12-14T10:00:00Z');

    /** `idPraefix`: mehrere Attrappen nebeneinander (je Konto eine) vergeben verschiedene IDs. */
    constructor(private readonly idPraefix = 'fakeid') {}

    readonly fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
        const method = (init.method ?? 'GET').toUpperCase();
        const headers: Record<string, string> = {};
        new Headers(init.headers).forEach((v, k) => (headers[k] = v));
        this.calls.push({ method, url, headers });
        const u = new URL(url);
        if (u.origin !== 'https://www.googleapis.com') throw new Error(`FakeDrive: fremder Host ${u.origin}`);
        if (this.failWith) return json({ error: { code: this.failWith, errors: [{ reason: 'authError' }] } }, this.failWith);
        const gestoert = this.stoerung?.(u, method);
        if (gestoert) return gestoert;
        const body = await bytesOf(init.body);
        if (u.pathname === '/drive/v3/files' && method === 'GET') return this.list(u);
        if (u.pathname === '/drive/v3/files' && method === 'POST') return this.create(JSON.parse(text(body)), new Uint8Array(0));
        const pm = /^\/drive\/v3\/files\/([^/]+)\/permissions(?:\/([^/]+))?$/.exec(u.pathname);
        if (pm) return this.permissionCall(pm[1], pm[2] ?? null, method, body);
        const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
        if (m && method === 'GET') return u.searchParams.get('alt') === 'media' ? this.media(m[1], headers.range) : this.meta(m[1]);
        if (m && method === 'PATCH') return this.patch(m[1], JSON.parse(text(body)));
        const up = /^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/.exec(u.pathname);
        if (up) return this.upload(u, method, up[1] ?? null, headers, body);
        return json({ error: { code: 404 } }, 404);
    };

    /** Der Download ohne Anmeldung (wie drive.usercontent.google.com am 14.12.). */
    readonly oeffentlichFetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
        this.oeffentlichCalls.push({ url, init });
        const u = new URL(url);
        if (u.origin !== 'https://drive.usercontent.google.com' || u.pathname !== '/download')
            throw new Error(`FakeDrive: fremde oeffentliche Adresse ${u.origin}${u.pathname}`);
        const id = u.searchParams.get('id') ?? '';
        const gestoert = this.oeffentlichStoerung?.(id);
        if (gestoert) return gestoert;
        const f = this.files.get(id);
        const html = { 'content-type': 'text/html; charset=utf-8' };
        // Wie Google: eine Datei im Papierkorb bleibt ueber den Link erreichbar (bis zu 30 Tage).
        if (!f || !this.istOeffentlich(id))
            return new Response('<html><title>Error 404 (Not Found)!!1</title></html>', { status: 404, headers: html });
        const total = f.content.byteLength;
        const basis = { 'content-type': f.mimeType, 'content-disposition': `attachment; filename="${f.name}"`, 'accept-ranges': 'bytes' };
        const range = new Headers(init.headers).get('range');
        if (!range) return new Response(f.content.slice(), { status: 200, headers: { ...basis, 'content-length': String(total) } });
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        let start = m && m[1] !== '' ? Number(m[1]) : NaN;
        let end = m && m[2] !== '' ? Number(m[2]) : total - 1;
        if (m && m[1] === '') {
            start = Math.max(0, total - Number(m[2]));
            end = total - 1;
        }
        if (!m || start >= total || start > end) return new Response('<html>416</html>', { status: 416, headers: html });
        end = Math.min(end, total - 1);
        return new Response(f.content.slice(start, end + 1), {
            status: 206,
            headers: { ...basis, 'content-range': `bytes ${start}-${end}/${total}`, 'content-length': String(end - start + 1) },
        });
    };

    istOeffentlich(id: string): boolean {
        return (this.permissions.get(id) ?? []).some((p) => p.type === 'anyone');
    }

    addFile(partial: Omit<Partial<FakeFile>, 'content'> & { name: string; content?: Uint8Array | string }): FakeFile {
        const content =
            typeof partial.content === 'string' ? new TextEncoder().encode(partial.content) : (partial.content ?? new Uint8Array(0));
        const id = partial.id ?? this.newId();
        const now = this.tick();
        const file: FakeFile = {
            id,
            name: partial.name,
            mimeType: partial.mimeType ?? 'application/octet-stream',
            parents: partial.parents ?? [],
            appProperties: partial.appProperties ?? { slopdogs: 'datei' },
            trashed: partial.trashed ?? false,
            content,
            version: 1,
            createdTime: now,
            modifiedTime: now,
            ...(partial.fremd ? { fremd: true } : {}),
        };
        this.files.set(id, file);
        return file;
    }

    folderId(): string | null {
        return [...this.files.values()].find((f) => f.appProperties.slopdogs === 'ordner' && !f.trashed && !f.fremd)?.id ?? null;
    }

    private newId(): string {
        return `${this.idPraefix}${String(this.next++).padStart(8, '0')}xyz`;
    }

    private tick(): string {
        this.clock += 1000;
        return new Date(this.clock).toISOString();
    }

    private view(f: FakeFile): Record<string, unknown> {
        const isFolder = f.mimeType === 'application/vnd.google-apps.folder';
        return {
            id: f.id,
            name: f.name,
            mimeType: f.mimeType,
            ...(isFolder ? {} : { size: String(f.content.byteLength), md5Checksum: createHash('md5').update(f.content).digest('hex') }),
            version: String(f.version),
            trashed: f.trashed,
            parents: [...f.parents],
            createdTime: f.createdTime,
            modifiedTime: f.modifiedTime,
            appProperties: { ...f.appProperties },
            ownedByMe: f.fremd !== true,
        };
    }

    private list(u: URL): Response {
        const q = u.searchParams.get('q') ?? '';
        let files = [...this.files.values()].filter((f) => !f.trashed);
        const parent = /'([^']+)' in parents/.exec(q)?.[1];
        if (parent) files = files.filter((f) => f.parents.includes(parent));
        if (q.includes("'me' in owners")) files = files.filter((f) => f.fremd !== true);
        // Alle appProperties-Bedingungen (mit `and` verknuepft), Werte wie im Drive-Query maskiert.
        for (const prop of q.matchAll(/appProperties has \{ key='((?:[^'\\]|\\.)+)' and value='((?:[^'\\]|\\.)*)' \}/g)) {
            const key = unescapeQ(prop[1]);
            const value = unescapeQ(prop[2]);
            files = files.filter((f) => f.appProperties[key] === value);
        }
        const name = /(?:^|\s)name='((?:[^'\\]|\\.)*)'/.exec(q);
        if (name) files = files.filter((f) => f.name === unescapeQ(name[1]));
        // Wie Google: ein Hochkomma ausserhalb eines (maskierten) Textes ist ein kaputter Query.
        if (q.replace(/'(?:[^'\\]|\\.)*'/g, '').includes("'")) throw new Error('FakeDrive: unmaskiertes Hochkomma im Query');
        if (q.includes("mimeType='application/vnd.google-apps.folder'"))
            files = files.filter((f) => f.mimeType === 'application/vnd.google-apps.folder');
        const size = Number(u.searchParams.get('pageSize') ?? 100);
        const start = Number(u.searchParams.get('pageToken') ?? 0);
        const page = files.slice(start, start + size);
        const nextPageToken = start + size < files.length ? String(start + size) : undefined;
        return json({ files: page.map((f) => this.view(f)), ...(nextPageToken ? { nextPageToken } : {}) });
    }

    private create(meta: Record<string, unknown>, content: Uint8Array): Response {
        const f = this.addFile({
            name: String(meta.name),
            mimeType: String(meta.mimeType ?? 'application/octet-stream'),
            parents: (meta.parents as string[]) ?? [],
            appProperties: (meta.appProperties as Record<string, string>) ?? {},
            content,
        });
        return json(this.view(f));
    }

    private meta(id: string): Response {
        const f = this.files.get(id);
        return f ? json(this.view(f)) : json({ error: { code: 404, errors: [{ reason: 'notFound' }] } }, 404);
    }

    private media(id: string, range: string | undefined): Response {
        const f = this.files.get(id);
        if (!f || f.trashed) return json({ error: { code: 404 } }, 404);
        if (!range)
            return new Response(f.content.slice(), {
                status: 200,
                headers: { 'content-type': f.mimeType, 'content-length': String(f.content.byteLength) },
            });
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        const total = f.content.byteLength;
        let start = m && m[1] !== '' ? Number(m[1]) : NaN;
        let end = m && m[2] !== '' ? Number(m[2]) : total - 1;
        if (m && m[1] === '') {
            start = Math.max(0, total - Number(m[2]));
            end = total - 1;
        }
        if (!m || start >= total || start > end)
            return new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}` } });
        end = Math.min(end, total - 1);
        return new Response(f.content.slice(start, end + 1), {
            status: 206,
            headers: {
                'content-type': f.mimeType,
                'content-range': `bytes ${start}-${end}/${total}`,
                'content-length': String(end - start + 1),
            },
        });
    }

    private permissionCall(fileId: string, permId: string | null, method: string, body: Uint8Array): Response {
        const f = this.files.get(fileId);
        if (!f) return json({ error: { code: 404, errors: [{ reason: 'notFound' }] } }, 404);
        const liste = this.permissions.get(fileId) ?? [];
        if (!permId && method === 'GET') return json({ permissions: liste.map((p) => ({ ...p })) });
        if (!permId && method === 'POST') {
            const meta = JSON.parse(text(body)) as Record<string, unknown>;
            const p: FakePermission = {
                id: meta.type === 'anyone' ? 'anyoneWithLink' : `perm${this.next++}`,
                type: String(meta.type),
                role: String(meta.role),
                allowFileDiscovery: meta.allowFileDiscovery === true,
            };
            this.permissions.set(fileId, [...liste.filter((x) => x.id !== p.id), p]);
            return json({ id: p.id });
        }
        if (permId && method === 'DELETE') {
            if (!liste.some((p) => p.id === permId)) return json({ error: { code: 404, errors: [{ reason: 'notFound' }] } }, 404);
            this.permissions.set(
                fileId,
                liste.filter((p) => p.id !== permId),
            );
            return new Response(null, { status: 204 });
        }
        return json({ error: { code: 400 } }, 400);
    }

    private patch(id: string, meta: Record<string, unknown>): Response {
        const f = this.files.get(id);
        if (!f) return json({ error: { code: 404 } }, 404);
        if (meta.trashed === true) f.trashed = true;
        if (meta.appProperties) {
            for (const [k, v] of Object.entries(meta.appProperties as Record<string, unknown>)) {
                if (v === null) delete f.appProperties[k];
                else f.appProperties[k] = String(v);
            }
        }
        if (typeof meta.name === 'string') f.name = meta.name;
        f.version++;
        f.modifiedTime = this.tick();
        return json(this.view(f));
    }

    private store(meta: Record<string, unknown>, replaceId: string | null, content: Uint8Array): Response {
        if (replaceId) {
            const f = this.files.get(replaceId);
            if (!f) return json({ error: { code: 404 } }, 404);
            f.content = content;
            if (typeof meta.name === 'string') f.name = meta.name;
            if (typeof meta.mimeType === 'string') f.mimeType = meta.mimeType;
            f.version++;
            f.modifiedTime = this.tick();
            return json(this.view(f));
        }
        return this.create(meta, content);
    }

    private upload(u: URL, method: string, id: string | null, headers: Record<string, string>, body: Uint8Array): Response {
        const type = u.searchParams.get('uploadType');
        const uploadId = u.searchParams.get('upload_id');
        if (uploadId) return this.sessionCall(uploadId, method, headers, body);
        if (type === 'multipart') {
            const boundary = /boundary=([^;]+)/.exec(headers['content-type'] ?? '')?.[1];
            if (!boundary) return json({ error: { code: 400 } }, 400);
            const { meta, content } = parseMultipart(body, boundary);
            return this.store(meta, id, content);
        }
        if (type === 'resumable') {
            const sid = `sess${this.next++}`;
            this.sessions.set(sid, { meta: JSON.parse(text(body)), replaceId: id, received: [], length: 0 });
            return new Response(null, {
                status: 200,
                headers: { location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${sid}` },
            });
        }
        return json({ error: { code: 400 } }, 400);
    }

    private sessionCall(sid: string, method: string, headers: Record<string, string>, body: Uint8Array): Response {
        const s = this.sessions.get(sid);
        if (!s) return json({ error: { code: 404 } }, 404);
        if (method === 'DELETE') {
            this.sessions.delete(sid);
            return new Response(null, { status: 499 });
        }
        const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$|^bytes \*\/(\d+)$/.exec(headers['content-range'] ?? '');
        if (!m) return json({ error: { code: 400 } }, 400);
        let total: number | null;
        if (m[4] !== undefined) {
            total = Number(m[4]);
        } else {
            const start = Number(m[1]);
            if (start !== s.length) return json({ error: { code: 400, errors: [{ reason: 'badRange' }] } }, 400);
            let take = body;
            if (this.acceptOnly !== null && m[3] === '*') {
                take = body.subarray(0, Math.min(body.byteLength, this.acceptOnly));
                this.acceptOnly = null;
            }
            s.received.push(take.slice());
            s.length += take.byteLength;
            total = m[3] === '*' ? null : Number(m[3]);
        }
        if (total !== null && s.length === total) {
            this.sessions.delete(sid);
            return this.store(s.meta, s.replaceId, concat(s.received));
        }
        return new Response(null, { status: 308, headers: s.length > 0 ? { range: `bytes=0-${s.length - 1}` } : {} });
    }
}

/** Ein Text aus einem Drive-Query (`\'` und `\\` entmaskiert). */
function unescapeQ(raw: string): string {
    return raw.replace(/\\(.)/g, '$1');
}

function json(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

function text(bytes: Uint8Array): string {
    return new TextDecoder().decode(bytes);
}

export function concat(parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let o = 0;
    for (const p of parts) {
        out.set(p, o);
        o += p.byteLength;
    }
    return out;
}

async function bytesOf(body: unknown): Promise<Uint8Array> {
    if (body === undefined || body === null) return new Uint8Array(0);
    if (typeof body === 'string') return new TextEncoder().encode(body);
    if (body instanceof Uint8Array) return body;
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    return new Uint8Array(await new Response(body as ConstructorParameters<typeof Response>[0]).arrayBuffer());
}

function parseMultipart(body: Uint8Array, boundary: string): { meta: Record<string, unknown>; content: Uint8Array } {
    const raw = Buffer.from(body);
    const sep = Buffer.from(`--${boundary}\r\n`);
    const end = Buffer.from(`\r\n--${boundary}--`);
    const first = raw.indexOf(sep);
    const second = raw.indexOf(sep, first + sep.length);
    const metaPart = raw.subarray(first + sep.length, second).toString('utf8');
    const meta = JSON.parse(metaPart.slice(metaPart.indexOf('\r\n\r\n') + 4).trimEnd());
    const mediaStart = raw.indexOf(Buffer.from('\r\n\r\n'), second + sep.length) + 4;
    const mediaEnd = raw.lastIndexOf(end);
    return { meta, content: new Uint8Array(raw.subarray(mediaStart, mediaEnd)) };
}
