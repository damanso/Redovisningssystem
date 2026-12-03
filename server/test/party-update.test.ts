import { beforeAll, describe, expect, it } from 'vitest';
import supertest from 'supertest';
import { readFile } from 'node:fs/promises';
import { ACTIONS } from '../src/actions/registry.js';
import { api, app, createCompany, registerUser, withAdmin, type TestUser } from './helpers.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { updateSupplier, updateSupplierPaymentDetails } from '../src/services/parties.js';

/**
 * Betalningsmottagaren är det enda i den här ändringen som är säkerhet och
 * inte bekvämlighet. Provet härleds ur regeln:
 *
 *   Ett fält som bestämmer VART PENGARNA GÅR får inte kunna ändras av en
 *   åtgärd vars sensitivity är 'write'.
 *
 * Reglen prövas mot REGISTRET, inte mot en lista över kända fel: läggs ett
 * nytt betalningsfält till någon gång, eller sänks en sensitivity, faller
 * provet utan att någon behöver komma ihåg att uppdatera det.
 *
 * Filen prövar också ingångarna mot riktig Postgres (Story 1.4, FR-43):
 * tjänsten, REST-rättningen, åtgärdsrutten med agent och människa, vyns kund-
 * och leverantörskort och dokumentationen. Bankgiro och plusgiro på en
 * befintlig leverantör skrivs bara av updateSupplierPaymentDetails, efter en
 * människas godkännande, och auditraden bär fältnamnen men aldrig värdena.
 * Grundregistrens livscykel och bolagsgränsen visas i samma lager.
 */
const BETALNINGSFALT = ['bankgiro', 'plusgiro'] as const;

function action(namn: string) {
  const a = ACTIONS.find((x) => x.name === namn);
  if (!a) throw new Error(`action saknas i registret: ${namn}`);
  return a;
}

// ---- Riggen: varje describe nedan bygger sina egna bolag i sin beforeAll ----
const LOSEN = 'mycket-hemligt-losen-123'; // samma som registerUser använder
const bar = (token: string) => ({ Authorization: `Bearer ${token}` });
type Bolag = { agare: TestUser; bolag: string; agentToken: string };
const STANDARDLEVERANTOR = { name: 'Leverantören AB', bankgiro: '123-4567', plusgiro: '12345-6' };

async function nyttBolag(namn: string): Promise<Bolag> {
  const agare = await registerUser('leverantor');
  const bolag = await createCompany(agare.token, namn);
  const t = await api.post(`/api/companies/${bolag}/agent-tokens`).set(bar(agare.token)).send({ name: 'Leverantörsagent' });
  expect(t.status, JSON.stringify(t.body)).toBe(201);
  return { agare, bolag, agentToken: t.body.token };
}

async function nyLeverantor(b: Bolag, falt: Record<string, unknown> = STANDARDLEVERANTOR): Promise<string> {
  const res = await api.post(`/api/companies/${b.bolag}/suppliers`).set(bar(b.agare.token)).send(falt);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.supplier.id;
}

const leverantorRad = (id: string) => withAdmin(async (c) => (await c.query(
  `SELECT name, org_number, email, phone, bankgiro, plusgiro, is_active, xmin::text AS xmin
     FROM suppliers WHERE id = $1`, [id])).rows[0]);

const senasteAuditId = (bolag: string) => withAdmin(async (c) => (await c.query<{ id: number }>(
  'SELECT coalesce(max(id), 0)::int AS id FROM audit_log WHERE company_id = $1', [bolag])).rows[0]!.id);

const nyaAuditrader = (bolag: string, efter: number) => withAdmin(async (c) => (await c.query(
  `SELECT action, entity_type, entity_id, details, xmin::text AS xmin FROM audit_log
    WHERE company_id = $1 AND id > $2 ORDER BY id`, [bolag, efter])).rows);

const forslagsstatus = (id: string) => withAdmin(async (c) => (await c.query<{ status: string }>(
  'SELECT status FROM action_approvals WHERE id = $1', [id])).rows[0]?.status);

async function vyAgent(anvandare: TestUser) {
  const vy = supertest.agent(app);
  const login = await vy.post('/app/login').type('form').send({ email: anvandare.email, password: LOSEN });
  expect([302, 303], login.text).toContain(login.status);
  return vy;
}

