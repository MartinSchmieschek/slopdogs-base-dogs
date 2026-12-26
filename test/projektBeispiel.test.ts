/** dogs-projekt 0.2.0, `ProjektBeispiel`: feste Seite ohne Skript, Netz und Projekt; der gezeigte Text ist der von `ProjektText`. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROJEKT_BEISPIEL_KENNEL, ProjektBeispiel, ProjektBeispielSeite, ProjektText } from '@martinschmieschek/slopdogs-dogs-projekt';

test('der System-Kennel nennt genau diesen Dog als Lead', () => {
    assert.deepEqual([...PROJEKT_BEISPIEL_KENNEL.dogIds], [`base:${ProjektBeispiel.name}`]);
    assert.equal(new ProjektBeispiel().required.length + new ProjektBeispiel().optional.length, 0);
});

test('die Ansichten erfuellen den Vertrag von ProjektText', () => {
    assert.match(ProjektText.aus(ProjektBeispielSeite.daten('ueberblick'))?.text ?? '', /K1 · bereich · offen · v1/);
    const wartet = ProjektText.aus(ProjektBeispielSeite.daten('wartet'))?.text ?? '';
    assert.match(wartet, /K5 · frage · offen · v1 · wartet mensch · Raised bed or single pots\?/);
    assert.match(wartet, /in: K1 Fresh herbs from May > K3 Planting/);
});

test('die Seite ist vollstaendig, ohne Skript und ohne fremde Adresse', () => {
    const html = ProjektBeispielSeite.html();
    assert.ok(html.startsWith('<!doctype html>') && html.endsWith('</html>'));
    assert.doesNotMatch(html, /<script|https?:|undefined|\[object/i);
    assert.match(html, /Waiting for you \(2\)/);
    for (const titel of ['Hanging baskets', 'Watering plan', 'Shopping list']) assert.ok(html.includes(titel), titel);
    assert.equal(html, ProjektBeispielSeite.html());
});
