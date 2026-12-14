import type { NasaApodApiResponse, NasaApodResult } from './interfaces/nasaApodTypes';
import { SchluesselFehlt, schluesselFehltMeldung, schluesselPlatzhalter, type ApiKeyAnmeldung, type Schluessel } from '../schluessel';

const APOD_BASE = 'https://api.nasa.gov/planetary/apod';

/** Der Schluessel des Nutzers (Alias nasa); einen Rueckfall auf DEMO_KEY gibt es nicht. */
export const NASA_ANMELDUNG: ApiKeyAnmeldung = {
    art: 'apiKey',
    alias: 'nasa',
    domains: ['api.nasa.gov'],
    wozu: 'NASA Astronomy Picture of the Day',
};

export async function getNasaApod(date?: string, hd: boolean = false, schluessel?: Schluessel): Promise<NasaApodResult> {
    if (!schluessel) {
        throw new SchluesselFehlt('schluessel_fehlt', NASA_ANMELDUNG.alias, schluesselFehltMeldung('NasaApodRetriever', NASA_ANMELDUNG));
    }
    const params = new URLSearchParams();
    if (date && date.trim()) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
            throw new Error(`NasaApodRetriever: invalid date "${date}" (expected YYYY-MM-DD)`);
        }
        params.set('date', date.trim());
    }
    if (hd) params.set('hd', 'true');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    let res: Response;
    try {
        // Der Platzhalter wird roh angehaengt (URLSearchParams wuerde { und } kodieren); der Server ersetzt ihn URL-kodiert.
        const query = params.toString();
        res = await schluessel.fetch(`${APOD_BASE}?api_key=${schluesselPlatzhalter(NASA_ANMELDUNG.alias)}${query ? `&${query}` : ''}`, {
            headers: { Accept: 'application/json', 'User-Agent': 'SlopDogs/0.2 (+https://github.com/MartinSchmieschek/SlopDogs)' },
            signal: controller.signal,
        });
    } finally {
        clearTimeout(timer);
    }
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`NASA APOD failed: ${res.status} ${res.statusText} ${text.slice(0, 200)}`);
    }
    const data = (await res.json()) as NasaApodApiResponse;
    return {
        date: data.date,
        title: data.title,
        explanation: data.explanation,
        mediaType: data.media_type,
        url: data.url,
        hdUrl: data.hdurl,
        copyright: data.copyright,
    };
}
