// Story 6.3, FR-44, UX K11: likviditeten de kommande tre kalendermånaderna i
// styrvyn, direkt efter kostnadstäckningen. Ritar svaret från liquidityByMonth,
// samma funktion som läsåtgärden liquidity_by_month läser (A-8), och räknar
// inget eget: nyckeltalen läser outcome, first_deficit och need_ore, och
// månadstabellen läser bara months. Det obelagda står i en egen tabell i varje
// läge, så att ett lugnt svar aldrig döljer det som inte räknats. Ordningen bär
// telefonformen: nyckeltalen står före månadstabellen, som staplas av husets
// regel. Ren: ingen databas, ingen klocka, ingen egen CSS-klass och inget skript.
import type { LiquidityByMonth } from '../../services/reports.js';
import { amount, chip, farskhetsrad, html, type Raw } from './html.js';

/** Okänt i ord, i husets nollfärg — aldrig 0 kr och aldrig bara ett streck. */
const OKANT = html`<span class="amount amount--nil">Okänt</span>`;

/** Månadens namn ur `ym`, med gemen begynnelsebokstav och utan Intl, så att ingen zon eller klocka läses. */
const MANADER = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
const manad = (ym: string): string => `${MANADER[Number(ym.slice(5, 7)) - 1]!} ${ym.slice(0, 4)}`;

/** Källnamnen för det obelagda, en sluten tabell. Ett id som saknas här visas som id:t självt, så att en ny rad aldrig försvinner. */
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
/**
 * Ett känt namn bryts bara mellan ord, så att kolumnen blir minst lika bred som
 * namnens längsta ord och inget namn delas mitt i. Ett okänt id kan sakna
 * brytpunkt helt och får därför brytas var som helst i stället för att spränga spalten.
 */
const kallnamn = (id: string): Raw | string => (Object.hasOwn(OBELAGDA_KALLNAMN, id)
  ? OBELAGDA_KALLNAMN[id]!
  : html`<span style="overflow-wrap:anywhere">${id}</span>`);

/**
 * Den obelagda tabellens celler. Sidopaddingen är husets 15 px på bred skärm och
 * 8 px i en smal spalt: `cqi` läser `<main>`, husets behållare, så att paddingen
 * följer spalten och inte fönstret, och på 390 px får skälen 30 px till. Ett skäl
 * är ofta tio rader högt där; på första radens baslinje börjar namnet, beloppet
 * och skälet på samma linje i stället för att namnet svävar mitt i raden.
 */
const OBELAGD_CELL = 'padding-inline:clamp(8px,1.5cqi,15px);vertical-align:baseline';

/** Den korta texten per okänd källa, en sluten tabell. Ett id som saknas här får en egen text, så att en ny källa aldrig försvinner. */
const OKANDA_KALLOR: Readonly<Record<string, string>> = {
  kassa_19xx: 'kassan på 19xx har inga bokförda rader',
  leverantorsfakturor: 'leverantörsfakturorna går inte att läsa',
};
const okandKalla = (source: string): string =>
  (Object.hasOwn(OKANDA_KALLOR, source) ? OKANDA_KALLOR[source]! : `källan ${source} går inte att läsa`);

/** Ett nyckeltal i samma form som styrvyns övriga. */
const kpi = (etikett: string, varde: Raw | string): Raw =>
  html`<div class="kpi"><div class="l">${etikett}</div><div class="v">${varde}</div></div>`;

/**
 * Ett saldo med tecknet som text och i den negativa formen. Ett saknat saldo
 * står som Okänt; ett känt saldo i ett ofullständigt svar märks, så att ingen
 * summa läses som fullständig.
 */
const saldo = (ore: number | null, komplett: boolean): Raw => {
  if (ore === null) return OKANT;
  const belopp = amount(ore, { signed: true, unit: false });
  return komplett ? belopp : html`${belopp} <span class="muted">ofullständigt</span>`;
};

/**
 * Ett flöde; det förfallna står i samma cell, så att det följer med beloppet
 * när tabellen staplas. Staplad är cellen en flexrad (etiketten, beloppet, det
 * förfallna), och där kläms det förfallna redan vid 20,00 på 390 px. Cellens
 * `flex-wrap` och radens `flex-basis:100%` ger det en egen rad under beloppet;
 * på bred skärm är cellen en tabellcell och raden inline, och båda är verkningslösa.
 */
const flode = (ore: number, forfallet: number): Raw => forfallet === 0
  ? amount(ore, { unit: false })
  : html`${amount(ore, { unit: false })} <br><span class="muted" style="flex-basis:100%;text-align:right">varav förfallet ${amount(forfallet, { unit: false })}</span>`;

