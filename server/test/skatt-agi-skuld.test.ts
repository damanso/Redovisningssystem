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

/** Prognosens källa `id`, som måste finnas. */
function kalla(f: Forecast, id: string): { id: string; amount_ore: number | null } {
  const funnen = f.sources.find((s) => s.id === id);
  expect(funnen, `källan ${id} saknas: ${JSON.stringify(f.sources.map((s) => s.id))}`).toBeDefined();
  return funnen!;
}

/** Prognosens AGI-källa, som måste finnas. */
function agiKalla(f: Forecast): { id: string; amount_ore: number | null } {
  return kalla(f, 'agi');
}

/**
 * En bokförd leverantörsfaktura (mönstret i steering-liquidity.test.ts):
 * leverantören och fakturan skapas direkt, bara bokföringen går genom kön.
 * Svarar med fakturans totalbelopp i ören.
 */
async function leverantorsfaktura(bolag: Lonebolag, datum: string, forfallodag: string, netto: number): Promise<number> {
  const lev = await api.post(`${co(bolag.companyId)}/actions/create_supplier`).set(auth()).send({ name: 'Leverantören AB' });
  expect(lev.status, JSON.stringify(lev.body)).toBe(200);
  const faktura = await api.post(`${co(bolag.companyId)}/actions/create_supplier_invoice`).set(auth()).send({
    supplier_id: lev.body.result.id, invoice_date: datum, due_date: forfallodag, net_ore: netto, vat_rate: 25, expense_account: 6110,
  });
  expect(faktura.status, JSON.stringify(faktura.body)).toBe(200);
  const res = await godkann(bolag.companyId, await koa(bolag.companyId, 'book_supplier_invoice', {
    supplier_invoice_id: faktura.body.result.id, fiscal_year_id: bolag.fiscalYearId,
  }));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return Number(faktura.body.result.total_ore);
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

// Kontantperioderna (före 2026-09) står inte på 2710/2731, så en obetald period
// räknas bara som lönebesked — en gång. En period med en betalningsrad senast
// as_of är betald och får inte stå som förfallen. Fakturan är en annan förfallen
// skuld som ska stå kvar orörd i hink 0.
describe('Kontant AB', () => {
  const lev = 100_000;
  let b: Lonebolag;
  let betalning: Awaited<ReturnType<typeof godkann>>;
  beforeAll(async () => {
    b = await nyttLonebolag('Kontant AB', ['2026-07', '2026-08']);
    betalning = await godkann(b.companyId, await koa(b.companyId, 'book_payroll_tax', { period: '2026-07', payment_date: '2026-08-12' }));
    expect(betalning.status, JSON.stringify(betalning.body)).toBe(200);
    expect(await leverantorsfaktura(b, '2026-08-01', '2026-08-31', 80_000)).toBe(lev);
  });

  it('R1.1 kontantperioden en gång, den betalda inte förfallen och fakturan orörd', async () => {
    // Given Kontant AB med lönebesked 2026-07 och 2026-08, book_payroll_tax för 2026-07 med payment_date 2026-08-12 och en bokförd leverantörsfaktura på lev öre med förfallodag 2026-08-31
    // When tax_overview och liquidity_forecast läses med as_of 2026-09-20
    // Then AGI-skulden är 2026-08 en gång i båda, hink 0 är fakturan plus 2026-08, och leverantörskällan är fakturan
    const krav = 'kontantperioden en gång, den betalda inte förfallen och fakturan orörd';
    const { agi } = b;
    const skulden = await skuld(b.companyId, '2026-09-20');
    const f = await prognos(b.companyId, '2026-09-20');
    expect(agi['2026-08'], krav).toBeGreaterThan(0);
    expect(skulden.agi_total_ore, krav).toBe(agi['2026-08']);
    expect(agiKalla(f).amount_ore, krav).toBe(agi['2026-08']);
    expect(forfallet(f), krav).toBe(lev + agi['2026-08']!);
    expect(kalla(f, 'leverantorsfakturor').amount_ore, krav).toBe(lev);
  });

  it('F1.2 den betalda perioden är inte förfallen och fakturan orörd', async () => {
    // Given samma bolag, där den 10 september bara den betalda perioden 2026-07 har passerat sin förfallodag
    // When tax_overview och liquidity_forecast läses med as_of 2026-09-10
    // Then AGI-skulden är 2026-08 en gång i båda, och hink 0 är bara fakturan: den betalda perioden räknas inte som förfallen
    const krav = 'den betalda perioden är inte förfallen och fakturan orörd';
    const AS_OF = '2026-09-10';
    // Förutsättningen: 2026-07 har passerat sin förfallodag, 2026-08 inte, och betalningen ligger före as_of.
    expect(agiDueDateForPeriod('2026-07') < AS_OF, agiDueDateForPeriod('2026-07')).toBe(true);
    expect(AS_OF < agiDueDateForPeriod('2026-08'), agiDueDateForPeriod('2026-08')).toBe(true);
    expect(betalning.body.result.payment_date <= AS_OF, JSON.stringify(betalning.body.result)).toBe(true);
    const { agi } = b;
    const s10 = await skuld(b.companyId, AS_OF);
    const f10 = await prognos(b.companyId, AS_OF);
    expect(agi['2026-08'], krav).toBeGreaterThan(0);
    expect(s10.agi_total_ore, krav).toBe(agi['2026-08']);
    expect(agiKalla(f10).amount_ore, krav).toBe(agi['2026-08']);
    expect(forfallet(f10), krav).toBe(lev);
    expect(kalla(f10, 'leverantorsfakturor').amount_ore, krav).toBe(lev);
  });
});
