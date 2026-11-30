// Avslutsregelns enda plats (FR-8, B-17). Ren: ingen databas och ingen klocka.
// Story 8.2 ändrar bara funktionen och dess prov enligt Davids svar 2026-10-07.
export const AVSLUTSREGEL_FELKOD = 'avslutsregel_obeslutad';

/** Avslut tillåts när ingen leverabel står öppen; ordning och poster bevaras. */
export function avslutsregel<T extends { status: string }>(leverabler: readonly T[]):
  | { tillatet: true; oppna: T[] }
  | { tillatet: false; felkod: typeof AVSLUTSREGEL_FELKOD; oppna: T[] } {
  const oppna = leverabler.filter((l) => l.status !== 'godkand');
  return oppna.length === 0
    ? { tillatet: true, oppna }
    : { tillatet: false, felkod: AVSLUTSREGEL_FELKOD, oppna };
}
