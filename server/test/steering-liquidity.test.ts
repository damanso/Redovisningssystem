// FR-44: fel månad, okänt som tal och ändrad prognos prövas i domän och tjänst.
// 6.5: obelagt som likviditet — det som saknar belagd tidpunkt står för sig med
// belopp och skäl och når aldrig en månad.
// 6.6: läsåtgärden ger samma svar som funktionen, bara för det egna bolaget, och dokumentet och rubrikstycket följer registret.
// 6.1: täckningsgapet räknas i tjänsten med tecken och null utan kostnader, och styrvyn visar det som schablon i två kolumner.
// 6.3: styrvyn visar likviditeten per kalendermånad ur samma funktion som läsåtgärden, med okänt och det obelagda i ord.
// 7.5: pipen bär sitt eget läge ur affärsläsningen, räknas aldrig in i schablonen eller gapet, och står på egen rad i styrvyn — okänd aldrig som 0 kr.
// 6.4: grunden är tre månaders kostnad enligt Davids besked, per bolag, okänd utan kostnad.
// 6.7: de ovalda grunderna får ingen tabell i migrationskedjan och inga åtgärder i registret eller åtgärdsdokumentet.
// 6.8: grundraden står kvar som tre månaders kostnad och slutraden är Schablon plus den; utan kostnad står båda som Okänt, aldrig mot noll.
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  rollLiquidity, notCountedRows, NOT_COUNTED_LIQUIDITY_SOURCES, NOT_COUNTED_ACCOUNT_PARTITION, VAT_UNSETTLED_NOTE, AGI_REST_NOTE,
} from '../src/domain/liquidity.js';
import type { LiquidityRollInput } from '../src/domain/liquidity.js';
import { HOUSEWORK_RECEIVABLE_ACCOUNT } from '../src/services/housework.js';

import { api, app, registerUser, createCompany, createFiscalYear, type TestUser } from './helpers.js';
import { liquidityByMonth, COUNTED_LIQUIDITY_SOURCES, recurringMonthOre, accountSums } from '../src/services/reports.js';
import {
  coverageGapOre, pipelineSummary, steeringOverview, type SteeringOverview, type SteeringPipeline,
} from '../src/services/steering.js';
import { kostnadstackning } from '../src/http/view/kostnadstackning.js';
import { likviditet } from '../src/http/view/likviditet.js';
import { pipen } from '../src/http/view/pipen.js';
import { amount, farskhetstid, staplabaraTabeller } from '../src/http/view/html.js';
import { pool } from '../src/db/pool.js';
import { setTenantContext } from '../src/db/tx.js';
import type { Liquidity, LiquidityByMonth } from '../src/services/reports.js';
import { readFile } from 'node:fs/promises';
import { ACTIONS } from '../src/actions/registry.js';
import { loadMigrations } from '../src/db/migrate.js';

const SOURCES = [{ id: 'kundfakturor', side: 'in' }, { id: 'leverantorsfakturor', side: 'out' }] as const;
const base = (): LiquidityRollInput => ({
  as_of: '2026-11-20', opening_ore: 0, sources: SOURCES, flows: [], unknown: [],
});
const deficitFlows = [
  { source: 'leverantorsfakturor', due_date: '2026-11-30', amount_ore: 10 },
  { source: 'leverantorsfakturor', due_date: '2026-12-31', amount_ore: 40 },
];
const emptyMonths = [
  { ym: '2026-11', from: '2026-11-20', to: '2026-11-30' },
  { ym: '2026-12', from: '2026-12-01', to: '2026-12-31' },
  { ym: '2027-01', from: '2027-01-01', to: '2027-01-31' },
].map((m) => ({ ...m, opening_ore: 100, inflow_ore: 0, outflow_ore: 0, closing_ore: 100, overdue_inflow_ore: 0, overdue_outflow_ore: 0 }));

describe('rollLiquidity — den rena rullningen (6.2 U)', () => {
  it('U1: tre kalendermånader, gränser, överföring och ett fullständigt svar', () => {
    const result = rollLiquidity({ ...base(), opening_ore: 100, flows: [
      { source: 'kundfakturor', due_date: '2026-11-30', amount_ore: 20 },
      { source: 'leverantorsfakturor', due_date: '2026-12-01', amount_ore: 30 },
      { source: 'kundfakturor', due_date: '2027-01-31', amount_ore: 40 },
    ] });
    expect(result).toStrictEqual({
      as_of: '2026-11-20', horizon_end: '2027-01-31',
      months: [
        { ...emptyMonths[0], inflow_ore: 20, closing_ore: 120 },
        { ...emptyMonths[1], opening_ore: 120, outflow_ore: 30, closing_ore: 90 },
        { ...emptyMonths[2], opening_ore: 90, inflow_ore: 40, closing_ore: 130 },
      ],
      outcome: 'no_deficit', first_deficit: null, need_ore: 0, complete: true, unknown: [],
      counted: [
        { id: 'kundfakturor', side: 'in', amount_ore: 60, overdue_ore: 0 },
        { id: 'leverantorsfakturor', side: 'out', amount_ore: 30, overdue_ore: 0 },
      ],
      beyond_horizon: { inflow_ore: 0, outflow_ore: 0 },
    });
    for (const month of result.months) {
      for (const [key, value] of Object.entries(month)) {
        if (key.endsWith('_ore')) expect(Number.isSafeInteger(value), key).toBe(true);
      }
    }
  });
  it('U2: −10, −50 ger första underskott 10 och behov 50 öre', () => {
    const result = rollLiquidity({ ...base(), flows: deficitFlows });
    expect(result.months.map((m) => m.closing_ore)).toEqual([-10, -50, -50]);
    expect(result.first_deficit).toStrictEqual({ ym: '2026-11', amount_ore: 10 });
    expect(result.need_ore).toBe(50);
    expect(result.outcome).toBe('deficit');
  });
  it('U3: samma betalningar med ingående 100 ger inget underskott', () => {
    const result = rollLiquidity({ ...base(), opening_ore: 100, flows: deficitFlows });
    expect(result.months.map((m) => m.closing_ore)).toEqual([90, 50, 50]);
    expect(result.outcome).toBe('no_deficit');
    expect(result.first_deficit).toBeNull();
    expect(result.need_ore).toBe(0);
    expect(result).not.toEqual(rollLiquidity({ ...base(), flows: deficitFlows }));
  });
  it('U4: förfallet hamnar i november, dagens post är inte förfallen', () => {
    const result = rollLiquidity({ ...base(), flows: [
      { source: 'kundfakturor', due_date: '2026-10-01', amount_ore: 100 },
      { source: 'leverantorsfakturor', due_date: '2026-11-19', amount_ore: 20 },
      { source: 'leverantorsfakturor', due_date: '2026-11-20', amount_ore: 30 },
    ] });
    expect(result.months[0]).toMatchObject({ inflow_ore: 100, outflow_ore: 50, overdue_inflow_ore: 100, overdue_outflow_ore: 20 });
    expect(result.counted).toStrictEqual([
      { id: 'kundfakturor', side: 'in', amount_ore: 100, overdue_ore: 100 },
      { id: 'leverantorsfakturor', side: 'out', amount_ore: 50, overdue_ore: 20 },
    ]);
  });
  it('U5: efter horisonten räknas bara i beyond_horizon', () => {
    const result = rollLiquidity({ ...base(), flows: [
      { source: 'kundfakturor', due_date: '2027-02-01', amount_ore: 100 },
      { source: 'leverantorsfakturor', due_date: '2027-02-01', amount_ore: 40 },
    ] });
    expect(result.beyond_horizon).toStrictEqual({ inflow_ore: 100, outflow_ore: 40 });
    expect(result.counted.map((s) => s.amount_ore)).toEqual([0, 0]);
    expect(result.months.every((m) => m.inflow_ore === 0 && m.outflow_ore === 0)).toBe(true);
  });
  it('U6: saknad kassa behåller flödena och okänt med källa i hela svaret', () => {
    const unknown = [{ source: 'kassa_19xx', reason: 'Inga bokförda kassaposter.' }];
    const result = rollLiquidity({ ...base(), opening_ore: null, unknown, flows: [
      { source: 'kundfakturor', due_date: '2026-11-21', amount_ore: 100 },
      { source: 'leverantorsfakturor', due_date: '2026-12-01', amount_ore: 50 },
    ] });
    expect(result).toStrictEqual({
      as_of: '2026-11-20', horizon_end: '2027-01-31',
      months: emptyMonths.map((m, i) => ({ ...m, opening_ore: null, closing_ore: null, inflow_ore: i === 0 ? 100 : 0, outflow_ore: i === 1 ? 50 : 0 })),
      outcome: 'unknown', first_deficit: null, need_ore: null, complete: false, unknown,
      counted: [
        { id: 'kundfakturor', side: 'in', amount_ore: 100, overdue_ore: 0 },
        { id: 'leverantorsfakturor', side: 'out', amount_ore: 50, overdue_ore: 0 },
      ],
      beyond_horizon: { inflow_ore: 0, outflow_ore: 0 },
    });
  });
  it('U7: okänd källa med känd kassa räknar rader men lämnar behovet okänt', () => {
    const unknown = [{ source: 'leverantorsfakturor', reason: 'Underlag saknas.' }];
    const result = rollLiquidity({ ...base(), opening_ore: 1000, unknown, flows: deficitFlows });
    expect(result.months.map((m) => m.closing_ore)).toEqual([990, 950, 950]);
    expect(result).toMatchObject({ unknown, outcome: 'unknown', complete: false, first_deficit: null, need_ore: null });
  });
  it('U8: ogiltiga datum, belopp, dubbla källor och okänt utan källa kastar', () => {
    for (const amount_ore of [10.5, Number.MAX_SAFE_INTEGER + 1, NaN]) {
      expect(() => rollLiquidity({ ...base(), flows: [{ source: 'kundfakturor', due_date: '2026-11-21', amount_ore }] })).toThrow();
      expect(() => rollLiquidity({ ...base(), opening_ore: amount_ore })).toThrow();
    }
    expect(() => rollLiquidity({ ...base(), flows: [{ source: 'kundfakturor', due_date: '2026-02-30', amount_ore: 10 }] })).toThrow();
    expect(() => rollLiquidity({ ...base(), as_of: '2026-13-01' })).toThrow();
    expect(() => rollLiquidity({ ...base(), opening_ore: null })).toThrow();
    expect(() => rollLiquidity({ ...base(), sources: [SOURCES[0], SOURCES[0]] })).toThrow();
  });
  it('U9: månadens sista dag, årsskifte och februari', () => {
    const result = rollLiquidity({ ...base(), as_of: '2026-12-31' });
    expect(result.months.map(({ ym, from, to }) => ({ ym, from, to }))).toStrictEqual([
      { ym: '2026-12', from: '2026-12-31', to: '2026-12-31' },
      { ym: '2027-01', from: '2027-01-01', to: '2027-01-31' },
      { ym: '2027-02', from: '2027-02-01', to: '2027-02-28' },
    ]);
    expect(result.horizon_end).toBe('2027-02-28');
    expect(rollLiquidity({ ...base(), as_of: '2027-12-31' }).horizon_end).toBe('2028-02-29');
  });
  it('U10: odeklarerade flödeskällor kastar', () => {
    expect(() => rollLiquidity({ ...base(), flows: [{ source: 'abonnemang', due_date: '2026-11-21', amount_ore: 10 }] })).toThrow();
  });
});

const auth = (user: TestUser) => ({ Authorization: `Bearer ${user.token}` });
const co = (id: string) => `/api/companies/${id}`;
async function approveAction(user: TestUser, companyId: string, name: string, body: Record<string, unknown>) {
  const req = await api.post(`${co(companyId)}/actions/${name}`).set(auth(user)).send(body);
  expect(req.status, JSON.stringify(req.body)).toBe(202);
  const res = await api.post(`${co(companyId)}/approvals/${req.body.approval.id}/approve`).set(auth(user)).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res;
}
async function action(user: TestUser, companyId: string, name: string, body: Record<string, unknown>) {
  const res = await api.post(`${co(companyId)}/actions/${name}`).set(auth(user)).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result;
}
async function cashSeed(user: TestUser, companyId: string, fiscalYearId: string, date: string, amount: number) {
  await approveAction(user, companyId, 'post_voucher', {
    fiscal_year_id: fiscalYearId, voucher_date: date, description: 'Ingående kassa',
    lines: [{ account_number: 1930, debit_ore: amount }, { account_number: 1510, credit_ore: amount }],
  });
}
async function customerInvoice(user: TestUser, companyId: string, fiscalYearId: string, date: string, due: string, net: number) {
  const customer = await api.post(`${co(companyId)}/customers`).set(auth(user)).send({ name: 'Betalare AB' });
  expect(customer.status, JSON.stringify(customer.body)).toBe(201);
  const invoice = await action(user, companyId, 'create_invoice', {
    customer_id: customer.body.customer.id, invoice_date: date, due_date: due,
    lines: [{ description: 'Tjänst', quantity: 1, unit_price_ore: net, vat_rate: 25 }],
  });
  await approveAction(user, companyId, 'book_invoice', { invoice_id: invoice.id, fiscal_year_id: fiscalYearId });
}
async function supplierInvoice(user: TestUser, companyId: string, fiscalYearId: string, date: string, due: string, net: number) {
  const supplier = await action(user, companyId, 'create_supplier', { name: 'Leverantören AB' });
  const invoice = await action(user, companyId, 'create_supplier_invoice', {
    supplier_id: supplier.id, invoice_date: date, due_date: due, net_ore: net, vat_rate: 25, expense_account: 6110,
  });
  await approveAction(user, companyId, 'book_supplier_invoice', { supplier_invoice_id: invoice.id, fiscal_year_id: fiscalYearId });
}

const VANTAT = {
  as_of: '2025-06-01', cash_ore: 1000000,
  buckets: [
    { label: 'Förfallet / nu', inflow_ore: 125000, outflow_ore: 0, net_ore: 125000, projected_ore: 1125000 },
    { label: 'Inom 30 dagar', inflow_ore: 250000, outflow_ore: 0, net_ore: 250000, projected_ore: 1375000 },
    { label: '31–60 dagar', inflow_ore: 0, outflow_ore: 100000, net_ore: -100000, projected_ore: 1275000 },
    { label: '61–90 dagar', inflow_ore: 0, outflow_ore: 155000, net_ore: -155000, projected_ore: 1120000 },
    { label: 'Senare', inflow_ore: 500000, outflow_ore: 0, net_ore: 500000, projected_ore: 1620000 },
  ],
  sources: [
    { id: 'kundfakturor', side: 'in', status: 'MODELLERAD', amount_ore: 875000, due_date: null,
      note: '3 öppna kundfakturor, fördelade på hinkarna efter förfallodag (ROT/RUT-avdraget är avräknat — den delen kommer från Skatteverket).' },
    { id: 'leverantorsfakturor', side: 'out', status: 'MODELLERAD', amount_ore: 100000, due_date: null,
      note: '1 öppna leverantörsfakturor, fördelade på hinkarna efter förfallodag.' },
    { id: 'moms', side: 'out', status: 'MODELLERAD', amount_ore: 155000, due_date: '2025-08-17' },
    { id: 'agi', side: 'out', status: 'TOM', amount_ore: 0, due_date: null,
      note: 'Personalens källskatt + arbetsgivaravgifter (konto 2710/2730 samt bokförda lönebesked utan betald skattekontobetalning): inget saldo per as_of.' },
    { id: 'bolagsskatt', side: 'out', status: 'KAND_EJ_MODELLERAD', amount_ore: 127720, due_date: null },
    { id: 'semesterloner_2920', side: 'out', status: 'TOM', amount_ore: 0, due_date: null,
      note: 'Konto 2920 (upplupna semesterlöner) har inget saldo per as_of.' },
    { id: 'ovriga_kortfristiga_2890', side: 'out', status: 'TOM', amount_ore: 0, due_date: null,
      note: 'Konto 289x (övriga kortfristiga skulder, inkl. 2893) har inget saldo per as_of.' },
    { id: 'skattekonto_2510', side: 'out', status: 'TOM', amount_ore: 0, due_date: null,
      note: 'Konto 2510 (skattekonto) har inget saldo per as_of.' },
  ],
};

function prognosAvvikelser(faktiskt: unknown, vantat: unknown): string[] {
  const brister: string[] = [];
  const jamfor = (actual: unknown, expected: unknown, path: string): void => {
    if (Array.isArray(expected)) {
      if (!Array.isArray(actual)) { brister.push(path); return; }
      if (actual.length !== expected.length) brister.push(`${path}.length`);
      expected.forEach((value, index) => jamfor(actual[index], value, `${path}[${index}]`));
    } else if (expected !== null && typeof expected === 'object') {
      if (actual === null || typeof actual !== 'object') { brister.push(path); return; }
      for (const [key, value] of Object.entries(expected)) {
        jamfor((actual as Record<string, unknown>)[key], value, `${path}.${key}`);
      }
    } else if (actual !== expected) brister.push(path);
  };
  jamfor(faktiskt, vantat, 'prognos');
  return brister;
}

describe('liquidityForecast oförändrad (6.2 G)', () => {
  let user: TestUser;
  let companyId: string;
  beforeAll(async () => {
    user = await registerUser('prognos62');
    companyId = await createCompany(user.token, 'Prognos AB');
    const fy = await createFiscalYear(companyId, auth(user), { label: '2025', start_date: '2025-01-01', end_date: '2025-12-31' });
    await cashSeed(user, companyId, fy.id, '2025-01-15', 1000000);
    await customerInvoice(user, companyId, fy.id, '2025-04-01', '2025-05-01', 100000);
    await customerInvoice(user, companyId, fy.id, '2025-05-20', '2025-06-19', 200000);
    await customerInvoice(user, companyId, fy.id, '2025-05-25', '2025-09-15', 400000);
    await supplierInvoice(user, companyId, fy.id, '2025-05-15', '2025-07-15', 80000);
  });
  it('G0: jämförelsen hittar en flyttad öre, bytt status och ändrad not', () => {
    const ore = structuredClone(VANTAT);
    ore.buckets[0]!.inflow_ore -= 1;
    ore.buckets[1]!.inflow_ore += 1;
    const status = structuredClone(VANTAT);
    status.sources[1]!.status = 'TOM';
    const note = structuredClone(VANTAT);
    note.sources[0]!.note = 'Ändrad not';
    for (const faulty of [ore, status, note]) expect(prognosAvvikelser(faulty, VANTAT).length).toBeGreaterThan(0);
    expect(prognosAvvikelser(VANTAT, VANTAT)).toEqual([]);
  });
  it('G1: Prognos AB behåller talen, hinkarna, källordningen och noterna', async () => {
    const actual = await action(user, companyId, 'liquidity_forecast', { as_of: '2025-06-01' }) as Liquidity;
    expect(prognosAvvikelser(actual, VANTAT)).toEqual([]);
    const tax = await action(user, companyId, 'tax_overview', { as_of: '2025-06-01' });
    expect(actual.sources.find((s) => s.id === 'moms')!.due_date).toBe(tax.deadlines.find((d: { type: string }) => d.type === 'vat').due_date);
    expect(actual.sources.find((s) => s.id === 'bolagsskatt')!.amount_ore).toBe(tax.liability.estimated_corporate_tax_ore);
  });
});