describe('rättning av parter', () => {
  it('update_supplier finns och är write — vanliga uppgifter rättas direkt', () => {
    expect(action('update_supplier').sensitivity).toBe('write');
    expect(action('update_customer').sensitivity).toBe('write');
  });

  it('update_supplier AVVISAR betalningsfält — spärren är schemat, inte en kommentar', () => {
    const schema = action('update_supplier').inputSchema;
    for (const falt of BETALNINGSFALT) {
      const r = schema.safeParse({
        supplier_id: '00000000-0000-4000-8000-000000000001',
        [falt]: '123-4567',
      });
      expect(r.success, `${falt} slapps igenom av update_supplier`).toBe(false);
    }
  });

  it('update_supplier släpper igenom de ofarliga fälten', () => {
    const r = action('update_supplier').inputSchema.safeParse({
      supplier_id: '00000000-0000-4000-8000-000000000001',
      name: 'Nytt namn AB',
      email: 'ny@example.com',
    });
    expect(r.success).toBe(true);
  });

  it('betalningsmottagaren har en EGEN åtgärd, och den är sensitive', () => {
    const a = action('update_supplier_payment_details');
    expect(a.sensitivity).toBe('sensitive');
    const r = a.inputSchema.safeParse({
      supplier_id: '00000000-0000-4000-8000-000000000001',
      bankgiro: '123-4567',
    });
    expect(r.success).toBe(true);
  });

  it('ett tomt betalningsanrop avvisas — en godkänd åtgärd som inte gör något är brus i kön', () => {
    const r = action('update_supplier_payment_details').inputSchema.safeParse({
      supplier_id: '00000000-0000-4000-8000-000000000001',
    });
    expect(r.success).toBe(false);
  });

  it('INGEN write-åtgärd i hela registret rör ett betalningsfält', () => {
    // Den generella formen av kravet. Ovanstående prövar de åtgärder jag
    // skrev; den här prövar dem någon annan skriver sedan.
    const syndare: string[] = [];
    for (const a of ACTIONS) {
      if (a.sensitivity !== 'write') continue;
      // create_* undantas medvetet och med skäl: en NY part har inga fakturor,
      // så ingen befintlig betalström kan omdirigeras. Undantaget står här,
      // synligt, i stället för att tigas ihjäl.
      if (a.name.startsWith('create_')) continue;
      for (const falt of BETALNINGSFALT) {
        const r = a.inputSchema.safeParse({ [falt]: '123-4567' });
        // safeParse lyckas bara om fältet är känt OCH allt annat är valfritt;
        // det räcker att fältet inte avvisas som okänt för att vara en risk.
        const felTexter = r.success ? [] : JSON.stringify(r.error.issues);
        const okantFalt = !r.success && String(felTexter).includes(falt);
        if (r.success || !okantFalt) {
          // Kan fältet överhuvudtaget nå åtgärden? Om felet inte handlar om
          // att fältet är okänt kan det vara ett annat valideringsfel — då är
          // fältet accepterat i schemat.
          const r2 = a.inputSchema.safeParse({});
          if (!r2.success && !String(JSON.stringify(r2.error.issues)).includes(falt)) {
            syndare.push(`${a.name}.${falt}`);
          }
        }
      }
    }
    expect(syndare, 'write-åtgärder som kan röra betalningsmottagare').toEqual([]);
  });
});

