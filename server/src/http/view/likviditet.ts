// Story 6.3, FR-44, UX K11: likviditeten de kommande tre kalendermånaderna i
// styrvyn, direkt under kostnadstäckningen. Schablonen ovanför är periodlös;
// här står bara det som har en belagd tidpunkt, månad för månad, och svaret på
// om saldot går under noll och hur mycket som behövs. Nyckeltalen står först,
// så att de står först också när månadstabellen staplas på telefonbredd. Det
// som saknar belagd tidpunkt står i en egen tabell och når aldrig en månad.
// Vyn räknar inget: allt läses ur svaret från `liquidityByMonth`, samma svar
// som läsåtgärden `liquidity_by_month` returnerar (A-8). Ren: ingen databas,
// ingen klocka, ingen egen CSS-klass och inget skript.
import type { LiquidityByMonth } from '../../services/reports.js';
import { amount, chip, farskhetsrad, html, type Raw } from './html.js';

/** Okänt i ord, i husets nollfärg — aldrig 0 kr. Samma form som kostnadstäckningens. */
const OKANT = html`<span class="amount amount--nil">Okänt</span>`;

/**
 * Den korta texten för en okänd källa i svarets `unknown`, en sluten tabell.
 * Ett id som saknas här får en egen text med id:t, så att en ny källa aldrig
 * försvinner ur raden under nyckeltalen.
 */
const OKANDA_KALLOR: Readonly<Record<string, string>> = {
  kassa_19xx: 'kassan på 19xx har inga bokförda rader',
  leverantorsfakturor: 'leverantörsfakturorna går inte att läsa',
};

/** Månaderna utskrivna med gemen begynnelsebokstav (arkitekturen, «Tid»); ingen Intl och ingen klocka. */
const MANADER = [
  'januari', 'februari', 'mars', 'april', 'maj', 'juni',
  'juli', 'augusti', 'september', 'oktober', 'november', 'december',
] as const;

/**
 * Källnamnen för det obelagda, en sluten tabell över id:na i svarets
 * `not_counted`. Modulen läser bara svaret och importerar inte domänens lista;
 * ett id som saknas här visas som id:t självt, så att en ny rad aldrig försvinner.
 */
const OBELAGDA_KALLNAMN: Readonly<Record<string, string>> = {
  abonnemang: 'Abonnemang utan ställd faktura',
  ofakturerad_tid: 'Ofakturerad tid',
  rot_rut_1513: 'ROT/RUT-fordran (1513)',
  ovriga_fordringar_15_16: 'Övriga kortfristiga fordringar (1500–1699)',
  moms_26xx: 'Momsnettot (26xx)',
  agi_rest_2710_2730: 'Restsaldot på 2710/2730',
  bolagsskatt: 'Bolagsskatt, uppskattad',
  skatteskulder_25xx: 'Skatteskulder (2500–2599)',
  semesterloner_2920: 'Upplupna semesterlöner (2920)',
  ovriga_kortfristiga_2890: 'Övriga kortfristiga skulder (2890–2899)',
  ovriga_skulder_24_29: 'Övriga kortfristiga skulder (2400–2999)',
};

/** `2026-11` → *november 2026*. */
const manad = (ym: string): string => `${MANADER[Number(ym.slice(5, 7)) - 1]!} ${ym.slice(0, 4)}`;

/** Ett nyckeltal i samma form som styrvyns egna (`kpiCell` i routes-modulen). */
const nyckeltal = (etikett: string, varde: Raw | string): Raw =>
  html`<div class="kpi"><div class="l">${etikett}</div><div class="v">${varde}</div></div>`;

/**
 * Ett flöde i månaden, med det förfallna under beloppet i samma cell. Ett
 * omslutande span, eftersom den staplade cellen är en flexrad: utan det sprids
 * beloppet och tillägget isär i stället för att stå under varandra.
 */
const flode = (ore: number, forfallet: number): Raw => forfallet === 0
  ? amount(ore, { unit: false })
  : html`<span>${amount(ore, { unit: false })} <br><span class="muted">varav förfallet ${amount(forfallet, { unit: false })}</span></span>`;

/**
 * Ett saldo med tecknet som text; negativt bär husets negativa form. Okänt
 * står i ord, och ett känt saldo i ett ofullständigt svar märks, så att ingen
 * summa presenteras som fullständig. Omslutet av samma skäl som flödet.
 */
const saldo = (ore: number | null, komplett: boolean): Raw => ore === null
  ? OKANT
  : komplett
    ? amount(ore, { signed: true, unit: false })
    : html`<span>${amount(ore, { signed: true, unit: false })} <span class="muted">ofullständigt</span></span>`;

