// FR-23 (AD-3): en skattekontobetalning som redan står i böckerna (2510 D /
// 1930 K) ska kunna registreras som en löneperiods betalning utan att något
// bokförs på nytt, och bara efter en människas ja. Från betaldagen ska perioden
// sluta räknas som förfallen. Utan vägen går betalningen bara att registrera
// genom en andra bokföring, och perioden står annars kvar som förfallen.
//
// Lagren: tjänsten i en öppen transaktion, åtgärden och godkännandet över REST,
// prognosen och skatteöversikten, förslagskortet och Att göra i vyn, och
// dokumentationen.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import { ACTIONS } from '../src/actions/registry.js';
import { pool } from '../src/db/pool.js';
import { setTenantContext } from '../src/db/tx.js';
import { formatOre } from '../src/domain/money.js';
import { forslagskort, type Forslagskort } from '../src/services/approvalSummary.js';
import { BadRequestError, ConflictError, ReferenceNotFoundError } from '../src/lib/errors.js';
import { linkPayrollTaxPayment } from '../src/services/payroll.js';

const PASSWORD = 'mycket-hemligt-losen-123';
let user: TestUser;
let ua: ReturnType<typeof supertest.agent>;
const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = (company: string) => `/api/companies/${company}`;

interface Lonebolag { companyId: string; fiscalYearId: string; employeeId: string; agi: Record<string, number> }
interface Forecast { buckets: { label: string; outflow_ore: number }[] }

/** Köar en åtgärd (känslig → 202) och returnerar förslagets id. */
async function koa(company: string, name: string, body: Record<string, unknown>, headers: Record<string, string> = auth()): Promise<string> {
  const res = await api.post(`${co(company)}/actions/${name}`).set(headers).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body.approval.id as string;
}

async function godkann(company: string, approvalId: string) {
  return api.post(`${co(company)}/approvals/${approvalId}/approve`).set(auth()).send({});
}

/**
 * Bolag med räkenskapsåret 2026, en anställd och ett bokfört lönebesked per
 * period. Före 2026-09 bokförs bara nettolönen (7010 D / 1930 K), så hela
 * AGI-delen kommer ur de obetalda perioderna. `agi` är skatt plus avgift per period.
 */
async function nyttLonebolag(namn: string, perioder: string[]): Promise<Lonebolag> {
  const companyId = await createCompany(user.token, namn);
  const fy = await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  const emp = await api.post(`${co(companyId)}/actions/create_employee`).set(auth()).send({
    name: 'Lön Testsson', monthly_salary_ore: 5_650_000, tax_rate: 23,
  });
  expect(emp.status, JSON.stringify(emp.body)).toBe(200);
  const employeeId = emp.body.result.id as string;
  const agi: Record<string, number> = {};
  for (const period of perioder) {
    const ps = await api.post(`${co(companyId)}/actions/create_payslip`).set(auth()).send({ employee_id: employeeId, period });
    expect(ps.status, JSON.stringify(ps.body)).toBe(200);
    const booked = await godkann(companyId, await koa(companyId, 'book_payslip', { payslip_id: ps.body.result.id }));
    expect(booked.status, JSON.stringify(booked.body)).toBe(200);
    agi[period] = Number(ps.body.result.tax_ore) + Number(ps.body.result.employer_contribution_ore);
  }
  return { companyId, fiscalYearId: fy.id, employeeId, agi };
}

/** Bokför ett betalningsverifikat 2510 D / 1930 K genom kön och returnerar dess id. */
async function skattekontoverifikat(b: { companyId: string; fiscalYearId: string }, datum: string, ore: number, text: string): Promise<string> {
  const approvalId = await koa(b.companyId, 'post_voucher', {
    fiscal_year_id: b.fiscalYearId, voucher_date: datum, description: text,
    lines: [{ account_number: 2510, debit_ore: ore }, { account_number: 1930, credit_ore: ore }],
  });
  const res = await godkann(b.companyId, approvalId);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result.id as string;
}

async function prognos(company: string, asOf: string): Promise<Forecast> {
  const res = await api.post(`${co(company)}/actions/liquidity_forecast`).set(auth()).send({ as_of: asOf });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result as Forecast;
}

function forfallet(f: Forecast): number {
  const hink = f.buckets.find((b) => b.label === 'Förfallet / nu');
  expect(hink, JSON.stringify(f.buckets)).toBeDefined();
  return hink!.outflow_ore;
}