describe('En enda skrivare av betalningsmottagaren (FR-43, Story 1.4)', () => {
  let a: Bolag;
  let b: Bolag;
  let lev: string;
  let agentForslag: string;
  let agarForslag: string;
  beforeAll(async () => {
    a = await nyttBolag('Leverantör A AB');
    b = await nyttBolag('Leverantör B AB');
    lev = await nyLeverantor(a);
  }, 120_000);

  it('P1.1 updateSupplier skriver aldrig bankgiro eller plusgiro, bara de vanliga fälten', async () => {
    const rad = await withTenantTransaction(a.agare.userId, a.bolag, (c) =>
      updateSupplier(c, a.bolag, a.agare.userId, lev, { name: 'Nytt namn AB', bankgiro: '9999-9999', plusgiro: '99999-9' }));
    expect(rad).toMatchObject({ name: 'Nytt namn AB', bankgiro: '123-4567', plusgiro: '12345-6' });
    expect(await leverantorRad(lev)).toMatchObject({ name: 'Nytt namn AB', bankgiro: '123-4567', plusgiro: '12345-6' });
  });

  it('P1.2 updateSupplierPaymentDetails skriver fältet med en auditrad utan värden i samma transaktion', async () => {
    const efter = await senasteAuditId(a.bolag);
    const rad = await withTenantTransaction(a.agare.userId, a.bolag, (c) =>
      updateSupplierPaymentDetails(c, a.bolag, a.agare.userId, lev, { bankgiro: '5555-6666' }));
    expect(rad).toMatchObject({ bankgiro: '5555-6666', plusgiro: '12345-6' });
    const nu = await leverantorRad(lev);
    expect(nu).toMatchObject({ bankgiro: '5555-6666', plusgiro: '12345-6' });
    const audit = await nyaAuditrader(a.bolag, efter);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'supplier.payment_details_updated', entity_type: 'supplier', entity_id: lev,
      details: { fields: ['bankgiro'] },
    });
    expect(audit[0]!.details).toEqual({ fields: ['bankgiro'] });
    const text = JSON.stringify(audit[0]!.details);
    for (const varde of ['5555-6666', '123-4567', '12345-6']) expect(text).not.toContain(varde);
    expect(audit[0]!.xmin).toBe(nu.xmin);
  });

  it('P1.3 ett annat bolag når aldrig betalningsmottagaren, varken genom tjänsten eller åtgärden', async () => {
    const fore = await leverantorRad(lev);
    const efter = await senasteAuditId(a.bolag);
    // (a) tjänsten i B:s kontext
    await expect(withTenantTransaction(b.agare.userId, b.bolag, (c) =>
      updateSupplierPaymentDetails(c, b.bolag, b.agare.userId, lev, { bankgiro: '7777-7777' })))
      .rejects.toMatchObject({ status: 404, code: 'not_found' });
    // (b) åtgärden köas i B och godkännandet ger 404
    const koad = await api.post(`/api/companies/${b.bolag}/actions/update_supplier_payment_details`)
      .set(bar(b.agare.token)).send({ supplier_id: lev, bankgiro: '7777-7777' });
    expect(koad.status, JSON.stringify(koad.body)).toBe(202);
    const id = koad.body.approval.id as string;
    const ja = await api.post(`/api/companies/${b.bolag}/approvals/${id}/approve`).set(bar(b.agare.token)).send({});
    expect(ja.status, JSON.stringify(ja.body)).toBe(404);
    expect(ja.body.error).toBe('not_found');
    expect(await forslagsstatus(id)).toBe('pending');
    const nu = await leverantorRad(lev);
    expect({ bankgiro: nu.bankgiro, plusgiro: nu.plusgiro, xmin: nu.xmin })
      .toEqual({ bankgiro: fore.bankgiro, plusgiro: fore.plusgiro, xmin: fore.xmin });
    expect(await nyaAuditrader(a.bolag, efter)).toEqual([]);
  });

  it('P1.4 updateSupplierPaymentDetails utan betalningsfält avvisas med 400 och ändrar ingenting', async () => {
    for (const input of [{}, { name: 'Smygnamn AB' }]) {
      const fore = await leverantorRad(lev);
      const efter = await senasteAuditId(a.bolag);
      await expect(withTenantTransaction(a.agare.userId, a.bolag, (c) =>
        updateSupplierPaymentDetails(c, a.bolag, a.agare.userId, lev, input)))
        .rejects.toMatchObject({ status: 400, code: 'payment_details_required' });
      expect(await leverantorRad(lev)).toEqual(fore);
      expect(await nyaAuditrader(a.bolag, efter)).toEqual([]);
    }
  });

  it('B1.1 update_supplier_payment_details köas för både agent och människa utan att något skrivs', async () => {
    const fore = await leverantorRad(lev);
    const efter = await senasteAuditId(a.bolag);
    const agent = await api.post(`/api/companies/${a.bolag}/actions/update_supplier_payment_details`)
      .set(bar(a.agentToken)).send({ supplier_id: lev, bankgiro: '4444-5555' });
    expect(agent.status, JSON.stringify(agent.body)).toBe(202);
    expect(agent.body.status).toBe('pending_approval');
    expect(typeof agent.body.approval.id).toBe('string');
    agentForslag = agent.body.approval.id;
    const agare = await api.post(`/api/companies/${a.bolag}/actions/update_supplier_payment_details`)
      .set(bar(a.agare.token)).send({ supplier_id: lev, plusgiro: '44444-4' });
    expect(agare.status, JSON.stringify(agare.body)).toBe(202);
    agarForslag = agare.body.approval.id;
    const nu = await leverantorRad(lev);
    expect({ bankgiro: nu.bankgiro, plusgiro: nu.plusgiro, xmin: nu.xmin })
      .toEqual({ bankgiro: fore.bankgiro, plusgiro: fore.plusgiro, xmin: fore.xmin });
    const audit = await nyaAuditrader(a.bolag, efter);
    expect(audit.map((r) => r.action)).toEqual(['action.approval_requested', 'action.approval_requested']);
  });

  it('B1.2 bara en människas godkännande skriver bankgirot, med auditraderna i samma transaktion', async () => {
    const fore = await leverantorRad(lev);
    const nej = await api.post(`/api/companies/${a.bolag}/approvals/${agentForslag}/approve`).set(bar(a.agentToken)).send({});
    expect(nej.status, JSON.stringify(nej.body)).toBe(403);
    expect(nej.body.error).toBe('human_approval_required');
    expect(await leverantorRad(lev)).toEqual(fore);
    const efter = await senasteAuditId(a.bolag);
    const ja = await api.post(`/api/companies/${a.bolag}/approvals/${agentForslag}/approve`).set(bar(a.agare.token)).send({});
    expect(ja.status, JSON.stringify(ja.body)).toBe(200);
    const nu = await leverantorRad(lev);
    expect(nu.bankgiro).toBe('4444-5555');
    const audit = await nyaAuditrader(a.bolag, efter);
    expect(new Set(audit.map((r) => r.action))).toEqual(new Set(['action.approved_executed', 'supplier.payment_details_updated']));
    expect(audit).toHaveLength(2);
    for (const r of audit) expect(r.xmin).toBe(nu.xmin);
    expect(await forslagsstatus(agarForslag)).toBe('pending');
  });
});

