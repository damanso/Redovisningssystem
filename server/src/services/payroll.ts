// Fas A14 + K1: lön & HR. Anställda + lönebesked. En lönekörning beräknar
// brutto, preliminärskatt och arbetsgivaravgifter, och bokför. Skatten slås
// upp i Skatteverkets tabell 30 (årsversionerad, se domain/taxTable30); ett år
// utan tabell ger ett fel i stället för en reservberäkning (Story 4.1), och en
// manuell jämkning per lönebesked går alltid före. Belopp i heltal ören.
import type { PoolClient } from 'pg';
import { bankDayOnOrBefore, defaultPaymentDate } from '../domain/bankdays.js';
import { hasTaxTable, historicalTaxOre, table30TaxOre } from '../domain/taxTable30.js';
import { BadRequestError, ConflictError, NotFoundError, ReferenceNotFoundError } from '../lib/errors.js';
import { resolveFiscalYearForDate } from './accounting/fiscalYears.js';
import { getVoucher, isVoucherReversed, postVoucher, type VoucherLineInput } from './accounting/vouchers.js';
import { writeAudit } from './auditService.js';

// Standardkonton (BAS) för lön.
const SALARY_EXPENSE = 7010;         // Löner
const BANK_ACCOUNT = 1930;           // Företagskonto
const TAX_ACCOUNT = 2510;            // Skatteskulder (kontantmetodens skattekontobetalning)
const EMPLOYEE_TAX_LIABILITY = 2710; // Personalskatt (avdragen skatt att betala)
const EMPLOYER_CONTRIBUTION_EXPENSE = 7510;   // Lagstadgade sociala avgifter (kostnad)
const EMPLOYER_CONTRIBUTION_LIABILITY = 2731; // Avräkning lagstadgade sociala avgifter (0067)
const ROUNDING_ACCOUNT = 3740;       // Öres- och kronutjämning

/**
 * LOC-355: brytpunkten mellan de två bokföringsmetoderna.
 *
 * FRÅN OCH MED den här perioden bokförs lönen med BRUTTOMETODEN: kostnaden och
 * skuldkontona i samma verifikat vid utbetalningen (bookPayslip), och
 * skattekontobetalningen tömmer exakt de skuldkontona (bookPayrollTax). Utan
 * skuldraderna saknades löneskulden i balansräkningen — ett K2-fel som växer
 * över ett årsskifte och som hittills krävt manuell rättning (A53+A54).
 *
 * FÖRE den här perioden gäller KONTANTMETODEN oförändrat: nettolönen mot 1930
 * vid utbetalningen, skatt + avgift mot 2510 månaden efter. Redan bokförda
 * verifikat rättas ALDRIG retroaktivt av koden — historiken mars–augusti är
 * rättad en gång, för hand, via A53+A54.
 */
export const GROSS_METHOD_FROM_PERIOD = '2026-09';

/** Perioder är 'YYYY-MM' och jämförs därför korrekt som text. */
function usesGrossMethod(period: string): boolean {
  return period >= GROSS_METHOD_FROM_PERIOD;
}

/**
 * Nollrader finns inte i ett verifikat: postVoucher kräver att exakt en av
 * debet/kredit är positiv per rad. En lönepost kan sakna skatt (jämkning till
 * 0) och en öresdifferens är oftast just 0 — de raderna ska då inte skrivas.
 */
// Tar bort rader som ar NOLL. Inte rader som ar "inte positiva".
//
// 2026-09-07, korsvis granskning (gpt-6-astra) av beslut #107: villkoret stod
// `> 0`, vilket ocksa kastar bort en NEGATIV rad. Namnet sade noll, koden sade
// icke-positiv, och en tappad rad i ett verifikat ar en tyst obalans.
//
// Verifierat samma dag: negativa belopp gar inte att na i dag — anropsstallena
// bygger oresraden med `rounding < 0 ? -rounding : 0` och API-schemat
// (http/routes/accounting.ts) kraver `nonnegative()`. Fyndet var alltso latent,
// inte aktivt. Det lagas anda: en fälla som ligger och vantar pa nasta
// rattelseverifikat kostar ingenting att ta bort nu.
//
// Det som SKYDDAR mot en tappad rad ar inte den har raden utan balansprovet i
// server/test/payroll-payment.test.ts, som mater verifikatets egna rader.
function withoutZeroLines(lines: VoucherLineInput[]): VoucherLineInput[] {
  return lines.filter((l) => (l.debit_ore ?? 0) !== 0 || (l.credit_ore ?? 0) !== 0);
}

// Arbetsgivaravgift i promille (31,42 % = 3142). En förenkling: full avgift;
// nedsättningar (t.ex. för unga/regionalt) hanteras inte.
export const EMPLOYER_CONTRIBUTION_PERMILLE = 3142;

