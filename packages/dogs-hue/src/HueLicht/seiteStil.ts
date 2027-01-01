/** Style der Seite `/api/hue`. */
export const SEITE_STIL = String.raw`* {
    box-sizing: border-box;
    -webkit-tap-highlight-color: transparent;
}
[hidden] {
    display: none !important;
}
html {
    color-scheme: dark;
}
#unten {
    scrollbar-width: thin;
    scrollbar-color: #3a4050 transparent;
}
html,
body {
    margin: 0;
    height: 100%;
    overflow: hidden;
    overscroll-behavior: none;
    background: #0d0f14;
    color: #f1ece1;
    font:
        16px/1.35 system-ui,
        -apple-system,
        'Segoe UI',
        sans-serif;
    user-select: none;
    -webkit-user-select: none;
}
body {
    display: flex;
    flex-direction: column;
    position: fixed;
    inset: 0;
    gap: 8px;
    padding: max(8px, env(safe-area-inset-top)) max(10px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom))
        max(10px, env(safe-area-inset-left));
}
button,
input[type='text'] {
    font: inherit;
    color: inherit;
    background: #252a36;
    border: 0;
    border-radius: 14px;
    min-height: 44px;
    min-width: 44px;
    padding: 0 14px;
}
button {
    cursor: pointer;
}
button:active {
    opacity: 0.7;
}
button:disabled {
    opacity: 0.4;
    cursor: default;
}
button:focus-visible,
input:focus-visible,
[tabindex]:focus-visible {
    outline: 2px solid #8fb8ff;
    outline-offset: 2px;
}
header {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}
#stand {
    flex: 1 1 100%;
    text-align: left;
    background: none;
    padding: 0 4px;
    min-width: 0;
    font-weight: 600;
    line-height: 1.3;
}
#stand small {
    display: block;
    font-weight: 400;
    font-size: 14px;
    color: #aaa599;
}
#stand .warn {
    color: #ffb48a;
}
.seg {
    display: flex;
    background: #181b23;
    border-radius: 16px;
    padding: 3px;
    flex: 1;
}
.seg button {
    flex: 1;
    background: none;
    min-height: 42px;
    border-radius: 13px;
    padding: 0 6px;
    min-width: 0;
    color: #c9c3b5;
}
#modus {
    flex: 1.45;
}
.seg button[aria-pressed='true'] {
    background: #f3c876;
    color: #241a06;
    font-weight: 600;
}
#plan {
    flex: 1;
    min-height: 0;
    position: relative;
    touch-action: none;
    border-radius: 12px;
    overflow: hidden;
}
#plan canvas,
#plan svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    touch-action: none;
}
#feld {
    pointer-events: none;
}
.umriss {
    fill: transparent;
    stroke: #4a5163;
    stroke-width: 2;
}
.drin .umriss {
    stroke: #f3c876;
    stroke-width: 3;
}
.aktiv .umriss {
    stroke: #8fb8ff;
    stroke-width: 3;
}
.raum {
    cursor: pointer;
}
.rn {
    fill: #f1ece1;
    font-size: 14px;
    font-weight: 600;
    pointer-events: none;
    paint-order: stroke;
    stroke: #0d0f14;
    stroke-opacity: 0.6;
    stroke-width: 3px;
}
.mass {
    font-size: 12px;
    font-weight: 400;
}
#dinge,
#lampen,
#griffe {
    pointer-events: none;
}
#unten {
    flex: none;
    background: #181b23;
    border-radius: 22px;
    padding: 12px 14px;
    min-width: 0;
    max-height: 46%;
    overflow: auto;
    overscroll-behavior: contain;
}
.reihe {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding: 3px;
    margin: -3px -3px 6px;
    scrollbar-width: none;
}
.reihe button {
    flex: none;
    white-space: nowrap;
}
.reihe .gewaehlt {
    background: #f3c876;
    color: #241a06;
    font-weight: 600;
}
.reihe .start {
    background: #8fd19a;
    color: #0d2413;
    font-weight: 600;
}
.reihe .still {
    color: #a7a296;
}
.titel {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 46px;
}
.titel > div {
    flex: 1;
    min-width: 0;
}
.titel b {
    display: block;
    font-size: 17px;
}
.titel small,
.wort {
    display: block;
    color: #aaa599;
    font-size: 14px;
    margin: 0;
}
.titel input {
    flex: 1;
    min-width: 0;
}
.schalter {
    width: 66px;
    min-height: 46px;
    padding: 0;
    background: none;
    position: relative;
    flex: none;
}
.schalter i {
    position: absolute;
    inset: 5px 1px;
    border-radius: 18px;
    background: #3a3f4c;
}
.schalter i:after {
    content: '';
    position: absolute;
    left: 4px;
    top: 4px;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: #e4e0d7;
    transition: left 0.18s;
}
.schalter[aria-checked='true'] i {
    background: #f3c876;
}
.schalter[aria-checked='true'] i:after {
    left: 32px;
    background: #fff;
}
.zeile {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
}
.zeile span {
    width: 78px;
    flex: none;
    color: #c9c3b5;
    font-size: 15px;
}
.zeile output {
    width: 58px;
    flex: none;
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-size: 15px;
}
input[type='range'] {
    flex: 1;
    min-width: 0;
    height: 44px;
    margin: 0;
    accent-color: #f3c876;
    cursor: pointer;
    touch-action: pan-y;
}
.zeile.oben {
    align-items: flex-start;
}
.zeile.oben > span {
    padding-top: 11px;
}
.zeile .breit {
    width: auto;
    flex: 1;
}
.zeile .seg {
    background: #252a36;
    min-width: 0;
}
.zeile .seg button {
    flex: 1 1 auto;
    padding: 0 4px;
    font-size: 15px;
}
.chips,
.farben {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    flex: 1;
    min-width: 0;
    padding: 2px 0;
}
.chips button[aria-pressed='true'] {
    background: #f3c876;
    color: #241a06;
    font-weight: 600;
}
.farben button,
.farben label {
    width: 44px;
    height: 44px;
    padding: 5px;
    border-radius: 50%;
    background: none;
    position: relative;
}
.farben svg {
    display: block;
    width: 34px;
    height: 34px;
}
.farben button[aria-pressed='true'],
.farben .an {
    box-shadow: inset 0 0 0 3px #fff;
}
.farben input {
    display: block;
    width: 34px;
    height: 34px;
    padding: 0;
    border: 3px dotted #aaa599;
    border-radius: 50%;
    background: none;
    cursor: pointer;
}
.farben input::-webkit-color-swatch-wrapper {
    padding: 2px;
}
.farben input::-webkit-color-swatch {
    border: 0;
    border-radius: 50%;
}
.wahl {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
    gap: 8px;
}
.wahl button {
    min-height: 50px;
    text-align: left;
    padding: 6px 12px;
}
.wahl small {
    display: block;
    color: #aaa599;
    font-size: 13px;
    line-height: 1.25;
}
.liste {
    margin: 0;
    padding: 0;
    list-style: none;
}
.liste li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    border-top: 1px solid #282d39;
}
.liste span {
    flex: 1;
    min-width: 0;
}
.liste small {
    display: block;
    color: #aaa599;
}
.liste .ab small {
    color: #ffb48a;
}
@media (orientation: portrait) and (max-height: 700px) {
    .titel small {
        display: none;
    }
    .zeile {
        min-height: 38px;
    }
    input[type='range'] {
        height: 38px;
    }
    #unten {
        padding: 8px 12px;
        max-height: 40%;
    }
    .rn {
        font-size: 12px;
    }
}
@media (orientation: landscape) and (max-height: 500px) {
    .titel small {
        display: none;
    }
}
@media (orientation: landscape) {
    body {
        display: grid;
        grid-template: auto minmax(0, 1fr) / minmax(0, 1fr) clamp(270px, 34vw, 390px);
        gap: 8px 14px;
    }
    #plan {
        grid-area: 1/1/3/2;
    }
    header {
        grid-area: 1/2;
    }
    #unten {
        grid-area: 2/2;
        align-self: start;
        max-height: 100%;
    }
}
`;