describe('REST-rättningen av en leverantör (FR-43, AD-1)', () => {
  let r: Bolag;
  let lev: string;
  const vag = () => `/api/companies/${r.bolag}/suppliers/${lev}`;
  beforeAll(async () => {
    r = await nyttBolag('Leverantör REST AB');
    lev = await nyLeverantor(r);
  }, 120_000);

  async function avvisas(token: string, kropp: Record<string, unknown>, falt: string) {
    const fore = await leverantorRad(lev);
    const efter = await senasteAuditId(r.bolag);
    const res = await api.patch(vag()).set(bar(token)).send(kropp);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('validation_error');
    expect(JSON.stringify(res.body.details)).toContain(falt);
    expect(await leverantorRad(lev)).toEqual(fore);
    expect(await nyaAuditrader(r.bolag, efter)).toEqual([]);
  }

  it('R2.1 PATCH med bankgiro från en människa ger 400 och ändrar ingenting', async () => {
    await avvisas(r.agare.token, { bankgiro: '9999-9999' }, 'bankgiro');
  });

  it('R2.2 PATCH med plusgiro från agenten ger 400 och ändrar ingenting', async () => {
    await avvisas(r.agentToken, { plusgiro: '99999-9' }, 'plusgiro');
  });

  it('R2.3 PATCH med namn och betalningsfält ger 400, och inte heller namnet ändras', async () => {
    await avvisas(r.agare.token, { name: 'Smygnamn AB', bankgiro: '9999-9999', plusgiro: '99999-9' }, 'bankgiro');
    expect((await leverantorRad(lev)).name).toBe(STANDARDLEVERANTOR.name);
  });

  it('R2.4 PATCH med övriga fält och skapande med bankgiro fungerar som förut', async () => {
    const efter = await senasteAuditId(r.bolag);
    const falt = { name: 'Rättad Lev AB', org_number: '556677-8899', email: 'lev@example.se', phone: '08-123 45', is_active: false };
    const res = await api.patch(vag()).set(bar(r.agare.token)).send(falt);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.supplier).toMatchObject({ ...falt, bankgiro: '123-4567', plusgiro: '12345-6' });
    const audit = await nyaAuditrader(r.bolag, efter);
    expect(audit.map((x) => x.action)).toEqual(['supplier.updated']);
    expect(audit[0]!.details.fields).toEqual(['name', 'org_number', 'email', 'phone', 'is_active']);
    const ny = await api.post(`/api/companies/${r.bolag}/suppliers`).set(bar(r.agare.token))
      .send({ name: 'Ny Lev AB', bankgiro: '111-2222', plusgiro: '1111-1' });
    expect(ny.status, JSON.stringify(ny.body)).toBe(201);
    expect(ny.body.supplier).toMatchObject({ bankgiro: '111-2222', plusgiro: '1111-1' });
  });

  it('R2.5 update_supplier från agenten avvisar bankgiro och plusgiro med 400', async () => {
    const fore = await leverantorRad(lev);
    for (const falt of [{ bankgiro: '9999-9999' }, { plusgiro: '99999-9' }]) {
      const res = await api.post(`/api/companies/${r.bolag}/actions/update_supplier`).set(bar(r.agentToken))
        .send({ supplier_id: lev, ...falt });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error).toBe('validation_error');
    }
    expect(await leverantorRad(lev)).toEqual(fore);
  });
});

