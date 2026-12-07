// FR-23, FR-17, AD-3: AGI-skulden räknas exakt en gång och är samma tal i
// skatteöversikten, likviditetsprognosen och vyerna. Risken är att en bokförd
// bruttoperiod (från och med 2026-09) räknas två gånger — en gång på 2710/2731
// och en gång som obetalt lönebesked — eller olika på olika ytor. Lagren:
// funktionen i en transaktion, åtgärderna över REST och vyerna.
import type { PoolClient } from 'pg';
import { pool } from '../src/db/pool.js';
import { setTenantContext } from '../src/db/tx.js';
import { agiDueDateForPeriod } from '../src/services/taxes.js';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, app, createCompany, createFiscalYear, registerUser, type TestUser } from './helpers.js';

const PASSWORD = 'mycket-hemligt-losen-123';
let user: TestUser;
let ua: ReturnType<typeof supertest.agent>;
const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = (company: string) => `/api/companies/${company}`;
type Lonebolag = {
  companyId: string; fiscalYearId: string; employeeId: string;
  agi: Record<string, number>; skatt: Record<string, number>; avgift: Record<string, number>;
};
type Forecast = { buckets: { label: string; outflow_ore: number }[]; sources: { id: string; amount_ore: number | null }[] };
type Skuld = { as_of: string; employee_tax_ore: number; employer_contribution_ore: number; agi_total_ore: number };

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
  const skatt: Record<string, number> = {};
  const avgift: Record<string, number> = {};
  for (const period of perioder) {
    const ps = await api.post(`${co(companyId)}/actions/create_payslip`).set(auth()).send({ employee_id: employeeId, period });
    expect(ps.status, JSON.stringify(ps.body)).toBe(200);
    skatt[period] = ps.body.result.tax_ore as number;
    avgift[period] = ps.body.result.employer_contribution_ore as number;
    agi[period] = skatt[period]! + avgift[period]!;
    const res = await godkann(companyId, await koa(companyId, 'book_payslip', { payslip_id: ps.body.result.id }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }
  return { companyId, fiscalYearId: fy.id, employeeId, agi, skatt, avgift };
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

/** Skatteöversiktens skuld (`result.liability` ur `tax_overview`). */
async function skuld(bolag: string, asOf: string): Promise<Skuld> {
  const res = await api.post(`${co(bolag)}/actions/tax_overview`).set(auth()).send({ as_of: asOf });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result.liability as Skuld;
}

/** Prognosens AGI-källa, som måste finnas. */
function agiKalla(f: Forecast): { id: string; amount_ore: number | null } {
  const kalla = f.sources.find((s) => s.id === 'agi');
  expect(kalla, `källan agi saknas: ${JSON.stringify(f.sources.map((s) => s.id))}`).toBeDefined();
  return kalla!;
}

beforeAll(async () => {
  user = await registerUser('agiskuld');
  ua = supertest.agent(app);
  const res = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303], String(res.headers.location)).toContain(res.status);
});

/** Delad tenant-transaktion för tjänsten, alltid återställd. */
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

describe('Bruttolön AB', () => {
  const AS_OF = '2026-10-20';
  let b: Lonebolag;
  beforeAll(async () => {
    b = await nyttLonebolag('Bruttolön AB', ['2026-09']);
    // Förutsättningen: perioden har passerat sin förfallodag per as_of.
    expect(agiDueDateForPeriod('2026-09') <= AS_OF, agiDueDateForPeriod('2026-09')).toBe(true);
  });

  it('E1.1 bruttoperioden räknas en gång och lika i skatteöversikten och prognosen', async () => {
    // Given Bruttolön AB med ett bokfört lönebesked för 2026-09 och ingen skattekontobetalning
    // When tax_overview och liquidity_forecast läses med as_of 2026-10-20
    // Then AGI-talet är lönebeskedets skatt plus avgift i båda, en gång
    const krav = 'bruttoperioden räknas en gång och lika i skatteöversikten och prognosen';
    const { agi } = b;
    const skulden = await skuld(b.companyId, AS_OF);
    const f = await prognos(b.companyId, AS_OF);
    expect(agi['2026-09'], krav).toBeGreaterThan(0);
    expect(skulden.agi_total_ore, krav).toBe(agi['2026-09']);
    expect(agiKalla(f).amount_ore, krav).toBe(agi['2026-09']);
    expect(forfallet(f), krav).toBe(agi['2026-09']);
  });

  it('E1.2 skatt och avgift räknas inte två gånger', async () => {
    // Given samma bolag och samma as_of
    // When tax_overview och liquidity_forecast läses
    // Then skatten och avgiften är var för sig lönebeskedets, och prognosens AGI-källa är samma tal
    const krav = 'skatt och avgift räknas inte två gånger';
    const { skatt, avgift } = b;
    const skulden = await skuld(b.companyId, AS_OF);
    const f = await prognos(b.companyId, AS_OF);
    expect(skatt['2026-09'], krav).toBeGreaterThan(0);
    expect(avgift['2026-09'], krav).toBeGreaterThan(0);
    expect(skulden.employee_tax_ore, krav).toBe(skatt['2026-09']);
    expect(skulden.employer_contribution_ore, krav).toBe(avgift['2026-09']);
    expect(agiKalla(f).amount_ore, krav).toBe(skulden.agi_total_ore);
  });
});
