// Avslutsregelns enda plats (FR-8, B-17). Ren: ingen databas och ingen klocka.
// Davids beslut 2026-10-07 (Story 8.2) tillåter avslut med öppna leverabler;
// `oppna` är det som fryses i `avslutat_med_oppna`. Typen har bara det
// tillåtande utfallet: kan regeln en dag fälla igen ändras typen, och då måste
// varje läsare hantera det nya utfallet.

/** Avslut tillåts alltid; de öppna listas i inmatningens ordning som samma poster. */
export function avslutsregel<T extends { status: string }>(leverabler: readonly T[]): { tillatet: true; oppna: T[] } {
  const oppna = leverabler.filter((l) => l.status !== 'godkand');
  return { tillatet: true, oppna };
}
