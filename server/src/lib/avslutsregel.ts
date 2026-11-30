// Story 8.1 (FR-8, B-17): regeln för när ett uppdrag får avslutas.
//
// Funktionen är regelns ENDA plats. Förprövningen när förslaget läggs,
// verkställigheten, Leveranserna och undantagsvyns post läser alla utfallet
// härifrån genom `lasAvslutsunderlag` i services/uppdragAvslut.ts, och ingen
// annan kod jämför ett leverabelläge med `godkand` för avslutet.
//
// Regeln i dag: avslutet släpps precis när ingen leverabel står i ett annat läge
// än `godkand`. Davids svar 2026-10-07 på FR-8 tillåter avslut med öppna
// leverabler; Story 8.2 bygger det genom att ändra den här funktionen och dess
// prov, och bara dem (epics.md, Story 8.2). Till dess spärras sådant avslut:
// spärren går att ta bort, men ett avslut låser historiken för gott.
//
// Filen är ren: inga importer, ingen databas och ingen klocka.

/** Regelns felkod. Strängen står bara här i server/src. */
export const AVSLUTSREGEL_FELKOD = 'avslutsregel_obeslutad';

/**
 * Utfallet. `oppna` finns i båda lägena, så att avslutets frysta lista och
 * postens text läses ur regeln och inte ur en egen jämförelse; Story 8.2 ändrar
 * då bara `tillatet`.
 */
export type Avslutsregelutfall<T> =
  | { tillatet: true; oppna: T[] }
  | { tillatet: false; felkod: typeof AVSLUTSREGEL_FELKOD; oppna: T[] };

/**
 * Prövar avslutet mot leverablernas lägen. `oppna` är varje post vars `status`
 * inte är exakt `'godkand'`, i inmatningens ordning; ett okänt läge räknas som
 * öppet. En tom lista släpper avslutet, eftersom ingen leverabel då står i ett
 * annat läge.
 */
export function avslutsregel<T extends { status: string }>(leverabler: readonly T[]): Avslutsregelutfall<T> {
  const oppna = leverabler.filter((l) => l.status !== 'godkand');
  if (oppna.length === 0) return { tillatet: true, oppna };
  return { tillatet: false, felkod: AVSLUTSREGEL_FELKOD, oppna };
}