async function agiSkuld(company: string, asOf: string): Promise<number> {
  const res = await api.post(`${co(company)}/actions/tax_overview`).set(auth()).send({ as_of: asOf });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result.liability.agi_total_ore as number;
}

async function betalningsrader(company: string): Promise<number> {
  return withAdmin(async (admin) => {
    const r = await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM payroll_tax_payments WHERE company_id = $1', [company]);
    return r.rows[0]?.n ?? 0;
  });
}

async function verifikatantal(company: string): Promise<number> {
  return withAdmin(async (admin) => {
    const r = await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM vouchers WHERE company_id = $1', [company]);
    return r.rows[0]?.n ?? 0;
  });
}

/** Skatt och avgift summerade över periodens bokförda lönebesked. */
async function lonebesked(company: string, period: string): Promise<{ tax_ore: number; employer_contribution_ore: number }> {
  return withAdmin(async (admin) => {
    const r = await admin.query<{ tax_ore: string; employer_contribution_ore: string; n: number }>(
      `SELECT SUM(tax_ore)::text AS tax_ore, SUM(employer_contribution_ore)::text AS employer_contribution_ore, count(*)::int AS n
         FROM payslips WHERE company_id = $1 AND period = $2 AND status = 'booked'`,
      [company, period],
    );
    expect(r.rows[0]?.n, `inga bokförda lönebesked för ${period}`).toBeGreaterThan(0);
    const row = r.rows[0]!;
    return { tax_ore: Number(row.tax_ore), employer_contribution_ore: Number(row.employer_contribution_ore) };
  });
}

/** Tjänsten i en öppen tenant-transaktion som alltid rullas tillbaka. */
async function inTenantTransaction<T>(companyId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, user.userId, companyId);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** Räknar bolagets verifikat i transaktionen — lyckas bara om den inte är förgiftad. */
async function countInTransaction(client: PoolClient, companyId: string): Promise<number> {
  const r = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM vouchers WHERE company_id = $1', [companyId]);
  return r.rows[0]?.n ?? 0;
}

/** Kräver att löftet kastar och returnerar felet. */
async function vantaFel(p: Promise<unknown>): Promise<unknown> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'väntade ett fel').not.toBeNull();
  return err;
}

async function auditrader(company: string, action: string): Promise<{ entity_type: string | null; entity_id: string | null }[]> {
  return withAdmin(async (admin) => (await admin.query<{ entity_type: string | null; entity_id: string | null }>(
    'SELECT entity_type, entity_id FROM audit_log WHERE company_id = $1 AND action = $2 ORDER BY id',
    [company, action],
  )).rows);
}

async function raderForPeriod(company: string, period: string): Promise<number> {
  return withAdmin(async (admin) => {
    const r = await admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM payroll_tax_payments WHERE company_id = $1 AND period = $2', [company, period]);
    return r.rows[0]?.n ?? 0;
  });
}

async function vantandeForslag(company: string): Promise<string[]> {
  const res = await api.get(`${co(company)}/approvals?status=pending`).set(auth());
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.approvals as { id: string }[]).map((a) => a.id);
}

async function arVantande(company: string, approvalId: string): Promise<boolean> {
  return (await vantandeForslag(company)).includes(approvalId);
}

/** Lägena och meddelandena ordagrant (Dev Notes → Lägena och felkoderna). */
const MEDDELANDE = {
  voucher_not_found: 'verifikatet finns inte i bolaget',
  voucher_reversed: 'verifikatet är återfört eller är självt en återföring',
  already_booked: 'skattebetalningen för perioden är redan bokförd',
  voucher_already_linked: 'verifikatet är redan registrerat som skattebetalning för en annan period',
  no_booked_payslips: 'perioden har inga bokförda lönebesked',
  no_bank_credit: 'verifikatet har ingen kredit på bankkontot 1930',
} as const;

beforeAll(async () => {
  user = await registerUser('skattelank');
  // Vyns session för förslagskortet och notiserna (uppgift 4). Utan giltig kaka
  // omdirigerar viewAuth till /app/login.
  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303], String(login.headers.location)).toContain(login.status);
});

