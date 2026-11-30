// Story 8.1 (FR-8, B-17): avslutsregeln, prövad när förslaget läggs, när det
// verkställs och där David ser registret.
//
// Riskerna provet täcker, i de lager där de kan uppstå:
//
//   * **Ett avslut som låser historiken på ett ogodkänt register** innan Davids
//     regel för avslut med öppna leverabler finns (Story 8.2). Avslutet stänger
//     varje skrivning mot uppdraget för gott, så en spärr som saknas går inte att
//     rätta i efterhand.
//   * **En regel som skrivs om på flera ställen.** Förprövningen, verkställigheten,
//     Leveranserna och undantagsvyns post måste svara likadant; därför finns en
//     ren funktion och en läsning, och källtexten låses (AR e, UV e).
//   * **En knapp som bara kan ge 409** (B-3, project-context): Leveranserna visar
//     de öppna leverablerna i stället för ett formulär, och undantagsvyns post
//     visar bara nej med skäl när ett ja inte går att verkställa.
//   * **En köpost som aldrig kan verkställas.** Ett förslag som regeln fäller köas
//     aldrig (AV a–b), oavsett ingång och aktör.
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AVSLUTSREGEL_FELKOD, avslutsregel } from '../src/lib/avslutsregel.js';
import { executeAction } from '../src/actions/execute.js';
import { ConflictError } from '../src/lib/errors.js';
import { createApproval } from '../src/services/approvals.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { provaMottagetFel } from './uppdragImportHelper.js';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

/** Varje TypeScript-fil under server/src, rekursivt, som vy-kansliga-knappar läser dem. */
function kallfiler(): Map<string, string> {
  return new Map(readdirSync(SRC, { recursive: true })
    .filter((p): p is string => typeof p === 'string' && p.endsWith('.ts'))
    .map((p) => [p.replaceAll('\\', '/'), readFileSync(`${SRC}/${p}`, 'utf8')]));
}

const verkstallLogg = vi.spyOn(console, 'error');
afterAll(() => verkstallLogg.mockRestore());
const PASSWORD = 'mycket-hemligt-losen-123';
const OKANT_ID = '00000000-0000-4000-8000-000000000000';

let user: TestUser;
let companyId = '';
let agentToken = '';
let ua: ReturnType<typeof supertest.agent>;

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const agentAuth = () => ({ Authorization: `Bearer ${agentToken}` });
const co = (bolag = companyId) => `/api/companies/${bolag}`;

type Svar = { status: number; body: Record<string, unknown> };

async function act(namn: string, kropp: Record<string, unknown>, headers = auth(), bolag = companyId): Promise<Svar> {
  return await api.post(`${co(bolag)}/actions/${namn}`).set(headers).send(kropp) as unknown as Svar;
}

