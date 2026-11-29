// Uppdragsytan Story 8.1 (FR-8, B-17): avslutsregeln på ett enda ställe.
//
// Riskerna provet täcker, i de lager där de kan uppstå:
//
//   * **Ett avslut som låser historiken på ett ogodkänt register** innan Davids
//     regel för avslut med öppna leverabler finns (Story 8.2). Ett avslut går
//     inte att ta tillbaka: triggern fäller varje skrivning efter stängningen.
//   * **En regel som skrivs om på flera ställen.** Förprövningen, verkställigheten,
//     Leveranserna och undantagsvyns post läser samma rena funktion; ingen annan
//     kod jämför ett leverabelläge med godkänd för avslutet (AR e, UV e).
//   * **En knapp som bara kan ge 409.** Leveranserna ritar formuläret bara när
//     regeln släpper, och posten ritar Ja bara när avslutet går att verkställa.
//   * **En köpost som aldrig kan verkställas.** Förslaget prövas i kärnan före
//     kön, så ett fällt förslag lämnar ingen köpost och ingen auditrad.
import { readFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AVSLUTSREGEL_FELKOD, avslutsregel } from '../src/lib/avslutsregel.js';
import { executeAction } from '../src/actions/execute.js';
import { importeraOchGodkann, provaMottagetFel } from './uppdragImportHelper.js';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import { LEVERANSKONTRAKT_NVR001 } from './fixtures/leveranskontrakt-nvr-001.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { createApproval } from '../src/services/approvals.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const PASSWORD = 'mycket-hemligt-losen-123';
const OKANT_ID = '00000000-0000-4000-8000-000000000000';

const verkstallLogg = vi.spyOn(console, 'error');
afterAll(() => verkstallLogg.mockRestore());

let user: TestUser;
let companyId = '';
let agentToken = '';
let ua: ReturnType<typeof supertest.agent>;

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const agentAuth = () => ({ Authorization: `Bearer ${agentToken}` });
const co = () => `/api/companies/${companyId}`;

type Svar = { status: number; body: Record<string, unknown> };

async function act(namn: string, kropp: Record<string, unknown>, headers = auth()): Promise<Svar> {
  return await api.post(`${co()}/actions/${namn}`).set(headers).send(kropp) as unknown as Svar;
}