/**
 * Likviditeten per kalendermånad ur `liquidityByMonth`. Nyckeltalen grenar
 * bara på `outcome`: tal vid underskott, ord när inget underskott finns och
 * Okänt när underlaget är ofullständigt, utan att läsa talen. Varje okänd källa,
 * det obelagda och länken till kassaflödet ritas utan filter.
 */
export function likviditet(companyId: string, l: LiquidityByMonth): Raw {
  const [forsta, behov] = l.outcome === 'deficit' && l.first_deficit !== null && l.need_ore !== null
    ? [html`${manad(l.first_deficit.ym)}: ${amount(l.first_deficit.amount_ore)}`, amount(l.need_ore)]
    : l.outcome === 'no_deficit' ? ['Inget underskott', 'Inget'] : [OKANT, OKANT];
  // Fritext ur svaret (skäl, reservationer, okända id) får brytas var som helst
  // (overflow-wrap:anywhere), och nyckeltalen står i en kolumn när två inte ryms
  // med ett sexsiffrigt belopp: husets 158 px rymmer inte 999 999,99 kr i 21 px.
  // Annars är ett skäl, ett id eller ett belopp bredare än spalten på 390 px.
  return html`<h2 style="margin-top:18px">Likviditet de kommande tre månaderna</h2>
    <div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr))">
      ${kpi('Första underskott', forsta)}
      ${kpi('Behov under horisonten', behov)}
    </div>
    ${l.unknown.map((k) => html`<p data-okand-kalla="${k.source}" style="margin:10px 0 0;overflow-wrap:anywhere"><strong>Okänt — ${okandKalla(k.source)}</strong> <span class="muted">${k.reason}</span></p>`)}
    ${l.outcome === 'no_deficit' ? html`<p style="margin:10px 0 0">${chip('Inget underskott de kommande tre månaderna', 'ok', '✓')}</p>` : ''}
    <div class="table-wrap" style="margin-top:14px"><table>
      <caption style="caption-side:top;text-align:left;padding:11px 15px;font-size:12.5px;color:var(--ink-3)">De kommande tre kalendermånaderna från ${l.as_of}${l.complete ? '' : ' — ofullständigt underlag'}</caption>
      <thead><tr><th scope="col">Månad</th><th scope="col" class="num">Ingående medel</th><th scope="col" class="num">Belagda inbetalningar</th><th scope="col" class="num">Belagda utbetalningar</th><th scope="col" class="num">Utgående saldo</th></tr></thead>
      <tbody>
        ${l.months.map((m) => html`<tr><td>${manad(m.ym)}</td><td class="num">${saldo(m.opening_ore, l.complete)}</td><td class="num" style="flex-wrap:wrap">${flode(m.inflow_ore, m.overdue_inflow_ore)}</td><td class="num" style="flex-wrap:wrap">${flode(m.outflow_ore, m.overdue_outflow_ore)}</td><td class="num">${saldo(m.closing_ore, l.complete)}</td></tr>`)}
      </tbody></table></div>
    ${farskhetsrad([`Kassa på 19xx per ${l.as_of} · kundfakturor och leverantörsfakturor per förfallodag · skatter per förfallodag`])}
    <h3 style="margin-top:14px">Räknas inte in — saknar belagd tidpunkt</h3>
    <div class="table-wrap"><table style="min-width:0"><thead><tr><th scope="col" style="${OBELAGD_CELL}">Källa</th><th scope="col" class="num" style="${OBELAGD_CELL}">Belopp</th><th scope="col" style="${OBELAGD_CELL}">Varför</th></tr></thead><tbody>
      ${l.not_counted.map((r) => html`<tr><td style="${OBELAGD_CELL}">${kallnamn(r.id)} <br><span class="muted">${r.side === 'in' ? 'inbetalning' : 'utbetalning'}</span></td><td class="num" style="${OBELAGD_CELL}">${amount(r.amount_ore, { unit: false })}</td><td style="${OBELAGD_CELL};overflow-wrap:anywhere">${r.reason}${r.next_due_date === null ? '' : ` Nästa förfallodag ${r.next_due_date}.`}${r.reservation === null ? '' : html` <br><span class="muted">Underlagets reservation: ${r.reservation}</span>`}</td></tr>`)}
    </tbody></table></div>
    <p style="margin-top:10px"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/cashflow">Kassaflöde & likviditet →</a></p>`;
}