// Semesterersättning enligt semesterlagens procentregel.
export const VACATION_PAY_PERMILLE = 1200; // 12 %

export interface CreateEmployeeInput {
  name: string; personnummer?: string; email?: string;
  monthly_salary_ore: number; tax_rate?: number; employment_type?: string;
}

/** Beräknar lönekomponenterna för ett bruttobelopp och en skattesats (%). */
export function computePayroll(grossOre: number, taxRatePercent: number): {
  gross_ore: number; tax_ore: number; net_ore: number; employer_contribution_ore: number;
} {
  const tax = Math.round((grossOre * taxRatePercent) / 100);
  const net = grossOre - tax;
  const employer = Math.round((grossOre * EMPLOYER_CONTRIBUTION_PERMILLE) / 10000);
  return { gross_ore: grossOre, tax_ore: tax, net_ore: net, employer_contribution_ore: employer };
}

export type TaxSource = 'table30' | 'manual' | 'historical';

/**
 * Preliminärskatt för ett lönebesked utan manuell jämkning. Exakt tre utgångar:
 *   1. Historiskt faktiskt avdrag för perioden (Tillägg 1: perioder som
 *      betalades med ett äldre års tabellvärde ska spegla vad som hände —
 *      bank + huvudbok — och aldrig räknas om retroaktivt).
 *   2. Tabell 30 för utbetalningsårets tabell.
 *   3. Ett BadRequestError: tax_table_missing när året saknar tabell och
 *      tax_table_no_row när beloppet saknar rad i årets tabell.
 * Ett år utan tabell får aldrig en reservberäkning (FR-16, Story 4.1); vägen
 * för det året är jämkningen (tax_ore), som anroparen prövar före funktionen.
 */
export function computePayslipTax(
  grossOre: number, year: number, period?: string,
): { tax_ore: number; tax_source: TaxSource } {
  if (period !== undefined) {
    const historical = historicalTaxOre(period, grossOre);
    if (historical !== null) return { tax_ore: historical, tax_source: 'historical' };
  }
  if (!hasTaxTable(year)) {
    throw new BadRequestError(
      'tax_table_missing',
      `Skattetabell 30 för ${year} finns inte i systemet. Ange skatten som jämkning (tax_ore) eller lägg in årets tabell.`,
      { year, table: 30 },
    );
  }
  const tableTax = table30TaxOre(year, grossOre);
  if (tableTax === null) {
    // Samma avrundning till hela kronor som tabellen gör.
    const grossKr = Math.round(grossOre / 100);
    throw new BadRequestError(
      'tax_table_no_row',
      `Skattetabell 30 för ${year} har ingen rad för ${grossKr} kr.`,
      { year, gross_kr: grossKr },
    );
  }
  return { tax_ore: tableTax, tax_source: 'table30' };
}