/** Raden under nyckeltalen: varje okänd källa i ord, det lugna chippet, eller ingenting vid underskott. */
function lageIOrd(l: LiquidityByMonth): Raw | string {
  if (l.outcome === 'no_deficit') {
    return html`<p style="margin:10px 0 0">${chip('Inget underskott de kommande tre månaderna', 'ok', '✓')}</p>`;
  }
  if (l.outcome !== 'unknown') return '';
  return html`${l.unknown.map((u) => html`<p data-okand-kalla="${u.source}" style="margin:10px 0 0"><strong>Okänt — ${
    Object.hasOwn(OKANDA_KALLOR, u.source) ? OKANDA_KALLOR[u.source]! : `källan ${u.source} går inte att läsa`
  }</strong> <span class="muted">${u.reason}</span></p>`)}`;
}

/**
 * Likviditeten per kalendermånad ur svaret från `liquidityByMonth`. Nyckeltalen
 * läser `outcome`, `first_deficit` och `need_ore`; månadstabellen läser bara
 * `months`, och den obelagda tabellen bara `not_counted`, en rad per element och
 * utan filter. Bolaget behövs bara för länken till kassaflödesvyn.
 */
export function likviditet(companyId: string, l: LiquidityByMonth): Raw {
  // Grenen läser bara utfallet: ett okänt svar visar aldrig ett tal, vad
  // `need_ore` eller `first_deficit` än bär.
  const [forsta, behov]: [Raw | string, Raw | string] =
    l.outcome === 'deficit' && l.first_deficit !== null && l.need_ore !== null
      ? [html`${manad(l.first_deficit.ym)}: ${amount(l.first_deficit.amount_ore)}`, amount(l.need_ore)]
      : l.outcome === 'no_deficit' ? ['Inget underskott', 'Inget'] : [OKANT, OKANT];
  return html`<h2 style="margin-top:18px">Likviditet de kommande tre månaderna</h2>
    <div class="kpi-grid">
      ${nyckeltal('Första underskott', forsta)}
      ${nyckeltal('Behov under horisonten', behov)}
    </div>
    ${lageIOrd(l)}
    <div class="table-wrap" style="margin-top:14px"><table>
      <caption style="caption-side:top;text-align:left;padding:11px 15px 0;color:var(--ink-3);font-size:12.5px">De kommande tre kalendermånaderna från ${l.as_of}${l.complete ? '' : ' — ofullständigt underlag'}</caption>
      <thead><tr><th scope="col">Månad</th><th scope="col" class="num">Ingående medel</th><th scope="col" class="num">Belagda inbetalningar</th><th scope="col" class="num">Belagda utbetalningar</th><th scope="col" class="num">Utgående saldo</th></tr></thead><tbody>
      ${l.months.map((m) => html`<tr><td>${manad(m.ym)}</td><td class="num">${saldo(m.opening_ore, l.complete)}</td><td class="num">${flode(m.inflow_ore, m.overdue_inflow_ore)}</td><td class="num">${flode(m.outflow_ore, m.overdue_outflow_ore)}</td><td class="num">${saldo(m.closing_ore, l.complete)}</td></tr>`)}
    </tbody></table></div>
    ${farskhetsrad([`Kassa på 19xx per ${l.as_of} · kundfakturor och leverantörsfakturor per förfallodag · skatter per förfallodag`])}
    <h3 style="margin-top:14px">Räknas inte in — saknar belagd tidpunkt</h3>
    <div class="table-wrap"><table style="min-width:0"><thead><tr><th scope="col">Källa</th><th scope="col" class="num">Belopp</th><th scope="col">Varför</th></tr></thead><tbody>
      ${l.not_counted.map((r) => html`<tr><td>${Object.hasOwn(OBELAGDA_KALLNAMN, r.id) ? OBELAGDA_KALLNAMN[r.id]! : r.id} <br><span class="muted">${r.side === 'in' ? 'inbetalning' : 'utbetalning'}</span></td><td class="num">${amount(r.amount_ore, { unit: false })}</td><td>${r.reason}${r.next_due_date !== null ? ` Nästa förfallodag ${r.next_due_date}.` : ''}${r.reservation !== null ? html` <br><span class="muted">Underlagets reservation: ${r.reservation}</span>` : ''}</td></tr>`)}
    </tbody></table></div>
    <p style="margin-top:10px"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/cashflow">Kassaflöde & likviditet →</a></p>`;
}
