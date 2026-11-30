// Gallringen kör på den period David godkände (Story 8.1, FR-34, NFR-5, A-3).
//
// Risken: en gallring som raderar enligt en annan period än den David såg på
// kortet, eller som raderar mer än kontraktet säger, tar bort relationsdata som
// inte går att få tillbaka. Förslaget köades förut med `{}`, och perioden lästes
// ur policyn först när förslaget godkändes — en period som kortats däremellan
// raderade mer än kortet sa. Proven går genom hela stacken (vyns POST-rutter,
// godkännandekön, `approveAction`, `purgeCrmData`) och läser utfallet rakt ur
// tabellerna, med tenant-isolering, människospärren och auditraderna.
//
// Facit står som literaler ur fixturerna. Texterna på kortet och felnotisen är
// skrivna här och importeras aldrig ur koden som prövas.
//
// Story 8.2 (FR-34, A-3): risken är en pekarrensning som jämför bara
// källnyckeln eller rensar pekare till källor som aldrig raderades. Då
// överlever en pekare sin gallring (en gallrad Gmail-händelse vars nyckel en
// kvarvarande kalenderhändelse bär), eller så försvinner en pekare till en
// källa som finns kvar. Identiteten är paret källsystem plus källnyckel.
// Gruppen läser bolagets hela `crm.field_provenance` före och efter
// gallringen och jämför den exakt med ett facit ur fixturens tillstånd före
// gallringen, med en negativ kontroll i en återrullad tenant-transaktion.
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import type { ClientBase, PoolClient } from 'pg';
import { getAction } from '../src/actions/registry.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { purgeCrmData } from '../src/services/crmRelations.js';
// Namnrymdsimporter: ett namn som ännu inte finns blir undefined och fäller sitt
// eget fall, i stället för att hela filen fälls när modulen länkas.
import * as summary from '../src/services/approvalSummary.js';
import * as regler from '../src/lib/crmRules.js';

const PASSWORD = 'mycket-hemligt-losen-123';
const AR_2015 = '2015-01-15T09:00:00Z';
const AR_2016 = '2016-03-01T09:00:00Z';
const dagarSedan = (d: number): string => new Date(Date.now() - d * 86_400_000).toISOString();

const INGEN_PERIOD = 'Ingen gallringsperiod är satt. Sätt perioden först — gallring körs aldrig på en gissad period.';
const KORT_KVAR = 'Öppna löften, organisationer och personer står kvar.';
const KORT_ANGRA = 'Går inte att ångra.';
const KORT_VARFOR = `${KORT_KVAR} ${KORT_ANGRA} Källhänvisningarna till det som gallras bort rensas samtidigt.`;
const KORT_UTAN_PERIOD = 'Förslaget bär ingen egen period och körs på bolagets period när du godkänner.';
const CHIP_ANDRAD = '<span class="chip chip--warn"><span class="chip__i" aria-hidden="true">!</span>Perioden har ändrats</span>';
const VARNING_PERIOD = (x: number, y: number) => `Bolagets period är nu ${x} månader. Förslaget gäller ${y} månader.`;
const VARNING_AV = (y: number) => `Gallringen är nu avstängd för bolaget. Förslaget gäller ${y} månader.`;

type Fixtur = { user: TestUser; bolag: string; vy: ReturnType<typeof supertest.agent> };

/** Användare, bolag och en inloggad vy. */
async function fixtur(namn: string, bolagsnamn: string): Promise<Fixtur> {
  const user = await registerUser(namn);
  const bolag = await createCompany(user.token, bolagsnamn);
  const vy = supertest.agent(app);
  const login = await vy.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect(login.status, login.text).toBe(302);
  return { user, bolag, vy };
}

/** Åtgärden som människa; anroparen asserterar status med kroppen i meddelandet. */
const act = (f: Fixtur, namn: string, kropp: Record<string, unknown> = {}) =>
  api.post(`/api/companies/${f.bolag}/actions/${namn}`).set({ Authorization: `Bearer ${f.user.token}` }).send(kropp);

async function period(f: Fixtur): Promise<number | null> {
  const r = await act(f, 'get_crm_retention');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.result.retention_months as number | null;
}