describe('Grundregistren skapas, rättas och inaktiveras (FR-43)', () => {
  let g: Bolag;
  const co = () => `/api/companies/${g.bolag}`;
  const agera = (namn: string, kropp: Record<string, unknown>) =>
    api.post(`${co()}/actions/${namn}`).set(bar(g.agentToken)).send(kropp);
  const namnI = async (vag: string, nyckel: string): Promise<string[]> => {
    const res = await api.get(vag).set(bar(g.agare.token));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body[nyckel] as Array<{ name: string }>).map((x) => x.name);
  };
  beforeAll(async () => {
    g = await nyttBolag('Grundregister AB');
  }, 120_000);

  it('G3.1 en kund skapas, rättas och inaktiveras över REST och syns bara med include_inactive', async () => {
    const ny = await api.post(`${co()}/customers`).set(bar(g.agare.token)).send({ name: 'Registerkund AB' });
    expect(ny.status, JSON.stringify(ny.body)).toBe(201);
    const id = ny.body.customer.id as string;
    expect(await namnI(`${co()}/customers`, 'customers')).toContain('Registerkund AB');
    const rattad = await api.patch(`${co()}/customers/${id}`).set(bar(g.agare.token))
      .send({ name: 'Registerkund Rättad AB', address: 'Gatan 1' });
    expect(rattad.status, JSON.stringify(rattad.body)).toBe(200);
    expect(rattad.body.customer).toMatchObject({ name: 'Registerkund Rättad AB', address: 'Gatan 1' });
    const av = await api.patch(`${co()}/customers/${id}`).set(bar(g.agare.token)).send({ is_active: false });
    expect(av.status, JSON.stringify(av.body)).toBe(200);
    expect(await namnI(`${co()}/customers`, 'customers')).not.toContain('Registerkund Rättad AB');
    const alla = await api.get(`${co()}/customers?include_inactive=true`).set(bar(g.agare.token));
    expect(alla.status, JSON.stringify(alla.body)).toBe(200);
    expect(alla.body.customers.find((c: { id: string }) => c.id === id)).toMatchObject({ is_active: false });
  });

  it('G3.2 leverantörens inaktivering via agenten och REST döljer den i standardlistningen', async () => {
    const ny = await api.post(`${co()}/suppliers`).set(bar(g.agare.token)).send({ name: 'Registerlev AB' });
    expect(ny.status, JSON.stringify(ny.body)).toBe(201);
    const id = ny.body.supplier.id as string;
    expect(await namnI(`${co()}/suppliers`, 'suppliers')).toContain('Registerlev AB');
    const rattad = await agera('update_supplier', { supplier_id: id, name: 'Registerlev Rättad AB' });
    expect(rattad.status, JSON.stringify(rattad.body)).toBe(200);
    expect(rattad.body.status).toBe('ok');
    const av = await agera('update_supplier', { supplier_id: id, is_active: false });
    expect(av.status, JSON.stringify(av.body)).toBe(200);
    expect(await namnI(`${co()}/suppliers`, 'suppliers')).not.toContain('Registerlev Rättad AB');
    expect(await namnI(`${co()}/suppliers?include_inactive=true`, 'suppliers')).toContain('Registerlev Rättad AB');
    const aktiva = await agera('list_suppliers', {});
    expect(aktiva.status, JSON.stringify(aktiva.body)).toBe(200);
    expect((aktiva.body.result as Array<{ id: string }>).map((x) => x.id)).not.toContain(id);
    const alla = await agera('list_suppliers', { include_inactive: true });
    expect(alla.status, JSON.stringify(alla.body)).toBe(200);
    expect((alla.body.result as Array<{ id: string }>).map((x) => x.id)).toContain(id);

    const andra = await nyLeverantor(g, { name: 'Registerlev Två AB' });
    const avRest = await api.patch(`${co()}/suppliers/${andra}`).set(bar(g.agare.token)).send({ is_active: false });
    expect(avRest.status, JSON.stringify(avRest.body)).toBe(200);
    expect(await namnI(`${co()}/suppliers`, 'suppliers')).not.toContain('Registerlev Två AB');
    expect(await namnI(`${co()}/suppliers?include_inactive=true`, 'suppliers')).toContain('Registerlev Två AB');
  });

  it('G3.3 en artikel skapas, rättas och inaktiveras över REST och syns bara med include_inactive', async () => {
    const ny = await api.post(`${co()}/articles`).set(bar(g.agare.token)).send({ article_number: 'R1', name: 'Registerartikel' });
    expect(ny.status, JSON.stringify(ny.body)).toBe(201);
    const id = ny.body.article.id as string;
    expect(await namnI(`${co()}/articles`, 'articles')).toContain('Registerartikel');
    const rattad = await api.patch(`${co()}/articles/${id}`).set(bar(g.agare.token)).send({ name: 'Registerartikel rättad' });
    expect(rattad.status, JSON.stringify(rattad.body)).toBe(200);
    const av = await api.patch(`${co()}/articles/${id}`).set(bar(g.agare.token)).send({ is_active: false });
    expect(av.status, JSON.stringify(av.body)).toBe(200);
    expect(await namnI(`${co()}/articles`, 'articles')).not.toContain('Registerartikel rättad');
    expect(await namnI(`${co()}/articles?include_inactive=true`, 'articles')).toContain('Registerartikel rättad');
  });

  it('G3.4 en kund skapas och inaktiveras genom agenten och syns bara med include_inactive', async () => {
    const ny = await agera('create_customer', { name: 'Agentkund Register AB' });
    expect(ny.status, JSON.stringify(ny.body)).toBe(200);
    expect(ny.body.status).toBe('ok');
    const id = ny.body.result.id as string;
    const av = await agera('update_customer', { customer_id: id, is_active: false });
    expect(av.status, JSON.stringify(av.body)).toBe(200);
    const aktiva = await agera('list_customers', {});
    expect(aktiva.status, JSON.stringify(aktiva.body)).toBe(200);
    expect((aktiva.body.result as Array<{ id: string }>).map((x) => x.id)).not.toContain(id);
    const alla = await agera('list_customers', { include_inactive: true });
    expect(alla.status, JSON.stringify(alla.body)).toBe(200);
    expect((alla.body.result as Array<{ id: string }>).map((x) => x.id)).toContain(id);
  });

  it('G3.5 grundregistrens åtgärder har rätt känslighet och listorna tar include_inactive', () => {
    for (const namn of ['create_customer', 'create_supplier', 'update_customer', 'update_supplier']) {
      expect(action(namn).sensitivity, namn).toBe('write');
    }
    for (const namn of ['list_customers', 'list_suppliers']) {
      const a = action(namn);
      expect(a.sensitivity, namn).toBe('read');
      expect(a.inputSchema.safeParse({ include_inactive: true }).success, namn).toBe(true);
      expect(a.inputSchema.safeParse({ include_inactive: 'ja' }).success, namn).toBe(false);
    }
  });
});

