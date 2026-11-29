// CRM E6: den ekonomiska styrvyn.
//
// Beställarens fråga, ordagrant: "Hur ligger vi till i pipen, och vad behöver
// jag göra i förhållande till min ARR för att säkra en flytande ekonomi?"
//
// Kontrollytetestet: kan han se läget UTAN att fråga? En siffra han måste be om
// är en konversation, inte en kontrollyta. Därför räknas allt fram ur bokförda
// verifikat, obetalda fakturor, abonnemang och ofakturerad tid — inget matas in.
//
// Koncentrationen ska SYNAS, inte döljas: ~75 % av omsättningen kommer i dag
// från en kund. Det är den enskilt största risken i bolaget och den ska stå
// högst upp, inte gömmas i en rapportbilaga.
import type { PoolClient } from 'pg';
import { assertSafeOre, type Ore } from '../domain/money.js';
import type { DealSnapshotStatus } from '../lib/crmRules.js';
import { openDeals } from './crmDeals.js';
import { monthlyRevenue, recurringMonthOre } from './reports.js';
import { unbilledTimeReport } from './timeReports.js';

export interface SteeringOverview {
  as_of: string;
  revenue: {
    months: { ym: string; revenue_ore: number; expense_ore: number }[];
    total_12m_ore: number;
    avg_month_ore: number;
    last3_avg_ore: number;
  };
  cost: { total_12m_ore: number; avg_month_ore: number };
  concentration: {
    customers: { customer_id: string; name: string; net_ore: number; share_permille: number }[];
    top_share_permille: number | null;
  };
  coverage: {
    receivables_ore: number;
    unbilled_time_ore: number;
    recurring_month_ore: number;
    known_next_3_months_ore: number;
    months_covered: number | null;
    gap_ore: number | null;
  };
  pipeline: SteeringPipeline;
}

const round = (n: number): number => Math.round(n);

/**
 * Täckningsgapet (FR-41): schablonen minus tre månaders kostnad, i den
 * ordningen — positivt är överskott, negativt är vad som saknas. Utan bokförd
 * kostnad (eller ett snitt som avrundats till noll) finns inget att jämföra
 * med, och då är gapet okänt: ett gap räknat mot noll vore ett överskott som
 * ingen kostnad står bakom. Samma villkor som `months_covered`.
 */
export function coverageGapOre(known3: Ore, avgCostOre: Ore): Ore | null {
  if (avgCostOre <= 0) return null;
  return assertSafeOre(known3 - 3 * avgCostOre);
}

/**
 * Pipen i styrvyns svar (FR-41, A-8): de öppna affärernas läge ur
 * affärsläsningen. I det okända läget är talen null till typen, så att ett
 * okänt läge aldrig kan ritas som 0 kr; i lägena ok och tomt är de heltal.
 */
export type SteeringPipeline =
  | { status: 'unknown'; observed_at: string | null; open_value_ore: null; open_count: null; unknown_value_count: null }
  | { status: 'ok' | 'empty'; observed_at: string; open_value_ore: Ore; open_count: number; unknown_value_count: number };

/**
 * Sammanfattar affärsläsningen till pipen, rent. Läget kommer ur grinden i
 * läsningen och sätts aldrig om här; utan tidpunkt finns ingen ögonblicksbild att
 * stå för, så då är pipen okänd. Tomt läser inte listan. Summan är bara de kända
 * värdena (epikens lydelse), och affärerna utan värde räknas för sig i stället
 * för att läsas som noll.
 */
export function pipelineSummary(l: {
  status: DealSnapshotStatus;
  observed_at: string | null;
  deals: readonly { value_ore: number | null }[];
}): SteeringPipeline {
  if (l.status === 'unknown' || l.observed_at === null) {
    return { status: 'unknown', observed_at: l.observed_at, open_value_ore: null, open_count: null, unknown_value_count: null };
  }
  if (l.status === 'empty') {
    return { status: 'empty', observed_at: l.observed_at, open_value_ore: 0, open_count: 0, unknown_value_count: 0 };
  }
  const known = l.deals.flatMap((d) => (d.value_ore === null ? [] : [d.value_ore]));
  return {
    status: 'ok',
    observed_at: l.observed_at,
    open_value_ore: assertSafeOre(known.reduce((s, v) => s + v, 0)),
    open_count: l.deals.length,
    unknown_value_count: l.deals.length - known.length,
  };
}

