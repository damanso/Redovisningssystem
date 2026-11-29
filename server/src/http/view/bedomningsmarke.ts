// Story 6.5 (FR-21, NFR-8): bedömningens status, ritad på ett ställe.
//
// Ett läge som bara bärs av färg går inte att läsa i svartvitt, i
// högkontrastläge eller för den som inte skiljer grönt från rött (WCAG 1.4.1).
// UX-specifikationens Bevis 3 kräver därför minst två av tre bärare och alltid
// ordet: färgen genom chippets slag, formen genom symbolen och ordet utskrivet.
// Förut ritades läget av två tabeller, och Risk och Ur spår delade samma
// utropstecken, så formen skilde dem inte åt. Saknad bedömning stod som en
// varning och läste som ett fel.
//
// Formerna är en sluten geometri: fylld cirkel, triangel, kvadrat och tom
// cirkel. De går att skilja åt utan färg och utan att läsa ordet, och den tomma
// cirkeln säger att inget är satt utan att likna något av de tre lägena.
//
// Filen är en ren funktion av sina argument: ingen databas, ingen klocka, inget
// nät, ingen egen stil och inget skript. Chippet är kanons `chip`, så symbolen
// står dold för skärmläsaren och ordet bär betydelsen.
import { chip, type Raw } from './html.js';
import { INGEN_BEDOMNING_SATT } from '../../lib/bedomningsrytm.js';
import { BEDOMNINGSLAGEN, type Bedomningslage } from '../../services/uppdragBedomning.js';

/** Ett statusvärdes tre bärare: form, ord och chippets slag (färgen). */
export type Bedomningsmarke = { symbol: string; ord: string; kind: 'ok' | 'warn' | 'neg' | 'muted' };

/**
 * De tre lägena i skalans ordning (`BEDOMNINGSLAGEN`) och saknad bedömning.
 * Saknad är dämpad och bär tomlägets egna ord, så den varken ser grön ut eller
 * som ett fel.
 */
export const BEDOMNINGSMARKE: Readonly<Record<Bedomningslage | 'saknad', Bedomningsmarke>> = {
  pa_spar: { symbol: '●', ord: 'På spår', kind: 'ok' },
  risk: { symbol: '▲', ord: 'Risk', kind: 'warn' },
  ur_spar: { symbol: '■', ord: 'Ur spår', kind: 'neg' },
  saknad: { symbol: '○', ord: INGEN_BEDOMNING_SATT, kind: 'muted' },
};

/**
 * Den enda funktionen i modulen som ritar en bedömnings läge som status.
 * `null` är saknad bedömning. Ett värde utanför skalan ritas som det står,
 * dämpat och utan symbol: aldrig grönt och aldrig som saknat. Kolumnens CHECK
 * i 0068 tillåter bara de tre lägena, så grenen är samma reserv som
 * `statusChip` har för ett okänt databasvärde.
 */
export function bedomningsmarke(lage: string | null): Raw {
  if (lage === null) return chip(BEDOMNINGSMARKE.saknad.ord, 'muted', BEDOMNINGSMARKE.saknad.symbol);
  const kand = (BEDOMNINGSLAGEN as readonly string[]).includes(lage);
  if (!kand) return chip(lage, 'muted');
  const m = BEDOMNINGSMARKE[lage as Bedomningslage];
  return chip(m.ord, m.kind, m.symbol);
}
