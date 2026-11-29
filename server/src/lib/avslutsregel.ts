// Uppdragsytan Story 8.1 (FR-8, B-17): regeln för när ett uppdrag får avslutas.
// REN fil: inga importer, ingen databas och ingen klocka.
//
// Funktionen är regelns enda plats. Förprövningen när förslaget läggs, verkställigheten,
// Leveranserna och undantagsvyns post läser utfallet härifrån genom
// `lasAvslutsunderlag` i `services/uppdragAvslut.ts`. Ingen annan kod jämför
// ett leverabelläge med godkänd för avslutet.
//
// Ett avslut låser historiken för gott (triggern `vagrar_skrivning_pa_avslutat`),
// så regeln spärrar avslut med öppna leverabler tills Story 8.2 bygger Davids
// svar 2026-10-07. Då ändras bara den här funktionen och dess prov
// (epics.md Story 8.2).

/** Regelns felkod. Strängen står bara här i server/src; andra filer läser konstanten. */
export const AVSLUTSREGEL_FELKOD = 'avslutsregel_obeslutad';

/** Det enda läge som räknas som stängt vid avslutet. */
const GODKAND = 'godkand';

/**
 * Utfallet. `oppna` finns i båda lägena, så att avslutets frysta lista och
 * postens text läses ur regeln och inte ur en egen jämförelse.
 */
export type Avslutsutfallregel<T> =
  | { tillatet: true; oppna: T[] }
  | { tillatet: false; felkod: typeof AVSLUTSREGEL_FELKOD; oppna: T[] };

/**
 * Avslutet släpps precis när ingen leverabel har ett annat läge än `godkand`.
 * En tom lista släpper avslutet: ingen leverabel står öppen. `oppna` är varje
 * post vars läge inte är exakt `godkand`, i inmatningens ordning, så att ett
 * okänt läge aldrig räknas som stängt.
 */
export function avslutsregel<T extends { status: string }>(leverabler: readonly T[]): Avslutsutfallregel<T> {
  const oppna = leverabler.filter((l) => l.status !== GODKAND);
  return oppna.length === 0
    ? { tillatet: true, oppna }
    : { tillatet: false, felkod: AVSLUTSREGEL_FELKOD, oppna };
}
