// Story 7.5, FR-41, UX K10: pipen på egen rad i styrvyn, direkt efter
// kostnadstäckningen och märkt för vad den är — inte intäkt, och aldrig inräknad.
// Den står i en egen tabell och inte som en rad i kostnadstäckningens, eftersom
// den är osäker: en rad i samma tabell hade kunnat läsas som en del av
// schablonen. Läget kommer ur styrvyns svar, och okänt står som Okänt i ord med
// tidpunkten, aldrig som 0 kr. Två kolumner med förklaringen under radnamnet,
// som kostnadstäckningen, så att beloppet ryms på telefonbredd utan att tabellen
// staplas. Ren: ingen databas, ingen klocka, ingen egen CSS-klass och inget skript.
import type { SteeringPipeline } from '../../services/steering.js';
import { amount, farskhetstid, html, type Raw } from './html.js';

/** Okänt i ord, i husets nollfärg — aldrig 0 kr och aldrig bara ett streck. */
const OKANT = html`<span class="amount amount--nil">Okänt</span>`;

/** Märkningen som står på raden i varje läge. */
const INTE_INTAKT = 'Inte intäkt — räknas inte in';

/** Antalet med singular för en affär, och hur många av dem som saknar värde. */
const antal = (n: number, utanVarde: number): string =>
  `${n} ${n === 1 ? 'affär' : 'affärer'}, varav ${utanVarde} utan värde`;

/**
 * Pipens tabell ur styrvyns svar. Vyn räknar inget: värdet, antalen och läget
 * läses ur svaret. När varje affär saknar värde är summan okänd, inte noll, och
 * står som Okänt fast svaret bär 0. Tidpunkten visas bara i det okända läget,
 * där den är skälet.
 */
export function pipen(companyId: string, p: SteeringPipeline, idag: string): Raw {
  let lage: Raw | string;
  let varde: Raw;
  switch (p.status) {
    case 'ok':
      lage = antal(p.open_count, p.unknown_value_count);
      varde = p.open_count > 0 && p.open_count === p.unknown_value_count ? OKANT : amount(p.open_value_ore, { unit: false });
      break;
    case 'empty':
      lage = 'Ingen öppen affär med affärsetiketten';
      varde = amount(0, { unit: false });
      break;
    case 'unknown':
      lage = p.observed_at === null
        ? 'Okänt — affärerna har aldrig lästs'
        : html`Okänt — affärerna har inte lästs sedan <time datetime="${p.observed_at}">${farskhetstid(p.observed_at, idag)}</time>`;
      varde = OKANT;
      break;
    default: {
      // Ett fjärde läge ger ett typfel här, aldrig en rad med fel tal.
      const okantLage: never = p;
      throw new Error(`pipen fick ett okänt läge: ${JSON.stringify(okantLage)}`);
    }
  }
  return html`<div class="table-wrap"><table style="min-width:0"><thead><tr><th scope="col">Pipen</th><th scope="col" class="num">Värde</th></tr></thead><tbody>
      <tr><td>Öppna affärer<br><span class="muted">${lage} · ${INTE_INTAKT}</span></td><td class="num">${varde}</td></tr>
    </tbody></table></div>
    <p class="muted" style="font-size:12.5px;margin-top:10px"><a href="/app/c/${companyId}/affarer">Affärer →</a></p>`;
}
