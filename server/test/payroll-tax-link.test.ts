// FR-23, AD-3: en redan bokförd skattekontobetalning registreras för en
// löneperiod utan nytt verifikat, bara efter en människas ja. Perioden slutar
// räknas som förfallen från betaldagen. Lagren: tjänsten i öppen transaktion,
// åtgärd och godkännande över REST, prognos och skatteöversikt, förslagskort
// och Att göra i vyn samt dokumentationen.
import { ACTIONS } from '../src/actions/registry.js';
import { forslagskort } from '../src/services/approvalSummary.js';
import { formatOre } from '../src/domain/money.js';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from '../src/db/pool.js';
import { setTenantContext } from '../src/db/tx.js';
import { ReferenceNotFoundError } from '../src/lib/errors.js';
import { linkPayrollTaxPayment } from '../src/services/payroll.js';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const PASSWORD = 'mycket-hemligt-losen-123';
let user: TestUser;
let ua: ReturnType<typeof supertest.agent>;
const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = (company: string) => `/api/companies/${company}`;
type Lonebolag = { companyId: string; fiscalYearId: string; employeeId: string; agi: Record<string, number> };
type Forecast = { buckets: { label: string; outflow_ore: number }[]; sources: { id: string; amount_ore: number | null }[] };

async function koa(company: string, name: string, body: Record<string, unknown>, headers = auth()): Promise<string> {
  const res = await api.post(`${co(company)}/actions/${name}`).set(headers).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body.approval.id as string;
}

async function godkann(company: string, approvalId: string) {
  return api.post(`${co(company)}/approvals/${approvalId}/approve`).set(auth()).send({});
}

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
    agi[period] = ps.body.result.tax_ore + ps.body.result.employer_contribution_ore;
    const res = await godkann(companyId, await koa(companyId, 'book_payslip', { payslip_id: ps.body.result.id }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }
  return { companyId, fiscalYearId: fy.id, employeeId, agi };
}

async function skattekontoverifikat(b: Pick<Lonebolag, 'companyId' | 'fiscalYearId'>, datum: string, ore: number, text: string): Promise<string> {
  const id = await koa(b.companyId, 'post_voucher', {
    fiscal_year_id: b.fiscalYearId, voucher_date: datum, description: text,
    lines: [{ account_number: 2510, debit_ore: ore }, { account_number: 1930, credit_ore: ore }],
  });
  const res = await godkann(b.companyId, id);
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
  expect(hink, 'hinken Förfallet / nu saknas').toBeDefined();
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
    expect(r.rows).toHaveLength(1);
    return r.rows[0]!.n;
  });
}

async function verifikatantal(company: string): Promise<number> {
  return withAdmin(async (admin) => {
    const r = await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM vouchers WHERE company_id = $1', [company]);
    expect(r.rows).toHaveLength(1);
    return r.rows[0]!.n;
  });
}

beforeAll(async () => {
  user = await registerUser('skattelank');
  ua = supertest.agent(app);
  const res = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303], String(res.headers.location)).toContain(res.status);
});

describe('regression av betaldatumet', () => {
  let b: Lonebolag;
  beforeAll(async () => { b = await nyttLonebolag('Betaldag AB', ['2026-02', '2026-03']); });

  it('R1 perioden försvinner från förfallet först på betaldagen och grannperioden står kvar', async () => {
    const ore = Math.round(b.agi['2026-03']! / 100) * 100;
    const voucherId = await skattekontoverifikat(b, '2026-04-16', ore, 'Skatt mars');
    const total = b.agi['2026-02']! + b.agi['2026-03']!;
    expect(forfallet(await prognos(b.companyId, '2026-04-16'))).toBe(total);
    expect(await agiSkuld(b.companyId, '2026-04-16')).toBe(total);
    // Fixtur för den befintliga mekanismen. A4 mäter samma sak genom riktiga vägen.
    await withAdmin(async (admin) => {
      const ps = await admin.query<{ tax_ore: number; employer_contribution_ore: number }>(
        "SELECT tax_ore, employer_contribution_ore FROM payslips WHERE company_id = $1 AND period = '2026-03'", [b.companyId],
      );
      expect(ps.rows).toHaveLength(1);
      await admin.query(
        `INSERT INTO payroll_tax_payments (company_id, period, payment_date, tax_ore, employer_contribution_ore, amount_ore, voucher_id, created_by)
         VALUES ($1, '2026-03', '2026-04-16', $2, $3, $4, $5, $6)`,
        [b.companyId, ps.rows[0]!.tax_ore, ps.rows[0]!.employer_contribution_ore, ore, voucherId, user.userId],
      );
    });
    expect(await betalningsrader(b.companyId)).toBe(1);
    for (const datum of ['2026-04-15', '2026-04-16']) {
      const vantat = datum === '2026-04-15' ? total : b.agi['2026-02'];
      expect(forfallet(await prognos(b.companyId, datum))).toBe(vantat);
      expect(await agiSkuld(b.companyId, datum)).toBe(vantat);
    }
  });
});