/** En skrivåtgärd i en fixtur: 200 krävs, och resultatet ges tillbaka. */
async function ok(f: Fixtur, namn: string, kropp: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await act(f, namn, kropp);
  expect(r.status, `${namn}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body.result as Record<string, unknown>;
}

/** Periodformuläret på Relationer, postat genom den inloggade vyn. */
const logga = (f: Fixtur, falt: Record<string, string>) =>
  f.vy.post(`/app/c/${f.bolag}/relations/retention`).type('form').send(falt);

/** Gallra nu… på Relationer, postat genom den inloggade vyn. */
const gallraNu = (f: Fixtur, falt: Record<string, string> = {}) =>
  f.vy.post(`/app/c/${f.bolag}/relations/purge`).type('form').send(falt);

/** Godkännandet genom API:t, med den Bearer som anges (människans som standard). */
const godkann = (f: Fixtur, id: string, token = f.user.token) =>
  api.post(`/api/companies/${f.bolag}/approvals/${id}/approve`).set({ Authorization: `Bearer ${token}` }).send({});

async function vantandeGallringar(bolag: string): Promise<{ id: string; input: Record<string, unknown> }[]> {
  return withAdmin(async (c) => (await c.query<{ id: string; input: Record<string, unknown> }>(
    "SELECT id, input FROM action_approvals WHERE company_id = $1 AND action = 'purge_crm_data' AND status = 'pending' ORDER BY created_at, id",
    [bolag])).rows);
}

const hogstaAuditId = (bolag: string): Promise<string> => withAdmin(async (c) => (await c.query<{ m: string }>(
  'SELECT coalesce(max(id), 0)::text AS m FROM audit_log WHERE company_id = $1', [bolag])).rows[0]!.m);

const nyaAuditrader = (bolag: string, efterId: string) => withAdmin(async (c) => (await c.query<{ action: string; entity_id: string | null }>(
  'SELECT action, entity_id FROM audit_log WHERE company_id = $1 AND id > $2::bigint ORDER BY id', [bolag, efterId])).rows);

const finnsKontaktpunkt = (id: string): Promise<boolean> => withAdmin(async (c) =>
  (await c.query('SELECT 1 FROM crm.interactions WHERE id = $1', [id])).rowCount === 1);

const iTransaktion = <T>(f: Fixtur, fn: (c: PoolClient) => Promise<T>): Promise<T> =>
  withTenantTransaction(f.user.userId, f.bolag, fn);

/** Att göra genom den inloggade vyn. */
async function godkannandesida(f: Fixtur): Promise<string> {
  const res = await f.vy.get(`/app/c/${f.bolag}/approvals`);
  expect(res.status, res.text).toBe(200);
  return res.text;
}

/** Facit för brytdatumet, ur databasens datum med ett eget uttryck. */
const brytdatum = (manader: number): Promise<string> => withAdmin(async (c) => (await c.query<{ d: string }>(
  "SELECT to_char((current_date - make_interval(months => $1::int))::date, 'YYYY-MM-DD') AS d", [manader])).rows[0]!.d);

/** Organisation och kontaktpunkt med husets obligatoriska fält; ger id:t. */
async function organisation(f: Fixtur, namn: string): Promise<string> {
  return (await ok(f, 'upsert_crm_organization', { name: namn })).id as string;
}
async function kontaktpunkt(f: Fixtur, org: string, occurredAt: string, summary: string): Promise<string> {
  return (await ok(f, 'record_crm_interaction', {
    organization_id: org, occurred_at: occurredAt, channel: 'email', direction: 'outbound', summary, source_system: 'manual',
  })).id as string;
}
async function lofte(f: Fixtur, org: string, body: string, status: 'open' | 'done'): Promise<string> {
  const id = (await ok(f, 'record_crm_commitment', {
    organization_id: org, direction: 'we_owe', body, occurred_at: AR_2015, source_system: 'manual',
  })).id as string;
  if (status === 'done') await ok(f, 'set_crm_commitment_status', { commitment_id: id, status: 'done' });
  return id;
}

const TABELLER = ['interactions', 'commitments', 'organizations', 'people'] as const;
type Omfang = Record<typeof TABELLER[number], string[]>;

/** Bolagets kvarvarande id:n per tabell, sorterade. Med klient läses de inne i dess transaktion. */
async function kvarvarande(bolag: string, klient?: ClientBase): Promise<Omfang> {
  const las = async (c: ClientBase): Promise<Omfang> => {
    const kvar: Omfang = { interactions: [], commitments: [], organizations: [], people: [] };
    for (const t of TABELLER) {
      kvar[t] = (await c.query<{ id: string }>(`SELECT id::text AS id FROM crm.${t} WHERE company_id = $1`, [bolag]))
        .rows.map((r) => r.id).sort();
    }
    return kvar;
  };
  return klient ? las(klient) : withAdmin(las);
}

/**
 * Exakt mängd: tom lista bara när kvarvarande och facit är lika åt båda hållen.
 * En bredare radering ger «saknas», en smalare «överbliven».
 */
function bristerIOmfattning(kvar: Omfang, facit: Omfang): string[] {
  const brister: string[] = [];
  for (const t of TABELLER) {
    for (const id of facit[t]) if (!kvar[t].includes(id)) brister.push(`saknas ${t} ${id}`);
    for (const id of kvar[t]) if (!facit[t].includes(id)) brister.push(`överbliven ${t} ${id}`);
  }
  return brister.sort();
}

/** Vakten för den negativa kontrollen: sätts sist i N1. */
let negativKordes: boolean = false;

const forslagetsStatus = (id: string): Promise<string | undefined> => withAdmin(async (c) =>
  (await c.query<{ status: string }>('SELECT status FROM action_approvals WHERE id = $1', [id])).rows[0]?.status);

/** Gallra nu… i vyn; ger id:t på det enda nya väntande förslaget. */
async function lagGallring(f: Fixtur): Promise<string> {
  const fore = await vantandeGallringar(f.bolag);
  const res = await gallraNu(f);
  expect(res.status, res.text).toBe(302);
  expect(res.headers.location).toBe(`/app/c/${f.bolag}/approvals`);
  const nya = (await vantandeGallringar(f.bolag)).filter((p) => !fore.some((b) => b.id === p.id));
  expect(nya, 'exakt ett nytt väntande förslag').toHaveLength(1);
  return nya[0]!.id;
}

/** En ursprungsrad i `crm.field_provenance` (8.2); uuid-kolumnerna som text. */
type Pekarrad = {
  id: string; organization_id: string | null; interaction_id: string | null; commitment_id: string | null;
  field: string; source: string; source_system: string | null; source_ref: string | null;
};

/** Intaget som människa. Ett överhoppat intag är ett fixturfel, aldrig ett rött fall i koden. */
async function intag(f: Fixtur, events: Record<string, unknown>[]): Promise<void> {
  const r = await act(f, 'ingest_crm_events', { events });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.result.skipped, JSON.stringify(r.body)).toEqual([]);
}

/** Intagets svar bär inga id:n; organisationen slås upp på bolag och exakt namn. */
async function organisationsId(bolag: string, namn: string): Promise<string> {
  const rader = await withAdmin(async (c) => (await c.query<{ id: string }>(
    'SELECT id::text AS id FROM crm.organizations WHERE company_id = $1 AND name = $2', [bolag, namn])).rows);
  expect(rader, `${namn}: exakt en organisation`).toHaveLength(1);
  return rader[0]!.id;
}

/** Händelsen på bolag och par. Exakt en rad krävs, så anropet visar också att händelsen finns kvar. */
async function handelseId(
  bolag: string, tabell: 'interactions' | 'commitments', system: string, ref: string,
): Promise<string> {
  const rader = await withAdmin(async (c) => (await c.query<{ id: string }>(
    `SELECT id::text AS id FROM crm.${tabell} WHERE company_id = $1 AND source_system = $2 AND source_ref = $3`,
    [bolag, system, ref])).rows);
  expect(rader, `${tabell} ${system}/${ref}: exakt en rad`).toHaveLength(1);
  return rader[0]!.id;
}

const finnsLofte = (id: string): Promise<boolean> => withAdmin(async (c) =>
  (await c.query('SELECT 1 FROM crm.commitments WHERE id = $1', [id])).rowCount === 1);

/** Bolagets alla ursprungsrader, sorterade på id. Med klient läses de inne i dess transaktion. */
async function ursprungspekare(bolag: string, klient?: ClientBase): Promise<Pekarrad[]> {
  const las = async (c: ClientBase): Promise<Pekarrad[]> => (await c.query<Pekarrad>(
    `SELECT id::text AS id, organization_id::text AS organization_id, interaction_id::text AS interaction_id,
            commitment_id::text AS commitment_id, field, source, source_system, source_ref
     FROM crm.field_provenance WHERE company_id = $1 ORDER BY id`, [bolag])).rows;
  return klient ? las(klient) : withAdmin(las);
}

const PEKARFALT = ['source', 'source_system', 'source_ref'] as const;

/**
 * Exakt jämförelse rad för rad: tom lista bara när mängderna och varje rads
 * klassificering och par är lika. En pekare som överlever sin gallring och en
 * pekare som rensas fast källan står kvar ger båda «ändrad».
 */
function bristerIPekare(efter: Pekarrad[], facit: Pekarrad[]): string[] {
  const brister: string[] = [];
  for (const f of facit) {
    const e = efter.find((r) => r.id === f.id);
    if (!e) {
      brister.push(`saknas ${f.id}`);
      continue;
    }
    for (const falt of PEKARFALT) {
      if (e[falt] !== f[falt]) brister.push(`ändrad ${f.id} ${falt}: ${f[falt]} → ${e[falt]}`);
    }
  }
  for (const e of efter) if (!facit.some((f) => f.id === e.id)) brister.push(`överbliven ${e.id}`);
  return brister.sort();
}

/** Vakten för den negativa kontrollen i 8.2: sätts sist i RN. */
let pekarNegativKordes: boolean = false;

describe('periodformuläret (8.1)', () => {
  let F: Fixtur;
  const antalRetentionSet = (): Promise<number> => withAdmin(async (c) => (await c.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM crm.audit_log WHERE company_id = $1 AND action = 'crm.retention_set'", [F.bolag])).rows[0]!.n);

  beforeAll(async () => {
    F = await fixtur('gallr81f', 'Gallringsform AB');
  });

  it('F1 tomt fält ger perioden null och sidan säger Ingen period satt', async () => {
    const res = await logga(F, { retention_months: '' });
    expect(res.status, res.text).toBe(302);
    expect(await period(F)).toBeNull();
    const sida = await F.vy.get(`/app/c/${F.bolag}/relations`);
    expect(sida.status).toBe(200);
    expect(sida.text).toContain('Ingen period satt');
  });

  it('F2 84 sparas och sidan säger 84 månader (7 år)', async () => {
    const res = await logga(F, { retention_months: '84' });
    expect(res.status, res.text).toBe(302);
    expect(await period(F)).toBe(84);
    const sida = await F.vy.get(`/app/c/${F.bolag}/relations`);
    expect(sida.text).toContain('84 månader (7 år)');
    expect(sida.text).not.toContain('Ingen period satt');
  });

  it('F3 ett ogiltigt värde ger ett synligt fel och perioden står kvar', async () => {
    for (const varde of ['0', '-3', 'abc', '12.5']) {
      const fore = await antalRetentionSet();
      const res = await logga(F, { retention_months: varde });
      expect(res.status, `${varde}: ${res.text}`).toBe(302);
      expect(res.headers.location, varde).toContain('fel=');
      const sida = await F.vy.get(res.headers.location!);
      expect(sida.text, varde).toContain('class="notice"');
      expect(await period(F), varde).toBe(84);
      expect(await antalRetentionSet(), `${varde}: ingen ny auditrad crm.retention_set`).toBe(fore);
    }
  });
});

describe('gallra nu läser perioden ur policyn (8.1)', () => {
  let P: Fixtur;
  let I_100: string;
  let I_36: string;

  beforeAll(async () => {
    P = await fixtur('gallr81p', 'Gallringspost AB');
    const org = await organisation(P, 'Postbolaget AB');
    I_100 = await kontaktpunkt(P, org, AR_2015, 'Mycket gammalt.');
    I_36 = await kontaktpunkt(P, org, dagarSedan(1_095), 'Tre år gammalt.');
  });

  it('P1 utan period köas inget förslag och vyn visar felet', async () => {
    const relationer = await P.vy.get(`/app/c/${P.bolag}/relations`);
    expect(relationer.text, 'utan period är knappen avstängd').toMatch(/disabled[^>]*>Gallra nu/);
    const vantandeFore = await vantandeGallringar(P.bolag);
    const auditFore = await hogstaAuditId(P.bolag);

    const res = await gallraNu(P);
    expect(res.status, res.text).toBe(302);
    expect(res.headers.location?.startsWith(`/app/c/${P.bolag}/relations?fel=`), res.headers.location).toBe(true);
    const sida = await P.vy.get(res.headers.location!);
    expect(sida.text).toContain(INGEN_PERIOD);

    expect(await vantandeGallringar(P.bolag), 'inget nytt förslag').toEqual(vantandeFore);
    expect(await hogstaAuditId(P.bolag), 'ingen ny auditrad').toBe(auditFore);
  });

  it('P2 förslaget bär bolagets period, aldrig formulärets fält', async () => {
    expect((await logga(P, { retention_months: '84' })).status).toBe(302);
    const vantandeFore = await vantandeGallringar(P.bolag);
    const auditFore = await hogstaAuditId(P.bolag);

    const res = await gallraNu(P, { older_than_months: '12', retention_months: '12' });
    expect(res.status, res.text).toBe(302);
    expect(res.headers.location).toBe(`/app/c/${P.bolag}/approvals`);

    const nya = (await vantandeGallringar(P.bolag)).filter((p) => !vantandeFore.some((b) => b.id === p.id));
    expect(nya, 'exakt ett nytt väntande förslag').toHaveLength(1);
    expect(nya[0]!.input).toEqual({ older_than_months: 84 });
    expect(await nyaAuditrader(P.bolag, auditFore)).toEqual([{ action: 'action.approval_requested', entity_id: nya[0]!.id }]);
    expect(await period(P)).toBe(84);
  });

  it('P3 purge_crm_data är sensitive', () => {
    expect(getAction('purge_crm_data')?.sensitivity).toBe('sensitive');
  });

  it('B1 en kortad period efter förslaget raderar ändå bara enligt förslagets 84 månader', async () => {
    const id = await lagGallring(P);

    expect((await logga(P, { retention_months: '12' })).status).toBe(302);
    expect(await period(P)).toBe(12);

    const svar = await godkann(P, id);
    expect(svar.status, JSON.stringify(svar.body)).toBe(200);
    expect(svar.body.result.older_than_months).toBe(84);
    expect(svar.body.result.interactions_deleted).toBe(1);
    expect(await finnsKontaktpunkt(I_36), 'tre år gammal står kvar').toBe(true);
    expect(await finnsKontaktpunkt(I_100), 'den från 2015 är borta').toBe(false);
  });
});

describe('att göra-kortet för gallring (8.1)', () => {
  let K: Fixtur;
  let id: string;
  const base = () => `/app/c/${K.bolag}`;
  const kortetsMening = async () =>
    `2 kontaktpunkter och 1 stängda löften äldre än 84 månader (7 år) — före ${await brytdatum(84)}`;

  beforeAll(async () => {
    K = await fixtur('gallr81k', 'Gallringskort AB');
    expect((await logga(K, { retention_months: '84' })).status).toBe(302);
    const org = await organisation(K, 'Kortbolaget AB');
    await kontaktpunkt(K, org, AR_2015, 'Mycket gammalt.');
    await kontaktpunkt(K, org, AR_2016, 'Mycket gammalt.');
    await kontaktpunkt(K, org, dagarSedan(30), 'Kontaktpunkt.');
    await lofte(K, org, 'Stängt löfte.', 'done');
    await lofte(K, org, 'Öppet löfte.', 'open');
    id = await lagGallring(K);
  });

  it('K0 retentionPeriodText skriver perioden i månader och år', () => {
    expect(regler.retentionPeriodText(84)).toBe('84 månader (7 år)');
    expect(regler.retentionPeriodText(18)).toBe('18 månader (1 år 6 mån)');
    expect(regler.retentionPeriodText(12)).toBe('12 månader (1 år)');
    expect(regler.retentionPeriodText(6)).toBe('6 månader');
  });

  it('K1 kortet visar postens period, brytdatumet och antalen, och inget chip', async () => {
    const sida = await godkannandesida(K);
    expect(sida).toContain(await kortetsMening());
    expect(sida).toContain(KORT_KVAR);
    expect(sida).toContain(KORT_ANGRA);
    expect(sida).not.toContain('Perioden har ändrats');
  });

  it('K2 en kortad period ger chippet och båda perioderna, och Godkänn står kvar', async () => {
    expect((await logga(K, { retention_months: '12' })).status).toBe(302);
    const sida = await godkannandesida(K);
    expect(sida).toContain(CHIP_ANDRAD);
    expect(sida).toContain(VARNING_PERIOD(12, 84));
    expect(sida, 'kortet räknar fortfarande med postens 84 månader').toContain(await kortetsMening());
    expect(sida).toContain(`action="/app/c/${K.bolag}/approvals/${id}/approve"`);
  });

  it('K3 en avstängd period ger chippet och meningen om avstängd gallring', async () => {
    expect((await logga(K, { retention_months: '' })).status).toBe(302);
    const sida = await godkannandesida(K);
    expect(sida).toContain(CHIP_ANDRAD);
    expect(sida).toContain(VARNING_AV(84));
    expect(sida).toContain(`action="/app/c/${K.bolag}/approvals/${id}/approve"`);
  });

  it('K4 ett förslag utan period säger att det körs på bolagets period, utan chip', async () => {
    expect((await logga(K, { retention_months: '84' })).status).toBe(302);
    await iTransaktion(K, async (c) => {
      const utan = await summary.explainApproval(c, K.bolag, 'purge_crm_data', {}, base());
      expect(utan.why?.startsWith(KORT_UTAN_PERIOD), utan.why ?? 'why saknas').toBe(true);
      expect(utan.why).toBe(`${KORT_UTAN_PERIOD} ${KORT_VARFOR}`);
      expect(utan.change?.from).toContain('äldre än 84 månader (7 år)');
      expect(utan.warning).toBeUndefined();
      const med = await summary.explainApproval(c, K.bolag, 'purge_crm_data', { older_than_months: 84 }, base());
      expect(med.why).toBe(KORT_VARFOR);
      expect(med.why).not.toContain(KORT_UTAN_PERIOD);
      expect(med.warning).toBeUndefined();
    });
  });

  it('K5 kortmodellen bär varningen maskad i fältet varning', async () => {
    expect((await logga(K, { retention_months: '12' })).status).toBe(302);
    const ko = await api.get(`/api/companies/${K.bolag}/approvals?status=pending`).set({ Authorization: `Bearer ${K.user.token}` });
    expect(ko.status, JSON.stringify(ko.body)).toBe(200);
    const forslaget = (ko.body.approvals as { id: string; action: string; input: Record<string, unknown>; requested_actor: string }[])
      .find((a) => a.action === 'purge_crm_data');
    expect(forslaget?.id).toBe(id);
    const kort = await iTransaktion(K, (c) => summary.forslagskort(c, K.bolag, forslaget!,
      { title: 'Gallring', dependency: null, dependencyTitle: undefined, base: base() }));
    expect(kort.varning).toEqual({ chip: 'Perioden har ändrats', text: VARNING_PERIOD(12, 84) });
  });
});

describe('omfattningen genom hela stacken (8.1)', () => {
  let O: Fixtur;
  let G: Fixtur;
  let ORG: string;
  let PERSON: string;
  let I_GAMMAL: string;
  let I_FARSK: string;
  let C_STANGD: string;
  let C_OPPEN: string;
  let TE_GAMMAL: string;
  let TE_FARSK: string;
  let I_GRANNE: string;
  let agentToken: string;
  let forslagId: string;
  let svar: { status: number; body: { result?: Record<string, unknown>; error?: string } };
  let vantandeId: string;
  const facit = (): Omfang => ({
    interactions: [I_FARSK], commitments: [C_OPPEN], organizations: [ORG], people: [PERSON],
  });

  beforeAll(async () => {
    O = await fixtur('gallr81o', 'Gallringsomfang AB');
    const auth = { Authorization: `Bearer ${O.user.token}` };
    const { ar, idag } = await withAdmin(async (c) => (await c.query<{ ar: number; idag: string }>(
      'SELECT extract(year FROM current_date)::int AS ar, current_date::text AS idag')).rows[0]!);
    await createFiscalYear(O.bolag, auth, { label: String(ar), start_date: `${ar}-01-01`, end_date: `${ar}-12-31` });
    const kund = await api.post(`/api/companies/${O.bolag}/customers`).set(auth).send({ name: 'Omfångskunden AB' });
    expect(kund.status, JSON.stringify(kund.body)).toBe(201);
    const projekt = (await ok(O, 'create_project', { name: 'Omfångsprojektet', customer_id: kund.body.customer.id })).id as string;

    ORG = await organisation(O, 'Omfångsbolaget AB');
    PERSON = (await ok(O, 'upsert_crm_person', { name: 'Olle Omfång', email: 'olle@omfang.example', organization_id: ORG })).id as string;
    I_GAMMAL = await kontaktpunkt(O, ORG, AR_2015, 'Mycket gammalt.');
    I_FARSK = await kontaktpunkt(O, ORG, dagarSedan(400), 'Kontaktpunkt.');
    C_STANGD = await lofte(O, ORG, 'Stängt löfte.', 'done');
    C_OPPEN = await lofte(O, ORG, 'Öppet löfte.', 'open');

    const handelse = (ref: string, reasoning: string) => ({
      project_id: projekt, work_date: idag, minutes: 60, description: 'Arbete', source: 'kalender', source_ref: ref, reasoning,
    });
    await ok(O, 'propose_time_entries', { events: [
      handelse('calendar:g81-gammal', 'Gammal motivering.'), handelse('calendar:g81-farsk', 'Färsk motivering.'),
    ] });
    const tid = (await act(O, 'list_time_entries', {}));
    expect(tid.status, JSON.stringify(tid.body)).toBe(200);
    const rader = tid.body.result as { id: string; source_ref: string | null }[];
    TE_GAMMAL = rader.find((r) => r.source_ref === 'calendar:g81-gammal')!.id;
    TE_FARSK = rader.find((r) => r.source_ref === 'calendar:g81-farsk')!.id;
    await ok(O, 'approve_time_entries', { ids: [TE_GAMMAL, TE_FARSK], status: 'ignorerad', adjustment_reason: 'Ej kundarbete' });
    // updated_at sätts av en trigger vid varje UPDATE; åldern skrivs med triggern
    // avstängd ett ögonblick, som i tidsforslag.test.ts. Provet gäller villkoret.
    await withAdmin(async (c) => {
      await c.query('ALTER TABLE time_entries DISABLE TRIGGER time_entries_set_updated_at');
      await c.query("UPDATE time_entries SET updated_at = now() - interval '100 days' WHERE id = $1", [TE_GAMMAL]);
      await c.query('ALTER TABLE time_entries ENABLE TRIGGER time_entries_set_updated_at');
    });

    expect((await logga(O, { retention_months: '84' })).status).toBe(302);
    const token = await api.post(`/api/companies/${O.bolag}/agent-tokens`).set(auth).send({ name: 'Hermes' });
    expect(token.status, JSON.stringify(token.body)).toBe(201);
    agentToken = token.body.token as string;

    G = await fixtur('gallr81g', 'Grannbolaget Gallring AB');
    expect((await logga(G, { retention_months: '84' })).status).toBe(302);
    I_GRANNE = await kontaktpunkt(G, await organisation(G, 'Grannens kund AB'), AR_2015, 'Mycket gammalt.');

    forslagId = await lagGallring(O);
    const res = await godkann(O, forslagId);
    svar = { status: res.status, body: res.body as typeof svar.body };
  }, 120_000);

  it('O1 svaret räknar exakt en kontaktpunkt, ett stängt löfte och en motivering', () => {
    expect(svar.status, JSON.stringify(svar.body)).toBe(200);
    expect(svar.body.result?.interactions_deleted).toBe(1);
    expect(svar.body.result?.commitments_deleted).toBe(1);
    expect(svar.body.result?.time_entry_reasoning_cleared).toBe(1);
    expect(svar.body.result?.older_than_months).toBe(84);
  });

  it('O2 kvarvarande rader är exakt facit', async () => {
    expect(bristerIOmfattning(await kvarvarande(O.bolag), facit())).toEqual([]);
  });

  it('O3 motiveringen på den gamla ignorerade tidsposten nollställs, pekaren står kvar', async () => {
    const rader = await withAdmin(async (c) => (await c.query<{ id: string; reasoning: string | null; source_ref: string | null }>(
      'SELECT id, reasoning, source_ref FROM time_entries WHERE id = ANY($1::uuid[])', [[TE_GAMMAL, TE_FARSK]])).rows);
    const gammal = rader.find((r) => r.id === TE_GAMMAL);
    const farsk = rader.find((r) => r.id === TE_FARSK);
    expect(gammal?.reasoning).toBeNull();
    expect(gammal?.source_ref).toBe('calendar:g81-gammal');
    expect(farsk?.reasoning).toBe('Färsk motivering.');
  });

  it('O4 gallringen och godkännandet står i auditloggarna', async () => {
    const { purged, verkstallt } = await withAdmin(async (c) => ({
      purged: (await c.query<{ details: Record<string, unknown> }>(
        "SELECT details FROM crm.audit_log WHERE company_id = $1 AND action = 'crm.purged'", [O.bolag])).rows,
      verkstallt: (await c.query<{ entity_id: string }>(
        "SELECT entity_id FROM audit_log WHERE company_id = $1 AND action = 'action.approved_executed' AND entity_id = $2",
        [O.bolag, forslagId])).rows,
    }));
    expect(purged).toHaveLength(1);
    expect(purged[0]!.details).toMatchObject({ older_than_months: 84, interactions: 1, commitments: 1 });
    expect(verkstallt).toEqual([{ entity_id: forslagId }]);
  });

  it('N1 en bredare radering fäller jämförelsen och rullas tillbaka', async () => {
    let brister: string[] = [];
    try {
      await withTenantTransaction(O.user.userId, O.bolag, async (c) => {
        await purgeCrmData(c, O.bolag, O.user.userId, { older_than_months: 1 });
        brister = bristerIOmfattning(await kvarvarande(O.bolag, c), facit());
        throw new Error('återrulla N1');
      });
    } catch (err) {
      if (!(err instanceof Error && err.message === 'återrulla N1')) throw err;
    }
    expect(brister).toContain(`saknas interactions ${I_FARSK}`);
    expect(await finnsKontaktpunkt(I_FARSK), 'återrullningen lämnar den färska kvar').toBe(true);
    negativKordes = true;
  });

  it('NV den negativa kontrollen kördes till slut', () => {
    expect(negativKordes).toBe(true);
  });

  it('T1 grannbolagets gamla kontaktpunkt står kvar', async () => {
    const kvar = await withAdmin(async (c) => (await c.query(
      'SELECT 1 FROM crm.interactions WHERE id = $1 AND company_id = $2', [I_GRANNE, G.bolag])).rowCount);
    expect(kvar).toBe(1);
  });

  it('T2 grannens token kan inte godkänna vårt förslag', async () => {
    vantandeId = await lagGallring(O);
    const res = await godkann(O, vantandeId, G.user.token);
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(await forslagetsStatus(vantandeId)).toBe('pending');
  });

  it('A1 bolagets agent-token kan aldrig godkänna gallringen', async () => {
    const res = await godkann(O, vantandeId, agentToken);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.error).toBe('human_approval_required');
    expect(await forslagetsStatus(vantandeId)).toBe('pending');
  });

  it('A2 set_crm_retention är write utan människospärr', () => {
    const def = getAction('set_crm_retention');
    expect(def?.sensitivity).toBe('write');
    expect(def?.kravManniska).not.toBe(true);
  });
});

describe('pekarrensningen jämför paret (8.2)', () => {
  let R: Fixtur;
  let H: Fixtur;
  let ORG_MAIL: string;
  let ORG_KAL: string;
  let ORG_LOFTE: string;
  let ORG_STANGT: string;
  let ORG_FARSK: string;
  let ORG_ALDRIG: string;
  let ORG_GRANNE: string;
  let I_MAIL: string;
  let I_LOFTE: string;
  let C_LOFTE: string;
  let C_STANGT: string;
  let I_GRANNE: string;
  let FORE: Pekarrad[];
  let forslagId: string;
  let svar: { status: number; body: { result?: Record<string, unknown>; error?: string } };

  /** Intagshändelser med husets fält; webbplatsen ger organisationen en andra ursprungsrad. */
  const kontakt = (namn: string, webb: string, system: string, ref: string, tid: string, channel = 'email') => ({
    kind: 'interaction', organization: { name: namn, website: webb }, occurred_at: tid,
    source_system: system, source_ref: ref, channel, direction: 'inbound', summary: 'Kort kontakt.',
  });
  const atagande = (namn: string, webb: string, system: string, ref: string, tid: string, status: 'open' | 'done') => ({
    kind: 'commitment', organization: { name: namn, website: webb }, occurred_at: tid,
    source_system: system, source_ref: ref, commitment_direction: 'we_owe', body: 'Kort löfte.', status,
  });

  /** Ett bolags rader: de med bolagets id som mål (händelsernas egna rader har organization_id null). */
  const radernaFor = (rader: Pekarrad[], org: string): Pekarrad[] => rader.filter((r) => r.organization_id === org);
  const pekare = (r: Pekarrad) => ({ source: r.source, source_system: r.source_system, source_ref: r.source_ref });

  /**
   * Facit ur ögonblicksbilden före gallringen och fixturens id:n: de gallrade
   * händelsernas egna rader dör med kaskaden, Mailbolagets och Stängtbolagets
   * pekare nollställs med klassificeringen orörd, och allt annat står som före.
   */
  const pekarfacit = (): Pekarrad[] => FORE
    .filter((r) => r.interaction_id !== I_MAIL && r.interaction_id !== I_LOFTE && r.commitment_id !== C_STANGT)
    .map((r) => (r.organization_id === ORG_MAIL || r.organization_id === ORG_STANGT
      ? { ...r, source_system: null, source_ref: null }
      : r));

  beforeAll(async () => {
    R = await fixtur('gallr82r', 'Gallringspekare AB');
    expect((await logga(R, { retention_months: '84' })).status).toBe(302);

    await intag(R, [kontakt('Mailbolaget AB', 'https://mail.example', 'gmail', 'g82-x', AR_2015)]);
    ORG_MAIL = await organisationsId(R.bolag, 'Mailbolaget AB');
    I_MAIL = await handelseId(R.bolag, 'interactions', 'gmail', 'g82-x');

    await intag(R, [kontakt('Kalenderbolaget AB', 'https://kalender.example', 'calendar', 'g82-x', dagarSedan(30), 'meeting')]);
    ORG_KAL = await organisationsId(R.bolag, 'Kalenderbolaget AB');

    // Samma par i en kontaktpunkt och ett öppet löfte; den andra händelsen
    // träffar organisationen och skriver om dess ursprung med samma par.
    await intag(R, [
      kontakt('Löftesbolaget AB', 'https://lofte.example', 'gmail', 'g82-y', AR_2015),
      atagande('Löftesbolaget AB', 'https://lofte.example', 'gmail', 'g82-y', AR_2015, 'open'),
    ]);
    ORG_LOFTE = await organisationsId(R.bolag, 'Löftesbolaget AB');
    I_LOFTE = await handelseId(R.bolag, 'interactions', 'gmail', 'g82-y');
    C_LOFTE = await handelseId(R.bolag, 'commitments', 'gmail', 'g82-y');

    await intag(R, [atagande('Stängtbolaget AB', 'https://stangt.example', 'gmail', 'g82-z', AR_2015, 'done')]);
    ORG_STANGT = await organisationsId(R.bolag, 'Stängtbolaget AB');
    C_STANGT = await handelseId(R.bolag, 'commitments', 'gmail', 'g82-z');

    await intag(R, [kontakt('Färskbolaget AB', 'https://farsk.example', 'gmail', 'g82-farsk', dagarSedan(30))]);
    ORG_FARSK = await organisationsId(R.bolag, 'Färskbolaget AB');

    // Ingen åtgärd skriver en pekare utan att också skriva händelsen, så pekaren
    // till en källa som aldrig fanns i relationsdatan planteras med ägarrollen.
    // Planteringen rör bara fixturen, aldrig koden som prövas.
    ORG_ALDRIG = await organisation(R, 'Aldrigbolaget AB');
    const planterad = await withAdmin(async (c) => (await c.query(
      `UPDATE crm.field_provenance SET source_system = 'gmail', source_ref = 'g82-aldrig'
       WHERE company_id = $1 AND organization_id = $2 AND field = 'name'`, [R.bolag, ORG_ALDRIG])).rowCount);
    expect(planterad, 'Aldrigbolagets pekare är planterad').toBe(1);

    H = await fixtur('gallr82h', 'Grannbolaget Pekare AB');
    expect((await logga(H, { retention_months: '84' })).status).toBe(302);
    await intag(H, [kontakt('Grannmail AB', 'https://grannmail.example', 'gmail', 'g82-x', AR_2015)]);
    ORG_GRANNE = await organisationsId(H.bolag, 'Grannmail AB');
    I_GRANNE = await handelseId(H.bolag, 'interactions', 'gmail', 'g82-x');

    FORE = await ursprungspekare(R.bolag);
    for (const r of radernaFor(FORE, ORG_MAIL)) expect([r.source_system, r.source_ref], r.id).toEqual(['gmail', 'g82-x']);
    for (const r of radernaFor(FORE, ORG_STANGT)) expect([r.source_system, r.source_ref], r.id).toEqual(['gmail', 'g82-z']);
    expect(radernaFor(FORE, ORG_MAIL).length + radernaFor(FORE, ORG_STANGT).length,
      'Mailbolaget och Stängtbolaget bär tillsammans minst två pekare').toBeGreaterThanOrEqual(2);

    forslagId = await lagGallring(R);
    const res = await godkann(R, forslagId);
    svar = { status: res.status, body: res.body as typeof svar.body };
  }, 120_000);

  it('R1 en gallrad Gmail-händelse får pekaren nollställd fast kalendern bär samma nyckel', async () => {
    const mail = radernaFor(await ursprungspekare(R.bolag), ORG_MAIL);
    expect(mail.length, 'Mailbolagets rader').toBeGreaterThanOrEqual(1);
    for (const r of mail) expect(pekare(r), r.id).toEqual({ source: 'sync', source_system: null, source_ref: null });
    expect(await handelseId(R.bolag, 'interactions', 'calendar', 'g82-x'), 'kalenderhändelsen står kvar').toBeTruthy();
    expect(await finnsKontaktpunkt(I_MAIL), 'Gmail-händelsen gallrades').toBe(false);
  });

  it('R2 en pekare till en kvarvarande händelse med samma par står kvar', async () => {
    const efter = await ursprungspekare(R.bolag);
    const kalender = radernaFor(efter, ORG_KAL);
    expect(kalender.length, 'Kalenderbolagets rader').toBeGreaterThanOrEqual(1);
    for (const r of kalender) expect(pekare(r), r.id).toEqual({ source: 'sync', source_system: 'calendar', source_ref: 'g82-x' });

    const lofte = radernaFor(efter, ORG_LOFTE);
    expect(lofte.length, 'Löftesbolagets rader').toBeGreaterThanOrEqual(1);
    for (const r of lofte) expect([r.source_system, r.source_ref], r.id).toEqual(['gmail', 'g82-y']);
    expect(await handelseId(R.bolag, 'commitments', 'gmail', 'g82-y'), 'det öppna löftet står kvar').toBe(C_LOFTE);
    expect(await finnsKontaktpunkt(I_LOFTE), 'kontaktpunkten med samma par gallrades').toBe(false);
  });

  it('R3 en pekare till en källa som aldrig fanns eller till en färsk händelse står kvar', async () => {
    const efter = await ursprungspekare(R.bolag);
    const aldrig = radernaFor(efter, ORG_ALDRIG).filter((r) => r.field === 'name');
    expect(aldrig, 'Aldrigbolagets rad för name').toHaveLength(1);
    expect(pekare(aldrig[0]!)).toEqual({ source: 'human', source_system: 'gmail', source_ref: 'g82-aldrig' });

    const farsk = radernaFor(efter, ORG_FARSK);
    expect(farsk.length, 'Färskbolagets rader').toBeGreaterThanOrEqual(1);
    for (const r of farsk) expect([r.source_system, r.source_ref], r.id).toEqual(['gmail', 'g82-farsk']);
  });

  it('R4 pekaren till ett gallrat stängt löfte nollställs och klassificeringen står kvar', async () => {
    const stangt = radernaFor(await ursprungspekare(R.bolag), ORG_STANGT);
    expect(stangt.length, 'Stängtbolagets rader').toBeGreaterThanOrEqual(1);
    for (const r of stangt) expect(pekare(r), r.id).toEqual({ source: 'sync', source_system: null, source_ref: null });
    expect(await finnsLofte(C_STANGT), 'det stängda löftet gallrades').toBe(false);
  });

  it('R5 svaret och auditraden redovisar antalet rensade pekare', async () => {
    expect(svar.status, JSON.stringify(svar.body)).toBe(200);
    expect(svar.body.result?.interactions_deleted).toBe(2);
    expect(svar.body.result?.commitments_deleted).toBe(1);
    expect(svar.body.result?.older_than_months).toBe(84);
    // Facit ur fixturens tillstånd före gallringen: Mailbolagets och Stängtbolagets pekare.
    const rensade = FORE.filter((r) =>
      (r.organization_id === ORG_MAIL || r.organization_id === ORG_STANGT) && r.source_ref !== null).length;
    expect(svar.body.result?.source_refs_cleared).toBe(rensade);
    const purged = await withAdmin(async (c) => (await c.query<{ details: Record<string, unknown> }>(
      "SELECT details FROM crm.audit_log WHERE company_id = $1 AND action = 'crm.purged'", [R.bolag])).rows);
    expect(purged, 'exakt en auditrad crm.purged').toHaveLength(1);
    expect(purged[0]!.details.source_refs_cleared).toBe(rensade);
  });

  it('R6 bolagets ursprungsrader är exakt facit efter gallringen', async () => {
    expect(bristerIPekare(await ursprungspekare(R.bolag), pekarfacit())).toEqual([]);
  });

  it('RN en pekare som överlever sin gallring fäller jämförelsen och rullas tillbaka', async () => {
    const fore = await ursprungspekare(R.bolag);
    const mailrader = radernaFor(FORE, ORG_MAIL).map((r) => r.id);
    expect(mailrader.length, 'Mailbolagets rader').toBeGreaterThanOrEqual(1);
    let brister: string[] = [];
    try {
      await withTenantTransaction(R.user.userId, R.bolag, async (c) => {
        // Läget en jämförelse på enbart nyckeln lämnar: kalenderhändelsen bär g82-x.
        const aterstallda = await c.query(
          `UPDATE crm.field_provenance SET source_system = 'gmail', source_ref = 'g82-x'
           WHERE company_id = $1 AND organization_id = $2`, [R.bolag, ORG_MAIL]);
        expect(aterstallda.rowCount).toBe(mailrader.length);
        brister = bristerIPekare(await ursprungspekare(R.bolag, c), pekarfacit());
        throw new Error('återrulla RN');
      });
    } catch (err) {
      if (!(err instanceof Error && err.message === 'återrulla RN')) throw err;
    }
    for (const id of mailrader) {
      expect(brister.some((b) => b.startsWith(`ändrad ${id}`)), `${id}: ${JSON.stringify(brister)}`).toBe(true);
    }
    expect(await ursprungspekare(R.bolag), 'återrullningen lämnar tabellen som före RN').toEqual(fore);
    pekarNegativKordes = true;
  });

  it('RV den negativa kontrollen kördes till slut', () => {
    expect(pekarNegativKordes).toBe(true);
  });

  it('RT grannbolagets händelse och pekare med samma nyckel står kvar', async () => {
    expect(await handelseId(H.bolag, 'interactions', 'gmail', 'g82-x'), 'grannens kontaktpunkt står kvar').toBe(I_GRANNE);
    const granne = radernaFor(await ursprungspekare(H.bolag), ORG_GRANNE);
    expect(granne.length, 'Grannmails rader').toBeGreaterThanOrEqual(1);
    for (const r of granne) expect([r.source_system, r.source_ref], r.id).toEqual(['gmail', 'g82-x']);
  });
});