async function ok(namn: string, kropp: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await act(namn, kropp);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

async function begar(namn: string, kropp: Record<string, unknown>, headers = auth()): Promise<string> {
  const res = await act(namn, kropp, headers);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(202);
  expect(res.body.status).toBe('pending_approval');
  return (res.body.approval as { id: string }).id;
}

interface Uppdrag { projektId: string; avtalId: string }

/** Ett uppdrag med leverabler i angivna lägen, seedade som ägarrollen (som avslutsprovets `nyttUppdrag`). */
async function nyttUppdrag(namn: string, koder: Record<string, string>, projektId?: string): Promise<Uppdrag> {
  const projekt = projektId ?? (await ok('create_project', { name: `Uppdrag ${namn}` })).id as string;
  const avtalId = (await ok('skapa_uppdrag', {
    project_id: projekt, name: namn, signed_date: '2026-01-01',
  })).contract_id as string;
  await withAdmin(async (c) => {
    for (const [kod, status] of Object.entries(koder)) {
      await c.query(
        `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [companyId, avtalId, kod, `§4.${kod}`, status],
      );
    }
  });
  return { projektId: projekt, avtalId };
}

/** Sätter en leverabels läge förbi tjänstelagret — fixtur, aldrig en kodväg. */
async function sattStatus(contractId: string, kod: string, status: string): Promise<void> {
  await withAdmin((c) => c.query(
    'UPDATE uppdrag_leverabel SET status = $1 WHERE contract_id = $2 AND kod = $3',
    [status, contractId, kod],
  ));
}

/** Köposter och auditrader för köning i bolaget, räknade förbi applikationslagret. */
async function koraknare(bolag = companyId): Promise<{ koposter: number; begaranden: number }> {
  return withAdmin(async (c) => (await c.query<{ koposter: number; begaranden: number }>(
    `SELECT (SELECT count(*)::int FROM action_approvals WHERE company_id = $1) AS koposter,
            (SELECT count(*)::int FROM audit_log
              WHERE company_id = $1 AND action = 'action.approval_requested') AS begaranden`,
    [bolag],
  )).rows[0]!);
}

async function projektlage(projektId: string, avtalId: string): Promise<{ status: string; avslutat_med_oppna: string[] | null }> {
  return withAdmin(async (c) => (await c.query<{ status: string; avslutat_med_oppna: string[] | null }>(
    `SELECT p.status, c.avslutat_med_oppna FROM projects p JOIN contracts c ON c.project_id = p.id
      WHERE p.id = $1 AND c.id = $2`,
    [projektId, avtalId],
  )).rows[0]!);
}

beforeAll(async () => {
  user = await registerUser('avslutsregel');
  companyId = await createCompany(user.token, 'Avslutsregeln AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });

  const tok = await api.post(`${co()}/agent-tokens`).set(auth()).send({ name: 'Hermes' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentToken = tok.body.token;

  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303]).toContain(login.status);
});

/** Varje TypeScript-fil under server/src, med kommentarer, nycklad på relativ sökväg. */
function kallor(): Map<string, string> {
  return new Map(readdirSync(SRC, { recursive: true })
    .filter((p): p is string => typeof p === 'string' && p.endsWith('.ts'))
    .map((p) => [p.replaceAll('\\', '/'), readFileSync(`${SRC}/${p}`, 'utf8')]));
}

// ---------------------------------------------------------------------------
// AR: regeln som ren funktion (Task 1)
// ---------------------------------------------------------------------------

describe('AR regeln (ren)', () => {
  it('AR a en tom lista och en lista med bara godkända släpper avslutet', () => {
    expect(avslutsregel([])).toEqual({ tillatet: true, oppna: [] });
    expect(avslutsregel([
      { kod: 'L1', status: 'godkand' },
      { kod: 'L2', status: 'godkand' },
    ])).toEqual({ tillatet: true, oppna: [] });
  });

  it('AR b varje annat läge ensamt spärrar avslutet med regelns felkod', () => {
    for (const status of ['ej_paborjad', 'pagar', 'levererad', 'avvisad']) {
      const post = { kod: 'L9', status };
      expect(avslutsregel([post]), status).toEqual({
        tillatet: false, felkod: 'avslutsregel_obeslutad', oppna: [post],
      });
    }
  });

  it('AR c en blandad lista ger de öppna i inmatningens ordning, också okända lägen', () => {
    const l4 = { kod: 'L4', status: 'pagar' };
    const l1 = { kod: 'L1', status: 'godkand' };
    const l7 = { kod: 'L7', status: 'klar' };
    const l2 = { kod: 'L2', status: 'Godkand' };
    const l3 = { kod: 'L3', status: 'godkand' };
    const l5 = { kod: 'L5', status: 'levererad' };
    const utfall = avslutsregel([l4, l1, l7, l2, l3, l5]);
    expect(utfall.tillatet).toBe(false);
    expect(utfall.oppna).toEqual([l4, l7, l2, l5]);
    // Samma objekt, inte kopior: anroparen läser sina egna fält ur posterna.
    expect(utfall.oppna[0]).toBe(l4);
  });

  it('AR d regelns fil har inga importer och felkoden är konstanten', async () => {
    const text = await readFile(`${SRC}/lib/avslutsregel.ts`, 'utf8');
    expect(text.split('\n').filter((rad) => rad.startsWith('import'))).toEqual([]);
    expect(AVSLUTSREGEL_FELKOD).toBe('avslutsregel_obeslutad');
  });

  it('AR e felkodens sträng står i exakt en fil under server/src: regelns', () => {
    const traffar = [...kallor()].filter(([, text]) => text.includes('avslutsregel_obeslutad')).map(([p]) => p);
    expect(traffar).toEqual(['lib/avslutsregel.ts']);
  });
});

// ---------------------------------------------------------------------------
// AV: regeln när förslaget läggs och när det verkställs (Task 2)
// ---------------------------------------------------------------------------

describe('AV regeln i åtgärden', () => {
  it('AV a en människas förslag med en öppen leverabel fälls med 409 före kön och utan skrivning', async () => {
    const u = await nyttUppdrag('AV a', { L1: 'godkand', L2: 'pagar' });
    const fore = await koraknare();

    const res = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('avslutsregel_obeslutad');

    // Meddelandet stannar på servern i REST; kärnan bär det till vyn.
    const fel = await executeAction({
      companyId, userId: user.userId, actor: 'human', actionName: 'avsluta_uppdrag', input: { project_id: u.projektId },
    }).then(() => null, (e: unknown) => e as { code?: string; message?: string });
    expect(fel?.code).toBe('avslutsregel_obeslutad');
    expect(fel?.message).toContain('L2');
    expect(fel?.message).toContain('pågår');
    expect(fel?.message).not.toContain('L1');

    expect(await koraknare()).toEqual(fore);
    expect(await projektlage(u.projektId, u.avtalId)).toEqual({ status: 'active', avslutat_med_oppna: null });
  });

  it('AV b agentens förslag fälls likadant, utan köpost', async () => {
    const u = await nyttUppdrag('AV b', { L1: 'godkand', L2: 'levererad' });
    const fore = await koraknare();
    const res = await act('avsluta_uppdrag', { project_id: u.projektId }, agentAuth());
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('avslutsregel_obeslutad');
    expect(await koraknare()).toEqual(fore);
    expect(await projektlage(u.projektId, u.avtalId)).toEqual({ status: 'active', avslutat_med_oppna: null });
  });

  it('AV c ett tillåtet förslag köas med 202 och exakt en köpost per anrop', async () => {
    const godkanda = await nyttUppdrag('AV c godkända', { L1: 'godkand', L2: 'godkand' });
    const tomt = await nyttUppdrag('AV c utan leverabler', {});
    for (const u of [godkanda, tomt]) {
      const fore = await koraknare();
      const id = await begar('avsluta_uppdrag', { project_id: u.projektId });
      expect(await koraknare()).toEqual({ koposter: fore.koposter + 1, begaranden: fore.begaranden + 1 });
      const kopost = await withAdmin(async (c) => (await c.query<{ action: string; status: string; input: unknown }>(
        'SELECT action, status, input FROM action_approvals WHERE company_id = $1 AND id = $2', [companyId, id],
      )).rows[0]);
      expect(kopost).toEqual({ action: 'avsluta_uppdrag', status: 'pending', input: { project_id: u.projektId } });
      expect(await projektlage(u.projektId, u.avtalId)).toEqual({ status: 'active', avslutat_med_oppna: null });
    }
  });

  it('AV d ett okänt uppdrag ger 404 och ett stängt uppdrag 409, båda utan köpost', async () => {
    const fore = await koraknare();
    const okand = await act('avsluta_uppdrag', { project_id: OKANT_ID });
    expect(okand.status, JSON.stringify(okand.body)).toBe(404);
    expect(okand.body.error).toBe('not_found');

    const u = await nyttUppdrag('AV d stängt', { L1: 'godkand' });
    await ok('set_project_status', { project_id: u.projektId, status: 'closed' });
    const stangt = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(stangt.status, JSON.stringify(stangt.body)).toBe(409);
    expect(stangt.body.error).toBe('uppdrag_redan_avslutat');

    expect(await koraknare()).toEqual(fore);
    expect(await projektlage(u.projektId, u.avtalId)).toEqual({ status: 'closed', avslutat_med_oppna: null });
  });

  it('AV e verkställigheten prövar regeln igen när en leverabel blivit öppen efter förslaget', async () => {
    const u = await nyttUppdrag('AV e', { L1: 'godkand', L2: 'godkand' });
    const koad = await begar('avsluta_uppdrag', { project_id: u.projektId });
    await sattStatus(u.avtalId, 'L1', 'avvisad');
    const versioner = async (): Promise<number> => withAdmin(async (c) => (await c.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM uppdrag_registerkopia WHERE company_id = $1 AND contract_id = $2', [companyId, u.avtalId],
    )).rows[0]!.n);
    const versionerFore = await versioner();

    const svar = await api.post(`${co()}/approvals/${koad}/approve`).set(auth()).send({});
    await provaMottagetFel(svar as unknown as Svar, companyId, user, 'avslutsregel_obeslutad', verkstallLogg);

    expect(await projektlage(u.projektId, u.avtalId)).toEqual({ status: 'active', avslutat_med_oppna: null });
    expect(await withAdmin(async (c) => (await c.query(
      'SELECT id FROM uppdrag_beslut WHERE company_id = $1 AND approval_id = $2', [companyId, koad],
    )).rows)).toEqual([]);
    expect(await versioner()).toBe(versionerFore);
  });

  it('AV f grannbolagets uppdrag ger 404 och ingen köpost i något av bolagen', async () => {
    const granne = await registerUser('avslutsregel-granne');
    const grannbolag = await createCompany(granne.token, 'Grannen AB');
    const grannAuth = { Authorization: `Bearer ${granne.token}` };
    const projekt = await api.post(`/api/companies/${grannbolag}/actions/create_project`).set(grannAuth).send({ name: 'Grannens uppdrag' });
    expect(projekt.status, JSON.stringify(projekt.body)).toBe(200);
    const grannprojekt = (projekt.body.result as { id: string }).id;
    const avtal = await api.post(`/api/companies/${grannbolag}/actions/skapa_uppdrag`).set(grannAuth)
      .send({ project_id: grannprojekt, name: 'Grannavtalet', signed_date: '2026-01-01' });
    expect(avtal.status, JSON.stringify(avtal.body)).toBe(200);

    const vart = await koraknare();
    const deras = await koraknare(grannbolag);
    const res = await act('avsluta_uppdrag', { project_id: grannprojekt });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error).toBe('not_found');
    expect(await koraknare()).toEqual(vart);
    expect(await koraknare(grannbolag)).toEqual(deras);
  });
});

// ---------------------------------------------------------------------------
// FB: varje SQL-sats mot uppdrag_* i tjänstfilerna bär company_id
// (samma regel som Hermes prov flerbolag, regel 5)
// ---------------------------------------------------------------------------

describe('FB tjänstfilerna bär company_id', () => {
  const MALL = /`([^`]*\buppdrag_\w+[^`]*)`/g;
  const SATS = /\b(from|into|update)\s+uppdrag_/i;

  /** Mallar som skriver eller läser en uppdrag_-tabell utan company_id. */
  function utanBolag(text: string): string[] {
    return [...text.matchAll(MALL)].map((m) => m[1]!).filter((s) => SATS.test(s) && !s.includes('company_id'));
  }

  it('FB a varje mall med en sats mot uppdrag_* nämner company_id, och en planterad mall utan fälls', () => {
    const tjanster = [...kallor()].filter(([p]) => /^services\/uppdrag[^/]*\.ts$/.test(p));
    expect(tjanster.length).toBeGreaterThan(5);
    for (const [p, text] of tjanster) expect(utanBolag(text), p).toEqual([]);

    // Negativ kontroll: regeln fäller en sådan mall.
    expect(utanBolag('const x = `SELECT kod FROM uppdrag_leverabel WHERE contract_id = $1`;')).toHaveLength(1);
    expect(utanBolag('const x = `SELECT kod FROM uppdrag_leverabel WHERE company_id = $1`;')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// VY och UV: vyerna (Task 6)
// ---------------------------------------------------------------------------

async function sida(path: string): Promise<string> {
  const res = await ua.get(path);
  expect(res.status, `${path} gav ${res.status}`).toBe(200);
  return res.text;
}

/** Ett utsnitt från markören till nästa avslutande tagg, eller tom sträng. */
function utsnitt(text: string, markor: string, slut: string): string {
  const start = text.indexOf(markor);
  return start === -1 ? '' : text.slice(start, text.indexOf(slut, start));
}

const avslutsblock = (html: string): string => utsnitt(html, 'aria-labelledby="avslut-rubrik"', '</section>');
const leveranserna = (projektId: string): string => `/app/c/${companyId}/projects/${projektId}/leveranserna`;
const AVSLUTSFALT = 'name="handling" value="avsluta"';

async function antalAvslutsposter(projektId: string): Promise<number> {
  return withAdmin(async (c) => (await c.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM action_approvals
      WHERE company_id = $1 AND action = 'avsluta_uppdrag' AND input->>'project_id' = $2`,
    [companyId, projektId],
  )).rows[0]!.n);
}

describe('VY avslutet på Leveranserna', () => {
  let blockerat: Uppdrag;
  let tillatet: Uppdrag;

  beforeAll(async () => {
    blockerat = await nyttUppdrag('VY blockerat', { L1: 'godkand', L2: 'pagar', L4: 'levererad' });
    tillatet = await nyttUppdrag('VY tillåtet', { L1: 'godkand', L2: 'godkand' });
  });

  it('VY a med öppna leverabler listas de öppna med läget i ord, och inget formulär finns', async () => {
    const html = await sida(leveranserna(blockerat.projektId));
    const block = avslutsblock(html);
    expect(block).not.toBe('');
    expect(block).toContain('>L2<');
    expect(block).toContain('pågår');
    expect(block).toContain('>L4<');
    expect(block).toContain('levererad');
    expect(block).not.toContain('L1');
    expect(html).not.toContain(AVSLUTSFALT);
    expect(html).not.toContain('Föreslå avslut');
  });

  it('VY b när varje leverabel är godkänd finns formuläret till Läget utan uppdragets id i ett fält', async () => {
    const html = await sida(leveranserna(tillatet.projektId));
    const form = utsnitt(avslutsblock(html), '<form', '</form>');
    expect(form).toContain('method="post"');
    expect(form).toContain(`action="/app/c/${companyId}/projects/${tillatet.projektId}/laget"`);
    expect(form).toContain('type="hidden" name="handling" value="avsluta"');
    expect(form).toContain('Föreslå avslut');
    expect(form).not.toContain(`value="${tillatet.projektId}"`);
  });

  it('VY c formuläret köar förslaget och leder till undantagsvyn, där posten står', async () => {
    const fore = await antalAvslutsposter(tillatet.projektId);
    const res = await ua.post(`/app/c/${companyId}/projects/${tillatet.projektId}/laget`).type('form').send({ handling: 'avsluta' });
    expect(res.status, res.text.slice(0, 200)).toBe(302);
    expect(res.headers.location).toBe(`/app/c/${companyId}/uppdrag`);
    expect(await antalAvslutsposter(tillatet.projektId)).toBe(fore + 1);
    const vyn = await sida(`/app/c/${companyId}/uppdrag`);
    expect(vyn).toContain('data-postslag="avslut"');
  });

  it('VY d med öppna leverabler leder formuläret till förstasidan med notisen och köar ingenting', async () => {
    const fore = await antalAvslutsposter(blockerat.projektId);
    const res = await ua.post(`/app/c/${companyId}/projects/${blockerat.projektId}/laget`).type('form').send({ handling: 'avsluta' });
    expect(res.status, res.text.slice(0, 200)).toBe(302);
    const plats = new URL(res.headers.location as string, 'http://vy');
    expect(plats.pathname).toBe(`/app/c/${companyId}/projects/${blockerat.projektId}`);
    expect(plats.searchParams.get('fel')).toContain('Öppna nu');
    expect(await antalAvslutsposter(blockerat.projektId)).toBe(fore);
  });

  it('VY e stängt uppdrag, avtal utan leverabler och uppdrag utan avtal', async () => {
    const stangt = await nyttUppdrag('VY stängt', { L1: 'godkand' });
    await ok('set_project_status', { project_id: stangt.projektId, status: 'closed' });
    const stangtHtml = await sida(leveranserna(stangt.projektId));
    expect(avslutsblock(stangtHtml)).toContain('Uppdraget är avslutat');
    expect(stangtHtml).not.toContain(AVSLUTSFALT);

    const tomt = await nyttUppdrag('VY utan leverabler', {});
    expect(avslutsblock(await sida(leveranserna(tomt.projektId)))).toContain(AVSLUTSFALT);

    const utanAvtal = (await ok('create_project', { name: 'VY utan avtal' })).id as string;
    expect(await sida(leveranserna(utanAvtal))).not.toContain('avslut-rubrik');
  });
});

describe('UV posten avslut', () => {
  const postkort = (html: string, id: string): string => utsnitt(html, `id="post-${id}"`, '</article>');
  const registret = (kort: string): string => utsnitt(kort, 'data-falt="register"', '</dd>');
  interface Avslutspost {
    id: string; slag: string; val: { text: string }; ja_registrerar: string;
    forslag: { varde: { till: string } | null };
    avslut?: { genomforbart: boolean; leverabler: Array<Record<string, unknown>> };
  }
  async function post(id: string): Promise<Avslutspost> {
    const u = await ok('las_undantag', {}) as { poster: Avslutspost[] };
    const p = u.poster.find((x) => x.id === id);
    expect(p, `posten ${id}`).toBeDefined();
    return p!;
  }

  let genomforbar = '';
  let genomforbartUppdrag: Uppdrag;
  let avtalB = '';
  let hindrad = '';
  let hindratUppdrag: Uppdrag;

  beforeAll(async () => {
    // Två avtal på samma uppdrag: A med leveranskontraktets avtalsdelar (namnen
    // läses ur dem), B med leverabler utan avtalsdel (namnet saknas).
    genomforbartUppdrag = await nyttUppdrag('UV A', {});
    await importeraOchGodkann(companyId, auth(), { contract_id: genomforbartUppdrag.avtalId, kontraktstext: LEVERANSKONTRAKT_NVR001 });
    avtalB = (await nyttUppdrag('UV B', { L9: 'godkand' }, genomforbartUppdrag.projektId)).avtalId;
    await withAdmin((c) => c.query("UPDATE uppdrag_leverabel SET status = 'godkand' WHERE company_id = $1 AND contract_id = $2",
      [companyId, genomforbartUppdrag.avtalId]));
    genomforbar = await begar('avsluta_uppdrag', { project_id: genomforbartUppdrag.projektId });

    hindratUppdrag = await nyttUppdrag('UV hindrat', { L1: 'godkand', L2: 'pagar' });
    // En äldre köpost: köad av en människa innan regeln fanns.
    hindrad = (await withTenantTransaction(user.userId, companyId, (c) => createApproval(
      c, companyId, user.userId, 'human', 'avsluta_uppdrag', { project_id: hindratUppdrag.projektId },
    ))).id;
  });

  it('UV a en genomförbar post bär registret per leverabel, och kortet har Ja och Nej', async () => {
    const p = await post(genomforbar);
    const vantat = await withAdmin(async (c) => (await c.query<{ contract_name: string; kod: string; namn: string | null; status: string }>(
      `SELECT c.name AS contract_name, l.kod,
              (SELECT p.name FROM contract_parts p WHERE p.contract_id = l.contract_id AND p.code = l.kod
                ORDER BY p.valid_from LIMIT 1) AS namn, l.status
         FROM uppdrag_leverabel l JOIN contracts c ON c.id = l.contract_id
        WHERE c.project_id = $1 ORDER BY c.created_at, c.id, l.kod, l.id`,
      [genomforbartUppdrag.projektId],
    )).rows.map((r) => ({ ...r, namn: r.namn === r.kod ? null : r.namn, lage_ord: 'godkänd' })));
    expect(vantat.length).toBeGreaterThan(2);
    expect(vantat.some((r) => r.namn !== null)).toBe(true);
    expect(vantat.at(-1)).toMatchObject({ contract_name: 'UV B', kod: 'L9', namn: null });
    expect(p.avslut).toEqual({ genomforbart: true, leverabler: vantat });

    const kort = postkort(await sida(`/app/c/${companyId}/uppdrag`), genomforbar);
    const falt = registret(kort);
    expect(falt).not.toBe('');
    for (const r of vantat) {
      expect(falt).toContain(`>${r.kod}<`);
      if (r.namn !== null) expect(falt).toContain(r.namn);
    }
    expect(falt).toContain('UV A');
    expect(falt).toContain('UV B');
    expect(falt).toContain('godkänd');
    expect(kort).toContain('name="handling" value="ja"');
    expect(kort).toContain('name="handling" value="nej"');
  });

  it('UV b en äldre post med en öppen leverabel visar registret och bara nej med skäl', async () => {
    const p = await post(hindrad);
    expect(p.avslut?.genomforbart).toBe(false);
    expect(p.val.text).toBe('Avslutet kan inte godkännas medan någon leverabel är öppen, eftersom avslut med öppna leverabler inte är infört än. Säg nej med skäl.');
    const kort = postkort(await sida(`/app/c/${companyId}/uppdrag`), hindrad);
    const falt = registret(kort);
    expect(falt).toContain('>L2<');
    expect(falt).toContain('pågår');
    expect(kort).toContain('name="handling" value="nej"');
    expect(kort).not.toContain('name="handling" value="ja"');
  });

  it('UV c nej med skäl på den hindrade posten registreras och lämnar uppdraget öppet', async () => {
    const res = await ua.post(`/app/c/${companyId}/uppdrag`).type('form')
      .send({ handling: 'nej', approval_id: hindrad, skal: 'Leveransen L2 pågår fortfarande' });
    expect(res.status, res.text.slice(0, 200)).toBe(302);
    const lage = await withAdmin(async (c) => ({
      kopost: (await c.query<{ status: string }>('SELECT status FROM action_approvals WHERE id = $1', [hindrad])).rows[0]!.status,
      beslut: (await c.query<{ utfall: string; skal: string | null }>(
        'SELECT utfall, skal FROM uppdrag_beslut WHERE company_id = $1 AND approval_id = $2', [companyId, hindrad],
      )).rows,
      projekt: (await c.query<{ status: string }>('SELECT status FROM projects WHERE id = $1', [hindratUppdrag.projektId])).rows[0]!.status,
    }));
    expect(lage).toEqual({
      kopost: 'rejected', beslut: [{ utfall: 'nej', skal: 'Leveransen L2 pågår fortfarande' }], projekt: 'active',
    });
  });

  it('UV d förslagets text och det ett ja registrerar är oförändrade', async () => {
    const p = await post(genomforbar);
    expect(p.forslag.varde?.till).toBe('Uppdraget avslutas. Alla leverabler är godkända.');
    expect(p.ja_registrerar).toBe('Uppdraget stängs. Listan över öppna leverabler fryses, och historiken blir skrivskyddad. Beslutet sparas i uppdragets historik med förslaget och källorna.');
    expect(p.val.text).toBe('Godkänn avslutet, eller säg nej med skäl.');
  });

  it('UV e regeln har en enda jämförelse, och läsningen importeras där den används', () => {
    const k = kallor();
    expect(k.get('services/uppdragAvslut.ts')).toMatch(/import \{[^}]*\bavslutsregel\b[^}]*\} from '\.\.\/lib\/avslutsregel\.js'/);
    expect(k.get('services/uppdragUndantag.ts')).toMatch(/import \{[^}]*\blasAvslutsunderlag\b[^}]*\} from '\.\/uppdragAvslut\.js'/);
    expect(k.get('http/view/routes.ts')).toMatch(/import \{[^}]*\blasAvslutsunderlag\b[^}]*\} from '\.\.\/\.\.\/services\/uppdragAvslut\.js'/);
    expect(k.get('http/view/routes.ts')).not.toMatch(/\bavslutaUppdrag\b/);
    expect(k.get('services/uppdragAvslut.ts')).not.toContain("'godkand'");
    expect(k.get('services/uppdragUndantag.ts')).not.toContain("'godkand'");
    expect(k.get('lib/avslutsregel.ts')).toContain("'godkand'");
  });
});
