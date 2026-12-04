// Risken: förslagen för bokslutet, SIE-importen och en ny betalningsmottagare
// visar inte räkenskapsåret, beloppet eller vad som ändras, den inklistrade
// SIE-texten syns i Att göra, eller en ny fråga förgiftar sidans transaktion.
// Proven binder sieImport, bokslut, approvalSummary och vyn.
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, app, registerUser, createCompany, createFiscalYear, withAdmin } from './helpers.js';
import * as summary from '../src/services/approvalSummary.js';
import { createApproval } from '../src/services/approvals.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { formatOre } from '../src/domain/money.js';
import { importSie, parseSie, planSieImport, previewSieImport } from '../src/services/sieImport.js';

const slump = () => randomUUID();
const kr = (ore: number) => formatOre(ore, { currency: true });
const SIE_MARKOR = '#FLAGGA 0\n#KONTO 1930 "Företagskonto"\n#KONTO 3001 "Försäljning"\n#VER A 1 20260115 "Kanelbulle i kassan"\n{\n#TRANS 1930 {} 100.00\n#TRANS 3001 {} -100.00\n}';
const SIE_ETT_KONTO = '#KONTO 1930 "Företagskonto"\n#VER A 1 20260115 "Kassa"\n{\n#TRANS 1930 {} 100.00\n#TRANS 3001 {} -100.00\n}';
const SIE_GRANSER = '#KONTO 12 "Lågt"\n#KONTO 99999999999 "Högt"';
const SIE_OLASBAR = '#VER A 1 Kanelbulle "x"';
// Mätaren läser sidans råa HTML, attribut inräknade.
const markorFinns = (html: string) => html.includes('Kanelbulle');