async function ok(namn: string, kropp: Record<string, unknown>, headers = auth(), bolag = companyId): Promise<Record<string, unknown>> {
  const res = await act(namn, kropp, headers, bolag);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

/** En känslig åtgärd köas: 202 och köpostens id. */
async function begar(namn: string, kropp: Record<string, unknown>, headers = auth()): Promise<string> {
  const res = await act(namn, kropp, headers);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(202);
  expect(res.body.status).toBe('pending_approval');
  return (res.body.approval as { id: string }).id;
}

async function godkann(id: string): Promise<Svar> {
  return await api.post(`${co()}/approvals/${id}/approve`).set(auth()).send({}) as unknown as Svar;
}

interface Uppdrag { projektId: string; avtalId: string }

/**
 * Ett uppdrag med ett avtal och leverabler i angivna lägen. Leverablerna läggs in
 * som ägarrollen, som `nyttUppdrag` i avslutsprovet: importen föder alltid
 * `ej_paborjad`, och vägen därifrån är inte den här berättelsens.
 */
async function nyttUppdrag(
  namn: string, koder: Record<string, string>, headers = auth(), bolag = companyId,
): Promise<Uppdrag> {
  const projektId = (await ok('create_project', { name: `Uppdrag ${namn}` }, headers, bolag)).id as string;
  const avtalId = await nyttAvtal(projektId, namn, koder, headers, bolag);
  return { projektId, avtalId };
}

/** Ett avtal till på samma projekt, genom `skapa_uppdrag`. */
async function nyttAvtal(
  projektId: string, namn: string, koder: Record<string, string>, headers = auth(), bolag = companyId,
): Promise<string> {
  const avtalId = (await ok('skapa_uppdrag', {
    project_id: projektId, name: namn, signed_date: '2026-01-01',
  }, headers, bolag)).contract_id as string;
  await withAdmin(async (c) => {
    for (const [kod, status] of Object.entries(koder)) {
      await c.query(
        `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [bolag, avtalId, kod, `§4.${kod}`, status],
      );
    }
  });
  return avtalId;
}

/** Köposter och auditraderna för köningen, för bolaget. */
async function korakning(bolag = companyId): Promise<{ koposter: number; begarda: number }> {
  return withAdmin(async (c) => (await c.query<{ koposter: number; begarda: number }>(
    `SELECT (SELECT count(*)::int FROM action_approvals WHERE company_id = $1) AS koposter,
            (SELECT count(*)::int FROM audit_log
              WHERE company_id = $1 AND action = 'action.approval_requested') AS begarda`,
    [bolag],
  )).rows[0]!);
}

async function projektlage(u: Uppdrag): Promise<{ status: string; avslutat_med_oppna: string[] | null }> {
  return withAdmin(async (c) => (await c.query<{ status: string; avslutat_med_oppna: string[] | null }>(
    `SELECT p.status, c.avslutat_med_oppna FROM projects p JOIN contracts c ON c.project_id = p.id
      WHERE p.id = $1 AND c.id = $2`,
    [u.projektId, u.avtalId],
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

// ---------------------------------------------------------------------------
// AR: regeln som ren funktion (kriterium 1)
// ---------------------------------------------------------------------------

describe('AR regeln (ren)', () => {
  it('AR a en tom lista och en lista med bara godkända släpper avslutet', () => {
    expect(avslutsregel([])).toEqual({ tillatet: true, oppna: [] });
    expect(avslutsregel([
      { kod: 'L1', status: 'godkand' },
      { kod: 'L2', status: 'godkand' },
    ])).toEqual({ tillatet: true, oppna: [] });
  });

  it('AR b varje annat känt läge ensamt fäller avslutet med regelns felkod', () => {
    for (const status of ['ej_paborjad', 'pagar', 'levererad', 'avvisad']) {
      const post = { kod: 'L1', status };
      expect(avslutsregel([post]), status).toEqual({
        tillatet: false, felkod: 'avslutsregel_obeslutad', oppna: [post],
      });
    }
  });

  it('AR c en blandad lista ger de öppna i inmatningens ordning; okänt läge och versal räknas som öppna', () => {
    const l4 = { kod: 'L4', status: 'pagar' };
    const l1 = { kod: 'L1', status: 'godkand' };
    const l3 = { kod: 'L3', status: 'klar' };
    const l2 = { kod: 'L2', status: 'Godkand' };
    const l5 = { kod: 'L5', status: 'godkand' };
    const utfall = avslutsregel([l4, l1, l3, l2, l5]);
    expect(utfall.tillatet).toBe(false);
    expect(utfall.oppna).toEqual([l4, l3, l2]);
    // Samma objekt, inte kopior: läsningen bär avtalet och namnet vidare.
    expect(utfall.oppna[0]).toBe(l4);
  });

  it('AR d regelns fil har inga importer och felkoden är konstanten', async () => {
    const text = await readFile(`${SRC}/lib/avslutsregel.ts`, 'utf8');
    expect(text.split('\n').filter((rad) => rad.startsWith('import'))).toEqual([]);
    expect(AVSLUTSREGEL_FELKOD).toBe('avslutsregel_obeslutad');
  });

  it('AR e felkodens sträng står i exakt en fil under server/src: regelns', () => {
    const traffar = [...kallfiler()]
      .filter(([, text]) => text.includes('avslutsregel_obeslutad'))
      .map(([fil]) => fil);
    expect(traffar).toEqual(['lib/avslutsregel.ts']);
  });
});

// ---------------------------------------------------------------------------
// FB: varje SQL-mall mot `uppdrag_*` i tjänstfilerna bär `company_id`
// (Hermes prov flerbolag, regel 5). Regressionsvakt för de nya satserna.
// ---------------------------------------------------------------------------

/** Mallarna mot en `uppdrag_*`-tabell som saknar `company_id`, med flerbolags regel 5. */
function mallarUtanCompanyId(text: string): string[] {
  return [...text.matchAll(/`([^`]*\buppdrag_\w+[^`]*)`/g)]
    .map((m) => m[1]!)
    .filter((sql) => /\b(from|into|update)\s+uppdrag_/i.test(sql) && !sql.includes('company_id'));
}

describe('FB tjänstfilerna bär company_id', () => {
  it('FB a ingen mall mot uppdrag_* i services/uppdrag*.ts saknar company_id, och en planterad fälls', () => {
    const filer = [...kallfiler()].filter(([fil]) => /^services\/uppdrag[^/]*\.ts$/.test(fil));
    expect(filer.length).toBeGreaterThan(10);
    const fynd = filer.flatMap(([fil, text]) => mallarUtanCompanyId(text).map((sql) => `${fil}: ${sql}`));
    expect(fynd).toEqual([]);

    // Negativ kontroll: regeln fäller en mall utan company_id och släpper samma mall med.
    const planterad = 'const r = await client.query(`SELECT kod FROM uppdrag_leverabel WHERE contract_id = $1`, [id]);';
    expect(mallarUtanCompanyId(planterad)).toHaveLength(1);
    expect(mallarUtanCompanyId(planterad.replace('WHERE', 'WHERE company_id = $2 AND'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// AV: regeln när förslaget läggs (provaForslag före kön) och när det verkställs
// ---------------------------------------------------------------------------

describe('AV regeln i åtgärden', () => {
  it('AV a människans förslag med en öppen leverabel fälls med 409 och lämnar ingen köpost', async () => {
    const u = await nyttUppdrag('AV a', { L1: 'godkand', L2: 'pagar' });
    const fore = await korakning();
    const res = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('avslutsregel_obeslutad');
    // REST bär bara koden (felets text stannar på servern, errorHandler); vyn
    // visar texten. Den läses här genom kärnan, samma väg som REST anropar.
    const fel = await executeAction({
      companyId, userId: user.userId, actor: 'human', actionName: 'avsluta_uppdrag',
      input: { project_id: u.projektId },
    }).then(() => null, (e: unknown) => e);
    expect(fel).toBeInstanceOf(ConflictError);
    expect((fel as ConflictError).code).toBe('avslutsregel_obeslutad');
    const text = (fel as ConflictError).message;
    expect(text).toContain('L2');
    expect(text).toContain('pågår');
    expect(text).not.toContain('L1');
    expect(await korakning()).toEqual(fore);
    expect(await projektlage(u)).toEqual({ status: 'active', avslutat_med_oppna: null });
  });

  it('AV b agentens förslag fälls likadant, utan köpost', async () => {
    const u = await nyttUppdrag('AV b', { L1: 'godkand', L2: 'levererad' });
    const fore = await korakning();
    const res = await act('avsluta_uppdrag', { project_id: u.projektId }, agentAuth());
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('avslutsregel_obeslutad');
    expect(await korakning()).toEqual(fore);
    expect(await projektlage(u)).toEqual({ status: 'active', avslutat_med_oppna: null });
  });

  it('AV c förprövningen släpper ett uppdrag med bara godkända och ett utan leverabler', async () => {
    const fall: Array<Record<string, string>> = [{ L1: 'godkand', L2: 'godkand' }, {}];
    for (const koder of fall) {
      const u = await nyttUppdrag(`AV c ${Object.keys(koder).length}`, koder);
      const fore = await korakning();
      await begar('avsluta_uppdrag', { project_id: u.projektId });
      const efter = await korakning();
      expect(efter.koposter - fore.koposter).toBe(1);
      expect(efter.begarda - fore.begarda).toBe(1);
    }
  });

  it('AV d ett okänt uppdrag ger 404 och ett stängt 409, båda utan köpost', async () => {
    const fore = await korakning();
    const okant = await act('avsluta_uppdrag', { project_id: OKANT_ID });
    expect(okant.status, JSON.stringify(okant.body)).toBe(404);
    expect(okant.body.error).toBe('not_found');

    const u = await nyttUppdrag('AV d', { L1: 'godkand' });
    await ok('set_project_status', { project_id: u.projektId, status: 'closed' });
    const stangt = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(stangt.status, JSON.stringify(stangt.body)).toBe(409);
    expect(stangt.body.error).toBe('uppdrag_redan_avslutat');
    expect(await korakning()).toEqual(fore);
  });

  it('AV e verkställigheten prövar regeln igen och stänger ingenting', async () => {
    const u = await nyttUppdrag('AV e', { L1: 'godkand', L2: 'godkand' });
    const versioner = async () => withAdmin(async (c) => (await c.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM uppdrag_registerkopia WHERE contract_id = $1', [u.avtalId],
    )).rows[0]!.n);
    const koad = await begar('avsluta_uppdrag', { project_id: u.projektId });
    const foreVersioner = await versioner();
    // Leverabeln blir öppen medan förslaget ligger i kön.
    await withAdmin((c) => c.query(
      "UPDATE uppdrag_leverabel SET status = 'avvisad' WHERE contract_id = $1 AND kod = 'L1'", [u.avtalId],
    ));
    const svar = await godkann(koad);
    await provaMottagetFel(svar, companyId, user, 'avslutsregel_obeslutad', verkstallLogg);
    expect(await projektlage(u)).toEqual({ status: 'active', avslutat_med_oppna: null });
    expect(await withAdmin(async (c) => (await c.query(
      'SELECT id FROM uppdrag_beslut WHERE company_id = $1 AND approval_id = $2', [companyId, koad],
    )).rows)).toEqual([]);
    expect(await versioner()).toBe(foreVersioner);
  });

  it('AV f grannbolagets uppdrag ger 404 och ingen köpost i något av bolagen', async () => {
    const granne = await registerUser('avslutsregel-granne');
    const grannbolag = await createCompany(granne.token, 'Grannen AB');
    const grannAuth = { Authorization: `Bearer ${granne.token}` };
    const u = await nyttUppdrag('AV f', { G1: 'godkand' }, grannAuth, grannbolag);
    const fore = { vart: await korakning(), granne: await korakning(grannbolag) };
    const res = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error).toBe('not_found');
    expect({ vart: await korakning(), granne: await korakning(grannbolag) }).toEqual(fore);
    expect(await withAdmin(async (c) => (await c.query<{ status: string }>(
      'SELECT status FROM projects WHERE id = $1', [u.projektId],
    )).rows[0]!.status)).toBe('active');
  });
});

// ---------------------------------------------------------------------------
// VY: avslutsblocket på Leveranserna och Lägets gren `handling=avsluta`
// ---------------------------------------------------------------------------

async function sida(path: string): Promise<string> {
  const res = await ua.get(path);
  expect(res.status, `${path} gav ${res.status}`).toBe(200);
  return res.text;
}

/** Sektionen som rubriken `id` märker, ur sidan; tom sträng när den saknas. */
function sektion(html: string, id: string): string {
  const start = html.indexOf(`aria-labelledby="${id}"`);
  return start === -1 ? '' : html.slice(start, html.indexOf('</section>', start));
}

const leveranserna = (projektId: string) => `/app/c/${companyId}/projects/${projektId}/leveranserna`;
const postaLaget = (projektId: string, kropp: Record<string, string>) =>
  ua.post(`/app/c/${companyId}/projects/${projektId}/laget`).type('form').send(kropp);

async function avslutsposter(projektId: string): Promise<string[]> {
  return withAdmin(async (c) => (await c.query<{ id: string }>(
    `SELECT id FROM action_approvals WHERE company_id = $1 AND action = 'avsluta_uppdrag' AND input->>'project_id' = $2
      ORDER BY created_at, id`,
    [companyId, projektId],
  )).rows.map((r) => r.id));
}

describe('VY avslutet på Leveranserna', () => {
  let oppet: Uppdrag;
  let klart: Uppdrag;

  beforeAll(async () => {
    oppet = await nyttUppdrag('VY öppet', { L1: 'godkand', L2: 'pagar', L4: 'levererad' });
    klart = await nyttUppdrag('VY klart', { L1: 'godkand', L2: 'godkand' });
  });

  it('VY a de öppna leverablerna står med läget i ord, och ingen avslutsknapp', async () => {
    const html = await sida(leveranserna(oppet.projektId));
    const block = sektion(html, 'avslut-rubrik');
    expect(block).not.toBe('');
    // Läget i ord med samma etikett som brädans kolumner (statusChip).
    expect(block).toContain('>L2<');
    expect(block).toContain('Pågår');
    expect(block).toContain('>L4<');
    expect(block).toContain('Levererad');
    expect(block).not.toContain('>L1<');
    expect(block).not.toContain('Godkänd');
    expect(html).not.toContain('name="handling" value="avsluta"');
    expect(html).not.toContain('Föreslå avslut');
  });

  it('VY b alla godkända ger ett formulär som föreslår avslutet genom Läget', async () => {
    const html = await sida(leveranserna(klart.projektId));
    const block = sektion(html, 'avslut-rubrik');
    const start = block.indexOf('<form');
    const formular = start === -1 ? '' : block.slice(start, block.indexOf('</form>', start));
    expect(formular).toContain('method="post"');
    expect(formular).toContain(`action="/app/c/${companyId}/projects/${klart.projektId}/laget"`);
    expect(formular).toContain('<input type="hidden" name="handling" value="avsluta">');
    expect(formular).toContain('Föreslå avslut');
    expect(formular).toContain('class="btn btn--ghost btn--sm"');
    // Uppdragets id kommer ur adressen, aldrig ur ett formulärfält.
    expect(formular).not.toContain(`value="${klart.projektId}"`);
  });

  it('VY c förslaget från Läget köas och leder till undantagsvyn, där posten står', async () => {
    const fore = await avslutsposter(klart.projektId);
    const res = await postaLaget(klart.projektId, { handling: 'avsluta' });
    expect(res.status, res.text.slice(0, 300)).toBe(302);
    expect(res.headers.location).toBe(`/app/c/${companyId}/uppdrag`);
    const efter = await avslutsposter(klart.projektId);
    expect(efter.length - fore.length).toBe(1);
    const ny = efter.find((id) => !fore.includes(id))!;
    expect(await sida(`/app/c/${companyId}/uppdrag`)).toContain(`id="post-${ny}" data-postslag="avslut"`);
  });

  it('VY d förslaget med öppna leverabler ger notisen på förstasidan och ingen köpost', async () => {
    const res = await postaLaget(oppet.projektId, { handling: 'avsluta' });
    expect(res.status, res.text.slice(0, 300)).toBe(302);
    const plats = String(res.headers.location);
    expect(plats.startsWith(`/app/c/${companyId}/projects/${oppet.projektId}?fel=`)).toBe(true);
    expect(decodeURIComponent(plats)).toContain('Öppna nu');
    expect(await avslutsposter(oppet.projektId)).toEqual([]);
  });

  it('VY e ett stängt uppdrag, ett avtal utan leverabler och ett uppdrag utan avtal', async () => {
    const stangt = await nyttUppdrag('VY stängt', { L1: 'godkand' });
    await ok('set_project_status', { project_id: stangt.projektId, status: 'closed' });
    const stangd = await sida(leveranserna(stangt.projektId));
    expect(sektion(stangd, 'avslut-rubrik')).toContain('Uppdraget är avslutat');
    expect(stangd).not.toContain('name="handling" value="avsluta"');

    const tomt = await nyttUppdrag('VY tomt register', {});
    expect(sektion(await sida(leveranserna(tomt.projektId)), 'avslut-rubrik'))
      .toContain('<input type="hidden" name="handling" value="avsluta">');

    const utanAvtal = (await ok('create_project', { name: 'Uppdrag VY utan avtal' })).id as string;
    expect(await sida(leveranserna(utanAvtal))).not.toContain('avslut-rubrik');
  });
});

// ---------------------------------------------------------------------------
// UV: undantagsvyns post `avslut` visar registret per leverabel
// ---------------------------------------------------------------------------

interface Avslutspost {
  id: string; slag: string;
  val: { text: string };
  forslag: { varde: { till: string } | null };
  ja_registrerar: string;
  avslut?: { genomforbart: boolean; leverabler: Array<Record<string, unknown>> };
}

async function postFor(id: string): Promise<Avslutspost> {
  const svar = await ok('las_undantag', {}) as { poster: Avslutspost[] };
  const post = svar.poster.find((p) => p.id === id);
  expect(post, `posten ${id}`).toBeDefined();
  return post!;
}

/** Postkortet för köposten, ur undantagsvyn. */
async function postkort(id: string): Promise<string> {
  const html = await sida(`/app/c/${companyId}/uppdrag`);
  const start = html.indexOf(`<article class="panel" id="post-${id}"`);
  expect(start, `postkortet ${id}`).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf('</article>', start));
}

/** Registrets fält i postkortet. */
function registerfalt(kort: string): string {
  const start = kort.indexOf('data-falt="register"');
  return start === -1 ? '' : kort.slice(start, kort.indexOf('</dd>', start));
}

describe('UV posten avslut', () => {
  let hinder: { u: Uppdrag; q: string };

  beforeAll(async () => {
    const u = await nyttUppdrag('UV hinder', { L1: 'godkand', L2: 'pagar' });
    // En äldre köpost: förslaget köades före regeln, av människan.
    const q = (await withTenantTransaction(user.userId, companyId, (c) =>
      createApproval(c, companyId, user.userId, 'human', 'avsluta_uppdrag', { project_id: u.projektId }))).id;
    hinder = { u, q };
  });

  it('UV a två avtal med bara godkända: registret per leverabel, och både Ja och Nej', async () => {
    const u = await nyttUppdrag('UV två avtal', { L1: 'godkand', L2: 'godkand' });
    await nyttAvtal(u.projektId, 'UV andra avtalet', { M1: 'godkand' });
    const q = await begar('avsluta_uppdrag', { project_id: u.projektId });
    const post = await postFor(q);
    expect(post.avslut?.genomforbart).toBe(true);
    expect(post.avslut?.leverabler).toEqual([
      { contract_name: 'UV två avtal', kod: 'L1', namn: null, status: 'godkand', lage_ord: 'godkänd' },
      { contract_name: 'UV två avtal', kod: 'L2', namn: null, status: 'godkand', lage_ord: 'godkänd' },
      { contract_name: 'UV andra avtalet', kod: 'M1', namn: null, status: 'godkand', lage_ord: 'godkänd' },
    ]);
    const kort = await postkort(q);
    expect(kort).toContain('Registret');
    const falt = registerfalt(kort);
    for (const text of ['>L1<', '>L2<', '>M1<', 'UV två avtal', 'UV andra avtalet']) expect(falt).toContain(text);
    expect(kort).toContain('name="handling" value="ja"');
    expect(kort).toContain('name="handling" value="nej"');
  });

  it('UV b en öppen leverabel: registret visar läget, valet säger varför, och bara Nej', async () => {
    const post = await postFor(hinder.q);
    expect(post.avslut?.genomforbart).toBe(false);
    expect(post.val.text).toBe('Avslutet kan inte godkännas medan någon leverabel är öppen, eftersom avslut med öppna leverabler inte är infört än. Säg nej med skäl.');
    const kort = await postkort(hinder.q);
    const falt = registerfalt(kort);
    expect(falt).toContain('>L2<');
    expect(falt).toContain('pågår');
    expect(kort).toContain(`<input type="hidden" name="handling" value="nej"><input type="hidden" name="approval_id" value="${hinder.q}">`);
    expect(kort).not.toContain('name="handling" value="ja"');
  });

  it('UV c nej med skäl registreras och projektet står kvar öppet', async () => {
    const res = await ua.post(`/app/c/${companyId}/uppdrag`).type('form')
      .send({ handling: 'nej', approval_id: hinder.q, skal: 'L2 pågår fortfarande' });
    expect(res.status, res.text.slice(0, 300)).toBe(302);
    const lage = await withAdmin(async (c) => ({
      kopost: (await c.query<{ status: string }>('SELECT status FROM action_approvals WHERE id = $1', [hinder.q])).rows[0]!.status,
      beslut: (await c.query<{ utfall: string; skal: string }>(
        'SELECT utfall, skal FROM uppdrag_beslut WHERE approval_id = $1', [hinder.q])).rows,
      projekt: (await c.query<{ status: string }>('SELECT status FROM projects WHERE id = $1', [hinder.u.projektId])).rows[0]!.status,
    }));
    expect(lage).toEqual({ kopost: 'rejected', beslut: [{ utfall: 'nej', skal: 'L2 pågår fortfarande' }], projekt: 'active' });
  });

  it('UV d förslagets text och vad ja registrerar är oförändrade för ett register med bara godkända', async () => {
    const u = await nyttUppdrag('UV d', { L1: 'godkand' });
    const post = await postFor(await begar('avsluta_uppdrag', { project_id: u.projektId }));
    expect(post.forslag.varde?.till).toBe('Uppdraget avslutas. Alla leverabler är godkända.');
    expect(post.ja_registrerar).toBe('Uppdraget stängs. Listan över öppna leverabler fryses, och historiken blir skrivskyddad. '
      + 'Beslutet sparas i uppdragets historik med förslaget och källorna.');
  });

  it('UV e importerna och den enda jämförelsen med godkand', async () => {
    const kallor = kallfiler();
    const avslut = kallor.get('services/uppdragAvslut.ts')!;
    const undantag = kallor.get('services/uppdragUndantag.ts')!;
    const routes = kallor.get('http/view/routes.ts')!;
    expect(avslut).toMatch(/import \{[^}]*\bavslutsregel\b[^}]*\} from '\.\.\/lib\/avslutsregel\.js'/);
    expect(undantag).toMatch(/import \{[^}]*\blasAvslutsunderlag\b[^}]*\} from '\.\/uppdragAvslut\.js'/);
    expect(routes).toMatch(/import \{[^}]*\blasAvslutsunderlag\b[^}]*\} from '\.\.\/\.\.\/services\/uppdragAvslut\.js'/);
    expect(routes).not.toContain('avslutaUppdrag');
    expect(avslut).not.toContain("'godkand'");
    expect(undantag).not.toContain("'godkand'");
    expect(kallor.get('lib/avslutsregel.ts')!).toContain("'godkand'");
  });
});