describe('Bolagsgränsen för grundregistren (FR-43, FR-26)', () => {
  let a: Bolag;
  let b: Bolag;
  const id: Record<string, string> = {};
  const REGISTER = [
    { fall: 'T3.1', namn: 'kunder', register: 'customers', atgard: 'update_customer', nyckel: 'customer_id' },
    { fall: 'T3.2', namn: 'leverantörer', register: 'suppliers', atgard: 'update_supplier', nyckel: 'supplier_id' },
    { fall: 'T3.3', namn: 'artiklar', register: 'articles', atgard: null, nyckel: null },
  ] as const;
  beforeAll(async () => {
    a = await nyttBolag('Gräns A AB');
    b = await nyttBolag('Gräns B AB');
    const skapa = async (register: string, kropp: Record<string, unknown>, nyckel: string) => {
      const res = await api.post(`/api/companies/${a.bolag}/${register}`).set(bar(a.agare.token)).send(kropp);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      id[register] = res.body[nyckel].id;
    };
    await skapa('customers', { name: 'Gränskund AB' }, 'customer');
    await skapa('suppliers', { ...STANDARDLEVERANTOR, name: 'Gränslev AB' }, 'supplier');
    await skapa('articles', { article_number: 'G1', name: 'Gränsartikel' }, 'article');
  }, 120_000);

  for (const r of REGISTER) {
    it(`${r.fall} ${r.namn}: ett annat bolag läser, rättar och inaktiverar aldrig A:s post`, async () => {
      const aId = id[r.register]!;
      const rad = () => withAdmin(async (c) => (await c.query(
        `SELECT name, is_active FROM ${r.register} WHERE id = $1`, [aId])).rows[0]);
      const fore = await rad();
      const forsok: Array<[string, supertest.Test]> = [
        ['a', api.get(`/api/companies/${a.bolag}/${r.register}/${aId}`).set(bar(b.agentToken))],
        ['b', api.patch(`/api/companies/${a.bolag}/${r.register}/${aId}`).set(bar(b.agentToken)).send({ name: 'Kapad' })],
        ['c', api.patch(`/api/companies/${b.bolag}/${r.register}/${aId}`).set(bar(b.agare.token)).send({ name: 'Kapad' })],
        ['d', api.patch(`/api/companies/${b.bolag}/${r.register}/${aId}`).set(bar(b.agare.token)).send({ is_active: false })],
        ['e', api.get(`/api/companies/${b.bolag}/${r.register}/${aId}`).set(bar(b.agare.token))],
      ];
      if (r.atgard) {
        forsok.push(['f', api.post(`/api/companies/${b.bolag}/actions/${r.atgard}`).set(bar(b.agentToken))
          .send({ [r.nyckel]: aId, is_active: false })]);
      }
      for (const [bokstav, anrop] of forsok) {
        const res = await anrop;
        expect(res.status, `(${bokstav}) ${JSON.stringify(res.body)}`).toBe(404);
      }
      // (g) rakt mot tabellen som rollen app, i B:s kontext
      const g = await withTenantTransaction(b.agare.userId, b.bolag, (c) =>
        c.query(`UPDATE ${r.register} SET name = $1 WHERE id = $2`, ['Kapad', aId]));
      expect(g.rowCount).toBe(0);
      expect(await rad()).toEqual(fore);
    });
  }
});

