/**
 * =========================================================================
 *  LAUF-KONTEXT — der Vertrag aus core 0.3.4, hier strukturell nachgebildet
 * =========================================================================
 *
 * core 0.3.4 bringt `static anmeldung`, `setLaufKontext` und die Verbindung. Die Pakete dieses Repos bauen und
 * testen gemeinsam gegen genau einen core (noch 0.3.0, Test „genau ein core“); deshalb stehen die Typen hier als
 * Struktur-Kopie. core prueft zur Laufzeit nur die Form (`anmeldungenOf`, `isLaufKontextEmpfaenger`), nicht die
 * Herkunft der Typen. Laeuft das Paket unter core < 0.3.4, bekommt der Dog keinen Kontext und antwortet
 * `kein_kontext`. Der Server prueft per Typecheck, dass diese Kopie zu core passt.
 */

/** Eine Google-Verbindung mit diesen Rechten (kurze Scopes wie `drive.file`). */
export interface DriveGoogleAnmeldung {
    readonly art: 'google';
    readonly rechte: readonly string[];
    readonly wozu: string;
}

/** Wie `IVerbindung` in core: nur `fetch`, nie ein Token. */
export interface DriveVerbindung {
    readonly art: 'google';
    fetch(url: string, init?: Omit<RequestInit, 'redirect'>): Promise<Response>;
}

/** Wie `IBaseDogLaufKontext` in core. */
export interface DriveLaufKontext {
    readonly nutzerId: string | null;
    readonly anonym: boolean;
    readonly persoenlich: boolean;
    verbindung(art: 'google'): Promise<DriveVerbindung | null>;
}
