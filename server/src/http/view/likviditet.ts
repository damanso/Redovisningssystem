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
const kallnamn = (id: string): string => (Object.hasOwn(OBELAGDA_KALLNAMN, id) ? OBELAGDA_KALLNAMN[id]! : id);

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

/** Ett flöde; det förfallna står i samma cell, så att det följer med beloppet när tabellen staplas. */
const flode = (ore: number, forfallet: number): Raw => forfallet === 0
  ? amount(ore, { unit: false })
  : html`${amount(ore, { unit: false })} <br><span class="muted">varav förfallet ${amount(forfallet, { unit: false })}</span>`;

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
  return html`<h2 style="margin-top:18px">Likviditet de kommande tre månaderna</h2>
    <div class="kpi-grid">
      ${kpi('Första underskott', forsta)}
      ${kpi('Behov under horisonten', behov)}
    </div>
    ${l.unknown.map((k) => html`<p data-okand-kalla="${k.source}" style="margin:10px 0 0"><strong>Okänt — ${okandKalla(k.source)}</strong> <span class="muted">${k.reason}</span></p>`)}
    ${l.outcome === 'no_deficit' ? html`<p style="margin:10px 0 0">${chip('Inget underskott de kommande tre månaderna', 'ok', '✓')}</p>` : ''}
    <div class="table-wrap" style="margin-top:14px"><table>
      <caption style="caption-side:top;text-align:left;padding:11px 15px;font-size:12.5px;color:var(--ink-3)">De kommande tre kalendermånaderna från ${l.as_of}${l.complete ? '' : ' — ofullständigt underlag'}</caption>
      <thead><tr><th scope="col">Månad</th><th scope="col" class="num">Ingående medel</th><th scope="col" class="num">Belagda inbetalningar</th><th scope="col" class="num">Belagda utbetalningar</th><th scope="col" class="num">Utgående saldo</th></tr></thead>
      <tbody>
        ${l.months.map((m) => html`<tr><td>${manad(m.ym)}</td><td class="num">${saldo(m.opening_ore, l.complete)}</td><td class="num">${flode(m.inflow_ore, m.overdue_inflow_ore)}</td><td class="num">${flode(m.outflow_ore, m.overdue_outflow_ore)}</td><td class="num">${saldo(m.closing_ore, l.complete)}</td></tr>`)}
      </tbody></table></div>
    ${farskhetsrad([`Kassa på 19xx per ${l.as_of} · kundfakturor och leverantörsfakturor per förfallodag · skatter per förfallodag`])}
    <h3 style="margin-top:14px">Räknas inte in — saknar belagd tidpunkt</h3>
    <div class="table-wrap"><table style="min-width:0"><thead><tr><th scope="col">Källa</th><th scope="col" class="num">Belopp</th><th scope="col">Varför</th></tr></thead><tbody>
      ${l.not_counted.map((r) => html`<tr><td>${kallnamn(r.id)} <br><span class="muted">${r.side === 'in' ? 'inbetalning' : 'utbetalning'}</span></td><td class="num">${amount(r.amount_ore, { unit: false })}</td><td>${r.reason}${r.next_due_date === null ? '' : ` Nästa förfallodag ${r.next_due_date}.`}${r.reservation === null ? '' : html` <br><span class="muted">Underlagets reservation: ${r.reservation}</span>`}</td></tr>`)}
    </tbody></table></div>
    <p style="margin-top:10px"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/cashflow">Kassaflöde & likviditet →</a></p>`;
}
