// Uppdragsytan Story 8.1 (FR-8, architecture.md B-17): regeln för när ett
// uppdrag får avslutas.
//
// Funktionen är regelns ENDA plats. Förprövningen när förslaget läggs, verkställigheten,
// Leveranserna och undantagsvyns post läser alla sitt utfall härifrån genom
// `lasAvslutsunderlag` (services/uppdragAvslut.ts); ingen annan kod jämför ett
// leverabelläge med `godkand` för avslutet. Avslutet låser historiken för gott,
// så en regel som svarade olika på olika ställen hade kunnat stänga ett uppdrag
// som någon annan yta sa var öppet.
//
// Tills vidare släpps avslutet bara när ingen leverabel står i ett annat läge än
// `godkand`. David svarade 2026-10-07 ja till avslut med öppna leverabler; Story
// 8.2 bygger det beslutet och ändrar då bara den här funktionen och dess prov
// (epics.md, Story 8.2). Därför bär utfallet `oppna` i båda lägena: avslutets
// frysta lista och postens text läses ur regeln, och 8.2 behöver bara ändra
// `tillatet`.
//
// Ren: inga importer, ingen databas och ingen klocka.

/** Regelns felkod, och den enda platsen i server/src där strängen står. */
export const AVSLUTSREGEL_FELKOD = 'avslutsregel_obeslutad';

export type Avslutsregelutfall<T> =
  | { tillatet: true; oppna: T[] }
  | { tillatet: false; felkod: typeof AVSLUTSREGEL_FELKOD; oppna: T[] };

/**
 * Prövar avslutet mot leverablerna. `oppna` är varje post vars läge inte är
 * exakt `godkand`, i inmatningens ordning; ett okänt läge räknas som öppet. En
 * tom lista släpper avslutet, eftersom ingen leverabel står i ett annat läge.
 */
export function avslutsregel<T extends { status: string }>(
  leverabler: readonly T[],
): Avslutsregelutfall<T> {
  const oppna = leverabler.filter((l) => l.status !== 'godkand');
  if (oppna.length === 0) return { tillatet: true, oppna };
  return { tillatet: false, felkod: AVSLUTSREGEL_FELKOD, oppna };
}