async function byggBolag(bolagsnamn: string) {
  const user = await registerUser('bokslutsie');
  const bolag = await createCompany(user.token, bolagsnamn);
  const auth = { Authorization: `Bearer ${user.token}` };
  const fiscalYear = await createFiscalYear(bolag, auth, { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  return { user, bolag, auth, fiscalYear };
}
async function byggFixtur() {
  const b = await byggBolag('Bokslut Klartext AB');
  const voucherRes = await api.post(`/api/companies/${b.bolag}/accounting/vouchers`).set(b.auth).send({
    fiscal_year_id: b.fiscalYear.id, voucher_date: '2026-02-01', description: 'Försäljning kontant',
    lines: [{ account_number: 1930, debit_ore: 100000 }, { account_number: 3001, credit_ore: 100000 }],
  });
  expect(voucherRes.status, JSON.stringify(voucherRes.body)).toBe(201);
  const lev = await api.post(`/api/companies/${b.bolag}/actions/create_supplier`).set(b.auth)
    .send({ name: 'Klartext Leverantör AB', bankgiro: '5776-6446' });
  expect(lev.status, JSON.stringify(lev.body)).toBe(200);
  return { ...b, leverantor: lev.body.result as { id: string; name: string } };
}
type Bolag = Awaited<ReturnType<typeof byggBolag>>;
type Fixtur = Awaited<ReturnType<typeof byggFixtur>>;
const iTransaktion = <T>(b: Bolag, fn: (c: PoolClient) => Promise<T>) => withTenantTransaction(b.user.userId, b.bolag, fn);
const tranOk = async (c: PoolClient) => expect((await c.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }]);
const koa = (f: Fixtur, action: string, input: Record<string, unknown>, actor: 'human' | 'agent' = 'agent') =>
  iTransaktion(f, (c) => createApproval(c, f.bolag, f.user.userId, actor, action, input));
async function loggaIn(f: Fixtur) {
  const vy = supertest.agent(app);
  const r = await vy.post('/app/login').type('form').send({ email: f.user.email, password: 'mycket-hemligt-losen-123' });
  expect(r.status, JSON.stringify(r.body)).toBe(302);
  return vy;
}
function kortPaSida(html: string, id: string): string {
  const cards = html.split('<article class="ai-card">').slice(1).map((k) => k.split('</article>')[0]!);
  const card = cards.find((k) => k.includes(`/approvals/${id}/reject`));
  expect(card, `Kortet ${id} saknas`).toBeDefined(); return card!;
}
// De fem åtgärderna med indata och väntad postbeteckning (F3.1, F3.4).
const FEM = (f: Fixtur): { action: string; input: Record<string, unknown>; post: string }[] => [
  { action: 'update_supplier_payment_details', input: { supplier_id: f.leverantor.id, bankgiro: '5050-1055', plusgiro: '12345-6' },
    post: 'Leverantör: Klartext Leverantör AB' },
  { action: 'book_periodiseringsfond', input: { fiscal_year_id: f.fiscalYear.id, type: 'avsattning', amount_ore: 5000000 },
    post: `Periodiseringsfond 2026 · ${kr(5000000)}` },
  { action: 'book_corporate_tax', input: { fiscal_year_id: f.fiscalYear.id, amount_ore: 1030000 }, post: `Bolagsskatt 2026 · ${kr(1030000)}` },
  { action: 'book_year_result', input: { fiscal_year_id: f.fiscalYear.id }, post: `Årets resultat 2026 · ${kr(100000)}` },
  { action: 'import_sie', input: { fiscal_year_id: f.fiscalYear.id, sie_content: SIE_MARKOR },
    post: 'SIE-import · räkenskapsår 2026 · 1 verifikat, 2 nya konton' },
];

let f: Fixtur;
beforeAll(async () => { f = await byggFixtur(); });

describe('planen och förhandsvisningen av en SIE-import', () => {
  it('F1.1 planen räknar samma konton och verifikat som importen skapar', async () => {
    const eget = await byggBolag('SIE Plan AB');
    await iTransaktion(eget, async (c) => {
      const parsed = parseSie(SIE_MARKOR);
      const plan = await planSieImport(c, eget.bolag, parsed);
      expect(plan.nyaKonton.map((k) => k.number)).toEqual([1930, 3001]);
      expect(plan.verifikat).toBe(1);
      const result = await importSie(c, eget.bolag, eget.user.userId, eget.fiscalYear.id, parsed);
      expect(result).toEqual({ accounts_created: 2, accounts_skipped: 0, vouchers_imported: 1 });
    });
  });
  it('F1.2 kontonummer utanför 1000–9999 når aldrig uppslaget', async () => {
    await iTransaktion(f, async (c) => {
      expect(await previewSieImport(c, f.bolag, SIE_GRANSER)).toEqual({ verifikat: 0, nyaKonton: 0 });
      await tranOk(c);
    });
  });
  it('F1.3 en icke-sträng eller oläsbar SIE-text ger null', async () => {
    await iTransaktion(f, async (c) => {
      for (const sie of [12, null, SIE_OLASBAR]) expect(await previewSieImport(c, f.bolag, sie), String(sie)).toBeNull();
      await tranOk(c);
    });
  });
});

describe('postbeteckningarna', () => {
  it('F3.1 bokslutet och SIE-importen har exakta postbeteckningar', async () => {
    await iTransaktion(f, async (c) => {
      const desc = (action: string, input: Record<string, unknown>) => summary.describeApproval(c, f.bolag, input, action);
      for (const { action, input, post } of FEM(f)) expect(await desc(action, input), action).toBe(post);
      const fy = f.fiscalYear.id;
      expect(await desc('book_periodiseringsfond', { fiscal_year_id: fy, type: 'aterforing', amount_ore: 5000000 })).toBe(`Periodiseringsfond 2026 · ${kr(5000000)}`);
      expect(await desc('import_sie', { fiscal_year_id: fy, sie_content: SIE_OLASBAR })).toBe('SIE-import · räkenskapsår 2026 · SIE-texten går inte att läsa');
      expect(await desc('import_sie', { fiscal_year_id: fy, sie_content: SIE_ETT_KONTO })).toBe('SIE-import · räkenskapsår 2026 · 1 verifikat, 1 nytt konto');
      // Ett belopp som inte är ett säkert heltal visas inte.
      for (const amount_ore of [1.5, '5000000', 2 ** 53]) {
        expect(await desc('book_periodiseringsfond', { fiscal_year_id: fy, type: 'avsattning', amount_ore })).toBe('Periodiseringsfond 2026');
        expect(await desc('book_corporate_tax', { fiscal_year_id: fy, amount_ore })).toBe('Bolagsskatt 2026');
      }
    });
  });
  it('F3.2 betalningsmottagaren behåller den generiska beteckningen', async () => {
    await iTransaktion(f, async (c) => {
      expect(await summary.describeApproval(c, f.bolag, { supplier_id: f.leverantor.id, bankgiro: '5050-1055' }, 'update_supplier_payment_details'))
        .toBe('Leverantör: Klartext Leverantör AB');
    });
  });
  it('F3.3 ett okänt eller ogiltigt räkenskapsår ger en fast text och förgiftar inte transaktionen', async () => {
    await iTransaktion(f, async (c) => {
      const desc = (action: string, input: Record<string, unknown>) => summary.describeApproval(c, f.bolag, input, action);
      for (const fiscal_year_id of [slump(), '-'.repeat(36), 'x', 12]) {
        const varde = String(fiscal_year_id);
        expect(await desc('book_periodiseringsfond', { fiscal_year_id, type: 'avsattning', amount_ore: 5000000 }), varde)
          .toBe(`Periodiseringsfond · Posten finns inte längre · ${kr(5000000)}`);
        expect(await desc('book_corporate_tax', { fiscal_year_id, amount_ore: 1030000 }), varde)
          .toBe(`Bolagsskatt · Posten finns inte längre · ${kr(1030000)}`);
        expect(await desc('book_year_result', { fiscal_year_id }), varde).toBe('Årets resultat · Posten finns inte längre');
        expect(await desc('import_sie', { fiscal_year_id, sie_content: SIE_MARKOR }), varde).toBe('SIE-import · Posten finns inte längre');
      }
      await tranOk(c);
    });
  });
});

describe('Att göra-sidan', () => {
  let koade: { id: string; post: string; action: string }[];
  let olasbar: { id: string };
  let sida: string;
  beforeAll(async () => {
    koade = [];
    for (const { action, input, post } of FEM(f)) {
      for (const actor of ['agent', 'human'] as const) koade.push({ id: (await koa(f, action, input, actor)).id, post, action });
    }
    olasbar = await koa(f, 'import_sie', { fiscal_year_id: f.fiscalYear.id, sie_content: SIE_OLASBAR });
    const avvisad = await koa(f, 'import_sie', { fiscal_year_id: f.fiscalYear.id, sie_content: SIE_MARKOR }, 'human');
    const nej = await api.post(`/api/companies/${f.bolag}/approvals/${avvisad.id}/reject`).set(f.auth).send({});
    expect(nej.status, JSON.stringify(nej.body)).toBe(200);
    const res = await (await loggaIn(f)).get(`/app/c/${f.bolag}/approvals`);
    expect(res.status, res.text).toBe(200);
    sida = res.text;
  }, 120_000);
  it('F3.4 varje kort för de fem åtgärderna visar sin postbeteckning', () => {
    expect(koade).toHaveLength(10);
    for (const a of koade) {
      expect(kortPaSida(sida, a.id), `${a.action} ${a.id}`).toContain(`<div class="ai-card__subject"><strong>${a.post}</strong></div>`);
    }
  });
  it('F3.5 den inklistrade SIE-texten finns ingenstans i sidans HTML', () => {
    // Förutsättningar: markören står i varje SIE-text, och felet från parseSie bär den.
    for (const sie of [SIE_MARKOR, SIE_OLASBAR]) expect(markorFinns(sie)).toBe(true);
    expect(() => parseSie(SIE_OLASBAR)).toThrow(/Kanelbulle/);
    for (const a of koade.filter((k) => k.action === 'import_sie')) kortPaSida(sida, a.id);
    kortPaSida(sida, olasbar.id);
    const kvitto = sida.split('<li class="kvitto">').slice(1).map((k) => k.split('</li>')[0]!)
      .find((k) => k.includes('Importera SIE-fil'));
    expect(kvitto, 'Det avvisade SIE-förslaget saknas under Nyss avgjort').toBeDefined();
    expect(kvitto).toContain('Avvisad');
    expect(markorFinns(sida)).toBe(false);
  });
  it('F3.6 mätaren fäller en planterad markör i ett attribut och i text', () => {
    expect(sida).toContain('</main>');
    for (const planterad of ['<span data-x="Kanelbulle"></span>', '<span class="v">Kanelbulle</span>']) {
      expect(markorFinns(sida.replace('</main>', `${planterad}</main>`)), planterad).toBe(true);
    }
  });
  it('F4.4 leverantörskortet visar bankgiro och plusgiro före och efter, i den ordningen', () => {
    const lev = koade.filter((k) => k.action === 'update_supplier_payment_details');
    expect(lev).toHaveLength(2);
    for (const a of lev) {
      const andringar = kortPaSida(sida, a.id).match(/<div class="andring">[\s\S]*?<\/div>/g) ?? [];
      expect(andringar, a.id).toHaveLength(2);
      expect(andringar[0]).toContain('<span class="andring__f">Bankgiro 5776-6446</span>');
      expect(andringar[0]).toContain('<span class="andring__t">5050-1055</span>');
      expect(andringar[1]).toContain('<span class="andring__f">Plusgiro —</span>');
      expect(andringar[1]).toContain('<span class="andring__t">12345-6</span>');
    }
  });
});

describe('före → efter för betalningsmottagaren', () => {
  const forklara = (c: PoolClient, input: Record<string, unknown>) =>
    summary.explainApproval(c, f.bolag, 'update_supplier_payment_details', input, `/app/c/${f.bolag}`);
  const BANKGIRO = { from: 'Bankgiro 5776-6446', to: '5050-1055' };
  const PLUSGIRO = { from: 'Plusgiro —', to: '12345-6' };
  it('F4.1 två ändrade fält ger två poster, och change är den första', async () => {
    await iTransaktion(f, async (c) => {
      const r = await forklara(c, { supplier_id: f.leverantor.id, bankgiro: '5050-1055', plusgiro: '12345-6' });
      expect(r.changes).toEqual([BANKGIRO, PLUSGIRO]);
      expect(r.change).toEqual(BANKGIRO);
    });
  });
  it('F4.2 bara en egen strängnyckel som skiljer sig från det lagrade blir en post', async () => {
    const lev = await api.post(`/api/companies/${f.bolag}/actions/create_supplier`).set(f.auth)
      .send({ name: 'Oförändrad Leverantör AB', bankgiro: '5776-6446' });
    expect(lev.status, JSON.stringify(lev.body)).toBe(200);
    await withAdmin((c) => c.query("UPDATE suppliers SET plusgiro = '12345-6' WHERE id = $1", [lev.body.result.id]));
    await iTransaktion(f, async (c) => {
      expect((await forklara(c, { supplier_id: f.leverantor.id, bankgiro: '5776-6446', plusgiro: '12345-6' })).changes).toEqual([PLUSGIRO]);
      // Vyn skickar ingen plusgironyckel när fältet är tomt.
      const bara = await forklara(c, { supplier_id: f.leverantor.id, bankgiro: '5050-1055' });
      expect(bara.changes).toEqual([BANKGIRO]);
      expect(bara.change).toEqual(BANKGIRO);
      for (const input of [{ bankgiro: '5776-6446', plusgiro: '12345-6' }, { bankgiro: 57766446, plusgiro: undefined }]) {
        const r = await forklara(c, { supplier_id: lev.body.result.id, ...input });
        expect(r.change, JSON.stringify(input)).toBeNull();
        expect(r.changes ?? [], JSON.stringify(input)).toEqual([]);
      }
    });
  });
  it('F4.3 en okänd eller ogiltig leverantör ger ingen förklaring och förgiftar inte transaktionen', async () => {
    await iTransaktion(f, async (c) => {
      for (const supplier_id of [slump(), '-'.repeat(36), 'x', 12]) {
        expect(await forklara(c, { supplier_id, bankgiro: '5050-1055', plusgiro: '12345-6' }), String(supplier_id))
          .toEqual({ change: null, why: null, source: null });
      }
      await tranOk(c);
    });
  });
});