/** Delad tenant-transaktion för tjänst och kort, alltid återställd. */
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

async function countInTransaction(client: PoolClient, companyId: string): Promise<number> {
  const r = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM vouchers WHERE company_id = $1', [companyId]);
  expect(r.rows).toHaveLength(1);
  return r.rows[0]!.n;
}

async function vantaFel(p: Promise<unknown>): Promise<unknown> {
  const err = await p.then(() => null, (error: unknown) => error);
  expect(err, 'anropet måste kasta ett fel').toBeInstanceOf(Error);
  return err;
}

async function betalningar(companyId: string) {
  return withAdmin(async (admin) => (await admin.query<{
    id: string; period: string; payment_date: string; tax_ore: number; employer_contribution_ore: number; amount_ore: number; voucher_id: string;
  }>('SELECT id, period, payment_date::text, tax_ore, employer_contribution_ore, amount_ore, voucher_id FROM payroll_tax_payments WHERE company_id = $1 ORDER BY period', [companyId])).rows);
}

async function lankAudit(companyId: string) {
  return withAdmin(async (admin) => (await admin.query<{ entity_type: string; entity_id: string; details: Record<string, unknown> }>(
    "SELECT entity_type, entity_id, details FROM audit_log WHERE company_id = $1 AND action = 'payroll_tax.linked'", [companyId],
  )).rows);
}

/** Fixtur som R1; tjänst- och REST-fallen kontrollerar själva registreringsvägen. */
async function betalningsfixtur(companyId: string, period: string, voucherId: string) {
  await withAdmin((admin) => admin.query(
    `INSERT INTO payroll_tax_payments (company_id, period, payment_date, tax_ore, employer_contribution_ore, amount_ore, voucher_id, created_by)
     SELECT $1, $2, '2026-05-12', SUM(tax_ore), SUM(employer_contribution_ore), 3111200, $3, $4
     FROM payslips WHERE company_id = $1 AND period = $2 AND status = 'booked'`,
    [companyId, period, voucherId, user.userId],
  ));
}

