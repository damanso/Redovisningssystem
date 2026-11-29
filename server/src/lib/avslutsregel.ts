// Uppdragsytan Story 8.1 (FR-8, B-17): avslutsregeln.
//
// Funktionen är regelns enda plats. Förprövningen när förslaget läggs,
// verkställigheten, Leveranserna och undantagsvyns post läser den genom
// `lasAvslutsunderlag` i services/uppdragAvslut.ts, och ingen annan kod jämför
// ett leverabelläge med `godkand` för avslutet. Story 8.2 ändrar den enligt
// Davids svar 2026-10-07 om avslut med öppna leverabler, och då ändras bara
// funktionen och dess prov (epics.md, Story 8.2).
//
// Ren: inga importer, ingen databas och ingen klocka.

/** Regelns felkod, tills Story 8.2 bygger avslut med öppna leverabler. */
export const AVSLUTSREGEL_FELKOD = 'avslutsregel_obeslutad';

export type Avslutsregelutfall<T> =
  | { tillatet: true; oppna: T[] }
  | { tillatet: false; felkod: typeof AVSLUTSREGEL_FELKOD; oppna: T[] };

/**
 * Släpper avslutet precis när ingen leverabel har ett annat läge än `godkand`.
 * En tom lista släpper det: ingen leverabel står i ett annat läge.
 *
 * `oppna` är i båda utfallen varje post vars läge inte är exakt `godkand`, i
 * inmatningens ordning, så att avslutets frysta lista och postens text läses ur
 * regeln och inte ur en egen jämförelse. Med regeln här är den alltid tom när
 * avslutet släpps.
 */
export function avslutsregel<T extends { status: string }>(
  leverabler: readonly T[],
): Avslutsregelutfall<T> {
  const oppna = leverabler.filter((l) => l.status !== 'godkand');
  if (oppna.length === 0) return { tillatet: true, oppna };
  return { tillatet: false, felkod: AVSLUTSREGEL_FELKOD, oppna };
}