export async function createEmployee(
  client: PoolClient, companyId: string, userId: string, input: CreateEmployeeInput,
): Promise<Record<string, unknown>> {
  if (input.monthly_salary_ore < 0) throw new BadRequestError('invalid_salary', 'lön kan inte vara negativ');
  const r = await client.query<{ id: string }>(
    `INSERT INTO employees (company_id, name, personnummer, email, monthly_salary_ore, tax_rate, employment_type, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [companyId, input.name, input.personnummer ?? null, input.email ?? null,
      input.monthly_salary_ore, input.tax_rate ?? 30, input.employment_type ?? 'tillsvidare', userId],
  );
  const id = r.rows[0]!.id;
  await writeAudit(client, { companyId, userId, action: 'employee.created', entityType: 'employee', entityId: id, details: { name: input.name } });
  return getEmployee(client, companyId, id);
}

export async function getEmployee(client: PoolClient, companyId: string, id: string): Promise<Record<string, unknown>> {
  const r = await client.query(
    `SELECT id, name, personnummer, email, monthly_salary_ore, tax_rate, employment_type, active
     FROM employees WHERE id = $1 AND company_id = $2`, [id, companyId],
  );
  if (!r.rows[0]) throw new NotFoundError('employee');
  return r.rows[0];
}

export async function listEmployees(
  client: PoolClient, companyId: string, opts: { active?: boolean } = {},
): Promise<Record<string, unknown>[]> {
  const r = await client.query(
    `SELECT id, name, email, monthly_salary_ore, tax_rate, employment_type, active
     FROM employees WHERE company_id = $1 AND ($2::boolean IS NULL OR active = $2)
     ORDER BY active DESC, name`,
    [companyId, opts.active ?? null],
  );
  return r.rows;
}

export async function setEmployeeActive(
  client: PoolClient, companyId: string, userId: string, id: string, active: boolean,
): Promise<Record<string, unknown>> {
  const r = await client.query('UPDATE employees SET active = $3 WHERE id = $1 AND company_id = $2 RETURNING id', [id, companyId, active]);
  if (!r.rows[0]) throw new NotFoundError('employee');
  await writeAudit(client, { companyId, userId, action: 'employee.set_active', entityType: 'employee', entityId: id, details: { active } });
  return getEmployee(client, companyId, id);
}

/**
 * Skapar ett lönebesked (utkast) för en anställd och period. Bokför inget.
 * - Utbetalningsdatum: angivet, annars den 25:e i perioden med bankdagsregeln.
 * - Semesterersättning (valbar): include_vacation_pay → 12 % av grundlönen,
 *   eller ett eget kronbelopp via vacation_pay_ore. Skattepliktig — höjer
 *   underlaget för både skatt och arbetsgivaravgift.
 * - Skatten: manuell jämkning (tax_ore) > tabell 30 för utbetalningsårets
 *   tabell > fel om året saknar tabell. Pension är förberedd i datamodellen
 *   men avstängd (beslut 2026-06-30) — ingen beräkning görs.
 */
export async function createPayslip(
  client: PoolClient, companyId: string, userId: string,
  input: {
    employee_id: string; period: string; gross_ore?: number; tax_ore?: number;
    payment_date?: string; vacation_pay_ore?: number; include_vacation_pay?: boolean;
  },
): Promise<Record<string, unknown>> {
  if (!/^\d{4}-\d{2}$/.test(input.period)) throw new BadRequestError('bad_period', 'period ska vara YYYY-MM');
  const emp = await client.query<{ monthly_salary_ore: string; tax_rate: number; active: boolean }>(
    'SELECT monthly_salary_ore, tax_rate, active FROM employees WHERE id = $1 AND company_id = $2', [input.employee_id, companyId],
  );
  if (!emp.rows[0]) throw new NotFoundError('employee');
  const base = input.gross_ore ?? Number(emp.rows[0].monthly_salary_ore);
  if (base <= 0) throw new BadRequestError('no_salary', 'bruttolön saknas');
  const vacation = input.vacation_pay_ore
    ?? (input.include_vacation_pay ? Math.round((base * VACATION_PAY_PERMILLE) / 10000) : 0);
  const gross = base + vacation;
  const paymentDate = input.payment_date ?? defaultPaymentDate(input.period);
  const year = Number(paymentDate.slice(0, 4));
  let taxOre: number;
  let taxSource: TaxSource;
  if (input.tax_ore !== undefined) {
    taxOre = input.tax_ore;
    taxSource = 'manual';
  } else {
    ({ tax_ore: taxOre, tax_source: taxSource } = computePayslipTax(gross, year, input.period));
  }
  if (taxOre > gross) throw new BadRequestError('invalid_tax', 'skatten kan inte överstiga bruttolönen');
  const net = gross - taxOre;
  const employer = Math.round((gross * EMPLOYER_CONTRIBUTION_PERMILLE) / 10000);
  let id: string;
  try {
    const r = await client.query<{ id: string }>(
      `INSERT INTO payslips (company_id, employee_id, period, gross_ore, tax_ore, net_ore, employer_contribution_ore, tax_source, payment_date, vacation_pay_ore, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [companyId, input.employee_id, input.period, gross, taxOre, net, employer, taxSource, paymentDate, vacation, userId],
    );
    id = r.rows[0]!.id;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw new ConflictError('duplicate_payslip', 'lönebesked finns redan för perioden');
    throw err;
  }
  await writeAudit(client, { companyId, userId, action: 'payslip.created', entityType: 'payslip', entityId: id, details: { period: input.period, tax_source: taxSource, payment_date: paymentDate } });
  return getPayslip(client, companyId, id);
}

/**
 * K1-migrering (inkl. Tillägg 1): räknar om preliminärskatten på OBOKADE
 * utkast. Två regler: perioder med dokumenterat historiskt avdrag (2026-03…06:
 * 13 360 på 56 500 — vad som faktiskt betalades enligt bank + huvudbok) sätts
 * till de värdena; övriga får tabell 30 för utbetalningsåret. Ett utkast vars
 * år saknar tabell fäller hela körningen med tax_table_missing och
 * transaktionen rullas tillbaka — ingen rad hoppas över tyst (Story 4.1).
 * Idempotent — säker att köra flera gånger. Bokförda/annullerade poster och
 * manuella jämkningar rörs aldrig. Returnerar ändrade rader.
 */