describe('tjänsten registrerar utan ny bokföring', () => {
  let b: Lonebolag;
  let reversedId: string;
  let linkedId: string;
  beforeAll(async () => { b = await nyttLonebolag('Skattelänk AB', ['2026-03', '2026-04', '2026-05']); });

  async function avvisas(period: string, voucherId: string, status: number, code: string, message: string) {
    const beforeRows = await betalningar(b.companyId);
    const beforeAudit = await lankAudit(b.companyId);
    const err = await inTenantTransaction(b.companyId, async (client) => {
      const before = await countInTransaction(client, b.companyId);
      const error = await vantaFel(linkPayrollTaxPayment(client, b.companyId, user.userId, { period, voucherId }));
      expect(error).toMatchObject({ status, code, message });
      // En ny SELECT måste lyckas efter verksamhetsfelet, utan 25P02.
      expect(await countInTransaction(client, b.companyId)).toBe(before);
      const rows = await client.query('SELECT id FROM payroll_tax_payments WHERE company_id = $1 AND period = $2', [b.companyId, period]);
      expect(rows.rows).toHaveLength(beforeRows.filter((r) => r.period === period).length);
      const audit = await client.query("SELECT entity_id FROM audit_log WHERE company_id = $1 AND action = 'payroll_tax.linked'", [b.companyId]);
      expect(audit.rows).toHaveLength(beforeAudit.length);
      return error;
    });
    expect(await betalningar(b.companyId)).toEqual(beforeRows);
    expect(await lankAudit(b.companyId)).toEqual(beforeAudit);
    return err;
  }

  it('S1 registreringen och auditraden hör till samma transaktion utan nytt verifikat', async () => {
    const voucherId = await skattekontoverifikat(b, '2026-04-16', 3_111_200, 'Skatt mars');
    const ps = await withAdmin(async (admin) => {
      const r = await admin.query<{ tax_ore: number; employer_contribution_ore: number }>(
        "SELECT tax_ore, employer_contribution_ore FROM payslips WHERE company_id = $1 AND period = '2026-03'", [b.companyId],
      );
      expect(r.rows).toHaveLength(1);
      return r.rows[0]!;
    });
    await inTenantTransaction(b.companyId, async (client) => {
      const before = await countInTransaction(client, b.companyId);
      const result = await linkPayrollTaxPayment(client, b.companyId, user.userId, { period: '2026-03', voucherId });
      const expected = {
        period: '2026-03', payment_date: '2026-04-16', amount_ore: 3_111_200,
        tax_ore: Number(ps.tax_ore), employer_contribution_ore: Number(ps.employer_contribution_ore),
        voucher_id: voucherId, difference_ore: 3_111_200 - Number(ps.tax_ore) - Number(ps.employer_contribution_ore),
      };
      expect(result).toMatchObject(expected);
      expect(result.voucher).toMatch(/^[A-Z]+\d+$/);
      const rows = await client.query('SELECT *, payment_date::text FROM payroll_tax_payments WHERE company_id = $1 AND period = $2', [b.companyId, '2026-03']);
      expect(rows.rows).toHaveLength(1);
      const { difference_ore, ...payment } = expected;
      expect(rows.rows[0]).toMatchObject({ ...payment, id: result.id, created_by: user.userId });
      const audit = await client.query("SELECT entity_type, entity_id, details FROM audit_log WHERE company_id = $1 AND action = 'payroll_tax.linked'", [b.companyId]);
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]).toMatchObject({ entity_type: 'payroll_tax_payment', entity_id: result.id, details: expected });
      expect(await countInTransaction(client, b.companyId)).toBe(before);
    });
    expect(await betalningsrader(b.companyId)).toBe(0);
    expect(await lankAudit(b.companyId)).toEqual([]);
  });

  it('S2 saknat verifikat och samma ägares grannbolag ger voucher_not_found', async () => {
    const companyId = await createCompany(user.token, 'Granne tjänst AB');
    const fy = await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    const neighbour = await skattekontoverifikat({ companyId, fiscalYearId: fy.id }, '2026-04-16', 3_111_200, 'Grannens skatt');
    for (const id of [randomUUID(), neighbour]) {
      expect(await avvisas('2026-03', id, 404, 'voucher_not_found', 'verifikatet finns inte i bolaget')).toBeInstanceOf(ReferenceNotFoundError);
    }
  });

  it('S3 ett återfört verifikat ger voucher_reversed', async () => {
    reversedId = await skattekontoverifikat(b, '2026-04-16', 3_111_200, 'Återförd skatt');
    const res = await godkann(b.companyId, await koa(b.companyId, 'reverse_voucher', { voucher_id: reversedId }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await avvisas('2026-03', reversedId, 409, 'voucher_reversed', 'verifikatet är återfört eller är självt en återföring');
  });

  it('S4 ett rättelseverifikat ger också voucher_reversed', async () => {
    const id = await withAdmin(async (admin) => {
      const r = await admin.query<{ id: string }>('SELECT id FROM vouchers WHERE company_id = $1 AND reverses_voucher_id = $2', [b.companyId, reversedId]);
      expect(r.rows).toHaveLength(1);
      return r.rows[0]!.id;
    });
    await avvisas('2026-03', id, 409, 'voucher_reversed', 'verifikatet är återfört eller är självt en återföring');
  });

  it('S5 ett verifikat som hör till en annan period ger voucher_already_linked', async () => {
    linkedId = await skattekontoverifikat(b, '2026-05-12', 3_111_200, 'Redan kopplad april');
    await betalningsfixtur(b.companyId, '2026-04', linkedId);
    await avvisas('2026-05', linkedId, 409, 'voucher_already_linked', 'verifikatet är redan registrerat som skattebetalning för en annan period');
  });

  it('S6 en redan betald period ger already_booked före kopplingskontrollen', async () => {
    const other = await skattekontoverifikat(b, '2026-05-12', 3_111_200, 'Annan betalning april');
    for (const id of [other, linkedId]) {
      await avvisas('2026-04', id, 409, 'already_booked', 'skattebetalningen för perioden är redan bokförd');
    }
  });

  it('S7 både tom period och bara utkast ger no_booked_payslips', async () => {
    const id = await skattekontoverifikat(b, '2026-09-12', 3_111_200, 'Utan bokförda löner');
    const res = await api.post(`${co(b.companyId)}/actions/create_payslip`).set(auth()).send({ employee_id: b.employeeId, period: '2026-09' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    for (const period of ['2026-08', '2026-09']) {
      await avvisas(period, id, 400, 'no_booked_payslips', 'perioden har inga bokförda lönebesked');
    }
  });

  it('S8 ett verifikat utan bankkredit ger no_bank_credit', async () => {
    const res = await godkann(b.companyId, await koa(b.companyId, 'post_voucher', {
      fiscal_year_id: b.fiscalYearId, voucher_date: '2026-06-12', description: 'Utan bankrad',
      lines: [{ account_number: 2510, debit_ore: 100_000 }, { account_number: 2640, credit_ore: 100_000 }],
    }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await avvisas('2026-05', res.body.result.id, 400, 'no_bank_credit', 'verifikatet har ingen kredit på bankkontot 1930');
  });
});

async function vantande(companyId: string): Promise<{ id: string }[]> {
  const res = await api.get(`${co(companyId)}/approvals?status=pending`).set(auth());
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.approvals as { id: string }[];
}

describe('åtgärden och kön', () => {
  let b: Lonebolag;
  let agentHeaders: { Authorization: string };
  let voucherId: string;
  let first: string;
  let second: string;
  let beforeVouchers: number;
  beforeAll(async () => {
    b = await nyttLonebolag('Skattekö AB', ['2026-03', '2026-04', '2026-05']);
    const res = await api.post(`${co(b.companyId)}/agent-tokens`).set(auth()).send({ name: 'Skatte-AI' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    agentHeaders = { Authorization: `Bearer ${res.body.token}` };
  });

  it('A1 agent och människa köar utan verkan, obehöriga och ogiltiga indata skapar inga förslag', async () => {
    voucherId = await skattekontoverifikat(b, '2026-04-16', 3_111_200, 'Skatt mars via kön');
    beforeVouchers = await verifikatantal(b.companyId);
    const before = (await vantande(b.companyId)).length;
    const body = { period: '2026-03', voucher_id: voucherId };
    const agent = await api.post(`${co(b.companyId)}/actions/link_payroll_tax_payment`).set(agentHeaders).send(body);
    expect(agent.status, JSON.stringify(agent.body)).toBe(202);
    expect(agent.body.status).toBe('pending_approval');
    first = agent.body.approval.id as string;
    second = await koa(b.companyId, 'link_payroll_tax_payment', body);
    expect(await betalningsrader(b.companyId)).toBe(0);
    expect(await verifikatantal(b.companyId)).toBe(beforeVouchers);
    expect(await lankAudit(b.companyId)).toEqual([]);
    const outsider = await registerUser('utanfor');
    const denied = await api.post(`${co(b.companyId)}/actions/link_payroll_tax_payment`).set('Authorization', `Bearer ${outsider.token}`).send(body);
    expect([403, 404], JSON.stringify(denied.body)).toContain(denied.status);
    for (const invalid of [{ ...body, period: '2026-13' }, { period: '2026-03' }, { ...body, amount_ore: 3_111_200 }]) {
      const res = await api.post(`${co(b.companyId)}/actions/link_payroll_tax_payment`).set(auth()).send(invalid);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error).toBe('validation_error');
    }
    expect(await vantande(b.companyId)).toHaveLength(before + 2);
    expect(await betalningsrader(b.companyId)).toBe(0);
    expect(await verifikatantal(b.companyId)).toBe(beforeVouchers);
  });

  it('A2 människans ja ger exakt en betalning och två audithändelser utan nytt verifikat', async () => {
    const res = await godkann(b.companyId, first);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = await betalningar(b.companyId);
    expect(rows).toHaveLength(1);
    const ps = await withAdmin(async (admin) => {
      const r = await admin.query<{ tax_ore: number; employer_contribution_ore: number }>(
        "SELECT tax_ore, employer_contribution_ore FROM payslips WHERE company_id = $1 AND period = '2026-03'", [b.companyId],
      );
      expect(r.rows).toHaveLength(1);
      return r.rows[0]!;
    });
    expect(rows[0]).toMatchObject({ period: '2026-03', payment_date: '2026-04-16', amount_ore: 3_111_200,
      voucher_id: voucherId, tax_ore: Number(ps.tax_ore), employer_contribution_ore: Number(ps.employer_contribution_ore) });
    expect(await verifikatantal(b.companyId)).toBe(beforeVouchers);
    const audit = await lankAudit(b.companyId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity_type: 'payroll_tax_payment', entity_id: rows[0]!.id });
    await withAdmin(async (admin) => {
      const r = await admin.query("SELECT entity_id FROM audit_log WHERE company_id = $1 AND action = 'action.approved_executed' AND entity_id = $2", [b.companyId, first]);
      expect(r.rows).toHaveLength(1);
    });
  });

  async function avvisa(id: string, status: number, code: string) {
    const before = await betalningar(b.companyId);
    const audits = await lankAudit(b.companyId);
    const vouchers = await verifikatantal(b.companyId);
    const res = await godkann(b.companyId, id);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(res.body.error).toBe(code);
    expect((await vantande(b.companyId)).some((a) => a.id === id)).toBe(true);
    expect(await betalningar(b.companyId)).toEqual(before);
    expect(await lankAudit(b.companyId)).toEqual(audits);
    expect(await verifikatantal(b.companyId)).toBe(vouchers);
  }

  it('A3.1 grannbolagets verifikat ger 404 voucher_not_found och förslaget står kvar', async () => {
    const companyId = await createCompany(user.token, 'Granne REST AB');
    const fy = await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    const id = await skattekontoverifikat({ companyId, fiscalYearId: fy.id }, '2026-05-12', 3_111_200, 'Grannens skatt');
    await avvisa(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-04', voucher_id: id }), 404, 'voucher_not_found');
  });

  it('A3.2 återfört verifikat ger 409 voucher_reversed och förslaget står kvar', async () => {
    const id = await skattekontoverifikat(b, '2026-05-12', 3_111_200, 'Återförd april');
    const res = await godkann(b.companyId, await koa(b.companyId, 'reverse_voucher', { voucher_id: id }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await avvisa(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-04', voucher_id: id }), 409, 'voucher_reversed');
  });

  it('A3.3 kopplat verifikat ger 409 voucher_already_linked och förslaget står kvar', async () => {
    await avvisa(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-04', voucher_id: voucherId }), 409, 'voucher_already_linked');
  });

  it('A3.4 tom löneperiod ger 400 no_booked_payslips och förslaget står kvar', async () => {
    const id = await skattekontoverifikat(b, '2026-09-12', 100_000, 'Tom period');
    await avvisa(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-08', voucher_id: id }), 400, 'no_booked_payslips');
  });

  it('A3.5 det andra förslaget ger 409 already_booked och står kvar', async () => {
    await avvisa(second, 409, 'already_booked');
  });

  it('A3.6 verifikat utan bankkredit ger 400 no_bank_credit och förslaget står kvar', async () => {
    const res = await godkann(b.companyId, await koa(b.companyId, 'post_voucher', {
      fiscal_year_id: b.fiscalYearId, voucher_date: '2026-05-12', description: 'Utan bankkredit',
      lines: [{ account_number: 2510, debit_ore: 100_000 }, { account_number: 2640, credit_ore: 100_000 }],
    }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await avvisa(await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-04', voucher_id: res.body.result.id }), 400, 'no_bank_credit');
  });
});

/** Håll A före commit och bevisa att B väntar på just A, utan tidsbaserad kapplöpning. */
async function underRegistrering<T>(
  companyId: string,
  first: (client: PoolClient) => Promise<unknown>,
  second: () => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let outcome: Promise<T> | undefined;
  let settled = false;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, user.userId, companyId);
    await first(client);
    const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    outcome = second();
    void outcome.then(() => { settled = true; }, () => { settled = true; });
    await withAdmin(async (admin) => {
      for (let i = 0; i < 200; i++) {
        const r = await admin.query<{ blocked: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM pg_stat_activity a
           JOIN pg_locks l ON l.pid = a.pid AND NOT l.granted AND l.locktype = 'advisory'
           WHERE a.datname = current_database() AND $1::int = ANY(pg_blocking_pids(a.pid))) AS blocked`, [pid],
        );
        if (r.rows[0]!.blocked) return;
        if (settled) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error('konkurrenten väntade inte på registreringens lås');
    });
    expect(settled, 'konkurrenten får inte avslutas före COMMIT').toBe(false);
    await client.query('COMMIT');
    return await outcome;
  } finally {
    // Släpp A innan B inväntas, även när motprovet fäller en utebliven spärr.
    await client.query('ROLLBACK').catch(() => undefined);
    await outcome?.catch(() => undefined);
    client.release();
  }
}

const uuidGemener = (id: string) => id.toLowerCase();
const uuidVersaler = (id: string) => id.toUpperCase();
const uuidBlandat = (id: string) => id.replace(/[a-f]/gi, (ch, i: number) => i % 2 ? ch.toUpperCase() : ch.toLowerCase());

// Variera båda UUID-delarna: en rättning av enbart voucherId räcker inte.
describe.each([
  { fall: 'gemener till versaler', company: uuidGemener, firstId: uuidGemener, secondId: uuidVersaler },
  { fall: 'versaler till gemener', company: uuidVersaler, firstId: uuidVersaler, secondId: uuidGemener },
  { fall: 'blandat till versaler', company: uuidBlandat, firstId: uuidBlandat, secondId: uuidVersaler },
  { fall: 'bolagets skiftläge', company: uuidVersaler, firstId: uuidGemener, secondId: uuidGemener },
])('UUID-identitet under registrering: $fall', ({ fall, company, firstId, secondId }) => {
  let b: Lonebolag;
  beforeAll(async () => { b = await nyttLonebolag(`UUID ${fall} AB`, ['2026-03', '2026-04', '2026-05', '2026-07']); });

  it('S9/A3.7 samma verifikat väntar och avvisas för den andra perioden efter commit', async () => {
    const voucherId = await skattekontoverifikat(b, '2026-04-16', 3_111_200, 'UUID-samma betalning');
    const approvalId = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-04', voucher_id: secondId(voucherId) });
    const vouchers = await verifikatantal(b.companyId);
    expect(await betalningsrader(b.companyId)).toBe(0);
    const res = await underRegistrering(b.companyId,
      (client) => linkPayrollTaxPayment(client, company(b.companyId), user.userId, { period: '2026-03', voucherId: firstId(voucherId) }),
      () => godkann(b.companyId, approvalId),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('voucher_already_linked');
    expect(await betalningar(b.companyId)).toMatchObject([{ period: '2026-03', voucher_id: voucherId }]);
    expect(await betalningsrader(b.companyId)).toBe(1);
    expect(await lankAudit(b.companyId)).toHaveLength(1);
    expect((await vantande(b.companyId)).some((a) => a.id === approvalId)).toBe(true);
    expect(await verifikatantal(b.companyId)).toBe(vouchers);
  });

  it.each(['link_payroll_tax_payment', 'book_payroll_tax'])('S10 samma period spärras även mot %s med annan UUID-text för bolaget', async (action) => {
    const period = action === 'link_payroll_tax_payment' ? '2026-05' : '2026-07';
    const voucherId = await skattekontoverifikat(b, '2026-06-12', 3_111_200, 'UUID-period');
    const other = await skattekontoverifikat(b, '2026-06-12', 3_111_200, 'UUID-konkurrent');
    const vouchers = await verifikatantal(b.companyId);
    const before = await betalningsrader(b.companyId);
    const audits = (await lankAudit(b.companyId)).length;
    const approvalId = await koa(b.companyId, action, { period, ...(action === 'link_payroll_tax_payment' ? { voucher_id: other } : {}) });
    const res = await underRegistrering(b.companyId,
      (client) => linkPayrollTaxPayment(client, uuidVersaler(b.companyId), user.userId, { period, voucherId }),
      () => godkann(b.companyId, approvalId),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('already_booked');
    expect((await vantande(b.companyId)).some((a) => a.id === approvalId)).toBe(true);
    expect(await betalningsrader(b.companyId)).toBe(before + 1);
    expect(await lankAudit(b.companyId)).toHaveLength(audits + 1);
    expect(await verifikatantal(b.companyId)).toBe(vouchers);
  });
});

describe('betaldag via kön', () => {
  let b: Lonebolag;
  beforeAll(async () => { b = await nyttLonebolag('Betaldag via kön AB', ['2026-02', '2026-03']); });
  it('A4 den riktiga registreringen tar bort bara rätt period från och med betaldagen', async () => {
    const voucherId = await skattekontoverifikat(b, '2026-04-16', Math.round(b.agi['2026-03']! / 100) * 100, 'Betaldag via kön');
    const res = await godkann(b.companyId, await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-03', voucher_id: voucherId }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    for (const datum of ['2026-04-15', '2026-04-16']) {
      const expected = b.agi['2026-02']! + (datum === '2026-04-15' ? b.agi['2026-03']! : 0);
      expect(forfallet(await prognos(b.companyId, datum))).toBe(expected);
      expect(await agiSkuld(b.companyId, datum)).toBe(expected);
    }
  });
});

describe('överlämning 268', () => {
  let b: Lonebolag;
  beforeAll(async () => { b = await nyttLonebolag('Överlämning 268 AB', ['2026-03', '2026-04', '2026-05', '2026-07']); });
  it('F1 fyra godkända kopplingar sänker AGI från 124 032,20 kr till noll utan nytt verifikat', async () => {
    expect(Object.values(b.agi).reduce((sum, ore) => sum + ore, 0)).toBe(12_403_220);
    const payments: [string, string, number][] = [
      ['2026-03', '2026-04-16', 3_111_200], ['2026-04', '2026-05-12', 3_111_200],
      ['2026-05', '2026-07-14', 3_111_200], ['2026-07', '2026-08-12', 3_069_500],
    ];
    const ids: { period: string; voucher_id: string }[] = [];
    for (const [period, datum, ore] of payments) ids.push({ period, voucher_id: await skattekontoverifikat(b, datum, ore, `Skatt ${period}`) });
    const before = await verifikatantal(b.companyId);
    const beforeForecast = await prognos(b.companyId, '2026-09-22');
    expect(forfallet(beforeForecast)).toBe(12_403_220);
    expect(beforeForecast.sources.find((source) => source.id === 'agi')?.amount_ore).toBe(12_403_220);
    expect(await agiSkuld(b.companyId, '2026-09-22')).toBe(12_403_220);
    for (const body of ids) {
      const res = await godkann(b.companyId, await koa(b.companyId, 'link_payroll_tax_payment', body));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    const afterForecast = await prognos(b.companyId, '2026-09-22');
    expect(forfallet(afterForecast)).toBe(0);
    expect(afterForecast.sources.find((source) => source.id === 'agi')?.amount_ore).toBe(0);
    expect(await agiSkuld(b.companyId, '2026-09-22')).toBe(0);
    expect(await verifikatantal(b.companyId)).toBe(before);
    expect(await betalningsrader(b.companyId)).toBe(4);
    for (const row of await betalningar(b.companyId)) expect(Number(row.amount_ore) - Number(row.tax_ore) - Number(row.employer_contribution_ore)).toBe(-30);
  }, 120_000);
});

async function kortFor(companyId: string, approvalId: string) {
  const approval = await withAdmin(async (admin) => {
    const r = await admin.query<{ id: string; action: string; input: Record<string, unknown>; requested_actor: string }>(
      'SELECT id, action, input, requested_actor FROM action_approvals WHERE company_id = $1 AND id = $2', [companyId, approvalId],
    );
    expect(r.rows).toHaveLength(1);
    return r.rows[0]!;
  });
  return inTenantTransaction(companyId, (client) => forslagskort(client, companyId, approval, {
    title: ACTIONS.find((a) => a.name === approval.action)?.title,
    dependency: null, dependencyTitle: undefined, base: `/app/c/${companyId}`,
  }));
}

async function approveInView(companyId: string, approvalId: string): Promise<{ location: string; page: supertest.Response }> {
  const res = await ua.post(`/app/c/${companyId}/approvals/${approvalId}/approve`).type('form').send({});
  const location = String(res.headers.location);
  expect([302, 303], location).toContain(res.status);
  const page = await ua.get(location);
  expect(page.status, page.text.slice(0, 300)).toBe(200);
  return { location, page };
}

describe('förslagskortet och Att göra', () => {
  let b: Lonebolag;
  let first: string;
  let second: string;
  let missing: string;
  let voucher2: string;
  beforeAll(async () => { b = await nyttLonebolag('Skattekort AB', ['2026-03', '2026-07']); });
  const kr = (ore: number) => formatOre(ore, { currency: true });

  async function beteckning(period: string, id: string, ore: number): Promise<string> {
    const voucher = await withAdmin(async (admin) => {
      const r = await admin.query<{ series: string; number: number }>('SELECT series, number FROM vouchers WHERE company_id = $1 AND id = $2', [b.companyId, id]);
      expect(r.rows).toHaveLength(1);
      return r.rows[0]!;
    });
    return `Skattebetalning AGI ${period} · verifikat ${voucher.series}${voucher.number} · ${kr(ore)}`;
  }

  it('K1 kortet och sidan visar postbeteckning och före till efter i klartext', async () => {
    const voucher1 = await skattekontoverifikat(b, '2026-04-16', 3_111_200, 'Skatt mars på kort');
    first = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-03', voucher_id: voucher1 });
    const kort = await kortFor(b.companyId, first);
    expect(kort.postbeteckning).toBe(await beteckning('2026-03', voucher1, 3_111_200));
    expect(kort.andringar).toEqual([{ fore: 'Förfallen', efter: 'Betald 2026-04-16' }]);
    const page = await ua.get(`/app/c/${b.companyId}/approvals`);
    expect(page.status, page.text.slice(0, 300)).toBe(200);
    expect(page.text).toContain(kort.postbeteckning);
  });

  it('K2 skillnaden 30 öre visas utan att Godkänn döljs', async () => {
    const kort = await kortFor(b.companyId, first);
    expect(kort.varning?.chip).toBe('Beloppet skiljer sig');
    expect(kort.varning?.text).toContain(`Verifikatet betalar ${kr(3_111_200)}`);
    expect(kort.varning?.text).toContain(`är ${kr(3_111_230)}`);
    expect(kort.varning?.text).toContain(`Skillnaden är ${kr(30)}`);
    const page = await ua.get(`/app/c/${b.companyId}/approvals`);
    expect(page.status, page.text.slice(0, 300)).toBe(200);
    expect(page.text).toContain(kort.varning!.text);
    expect(page.text).toContain(`action="/app/c/${b.companyId}/approvals/${first}/approve"`);
  });

  it('K3 lika belopp ger ingen varning och samma form på postbeteckningen', async () => {
    voucher2 = await skattekontoverifikat(b, '2026-08-12', b.agi['2026-07']!, 'Exakt skatt juli');
    second = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-07', voucher_id: voucher2 });
    const kort = await kortFor(b.companyId, second);
    expect(kort.varning).toBeNull();
    expect(kort.postbeteckning).toBe(await beteckning('2026-07', voucher2, 3_069_530));
    expect(kort.andringar).toEqual([{ fore: 'Förfallen', efter: 'Betald 2026-08-12' }]);
  });

  it('K4 ett saknat verifikat får en begriplig rad utan UUID i kortets text', async () => {
    missing = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-03', voucher_id: randomUUID() });
    const kort = await kortFor(b.companyId, missing);
    expect(kort.postbeteckning).toBe('Skattebetalning AGI 2026-03 · Posten finns inte längre');
    expect(kort.andringar).toEqual([]);
    const text = JSON.stringify({ titel: kort.titel, post: kort.postbeteckning, andringar: kort.andringar,
      varning: kort.varning, varfor: kort.varfor, falt: kort.falt.map((r) => ({ label: r.label, value: r.value.kind === 'amount' ? r.value.ore : r.value.text })) });
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it('V1 verksamhetsfelet 404 visas som notis och förslaget väntar', async () => {
    const { location, page } = await approveInView(b.companyId, missing);
    expect(location).toContain('fel=');
    expect(page.text).toContain('<p class="notice">Kunde inte utföras: verifikatet finns inte i bolaget</p>');
    expect((await vantande(b.companyId)).some((a) => a.id === missing)).toBe(true);
  });

  it('V2 already_booked visas som notis och förslaget väntar', async () => {
    const res = await godkann(b.companyId, first);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const id = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-03', voucher_id: voucher2 });
    const { page } = await approveInView(b.companyId, id);
    expect(page.text).toContain('<p class="notice">Kunde inte utföras: skattebetalningen för perioden är redan bokförd</p>');
    expect((await vantande(b.companyId)).some((a) => a.id === id)).toBe(true);
  });

  it('V3 no_booked_payslips visas som notis och förslaget väntar', async () => {
    const id = await koa(b.companyId, 'link_payroll_tax_payment', { period: '2026-08', voucher_id: voucher2 });
    const { page } = await approveInView(b.companyId, id);
    expect(page.text).toContain('<p class="notice">Kunde inte utföras: perioden har inga bokförda lönebesked</p>');
    expect((await vantande(b.companyId)).some((a) => a.id === id)).toBe(true);
  });
});

function actionSection(markdown: string, name: string): string {
  const lines = markdown.split(/\r?\n/u);
  const start = lines.findIndex((line) => line === `#### ${name}`);
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('#'));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

describe('dokumentationen', () => {
  it('D1 åtgärdens avsnitt beskriver kön, betaldagen, audit och alla felkoder', async () => {
    const markdown = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    const section = actionSection(markdown, 'link_payroll_tax_payment');
    expect(section).not.toBe('');
    for (const word of ['sensitive', 'payroll_tax.linked', 'already_booked', 'voucher_not_found', 'voucher_reversed',
      'voucher_already_linked', 'no_booked_payslips', 'no_bank_credit', 'payment_date']) expect(section).toContain(word);
    expect(actionSection('### Annat\ntext\n', 'link_payroll_tax_payment')).toBe('');
  });
});
