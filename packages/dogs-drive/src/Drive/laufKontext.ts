/**
 * =========================================================================
 *  LAUF-KONTEXT — der Vertrag aus core 0.3.4/0.3.7, hier strukturell nachgebildet
 * =========================================================================
 *
 * core 0.3.4 bringt `static anmeldung`, `setLaufKontext` und die Verbindung; core 0.3.7 (Teil 7) dazu `rohParameter`,
 * `freigabe` und `ablage`. Die Pakete dieses Repos bauen und testen gemeinsam gegen genau einen core (noch 0.3.0, Test
 * „genau ein core“); deshalb stehen die Typen hier als Struktur-Kopie. core prueft zur Laufzeit nur die Form
 * (`anmeldungenOf`, `isLaufKontextEmpfaenger`), nicht die Herkunft der Typen. Laeuft das Paket unter core < 0.3.4,
 * bekommt der Dog keinen Kontext und antwortet `kein_kontext`; unter core < 0.3.7 fehlen die drei neuen Methoden (alle
 * optional). Der Server prueft per Typecheck, dass diese Kopie zu core passt.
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

/** Wie `LaufFreigabe` in core 0.3.7: eine Datei-Freigabe, wie ein Base-Dog sie im Lauf sieht. Die Drive-ID gehoert in keine Ausgabe. */
export interface DriveLaufFreigabe {
    readonly publicId: string;
    readonly besitzerId: string;
    readonly driveFileId: string;
    readonly name: string;
    readonly mimeType: string;
    readonly groesse: number;
    /** In Drive „Jeder mit dem Link“ — laedt ohne Verbindung. */
    readonly oeffentlich: boolean;
}

/** Wie `SchreibStufe` in core 0.3.7. */
export type DriveSchreibStufe = 'aus' | 'nur_ich' | 'auch_andere';

/** Wie `IKennelAblage` in core 0.3.7: Schreiben in den Unterordner `SlopDogs/<kennel>`. */
export interface DriveKennelAblage {
    readonly stufe: Exclude<DriveSchreibStufe, 'aus'>;
    lege(datei: {
        name: string;
        mimeType: string;
        inhalt: Uint8Array | string;
    }): Promise<{ name: string; groesse: number; ueberschrieben: boolean }>;
}

/** Wie `IBaseDogLaufKontext` in core (ohne `schluessel`, den kein Drive-Dog braucht). */
export interface DriveLaufKontext {
    readonly nutzerId: string | null;
    readonly anonym: boolean;
    readonly persoenlich: boolean;
    verbindung(art: 'google'): Promise<DriveVerbindung | null>;
    /** core 0.3.7: der rohe Wert eines Query-Parameters (Gross/Klein wie gesendet); null, wenn er fehlt. */
    rohParameter?(name: string): string | null;
    /** core 0.3.7: eine Datei-Freigabe aus der Freigabe-Tabelle des Servers; null fuer Unbekanntes. */
    freigabe?(publicId: string): Promise<DriveLaufFreigabe | null>;
    /** core 0.3.7: die Ablage dieses Kennels; null, wenn der Server das Schreiben nicht erlaubt. */
    ablage?(): Promise<DriveKennelAblage | null>;
}