async function byMonth(user: TestUser, companyId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, user.userId, companyId);
    return await liquidityByMonth(client, companyId, '2026-11-20');
  } finally {
    try { await client.query('ROLLBACK'); } finally { client.release(); }
  }
}
async function flowCompany(user: TestUser, name: string, cash: number) {
  const companyId = await createCompany(user.token, name);
  const fy = await createFiscalYear(companyId, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  await cashSeed(user, companyId, fy.id, '2026-09-01', cash);
  await customerInvoice(user, companyId, fy.id, '2026-11-10', '2026-12-10', 800000);
  await customerInvoice(user, companyId, fy.id, '2026-10-01', '2026-11-01', 200000);
  await supplierInvoice(user, companyId, fy.id, '2026-11-10', '2027-01-15', 1600000);
  const employee = await action(user, companyId, 'create_employee', { name: 'Lönetagare', monthly_salary_ore: 1000000, tax_rate: 23 });
  let agi = 0;
  let net = 0;
  for (const [period, payment_date] of [['2026-09', '2026-09-25'], ['2026-10', '2026-10-23']]) {
    const payslip = await action(user, companyId, 'create_payslip', { employee_id: employee.id, period, payment_date });
    agi += payslip.tax_ore + payslip.employer_contribution_ore;
    net += payslip.net_ore;
    await approveAction(user, companyId, 'book_payslip', { payslip_id: payslip.id });
  }
  return { companyId, opening: cash - net, agi };
}

describe('liquidityByMonth — belagda källor (6.2 A)', () => {
  let user: TestUser;
  let a: Awaited<ReturnType<typeof flowCompany>>;
  let b: Awaited<ReturnType<typeof flowCompany>>;
  beforeAll(async () => {
    user = await registerUser('flode62');
    a = await flowCompany(user, 'Flöde A', 5000000);
    b = await flowCompany(user, 'Flöde B', 100000);
  });
  it('A1: kund, leverantör och AGI på rätt månad; saldot förs vidare', async () => {
    const result = await byMonth(user, a.companyId);
    const nov = a.opening + 250000 - a.agi;
    expect(result.months).toStrictEqual([
      { ym: '2026-11', from: '2026-11-20', to: '2026-11-30', opening_ore: a.opening, inflow_ore: 250000, outflow_ore: a.agi, closing_ore: nov, overdue_inflow_ore: 250000, overdue_outflow_ore: a.agi },
      { ym: '2026-12', from: '2026-12-01', to: '2026-12-31', opening_ore: nov, inflow_ore: 1000000, outflow_ore: 0, closing_ore: nov + 1000000, overdue_inflow_ore: 0, overdue_outflow_ore: 0 },
      { ym: '2027-01', from: '2027-01-01', to: '2027-01-31', opening_ore: nov + 1000000, inflow_ore: 0, outflow_ore: 2000000, closing_ore: nov - 1000000, overdue_inflow_ore: 0, overdue_outflow_ore: 0 },
    ]);
    expect(result.as_of).toBe('2026-11-20');
    expect(result.horizon_end).toBe('2027-01-31');
  });
  it('A2: förfallet är exakt kundfakturan och de två AGI-perioderna', async () => {
    const result = await byMonth(user, a.companyId);
    expect(result.months.map((m) => [m.overdue_inflow_ore, m.overdue_outflow_ore])).toStrictEqual([[250000, a.agi], [0, 0], [0, 0]]);
  });
  it('A3: samma flöden och olika kassa ger olika svar', async () => {
    const first = await byMonth(user, a.companyId);
    const second = await byMonth(user, b.companyId);
    expect(first.months.map((m) => [m.inflow_ore, m.outflow_ore])).toStrictEqual(second.months.map((m) => [m.inflow_ore, m.outflow_ore]));
    expect(first.months[0]!.opening_ore).not.toBe(second.months[0]!.opening_ore);
    expect(first).toMatchObject({ outcome: 'no_deficit', need_ore: 0, first_deficit: null });
    expect(second.outcome).toBe('deficit');
    expect(second.first_deficit).toStrictEqual({ ym: '2026-11', amount_ore: -(b.opening + 250000 - b.agi) });
    expect(second.need_ore).toBe(-(b.opening + 250000 - b.agi - 1000000));
  });
  it('A4: exakt tillåtelselistan räknas, i ordning med belopp och förfallet', async () => {
    const sources = [{ id: 'kundfakturor', side: 'in' }, { id: 'leverantorsfakturor', side: 'out' }, { id: 'agi_lonebesked', side: 'out' }];
    expect(COUNTED_LIQUIDITY_SOURCES).toStrictEqual(sources);
    const result = await byMonth(user, a.companyId);
    expect(result.counted).toStrictEqual([
      { id: 'kundfakturor', side: 'in', amount_ore: 1250000, overdue_ore: 250000 },
      { id: 'leverantorsfakturor', side: 'out', amount_ore: 2000000, overdue_ore: 0 },
      { id: 'agi_lonebesked', side: 'out', amount_ore: a.agi, overdue_ore: a.agi },
    ]);
    expect(result.beyond_horizon).toStrictEqual({ inflow_ore: 0, outflow_ore: 0 });
  });
});

describe('liquidityByMonth — okänt med källa (6.2 O)', () => {
  let user: TestUser;
  let withoutCash: string;
  let withoutSuppliers: string;
  beforeAll(async () => {
    user = await registerUser('okant62');
    withoutCash = await createCompany(user.token, 'Utan kassa AB');
    const fyCash = await createFiscalYear(withoutCash, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await supplierInvoice(user, withoutCash, fyCash.id, '2026-11-10', '2027-01-15', 1600000);
    withoutSuppliers = await createCompany(user.token, 'Utan leverantörer AB');
    const fySuppliers = await createFiscalYear(withoutSuppliers, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await cashSeed(user, withoutSuppliers, fySuppliers.id, '2026-09-01', 500000);
  });
  it('O1: inga 19xx-rader ger okänd kassa, men daterad utbetalning finns kvar', async () => {
    const result = await byMonth(user, withoutCash);
    expect(result).toMatchObject({ outcome: 'unknown', complete: false, first_deficit: null, need_ore: null });
    expect(result.unknown).toStrictEqual([{ source: 'kassa_19xx', reason: expect.any(String) }]);
    expect(result.unknown[0]!.reason.length).toBeGreaterThan(0);
    expect(result.months.map((m) => [m.opening_ore, m.closing_ore])).toStrictEqual([[null, null], [null, null], [null, null]]);
    expect(result.months.map((m) => m.outflow_ore)).toStrictEqual([0, 0, 2000000]);
  });
  it('O2: aldrig bokförd leverantörsfaktura gör behovet okänt; kassan räknas', async () => {
    const result = await byMonth(user, withoutSuppliers);
    expect(result).toMatchObject({ outcome: 'unknown', complete: false, first_deficit: null, need_ore: null });
    expect(result.unknown).toStrictEqual([{ source: 'leverantorsfakturor', reason: expect.any(String) }]);
    expect(result.unknown[0]!.reason.length).toBeGreaterThan(0);
    expect(result.months.map((m) => [m.opening_ore, m.closing_ore])).toStrictEqual([[500000, 500000], [500000, 500000], [500000, 500000]]);
    expect(result.months.every((m) => m.inflow_ore === 0 && m.outflow_ore === 0)).toBe(true);
  });
});

type Klient = Parameters<typeof liquidityByMonth>[0];
/** Kör `fn` i en tenant-transaktion som alltid rullas tillbaka, som `byMonth`. */
async function iTenant<T>(user: TestUser, companyId: string, fn: (klient: Klient) => Promise<T>): Promise<T> {
  const klient = await pool.connect();
  try {
    await klient.query('BEGIN');
    await setTenantContext(klient, user.userId, companyId);
    return await fn(klient);
  } finally {
    try { await klient.query('ROLLBACK'); } finally { klient.release(); }
  }
}

describe('recurringMonthOre — abonnemangens enda definition (6.5 R)', () => {
  let user: TestUser;
  let companyId: string;
  beforeAll(async () => {
    user = await registerUser('abonnemang65');
    companyId = await createCompany(user.token, 'Abonnemang AB');
    await createFiscalYear(companyId, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    const customer = await api.post(`${co(companyId)}/customers`).set(auth(user)).send({ name: 'Abonnent AB' });
    expect(customer.status, JSON.stringify(customer.body)).toBe(201);
    await action(user, companyId, 'create_recurring_invoice', {
      customer_id: customer.body.customer.id, title: 'Support', interval: 'monthly', next_run_date: '2026-12-01',
      lines: [{ description: 'Support', quantity: 1, unit_price_ore: 300000, vat_rate: 25 }],
    });
    const paused = await action(user, companyId, 'create_recurring_invoice', {
      customer_id: customer.body.customer.id, title: 'Kvartalsavtal', interval: 'quarterly', next_run_date: '2026-12-01',
      lines: [{ description: 'Kvartalsavtal', quantity: 1, unit_price_ore: 900000, vat_rate: 25 }],
    });
    await action(user, companyId, 'set_recurring_active', { recurring_id: paused.id, active: false });
  });
  it('R1: tjänsten och styrvyn läser samma tal; den pausade mallen räknas inte', async () => {
    const { month, steering } = await iTenant(user, companyId, async (klient) => ({
      month: await recurringMonthOre(klient, companyId, '2026-11-20'),
      steering: await steeringOverview(klient, companyId, { as_of: '2026-11-20' }),
    }));
    expect(month).toBe(300000);
    expect(steering.coverage.recurring_month_ore).toBe(300000);
    expect(steering.coverage.known_next_3_months_ore).toBe(900000);
  });
});

// Facit som literaler: provet läser aldrig listorna ur koden det prövar.
const RAKNADE_ID = ['kundfakturor', 'leverantorsfakturor', 'agi_lonebesked'];
const OBELAGDA = [
  { id: 'abonnemang', side: 'in' },
  { id: 'ofakturerad_tid', side: 'in' },
  { id: 'rot_rut_1513', side: 'in' },
  { id: 'ovriga_fordringar_15_16', side: 'in' },
  { id: 'moms_26xx', side: 'out' },
  { id: 'agi_rest_2710_2730', side: 'out' },
  { id: 'bolagsskatt', side: 'out' },
  { id: 'skatteskulder_25xx', side: 'out' },
  { id: 'semesterloner_2920', side: 'out' },
  { id: 'ovriga_kortfristiga_2890', side: 'out' },
  { id: 'ovriga_skulder_24_29', side: 'out' },
];
const OBELAGDA_ID = OBELAGDA.map((s) => s.id);
const KONTOINDELNING = [
  { from: 1500, to: 1512, id: 'ovriga_fordringar_15_16' },
  { from: 1513, to: 1513, id: 'rot_rut_1513' },
  { from: 1514, to: 1699, id: 'ovriga_fordringar_15_16' },
  { from: 2400, to: 2499, id: 'ovriga_skulder_24_29' },
  { from: 2500, to: 2599, id: 'skatteskulder_25xx' },
  { from: 2600, to: 2699, id: 'moms_26xx' },
  { from: 2700, to: 2709, id: 'ovriga_skulder_24_29' },
  { from: 2710, to: 2719, id: 'agi_rest_2710_2730' },
  { from: 2720, to: 2729, id: 'ovriga_skulder_24_29' },
  { from: 2730, to: 2739, id: 'agi_rest_2710_2730' },
  { from: 2740, to: 2889, id: 'ovriga_skulder_24_29' },
  { from: 2890, to: 2899, id: 'ovriga_kortfristiga_2890' },
  { from: 2900, to: 2919, id: 'ovriga_skulder_24_29' },
  { from: 2920, to: 2920, id: 'semesterloner_2920' },
  { from: 2921, to: 2999, id: 'ovriga_skulder_24_29' },
];

type Underlag = Parameters<typeof notCountedRows>[0];
const underlag = (over: Partial<Underlag> = {}): Underlag => ({
  recurring_month_ore: 0, unbilled_time_ore: 0, vat_net_ore: 0, agi_account_rest_ore: 0, corporate_tax_ore: 0,
  open_receivables_ore: 0, open_payables_ore: 0, ledger: [], next_vat_due: null, next_agi_due: null, ...over,
});
const beloppPerId = (u: Underlag) => Object.fromEntries(notCountedRows(u).map((r) => [r.id, r.amount_ore]));
const HUVUDBOK = [
  { account_number: 1930, debit_ore: 9999, credit_ore: 0 },
  { account_number: 1510, debit_ore: 1000, credit_ore: 0 },
  { account_number: 1513, debit_ore: 2000, credit_ore: 0 },
  { account_number: 1630, debit_ore: 300, credit_ore: 0 },
  { account_number: 1790, debit_ore: 999, credit_ore: 0 },
  { account_number: 2081, debit_ore: 0, credit_ore: 999 },
  { account_number: 2350, debit_ore: 0, credit_ore: 999 },
  { account_number: 2440, debit_ore: 1000, credit_ore: 5000 },
  { account_number: 2510, debit_ore: 500, credit_ore: 0 },
  { account_number: 2611, debit_ore: 0, credit_ore: 7000 },
  { account_number: 2710, debit_ore: 0, credit_ore: 8000 },
  { account_number: 2731, debit_ore: 0, credit_ore: 9000 },
  { account_number: 2893, debit_ore: 0, credit_ore: 700 },
  { account_number: 2920, debit_ore: 0, credit_ore: 600 },
  { account_number: 2990, debit_ore: 0, credit_ore: 800 },
];
const SKATTEINTERVALL: Array<[number, number]> = [[2600, 2699], [2710, 2719], [2730, 2739]];
/** Saldot på ett intervall ur en huvudbok, räknat i provet: debet − kredit för `in`, kredit − debet för `out`. */
function intervallsaldo(
  bok: ReadonlyArray<{ account_number: number; debit_ore: number; credit_ore: number }>,
  min: number, max: number, sida: 'in' | 'out', utom: ReadonlyArray<[number, number]> = [],
): number {
  return bok
    .filter((r) => r.account_number >= min && r.account_number <= max
      && !utom.some(([a, b]) => r.account_number >= a && r.account_number <= b))
    .reduce((s, r) => s + (sida === 'in' ? r.debit_ore - r.credit_ore : r.credit_ore - r.debit_ore), 0);
}

describe('notCountedRows — det obelagda, rent (6.5 E)', () => {
  it('E1: elva rader i listans ordning, också med noll, sex nycklar och olika skäl', () => {
    expect(NOT_COUNTED_LIQUIDITY_SOURCES).toStrictEqual(OBELAGDA);
    const rader = notCountedRows(underlag());
    expect(rader.map(({ id, side }) => ({ id, side }))).toStrictEqual(OBELAGDA);
    for (const post of rader) {
      expect(Object.keys(post).sort(), post.id).toStrictEqual(['amount_ore', 'id', 'next_due_date', 'reason', 'reservation', 'side']);
      expect(post.amount_ore, post.id).toBe(0);
      expect(post.reason.trim().length, post.id).toBeGreaterThan(0);
    }
    expect(new Set(rader.map((r) => r.reason)).size).toBe(rader.length);
    expect(COUNTED_LIQUIDITY_SOURCES.map((s) => s.id)).toStrictEqual(RAKNADE_ID);
    expect(rader.filter((r) => RAKNADE_ID.includes(r.id))).toEqual([]);
  });
  it('E2: beloppen ur underlaget; moms och rest bär sina datum och reservationer', () => {
    const rader = notCountedRows(underlag({
      recurring_month_ore: 1000, unbilled_time_ore: 2000, vat_net_ore: 3000, agi_account_rest_ore: 4000,
      corporate_tax_ore: 5000, next_vat_due: '2026-12-12', next_agi_due: '2026-12-14',
    }));
    const odaterad = { next_due_date: null, reason: expect.any(String), reservation: null };
    expect(rader).toStrictEqual([
      { id: 'abonnemang', side: 'in', amount_ore: 3000, ...odaterad },
      { id: 'ofakturerad_tid', side: 'in', amount_ore: 2000, ...odaterad },
      { id: 'rot_rut_1513', side: 'in', amount_ore: 0, ...odaterad },
      { id: 'ovriga_fordringar_15_16', side: 'in', amount_ore: 0, ...odaterad },
      { id: 'moms_26xx', side: 'out', amount_ore: 3000, next_due_date: '2026-12-12', reason: expect.any(String), reservation: VAT_UNSETTLED_NOTE.trim() },
      { id: 'agi_rest_2710_2730', side: 'out', amount_ore: 4000, next_due_date: '2026-12-14', reason: expect.any(String), reservation: AGI_REST_NOTE },
      { id: 'bolagsskatt', side: 'out', amount_ore: 5000, ...odaterad },
      { id: 'skatteskulder_25xx', side: 'out', amount_ore: 0, ...odaterad },
      { id: 'semesterloner_2920', side: 'out', amount_ore: 0, ...odaterad },
      { id: 'ovriga_kortfristiga_2890', side: 'out', amount_ore: 0, ...odaterad },
      { id: 'ovriga_skulder_24_29', side: 'out', amount_ore: 0, ...odaterad },
    ]);
    expect(VAT_UNSETTLED_NOTE.startsWith(' Momsnettot är ett kontosaldo utan periodmärkning: ')).toBe(true);
    expect(AGI_REST_NOTE.startsWith('Restsaldot på 2710/2730 är ett kontosaldo utan periodmärkning')).toBe(true);
  });
  it('E3: ett negativt netto är ingen skuld — tecknet står kvar, datum och reservation är null', () => {
    const rader = notCountedRows(underlag({
      vat_net_ore: -5000, agi_account_rest_ore: -3000, next_vat_due: '2026-12-12', next_agi_due: '2026-12-12',
    }));
    const moms = rader.find((r) => r.id === 'moms_26xx')!;
    const rest = rader.find((r) => r.id === 'agi_rest_2710_2730')!;
    expect(moms).toMatchObject({ side: 'out', amount_ore: -5000, next_due_date: null, reservation: null });
    expect(rest).toMatchObject({ side: 'out', amount_ore: -3000, next_due_date: null, reservation: null });
    expect(moms.reason).toContain('fordran');
  });
  it('E4: ogiltiga belopp, spill, datum och huvudboksrader kastar', () => {
    const fel: Array<Partial<Underlag>> = [
      { vat_net_ore: 10.5 },
      { corporate_tax_ore: Number.MAX_SAFE_INTEGER + 1 },
      { recurring_month_ore: Math.floor(Number.MAX_SAFE_INTEGER / 2) },
      { next_vat_due: '2026-02-30' },
      { ledger: [{ account_number: 1510, debit_ore: 10.5, credit_ore: 0 }] },
      { ledger: [{ account_number: 1510.5, debit_ore: 100, credit_ore: 0 }] },
    ];
    for (const over of fel) expect(() => notCountedRows(underlag(over)), JSON.stringify(over)).toThrow();
    expect(() => notCountedRows(underlag())).not.toThrow();
  });
  it('E5: ett netto på noll är ingen skuld — inga datum och inga reservationer', () => {
    const rader = notCountedRows(underlag({ next_vat_due: '2026-12-12', next_agi_due: '2026-12-14' }));
    expect(rader.map((r) => r.id)).toStrictEqual(OBELAGDA_ID);
    expect(rader.map((r) => [r.next_due_date, r.reservation])).toStrictEqual(OBELAGDA_ID.map(() => [null, null]));
  });
  it('E6: kontoindelningen täcker 1500–1699 och 2400–2999 exakt en gång per konto', () => {
    expect(NOT_COUNTED_ACCOUNT_PARTITION).toStrictEqual(KONTOINDELNING);
    const traffar = (konto: number) => NOT_COUNTED_ACCOUNT_PARTITION.filter((d) => konto >= d.from && konto <= d.to);
    const konton = [...Array.from({ length: 200 }, (_, i) => 1500 + i), ...Array.from({ length: 600 }, (_, i) => 2400 + i)];
    expect(konton).toHaveLength(800);
    for (const konto of konton) expect(traffar(konto), String(konto)).toHaveLength(1);
    for (const konto of [1499, 1700, 2399, 3000]) expect(traffar(konto), String(konto)).toEqual([]);
    expect([...new Set(NOT_COUNTED_ACCOUNT_PARTITION.map((d) => d.id))].sort()).toStrictEqual([
      'agi_rest_2710_2730', 'moms_26xx', 'ovriga_fordringar_15_16', 'ovriga_kortfristiga_2890',
      'ovriga_skulder_24_29', 'rot_rut_1513', 'semesterloner_2920', 'skatteskulder_25xx',
    ]);
    const sida = new Map(NOT_COUNTED_LIQUIDITY_SOURCES.map((s) => [s.id, s.side]));
    for (const d of NOT_COUNTED_ACCOUNT_PARTITION) {
      expect(sida.has(d.id), d.id).toBe(true);
      const omrade = sida.get(d.id) === 'in' ? { min: 1500, max: 1699 } : { min: 2400, max: 2999 };
      expect(d.from >= omrade.min && d.to <= omrade.max, JSON.stringify(d)).toBe(true);
    }
    expect(traffar(HOUSEWORK_RECEIVABLE_ACCOUNT)).toStrictEqual([
      { from: HOUSEWORK_RECEIVABLE_ACCOUNT, to: HOUSEWORK_RECEIVABLE_ACCOUNT, id: 'rot_rut_1513' },
    ]);
    for (const konto of [2600, 2699]) expect(traffar(konto)[0]!.id, String(konto)).toBe('moms_26xx');
    for (const konto of [2710, 2719, 2730, 2739]) expect(traffar(konto)[0]!.id, String(konto)).toBe('agi_rest_2710_2730');
  });
  it('E7: varje planterat konto hamnar i sin rad, reskontran dras av och avstämningen går jämnt', () => {
    const utfall = beloppPerId(underlag({ ledger: HUVUDBOK, open_receivables_ore: 600, open_payables_ore: 1500 }));
    expect(utfall).toStrictEqual({
      abonnemang: 0, ofakturerad_tid: 0, rot_rut_1513: 2000, ovriga_fordringar_15_16: 700,
      moms_26xx: 0, agi_rest_2710_2730: 0, bolagsskatt: 0, skatteskulder_25xx: -500,
      semesterloner_2920: 600, ovriga_kortfristiga_2890: 700, ovriga_skulder_24_29: 3300,
    });
    // Avstämningen mot huvudboken, räknad i provet och inte ur funktionen.
    const fordringar = intervallsaldo(HUVUDBOK, 1500, 1699, 'in');
    expect(fordringar).toBe(3300);
    expect(utfall.rot_rut_1513! + utfall.ovriga_fordringar_15_16! + 600).toBe(fordringar);
    const skulder = intervallsaldo(HUVUDBOK, 2400, 2999, 'out', SKATTEINTERVALL);
    expect(skulder).toBe(5600);
    expect(utfall.skatteskulder_25xx! + utfall.semesterloner_2920! + utfall.ovriga_kortfristiga_2890!
      + utfall.ovriga_skulder_24_29! + 1500).toBe(skulder);
    expect(beloppPerId(underlag({ ledger: HUVUDBOK, open_receivables_ore: 5000 })).ovriga_fordringar_15_16).toBe(-3700);
  });
});

/** Kassan mot aktiekapitalet (2081, utanför kontoindelningen); `cashSeed` krediterar 1510 och hade gett en restrad. */
async function kapitalSeed(user: TestUser, companyId: string, fiscalYearId: string, date: string, amount: number) {
  await approveAction(user, companyId, 'post_voucher', {
    fiscal_year_id: fiscalYearId, voucher_date: date, description: 'Ingående kassa mot aktiekapital',
    lines: [{ account_number: 1930, debit_ore: amount }, { account_number: 2081, credit_ore: amount }],
  });
}
/** Bolagsspecifikt konto (2920 finns inte i standardkontoplanen). */
async function createAccount(user: TestUser, companyId: string, account_number: number, name: string) {
  const res = await api.post(`${co(companyId)}/accounting/accounts`).set(auth(user)).send({
    account_number, name, account_type: 'liability',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}
/**
 * Bristerna i ett svar, rent: fel räknade källor, fel obelagda poster, ett id i
 * båda listorna, eller månader som bär något annat än de räknade källorna.
 */
function obelagtBrister(svar: LiquidityByMonth): string[] {
  const brister: string[] = [];
  const raknade = svar.counted.map((s) => s.id);
  const obelagda = svar.not_counted.map((r) => r.id);
  if (JSON.stringify(raknade) !== JSON.stringify(RAKNADE_ID)) brister.push(`räknade källor: ${raknade.join(', ')}`);
  if (JSON.stringify(obelagda) !== JSON.stringify(OBELAGDA_ID)) brister.push(`obelagda poster: ${obelagda.join(', ')}`);
  for (const id of obelagda) if (raknade.includes(id)) brister.push(`${id} står både räknad och obelagd`);
  for (const [sida, falt] of [['in', 'inflow_ore'], ['out', 'outflow_ore']] as const) {
    const manader = svar.months.reduce((s, m) => s + m[falt], 0);
    const kallor = svar.counted.filter((s) => s.side === sida).reduce((s, k) => s + k.amount_ore, 0);
    if (manader !== kallor) brister.push(`månadernas ${falt} ${manader} skiljer sig från de räknade källorna ${kallor}`);
  }
  return brister;
}
const NYCKLAR = ['amount_ore', 'id', 'next_due_date', 'reason', 'reservation', 'side'];
const AS_OF_65 = '2026-11-20';
const rad = (svar: LiquidityByMonth, id: string) => {
  const hittad = svar.not_counted.find((r) => r.id === id);
  expect(hittad, `${id} saknas: ${JSON.stringify(svar.not_counted)}`).toBeDefined();
  return hittad!;
};

describe('liquidityByMonth — det obelagda för sig (6.5 N)', () => {
  let user: TestUser;
  let obelagt: string;
  let tomt: string;
  let reskontra: string;
  /** P: det bokförda lönebeskedets skatt och avgift, räknad i månaderna. */
  let agiP: number;
  beforeAll(async () => {
    user = await registerUser('obelagt65');
    obelagt = await createCompany(user.token, 'Obelagt AB');
    const fy = await createFiscalYear(obelagt, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await createAccount(user, obelagt, 2920, 'Upplupna semesterlöner');
    await kapitalSeed(user, obelagt, fy.id, '2026-09-01', 5000000);
    await approveAction(user, obelagt, 'post_voucher', {
      fiscal_year_id: fy.id, voucher_date: '2026-10-15', description: 'Fordringar och skulder utan datum',
      lines: [
        { account_number: 1510, debit_ore: 12500000 },
        { account_number: 3001, credit_ore: 10000000 },
        { account_number: 2611, credit_ore: 2500000 },
        { account_number: 7010, debit_ore: 30000 },
        { account_number: 2710, credit_ore: 30000 },
        { account_number: 1513, debit_ore: 40000 },
        { account_number: 1510, credit_ore: 40000 },
        { account_number: 7010, debit_ore: 20000 },
        { account_number: 2920, credit_ore: 20000 },
        { account_number: 1510, debit_ore: 15000 },
        { account_number: 2890, credit_ore: 15000 },
        { account_number: 1510, debit_ore: 25000 },
        { account_number: 2990, credit_ore: 25000 },
      ],
    });
    const receipt = await action(user, obelagt, 'create_receipt', {
      receipt_date: '2026-10-20', description: 'Kontorsmaterial', net_ore: 40000, vat_rate: 25, expense_account: 6110,
    });
    await approveAction(user, obelagt, 'book_receipt', { receipt_id: receipt.id });
    const employee = await action(user, obelagt, 'create_employee', { name: 'Lönetagare', monthly_salary_ore: 1000000, tax_rate: 23 });
    const payslip = await action(user, obelagt, 'create_payslip', { employee_id: employee.id, period: '2026-10', payment_date: '2026-10-23' });
    agiP = payslip.tax_ore + payslip.employer_contribution_ore;
    await approveAction(user, obelagt, 'book_payslip', { payslip_id: payslip.id });
    const customer = await api.post(`${co(obelagt)}/customers`).set(auth(user)).send({ name: 'Abonnent AB' });
    expect(customer.status, JSON.stringify(customer.body)).toBe(201);
    await action(user, obelagt, 'create_recurring_invoice', {
      customer_id: customer.body.customer.id, title: 'Support', interval: 'monthly', next_run_date: '2026-12-01',
      lines: [{ description: 'Support', quantity: 1, unit_price_ore: 300000, vat_rate: 25 }],
    });
    const project = await action(user, obelagt, 'create_project', {
      name: 'Uppdraget', customer_id: customer.body.customer.id, hourly_rate_ore: 100000,
    });
    await action(user, obelagt, 'log_time', { project_id: project.id, work_date: '2026-11-18', minutes: 120, description: 'Arbete' });

    tomt = await createCompany(user.token, 'Tomt AB');
    const fyTomt = await createFiscalYear(tomt, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await kapitalSeed(user, tomt, fyTomt.id, '2026-09-01', 1000000);

    reskontra = await createCompany(user.token, 'Reskontra AB');
    const fyReskontra = await createFiscalYear(reskontra, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await kapitalSeed(user, reskontra, fyReskontra.id, '2026-09-01', 1000000);
    await customerInvoice(user, reskontra, fyReskontra.id, '2026-11-10', '2026-12-10', 800000);
    await supplierInvoice(user, reskontra, fyReskontra.id, '2026-11-10', '2027-01-15', 160000);
  });
  it('N1: elva obelagda rader med sida och sex nycklar; inget affärs-id och inget räknat', async () => {
    const svar = await byMonth(user, obelagt);
    expect(svar.not_counted.map(({ id, side }) => ({ id, side }))).toStrictEqual(OBELAGDA);
    for (const r of svar.not_counted) expect(Object.keys(r).sort(), r.id).toStrictEqual(NYCKLAR);
    for (const id of [...svar.not_counted, ...svar.counted].map((s) => s.id)) expect(id).not.toMatch(/deal|affar|affär|pipeline/);
    const raknade = svar.counted.map((s) => s.id);
    expect(svar.not_counted.filter((r) => raknade.includes(r.id))).toEqual([]);
  });
  it('N2: beloppen per obelagd post', async () => {
    const svar = await byMonth(user, obelagt);
    const tid = await action(user, obelagt, 'unbilled_time_report', { to: AS_OF_65 });
    const skatt = await action(user, obelagt, 'tax_overview', { as_of: AS_OF_65 });
    expect(rad(svar, 'abonnemang').amount_ore).toBe(900000);
    expect(rad(svar, 'ofakturerad_tid').amount_ore).toBe(tid.totals.amount_ore);
    expect(rad(svar, 'ofakturerad_tid').amount_ore).toBeGreaterThan(0);
    expect(rad(svar, 'rot_rut_1513').amount_ore).toBe(40000);
    expect(rad(svar, 'moms_26xx').amount_ore).toBe(2490000);
    expect(rad(svar, 'bolagsskatt').amount_ore).toBe(skatt.liability.estimated_corporate_tax_ore);
    expect(rad(svar, 'bolagsskatt').amount_ore).toBeGreaterThan(0);
    expect(rad(svar, 'semesterloner_2920').amount_ore).toBe(20000);
    expect(rad(svar, 'ovriga_kortfristiga_2890').amount_ore).toBe(15000);
    for (const r of svar.not_counted) expect(r.reason.trim().length, r.id).toBeGreaterThan(0);
  });
  it('N3: restsaldot på 2710/2730 utan bruttometodens dubbelräkning', async () => {
    const svar = await byMonth(user, obelagt);
    expect(agiP).toBeGreaterThan(0);
    expect(rad(svar, 'agi_rest_2710_2730').amount_ore).toBe(30000);
    expect(svar.counted.find((s) => s.id === 'agi_lonebesked')).toStrictEqual({
      id: 'agi_lonebesked', side: 'out', amount_ore: agiP, overdue_ore: agiP,
    });
  });
  it('N4: nästa förfallodag och reservationen bara på de periodlösa skatteskulderna', async () => {
    const svar = await byMonth(user, obelagt);
    const skatt = await action(user, obelagt, 'tax_overview', { as_of: AS_OF_65 });
    const prognos = await action(user, obelagt, 'liquidity_forecast', { as_of: AS_OF_65 }) as Liquidity;
    const nasta = (typ: string) => (skatt.deadlines as Array<{ type: string; due_date: string }>)
      .find((d) => d.type === typ && d.due_date >= AS_OF_65)?.due_date;
    expect(nasta('vat')).toBeDefined();
    expect(nasta('agi')).toBeDefined();
    const moms = rad(svar, 'moms_26xx');
    const rest = rad(svar, 'agi_rest_2710_2730');
    expect(moms).toMatchObject({ next_due_date: nasta('vat'), reservation: VAT_UNSETTLED_NOTE.trim() });
    expect(prognos.sources.find((s) => s.id === 'moms')!.note).toContain(moms.reservation!);
    expect(rest).toMatchObject({ next_due_date: nasta('agi'), reservation: AGI_REST_NOTE });
    const ovriga = svar.not_counted.filter((r) => r.id !== 'moms_26xx' && r.id !== 'agi_rest_2710_2730');
    expect(ovriga).toHaveLength(9);
    for (const r of ovriga) expect([r.next_due_date, r.reservation], r.id).toStrictEqual([null, null]);
  });
  it('N5: månaderna bär bara de räknade källorna', async () => {
    const svar = await byMonth(user, obelagt);
    expect(obelagtBrister(svar)).toEqual([]);
    expect(svar.months.map((m) => m.inflow_ore)).toStrictEqual([0, 0, 0]);
    expect(svar.months.map((m) => m.outflow_ore)).toStrictEqual([agiP, 0, 0]);
  });
  it('N6: negativ kontroll — abonnemanget som inbetalning fälls i tre former', async () => {
    const svar = await byMonth(user, obelagt);
    const raknat = structuredClone(svar);
    raknat.counted.push({ id: 'abonnemang', side: 'in', amount_ore: 900000, overdue_ore: 0 });
    raknat.months[0]!.inflow_ore += 900000;
    const dolt = structuredClone(svar);
    dolt.months[0]!.inflow_ore += 900000;
    const borttaget = structuredClone(svar);
    borttaget.not_counted = borttaget.not_counted.filter((r) => r.id !== 'abonnemang');
    for (const [namn, felaktigt] of [['P1', raknat], ['P2', dolt], ['P3', borttaget]] as const) {
      expect(obelagtBrister(felaktigt).length, namn).toBeGreaterThan(0);
    }
    expect(obelagtBrister(svar)).toEqual([]);
  });
  it('N7: en öppen affär ändrar ingenting', async () => {
    const fore = await byMonth(user, obelagt);
    const synk = await action(user, obelagt, 'sync_crm_deals', {
      observed_at: '2026-11-19T08:00:00Z',
      deals: [{
        source_ref: 'linear:LOC-6501', title: 'Stor affär', organization: { name: 'Köparen AB' },
        value_ore: 50000000, last_activity_at: '2026-11-19T08:00:00Z',
      }],
    });
    expect(synk.cached).toBe(1);
    const efter = await byMonth(user, obelagt);
    expect(fore.not_counted).toHaveLength(11);
    expect(efter.not_counted).toHaveLength(11);
    expect(efter).toStrictEqual(fore);
  });
  it('N8: ett tomt bolag har alla elva rader, med noll och utan datum', async () => {
    const svar = await byMonth(user, tomt);
    expect(svar.not_counted.map((r) => r.id)).toStrictEqual(OBELAGDA_ID);
    expect(svar.not_counted.map((r) => r.amount_ore)).toStrictEqual(OBELAGDA_ID.map(() => 0));
    for (const r of svar.not_counted) {
      expect(r.reason.trim().length, r.id).toBeGreaterThan(0);
      expect([r.next_due_date, r.reservation], r.id).toStrictEqual([null, null]);
    }
  });
  it('N9: fordringar och kostnader utan datum står obelagda, och avstämningen mot huvudboken går jämnt', async () => {
    const svar = await byMonth(user, obelagt);
    expect(rad(svar, 'ovriga_fordringar_15_16').amount_ore).toBe(12500000);
    expect(rad(svar, 'ovriga_skulder_24_29').amount_ore).toBe(75000);
    expect(rad(svar, 'skatteskulder_25xx').amount_ore).toBe(0);
    const bok = await iTenant(user, obelagt, (klient) => accountSums(klient, obelagt, { to: AS_OF_65 }));
    const belopp = (id: string) => rad(svar, id).amount_ore;
    // Inga kundfakturor och inga leverantörsfakturor; P är det räknade lönebeskedet på 2710/2731.
    expect(intervallsaldo(bok, 1500, 1699, 'in')).toBe(belopp('rot_rut_1513') + belopp('ovriga_fordringar_15_16'));
    expect(intervallsaldo(bok, 2400, 2999, 'out')).toBe(
      belopp('moms_26xx') + belopp('agi_rest_2710_2730') + agiP + belopp('skatteskulder_25xx')
      + belopp('semesterloner_2920') + belopp('ovriga_kortfristiga_2890') + belopp('ovriga_skulder_24_29'),
    );
  });
  it('N10: en bokförd faktura står bara räknad, och restraderna är 0', async () => {
    const svar = await byMonth(user, reskontra);
    const raknat = Object.fromEntries(svar.counted.map((s) => [s.id, s.amount_ore]));
    expect(raknat.kundfakturor).toBe(1000000);
    expect(raknat.leverantorsfakturor).toBe(200000);
    const bok = await iTenant(user, reskontra, (klient) => accountSums(klient, reskontra, { to: AS_OF_65 }));
    expect(intervallsaldo(bok, 1510, 1510, 'in')).toBe(1000000);
    expect(rad(svar, 'ovriga_fordringar_15_16').amount_ore).toBe(0);
    expect(rad(svar, 'ovriga_skulder_24_29').amount_ore).toBe(0);
  });
});

describe('liquidity_by_month — läsåtgärden (6.6 T)', () => {
  let user: TestUser;
  let granne: TestUser;
  let atgard: string;
  let grannbolag: string;
  let aiToken: string;
  beforeAll(async () => {
    user = await registerUser('atgard66');
    atgard = await createCompany(user.token, 'Åtgärd AB');
    const fy = await createFiscalYear(atgard, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await kapitalSeed(user, atgard, fy.id, '2026-09-01', 2000000);
    await customerInvoice(user, atgard, fy.id, '2026-11-10', '2026-12-10', 800000);
    await supplierInvoice(user, atgard, fy.id, '2026-11-10', '2027-01-15', 160000);
    const customer = await api.post(`${co(atgard)}/customers`).set(auth(user)).send({ name: 'Abonnent AB' });
    expect(customer.status, JSON.stringify(customer.body)).toBe(201);
    await action(user, atgard, 'create_recurring_invoice', {
      customer_id: customer.body.customer.id, title: 'Support', interval: 'monthly', next_run_date: '2026-12-01',
      lines: [{ description: 'Support', quantity: 1, unit_price_ore: 300000, vat_rate: 25 }],
    });
    // AI:ns väg in: ett AI-token mintat av ägaren, låst till bolaget.
    const mint = await api.post(`${co(atgard)}/agent-tokens`).set(auth(user)).send({ name: 'AI 6.6' });
    expect(mint.status, JSON.stringify(mint.body)).toBe(201);
    aiToken = mint.body.token as string;

    granne = await registerUser('granne66');
    grannbolag = await createCompany(granne.token, 'Granne AB');
    const fyGranne = await createFiscalYear(grannbolag, auth(granne), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await kapitalSeed(granne, grannbolag, fyGranne.id, '2026-09-01', 500000);
  });
  it('T1: ägaren och AI:n får samma svar som funktionen, efter JSON-transporten', async () => {
    const svar = await iTenant(user, atgard, (k) => liquidityByMonth(k, atgard, '2026-11-20'));
    const facit = JSON.parse(JSON.stringify(svar)) as LiquidityByMonth;
    // Positiv kontroll: facit bär det obelagda och de räknade fakturorna.
    expect(facit.not_counted).toHaveLength(11);
    expect(rad(facit, 'abonnemang').amount_ore).toBe(900000);
    const raknat = Object.fromEntries(facit.counted.map((s) => [s.id, s.amount_ore]));
    expect(raknat.kundfakturor).toBe(1000000);
    expect(raknat.leverantorsfakturor).toBe(200000);

    const agarens = await action(user, atgard, 'liquidity_by_month', { as_of: '2026-11-20' });
    expect(agarens).toStrictEqual(facit);
    const ai = await api.post(`${co(atgard)}/actions/liquidity_by_month`)
      .set('Authorization', `Bearer ${aiToken}`).send({ as_of: '2026-11-20' });
    expect(ai.status, JSON.stringify(ai.body)).toBe(200);
    expect(ai.body.result).toStrictEqual(facit);

    // Negativ kontroll: utan det obelagda är svaret inte funktionens.
    const utanObelagt: Partial<LiquidityByMonth> = structuredClone(agarens);
    delete utanObelagt.not_counted;
    expect(utanObelagt).not.toStrictEqual(facit);

    // Utan as_of löser databasen dagen; bara formen prövas (Kända gränser).
    const idag = await action(user, atgard, 'liquidity_by_month', {});
    expect(idag.as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(idag.not_counted).toHaveLength(11);
  });
  it('T2: grannbolagets användare får 404, ägaren 200, och grannen sitt eget svar', async () => {
    const grannens = await api.post(`${co(atgard)}/actions/liquidity_by_month`).set(auth(granne)).send({ as_of: '2026-11-20' });
    expect(grannens.status, JSON.stringify(grannens.body)).toBe(404);
    expect(grannens.body).toStrictEqual({ error: 'not_found' });
    const agarens = await api.post(`${co(atgard)}/actions/liquidity_by_month`).set(auth(user)).send({ as_of: '2026-11-20' });
    expect(agarens.status, JSON.stringify(agarens.body)).toBe(200);

    const eget = await action(granne, grannbolag, 'liquidity_by_month', { as_of: '2026-11-20' }) as LiquidityByMonth;
    expect(rad(eget, 'abonnemang').amount_ore).toBe(0);
    expect(eget.counted.find((s) => s.id === 'kundfakturor')!.amount_ore).toBe(0);
    expect(eget).not.toStrictEqual(agarens.body.result);
  });
  it('T3: ogiltigt datum, fel form, fel typ och ett bolag i indata ger 400', async () => {
    for (const indata of [
      { as_of: '2026-02-30' },
      { as_of: '20261120' },
      { as_of: 20261120 },
      { as_of: '2026-11-20', company_id: grannbolag },
    ]) {
      const res = await api.post(`${co(atgard)}/actions/liquidity_by_month`).set(auth(user)).send(indata);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error, JSON.stringify(indata)).toBe('validation_error');
    }
  });
});

const AVSNITTSRUBRIK = '## Likviditeten per kalendermånad som läsåtgärd (crm 6.6)';
const AVSNITTSTERMER = ['liquidity_by_month', 'liquidityByMonth', 'as_of', 'months', 'counted', 'unknown', 'not_counted'];
/**
 * Avsnittets brister, rent: rubriken exakt en gång, inga underrubriker, termerna
 * och de obelagda id:na inom backticks, och att det obelagda och öppna affärer
 * aldrig räknas in. Dokumentet bryter raderna vid cirka 80 tecken, så orden
 * jämförs med blanktecknen sammanslagna.
 */
function avsnittsbrister(doc: string): string[] {
  const delar = doc.split(AVSNITTSRUBRIK);
  const brister: string[] = [];
  if (delar.length !== 2) brister.push(`rubriken står ${delar.length - 1} gånger`);
  if (delar.length < 2) return brister;
  const avsnitt = delar[1]!.split('\n## ')[0]!;
  if (/^###/m.test(avsnitt)) brister.push('avsnittet har en ###-rad');
  for (const term of [...AVSNITTSTERMER, ...OBELAGDA_ID]) {
    if (!avsnitt.includes('`' + term + '`')) brister.push(`${term} står inte inom backticks`);
  }
  const platt = avsnitt.replace(/\s+/g, ' ');
  for (const ord of ['öppna affärer', 'räknas aldrig in']) {
    if (!platt.includes(ord)) brister.push(`«${ord}» saknas`);
  }
  return brister;
}
/**
 * Rubrikstyckets brister, rent och som continuityvakt: texten före första
 * sessionslogg, historik eller logg, där varje «N actions» ska vara registrets antal.
 */
function rubrikbrister(status: string, antal: number): string[] {
  const klipp = status.search(/^##\s*(Sessionslogg|Historik|Logg)/im);
  const stycke = klipp < 0 ? status : status.slice(0, klipp);
  const tal = [...stycke.matchAll(/(\d+)\s*actions\b/g)].map((m) => Number(m[1]));
  if (tal.length === 0) return ['rubrikstycket nämner inget antal actions'];
  return tal.filter((n) => n !== antal)
    .map((n) => `rubrikstycket påstår ${n} actions, registret har ${antal} — rätta talet i docs/STATUS.md`);
}

describe('dokumentet och rubrikstycket (6.6 D)', () => {
  it('D1: åtgärdsdokumentet beskriver svarets fält och att det obelagda och öppna affärer aldrig räknas in', async () => {
    const doc = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    expect(avsnittsbrister(doc)).toEqual([]);
    // Negativ kontroll: tre planterade kopior, var och en med minst en brist.
    const utanFalt = doc.replaceAll('`not_counted`', 'not_counted');
    const utanAffarer = doc.replace(/öppna\s+affärer/g, 'affärer');
    const dubbelRubrik = `${doc}\n${AVSNITTSRUBRIK}\n`;
    for (const [namn, kopia] of [['P1', utanFalt], ['P2', utanAffarer], ['P3', dubbelRubrik]] as const) {
      expect(avsnittsbrister(kopia).length, namn).toBeGreaterThan(0);
    }
  });
  it('D2: rubrikstyckets tal är registrets antal, också i källtexten', async () => {
    const status = await readFile(new URL('../../docs/STATUS.md', import.meta.url), 'utf8');
    expect(rubrikbrister(status, ACTIONS.length)).toEqual([]);
    const kalla = await readFile(new URL('../src/actions/registry.ts', import.meta.url), 'utf8');
    expect(kalla.split('\n').filter((r) => r.startsWith('  def({'))).toHaveLength(ACTIONS.length);
    // Negativ kontroll: tre planterade texter, loggen efter klippet läses aldrig.
    const n = ACTIONS.length;
    expect(rubrikbrister(`ett action-lager (${n - 1}\nactions)\n\n## Sessionslogg\n`, n)).toHaveLength(1);
    expect(rubrikbrister('ett action-lager\n\n## Sessionslogg\n', n)).toHaveLength(1);
    expect(rubrikbrister(`ett action-lager (${n} actions)\n\n## Sessionslogg\n\n- ${n - 1} actions\n`, n)).toEqual([]);
  });
});

/** Bokförd kostnad mot banken, i samma form som `cashSeed`. */
async function kostnadSeed(user: TestUser, companyId: string, fiscalYearId: string, date: string, amount: number) {
  await approveAction(user, companyId, 'post_voucher', {
    fiscal_year_id: fiscalYearId, voucher_date: date, description: 'Bokförd kostnad',
    lines: [{ account_number: 6110, debit_ore: amount }, { account_number: 1930, credit_ore: amount }],
  });
}
/**
 * Gapets brister, rent: facit räknas här ur svarets egna fält och aldrig ur
 * funktionen som prövas. Med en snittkostnad över noll är gapet schablonen minus
 * tre månaders kostnad; annars är det okänt, och okänt i samma fall som
 * `months_covered`.
 */
function gapBrister(s: Pick<SteeringOverview, 'cost' | 'coverage'>): string[] {
  const a = s.cost.avg_month_ore;
  const k = s.coverage.known_next_3_months_ore;
  const gap = s.coverage.gap_ore;
  const brister: string[] = [];
  if (a > 0) {
    if (gap !== k - 3 * a) brister.push(`gap_ore ${gap} är inte ${k} − 3 × ${a}`);
    if (!Number.isSafeInteger(gap)) brister.push(`gap_ore ${gap} är inget säkert heltal (${k}, ${a})`);
  } else if (gap !== null) {
    brister.push(`gap_ore ${gap} ska vara null när snittkostnaden är ${a} (schablonen ${k})`);
  }
  if ((gap === null) !== (s.coverage.months_covered === null)) {
    brister.push(`gap_ore ${gap} och months_covered ${s.coverage.months_covered} är inte null i samma fall`);
  }
  return brister;
}
const AS_OF_61 = '2026-11-20';

describe('steeringOverview — täckningsgapet (6.1 K)', () => {
  let user: TestUser;
  let tackning: string;
  let underskott: string;
  let kostnadslost: string;
  const lagesvar = (bolag: string) => iTenant(user, bolag, (k) => steeringOverview(k, bolag, { as_of: AS_OF_61 }));
  beforeAll(async () => {
    user = await registerUser('tackning61');
    tackning = await createCompany(user.token, 'Täckning AB');
    const fy = await createFiscalYear(tackning, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await kostnadSeed(user, tackning, fy.id, '2026-10-15', 1200000);
    await customerInvoice(user, tackning, fy.id, '2026-11-10', '2026-12-10', 800000);
    const customer = await api.post(`${co(tackning)}/customers`).set(auth(user)).send({ name: 'Abonnent AB' });
    expect(customer.status, JSON.stringify(customer.body)).toBe(201);
    await action(user, tackning, 'create_recurring_invoice', {
      customer_id: customer.body.customer.id, title: 'Support', interval: 'monthly', next_run_date: '2026-12-01',
      lines: [{ description: 'Support', quantity: 1, unit_price_ore: 300000, vat_rate: 25 }],
    });
    const project = await action(user, tackning, 'create_project', {
      name: 'Uppdraget', customer_id: customer.body.customer.id, hourly_rate_ore: 100000,
    });
    await action(user, tackning, 'log_time', { project_id: project.id, work_date: '2026-11-18', minutes: 120, description: 'Arbete' });

    underskott = await createCompany(user.token, 'Underskott AB');
    const fyUnderskott = await createFiscalYear(underskott, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await kostnadSeed(user, underskott, fyUnderskott.id, '2026-10-15', 6000000);
    await customerInvoice(user, underskott, fyUnderskott.id, '2026-11-10', '2026-12-10', 400000);

    kostnadslost = await createCompany(user.token, 'Kostnadslöst AB');
    const fyKostnadslost = await createFiscalYear(kostnadslost, auth(user), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    await customerInvoice(user, kostnadslost, fyKostnadslost.id, '2026-11-10', '2026-12-10', 400000);
  });
  it('K1: gapet är schablonen minus tre månaders kostnad, och okänt utan kostnad', () => {
    expect(coverageGapOre(2100000, 100000)).toBe(1800000);
    expect(coverageGapOre(500000, 500000)).toBe(-1000000);
    expect(coverageGapOre(0, 1)).toBe(-3);
    expect(coverageGapOre(500000, 0)).toBeNull();
    expect(coverageGapOre(0, 0)).toBeNull();
    expect(coverageGapOre(100, -5)).toBeNull();
    expect(() => coverageGapOre(1.5, 1)).toThrow();
  });
  it('K2: Täckning AB — de befintliga fälten har dagens värden, och gapet är ett överskott', async () => {
    const svar = await lagesvar(tackning);
    expect(Object.keys(svar).sort()).toStrictEqual(['as_of', 'concentration', 'cost', 'coverage', 'pipeline', 'revenue']);
    // Ett historiskt as_of: ögonblicksbilden är nuläget, så pipen är okänd utan tidpunkt (7.5).
    expect(svar.pipeline).toStrictEqual({ status: 'unknown', observed_at: null, open_value_ore: null, open_count: null, unknown_value_count: null });
    expect(svar.cost).toStrictEqual({ total_12m_ore: 1200000, avg_month_ore: 100000 });
    expect(svar.coverage).toStrictEqual({
      receivables_ore: 1000000, unbilled_time_ore: 200000, recurring_month_ore: 300000,
      known_next_3_months_ore: 2100000, months_covered: 21, gap_ore: 1800000,
    });
    expect(svar.revenue.total_12m_ore).toBe(800000);
    expect(svar.revenue.avg_month_ore).toBe(66667);
    expect(svar.revenue.last3_avg_ore).toBe(266667);
    expect(svar.concentration.top_share_permille).toBe(1000);
    // Positiv kontroll: den ofakturerade tiden är den enda definitionens tal.
    const tid = await action(user, tackning, 'unbilled_time_report', { to: AS_OF_61 });
    expect(tid.totals.amount_ore).toBe(200000);
  });
  it('K3: Underskott AB — det som saknas står med minustecken', async () => {
    const svar = await lagesvar(underskott);
    expect(svar.coverage.known_next_3_months_ore).toBe(500000);
    expect(svar.cost.avg_month_ore).toBe(500000);
    expect(svar.coverage.gap_ore).toBe(-1000000);
    expect(svar.coverage.months_covered).toBe(1);
  });
  it('K4: Kostnadslöst AB — utan bokförd kostnad är gapet okänt, aldrig ett överskott mot noll', async () => {
    const svar = await lagesvar(kostnadslost);
    expect(svar.cost).toStrictEqual({ total_12m_ore: 0, avg_month_ore: 0 });
    expect(svar.coverage.known_next_3_months_ore).toBe(500000);
    expect(svar.coverage.gap_ore).toBeNull();
    expect(svar.coverage.months_covered).toBeNull();
  });
  it('K5: kontrollen godtar svaren och fäller omvänt tecken och ett gap räknat mot noll', async () => {
    const svar = [await lagesvar(tackning), await lagesvar(underskott), await lagesvar(kostnadslost)];
    svar.forEach((s, i) => expect(gapBrister(s), `svar ${i}`).toEqual([]));
    // Negativ kontroll: tre kopior, var och en med minst en brist.
    const [omvantOverskott, omvantUnderskott, motNoll] = svar.map((s) => structuredClone(s));
    omvantOverskott!.coverage.gap_ore = -1800000;
    omvantUnderskott!.coverage.gap_ore = 1000000;
    motNoll!.coverage.gap_ore = 500000;
    for (const [namn, kopia] of [['K2 omvänt', omvantOverskott!], ['K3 omvänt', omvantUnderskott!], ['K4 mot noll', motNoll!]] as const) {
      expect(gapBrister(kopia).length, namn).toBeGreaterThan(0);
    }
  });
});

const TACKNINGSRUBRIK = 'Kostnadstäckning (schablon)';
const OPPNA_AFFARER = 'Öppna affärer räknas inte in i täckningen.';
const MINUS = '−';
/** Hårda blanksteg (U+00A0, U+202F) blir blanksteg, och följder av blanktecken slås ihop. */
const normalisera = (text: string): string => text.replace(/[  ]/g, ' ').replace(/\s+/g, ' ').trim();
const utanTaggar = (text: string): string => normalisera(text.replace(/<[^>]*>/g, ''));
/** Tabellen efter rubriken, eller null. */
function tackningstabell(fragment: string): string | null {
  const efter = fragment.split(TACKNINGSRUBRIK)[1];
  if (efter === undefined) return null;
  return /<table\b[^>]*>[\s\S]*?<\/table>/.exec(efter)?.[0] ?? null;
}
interface Tackningsrad { namn: string; belopp: string; forklaring: string }
/**
 * Kostnadstäckningens rader, rent: radnamnet före `<br>`, förklaringen efter
 * med alla taggar borttagna (förklaringen till Abonnemang × 3 bär en inre
 * amount-span, så den läses aldrig fram till första `</span>`) och beloppet i
 * andra cellen.
 */
function tackningsrader(fragment: string): Tackningsrad[] {
  const tabell = tackningstabell(fragment);
  if (tabell === null) return [];
  const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(tabell)?.[1] ?? '';
  return (tbody.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? []).map((rad) => {
    const celler = [...rad.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]!);
    const [namn = '', forklaring = ''] = (celler[0] ?? '').split(/<br\s*\/?>/);
    return { namn: utanTaggar(namn), belopp: utanTaggar(celler[1] ?? ''), forklaring: utanTaggar(forklaring) };
  });
}
interface Tackningsfacit { rader: Tackningsrad[]; harledning: string }
/** Skillnaderna mot facit, rent: varje rad i ordning, härledningsraden och inga öppna affärer. */
function tackningsBrister(fragment: string, facit: Tackningsfacit): string[] {
  const brister: string[] = [];
  const rader = tackningsrader(fragment);
  if (rader.length !== facit.rader.length) brister.push(`${rader.length} rader, facit har ${facit.rader.length}`);
  facit.rader.forEach((f, i) => {
    const r = rader[i];
    if (r === undefined) return;
    for (const falt of ['namn', 'belopp', 'forklaring'] as const) {
      if (r[falt] !== f[falt]) brister.push(`rad ${i + 1} ${falt}: «${r[falt]}», facit «${f[falt]}»`);
    }
  });
  const harledning = /<p class="harledning"[^>]*>([\s\S]*?)<\/p>/.exec(fragment);
  const text = harledning ? utanTaggar(harledning[1]!) : null;
  if (text !== facit.harledning) brister.push(`härledningsraden: «${text}», facit «${facit.harledning}»`);
  // Pipen bor aldrig i kostnadstäckningens tabell; den står i en egen efter den (7.5).
  const affarer = utanTaggar(fragment).toLowerCase().split('öppna affärer').length - 1;
  if (affarer !== 0) brister.push(`öppna affärer står ${affarer} gånger i kostnadstäckningen, inte noll`);
  return brister;
}
/** Tvåspaltsformen, rent: inget staplas, två rubriker, två celler per rad, förklaringen under radnamnet. */
function tvaspaltBrister(fragment: string): string[] {
  const tabell = tackningstabell(fragment);
  if (tabell === null) return [`ingen tabell efter rubriken ${TACKNINGSRUBRIK}`];
  const brister: string[] = [];
  const oppning = /^<table\b[^>]*>/.exec(tabell)![0];
  if (!oppning.includes('style="min-width:0"')) brister.push(`öppningstaggen saknar min-width:0: ${oppning}`);
  if (oppning.includes('data-staplas')) brister.push('tabellen staplas');
  const thead = /<thead\b[^>]*>([\s\S]*?)<\/thead>/.exec(tabell)?.[1] ?? '';
  const rubriker = thead.match(/<th\b/g)?.length ?? 0;
  if (rubriker !== 2) brister.push(`${rubriker} kolumnrubriker, inte två`);
  const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(tabell)?.[1] ?? '';
  const rader = tbody.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? [];
  if (rader.length === 0) brister.push('tabellen har inga rader');
  rader.forEach((rad, i) => {
    const celler = [...rad.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/g)];
    if (celler.length !== 2) {
      brister.push(`rad ${i + 1} har ${celler.length} celler`);
      return;
    }
    const forsta = celler[0]![2]!;
    if (!/<br\s*\/?>/.test(forsta)) brister.push(`rad ${i + 1}: första cellen saknar <br>`);
    if (!forsta.includes('<span class="muted">')) brister.push(`rad ${i + 1}: första cellen saknar förklaringen`);
    if (!celler[1]![1]!.includes('class="num"')) brister.push(`rad ${i + 1}: andra cellen saknar class="num"`);
  });
  return brister;
}

type Tackningssvar = Pick<SteeringOverview, 'as_of' | 'cost' | 'coverage'>;
const OVERSKOTT: Tackningssvar = {
  as_of: '2026-11-20',
  cost: { total_12m_ore: 1200000, avg_month_ore: 100000 },
  coverage: {
    receivables_ore: 1000000, unbilled_time_ore: 200000, recurring_month_ore: 300000,
    known_next_3_months_ore: 2100000, months_covered: 21, gap_ore: 1800000,
  },
};
const SAKNAS: Tackningssvar = {
  as_of: '2026-11-20',
  cost: { total_12m_ore: 6000000, avg_month_ore: 500000 },
  coverage: {
    receivables_ore: 500000, unbilled_time_ore: 0, recurring_month_ore: 0,
    known_next_3_months_ore: 500000, months_covered: 1, gap_ore: -1000000,
  },
};
const OKANT: Tackningssvar = {
  as_of: '2026-11-20',
  cost: { total_12m_ore: 0, avg_month_ore: 0 },
  coverage: {
    receivables_ore: 500000, unbilled_time_ore: 0, recurring_month_ore: 0,
    known_next_3_months_ore: 500000, months_covered: null, gap_ore: null,
  },
};
const FORKLARING = {
  fakturor: 'Fakturerat men ej betalt — utan hänsyn till förfallodatum',
  tid: 'Utfört arbete till i dag',
  abonnemang: (perManad: string) => `${perManad} kr per månad × 3 — tre månader av varje aktivt abonnemang, även de som slutar tidigare`,
  schablon: 'Inte belagd täckning under en period — se Likviditet nedan',
  kostnad: 'Bokförd kostnad 12 mån ÷ 12 × 3',
  gap: 'Positivt är överskott, negativt är vad som saknas',
  okant: 'Inga bokförda kostnader att jämföra med ännu — gapet räknas inte mot noll',
};
const HARLEDNING = 'Räknat ur bokförda verifikat, obetalda fakturor, aktiva abonnemang och ofakturerad tid per 2026-11-20.';
const FACIT_V1: Tackningsfacit = {
  rader: [
    { namn: 'Obetalda bokförda fakturor', belopp: '10 000,00', forklaring: FORKLARING.fakturor },
    { namn: 'Ofakturerad fakturerbar tid', belopp: '2 000,00', forklaring: FORKLARING.tid },
    { namn: 'Abonnemang × 3', belopp: '9 000,00', forklaring: FORKLARING.abonnemang('3 000,00') },
    { namn: 'Schablon', belopp: '21 000,00', forklaring: FORKLARING.schablon },
    { namn: 'Kostnad tre månader', belopp: `${MINUS}3 000,00`, forklaring: FORKLARING.kostnad },
    { namn: 'Överskott', belopp: '+18 000,00', forklaring: FORKLARING.gap },
  ],
  harledning: `${HARLEDNING} Räcker till ca 21 månaders kostnader.`,
};
const FACIT_V2: Tackningsfacit = {
  rader: [
    { namn: 'Obetalda bokförda fakturor', belopp: '5 000,00', forklaring: FORKLARING.fakturor },
    { namn: 'Ofakturerad fakturerbar tid', belopp: '0,00', forklaring: FORKLARING.tid },
    { namn: 'Abonnemang × 3', belopp: '0,00', forklaring: FORKLARING.abonnemang('0,00') },
    { namn: 'Schablon', belopp: '5 000,00', forklaring: FORKLARING.schablon },
    { namn: 'Kostnad tre månader', belopp: `${MINUS}15 000,00`, forklaring: FORKLARING.kostnad },
    { namn: 'Saknas', belopp: `${MINUS}10 000,00`, forklaring: FORKLARING.gap },
  ],
  harledning: `${HARLEDNING} Räcker till ca 1 månaders kostnader.`,
};
const FACIT_V3: Tackningsfacit = {
  rader: [
    { namn: 'Obetalda bokförda fakturor', belopp: '5 000,00', forklaring: FORKLARING.fakturor },
    { namn: 'Ofakturerad fakturerbar tid', belopp: '0,00', forklaring: FORKLARING.tid },
    { namn: 'Abonnemang × 3', belopp: '0,00', forklaring: FORKLARING.abonnemang('0,00') },
    { namn: 'Schablon', belopp: '5 000,00', forklaring: FORKLARING.schablon },
    { namn: 'Kostnad tre månader', belopp: 'Okänt', forklaring: FORKLARING.kostnad },
    { namn: 'Täckningsgap', belopp: 'Okänt', forklaring: FORKLARING.okant },
  ],
  harledning: `${HARLEDNING} Inga bokförda kostnader att jämföra med ännu.`,
};

describe('kostnadstackning — K10 i styrvyn (6.1 V)', () => {
  it('V1: överskottet — sex rader som går jämnt, härledningsraden och inga öppna affärer', () => {
    const fragment = kostnadstackning(OVERSKOTT).value;
    expect(fragment).toContain(`<h2 style="margin-top:18px">${TACKNINGSRUBRIK}</h2>`);
    expect(tackningsBrister(fragment, FACIT_V1)).toEqual([]);
  });
  it('V2: det som saknas står med minustecken som text', () => {
    expect(tackningsBrister(kostnadstackning(SAKNAS).value, FACIT_V2)).toEqual([]);
  });
  it('V3: utan bokförd kostnad står Okänt i ord, aldrig ett överskott mot noll', () => {
    const fragment = kostnadstackning(OKANT).value;
    expect(tackningsBrister(fragment, FACIT_V3)).toEqual([]);
    const namn = tackningsrader(fragment).map((r) => r.namn);
    expect(namn).not.toContain('Överskott');
    expect(namn).not.toContain('Saknas');
  });
  it('V4: månaderna står med decimalkomma', () => {
    const fragment = kostnadstackning({ ...SAKNAS, coverage: { ...SAKNAS.coverage, months_covered: 1.5 } }).value;
    expect(tackningsBrister(fragment, { ...FACIT_V2, harledning: `${HARLEDNING} Räcker till ca 1,5 månaders kostnader.` })).toEqual([]);
  });
  it('V5: två kolumner som inte staplas, förklaringen under radnamnet', () => {
    for (const [namn, svar] of [['V1', OVERSKOTT], ['V2', SAKNAS], ['V3', OKANT]] as const) {
      expect(tvaspaltBrister(kostnadstackning(svar).value), namn).toEqual([]);
    }
  });
  it('V6: negativ kontroll — omvänt gap, basens tre kolumner och en tabell utan min-width fälls', () => {
    const omvant = structuredClone(OVERSKOTT);
    omvant.coverage.gap_ore = -1800000;
    expect(tackningsBrister(kostnadstackning(omvant).value, FACIT_V1).length).toBeGreaterThan(0);

    const basform = `<h2 style="margin-top:18px">${TACKNINGSRUBRIK}</h2>
      <div class="table-wrap"><table><thead><tr><th>Källa</th><th class="num">Belopp</th><th>Vad det är</th></tr></thead><tbody>
        <tr><td>Obetalda bokförda fakturor</td><td class="num"><span class="amount">10 000,00</span></td>
          <td class="muted">Fakturerat men ännu inte betalt</td></tr>
      </tbody></table></div>`;
    expect(tvaspaltBrister(basform).length).toBeGreaterThan(0);

    const v1 = kostnadstackning(OVERSKOTT).value;
    const utanMinWidth = v1.replace(' style="min-width:0"', '');
    expect(utanMinWidth).not.toBe(v1);
    expect(tvaspaltBrister(utanMinWidth).length).toBeGreaterThan(0);
  });
});

const GAMLA_FORMULERINGAR = ['Känt de närmaste 3 månaderna', 'Känd täckning framåt', 'de bor i Linear', OPPNA_AFFARER];
/**
 * Sidans brister, rent: varje gammal formulering, ordet Linear någonstans på
 * sidan, och öppna affärer i `<main>` annat än exakt en gång, eller utan
 * märkningen Inte intäkt — räknas inte in (pipens rad, 7.5).
 */
function gamlaFormuleringar(sida: string): string[] {
  const brister = GAMLA_FORMULERINGAR.filter((g) => sida.includes(g)).map((g) => `«${g}» står på sidan`);
  if (sida.includes('Linear')) brister.push('ordet Linear står på sidan');
  const main = utanTaggar(/<main>([\s\S]*?)<\/main>/.exec(sida)?.[1] ?? '');
  const antal = main.toLowerCase().split('öppna affärer').length - 1;
  if (antal !== 1 || !main.includes(INTE_INTAKT)) brister.push(`öppna affärer står ${antal} gånger i <main>, inte en gång med «${INTE_INTAKT}»`);
  return brister;
}

describe('styrvyn — kostnadstäckningen på sidan (6.1 S)', () => {
  let user: TestUser;
  let styrvy: string;
  let ua: ReturnType<typeof supertest.agent>;
  // Sidan läser dagens datum, så fixturen dateras samma dag (Kända gränser).
  const idag = new Date().toISOString().slice(0, 10);
  const ar = idag.slice(0, 4);
  const tjanstens = () => iTenant(user, styrvy, (k) => steeringOverview(k, styrvy));
  const sidan = async () => {
    const res = await ua.get(`/app/c/${styrvy}/steering`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.text;
  };
  beforeAll(async () => {
    user = await registerUser('styrvy61');
    styrvy = await createCompany(user.token, 'Styrvy AB');
    const fy = await createFiscalYear(styrvy, auth(user), { label: ar, start_date: `${ar}-01-01`, end_date: `${ar}-12-31` });
    await kostnadSeed(user, styrvy, fy.id, idag, 1200000);
    await customerInvoice(user, styrvy, fy.id, idag, idag, 400000);
    ua = supertest.agent(app);
    const login = await ua.post('/app/login').type('form').send({ email: user.email, password: 'mycket-hemligt-losen-123' });
    expect([302, 303], JSON.stringify(login.body)).toContain(login.status);
  });
  it('S1: sidan visar renderarens fragment för tjänstens svar samma dag', async () => {
    const svar = await tjanstens();
    // Positiv kontroll: facit räknat för hand.
    expect(svar.coverage.known_next_3_months_ore).toBe(500000);
    expect(svar.cost.avg_month_ore).toBe(100000);
    expect(svar.coverage.gap_ore).toBe(200000);
    expect(svar.revenue.total_12m_ore).toBe(400000);
    expect(svar.concentration.top_share_permille).toBe(1000);
    const sida = await sidan();
    expect(sida).toContain(kostnadstackning(svar).value);
    expect(tackningsrader(sida).at(-1)?.namn).toBe('Överskott');
    expect(normalisera(sida)).toContain('+2 000,00');
  });
  it('S2: de gamla formuleringarna och Linear står inte på sidan, och öppna affärer står en gång', async () => {
    const sida = await sidan();
    expect(gamlaFormuleringar(sida)).toEqual([]);
    // Negativ kontroll: basens stycke och basens rubrik, planterade var för sig.
    expect(sida).toContain('</main>');
    const stycke = '<p class="muted">Öppna affärer räknas inte in: de bor i Linear med sin etikett och blir intäkt först när de fakturerats.</p>';
    expect(gamlaFormuleringar(sida.replace('</main>', `${stycke}</main>`)).length).toBeGreaterThan(0);
    expect(gamlaFormuleringar(sida.replace('</main>', '<h2>Känd täckning framåt</h2></main>')).length).toBeGreaterThan(0);
  });
  it('S3: nyckeltalen, koncentrationen och varningen står kvar, och abonnemangen står gånger tre', async () => {
    const svar = await tjanstens();
    expect(svar.revenue.total_12m_ore).toBe(400000);
    expect(svar.cost.avg_month_ore).toBe(100000);
    const sida = await sidan();
    for (const [etikett, ore] of [
      ['Intäkt 12 mån', svar.revenue.total_12m_ore],
      ['Takt per månad', svar.revenue.avg_month_ore],
      ['Senaste 3 mån (snitt)', svar.revenue.last3_avg_ore],
      ['Kostnad per månad', svar.cost.avg_month_ore],
    ] as const) {
      expect(sida, etikett).toContain(`<div class="l">${etikett}</div><div class="v">${amount(ore).value}</div>`);
    }
    for (const text of ['Kundkoncentration (12 mån)', 'Betalare AB', '100,0 %', 'Koncentrationsrisk']) expect(sida, text).toContain(text);
    expect(sida).not.toContain('Abonnemang per månad');
    const abonnemang = tackningsrader(sida).find((r) => r.namn === 'Abonnemang × 3');
    expect(abonnemang?.forklaring).toBe(FORKLARING.abonnemang('0,00'));
  });
});

const LIKVIDITETSRUBRIK = 'Likviditet de kommande tre månaderna';
const OBELAGT_RUBRIK = 'Räknas inte in — saknar belagd tidpunkt';
const FARSKHET_63 = (d: string): string =>
  `Kassa på 19xx per ${d} · kundfakturor och leverantörsfakturor per förfallodag · skatter per förfallodag`;
const KOLUMNER_63 = ['Månad', 'Ingående medel', 'Belagda inbetalningar', 'Belagda utbetalningar', 'Utgående saldo'];
const KALLNAMN_63 = [
  'Abonnemang utan ställd faktura',
  'Ofakturerad tid',
  'ROT/RUT-fordran (1513)',
  'Övriga kortfristiga fordringar (1500–1699)',
  'Momsnettot (26xx)',
  'Restsaldot på 2710/2730',
  'Bolagsskatt, uppskattad',
  'Skatteskulder (2500–2599)',
  'Upplupna semesterlöner (2920)',
  'Övriga kortfristiga skulder (2890–2899)',
  'Övriga kortfristiga skulder (2400–2999)',
];
const LANKTEXT_63 = 'Kassaflöde & likviditet →';
const LUGNT_63 = 'Inget underskott de kommande tre månaderna';

/** Det obelagda i de literala svaren: elva rader i domänens ordning, fyra med belopp. */
function obelagt63(): LiquidityByMonth['not_counted'] {
  const rader: Array<[string, 'in' | 'out', number, string | null, string | null]> = [
    ['abonnemang', 'in', 900000, null, null],
    ['ofakturerad_tid', 'in', 0, null, null],
    ['rot_rut_1513', 'in', 0, null, null],
    ['ovriga_fordringar_15_16', 'in', -5000, null, null],
    ['moms_26xx', 'out', 250000, '2026-12-14', 'Momsens reservation i provet.'],
    ['agi_rest_2710_2730', 'out', 30000, '2026-12-12', 'AGI-restens reservation i provet.'],
    ['bolagsskatt', 'out', 0, null, null],
    ['skatteskulder_25xx', 'out', 0, null, null],
    ['semesterloner_2920', 'out', 0, null, null],
    ['ovriga_kortfristiga_2890', 'out', 0, null, null],
    ['ovriga_skulder_24_29', 'out', 0, null, null],
  ];
  return rader.map(([id, side, amount_ore, next_due_date, reservation]) => ({
    id, side, amount_ore, next_due_date, reason: `Skäl för ${id}.`, reservation,
  }));
}
/** Ingående, in, ut, utgående, förfallet in, förfallet ut — i ören. */
type Manad63 = [number | null, number, number, number | null, number, number];
const MANADSRAMAR_63 = [
  ['2026-11', '2026-11-20', '2026-11-30'],
  ['2026-12', '2026-12-01', '2026-12-31'],
  ['2027-01', '2027-01-01', '2027-01-31'],
] as const;
function svar63(
  manader: [Manad63, Manad63, Manad63],
  utfall: Pick<LiquidityByMonth, 'outcome' | 'first_deficit' | 'need_ore' | 'complete' | 'unknown'>,
): LiquidityByMonth {
  const months = MANADSRAMAR_63.map(([ym, from, to], i) => {
    const [opening_ore, inflow_ore, outflow_ore, closing_ore, overdue_inflow_ore, overdue_outflow_ore] = manader[i]!;
    return { ym, from, to, opening_ore, inflow_ore, outflow_ore, closing_ore, overdue_inflow_ore, overdue_outflow_ore };
  });
  const summa = (falt: 'inflow_ore' | 'outflow_ore' | 'overdue_inflow_ore' | 'overdue_outflow_ore') =>
    months.reduce((s, m) => s + m[falt], 0);
  return {
    as_of: '2026-11-20', horizon_end: '2027-01-31', months, ...utfall,
    counted: [
      { id: 'kundfakturor', side: 'in', amount_ore: summa('inflow_ore'), overdue_ore: summa('overdue_inflow_ore') },
      { id: 'leverantorsfakturor', side: 'out', amount_ore: summa('outflow_ore'), overdue_ore: summa('overdue_outflow_ore') },
      { id: 'agi_lonebesked', side: 'out', amount_ore: 0, overdue_ore: 0 },
    ],
    beyond_horizon: { inflow_ore: 0, outflow_ore: 0 },
    not_counted: obelagt63(),
  };
}
const UNDERSKOTT = svar63([
  [10000, 2000, 13000, -1000, 2000, 0],
  [-1000, 0, 4000, -5000, 0, 0],
  [-5000, 3000, 0, -2000, 0, 0],
], { outcome: 'deficit', first_deficit: { ym: '2026-11', amount_ore: 1000 }, need_ore: 5000, complete: true, unknown: [] });

/** Likviditetsavsnittet: från rubriken till och med länken vidare, eller '' när något av dem saknas. */
function likviditetsdel(html: string): string {
  const start = html.indexOf(`<h2 style="margin-top:18px">${LIKVIDITETSRUBRIK}`);
  if (start < 0) return '';
  const slut = html.indexOf(`${LANKTEXT_63}</a>`, start);
  if (slut < 0) return '';
  return html.slice(start, slut + `${LANKTEXT_63}</a>`.length);
}
function nyckeltal(del: string): Array<{ etikett: string; varde: string }> {
  return [...del.matchAll(/<div class="kpi"><div class="l">([\s\S]*?)<\/div><div class="v">([\s\S]*?)<\/div><\/div>/g)]
    .map((m) => ({ etikett: utanTaggar(m[1]!), varde: utanTaggar(m[2]!) }));
}
const tabeller63 = (del: string): string[] => del.match(/<table\b[^>]*>[\s\S]*?<\/table>/g) ?? [];
/** Månadstabellen är avsnittets enda tabell med `<caption>`. */
const manadstabell = (del: string): string | undefined => tabeller63(del).find((t) => /<caption\b/.test(t));
/** Cellernas text per rad i en tabells `<tbody>`; `<td\b`, så att staplingens attribut inte stör. */
function tabellrader(tabell: string): string[][] {
  const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(tabell)?.[1] ?? '';
  return (tbody.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? [])
    .map((rad) => [...rad.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => utanTaggar(m[1]!)));
}
function manadsrader(del: string): { caption: string; kolumner: string[]; rader: string[][] } {
  const tabell = manadstabell(del) ?? '';
  const thead = /<thead\b[^>]*>([\s\S]*?)<\/thead>/.exec(tabell)?.[1] ?? '';
  return {
    caption: utanTaggar(/<caption\b[^>]*>([\s\S]*?)<\/caption>/.exec(tabell)?.[1] ?? ''),
    kolumner: [...thead.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map((m) => utanTaggar(m[1]!)),
    rader: tabellrader(tabell),
  };
}
function okandaKallor(del: string): Array<{ source: string; text: string }> {
  return [...del.matchAll(/<p data-okand-kalla="([^"]*)"[^>]*>([\s\S]*?)<\/p>/g)]
    .map((m) => ({ source: m[1]!, text: utanTaggar(m[2]!) }));
}
/** Den obelagda tabellen är den första tabellen efter sin rubrik. */
const obelagdTabell = (del: string): string | undefined => {
  const efter = del.split(OBELAGT_RUBRIK)[1];
  return efter === undefined ? undefined : tabeller63(efter)[0];
};
function obelagdaRader(del: string): Array<{ kalla: string; belopp: string; varfor: string }> {
  return tabellrader(obelagdTabell(del) ?? '').map(([kalla = '', belopp = '', varfor = '']) => ({ kalla, belopp, varfor }));
}
interface Likviditetsfacit {
  nyckeltal: [string, string][];
  okanda: [string, string][];
  caption: string;
  rader: string[][];
  obelagda: number;
  obelagdaRader: Partial<Record<string, { belopp: string; varfor: string }>>;
  chip: boolean;
  bolag: string;
  asOf: string;
}
/** Skillnaderna mot facit, rent och bara inom avsnittet: varje fält med värdet och facit. */
function likviditetsBrister(html: string, facit: Likviditetsfacit): string[] {
  const del = likviditetsdel(html);
  if (del === '') return ['likviditetsavsnittet saknas'];
  const brister: string[] = [];
  const jamfor = (falt: string, varde: unknown, ratt: unknown) => {
    if (JSON.stringify(varde) !== JSON.stringify(ratt)) brister.push(`${falt}: ${JSON.stringify(varde)}, facit ${JSON.stringify(ratt)}`);
  };
  jamfor('nyckeltal', nyckeltal(del).map((n) => [n.etikett, n.varde]), facit.nyckeltal);
  jamfor('okända källor', okandaKallor(del).map((k) => [k.source, k.text]), facit.okanda);
  const tabell = manadsrader(del);
  jamfor('caption', tabell.caption, facit.caption);
  jamfor('kolumner', tabell.kolumner, KOLUMNER_63);
  jamfor('månadsrader', tabell.rader, facit.rader);
  const obelagda = obelagdaRader(del);
  jamfor('antal obelagda rader', obelagda.length, facit.obelagda);
  for (const [kalla, ratt] of Object.entries(facit.obelagdaRader)) {
    const rad = obelagda.find((r) => r.kalla === kalla);
    if (rad === undefined) brister.push(`obelagd rad saknas: ${kalla}`);
    else jamfor(`obelagd rad ${kalla}`, { belopp: rad.belopp, varfor: rad.varfor }, ratt);
  }
  const farskhet = /<p class="farskhet"[^>]*>([\s\S]*?)<\/p>/.exec(del);
  jamfor('färskhetsraden', farskhet ? utanTaggar(farskhet[1]!) : null, FARSKHET_63(facit.asOf));
  const lugna = [...del.matchAll(/<span class="chip chip--ok">([\s\S]*?<\/span>)?([^<]*)<\/span>/g)]
    .filter((m) => normalisera(m[2]!) === LUGNT_63).length;
  jamfor('det lugna chippet', lugna > 0, facit.chip);
  const lankar = [...del.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
    .filter((m) => m[1] === `/app/c/${facit.bolag}/cashflow` && utanTaggar(m[2]!) === LANKTEXT_63).length;
  jamfor('länken till kassaflödesvyn', lankar, 1);
  return brister;
}

const FACIT_UNDERSKOTT: Likviditetsfacit = {
  nyckeltal: [['Första underskott', 'november 2026: 10,00 kr'], ['Behov under horisonten', '50,00 kr']],
  okanda: [],
  caption: 'De kommande tre kalendermånaderna från 2026-11-20',
  rader: [
    ['november 2026', '+100,00', '20,00 varav förfallet 20,00', '130,00', `${MINUS}10,00`],
    ['december 2026', `${MINUS}10,00`, '0,00', '40,00', `${MINUS}50,00`],
    ['januari 2027', `${MINUS}50,00`, '30,00', '0,00', `${MINUS}20,00`],
  ],
  obelagda: 11,
  obelagdaRader: {
    'Momsnettot (26xx) utbetalning': {
      belopp: '2 500,00',
      varfor: 'Skäl för moms_26xx. Nästa förfallodag 2026-12-14. Underlagets reservation: Momsens reservation i provet.',
    },
    'Restsaldot på 2710/2730 utbetalning': {
      belopp: '300,00',
      varfor: 'Skäl för agi_rest_2710_2730. Nästa förfallodag 2026-12-12. Underlagets reservation: AGI-restens reservation i provet.',
    },
    'Abonnemang utan ställd faktura inbetalning': { belopp: '9 000,00', varfor: 'Skäl för abonnemang.' },
    'Övriga kortfristiga fordringar (1500–1699) inbetalning': { belopp: `${MINUS}50,00`, varfor: 'Skäl för ovriga_fordringar_15_16.' },
  },
  chip: false,
  bolag: 'bolag-63',
  asOf: '2026-11-20',
};

describe('likviditet — K11 i styrvyn, underskott (6.3 L)', () => {
  const fragment = (): string => likviditet('bolag-63', UNDERSKOTT).value;
  it('L1: rubriken en gång, nyckeltalen med månad och belopp, inget lugnt chip och inga okända källor', () => {
    const f = fragment();
    expect(f.split(`<h2 style="margin-top:18px">${LIKVIDITETSRUBRIK}</h2>`).length - 1).toBe(1);
    expect(f.split('<h2').length - 1).toBe(1);
    expect(nyckeltal(likviditetsdel(f)).map((n) => [n.etikett, n.varde]))
      .toStrictEqual([['Första underskott', 'november 2026: 10,00 kr'], ['Behov under horisonten', '50,00 kr']]);
    expect(f).not.toContain('chip--ok');
    expect(f).not.toContain('data-okand-kalla');
  });
  it('L2: månadstabellen med caption, utskrivna månader, minus som text och varav förfallet i första månaden', () => {
    const f = fragment();
    const tabell = manadsrader(likviditetsdel(f));
    expect(tabell.caption).toBe('De kommande tre kalendermånaderna från 2026-11-20');
    expect(tabell.kolumner).toStrictEqual(KOLUMNER_63);
    expect(tabell.rader).toStrictEqual(FACIT_UNDERSKOTT.rader);
    const rader = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(manadstabell(f) ?? '')?.[1]?.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? [];
    expect(rader).toHaveLength(3);
    const utgaende = rader.map((r) => [...r.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].at(-1)?.[1] ?? '');
    expect(utgaende.filter((c) => c.includes('amount--neg'))).toHaveLength(3);
    expect(rader.map((r) => r.includes('varav förfallet'))).toStrictEqual([true, false, false]);
  });
  it('L3: färskhetsraden och länken till kassaflödesvyn en gång, efter den obelagda tabellen', () => {
    const f = fragment();
    const farskhet = /<p class="farskhet">([\s\S]*?)<\/p>/.exec(f);
    expect(farskhet).not.toBeNull();
    expect(utanTaggar(farskhet![1]!)).toBe(FARSKHET_63('2026-11-20'));
    const lank = `href="/app/c/bolag-63/cashflow">${LANKTEXT_63}</a>`;
    expect(f.split(lank).length - 1).toBe(1);
    expect(f.indexOf(lank)).toBeGreaterThan(f.indexOf(OBELAGT_RUBRIK));
    expect(f.indexOf(lank)).toBeGreaterThan(f.lastIndexOf('</table>'));
  });
  it('L4: det obelagda står för sig, elva rader med källa, belopp, skäl och reservation, och når aldrig månadstabellen', () => {
    const f = fragment();
    expect(f).toContain(`<h3 style="margin-top:14px">${OBELAGT_RUBRIK}</h3>`);
    const tabell = obelagdTabell(likviditetsdel(f)) ?? '';
    expect(/^<table\b[^>]*>/.exec(tabell)?.[0]).toContain('style="min-width:0"');
    const thead = /<thead\b[^>]*>([\s\S]*?)<\/thead>/.exec(tabell)?.[1] ?? '';
    expect([...thead.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map((m) => utanTaggar(m[1]!))).toStrictEqual(['Källa', 'Belopp', 'Varför']);
    const rader = obelagdaRader(likviditetsdel(f));
    expect(rader).toHaveLength(11);
    const sidor = UNDERSKOTT.not_counted.map((r) => (r.side === 'in' ? 'inbetalning' : 'utbetalning'));
    expect(rader.map((r) => r.kalla)).toStrictEqual(KALLNAMN_63.map((namn, i) => `${namn} ${sidor[i]}`));
    for (const [kalla, ratt] of Object.entries(FACIT_UNDERSKOTT.obelagdaRader)) {
      expect(rader.find((r) => r.kalla === kalla), kalla).toStrictEqual({ kalla, ...ratt });
    }
    const manader = manadsrader(likviditetsdel(f)).rader.flat().join(' | ');
    expect(manader).not.toContain('9 000,00');
    expect(manader).not.toContain('2 500,00');
    // Positiv kontroll mot hela facit.
    expect(likviditetsBrister(f, FACIT_UNDERSKOTT)).toEqual([]);
    // Negativ kontroll: utan momsens reservation fälls facit.
    const utanReservation = structuredClone(UNDERSKOTT);
    utanReservation.not_counted.find((r) => r.id === 'moms_26xx')!.reservation = null;
    expect(likviditetsBrister(likviditet('bolag-63', utanReservation).value, FACIT_UNDERSKOTT).length).toBeGreaterThan(0);
    // Ett okänt id försvinner aldrig: id:t står som källa.
    const tolv = structuredClone(UNDERSKOTT);
    tolv.not_counted.push({ id: 'ny_rad_63', side: 'out', amount_ore: 100, next_due_date: null, reason: 'Skäl för ny_rad_63.', reservation: null });
    const tolvRader = obelagdaRader(likviditetsdel(likviditet('bolag-63', tolv).value));
    expect(tolvRader).toHaveLength(12);
    expect(tolvRader.at(-1)).toStrictEqual({ kalla: 'ny_rad_63 utbetalning', belopp: '1,00', varfor: 'Skäl för ny_rad_63.' });
  });
});

const KASSANS_SKAL = 'Inga bokförda rader på 1900–1999 t.o.m. 2026-11-20: kassan är okänd, inte noll.';
const LEVERANTORERNAS_SKAL = 'Bolaget har aldrig bokfört en leverantörsfaktura.';
const OKAND_KASSA = svar63([
  [null, 0, 0, null, 0, 0],
  [null, 0, 0, null, 0, 0],
  [null, 0, 20000, null, 0, 0],
], { outcome: 'unknown', first_deficit: null, need_ore: null, complete: false, unknown: [{ source: 'kassa_19xx', reason: KASSANS_SKAL }] });
const OKANDA_LEVERANTORER = svar63([
  [5000, 0, 0, 5000, 0, 0],
  [5000, 0, 0, 5000, 0, 0],
  [5000, 0, 0, 5000, 0, 0],
], { outcome: 'unknown', first_deficit: null, need_ore: null, complete: false, unknown: [{ source: 'leverantorsfakturor', reason: LEVERANTORERNAS_SKAL }] });
const INGET_UNDERSKOTT = svar63([
  [50000, 0, 10000, 40000, 0, 0],
  [40000, 20000, 0, 60000, 0, 0],
  [60000, 0, 5000, 55000, 0, 0],
], { outcome: 'no_deficit', first_deficit: null, need_ore: 0, complete: true, unknown: [] });

const OKANDA_NYCKELTAL: [string, string][] = [['Första underskott', 'Okänt'], ['Behov under horisonten', 'Okänt']];
const OFULLSTANDIG_CAPTION = 'De kommande tre kalendermånaderna från 2026-11-20 — ofullständigt underlag';
const FACIT_OKAND_KASSA: Likviditetsfacit = {
  ...FACIT_UNDERSKOTT,
  nyckeltal: OKANDA_NYCKELTAL,
  okanda: [['kassa_19xx', `Okänt — kassan på 19xx har inga bokförda rader ${KASSANS_SKAL}`]],
  caption: OFULLSTANDIG_CAPTION,
  rader: [
    ['november 2026', 'Okänt', '0,00', '0,00', 'Okänt'],
    ['december 2026', 'Okänt', '0,00', '0,00', 'Okänt'],
    ['januari 2027', 'Okänt', '0,00', '200,00', 'Okänt'],
  ],
};
const FACIT_OKANDA_LEVERANTORER: Likviditetsfacit = {
  ...FACIT_UNDERSKOTT,
  nyckeltal: OKANDA_NYCKELTAL,
  okanda: [['leverantorsfakturor', `Okänt — leverantörsfakturorna går inte att läsa ${LEVERANTORERNAS_SKAL}`]],
  caption: OFULLSTANDIG_CAPTION,
  rader: ['november 2026', 'december 2026', 'januari 2027']
    .map((m) => [m, '+50,00 ofullständigt', '0,00', '0,00', '+50,00 ofullständigt']),
};
const FACIT_INGET_UNDERSKOTT: Likviditetsfacit = {
  ...FACIT_UNDERSKOTT,
  nyckeltal: [['Första underskott', 'Inget underskott'], ['Behov under horisonten', 'Inget']],
  rader: [
    ['november 2026', '+500,00', '0,00', '100,00', '+400,00'],
    ['december 2026', '+400,00', '200,00', '0,00', '+600,00'],
    ['januari 2027', '+600,00', '0,00', '50,00', '+550,00'],
  ],
  chip: true,
};
const OKANT_SPAN = '<span class="amount amount--nil">Okänt</span>';

/**
 * Telefonformen, rent och bara inom likviditetsavsnittet på HTML som gått genom
 * `staplabaraTabeller`: månadstabellen staplas med rätt etikett i varje cell och
 * ingen tom cell, nyckeltalen och raderna om okända källor står före den, och
 * den obelagda tabellen följer spaltens bredd utan att staplas.
 */
function telefonBrister(html: string): string[] {
  const del = likviditetsdel(html);
  if (del === '') return ['likviditetsavsnittet saknas'];
  const tabell = manadstabell(del);
  if (tabell === undefined) return ['månadstabellen saknas'];
  const brister: string[] = [];
  const oppning = /^<table\b[^>]*>/.exec(tabell)![0];
  if (!oppning.includes('data-staplas')) brister.push(`månadstabellen staplas inte: ${oppning}`);
  const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(tabell)?.[1] ?? '';
  const rader = tbody.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? [];
  if (rader.length === 0) brister.push('månadstabellen har inga rader');
  rader.forEach((rad, i) => {
    const celler = [...rad.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/g)];
    if (celler.length !== KOLUMNER_63.length) brister.push(`rad ${i + 1} har ${celler.length} celler`);
    celler.forEach((cell, k) => {
      const etikett = /data-etikett="([^"]*)"/.exec(cell[1]!)?.[1];
      if (etikett !== KOLUMNER_63[k]) brister.push(`rad ${i + 1} cell ${k + 1}: data-etikett «${etikett}», facit «${KOLUMNER_63[k]}»`);
      if (utanTaggar(cell[2]!) === '') brister.push(`rad ${i + 1} cell ${k + 1} är tom`);
    });
  });
  const start = del.indexOf(tabell);
  const kpi = del.indexOf('class="kpi-grid"');
  if (kpi < 0 || kpi > start) brister.push('nyckeltalen står inte före månadstabellen');
  for (const m of del.matchAll(/<p data-okand-kalla="([^"]*)"/g)) {
    if ((m.index ?? 0) > start) brister.push(`den okända källan ${m[1]} står efter månadstabellen`);
  }
  const obelagd = obelagdTabell(del);
  if (obelagd === undefined) brister.push('den obelagda tabellen saknas');
  else {
    const o = /^<table\b[^>]*>/.exec(obelagd)![0];
    if (!o.includes('style="min-width:0"')) brister.push(`den obelagda tabellen saknar min-width:0: ${o}`);
    if (o.includes('data-staplas')) brister.push('den obelagda tabellen staplas');
  }
  return brister;
}

describe('likviditet — okänt, lugnt och telefonbredd (6.3 L)', () => {
  const fragment = (svar: LiquidityByMonth): string => likviditet('bolag-63', svar).value;
  it('L5: okänd kassa — Okänt i nyckeltalen och i varje saldocell, källan i ord, flödena kvar', () => {
    const f = fragment(OKAND_KASSA);
    const del = likviditetsdel(f);
    expect(nyckeltal(del).map((n) => [n.etikett, n.varde])).toStrictEqual(OKANDA_NYCKELTAL);
    expect(okandaKallor(del)).toStrictEqual([
      { source: 'kassa_19xx', text: `Okänt — kassan på 19xx har inga bokförda rader ${KASSANS_SKAL}` },
    ]);
    const tabell = manadsrader(del);
    expect(tabell.caption.endsWith('— ofullständigt underlag')).toBe(true);
    expect(tabell.rader).toStrictEqual(FACIT_OKAND_KASSA.rader);
    expect(obelagdaRader(del)).toHaveLength(11);
    expect(f).not.toContain('chip--ok');
    expect(likviditetsBrister(f, FACIT_OKAND_KASSA)).toEqual([]);
    // Ett okänt id försvinner aldrig: id:t står i texten.
    const ny = structuredClone(OKAND_KASSA);
    ny.unknown.push({ source: 'ny_kalla_63', reason: 'Skäl för ny_kalla_63.' });
    const kallor = okandaKallor(likviditetsdel(fragment(ny)));
    expect(kallor).toHaveLength(2);
    expect(kallor[1]).toStrictEqual({ source: 'ny_kalla_63', text: 'Okänt — källan ny_kalla_63 går inte att läsa Skäl för ny_kalla_63.' });
  });
  it('L6: okända leverantörsfakturor — Okänt i nyckeltalen och ofullständigt efter varje känt saldo', () => {
    const f = fragment(OKANDA_LEVERANTORER);
    const del = likviditetsdel(f);
    expect(nyckeltal(del).map((n) => n.varde)).toStrictEqual(['Okänt', 'Okänt']);
    const kallor = okandaKallor(del);
    expect(kallor.map((k) => k.source)).toStrictEqual(['leverantorsfakturor']);
    expect(kallor[0]!.text.startsWith('Okänt — leverantörsfakturorna går inte att läsa')).toBe(true);
    const tabell = manadsrader(del);
    expect(tabell.rader.flatMap((r) => [r[1], r[4]])).toStrictEqual(Array(6).fill('+50,00 ofullständigt'));
    expect(tabell.caption.endsWith('— ofullständigt underlag')).toBe(true);
    expect(obelagdaRader(del)).toHaveLength(11);
    expect(likviditetsBrister(f, FACIT_OKANDA_LEVERANTORER)).toEqual([]);
  });
  it('L7: inget underskott — det lugna chippet i ord, Inget i nyckeltalen, det obelagda och länken kvar', () => {
    const f = fragment(INGET_UNDERSKOTT);
    const del = likviditetsdel(f);
    expect(nyckeltal(del).map((n) => [n.etikett, n.varde])).toStrictEqual(FACIT_INGET_UNDERSKOTT.nyckeltal);
    const chip = /<span class="chip chip--ok">(?:<span\b[^>]*>[^<]*<\/span>)?[^<]*<\/span>/.exec(del);
    expect(chip).not.toBeNull();
    expect(utanTaggar(chip![0])).toBe(`✓${LUGNT_63}`);
    const tabell = manadsrader(del);
    expect(tabell.rader.map((r) => r[4])).toStrictEqual(['+400,00', '+600,00', '+550,00']);
    expect(tabell.caption).not.toContain('ofullständigt');
    expect(obelagdaRader(del)).toHaveLength(11);
    expect(del).toContain(`href="/app/c/bolag-63/cashflow">${LANKTEXT_63}</a>`);
    expect(likviditetsBrister(f, FACIT_INGET_UNDERSKOTT)).toEqual([]);
  });
  it('L8: negativa kontroller — saldo som 0, ett okänt svar med tal och ett bortklippt obelagt fälls', () => {
    const l5 = fragment(OKAND_KASSA);
    expect(likviditetsBrister(l5, FACIT_OKAND_KASSA)).toEqual([]);
    // (a) Varje Okänt i månadstabellen ritat som 0,00.
    const tabell = manadstabell(l5)!;
    const nollor = l5.replace(tabell, tabell.replaceAll(OKANT_SPAN, '<span class="amount">0,00</span>'));
    expect(nollor).not.toBe(l5);
    expect(likviditetsBrister(nollor, FACIT_OKAND_KASSA).length).toBeGreaterThan(0);
    // (b) Saldot 0 i stället för null i svaret.
    const nollsvar = structuredClone(OKAND_KASSA);
    for (const m of nollsvar.months) { m.opening_ore = 0; m.closing_ore = 0; }
    expect(likviditetsBrister(fragment(nollsvar), FACIT_OKAND_KASSA).length).toBeGreaterThan(0);
    // (c) Det lugna läget utan den obelagda tabellen och dess rubrik.
    const l7 = fragment(INGET_UNDERSKOTT);
    expect(likviditetsBrister(l7, FACIT_INGET_UNDERSKOTT)).toEqual([]);
    const rubrik = l7.indexOf(`<h3 style="margin-top:14px">${OBELAGT_RUBRIK}</h3>`);
    const slut = l7.indexOf('</table></div>', rubrik) + '</table></div>'.length;
    expect(rubrik).toBeGreaterThan(0);
    const utanObelagt = l7.slice(0, rubrik) + l7.slice(slut);
    expect(utanObelagt).not.toContain(OBELAGT_RUBRIK);
    expect(likviditetsBrister(utanObelagt, FACIT_INGET_UNDERSKOTT).length).toBeGreaterThan(0);
    // (d) Grenen läser utfallet, inte talen: ett okänt svar med behov 0 och ett underskott säger Okänt.
    const medTal = structuredClone(OKAND_KASSA);
    medTal.need_ore = 0;
    medTal.first_deficit = { ym: '2026-11', amount_ore: 1 };
    expect(nyckeltal(likviditetsdel(fragment(medTal))).map((n) => n.varde)).toStrictEqual(['Okänt', 'Okänt']);
  });
  it('L9: på telefonbredd staplas månadstabellen, nyckeltalen står först och inget belopp eller tillstånd döljs', () => {
    for (const [namn, svar] of [['UNDERSKOTT', UNDERSKOTT], ['OKAND_KASSA', OKAND_KASSA], ['INGET_UNDERSKOTT', INGET_UNDERSKOTT]] as const) {
      expect(telefonBrister(staplabaraTabeller(fragment(svar))), namn).toEqual([]);
    }
    const staplad = staplabaraTabeller(fragment(UNDERSKOTT));
    // Negativ kontroll: nyckeltalen flyttade till efter månadstabellen.
    const kpiStart = staplad.indexOf('<div class="kpi-grid">');
    const kpiSlut = staplad.indexOf('<div class="table-wrap"', kpiStart);
    const kpi = staplad.slice(kpiStart, kpiSlut);
    const utanKpi = staplad.slice(0, kpiStart) + staplad.slice(kpiSlut);
    const efterTabell = utanKpi.indexOf('</table></div>') + '</table></div>'.length;
    const flyttad = utanKpi.slice(0, efterTabell) + kpi + utanKpi.slice(efterTabell);
    expect(kpiStart).toBeGreaterThan(0);
    expect(flyttad).not.toBe(staplad);
    expect(telefonBrister(flyttad).length).toBeGreaterThan(0);
    // Negativ kontroll: den obelagda tabellen utan min-width:0.
    const i = staplad.indexOf(OBELAGT_RUBRIK);
    const utanMinWidth = staplad.slice(0, i) + staplad.slice(i).replace(' style="min-width:0"', '');
    expect(utanMinWidth).not.toBe(staplad);
    expect(telefonBrister(utanMinWidth).length).toBeGreaterThan(0);
  });
});

const MANADER_63 = [
  'januari', 'februari', 'mars', 'april', 'maj', 'juni',
  'juli', 'augusti', 'september', 'oktober', 'november', 'december',
];

describe('styrvyn — likviditeten på sidan (6.3 S)', () => {
  let user: TestUser;
  let likvid: string;
  let tomt: string;
  let ua: ReturnType<typeof supertest.agent>;
  // Sidan läser dagens datum, så fixturen dateras samma dag (Kända gränser).
  const idag = new Date().toISOString().slice(0, 10);
  const ar = idag.slice(0, 4);
  const sidan = async (bolag: string) => {
    const res = await ua.get(`/app/c/${bolag}/steering`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.text;
  };
  beforeAll(async () => {
    user = await registerUser('likvid63');
    likvid = await createCompany(user.token, 'Likvid AB');
    const fy = await createFiscalYear(likvid, auth(user), { label: ar, start_date: `${ar}-01-01`, end_date: `${ar}-12-31` });
    await kapitalSeed(user, likvid, fy.id, idag, 100000);
    await supplierInvoice(user, likvid, fy.id, idag, idag, 400000);
    tomt = await createCompany(user.token, 'Tomt AB');
    ua = supertest.agent(app);
    const login = await ua.post('/app/login').type('form').send({ email: user.email, password: 'mycket-hemligt-losen-123' });
    expect([302, 303], JSON.stringify(login.body)).toContain(login.status);
  });
  it('S1: sidan visar renderarens fragment för funktionens svar samma dag, direkt efter kostnadstäckningen och pipen', async () => {
    const svar = await iTenant(user, likvid, (k) => liquidityByMonth(k, likvid, idag));
    // Positiv kontroll: facit räknat för hand (kassa 1 000 kr, leverantörsfaktura 5 000 kr brutto i dag).
    expect(svar.outcome).toBe('deficit');
    expect(svar.complete).toBe(true);
    expect(svar.first_deficit).toStrictEqual({ ym: idag.slice(0, 7), amount_ore: 400000 });
    expect(svar.need_ore).toBe(400000);
    expect(svar.months[0]!.opening_ore).toBe(100000);
    expect(svar.months[0]!.closing_ore).toBe(-400000);
    const steering = await iTenant(user, likvid, (k) => steeringOverview(k, likvid));
    const sida = await sidan(likvid);
    const fragment = staplabaraTabeller(likviditet(likvid, svar).value);
    const tackning = kostnadstackning(steering).value;
    expect(sida).toContain(fragment);
    expect(sida).toContain(tackning);
    const efterTackning = sida.indexOf(tackning) + tackning.length;
    const start = sida.indexOf(fragment);
    expect(start).toBeGreaterThanOrEqual(efterTackning);
    // Mellan kostnadstäckningen och likviditeten står exakt pipen, ritad med dagen som rutten räknar den (7.5).
    const pip = pipen(likvid, steering.pipeline, new Date().toLocaleDateString('sv-SE')).value;
    expect(sida.slice(efterTackning, start).trim()).toBe(pip.trim());
    const manad = `${MANADER_63[Number(idag.slice(5, 7)) - 1]} ${ar}`;
    expect(nyckeltal(likviditetsdel(sida))[0]).toStrictEqual({ etikett: 'Första underskott', varde: `${manad}: 4 000,00 kr` });
    expect(telefonBrister(sida)).toEqual([]);
  });
  it('S2: ett tomt bolag — Okänt i nyckeltalen och i varje saldo, båda källorna i ord och det obelagda kvar', async () => {
    const sida = await sidan(tomt);
    const del = likviditetsdel(sida);
    expect(del).not.toBe('');
    expect(nyckeltal(del).map((n) => [n.etikett, n.varde])).toStrictEqual(OKANDA_NYCKELTAL);
    expect(okandaKallor(del).map((k) => k.source)).toStrictEqual(['kassa_19xx', 'leverantorsfakturor']);
    const rader = manadsrader(del).rader;
    expect(rader).toHaveLength(3);
    expect(rader.flatMap((r) => [r[1], r[4]])).toStrictEqual(Array(6).fill('Okänt'));
    expect(obelagdaRader(del)).toHaveLength(11);
    expect(telefonBrister(sida)).toEqual([]);
  });
  it('S3: öppna affärer en gång och inget Linear, kostnadstäckningen före likviditeten och en enda rubrik', async () => {
    const sida = await sidan(likvid);
    expect(gamlaFormuleringar(sida)).toEqual([]);
    const rubrik = `<h2 style="margin-top:18px">${LIKVIDITETSRUBRIK}</h2>`;
    expect(sida.indexOf(TACKNINGSRUBRIK)).toBeGreaterThan(-1);
    expect(sida.indexOf(TACKNINGSRUBRIK)).toBeLessThan(sida.indexOf(LIKVIDITETSRUBRIK));
    expect(sida.split(rubrik).length - 1).toBe(1);
  });
});

describe('pipelineSummary — pipen ur affärsläsningen, rent (7.5 P)', () => {
  // Tidpunkterna i formen `openDeals` ger dem: sekundprecision och Z.
  const FARSK = '2026-11-29T05:00:00Z';
  const GAMMAL = '2026-11-27T05:00:00Z';
  const affarer = (...varden: Array<number | null>) => varden.map((value_ore) => ({ value_ore }));
  const P1 = () => pipelineSummary({ status: 'ok', observed_at: FARSK, deals: affarer(12000000, null, 3000000) });
  const P2 = () => pipelineSummary({ status: 'ok', observed_at: FARSK, deals: affarer(null, null) });
  const P3 = () => pipelineSummary({ status: 'ok', observed_at: FARSK, deals: [] });
  const P4 = () => pipelineSummary({ status: 'empty', observed_at: FARSK, deals: [] });
  const P5 = (): SteeringPipeline[] => [
    pipelineSummary({ status: 'unknown', observed_at: GAMMAL, deals: [] }),
    pipelineSummary({ status: 'unknown', observed_at: null, deals: [] }),
    pipelineSummary({ status: 'ok', observed_at: null, deals: affarer(12000000) }),
  ];
  it('P1: tre affärer, två med värde och en utan — summan är de kända värdena', () => {
    expect(P1()).toStrictEqual({
      status: 'ok', observed_at: FARSK, open_value_ore: 15000000, open_count: 3, unknown_value_count: 1,
    });
  });
  it('P2: två affärer utan värde — summan av inga kända värden är 0, och båda räknas som utan värde', () => {
    expect(P2()).toStrictEqual({ status: 'ok', observed_at: FARSK, open_value_ore: 0, open_count: 2, unknown_value_count: 2 });
  });
  it('P3: läget ok utan affärer ger tre nollor', () => {
    expect(P3()).toStrictEqual({ status: 'ok', observed_at: FARSK, open_value_ore: 0, open_count: 0, unknown_value_count: 0 });
  });
  it('P4: tomt bär tidpunkten och tre nollor', () => {
    expect(P4()).toStrictEqual({ status: 'empty', observed_at: FARSK, open_value_ore: 0, open_count: 0, unknown_value_count: 0 });
  });
  it('P5: okänt med och utan tidpunkt, och ok utan tidpunkt — tre null, aldrig 0', () => {
    expect(P5()).toStrictEqual([
      { status: 'unknown', observed_at: GAMMAL, open_value_ore: null, open_count: null, unknown_value_count: null },
      { status: 'unknown', observed_at: null, open_value_ore: null, open_count: null, unknown_value_count: null },
      { status: 'unknown', observed_at: null, open_value_ore: null, open_count: null, unknown_value_count: null },
    ]);
  });
  it('P6: en summa utanför säkert heltal och ett värde som inte är heltal kastar', () => {
    // Husets beloppsvakt kastar, inte ett anrop av något som saknas.
    expect(() => pipelineSummary({ status: 'ok', observed_at: FARSK, deals: affarer(Number.MAX_SAFE_INTEGER, 1) }))
      .toThrow(/säkert heltalsintervall/);
    expect(() => pipelineSummary({ status: 'ok', observed_at: FARSK, deals: affarer(1.5) })).toThrow(/heltal ören/);
  });
  it('P7: svaret har exakt de fem nycklarna i varje läge', () => {
    for (const svar of [P1(), P2(), P3(), P4(), ...P5()]) {
      expect(Object.keys(svar).sort(), svar.status).toStrictEqual(['observed_at', 'open_count', 'open_value_ore', 'status', 'unknown_value_count']);
    }
  });
});

/** En ISO-tid `h` timmar bakåt från nuet avrundat nedåt till hel sekund, i formen `openDeals` ger `observed_at`. */
function timmarSedan(h: number): string {
  return new Date(Math.floor(Date.now() / 1000) * 1000 - h * 3_600_000).toISOString().replace('.000Z', 'Z');
}
/** En affär i Hermes form med två dygn gammal aktivitet; en affär utan värde får inget `value_ore` i indatat. */
const pipaffar = (ref: string, over: { value_ore?: number; organization?: { name: string } } = {}) => ({
  source_ref: `linear:${ref}`, title: `Affär ${ref}`, organization: { name: 'Pipkund AB' }, last_activity_at: timmarSedan(48), ...over,
});
/** Skickar en ögonblicksbild genom `sync_crm_deals` och kräver att varje affär cachades. */
async function synka(user: TestUser, bolag: string, observedAt: string, deals: readonly Record<string, unknown>[]) {
  const svar = await action(user, bolag, 'sync_crm_deals', { observed_at: observedAt, deals });
  expect(svar.skipped, JSON.stringify(svar)).toStrictEqual([]);
  expect(svar.cached, JSON.stringify(svar)).toBe(deals.length);
  return svar;
}
const TACKNINGSFALT = [
  'receivables_ore', 'unbilled_time_ore', 'recurring_month_ore', 'known_next_3_months_ore', 'months_covered', 'gap_ore',
] as const;
/**
 * Pipen inräknad, rent: två svar för samma bolag och dag, utan och med affärer.
 * Varje täckningsfält som skiljer sig, en kostnad som skiljer sig och en
 * schablon i `med` som inte är summan av sina tre källor är en brist.
 */
function inraknadBrister(utan: SteeringOverview, med: SteeringOverview): string[] {
  const brister = TACKNINGSFALT.filter((f) => med.coverage[f] !== utan.coverage[f])
    .map((f) => `coverage.${f} är ${med.coverage[f]} med affärer och ${utan.coverage[f]} utan`);
  if (JSON.stringify(med.cost) !== JSON.stringify(utan.cost)) {
    brister.push(`cost är ${JSON.stringify(med.cost)} med affärer och ${JSON.stringify(utan.cost)} utan`);
  }
  const c = med.coverage;
  const summa = c.receivables_ore + c.unbilled_time_ore + 3 * c.recurring_month_ore;
  if (c.known_next_3_months_ore !== summa) brister.push(`schablonen ${c.known_next_3_months_ore} är inte summan ${summa} av sina tre källor`);
  return brister;
}

describe('steeringOverview — pipen räknas aldrig in (7.5 Q)', () => {
  let user: TestUser;
  let granne: TestUser;
  let pipen: string;
  let tyst: string;
  let grannpipen: string;
  let utan: SteeringOverview;
  // Sidan och tjänsten läser dagens datum, så fixturen dateras samma dag som 6.1:s S-grupp.
  const idag = new Date().toISOString().slice(0, 10);
  const ar = idag.slice(0, 4);
  const svaret = (bolag: string) => iTenant(user, bolag, (k) => steeringOverview(k, bolag));
  const A = () => pipaffar('LOC-7501', { value_ore: 12000000 });
  const B = () => pipaffar('LOC-7502');
  const C = () => pipaffar('LOC-7503', { value_ore: 3000000 });
  const D = () => pipaffar('LOC-7504', { value_ore: 500000 });
  /** Täckningen och kostnaden är fält för fält desamma som utan affärer. */
  const somUtan = (med: SteeringOverview) => {
    expect(med.coverage).toStrictEqual(utan.coverage);
    expect(med.cost).toStrictEqual(utan.cost);
  };
  beforeAll(async () => {
    user = await registerUser('pipen75q');
    pipen = await createCompany(user.token, 'Pipen AB');
    const fy = await createFiscalYear(pipen, auth(user), { label: ar, start_date: `${ar}-01-01`, end_date: `${ar}-12-31` });
    await kostnadSeed(user, pipen, fy.id, idag, 1200000);
    await customerInvoice(user, pipen, fy.id, idag, idag, 400000);
    tyst = await createCompany(user.token, 'Tyst pipe AB');
    granne = await registerUser('granne75q');
    grannpipen = await createCompany(granne.token, 'Grannpipen AB');
    await synka(granne, grannpipen, timmarSedan(1), [pipaffar('LOC-7509', { value_ore: 99900000, organization: { name: 'Grannkund AB' } })]);
    // Svaret utan affärer räknas innan någon ögonblicksbild finns i bolaget.
    utan = await svaret(pipen);
  });
  it('Q1: inget bolag med ögonblicksbild — pipen är okänd utan tidpunkt, och täckningen har facit', () => {
    expect(utan.pipeline).toStrictEqual({ status: 'unknown', observed_at: null, open_value_ore: null, open_count: null, unknown_value_count: null });
    expect(utan.coverage.known_next_3_months_ore).toBe(500000);
    expect(utan.cost.avg_month_ore).toBe(100000);
    expect(utan.coverage.gap_ore).toBe(200000);
  });
  it('Q2: tre affärer genom sync_crm_deals — pipen ok med 150 000 kr, 3 och 1, och täckningen är densamma', async () => {
    const observedAt = timmarSedan(1);
    await synka(user, pipen, observedAt, [A(), B(), C()]);
    const med = await svaret(pipen);
    expect(med.pipeline).toStrictEqual({ status: 'ok', observed_at: observedAt, open_value_ore: 15000000, open_count: 3, unknown_value_count: 1 });
    somUtan(med);
  });
  it('Q3: en fjärde affär med värde ändrar pipen men inte schablonen eller gapet', async () => {
    const observedAt = timmarSedan(1);
    await synka(user, pipen, observedAt, [A(), B(), C(), D()]);
    const med = await svaret(pipen);
    expect(med.pipeline).toStrictEqual({ status: 'ok', observed_at: observedAt, open_value_ore: 15500000, open_count: 4, unknown_value_count: 1 });
    expect(med.pipeline).not.toStrictEqual({ status: 'ok', observed_at: observedAt, open_value_ore: 15000000, open_count: 3, unknown_value_count: 1 });
    somUtan(med);
  });
  it('Q4: en ögonblicksbild som är 27 timmar gammal — okänd med tidpunkten och tre null', async () => {
    const observedAt = timmarSedan(27);
    await synka(user, pipen, observedAt, [A()]);
    const med = await svaret(pipen);
    expect(med.pipeline).toStrictEqual({ status: 'unknown', observed_at: observedAt, open_value_ore: null, open_count: null, unknown_value_count: null });
    somUtan(med);
  });
  it('Q5: en färsk tom ögonblicksbild — tomt med 0, 0 och 0 och tidpunkten', async () => {
    const observedAt = timmarSedan(1);
    await synka(user, pipen, observedAt, []);
    const med = await svaret(pipen);
    expect(med.pipeline).toStrictEqual({ status: 'empty', observed_at: observedAt, open_value_ore: 0, open_count: 0, unknown_value_count: 0 });
    somUtan(med);
  });
  it('Q6: färsk ögonblicksbild men as_of i går — okänd utan tidpunkt; as_of i dag — ok', async () => {
    const observedAt = timmarSedan(1);
    await synka(user, pipen, observedAt, [A()]);
    // Samma klocka för båda anropen, så att ett dygnsskifte under provet inte byter dag.
    const nu = new Date();
    const dag = nu.toISOString().slice(0, 10);
    const igar = new Date(nu.getTime() - 86_400_000).toISOString().slice(0, 10);
    const historiskt = await iTenant(user, pipen, (k) => steeringOverview(k, pipen, { as_of: igar, now: nu }));
    expect(historiskt.pipeline).toStrictEqual({ status: 'unknown', observed_at: null, open_value_ore: null, open_count: null, unknown_value_count: null });
    // Positiv kontroll: samma ögonblicksbild läses när as_of är grindens dag.
    const aktuellt = await iTenant(user, pipen, (k) => steeringOverview(k, pipen, { as_of: dag, now: nu }));
    expect(aktuellt.pipeline).toStrictEqual({ status: 'ok', observed_at: observedAt, open_value_ore: 12000000, open_count: 1, unknown_value_count: 0 });
  });
  it('Q7: grannbolagets ögonblicksbild syns aldrig i vårt svar, och grannens eget svar bär den', async () => {
    const vart = await svaret(tyst);
    expect(vart.pipeline).toStrictEqual({ status: 'unknown', observed_at: null, open_value_ore: null, open_count: null, unknown_value_count: null });
    // Positiv kontroll: grannens ögonblicksbild finns och är färsk.
    const grannens = await iTenant(granne, grannpipen, (k) => steeringOverview(k, grannpipen));
    expect(grannens.pipeline).toMatchObject({ status: 'ok', open_value_ore: 99900000, open_count: 1, unknown_value_count: 0 });
    const intrang = await api.post(`${co(pipen)}/actions/sync_crm_deals`).set(auth(granne))
      .send({ observed_at: timmarSedan(1), deals: [pipaffar('LOC-7599', { value_ore: 100 })] });
    expect(intrang.status, JSON.stringify(intrang.body)).toBe(404);
  });
  it('Q8: negativ kontroll — två riktiga par är rena, och pipen planterad i schablonen eller gapet fälls', async () => {
    await synka(user, pipen, timmarSedan(1), [A(), B(), C()]);
    const med2 = await svaret(pipen);
    await synka(user, pipen, timmarSedan(1), [A(), B(), C(), D()]);
    const med3 = await svaret(pipen);
    expect(inraknadBrister(utan, med2)).toEqual([]);
    expect(inraknadBrister(utan, med3)).toEqual([]);
    expect(med2.pipeline).toMatchObject({ status: 'ok', open_value_ore: 15000000 });
    expect(med3.pipeline).toMatchObject({ status: 'ok', open_value_ore: 15500000 });
    const pip = med2.pipeline.open_value_ore!;
    // Tre planterade kopior av svaret med Q2:s ögonblicksbild, var och en med pipens värde inräknat.
    const [schablonOchGap, baraGap, fordringar] = [structuredClone(med2), structuredClone(med2), structuredClone(med2)];
    schablonOchGap.coverage.known_next_3_months_ore += pip;
    schablonOchGap.coverage.gap_ore = schablonOchGap.coverage.gap_ore! + pip;
    baraGap.coverage.gap_ore = baraGap.coverage.gap_ore! + pip;
    fordringar.coverage.receivables_ore += pip;
    fordringar.coverage.known_next_3_months_ore += pip;
    for (const [namn, kopia] of [['schablonen och gapet', schablonOchGap], ['bara gapet', baraGap], ['fordringarna och schablonen', fordringar]] as const) {
      expect(inraknadBrister(utan, kopia).length, namn).toBeGreaterThan(0);
    }
  });
});

const PIPRUBRIK = '<th scope="col">Pipen</th>';
const INTE_INTAKT = 'Inte intäkt — räknas inte in';
/** Pipens tabell: den första vars `<thead>` har kolumnrubriken Pipen, eller null. */
function piptabell(html: string): string | null {
  return tabeller63(html).find((t) => (/<thead\b[^>]*>([\s\S]*?)<\/thead>/.exec(t)?.[1] ?? '').includes(PIPRUBRIK)) ?? null;
}
/** Pipens enda rad, läst som `tackningsrader`: radnamnet före `<br>`, förklaringen efter, beloppet i andra cellen. */
function piprad(html: string): Tackningsrad {
  const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(piptabell(html) ?? '')?.[1] ?? '';
  const rad = /<tr\b[^>]*>[\s\S]*?<\/tr>/.exec(tbody)?.[0] ?? '';
  const celler = [...rad.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]!);
  const [namn = '', forklaring = ''] = (celler[0] ?? '').split(/<br\s*\/?>/);
  return { namn: utanTaggar(namn), belopp: utanTaggar(celler[1] ?? ''), forklaring: utanTaggar(forklaring) };
}
/**
 * Pipens brister, rent: tvåspaltsformen utan stapling, exakt en rad med
 * radnamnet Öppna affärer och facit, länken till affärsvyn i stycket direkt
 * efter tabellen, och öppna affärer, märkningen och länken exakt en gång.
 */
function pipBrister(fragment: string, bolag: string, facit: { forklaring: string; belopp: string }): string[] {
  const tabell = piptabell(fragment);
  if (tabell === null) return ['ingen tabell med kolumnrubriken Pipen'];
  const brister: string[] = [];
  const oppning = /^<table\b[^>]*>/.exec(tabell)![0];
  if (!oppning.includes('style="min-width:0"')) brister.push(`öppningstaggen saknar min-width:0: ${oppning}`);
  if (oppning.includes('data-staplas')) brister.push('tabellen staplas');
  const thead = /<thead\b[^>]*>([\s\S]*?)<\/thead>/.exec(tabell)?.[1] ?? '';
  const rubriker = [...thead.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map((m) => utanTaggar(m[1]!));
  if (JSON.stringify(rubriker) !== JSON.stringify(['Pipen', 'Värde'])) brister.push(`kolumnrubrikerna är ${JSON.stringify(rubriker)}`);
  const tbody = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/.exec(tabell)?.[1] ?? '';
  const rader = tbody.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? [];
  if (rader.length !== 1) brister.push(`${rader.length} rader, inte en`);
  const celler = [...(rader[0] ?? '').matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/g)];
  if (celler.length !== 2) {
    brister.push(`raden har ${celler.length} celler`);
  } else {
    if (!/<br\s*\/?>/.test(celler[0]![2]!)) brister.push('första cellen saknar <br>');
    if (!celler[0]![2]!.includes('<span class="muted">')) brister.push('första cellen saknar förklaringen');
    if (!celler[1]![1]!.includes('class="num"')) brister.push('andra cellen saknar class="num"');
  }
  const rad = piprad(fragment);
  if (rad.namn !== 'Öppna affärer') brister.push(`radnamnet är «${rad.namn}»`);
  if (rad.forklaring !== facit.forklaring) brister.push(`förklaringen: «${rad.forklaring}», facit «${facit.forklaring}»`);
  if (rad.belopp !== facit.belopp) brister.push(`beloppet: «${rad.belopp}», facit «${facit.belopp}»`);
  const lank = `<a href="/app/c/${bolag}/affarer">Affärer →</a>`;
  const efter = fragment.slice(fragment.indexOf(tabell) + tabell.length);
  const stycke = /^\s*(?:<\/div>\s*)?<p\b[^>]*>([\s\S]*?)<\/p>/.exec(efter)?.[1] ?? '';
  if (!stycke.includes(lank)) brister.push(`länken ${lank} står inte i stycket direkt efter tabellen`);
  const text = utanTaggar(fragment);
  for (const [vad, antal] of [
    ['öppna affärer', text.toLowerCase().split('öppna affärer').length - 1],
    [INTE_INTAKT, text.split(INTE_INTAKT).length - 1],
    ['länken', fragment.split(lank).length - 1],
  ] as const) {
    if (antal !== 1) brister.push(`${vad} står ${antal} gånger, inte en`);
  }
  return brister;
}

describe('pipen — raden i styrvyn, rent (7.5 W)', () => {
  const BOLAG = 'bolag-75';
  const IDAG = '2026-11-29';
  const GAMMAL = '2026-11-27T05:00:00Z';
  const FARSK = '2026-11-29T05:00:00Z';
  const OK3: SteeringPipeline = { status: 'ok', observed_at: FARSK, open_value_ore: 15000000, open_count: 3, unknown_value_count: 1 };
  const OK1: SteeringPipeline = { status: 'ok', observed_at: FARSK, open_value_ore: 12000000, open_count: 1, unknown_value_count: 0 };
  const OK_UTAN_VARDE: SteeringPipeline = { status: 'ok', observed_at: FARSK, open_value_ore: 0, open_count: 2, unknown_value_count: 2 };
  const OK_UTAN_RADER: SteeringPipeline = { status: 'ok', observed_at: FARSK, open_value_ore: 0, open_count: 0, unknown_value_count: 0 };
  const TOMT: SteeringPipeline = { status: 'empty', observed_at: FARSK, open_value_ore: 0, open_count: 0, unknown_value_count: 0 };
  const ALDRIG: SteeringPipeline = { status: 'unknown', observed_at: null, open_value_ore: null, open_count: null, unknown_value_count: null };
  const INAKTUELL: SteeringPipeline = { status: 'unknown', observed_at: GAMMAL, open_value_ore: null, open_count: null, unknown_value_count: null };
  const facit = (lage: string, belopp: string) => ({ forklaring: `${lage} · ${INTE_INTAKT}`, belopp });
  const FALL: Array<[string, SteeringPipeline, { forklaring: string; belopp: string }]> = [
    ['OK3', OK3, facit('3 affärer, varav 1 utan värde', '150 000,00')],
    ['OK1', OK1, facit('1 affär, varav 0 utan värde', '120 000,00')],
    ['OK_UTAN_VARDE', OK_UTAN_VARDE, facit('2 affärer, varav 2 utan värde', 'Okänt')],
    ['OK_UTAN_RADER', OK_UTAN_RADER, facit('0 affärer, varav 0 utan värde', '0,00')],
    ['TOMT', TOMT, facit('Ingen öppen affär med affärsetiketten', '0,00')],
    ['ALDRIG', ALDRIG, facit('Okänt — affärerna har aldrig lästs', 'Okänt')],
    ['INAKTUELL', INAKTUELL, facit(`Okänt — affärerna har inte lästs sedan ${farskhetstid(GAMMAL, IDAG)}`, 'Okänt')],
  ];
  const ritad = (p: SteeringPipeline) => pipen(BOLAG, p, IDAG).value;
  it('W1: tre affärer — radnamnet, förklaringen, 150 000,00, länken en gång och tvåspaltsformen', () => {
    expect(pipBrister(ritad(OK3), BOLAG, FALL[0]![2])).toEqual([]);
    expect(piprad(ritad(OK3))).toStrictEqual({
      namn: 'Öppna affärer', forklaring: `3 affärer, varav 1 utan värde · ${INTE_INTAKT}`, belopp: '150 000,00',
    });
  });
  it('W2: en affär står i singular', () => {
    expect(pipBrister(ritad(OK1), BOLAG, facit('1 affär, varav 0 utan värde', '120 000,00'))).toEqual([]);
  });
  it('W3: bara affärer utan värde — värdet är Okänt, aldrig 0,00', () => {
    const fragment = ritad(OK_UTAN_VARDE);
    expect(pipBrister(fragment, BOLAG, facit('2 affärer, varav 2 utan värde', 'Okänt'))).toEqual([]);
    expect(fragment).toContain(OKANT_SPAN);
    expect(normalisera(fragment)).not.toContain('0,00');
  });
  it('W4: tomt och ok utan rader — 0,00 med var sin förklaring', () => {
    expect(pipBrister(ritad(TOMT), BOLAG, facit('Ingen öppen affär med affärsetiketten', '0,00'))).toEqual([]);
    expect(pipBrister(ritad(OK_UTAN_RADER), BOLAG, facit('0 affärer, varav 0 utan värde', '0,00'))).toEqual([]);
  });
  it('W5: aldrig läst — Okänt i ord och ingen tidpunkt', () => {
    const fragment = ritad(ALDRIG);
    expect(pipBrister(fragment, BOLAG, facit('Okänt — affärerna har aldrig lästs', 'Okänt'))).toEqual([]);
    expect(fragment).not.toContain('<time');
  });
  it('W6: en gammal ögonblicksbild — Okänt med tidpunkten i datetime', () => {
    const fragment = ritad(INAKTUELL);
    expect(pipBrister(fragment, BOLAG, facit(`Okänt — affärerna har inte lästs sedan ${farskhetstid(GAMMAL, IDAG)}`, 'Okänt'))).toEqual([]);
    expect(fragment).toContain(`<time datetime="${GAMMAL}">`);
    expect(piprad(fragment).belopp).toBe('Okänt');
  });
  it('W7: varje läge — facit, en gång var, inget Linear, inget formulär och inget skript', () => {
    for (const [namn, p, f] of FALL) {
      const fragment = ritad(p);
      expect(pipBrister(fragment, BOLAG, f), namn).toEqual([]);
      expect(fragment, namn).not.toContain('Linear');
      expect(fragment, namn).not.toContain('<form');
      expect(fragment, namn).not.toContain('<script');
    }
  });
  it('W8: negativ kontroll — 0,00 för okänt, ingen länk, den gamla meningen och en tabell utan min-width fälls', () => {
    const inaktuell = ritad(INAKTUELL);
    const nollForOkant = inaktuell.replace(`<td class="num">${OKANT_SPAN}</td>`, '<td class="num"><span class="amount">0,00</span></td>');
    expect(nollForOkant).not.toBe(inaktuell);
    expect(pipBrister(nollForOkant, BOLAG, FALL[6]![2]).length).toBeGreaterThan(0);

    const ok3 = ritad(OK3);
    const utanLank = ok3.replace(/<p\b[^>]*><a href="[^"]*">Affärer →<\/a><\/p>/, '');
    expect(utanLank).not.toBe(ok3);
    expect(pipBrister(utanLank, BOLAG, FALL[0]![2]).length).toBeGreaterThan(0);

    const gammalMening = `<p class="muted" style="font-size:12.5px;margin-top:10px">${OPPNA_AFFARER}</p>`;
    expect(pipBrister(gammalMening, BOLAG, FALL[0]![2]).length).toBeGreaterThan(0);

    const utanMinWidth = ok3.replace(' style="min-width:0"', '');
    expect(utanMinWidth).not.toBe(ok3);
    expect(pipBrister(utanMinWidth, BOLAG, FALL[0]![2]).length).toBeGreaterThan(0);
  });
});

describe('styrvyn — pipen på sidan (7.5 Y)', () => {
  let user: TestUser;
  let granne: TestUser;
  let pipsida: string;
  let foreEfter: string;
  let grannsida: string;
  let ua: ReturnType<typeof supertest.agent>;
  let uaGranne: ReturnType<typeof supertest.agent>;
  // Sidan läser dagens datum, så fixturen dateras samma dag som 6.1:s S-grupp.
  const idag = new Date().toISOString().slice(0, 10);
  const ar = idag.slice(0, 4);
  const sidan = async (agent: ReturnType<typeof supertest.agent>, bolag: string) => {
    const res = await agent.get(`/app/c/${bolag}/steering`);
    expect(res.status, res.text.slice(0, 500)).toBe(200);
    return res.text;
  };
  const inloggad = async (anvandare: TestUser) => {
    const agent = supertest.agent(app);
    const login = await agent.post('/app/login').type('form').send({ email: anvandare.email, password: 'mycket-hemligt-losen-123' });
    expect([302, 303], JSON.stringify(login.body)).toContain(login.status);
    return agent;
  };
  /** Samma två sådder som Q-gruppen: kostnad 12 000 kr och en kundfaktura på 4 000 kr netto i dag. */
  const sadd = async (bolag: string) => {
    const fy = await createFiscalYear(bolag, auth(user), { label: ar, start_date: `${ar}-01-01`, end_date: `${ar}-12-31` });
    await kostnadSeed(user, bolag, fy.id, idag, 1200000);
    await customerInvoice(user, bolag, fy.id, idag, idag, 400000);
  };
  const harledning = (sida: string) => utanTaggar(/<p class="harledning"[^>]*>([\s\S]*?)<\/p>/.exec(sida)?.[1] ?? '');
  beforeAll(async () => {
    user = await registerUser('pipen75y');
    pipsida = await createCompany(user.token, 'Pipsida AB');
    await sadd(pipsida);
    foreEfter = await createCompany(user.token, 'Före efter AB');
    await sadd(foreEfter);
    granne = await registerUser('granne75y');
    grannsida = await createCompany(granne.token, 'Grannsida AB');
    ua = await inloggad(user);
    uaGranne = await inloggad(granne);
  });
  it('Y1: pipen står direkt efter kostnadstäckningen och direkt före likviditeten, med två affärer varav en utan värde', async () => {
    await synka(user, pipsida, timmarSedan(1), [pipaffar('LOC-7511', { value_ore: 12000000 }), pipaffar('LOC-7512')]);
    const svar = await iTenant(user, pipsida, (k) => steeringOverview(k, pipsida));
    // Positiv kontroll: facit ur Q-gruppen.
    expect(svar.coverage.known_next_3_months_ore).toBe(500000);
    expect(svar.cost.avg_month_ore).toBe(100000);
    expect(svar.coverage.gap_ore).toBe(200000);
    const sida = await sidan(ua, pipsida);
    const tackning = kostnadstackning(svar).value;
    const pip = pipen(pipsida, svar.pipeline, new Date().toLocaleDateString('sv-SE')).value;
    const rubrik = `<h2 style="margin-top:18px">${LIKVIDITETSRUBRIK}`;
    const [t, p, l] = [sida.indexOf(tackning), sida.indexOf(pip), sida.indexOf(rubrik)];
    expect(t, 'kostnadstäckningen').toBeGreaterThan(-1);
    expect(p, 'pipen').toBeGreaterThan(t);
    expect(l, 'likviditetens rubrik').toBeGreaterThan(p);
    expect(sida.slice(t + tackning.length, p)).toMatch(/^\s*$/);
    expect(sida.slice(p + pip.length, l)).toMatch(/^\s*$/);
    expect(piprad(sida)).toStrictEqual({ namn: 'Öppna affärer', forklaring: `2 affärer, varav 1 utan värde · ${INTE_INTAKT}`, belopp: '120 000,00' });
    expect(sida.split(PIPRUBRIK).length - 1).toBe(1);
    expect(gamlaFormuleringar(sida)).toEqual([]);
  });
  it('Y2: en affär med värde ändrar pipraden men inte kostnadstäckningens rader eller härledningsrad', async () => {
    const fore = await sidan(ua, foreEfter);
    expect(piprad(fore).forklaring).toBe(`Okänt — affärerna har aldrig lästs · ${INTE_INTAKT}`);
    expect(piprad(fore).belopp).toBe('Okänt');
    await synka(user, foreEfter, timmarSedan(1), [pipaffar('LOC-7521', { value_ore: 25000000 })]);
    const en = await sidan(ua, foreEfter);
    expect(piprad(en)).toStrictEqual({ namn: 'Öppna affärer', forklaring: `1 affär, varav 0 utan värde · ${INTE_INTAKT}`, belopp: '250 000,00' });
    await synka(user, foreEfter, timmarSedan(1), [pipaffar('LOC-7521', { value_ore: 25000000 }), pipaffar('LOC-7522', { value_ore: 5000000 })]);
    const tva = await sidan(ua, foreEfter);
    expect(piprad(tva)).toStrictEqual({ namn: 'Öppna affärer', forklaring: `2 affärer, varav 0 utan värde · ${INTE_INTAKT}`, belopp: '300 000,00' });
    // Positiv kontroll: kostnadstäckningen står på sidan med sina sex rader.
    expect(tackningsrader(fore)).toHaveLength(6);
    for (const [namn, sida] of [['en affär', en], ['två affärer', tva]] as const) {
      expect(tackningsrader(sida), namn).toStrictEqual(tackningsrader(fore));
      expect(harledning(sida), namn).toBe(harledning(fore));
    }
  });
  it('Y3: en ögonblicksbild som är 27 timmar gammal — Okänt med tidpunkten, aldrig 0,00', async () => {
    const observedAt = timmarSedan(27);
    await synka(user, pipsida, observedAt, [pipaffar('LOC-7531', { value_ore: 12000000 })]);
    const sida = await sidan(ua, pipsida);
    const rad = piprad(sida);
    expect(rad.forklaring.startsWith('Okänt — affärerna har inte lästs sedan'), rad.forklaring).toBe(true);
    expect(piptabell(sida)).toContain(`<time datetime="${observedAt}">`);
    expect(rad.belopp).toBe('Okänt');
    expect(normalisera(piptabell(sida) ?? '')).not.toContain('0,00');
  });
  it('Y4: grannens användare får 404 mot vår styrvy, och grannens egen styrvy säger aldrig lästs', async () => {
    const intrang = await uaGranne.get(`/app/c/${pipsida}/steering`);
    expect(intrang.status, intrang.text.slice(0, 500)).toBe(404);
    for (const ord of ['Pipsida AB', '120 000,00', 'Pipkund AB']) expect(normalisera(intrang.text), ord).not.toContain(ord);
    // Positiv kontroll: grannens agent når sin egen styrvy, där pipen är okänd.
    const egen = await sidan(uaGranne, grannsida);
    expect(piprad(egen).forklaring.startsWith('Okänt — affärerna har aldrig lästs'), piprad(egen).forklaring).toBe(true);
  });
});

describe('sessionsraden (7.5 Z)', () => {
  it('Z1: exakt en post i sessionsloggen gäller Story 7.5 och nämner tjänsten, fältet, märkningen, länken och styrvyn', async () => {
    const status = await readFile(new URL('../../docs/STATUS.md', import.meta.url), 'utf8');
    const loggen = status.split('## Sessionslogg')[1] ?? '';
    const poster = loggen.split(/\n(?=- \*\*)/).filter((p) => p.startsWith('- **'));
    const vara = poster.filter((p) => p.split('\n')[0]!.includes('Story 7.5 (crm)'));
    expect(vara, `${poster.length} poster`).toHaveLength(1);
    for (const ord of ['steeringOverview', 'pipeline', INTE_INTAKT, 'Affärer →', 'styrvyn']) expect(vara[0], ord).toContain(ord);
  });
});

describe('jämförelsegrunden enligt Davids besked (6.4 JG1)', () => {
  let agare: TestUser;
  let granne: TestUser;
  let grund: string;
  let utan: string;
  let grannbolag: string;
  let ua: ReturnType<typeof supertest.agent>;
  let uaGranne: ReturnType<typeof supertest.agent>;
  const lagesvar = (anvandare: TestUser, bolag: string) =>
    iTenant(anvandare, bolag, (k) => steeringOverview(k, bolag, { as_of: AS_OF_61 }));
  const rakenskapsar = (anvandare: TestUser, bolag: string) =>
    createFiscalYear(bolag, auth(anvandare), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  const inloggad = async (anvandare: TestUser) => {
    const agent = supertest.agent(app);
    const login = await agent.post('/app/login').type('form').send({ email: anvandare.email, password: 'mycket-hemligt-losen-123' });
    expect([302, 303], JSON.stringify(login.body)).toContain(login.status);
    return agent;
  };
  beforeAll(async () => {
    agare = await registerUser('grund64');
    grund = await createCompany(agare.token, 'Grund AB');
    const fyGrund = await rakenskapsar(agare, grund);
    await kostnadSeed(agare, grund, fyGrund.id, '2026-10-15', 1200000);
    await customerInvoice(agare, grund, fyGrund.id, '2026-11-10', '2026-12-10', 400000);
    utan = await createCompany(agare.token, 'Utan kostnad AB');
    const fyUtan = await rakenskapsar(agare, utan);
    await customerInvoice(agare, utan, fyUtan.id, '2026-11-10', '2026-12-10', 400000);
    granne = await registerUser('granne64');
    grannbolag = await createCompany(granne.token, 'Grannbolag AB');
    const fyGranne = await rakenskapsar(granne, grannbolag);
    await kostnadSeed(granne, grannbolag, fyGranne.id, '2026-10-15', 6000000);
    ua = await inloggad(agare);
    uaGranne = await inloggad(granne);
  });
  it('JG1.1: grunden är bolagets egen tre månaders kostnad, okänd utan kostnad och aldrig räknad mot noll', async () => {
    // Given beskedet kostnaden och tre bolag: två med var sin bokförd kostnad och ett utan, där beloppet saknas
    // When styrvyns tjänst räknar för vart och ett i sin egen tenant, grannen begär vår styrvy och kontrollen prövar en kopia med gapet räknat mot noll
    // Then grunden är tre gånger bolagets egen snittkostnad, gapet räknas mot den, grannen får 404 och kopian fälls
    const krav = 'grunden ska vara bolagets egen tre månaders kostnad, okänd utan kostnad och aldrig räknad mot noll';
    const [grundsvar, grannsvar, utansvar] = [await lagesvar(agare, grund), await lagesvar(granne, grannbolag), await lagesvar(agare, utan)];
    // Facit räknat för hand: Grund AB 500 000 − 3 × 100 000, Grannbolag AB 0 − 3 × 500 000.
    expect(grundsvar.cost, krav).toStrictEqual({ total_12m_ore: 1200000, avg_month_ore: 100000 });
    expect(grundsvar.coverage.known_next_3_months_ore).toBe(500000);
    expect(grundsvar.coverage.gap_ore, krav).toBe(500000 - 3 * 100000);
    expect(grannsvar.cost.avg_month_ore).toBe(500000);
    expect(grannsvar.coverage.known_next_3_months_ore).toBe(0);
    expect(grannsvar.coverage.gap_ore, krav).toBe(0 - 3 * 500000);
    expect(utansvar.cost).toStrictEqual({ total_12m_ore: 0, avg_month_ore: 0 });
    expect(utansvar.coverage.gap_ore, krav).toBeNull();
    // Tenant-isolering: ägaren når styrvyn med bolagets namn, grannen får 404 utan det.
    const egen = await ua.get(`/app/c/${grund}/steering`);
    expect(egen.status, egen.text.slice(0, 500)).toBe(200);
    expect(egen.text).toContain('Grund AB');
    const intrang = await uaGranne.get(`/app/c/${grund}/steering`);
    expect(intrang.status, intrang.text.slice(0, 500)).toBe(404);
    expect(intrang.text).not.toContain('Grund AB');
    // Kontrollen godtar de tre svaren och fäller en kopia där gapet räknats mot noll.
    [grundsvar, grannsvar, utansvar].forEach((s, i) => expect(gapBrister(s), `svar ${i}`).toEqual([]));
    const motNoll = structuredClone(utansvar);
    motNoll.coverage.gap_ore = 500000;
    expect(gapBrister(motNoll).length, krav).toBeGreaterThan(0);
  });
  it('JG1.2: exakt en post i sessionsloggen bär Davids besked om grunden, och ingen när posten klipps bort', async () => {
    // Given Davids besked kostnaden
    // When berättelsen stängs
    // Then sessionsloggen har exakt en post om Story 6.4 med beslutet, och loggen med posten bortklippt har ingen
    const krav = 'beslutet ska stå i STATUS.md som exakt en post';
    const status = await readFile(new URL('../../docs/STATUS.md', import.meta.url), 'utf8');
    const loggen = status.split('## Sessionslogg')[1] ?? '';
    const posterna = (logg: string) => logg.split(/\n(?=- \*\*)/).filter((p) => p.startsWith('- **'));
    const om64 = (poster: string[]) => poster.filter((p) => p.split('\n')[0]!.includes('Story 6.4 (crm)'));
    const poster64 = om64(posterna(loggen));
    expect(poster64, `${posterna(loggen).length} poster · ${krav}`).toHaveLength(1);
    for (const ord of ['tre månaders kostnad', '2026-10-16', 'ingen tabell och ingen åtgärd']) expect(poster64[0], ord).toContain(ord);
    // Negativ kontroll: loggen med posten bortklippt har ingen post om 6.4.
    const posterUtan64 = om64(posterna(loggen.replace(poster64[0]!, '')));
    expect(posterUtan64, krav).toHaveLength(0);
  });
});

/** Tabellen och de två grunder som Davids besked kostnaden valde bort (FR-41). */
const OVALDA_GRUNDER = ['steering_coverage_basis', 'cost_plus_buffer', 'arr_target'];
/**
 * Migrationskedjans brister, rent: en per fil vars SQL nämner tabellen för en
 * ovald grund eller någon av dess två grunder.
 */
function migrationsBrister(filer: readonly { filename: string; sql: string }[]): string[] {
  const brister: string[] = [];
  for (const fil of filer) {
    // Postgres viker okvoterade namn till gemener, så jämförelsen görs i gemener.
    const traffar = OVALDA_GRUNDER.filter((s) => fil.sql.toLowerCase().includes(s));
    if (traffar.length > 0) brister.push(`${fil.filename} nämner ${traffar.join(', ')}`);
  }
  return brister;
}
/** De två åtgärder som Davids besked kostnaden valde bort (FR-41). */
const OVALDA_ATGARDER = ['set_steering_coverage_basis', 'get_steering_coverage_basis'];
/**
 * Registrets och dokumentets brister, rent: en per ovald åtgärd som står i
 * namnlistan och en per ovald åtgärd som står i åtgärdsdokumentet.
 */
function atgardsBrister(namn: readonly string[], dokument: string): string[] {
  const brister: string[] = [];
  for (const atgard of OVALDA_ATGARDER) {
    if (namn.includes(atgard)) brister.push(`${atgard} står i registret`);
    if (dokument.includes(atgard)) brister.push(`${atgard} står i åtgärdsdokumentet`);
  }
  return brister;
}

describe('de ovalda grunderna byggs inte (6.7 JG2)', () => {
  let agare: TestUser;
  let bolag: string;
  beforeAll(async () => {
    agare = await registerUser('ovald67');
    bolag = await createCompany(agare.token, 'Ovald AB');
    await createFiscalYear(bolag, auth(agare), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  });
  it('JG2.1: beskedet kostnaden ger ingen tabell för en ovald grund', async () => {
    // Given Davids besked kostnaden, inte kostnad plus buffert eller ett ARR-mål
    // When testdatabasen är byggd ur migrationskedjan och kontrollen läser kedjans filer genom loadMigrations
    // Then tabellen saknas, ingen migration nämner den eller dess två grunder, och en planterad migration fälls
    const krav = 'beskedet kostnaden ger ingen tabell för en ovald grund';
    const regclass = await pool.query<{ t: string | null; kontroll: string | null }>(
      "SELECT to_regclass('public.steering_coverage_basis')::text AS t, to_regclass('public.companies')::text AS kontroll",
    );
    // Positiv kontroll: samma uppslag hittar en tabell som finns, så null betyder att tabellen saknas.
    expect(regclass.rows[0]?.kontroll).toBe('companies');
    expect(regclass.rows[0]?.t, krav).toBeNull();
    const migrationer = await loadMigrations();
    expect(migrationer.length).toBeGreaterThan(0);
    expect(migrationsBrister(migrationer), krav).toEqual([]);
    // Negativ kontroll: kedjan med en planterad migration fälls.
    const planterad = [...migrationer, { filename: '9999_plantering.sql', sql: 'CREATE TABLE steering_coverage_basis ()' }];
    expect(migrationsBrister(planterad).length, krav).toBeGreaterThan(0);
  });
  it('JG2.2: beskedet kostnaden ger inga åtgärder för en ovald grund', async () => {
    // Given Davids besked kostnaden, så att ingen av de två åtgärderna byggs
    // When bolagets ägare anropar dem och en befintlig läsåtgärd på samma rutt, och kontrollen läser registret och åtgärdsdokumentet
    // Then båda anropen ger 404 medan läsåtgärden ger 200, inget av namnen står i registret eller dokumentet, och en planterad registerpost fälls
    const krav = 'beskedet kostnaden ger inga åtgärder för en ovald grund';
    const satt = await api.post(`${co(bolag)}/actions/set_steering_coverage_basis`).set(auth(agare)).send({ amount_ore: 100000 });
    const hamta = await api.post(`${co(bolag)}/actions/get_steering_coverage_basis`).set(auth(agare)).send({});
    const kontroll = await api.post(`${co(bolag)}/actions/liquidity_by_month`).set(auth(agare)).send({ as_of: '2026-11-20' });
    // executeAction kastar NotFoundError när getAction inte hittar namnet, före schemat och människospärren.
    expect(satt.status, `${JSON.stringify(satt.body)} · ${krav}`).toBe(404);
    expect(satt.body).toStrictEqual({ error: 'not_found' });
    expect(hamta.status, `${JSON.stringify(hamta.body)} · ${krav}`).toBe(404);
    expect(hamta.body).toStrictEqual({ error: 'not_found' });
    // Kontrollen på samma rutt: en befintlig läsåtgärd ger 200, så 404 kommer från registret och inte från vägen.
    expect(kontroll.status, JSON.stringify(kontroll.body)).toBe(200);
    const namn = ACTIONS.map((a) => a.name);
    const dokument = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    expect(atgardsBrister(namn, dokument), krav).toEqual([]);
    // Negativ kontroll: registret med en planterad post fälls.
    expect(atgardsBrister([...namn, 'set_steering_coverage_basis'], dokument).length, krav).toBeGreaterThan(0);
  });
});

/** Ett belopp i husets form: valfritt tecken, tusental med blanksteg, komma och två decimaler. */
const HUSETS_BELOPP = new RegExp(`^([+${MINUS}]?)(\\d{1,3}(?: \\d{3})*),(\\d{2})$`);
/** Beloppet i ören, rent; allt som inte står i husets form, också Okänt, ger null. */
function beloppOre(belopp: string): number | null {
  const m = HUSETS_BELOPP.exec(normalisera(belopp));
  if (m === null) return null;
  const ore = Number(m[2]!.replace(/ /g, '')) * 100 + Number(m[3]);
  return m[1] === MINUS ? -ore : ore;
}
/** De två grunder som Davids besked kostnaden valde bort, som radnamn (FR-41). */
const OVALDA_RADNAMN = ['Kostnad tre månader + buffert', 'ARR-mål, tre månader'];
/** Härledningsraden fram till datumet, som på sidan är dagens. */
const HARLEDNING_UTAN_DATUM = HARLEDNING.split(' per ')[0]!;
/**
 * Grundradens brister, rent: exakt en rad heter Kostnad tre månader med sin
 * förklaring, och Schablon och härledningsraden står kvar. Är slutraden
 * Överskott eller Saknas är grundraden negativ och inte 0,00, slutraden bär
 * tecken utom vid 0,00 och är Schablon plus grundraden. Är slutraden
 * Täckningsgap står grunden och gapet som Okänt — aldrig 0,00 eller ett gap mot
 * noll. Ingen ovald grund står i fragmentet.
 */
function grundradBrister(fragment: string): string[] {
  const brister: string[] = [];
  const rader = tackningsrader(fragment);
  const grundrader = rader.filter((r) => r.namn === 'Kostnad tre månader');
  if (grundrader.length !== 1) brister.push(`${grundrader.length} rader heter Kostnad tre månader, inte en`);
  const grund = grundrader[0];
  if (grund !== undefined && grund.forklaring !== FORKLARING.kostnad) brister.push(`grundradens förklaring: «${grund.forklaring}»`);
  const schablon = rader.find((r) => r.namn === 'Schablon');
  if (schablon === undefined) brister.push('raden Schablon saknas');
  const harledning = /<p class="harledning"[^>]*>([\s\S]*?)<\/p>/.exec(fragment.split(TACKNINGSRUBRIK)[1] ?? '');
  if (harledning === null || !utanTaggar(harledning[1]!).startsWith(HARLEDNING_UTAN_DATUM)) brister.push('härledningsraden saknas');
  const slut = rader.at(-1);
  if (slut !== undefined && (slut.namn === 'Överskott' || slut.namn === 'Saknas')) {
    const ore = (r: Tackningsrad | undefined) => (r === undefined ? null : beloppOre(r.belopp));
    const s = ore(schablon);
    const g = ore(grund);
    const gap = ore(slut);
    if (!grund?.belopp.startsWith(MINUS) || g === 0) brister.push(`grundradens belopp «${grund?.belopp}» är inte negativt`);
    if (gap !== 0 && !(slut.belopp.startsWith('+') || slut.belopp.startsWith(MINUS))) brister.push(`slutraden «${slut.belopp}» saknar tecken`);
    if (s === null || g === null || gap === null) {
      brister.push(`beloppen är inte tal: Schablon «${schablon?.belopp}», grundraden «${grund?.belopp}», slutraden «${slut.belopp}»`);
    } else if (gap !== s + g) {
      brister.push(`slutraden ${slut.belopp} är inte Schablon ${schablon?.belopp} plus grundraden ${grund?.belopp}`);
    }
  } else if (slut !== undefined && slut.namn === 'Täckningsgap') {
    if (grund?.belopp !== 'Okänt') brister.push(`grundradens belopp «${grund?.belopp}» är inte Okänt`);
    if (slut.belopp !== 'Okänt') brister.push(`slutradens belopp «${slut.belopp}» är inte Okänt`);
    if (slut.forklaring !== FORKLARING.okant) brister.push(`slutradens förklaring: «${slut.forklaring}»`);
  } else {
    brister.push(`slutraden «${slut?.namn}» är varken Överskott, Saknas eller Täckningsgap`);
  }
  const text = utanTaggar(fragment);
  for (const namn of OVALDA_RADNAMN) if (text.includes(namn)) brister.push(`«${namn}» står i fragmentet`);
  return brister;
}

describe('grundraden enligt Davids besked (6.8 JG3)', () => {
  /** Kostnadstäckningens rad med namnet, eller undefined. */
  const radMed = (fragment: string, namn: string) => tackningsrader(fragment).find((r) => r.namn === namn);
  /** Grundradens belopp som Okänt i ord, och samma cell med 0,00 för planteringarna. */
  const GRUNDRAD_OKANT = '<td class="num"><span class="amount amount--nil">Okänt</span></td>';
  const GRUNDRAD_NOLL = `<td class="num">${amount(0, { unit: false }).value}</td>`;
  let agare: TestUser;
  let bolag: string;
  let ua: ReturnType<typeof supertest.agent>;
  beforeAll(async () => {
    // Inget räkenskapsår och inga verifikat: bolaget har ingen bokförd kostnad.
    agare = await registerUser('grundrad68');
    bolag = await createCompany(agare.token, 'Grundrad AB');
    ua = supertest.agent(app);
    const login = await ua.post('/app/login').type('form').send({ email: agare.email, password: 'mycket-hemligt-losen-123' });
    expect([302, 303], JSON.stringify(login.body)).toContain(login.status);
  });
  it('JG3.1: grundraden är tre månaders kostnad med minustecken, och slutraden är Schablon plus grundraden', () => {
    // Given Davids besked kostnaden och ett svar med bokförd kostnad
    // When renderaren ritar kostnadstäckningen för överskottet och underskottet
    // Then grundraden har tre månaders kostnad med minustecken, slutraden är Schablon plus grundraden, formen står kvar och inget ovalt namn finns
    const krav = 'gapet ska räknas mot grunden under sitt namn';
    const overskott = kostnadstackning(OVERSKOTT).value;
    const saknas = kostnadstackning(SAKNAS).value;
    // Facit räknat för hand: 21 000 − 3 × 1 000 och 5 000 − 3 × 5 000.
    expect(radMed(overskott, 'Schablon')?.belopp).toBe('21 000,00');
    expect(radMed(overskott, 'Kostnad tre månader')?.belopp, krav).toBe(`${MINUS}3 000,00`);
    expect(radMed(overskott, 'Överskott')?.belopp, krav).toBe('+18 000,00');
    expect(radMed(saknas, 'Schablon')?.belopp).toBe('5 000,00');
    expect(radMed(saknas, 'Kostnad tre månader')?.belopp, krav).toBe(`${MINUS}15 000,00`);
    expect(radMed(saknas, 'Saknas')?.belopp, krav).toBe(`${MINUS}10 000,00`);
    expect(grundradBrister(overskott), krav).toEqual([]);
    expect(grundradBrister(saknas), krav).toEqual([]);
    // Negativ kontroll: ett gap med rätt tecken som inte är räknat mot grunden, och grundraden under ett ovalt namn, fälls var för sig.
    const felGap = overskott.replace(amount(1800000, { signed: true, unit: false }).value, amount(100, { signed: true, unit: false }).value);
    expect(felGap).not.toBe(overskott);
    expect(radMed(felGap, 'Överskott')?.belopp).toBe('+1,00');
    const ovaltNamn = overskott.replace('<td>Kostnad tre månader<br>', '<td>Kostnad tre månader + buffert<br>');
    expect(ovaltNamn).not.toBe(overskott);
    expect(radMed(ovaltNamn, 'Kostnad tre månader + buffert')?.belopp).toBe(`${MINUS}3 000,00`);
    for (const [namn, planterad] of [['fel gap', felGap], ['ovalt namn', ovaltNamn]] as const) {
      expect(grundradBrister(planterad).length, `${namn} · ${krav}`).toBeGreaterThan(0);
    }
  });
  it('JG3.2: utan bokförd kostnad står grunden och gapet som Okänt, aldrig 0,00 eller ett gap mot noll', () => {
    // Given ett svar utan bokförd kostnad, där beloppet saknas
    // When renderaren ritar kostnadstäckningen och kontrollen prövar två planterade fragment
    // Then grunden och gapet står som Okänt, och fragmenten med 0,00 och med ett gap mot noll fälls
    const krav = 'okänd grund ska aldrig visas som noll eller räknas mot noll';
    const okant = kostnadstackning(OKANT).value;
    expect(radMed(okant, 'Kostnad tre månader')?.belopp, krav).toBe('Okänt');
    expect(radMed(okant, 'Täckningsgap')?.belopp, krav).toBe('Okänt');
    expect(grundradBrister(okant), krav).toEqual([]);
    // Negativ kontroll: grunden som 0,00, och slutraden som ett överskott räknat mot noll, fälls var för sig.
    const noll = okant.replace(GRUNDRAD_OKANT, GRUNDRAD_NOLL);
    expect(noll).not.toBe(okant);
    expect(radMed(noll, 'Kostnad tre månader')?.belopp).toBe('0,00');
    const motNoll = okant
      .replace('<strong>Täckningsgap</strong>', '<strong>Överskott</strong>')
      .replace(FORKLARING.okant, FORKLARING.gap)
      .replace('<strong><span class="amount amount--nil">Okänt</span></strong>', `<strong>${amount(500000, { signed: true, unit: false }).value}</strong>`);
    expect(motNoll).not.toBe(okant);
    expect(tackningsrader(motNoll).at(-1)).toStrictEqual({ namn: 'Överskott', belopp: '+5 000,00', forklaring: FORKLARING.gap });
    for (const [namn, planterad] of [['0,00', noll], ['mot noll', motNoll]] as const) {
      expect(grundradBrister(planterad).length, `${namn} · ${krav}`).toBeGreaterThan(0);
    }
  });
  it('JG3.3: styrvyn för ett bolag utan bokförd kostnad visar grunden och gapet som Okänt', async () => {
    // Given ett bolag utan bokförd kostnad
    // When styrvyn renderas för ägaren
    // Then sidan visar grunden och gapet som Okänt och inget av de ovalda namnen
    const krav = 'styrvyn ska visa okänd grund i ord, aldrig mot noll';
    // Positiv kontroll: tjänstens svar har ingen kostnad och inget gap.
    const svar = await iTenant(agare, bolag, (k) => steeringOverview(k, bolag));
    expect(svar.cost.avg_month_ore).toBe(0);
    expect(svar.coverage.gap_ore).toBeNull();
    const sida = await ua.get(`/app/c/${bolag}/steering`);
    expect(sida.status, `${sida.text.slice(0, 500)} · ${krav}`).toBe(200);
    expect(grundradBrister(sida.text), krav).toEqual([]);
    expect(radMed(sida.text, 'Kostnad tre månader')?.belopp, krav).toBe('Okänt');
    expect(radMed(sida.text, 'Täckningsgap')?.belopp, krav).toBe('Okänt');
    // Negativ kontroll: sidan med grundradens Okänt bytt mot 0,00 fälls.
    const planterad = sida.text.replace(GRUNDRAD_OKANT, GRUNDRAD_NOLL);
    expect(planterad).not.toBe(sida.text);
    expect(radMed(planterad, 'Kostnad tre månader')?.belopp).toBe('0,00');
    expect(grundradBrister(planterad).length, krav).toBeGreaterThan(0);
  });
});