describe('Kund- och leverantörskortet visar sina fel (FR-43, UX «Inga tysta utfall»)', () => {
  let k: Bolag;
  let kund: string;
  let lev: string;
  let vy: Awaited<ReturnType<typeof vyAgent>>;
  const FORMTEXT = 'Något i formuläret gick inte att spara';
  const kort = (register: string, id: string) => `/app/c/${k.bolag}/${register}/${id}`;
  const vantandeBetalningar = () => withAdmin(async (c) => (await c.query<{ id: string; input: unknown }>(
    `SELECT id, input FROM action_approvals
      WHERE company_id = $1 AND action = 'update_supplier_payment_details' AND status = 'pending' ORDER BY created_at, id`,
    [k.bolag])).rows);
  beforeAll(async () => {
    k = await nyttBolag('Kortfel AB');
    const ny = await api.post(`/api/companies/${k.bolag}/customers`).set(bar(k.agare.token)).send({ name: 'Kortkund AB' });
    expect(ny.status, JSON.stringify(ny.body)).toBe(201);
    kund = ny.body.customer.id;
    lev = await nyLeverantor(k, { name: 'Kortlev AB', bankgiro: '123-4567' });
    vy = await vyAgent(k.agare);
  }, 120_000);

  /** POST:ar formuläret, kräver redirect till kortet med fel= och notisen på kortet. Ger feltexten. */
  async function feletPaKortet(vag: string, formular: Record<string, string>, tillbaka: string): Promise<string> {
    const res = await vy.post(vag).type('form').send(formular);
    expect(res.status, res.text).toBe(302);
    const plats = new URL(res.headers.location!, 'http://vy');
    expect(plats.pathname).toBe(tillbaka);
    const fel = plats.searchParams.get('fel');
    expect(fel, res.headers.location).toBeTruthy();
    const sida = await vy.get(res.headers.location!);
    expect(sida.status, sida.text).toBe(200);
    expect(sida.text).toContain('<p class="notice">');
    expect(sida.text).toContain(fel!);
    return fel!;
  }

  it('V4.1 en ogiltig begäran om ändrad betalningsmottagare visas på leverantörskortet och köas inte', async () => {
    const fore = await vantandeBetalningar();
    const formular: Array<Record<string, string>> = [{ bankgiro: '', plusgiro: '' }, { bankgiro: '1'.repeat(21) }];
    for (const falt of formular) {
      const fel = await feletPaKortet(`${kort('suppliers', lev)}/payment`, falt, kort('suppliers', lev));
      expect(fel.startsWith(FORMTEXT), fel).toBe(true);
    }
    expect(await vantandeBetalningar()).toEqual(fore);
  });

  it('V4.2 "Begär ändring" köar update_supplier_payment_details och leder till Att göra', async () => {
    const fore = await vantandeBetalningar();
    const res = await vy.post(`${kort('suppliers', lev)}/payment`).type('form').send({ bankgiro: '5050-1055' });
    expect(res.status, res.text).toBe(302);
    expect(res.headers.location).toBe(`/app/c/${k.bolag}/approvals`);
    const nya = (await vantandeBetalningar()).filter((p) => !fore.some((f) => f.id === p.id));
    expect(nya).toHaveLength(1);
    expect(nya[0]!.input).toEqual({ supplier_id: lev, bankgiro: '5050-1055' });
    expect((await leverantorRad(lev)).bankgiro).toBe('123-4567');
  });

  it('V4.3 leverantörskortets rättning med för långt namn visar felet på kortet', async () => {
    const fel = await feletPaKortet(`${kort('suppliers', lev)}/update`, { name: 'x'.repeat(201) }, kort('suppliers', lev));
    expect(fel.startsWith(FORMTEXT), fel).toBe(true);
    expect((await leverantorRad(lev)).name).toBe('Kortlev AB');
  });

  it('V4.4 kundkortets rättning med betalningsvillkoret 400 visar felet på kortet', async () => {
    const fel = await feletPaKortet(`${kort('customers', kund)}/update`, { payment_terms: '400' }, kort('customers', kund));
    expect(fel.startsWith(FORMTEXT), fel).toBe(true);
  });

  it('V4.5 Aktivera för en kund som raderats enligt GDPR visar affärsfelet på kortet', async () => {
    const ny = await api.post(`/api/companies/${k.bolag}/customers`).set(bar(k.agare.token)).send({ name: 'Raderas AB' });
    expect(ny.status, JSON.stringify(ny.body)).toBe(201);
    const raderad = ny.body.customer.id as string;
    const koad = await api.post(`/api/companies/${k.bolag}/actions/anonymize_party`).set(bar(k.agare.token))
      .send({ party_type: 'customer', party_id: raderad });
    expect(koad.status, JSON.stringify(koad.body)).toBe(202);
    const ja = await api.post(`/api/companies/${k.bolag}/approvals/${koad.body.approval.id}/approve`).set(bar(k.agare.token)).send({});
    expect(ja.status, JSON.stringify(ja.body)).toBe(200);
    const fel = await feletPaKortet(`${kort('customers', raderad)}/aktiv`, { is_active: 'true' }, kort('customers', raderad));
    expect(fel.startsWith('Kunden är raderad enligt GDPR'), fel).toBe(true);
  });
});