export async function recalculateDraftPayslips(
  client: PoolClient, companyId: string, userId: string,
  opts: { from_period?: string; to_period?: string } = {},
): Promise<{ id: string; period: string; old_tax_ore: number; new_tax_ore: number; tax_source: TaxSource }[]> {
  const rows = await client.query<{
    id: string; period: string; gross_ore: string; tax_ore: string; tax_source: string; tax_rate: number; payment_date: string | null;
  }>(
    `SELECT p.id, p.period, p.gross_ore, p.tax_ore, p.tax_source, p.payment_date::text, e.tax_rate
     FROM payslips p JOIN employees e ON e.id = p.employee_id
     WHERE p.company_id = $1 AND p.status = 'draft' AND p.tax_source <> 'manual'
       AND ($2::text IS NULL OR p.period >= $2) AND ($3::text IS NULL OR p.period <= $3)
     ORDER BY p.period, p.id
     FOR UPDATE OF p`,
    [companyId, opts.from_period ?? null, opts.to_period ?? null],
  );
  const changed: { id: string; period: string; old_tax_ore: number; new_tax_ore: number; tax_source: TaxSource }[] = [];
  for (const row of rows.rows) {
    const gross = Number(row.gross_ore);
    const oldTax = Number(row.tax_ore);
    const year = Number((row.payment_date ?? row.period).slice(0, 4));
    const c = computePayslipTax(gross, year, row.period);
    if (c.tax_ore === oldTax && c.tax_source === row.tax_source) continue;
    await client.query(
      'UPDATE payslips SET tax_ore = $3, net_ore = $4, tax_source = $5 WHERE id = $1 AND company_id = $2',
      [row.id, companyId, c.tax_ore, gross - c.tax_ore, c.tax_source],
    );
    await writeAudit(client, {
      companyId, userId, action: 'payslip.tax_recalculated', entityType: 'payslip', entityId: row.id,
      details: { period: row.period, old_tax_ore: oldTax, new_tax_ore: c.tax_ore, tax_source: c.tax_source },
    });
    changed.push({ id: row.id, period: row.period, old_tax_ore: oldTax, new_tax_ore: c.tax_ore, tax_source: c.tax_source });
  }
  return changed;
}

export async function getPayslip(client: PoolClient, companyId: string, id: string): Promise<Record<string, unknown>> {
  const r = await client.query(
    `SELECT p.id, p.employee_id, e.name AS employee_name, p.period, p.gross_ore, p.tax_ore, p.net_ore,
            p.employer_contribution_ore, p.tax_source, p.payment_date::text, p.vacation_pay_ore, p.status, p.voucher_id
     FROM payslips p JOIN employees e ON e.id = p.employee_id
     WHERE p.id = $1 AND p.company_id = $2`, [id, companyId],
  );
  if (!r.rows[0]) throw new NotFoundError('payslip');
  return r.rows[0];
}

export async function listPayslips(
  client: PoolClient, companyId: string, opts: { period?: string } = {},
): Promise<Record<string, unknown>[]> {
  const r = await client.query(
    `SELECT p.id, e.name AS employee_name, p.period, p.gross_ore, p.tax_ore, p.net_ore,
            p.employer_contribution_ore, p.tax_source, p.payment_date::text, p.vacation_pay_ore, p.status
     FROM payslips p JOIN employees e ON e.id = p.employee_id
     WHERE p.company_id = $1 AND ($2::text IS NULL OR p.period = $2)
     ORDER BY p.period DESC, e.name`,
    [companyId, opts.period ?? null],
  );
  return r.rows;
}

/**
 * Bokför ett lönebesked på utbetalningsdatumet. Metoden avgörs av perioden
 * (se GROSS_METHOD_FROM_PERIOD):
 *
 *   period >= brytpunkten — BRUTTOMETODEN, allt i ett verifikat:
 *     7010 D brutto · 7510 D arbetsgivaravgift ·
 *     2710 K avdragen skatt · 2731 K arbetsgivaravgift · 1930 K netto.
 *     Balanserar per konstruktion (netto = brutto − skatt), och skulderna
 *     ligger kvar i balansräkningen tills bookPayrollTax tömmer dem.
 *
 *   period <  brytpunkten — KONTANTMETODEN oförändrat:
 *     7010 D / 1930 K = verkligt netto; skatt + avgift som egen händelse vid
 *     skattekontobetalningen (2510 D / 1930 K) via bookPayrollTax.
 *
 * Låser raden; dubbelbokning spärras via verifikatets källkoppling
 * (payslip + id).
 */