describe('regression: betaldagen avgör om perioden är förfallen', () => {
  let b: Lonebolag;
  beforeAll(async () => { b = await nyttLonebolag('Betaldag AB', ['2026-02', '2026-03']); });

  it('R1 en betalningsrad med betaldag 2026-04-16 tar bort 2026-03 ur förfallet från och med den dagen', async () => {
    const belopp = Math.round(b.agi['2026-03']! / 100) * 100;
    const voucherId = await skattekontoverifikat(b, '2026-04-16', belopp, 'Skattekontobetalning 2026-03');
    const bada = b.agi['2026-02']! + b.agi['2026-03']!;
    // Motprovet: utan betalningsrad är båda perioderna förfallna.
    expect(forfallet(await prognos(b.companyId, '2026-04-16'))).toBe(bada);
    expect(await agiSkuld(b.companyId, '2026-04-16')).toBe(bada);

    // Fixtur för mekanismen: raden skrivs direkt. A4 mäter samma sak genom den
    // riktiga vägen, åtgärden link_payroll_tax_payment.
    const lon = await lonebesked(b.companyId, '2026-03');
    await withAdmin((admin) => admin.query(
      `INSERT INTO payroll_tax_payments (company_id, period, payment_date, tax_ore, employer_contribution_ore, amount_ore, voucher_id, created_by)
       VALUES ($1, '2026-03', '2026-04-16', $2, $3, $4, $5, $6)`,
      [b.companyId, lon.tax_ore, lon.employer_contribution_ore, belopp, voucherId, user.userId],
    ));

    expect(forfallet(await prognos(b.companyId, '2026-04-15'))).toBe(bada);
    expect(await agiSkuld(b.companyId, '2026-04-15')).toBe(bada);
    expect(forfallet(await prognos(b.companyId, '2026-04-16'))).toBe(b.agi['2026-02']);
    expect(await agiSkuld(b.companyId, '2026-04-16')).toBe(b.agi['2026-02']);
  });
});