// ---- Dokumentationen: två fasta meningar på bestämda platser ----
const GRUNDREGISTERRUBRIK = '## Grundregistren och betalningsmottagaren (Story 1.4, FR-43)';
const GRUNDREGISTERMENING = 'Leverantörens betalningsmottagare (bankgiro och plusgiro) ändras bara genom '
  + '`update_supplier_payment_details`, som köas för en människas godkännande.';
const HTTPRUBRIK = '## HTTP (och MCP-mappning)';
const HTTPMENING = '`PATCH /api/companies/:companyId/suppliers/:id` tar inte `bankgiro` eller `plusgiro`; '
  + 'se «Grundregistren och betalningsmottagaren» nedan.';
const FORTROENDERUBRIK = '## Förtroendegräns: människa vs agent';
const PROMPTSKYDDSRUBRIK = '## Prompt-injection-skydd (plan §4)';

/** Avsnittet från rubrikraden till nästa rad som börjar med `## `, eller null. */
function avsnitt(doc: string, rubrik: string): string | null {
  const rader = doc.split('\n');
  const start = rader.indexOf(rubrik);
  if (start < 0) return null;
  const slut = rader.findIndex((r, i) => i > start && r.startsWith('## '));
  return rader.slice(start, slut < 0 ? undefined : slut).join('\n');
}

function grundregisterbrister(doc: string): string[] {
  const brister: string[] = [];
  const antal = doc.split(GRUNDREGISTERRUBRIK).length - 1;
  if (antal !== 1) brister.push(`rubriken förekommer ${antal} gånger`);
  const plats = doc.indexOf(GRUNDREGISTERRUBRIK);
  const fortroende = doc.indexOf(FORTROENDERUBRIK);
  if (plats < 0 || fortroende < 0 || plats < fortroende) brister.push('rubriken står inte efter Förtroendegränsen');
  const promptskydd = doc.indexOf(PROMPTSKYDDSRUBRIK);
  if (plats < 0 || promptskydd < 0 || plats > promptskydd) brister.push('rubriken står inte före Prompt-injection-skyddet');
  const text = avsnitt(doc, GRUNDREGISTERRUBRIK) ?? '';
  if (text.split('\n').some((r) => r.startsWith('### ') || r.startsWith('#### '))) brister.push('avsnittet har underrubriker');
  if (!text.includes(GRUNDREGISTERMENING)) brister.push('meningen om betalningsmottagaren saknas i avsnittet');
  for (const kod of ['`update_supplier`', '`include_inactive`', '`supplier.payment_details_updated`']) {
    if (!text.includes(kod)) brister.push(`${kod} saknas i avsnittet`);
  }
  return brister;
}

function httpbrister(doc: string): string[] {
  const text = avsnitt(doc, HTTPRUBRIK);
  if (text === null) return ['HTTP-avsnittet saknas'];
  return text.includes(HTTPMENING) ? [] : ['meningen om PATCH-rutten saknas i HTTP-avsnittet'];
}

describe('Dokumentationen av betalningsmottagaren (FR-43)', () => {
  const dokument = () => readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');

  it('D5.1 avsnittet om grundregistren står på sin plats med meningen, och planterade fel fälls', async () => {
    const doc = await dokument();
    expect(grundregisterbrister(doc)).toEqual([]);
    const sektion = avsnitt(doc, GRUNDREGISTERRUBRIK)!;
    const utan = doc.replace(sektion, () => '');
    const skydd = avsnitt(utan, PROMPTSKYDDSRUBRIK)!;
    const planterade = {
      'meningen borttagen': doc.replace(GRUNDREGISTERMENING, () => ''),
      'rubriken en gång till': `${doc}\n${GRUNDREGISTERRUBRIK}\n`,
      'avsnittet efter Prompt-injection-skyddet': utan.replace(skydd, () => `${skydd}\n${sektion}`),
    };
    for (const [namn, kopia] of Object.entries(planterade)) {
      expect(kopia, namn).not.toBe(doc);
      expect(grundregisterbrister(kopia).length, namn).toBeGreaterThan(0);
    }
  });

  it('D5.2 HTTP-avsnittet säger att PATCH-rutten inte tar betalningsfälten, och ett planterat fel fälls', async () => {
    const doc = await dokument();
    expect(httpbrister(doc)).toEqual([]);
    const kopia = doc.replace(HTTPMENING, () => '');
    expect(kopia).not.toBe(doc);
    expect(httpbrister(kopia).length).toBeGreaterThan(0);
  });
});