export async function bookPayslip(
  client: PoolClient, companyId: string, userId: string, id: string, fiscalYearId?: string, paymentDate?: string,
): Promise<Record<string, unknown>> {
  const locked = await client.query<{ gross_ore: string; tax_ore: string; net_ore: string; employer_contribution_ore: string; status: string; voucher_id: string | null; period: string; employee_id: string; payment_date: string | null }>(
    `SELECT gross_ore, tax_ore, net_ore, employer_contribution_ore, status, voucher_id, period, employee_id, payment_date::text
     FROM payslips WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, companyId],
  );
  const p = locked.rows[0];
  if (!p) throw new NotFoundError('payslip');
  if (p.voucher_id || p.status === 'booked') throw new ConflictError('already_booked', 'lönebeskedet är redan bokfört');
  if (p.status === 'cancelled') throw new ConflictError('cancelled', 'ett annullerat lönebesked kan inte bokföras');

  const gross = Number(p.gross_ore);
  const tax = Number(p.tax_ore);
  const net = Number(p.net_ore);
  const employer = Number(p.employer_contribution_ore);
  const date = paymentDate ?? p.payment_date ?? defaultPaymentDate(p.period);
  const fyId = fiscalYearId ?? (await resolveFiscalYearForDate(client, companyId, date)).id;
  const lines: VoucherLineInput[] = usesGrossMethod(p.period)
    ? withoutZeroLines([
      { account_number: SALARY_EXPENSE, debit_ore: gross, description: 'Bruttolön' },
      { account_number: EMPLOYER_CONTRIBUTION_EXPENSE, debit_ore: employer, description: 'Arbetsgivaravgift' },
      { account_number: EMPLOYEE_TAX_LIABILITY, credit_ore: tax, description: 'Avdragen preliminärskatt' },
      { account_number: EMPLOYER_CONTRIBUTION_LIABILITY, credit_ore: employer, description: 'Arbetsgivaravgift att betala' },
      { account_number: BANK_ACCOUNT, credit_ore: net, description: 'Nettolön' },
    ])
    : [
      { account_number: SALARY_EXPENSE, debit_ore: net, description: 'Nettolön (kontantmetod)' },
      { account_number: BANK_ACCOUNT, credit_ore: net, description: 'Nettolön' },
    ];
  const voucher = await postVoucher(client, companyId, userId, {
    fiscalYearId: fyId,
    voucherDate: date,
    description: `Lön ${p.period}`,
    sourceType: 'payslip',
    sourceId: id,
    lines,
  });
  await client.query("UPDATE payslips SET status = 'booked', voucher_id = $1, payment_date = $4 WHERE id = $2 AND company_id = $3 AND voucher_id IS NULL", [voucher.id, id, companyId, date]);
  await writeAudit(client, { companyId, userId, action: 'payslip.booked', entityType: 'payslip', entityId: id, details: { voucher_id: voucher.id, payment_date: date, net_ore: net } });
  return getPayslip(client, companyId, id);
}

/**
 * AD-14 / FR-37: ett godkännande i taget per bolag och period. Låset gäller
 * transaktionen och släpps vid COMMIT eller ROLLBACK. Prefixet håller nyckeln
 * skild från svepets lås, som tas på bolagets id (uppdragSvep). En annan väg
 * som skriver i payroll_tax_payments serialiseras mot den här bara om den tar
 * samma lås före sitt uppslag. Registreringen av en befintlig betalning
 * (linkPayrollTaxPayment) tar samma periodlås.
 */
async function lockPayrollTaxPeriod(client: PoolClient, companyId: string, period: string): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`payroll_tax:${companyId}:${period}`]);
}

/**
 * Ett verifikat registreras för högst en period (AD-3). Låset per verifikat gör
 * att två registreringar av samma verifikat till olika perioder aldrig går
 * samtidigt. Det tas alltid efter periodlåset, och bookPayrollTax tar bara
 * periodlåset, så ingen låscykel kan uppstå.
 */
async function lockPayrollTaxVoucher(client: PoolClient, companyId: string, voucherId: string): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`payroll_tax_voucher:${companyId}:${voucherId}`]);
}

/**
 * Uppslaget före varje skrivning i payroll_tax_payments: en period som redan har
 * en betalningsrad ger 409 `already_booked`. Står efter periodlåset i båda
 * vägarna, så att beskedet och meddelandet finns på ett enda ställe.
 */
async function assertPeriodUnpaid(client: PoolClient, companyId: string, period: string): Promise<void> {
  const booked = await client.query(
    'SELECT 1 FROM payroll_tax_payments WHERE company_id = $1 AND period = $2',
    [companyId, period],
  );
  if (booked.rowCount) throw new ConflictError('already_booked', 'skattebetalningen för perioden är redan bokförd');
}

/**
 * Skattekontobetalningen för en löneperiod. Metoden avgörs av perioden
 * (se GROSS_METHOD_FROM_PERIOD):
 *
 *   period >= brytpunkten — betalningen TÖMMER skuldkontona som bookPayslip
 *     satte: 2710 D = periodens summerade skatt · 2731 D = summerade
 *     arbetsgivaravgifter · 1930 K = betalt belopp. Efter de två stegen är
 *     saldot på 2710 och 2731 exakt 0. Skattekontot betalas i hela kronor
 *     medan skulderna står i ören, så mellanskillnaden bokas mot 3740
 *     (öres- och kronutjämning) — aldrig kvar på ett skuldkonto.
 *
 *   period <  brytpunkten — KONTANTMETODEN oförändrat: 2510 D / 1930 K.
 *
 * Beloppet föreslås ur periodens lönebesked (ej makulerade) avrundat till hela
 * kronor; amount_ore kan ange annat. Utbetalningsdatum: angivet, annars den
 * 12:e månaden efter perioden med bankdagsregeln.
 *
 * Dubbletten slås upp före verifikatet: en period som redan har en
 * betalningsrad ger 409 `already_booked` innan något skrivs. Ingen unik-krock
 * fångas inne i transaktionen (lärdom 2); UNIQUE (company_id, period) står
 * kvar som sista linje.
 */
export async function bookPayrollTax(
  client: PoolClient, companyId: string, userId: string,
  input: { period: string; fiscal_year_id?: string; payment_date?: string; amount_ore?: number },
): Promise<Record<string, unknown>> {
  if (!/^\d{4}-\d{2}$/.test(input.period)) throw new BadRequestError('bad_period', 'period ska vara YYYY-MM');
  await lockPayrollTaxPeriod(client, companyId, input.period);
  // FR-37: uppslaget står först efter låset. Annars stoppar källspärren i
  // postVoucher en andra bokning med already_posted, och ett låst år ger
  // period_locked, i stället för beskedet. Inget före uppslaget skriver något.
  // Uppslaget är en egen sats efter låset: i READ COMMITTED ser bara en sats
  // som startar efter låset raden som ett samtidigt godkännande har committat.
  await assertPeriodUnpaid(client, companyId, input.period);
  const sums = await client.query<{ tax_ore: string | null; employer_ore: string | null; n: string }>(
    `SELECT SUM(tax_ore)::text AS tax_ore, SUM(employer_contribution_ore)::text AS employer_ore, COUNT(*)::text AS n
     FROM payslips WHERE company_id = $1 AND period = $2 AND status <> 'cancelled'`,
    [companyId, input.period],
  );
  const row = sums.rows[0]!;
  if (Number(row.n) === 0) throw new NotFoundError('payslip');
  const tax = Number(row.tax_ore ?? 0);
  const employer = Number(row.employer_ore ?? 0);
  const suggested = Math.round((tax + employer) / 100) * 100; // hela kronor
  const amount = input.amount_ore ?? suggested;
  if (amount <= 0) throw new BadRequestError('no_amount', 'inget belopp att bokföra för perioden');

  const [y, m] = input.period.split('-').map(Number) as [number, number];
  const nextMonth = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  const date = input.payment_date ?? bankDayOnOrBefore(`${nextMonth}-12`);
  const fyId = input.fiscal_year_id ?? (await resolveFiscalYearForDate(client, companyId, date)).id;

  // Öresdifferensen: skulderna står i ören, skattekontot betalas i hela kronor.
  // Betalas mindre än skulden blir resten en intäkt (3740 K), betalas mer en
  // kostnad (3740 D). Utan raden går verifikatet inte ihop.
  const rounding = tax + employer - amount;
  const lines: VoucherLineInput[] = usesGrossMethod(input.period)
    ? withoutZeroLines([
      { account_number: EMPLOYEE_TAX_LIABILITY, debit_ore: tax, description: `Avdragen preliminärskatt ${input.period}` },
      { account_number: EMPLOYER_CONTRIBUTION_LIABILITY, debit_ore: employer, description: `Arbetsgivaravgift ${input.period}` },
      { account_number: BANK_ACCOUNT, credit_ore: amount, description: 'Skattekontobetalning' },
      {
        account_number: ROUNDING_ACCOUNT,
        debit_ore: rounding < 0 ? -rounding : 0,
        credit_ore: rounding > 0 ? rounding : 0,
        description: 'Öresutjämning',
      },
    ])
    : [
      { account_number: TAX_ACCOUNT, debit_ore: amount, description: `Prel.skatt + arbetsgivaravgift ${input.period}` },
      { account_number: BANK_ACCOUNT, credit_ore: amount, description: 'Skattekontobetalning' },
    ];
  const voucher = await postVoucher(client, companyId, userId, {
    fiscalYearId: fyId,
    voucherDate: date,
    description: `Skatt och arbetsgivaravgift lön ${input.period}`,
    sourceType: 'payroll_tax',
    sourceId: input.period,
    lines,
  });
  const r = await client.query<{ id: string }>(
    `INSERT INTO payroll_tax_payments (company_id, period, payment_date, tax_ore, employer_contribution_ore, amount_ore, voucher_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [companyId, input.period, date, tax, employer, amount, voucher.id, userId],
  );
  const paymentId = r.rows[0]!.id;
  await writeAudit(client, {
    companyId, userId, action: 'payroll_tax.booked', entityType: 'payroll_tax_payment', entityId: paymentId,
    details: { period: input.period, payment_date: date, amount_ore: amount, tax_ore: tax, employer_contribution_ore: employer, voucher_id: voucher.id },
  });
  return {
    id: paymentId, period: input.period, payment_date: date,
    tax_ore: tax, employer_contribution_ore: employer,
    suggested_amount_ore: suggested, amount_ore: amount, voucher_id: voucher.id,
  };
}

/** Underlaget för att registrera ett befintligt verifikat som periodens skattekontobetalning. */
export interface PayrollTaxLinkFacts {
  voucher: { id: string; series: string; number: number; voucher_date: string; reverses_voucher_id: string | null };
  reversed: boolean;
  bank_credit_ore: number;
  linked_period: string | null;
  booked_payslips: number;
  tax_ore: number;
  employer_contribution_ore: number;
}

export interface PayrollTaxLink {
  id: string;
  period: string;
  payment_date: string;
  tax_ore: number;
  employer_contribution_ore: number;
  amount_ore: number;
  voucher_id: string;
  voucher: string;
  difference_ore: number;
}

/**
 * Den enda läsningen av underlaget för en registrering (FR-23, AD-3). Både
 * linkPayrollTaxPayment och förslagskortet läser den, så kortet kan aldrig visa
 * ett annat belopp än det som registreras. Bara läsande, och null när
 * verifikatet inte finns i bolaget.
 *
 * Verifikatet läses genom bokföringstjänstens exporterade funktioner, aldrig med
 * egen SQL mot dess tabeller. getVoucher kastar NotFoundError efter en lyckad
 * SELECT, så transaktionen är oförgiftad när felet blir null. Lönebeskeden väljs
 * med status 'booked', samma urval som unpaidPayrollPeriods räknar som skuld.
 */
export async function payrollTaxLinkFacts(
  client: PoolClient, companyId: string, period: string, voucherId: string,
): Promise<PayrollTaxLinkFacts | null> {
  const voucher = await getVoucher(client, companyId, voucherId).catch((err: unknown) => {
    if (err instanceof NotFoundError) return null;
    throw err;
  });
  if (!voucher) return null;
  const reversed = await isVoucherReversed(client, companyId, voucherId);
  const bankCredit = voucher.lines
    .filter((l) => Number(l.account_number) === BANK_ACCOUNT)
    .reduce((s, l) => s + Number(l.credit_ore), 0);
  const linked = await client.query<{ period: string }>(
    'SELECT period FROM payroll_tax_payments WHERE company_id = $1 AND voucher_id = $2 ORDER BY period LIMIT 1',
    [companyId, voucherId],
  );
  const sums = await client.query<{ n: string; tax_ore: string | null; employer_ore: string | null }>(
    `SELECT COUNT(*)::text AS n, SUM(tax_ore)::text AS tax_ore, SUM(employer_contribution_ore)::text AS employer_ore
     FROM payslips WHERE company_id = $1 AND period = $2 AND status = 'booked'`,
    [companyId, period],
  );
  const row = sums.rows[0]!;
  return {
    voucher: {
      id: voucher.id, series: voucher.series, number: voucher.number,
      voucher_date: voucher.voucher_date, reverses_voucher_id: voucher.reverses_voucher_id,
    },
    reversed,
    bank_credit_ore: bankCredit,
    linked_period: linked.rows[0]?.period ?? null,
    booked_payslips: Number(row.n),
    tax_ore: Number(row.tax_ore ?? 0),
    employer_contribution_ore: Number(row.employer_ore ?? 0),
  };
}

/**
 * Registrerar ett befintligt bokfört verifikat som löneperiodens
 * skattekontobetalning, utan ny bokföring (FR-23, AD-3). Beloppet är
 * verifikatets kredit på 1930, skatt och avgift kommer ur periodens bokförda
 * lönebesked, och betaldagen är verifikatets datum, så perioden räknas som
 * betald från den dagen. Registreringen är slutgiltig enligt Davids beslut
 * 2026-10-16: ingen väg tar bort den. En skillnad mellan betalt och skuld visas
 * på förslagskortet men stoppar aldrig.
 *
 * Ordningen är fast: lås, därefter uppslag med SELECT, sist en enda INSERT.
 * Varje avvisning kastas före skrivningen, och ingen unik-krock fångas (lärdom 2).
 */
export async function linkPayrollTaxPayment(
  client: PoolClient, companyId: string, userId: string, input: { period: string; voucherId: string },
): Promise<PayrollTaxLink> {
  const { period, voucherId } = input;
  if (!/^\d{4}-\d{2}$/.test(period)) throw new BadRequestError('bad_period', 'period ska vara YYYY-MM');
  await lockPayrollTaxPeriod(client, companyId, period);
  await lockPayrollTaxVoucher(client, companyId, voucherId);
  const facts = await payrollTaxLinkFacts(client, companyId, period, voucherId);
  if (!facts) throw new ReferenceNotFoundError('voucher_not_found', 'verifikatet finns inte i bolaget');
  if (facts.voucher.reverses_voucher_id || facts.reversed) {
    throw new ConflictError('voucher_reversed', 'verifikatet är återfört eller är självt en återföring');
  }
  await assertPeriodUnpaid(client, companyId, period);
  if (facts.linked_period) {
    throw new ConflictError('voucher_already_linked', 'verifikatet är redan registrerat som skattebetalning för en annan period');
  }
  if (facts.booked_payslips === 0) throw new BadRequestError('no_booked_payslips', 'perioden har inga bokförda lönebesked');
  if (facts.bank_credit_ore === 0) throw new BadRequestError('no_bank_credit', 'verifikatet har ingen kredit på bankkontot 1930');

  const paymentDate = facts.voucher.voucher_date;
  const amount = facts.bank_credit_ore;
  const tax = facts.tax_ore;
  const employer = facts.employer_contribution_ore;
  const difference = amount - (tax + employer);
  const r = await client.query<{ id: string }>(
    `INSERT INTO payroll_tax_payments (company_id, period, payment_date, tax_ore, employer_contribution_ore, amount_ore, voucher_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [companyId, period, paymentDate, tax, employer, amount, facts.voucher.id, userId],
  );
  const id = r.rows[0]!.id;
  await writeAudit(client, {
    companyId, userId, action: 'payroll_tax.linked', entityType: 'payroll_tax_payment', entityId: id,
    details: {
      period, payment_date: paymentDate, amount_ore: amount, tax_ore: tax,
      employer_contribution_ore: employer, voucher_id: facts.voucher.id, difference_ore: difference,
    },
  });
  return {
    id, period, payment_date: paymentDate, tax_ore: tax, employer_contribution_ore: employer,
    amount_ore: amount, voucher_id: facts.voucher.id, voucher: `${facts.voucher.series}${facts.voucher.number}`,
    difference_ore: difference,
  };
}

/**
 * Svaret ur payrollYearSummary: årets fem summor i ören och raderna de räknas
 * ur. Samma form läses av åtgärden payroll_year_summary och av lönespecens
 * block «Ackumulerat {år}», så att de två aldrig visar olika tal (FR-16,
 * Story 4.2).
 */
export interface PayrollYearSummary {
  year: number;
  payslip_count: number;
  gross_total_ore: number;
  vacation_pay_total_ore: number;
  tax_total_ore: number;
  net_total_ore: number;
  employer_contribution_total_ore: number;
  payslips: Record<string, unknown>[];
}

/**
 * Ackumulerat per kalenderår ur systemets lönebesked (ersätter den externa
 * state-filen): totalsummor + rader per lönebesked. Makulerade räknas inte.
 *
 * Gränsen `through_period` ('YYYY-MM', ta med perioder till och med den)
 * används av lönespecen, som räknar till och med sitt eget lönebesked. Då
 * räknar specen och åtgärden på ett ställe (FR-16, Story 4.2). Åtgärden sätter
 * aldrig gränsen, så dess svar är detsamma som utan den.
 */
export async function payrollYearSummary(
  client: PoolClient, companyId: string, year: number,
  opts: { employee_id?: string; through_period?: string } = {},
): Promise<PayrollYearSummary> {
  // Perioder är 'YYYY-MM' och jämförs därför rätt som text (som usesGrossMethod).
  const rows = await client.query(
    `SELECT p.id, e.name AS employee_name, p.employee_id, p.period, p.payment_date::text,
            p.gross_ore, p.vacation_pay_ore, p.tax_ore, p.net_ore, p.employer_contribution_ore, p.tax_source, p.status
     FROM payslips p JOIN employees e ON e.id = p.employee_id
     WHERE p.company_id = $1 AND p.period LIKE $2 AND p.status <> 'cancelled'
       AND ($3::uuid IS NULL OR p.employee_id = $3)
       AND ($4::text IS NULL OR p.period <= $4)
     ORDER BY p.period, e.name`,
    [companyId, `${year}-%`, opts.employee_id ?? null, opts.through_period ?? null],
  );
  const total = (field: string) => rows.rows.reduce((s, r) => s + Number(r[field]), 0);
  return {
    year,
    payslip_count: rows.rows.length,
    gross_total_ore: total('gross_ore'),
    vacation_pay_total_ore: total('vacation_pay_ore'),
    tax_total_ore: total('tax_ore'),
    net_total_ore: total('net_ore'),
    employer_contribution_total_ore: total('employer_contribution_ore'),
    payslips: rows.rows,
  };
}