describe('tjänsten registrerar utan att bokföra', () => {
  let b: Lonebolag;
  beforeAll(async () => { b = await nyttLonebolag('Skattelänk AB', ['2026-03', '2026-04', '2026-05']); });

  /** Ett läge i tjänsten: felet ordagrant, transaktionen användbar efteråt och ingen ny rad för perioden. */
  async function avvisas(
    period: string, voucherId: string,
    klass: typeof ReferenceNotFoundError | typeof ConflictError | typeof BadRequestError,
    status: number, code: keyof typeof MEDDELANDE,
  ): Promise<void> {
    const fore = await raderForPeriod(b.companyId, period);
    await inTenantTransaction(b.companyId, async (client) => {
      const n = await countInTransaction(client, b.companyId);
      const err = await vantaFel(linkPayrollTaxPayment(client, b.companyId, user.userId, { period, voucherId }));
      expect(err).toBeInstanceOf(klass);
      expect(err).toMatchObject({ status, code, message: MEDDELANDE[code] });
      // Nästa sats i samma transaktion ska lyckas (ingen 25P02).
      expect(await countInTransaction(client, b.companyId)).toBe(n);
    });
    expect(await raderForPeriod(b.companyId, period)).toBe(fore);
  }

  it('S1 registreringen skriver en rad och en auditrad i samma transaktion och bokför inget', async () => {
    const voucherId = await skattekontoverifikat(b, '2026-04-16', 3_111_200, 'Skattekontobetalning 2026-03');
    const lon = await lonebesked(b.companyId, '2026-03');
    await inTenantTransaction(b.companyId, async (client) => {
      const fore = await countInTransaction(client, b.companyId);
      const r = await linkPayrollTaxPayment(client, b.companyId, user.userId, { period: '2026-03', voucherId });
      expect(r).toMatchObject({
        period: '2026-03', payment_date: '2026-04-16', amount_ore: 3_111_200,
        tax_ore: lon.tax_ore, employer_contribution_ore: lon.employer_contribution_ore, voucher_id: voucherId,
        difference_ore: 3_111_200 - (lon.tax_ore + lon.employer_contribution_ore),
      });
      const rows = await client.query<{ id: string; payment_date: string; amount_ore: string; tax_ore: string; employer_contribution_ore: string; voucher_id: string }>(
        `SELECT id, payment_date::text, amount_ore::text, tax_ore::text, employer_contribution_ore::text, voucher_id
           FROM payroll_tax_payments WHERE company_id = $1 AND period = '2026-03'`, [b.companyId]);
      expect(rows.rows).toHaveLength(1);
      const row = rows.rows[0]!;
      expect(row.id).toBe(r.id);
      expect({ ...row, amount_ore: Number(row.amount_ore), tax_ore: Number(row.tax_ore), employer_contribution_ore: Number(row.employer_contribution_ore) })
        .toMatchObject({ payment_date: '2026-04-16', amount_ore: 3_111_200, tax_ore: lon.tax_ore, employer_contribution_ore: lon.employer_contribution_ore, voucher_id: voucherId });
      const audit = await client.query<{ entity_type: string; entity_id: string }>(
        `SELECT entity_type, entity_id FROM audit_log WHERE company_id = $1 AND action = 'payroll_tax.linked'`, [b.companyId]);
      expect(audit.rows).toEqual([{ entity_type: 'payroll_tax_payment', entity_id: r.id }]);
      expect(await countInTransaction(client, b.companyId)).toBe(fore);
    });
    // Efter ROLLBACK finns varken raden eller auditraden: båda hör till samma transaktion.
    expect(await betalningsrader(b.companyId)).toBe(0);
    expect(await auditrader(b.companyId, 'payroll_tax.linked')).toEqual([]);
  });

  it('S2 ett verifikat som inte finns i bolaget ger 404 voucher_not_found', async () => {
    await avvisas('2026-03', randomUUID(), ReferenceNotFoundError, 404, 'voucher_not_found');
    // Samma ägare når båda bolagen genom RLS, så det är filtret company_id som prövas.
    const granne = await createCompany(user.token, 'Grannbolaget Skatt AB');
    const fy = await createFiscalYear(granne, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    const annat = await skattekontoverifikat({ companyId: granne, fiscalYearId: fy.id }, '2026-04-16', 3_111_200, 'Grannens betalning');
    await avvisas('2026-03', annat, ReferenceNotFoundError, 404, 'voucher_not_found');
  });

  let aterfort: string;
  it('S3 ett återfört verifikat ger 409 voucher_reversed', async () => {
    aterfort = await skattekontoverifikat(b, '2026-04-16', 3_111_200, 'Felaktig betalning');
    const rev = await godkann(b.companyId, await koa(b.companyId, 'reverse_voucher', { voucher_id: aterfort }));
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    await avvisas('2026-03', aterfort, ConflictError, 409, 'voucher_reversed');
  });

  it('S4 rättelseverifikatet själv ger 409 voucher_reversed', async () => {
    const rattelse = await withAdmin(async (admin) => (await admin.query<{ id: string }>(
      'SELECT id FROM vouchers WHERE company_id = $1 AND reverses_voucher_id = $2', [b.companyId, aterfort])).rows);
    expect(rattelse).toHaveLength(1);
    await avvisas('2026-03', rattelse[0]!.id, ConflictError, 409, 'voucher_reversed');
  });

  it('S5 ett verifikat som redan är kopplat till en annan period ger 409 voucher_already_linked', async () => {
    const v = await skattekontoverifikat(b, '2026-05-12', 3_111_200, 'Skattekontobetalning 2026-04');
    // Fixtur: raden står för en registrering av 2026-04 och skrivs direkt, som i R1.
    await withAdmin((admin) => admin.query(
      `INSERT INTO payroll_tax_payments (company_id, period, payment_date, tax_ore, employer_contribution_ore, amount_ore, voucher_id, created_by)
       VALUES ($1, '2026-04', '2026-05-12', 1336000, 1775230, 3111200, $2, $3)`,
      [b.companyId, v, user.userId],
    ));
    await avvisas('2026-05', v, ConflictError, 409, 'voucher_already_linked');
  });

  it('S6 en period som redan har en betalningsrad ger 409 already_booked', async () => {
    const v = await skattekontoverifikat(b, '2026-05-13', 3_111_200, 'Andra betalningen för 2026-04');
    await avvisas('2026-04', v, ConflictError, 409, 'already_booked');
  });

  it('S7 en period utan bokförda lönebesked ger 400 no_booked_payslips', async () => {
    const v = await skattekontoverifikat(b, '2026-09-11', 3_111_200, 'Betalning utan lönebesked');
    await avvisas('2026-08', v, BadRequestError, 400, 'no_booked_payslips');
    // Ett lönebesked som bara skapats och inte bokförts räknas inte.
    const ps = await api.post(`${co(b.companyId)}/actions/create_payslip`).set(auth()).send({ employee_id: b.employeeId, period: '2026-09' });
    expect(ps.status, JSON.stringify(ps.body)).toBe(200);
    await avvisas('2026-09', v, BadRequestError, 400, 'no_booked_payslips');
  });

  it('S8 ett verifikat utan kredit på 1930 ger 400 no_bank_credit', async () => {
    const res = await godkann(b.companyId, await koa(b.companyId, 'post_voucher', {
      fiscal_year_id: b.fiscalYearId, voucher_date: '2026-06-12', description: 'Omföring utan bank',
      lines: [{ account_number: 2510, debit_ore: 100_000 }, { account_number: 2640, credit_ore: 100_000 }],
    }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await avvisas('2026-05', res.body.result.id as string, BadRequestError, 400, 'no_bank_credit');
  });
});

describe('åtgärden och kön', () => {
  let b: Lonebolag;
  let agentToken: string;
  let verifikatA: string;
  let agentensForslag: string;
  let manniskansForslag: string;
  beforeAll(async () => {
    b = await nyttLonebolag('Skattekö AB', ['2026-03', '2026-04', '2026-05']);
    const tok = await api.post(`${co(b.companyId)}/agent-tokens`).set(auth()).send({ name: 'Skatte-AI' });
    expect(tok.status, JSON.stringify(tok.body)).toBe(201);
    agentToken = tok.body.token as string;
  });

  const lank = (body: Record<string, unknown>, headers: Record<string, string> = auth()) =>
    api.post(`${co(b.companyId)}/actions/link_payroll_tax_payment`).set(headers).send(body);

  /** Ett läge över REST: status och felkod, förslaget kvar som väntande och ingen ny rad. */
  async function avvisasViaKon(approvalId: string, status: number, code: keyof typeof MEDDELANDE): Promise<void> {
    const fore = await betalningsrader(b.companyId);
    const res = await godkann(b.companyId, approvalId);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(res.body.error).toBe(code);
    expect(await arVantande(b.companyId, approvalId)).toBe(true);
    expect(await betalningsrader(b.companyId)).toBe(fore);
  }

  it('A1 agent och människa får 202, och ingenting skrivs före godkännandet', async () => {
    verifikatA = await skattekontoverifikat(b, '2026-04-16', 3_111_200, 'Skattekontobetalning 2026-03');
    const antal = await verifikatantal(b.companyId);
    const vantandeFore = (await vantandeForslag(b.companyId)).length;
    const indata = { period: '2026-03', voucher_id: verifikatA };

    const franAgenten = await lank(indata, { Authorization: `Bearer ${agentToken}` });
    expect(franAgenten.status, JSON.stringify(franAgenten.body)).toBe(202);
    expect(franAgenten.body.status).toBe('pending_approval');
    agentensForslag = franAgenten.body.approval.id as string;
    manniskansForslag = await koa(b.companyId, 'link_payroll_tax_payment', indata);

    expect(await betalningsrader(b.companyId)).toBe(0);
    expect(await verifikatantal(b.companyId)).toBe(antal);
    expect(await auditrader(b.companyId, 'payroll_tax.linked')).toEqual([]);

    // En användare utan medlemskap når inte bolaget.
    const utanfor = await registerUser('utanfor');
    const ute = await lank(indata, { Authorization: `Bearer ${utanfor.token}` });
    expect([403, 404], JSON.stringify(ute.body)).toContain(ute.status);

    // Ogiltig indata stoppas av schemat före kön.
    for (const fel of [{ period: '2026-13', voucher_id: verifikatA }, { period: '2026-03' }, { ...indata, amount_ore: 3_111_200 }]) {
      const res = await lank(fel);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error).toBe('validation_error');
    }
    expect((await vantandeForslag(b.companyId)).length).toBe(vantandeFore + 2);
  });

  it('A2 godkännandet skriver exakt en rad som pekar på det befintliga verifikatet och bokför inget', async () => {
    const antal = await verifikatantal(b.companyId);
    const lon = await lonebesked(b.companyId, '2026-03');
    const res = await godkann(b.companyId, agentensForslag);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rader = await withAdmin(async (admin) => (await admin.query<{ id: string; payment_date: string; amount_ore: string; tax_ore: string; employer_contribution_ore: string; voucher_id: string }>(
      `SELECT id, payment_date::text, amount_ore::text, tax_ore::text, employer_contribution_ore::text, voucher_id
         FROM payroll_tax_payments WHERE company_id = $1 AND period = '2026-03'`, [b.companyId])).rows);
    expect(rader).toHaveLength(1);
    const rad = rader[0]!;
    expect({
      payment_date: rad.payment_date, amount_ore: Number(rad.amount_ore), tax_ore: Number(rad.tax_ore),
      employer_contribution_ore: Number(rad.employer_contribution_ore), voucher_id: rad.voucher_id,
    }).toEqual({
      payment_date: '2026-04-16', amount_ore: 3_111_200, tax_ore: lon.tax_ore,
      employer_contribution_ore: lon.employer_contribution_ore, voucher_id: verifikatA,
    });
    expect(await verifikatantal(b.companyId)).toBe(antal);
    expect(await auditrader(b.companyId, 'action.approved_executed')).toContainEqual({ entity_type: 'approval', entity_id: agentensForslag });
    expect(await auditrader(b.companyId, 'payroll_tax.linked')).toEqual([{ entity_type: 'payroll_tax_payment', entity_id: rad.id }]);
  });

  it('A3.1 ett verifikat i ett annat bolag ger 404 voucher_not_found över REST', async () => {
    const granne = await createCompany(user.token, 'Grannbolaget Kö AB');
    const fy = await createFiscalYear(granne, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    const annat = await skattekontoverifikat({ companyId: granne, fiscalYearId: fy.id }, '2026-05-12', 3_111_200, 'Grannens betalning');
    await avvisasViaKon(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-04', voucher_id: annat }), 404, 'voucher_not_found');
  });

  it('A3.2 ett återfört verifikat ger 409 voucher_reversed över REST', async () => {
    const v = await skattekontoverifikat(b, '2026-05-12', 3_111_200, 'Felaktig betalning');
    const rev = await godkann(b.companyId, await koa(b.companyId, 'reverse_voucher', { voucher_id: v }));
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    await avvisasViaKon(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-04', voucher_id: v }), 409, 'voucher_reversed');
  });

  it('A3.3 verifikatet ur A2 till 2026-04 ger 409 voucher_already_linked över REST', async () => {
    await avvisasViaKon(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-04', voucher_id: verifikatA }), 409, 'voucher_already_linked');
  });

  it('A3.4 en period utan lönebesked ger 400 no_booked_payslips över REST', async () => {
    const v = await skattekontoverifikat(b, '2026-09-11', 3_111_200, 'Betalning utan lönebesked');
    await avvisasViaKon(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-08', voucher_id: v }), 400, 'no_booked_payslips');
  });

  it('A3.5 det väntande förslaget ur A1 ger 409 already_booked över REST', async () => {
    await avvisasViaKon(manniskansForslag, 409, 'already_booked');
  });

  it('A3.6 ett verifikat utan kredit på 1930 ger 400 no_bank_credit över REST', async () => {
    const res = await godkann(b.companyId, await koa(b.companyId, 'post_voucher', {
      fiscal_year_id: b.fiscalYearId, voucher_date: '2026-06-12', description: 'Omföring utan bank',
      lines: [{ account_number: 2510, debit_ore: 100_000 }, { account_number: 2640, credit_ore: 100_000 }],
    }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await avvisasViaKon(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-05', voucher_id: res.body.result.id }), 400, 'no_bank_credit');
  });
});

describe('betaldag via kön', () => {
  let b: Lonebolag;
  beforeAll(async () => { b = await nyttLonebolag('Betaldag via kön AB', ['2026-02', '2026-03']); });

  it('A4 en godkänd registrering tar bort 2026-03 ur förfallet från och med verifikatets datum', async () => {
    const belopp = Math.round(b.agi['2026-03']! / 100) * 100;
    const voucherId = await skattekontoverifikat(b, '2026-04-16', belopp, 'Skattekontobetalning 2026-03');
    const res = await godkann(b.companyId, await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-03', voucher_id: voucherId }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const bada = b.agi['2026-02']! + b.agi['2026-03']!;
    expect(forfallet(await prognos(b.companyId, '2026-04-15'))).toBe(bada);
    expect(await agiSkuld(b.companyId, '2026-04-15')).toBe(bada);
    expect(forfallet(await prognos(b.companyId, '2026-04-16'))).toBe(b.agi['2026-02']);
    expect(await agiSkuld(b.companyId, '2026-04-16')).toBe(b.agi['2026-02']);
  });
});

describe('överlämning 268', () => {
  let b: Lonebolag;
  beforeAll(async () => { b = await nyttLonebolag('Överlämning 268 AB', ['2026-03', '2026-04', '2026-05', '2026-07']); });

  it('F1 fyra godkända kopplingar tar AGI-delens förfallna 124 032,20 kr till 0 utan nytt verifikat', async () => {
    const betalningar: [string, string, number][] = [
      ['2026-03', '2026-04-16', 3_111_200],
      ['2026-04', '2026-05-12', 3_111_200],
      ['2026-05', '2026-07-14', 3_111_200],
      ['2026-07', '2026-08-12', 3_069_500],
    ];
    expect(betalningar.reduce((s, [period]) => s + b.agi[period]!, 0)).toBe(12_403_220);
    const verifikat: Record<string, string> = {};
    for (const [period, datum, ore] of betalningar) {
      verifikat[period] = await skattekontoverifikat(b, datum, ore, `Skattekontobetalning ${period}`);
    }
    const antal = await verifikatantal(b.companyId);
    // Motprovet: mätningen ser hela skulden före kopplingarna.
    expect(forfallet(await prognos(b.companyId, '2026-09-22'))).toBe(12_403_220);

    for (const [period] of betalningar) {
      const res = await godkann(b.companyId, await koa(b.companyId, 'link_payroll_tax_payment', { period, voucher_id: verifikat[period] }));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    expect(forfallet(await prognos(b.companyId, '2026-09-22'))).toBe(0);
    expect(await agiSkuld(b.companyId, '2026-09-22')).toBe(0);
    expect(await verifikatantal(b.companyId)).toBe(antal);
    expect(await betalningsrader(b.companyId)).toBe(4);
    const skillnader = await withAdmin(async (admin) => (await admin.query<{ d: string }>(
      `SELECT (amount_ore - tax_ore - employer_contribution_ore)::text AS d
         FROM payroll_tax_payments WHERE company_id = $1 ORDER BY period`, [b.companyId])).rows);
    expect(skillnader.map((r) => Number(r.d))).toEqual([-30, -30, -30, -30]);
  }, 120_000);
});

describe('förslagskortet och Att göra', () => {
  let b: Lonebolag;
  let forslagK1: string;
  let forslagK4: string;
  let verifikatV2: string;
  beforeAll(async () => { b = await nyttLonebolag('Skattekort AB', ['2026-03', '2026-07']); });

  const kr = (ore: number) => formatOre(ore, { currency: true });
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

  async function nummer(voucherId: string): Promise<string> {
    const rows = await withAdmin(async (admin) => (await admin.query<{ series: string; number: number }>(
      'SELECT series, number FROM vouchers WHERE company_id = $1 AND id = $2', [b.companyId, voucherId])).rows);
    expect(rows).toHaveLength(1);
    return `${rows[0]!.series}${rows[0]!.number}`;
  }

  /** Kortet som vyn ritar, byggt av kortmodellens enda textväg. */
  async function kortFor(companyId: string, approvalId: string): Promise<Forslagskort> {
    const rows = await withAdmin(async (admin) => (await admin.query<{ id: string; action: string; input: Record<string, unknown>; requested_actor: string }>(
      'SELECT id, action, input, requested_actor FROM action_approvals WHERE company_id = $1 AND id = $2', [companyId, approvalId])).rows);
    expect(rows).toHaveLength(1);
    const approval = rows[0]!;
    const title = ACTIONS.find((a) => a.name === approval.action)?.title;
    return inTenantTransaction(companyId, (client) => forslagskort(client, companyId, approval, {
      title, dependency: null, dependencyTitle: undefined, base: `/app/c/${companyId}`,
    }));
  }

  /** Godkänner i vyn och returnerar sidan bakom omdirigeringen. */
  async function approveInView(companyId: string, approvalId: string): Promise<{ location: string; page: supertest.Response }> {
    const res = await ua.post(`/app/c/${companyId}/approvals/${approvalId}/approve`).type('form').send({});
    const location = String(res.headers.location);
    expect([302, 303], `${res.status} ${location} ${res.text.slice(0, 300)}`).toContain(res.status);
    const page = await ua.get(location);
    expect(page.status, page.text.slice(0, 300)).toBe(200);
    return { location, page };
  }

  it('K1 postbeteckningen och före → efter står ordagrant, också på sidan Att göra', async () => {
    const v1 = await skattekontoverifikat(b, '2026-04-16', 3_111_200, 'Skattekontobetalning 2026-03');
    forslagK1 = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-03', voucher_id: v1 });
    const kort = await kortFor(b.companyId, forslagK1);
    const post = `Skattebetalning AGI 2026-03 · verifikat ${await nummer(v1)} · ${kr(3_111_200)}`;
    expect(kort.postbeteckning).toBe(post);
    expect(kort.andringar).toEqual([{ fore: 'Förfallen', efter: 'Betald 2026-04-16' }]);
    const sida = await ua.get(`/app/c/${b.companyId}/approvals`);
    expect(sida.status, sida.text.slice(0, 300)).toBe(200);
    expect(sida.text).toContain(post);
  });

  it('K2 skillnaden 30 öre visas i varningen, och Godkänn står kvar', async () => {
    const kort = await kortFor(b.companyId, forslagK1);
    expect(kort.varning?.chip).toBe('Beloppet skiljer sig');
    const text = kort.varning?.text ?? '';
    // Beloppen prövas med sina omgivande ord: ett belopp ensamt kan stå inuti ett annat.
    expect(text).toContain(`Verifikatet betalar ${kr(3_111_200)}`);
    expect(text).toContain(`är ${kr(3_111_230)}`);
    expect(text).toContain(`Skillnaden är ${kr(30)}`);
    const sida = await ua.get(`/app/c/${b.companyId}/approvals`);
    expect(sida.status, sida.text.slice(0, 300)).toBe(200);
    expect(sida.text).toContain(`/approvals/${forslagK1}/approve`);
  });

  it('K3 lika belopp ger ingen varning', async () => {
    expect(b.agi['2026-07']).toBe(3_069_530);
    verifikatV2 = await skattekontoverifikat(b, '2026-08-12', b.agi['2026-07']!, 'Skattekontobetalning 2026-07');
    const kort = await kortFor(b.companyId, await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-07', voucher_id: verifikatV2 }));
    expect(kort.varning).toBeNull();
    expect(kort.postbeteckning).toBe(`Skattebetalning AGI 2026-07 · verifikat ${await nummer(verifikatV2)} · ${kr(3_069_530)}`);
    expect(kort.andringar).toEqual([{ fore: 'Förfallen', efter: 'Betald 2026-08-12' }]);
  });

  it('K4 ett verifikat som inte finns ger «Posten finns inte längre» och inget UUID på kortet', async () => {
    forslagK4 = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-03', voucher_id: randomUUID() });
    const kort = await kortFor(b.companyId, forslagK4);
    expect(kort.postbeteckning).toBe('Skattebetalning AGI 2026-03 · Posten finns inte längre');
    expect(kort.andringar).toEqual([]);
    const texter = [
      kort.titel, kort.postbeteckning, kort.varfor, kort.varning?.chip, kort.varning?.text, kort.kalla?.text,
      ...kort.falt.flatMap((r) => [r.label, r.value.kind === 'amount' ? '' : r.value.text]),
    ];
    for (const t of texter) expect(t ?? '').not.toMatch(UUID);
  });

  it('V1 läget 404 syns som notis i Att göra, och förslaget står kvar som väntande', async () => {
    const { location, page } = await approveInView(b.companyId, forslagK4);
    expect(location).toContain('fel=');
    expect(page.text).toContain('<p class="notice">Kunde inte utföras: verifikatet finns inte i bolaget</p>');
    expect(await arVantande(b.companyId, forslagK4)).toBe(true);
  });

  it('V2 läget 409 already_booked syns som notis, och förslaget står kvar', async () => {
    const res = await godkann(b.companyId, forslagK1);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const forslag = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-03', voucher_id: verifikatV2 });
    const { page } = await approveInView(b.companyId, forslag);
    expect(page.text).toContain('<p class="notice">Kunde inte utföras: skattebetalningen för perioden är redan bokförd</p>');
    expect(await arVantande(b.companyId, forslag)).toBe(true);
  });

  it('V3 läget 400 no_booked_payslips syns som notis, och förslaget står kvar', async () => {
    const forslag = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-08', voucher_id: verifikatV2 });
    const { page } = await approveInView(b.companyId, forslag);
    expect(page.text).toContain('<p class="notice">Kunde inte utföras: perioden har inga bokförda lönebesked</p>');
    expect(await arVantande(b.companyId, forslag)).toBe(true);
  });
});

describe('dokumentationen', () => {
  /** Avsnittet under raden `#### {namn}` till nästa rubrik; tom text om det saknas. */
  function actionSection(markdown: string, name: string): string {
    const lines = markdown.split(/\r?\n/u);
    const start = lines.findIndex((line) => line === `#### ${name}`);
    if (start < 0) return '';
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => line.startsWith('#'));
    return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
  }

  it('D1 MCP_ACTIONS har ett avsnitt för link_payroll_tax_payment med kön, auditraden och felkoderna', async () => {
    const markdown = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    const avsnitt = actionSection(markdown, 'link_payroll_tax_payment');
    expect(avsnitt).not.toBe('');
    for (const ord of ['sensitive', 'payroll_tax.linked', 'already_booked', 'voucher_not_found', 'voucher_reversed',
      'voucher_already_linked', 'no_booked_payslips', 'no_bank_credit', 'payment_date']) {
      expect(avsnitt, ord).toContain(ord);
    }
    // Negativ kontroll: ett dokument utan avsnittet ger tom text.
    expect(actionSection('### Annat\ntext\n', 'link_payroll_tax_payment')).toBe('');
  });
});