export async function steeringOverview(
  client: PoolClient, companyId: string, opts: { as_of?: string; now?: Date } = {},
): Promise<SteeringOverview> {
  const now = opts.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const asOf = opts.as_of ?? today;
  const months = (await monthlyRevenue(client, companyId, asOf)).map((m) => ({
    ym: m.ym, revenue_ore: Number(m.revenue_ore), expense_ore: Number(m.expense_ore),
  }));
  const total12 = months.reduce((s, m) => s + m.revenue_ore, 0);
  const cost12 = months.reduce((s, m) => s + m.expense_ore, 0);
  const last3 = months.slice(-3);

  // Koncentration ur BOKFÖRDA fakturor senaste 12 månaderna. Utkast är inte
  // intäkt, och en risk som räknas på förhoppningar är ingen risk — den är en
  // önskelista.
  const conc = await client.query<{ customer_id: string; name: string; net_ore: string }>(
    `SELECT i.customer_id, c.name, sum(i.subtotal_ore) AS net_ore
     FROM invoices i JOIN customers c ON c.id = i.customer_id AND c.company_id = i.company_id
     WHERE i.company_id = $1 AND i.voucher_id IS NOT NULL AND i.status <> 'cancelled'
       AND i.invoice_date > $2::date - interval '12 months' AND i.invoice_date <= $2::date
     GROUP BY i.customer_id, c.name ORDER BY sum(i.subtotal_ore) DESC`,
    [companyId, asOf],
  );
  const concTotal = conc.rows.reduce((s, r) => s + Number(r.net_ore), 0);
  const customers = conc.rows.map((r) => ({
    customer_id: r.customer_id,
    name: r.name,
    net_ore: Number(r.net_ore),
    share_permille: concTotal > 0 ? round((Number(r.net_ore) * 1000) / concTotal) : 0,
  }));

  // Täckning: pengar som redan är intjänade eller avtalade, inte hoppade på.
  const receivables = await client.query<{ ore: string }>(
    `SELECT COALESCE(sum(i.total_ore - COALESCE(i.paid_amount_ore, 0)), 0) AS ore
     FROM invoices i
     WHERE i.company_id = $1 AND i.voucher_id IS NOT NULL
       AND i.status NOT IN ('paid', 'cancelled')`,
    [companyId],
  );
  // Ofakturerad tid — hämtad ur den ENDA definitionen (services/timeReports.ts),
  // inte ur en egen SQL-formel. Den gamla formeln här räknade `billable AND NOT
  // invoiced` utan avtalstaxa och utan tidspostens livscykel: ett AI-förslag
  // ingen godkänt räknades som intjänade pengar, och en post på en avtalsdel med
  // egen taxa värderades till uppdragets. Två formler för samma fråga ger två
  // tal, och då är minst ett fel utan att någon vet vilket.
  const unbilledReport = await unbilledTimeReport(client, companyId, { to: asOf });
  // Abonnemangens värde per månad ur den ENDA definitionen (reports.ts), som
  // likviditetens obelagda abonnemang också läser.
  const recurringMonth = await recurringMonthOre(client, companyId, asOf);

  const receivablesOre = Number(receivables.rows[0]!.ore);
  const unbilledOre = unbilledReport.totals.amount_ore;
  const known3 = receivablesOre + unbilledOre + recurringMonth * 3;
  const avgCost = cost12 > 0 ? round(cost12 / 12) : 0;
  // Pipen läses efter schablonen och gapet och ingår aldrig i dem (FR-41).
  // Ögonblicksbilden beskriver nuläget, så den läses bara när as_of är dagens
  // datum enligt samma klocka som grinden i `openDeals`, det enda stället som
  // avgör färskheten. En annan dag ger okänd pipe utan tidpunkt.
  const pipeline = asOf === today
    ? pipelineSummary(await openDeals(client, companyId, now))
    : pipelineSummary({ status: 'unknown', observed_at: null, deals: [] });

  return {
    as_of: asOf,
    revenue: {
      months,
      total_12m_ore: total12,
      avg_month_ore: round(total12 / 12),
      last3_avg_ore: last3.length ? round(last3.reduce((s, m) => s + m.revenue_ore, 0) / last3.length) : 0,
    },
    cost: { total_12m_ore: cost12, avg_month_ore: avgCost },
    concentration: { customers, top_share_permille: customers[0]?.share_permille ?? null },
    coverage: {
      receivables_ore: receivablesOre,
      unbilled_time_ore: unbilledOre,
      recurring_month_ore: recurringMonth,
      known_next_3_months_ore: known3,
      // Hur många månaders kostnader den kända täckningen räcker till. Utan
      // kostnader i bokföringen finns inget att dela med — då är svaret okänt,
      // inte "oändligt".
      months_covered: avgCost > 0 ? Math.round((known3 / avgCost) * 10) / 10 : null,
      gap_ore: coverageGapOre(known3, avgCost),
    },
    pipeline,
  };
}
