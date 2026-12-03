// Story 10.6, FR-44, NFR-4: ett märkt tidsförslag avgörs med ett klick.
// Ren regel utan databas: den avgör bara om en tidpost är ett förslag som
// Hermes märkt som möjlig dubblett eller möjlig felroutning.

/**
 * Hermes markeringar i `reasoning` (Story 10.3: `dubblettext`, `analystext`
 * och `felroutningstext` i projektregistrering.py, `_dubblettext` i
 * tid_forslag.py). Listan är sluten: en ny markering i Hermes kräver en ny rad
 * här, och utan den är förslaget omärkt och kräver orsak som förut.
 */
export const FORSLAGSMARKERINGAR = Object.freeze(['Möjlig dubblett:', 'Möjlig felroutning:'] as const);

/**
 * Orsaken som vyns förslagskö skriver när David ignorerar ett märkt förslag
 * utan egna ord. Den är en vanlig skriven orsak och syns på posten i efterhand.
 */
export const MARKERAD_ORSAK = 'Märkt möjlig dubblett eller felroutning — ignorerad med ett klick i förslagskön';

/**
 * Sant bara för ett förslag med hög osäkerhet vars motivering innehåller en av
 * markeringarna. Jämförelsen är skiftlägeskänslig och utan normalisering:
 * Hermes skriver prefixen exakt, efter förslagets grundtext.
 */
export function arMarktForslag(post: {
  status: string; uncertainty: string | null; reasoning: string | null;
}): boolean {
  if (post.status !== 'forslag' || post.uncertainty !== 'hog' || post.reasoning === null) return false;
  const reasoning = post.reasoning;
  return FORSLAGSMARKERINGAR.some((markering) => reasoning.includes(markering));
}
