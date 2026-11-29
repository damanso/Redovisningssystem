// Story 7.1 (FR-7, FR-42, B-5): eskaleringsutkastets regler — markören, ämnet,
// texten och mottagaren. Utkastet byggs ur signalens egna värden (frasen,
// klausulen, underlagets sort, titel och händelsedatum, tänddatumet) och
// ingenting annat: inget villkor och inget löfte som inte står där. Filen är ren:
// ingen databas, ingen klocka och inga anrop. Redovisningen skickar inget; David
// läser och skickar själv, och Hermes lägger utkastet i hans utkastmapp.
import { nejMottagare, type Nejutkast } from './utkast.js';
import type { Referenssort } from './referens.js';

/** Markörens form. 0102:s CHECK `uppdrag_eskaleringsutkast_markor_form` prövar samma form. */
export const ESKALERING_MARKOR = /^\[ref U[1-9][0-9]*-E[1-9][0-9]*\]$/;

const positivtHeltal = (x: number) => Number.isSafeInteger(x) && x > 0;

/**
 * Korrelationsmarkören: uppdragets nummer, E för eskalering och bolagets
 * löpnummer. Samma form som nej-utkastets `-B`, men en egen serie, så de två
 * aldrig krockar. Ett fel kastar och blir aldrig en felaktig markör.
 */
export function eskaleringMarkor(projektnummer: number, lopnummer: number): string {
  if (!positivtHeltal(projektnummer) || !positivtHeltal(lopnummer)) {
    throw new Error('eskaleringsutkastets markör kräver två positiva heltal');
  }
  return `[ref U${projektnummer}-E${lopnummer}]`;
}

/**
 * Mottagaren kommer bara ur kontraktets eskalering, med samma regel som
 * nej-utkastets: en adress som inte går igenom husets EmailSchema visas som
 * saknad, aldrig gissad.
 */
export function eskaleringMottagare(eskalering: string | null): string | null {
  return nejMottagare(eskalering);
}

/** Underlagets sort som det skrivs i texten. */
export const ESKALERING_SORTORD: Record<Referenssort, string> = {
  mejl: 'mejl',
  kalender: 'kalenderpost',
  drive: 'dokument',
};

/** Signalens underlag som texten nämner det: sorten, titeln och händelsedatumet. */
export interface Eskaleringsunderlag {
  sort: Referenssort;
  titel: string | null;
  handelse_datum: string | null;
}

/** Ämnet bär markören, så att ett senare utskick kan knytas till just den här eskaleringen. */
export function eskaleringAmne(i: { projektnummer: number; datum: string; markor: string }): string {
  return `Scopefråga till styrgruppen, uppdrag ${i.projektnummer}, signal den ${i.datum} ${i.markor}`;
}

function underlagsrad(u: Eskaleringsunderlag | null): string {
  if (u === null) return 'Underlag: inget underlag är fäst vid signalen';
  const datum = u.handelse_datum ?? 'datum saknas';
  const titel = u.titel?.trim();
  return titel
    ? `Underlag: ${ESKALERING_SORTORD[u.sort]} ”${titel}”, ${datum}`
    : `Underlag: ${ESKALERING_SORTORD[u.sort]}, ${datum}`;
}

/** Den fasta mallen, tio rader. Bara signalens värden sätts in. */
export function eskaleringText(i: {
  fras: string; klausul: string | null; datum: string; underlag: Eskaleringsunderlag | null;
}): string {
  const klausul = i.klausul?.trim();
  return [
    'Hej,',
    '',
    'Jag lyfter en fråga om uppdragets omfattning till styrgruppen.',
    '',
    `Det som sades: ”${i.fras.trim()}”`,
    klausul ? `Kontraktets klausul: ${klausul}` : 'Kontraktets klausul: anges inte i signalen',
    underlagsrad(i.underlag),
    `Signalen tändes den ${i.datum}.`,
    '',
    'Vänliga hälsningar',
  ].join('\n');
}

/** Utkastet och markören, i den form de fryses i `uppdrag_eskaleringsutkast`. */
export function byggEskaleringsutkast(i: {
  projektnummer: number; lopnummer: number; datum: string; fras: string; klausul: string | null;
  underlag: Eskaleringsunderlag | null; eskalering: string | null;
}): { utkast: Nejutkast; markor: string } {
  const markor = eskaleringMarkor(i.projektnummer, i.lopnummer);
  return {
    utkast: {
      mottagare: eskaleringMottagare(i.eskalering),
      amne: eskaleringAmne({ projektnummer: i.projektnummer, datum: i.datum, markor }),
      text: eskaleringText({ fras: i.fras, klausul: i.klausul, datum: i.datum, underlag: i.underlag }),
    },
    markor,
  };
}
