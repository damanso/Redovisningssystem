// Story 8.1 (FR-8, B-17): regeln för avslutet, förprövningen före kön och vyerna
// där David ser registret.
//
// Fyra risker prövas här, i regelns, åtgärdens och vyns lager:
//
//   * **Ett avslut som låser historiken på ett ogodkänt register** innan Davids
//     regel för avslut med öppna leverabler finns (Story 8.2). Ett avslut går
//     aldrig att ta tillbaka; spärren går att ta bort.
//   * **En regel som skrivs om på flera ställen.** Förprövningen, verkställigheten,
//     Leveranserna och undantagsvyns post läser samma funktion och samma läsning,
//     och ingen annan kod jämför ett leverabelläge med `godkand` för avslutet.
//   * **En knapp som bara kan ge 409.** Leveranserna visar formuläret bara när
//     regeln släpper, och undantagsvyns post visar Ja bara när ett ja går att
//     verkställa (B-3).
//   * **En köpost som aldrig kan verkställas.** Ett förslag som regeln fäller
//     köas inte alls: annars hade det blivit ett mottaget ja som svepet tar om i
//     varje körning och som står som driftpost för alltid (B-2, NFR-3).
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { executeAction } from '../src/actions/execute.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { AVSLUTSREGEL_FELKOD, avslutsregel } from '../src/lib/avslutsregel.js';
import { createApproval } from '../src/services/approvals.js';
import { LEVERANSKONTRAKT_NVR001 } from './fixtures/leveranskontrakt-nvr-001.js';
import { importeraOchGodkann, provaMottagetFel } from './uppdragImportHelper.js';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const verkstallLogg = vi.spyOn(console, 'error');
afterAll(() => verkstallLogg.mockRestore());
const OKANT_ID = '00000000-0000-4000-8000-000000000000';

let user: TestUser;
let companyId = '';
let grannbolag = '';
let agentToken = '';
let ua: ReturnType<typeof supertest.agent>;

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const agentAuth = () => ({ Authorization: `Bearer ${agentToken}` });

type Svar = { status: number; body: Record<string, unknown> };

async function act(namn: string, kropp: Record<string, unknown>, headers = auth(), bolag = companyId): Promise<Svar> {
  return await api.post(`/api/companies/${bolag}/actions/${namn}`).set(headers).send(kropp) as unknown as Svar;
}

async function ok(namn: string, kropp: Record<string, unknown>, bolag = companyId): Promise<Record<string, unknown>> {
  const res = await act(namn, kropp, auth(), bolag);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

interface Uppdrag { projektId: string; avtalId: string }

/**
 * Ett uppdrag med ett avtal och leverabler i angivna lägen, inlagda som
 * ägarrollen (importen föder alltid `ej_paborjad`). Leverablerna har ingen
 * avtalsdel med sin kod, så deras namn är NULL i registrets regel.
 */
async function nyttUppdrag(namn: string, koder: Record<string, string>, bolag = companyId): Promise<Uppdrag> {
  const projektId = (await ok('create_project', { name: `Uppdrag ${namn}` }, bolag)).id as string;
  const avtalId = (await ok('skapa_uppdrag', {
    project_id: projektId, name: namn, signed_date: '2026-01-01',
  }, bolag)).contract_id as string;
  await withAdmin(async (c) => {
    for (const [kod, status] of Object.entries(koder)) {
      await c.query(
        `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [bolag, avtalId, kod, `§4.${kod}`, status],
      );
    }
  });
  return { projektId, avtalId };
}

/** Köposter och köningens auditrader för bolaget, räknade förbi applikationen. */
async function koraknare(bolag = companyId): Promise<{ koposter: number; auditrader: number }> {
  return withAdmin(async (c) => ({
    koposter: Number((await c.query<{ n: string }>(
      'SELECT count(*) AS n FROM action_approvals WHERE company_id = $1', [bolag],
    )).rows[0]!.n),
    auditrader: Number((await c.query<{ n: string }>(
      "SELECT count(*) AS n FROM audit_log WHERE company_id = $1 AND action = 'action.approval_requested'", [bolag],
    )).rows[0]!.n),
  }));
}

async function projektstatus(projectId: string): Promise<string> {
  return withAdmin(async (c) => (await c.query<{ status: string }>(
    'SELECT status FROM projects WHERE id = $1', [projectId],
  )).rows[0]!.status);
}

async function frystLista(contractId: string): Promise<string[] | null> {
  return withAdmin(async (c) => (await c.query<{ avslutat_med_oppna: string[] | null }>(
    'SELECT avslutat_med_oppna FROM contracts WHERE id = $1', [contractId],
  )).rows[0]!.avslutat_med_oppna);
}

beforeAll(async () => {
  user = await registerUser('avslutsregel');
  companyId = await createCompany(user.token, 'Locollabs AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  grannbolag = await createCompany(user.token, 'Grannbolaget AB');

  const tok = await api.post(`/api/companies/${companyId}/agent-tokens`).set(auth()).send({ name: 'Hermes' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentToken = tok.body.token;

  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: 'mycket-hemligt-losen-123' });
  expect([302, 303]).toContain(login.status);
});

/** Varje TypeScript-fil under server/src med sin text, nyckel = sökväg relativt src. */
function kallor(): Map<string, string> {
  return new Map(readdirSync(SRC, { recursive: true })
    .filter((p): p is string => typeof p === 'string' && p.endsWith('.ts'))
    .map((p) => [p.replaceAll('\\', '/'), readFileSync(`${SRC}/${p}`, 'utf8')]));
}

// ---------------------------------------------------------------------------
// AR: regeln är ren och står på ett ställe
// ---------------------------------------------------------------------------

describe('AR regeln (ren)', () => {
  it('AR a en tom lista och en lista med bara godkända släpper avslutet', () => {
    expect(avslutsregel([])).toEqual({ tillatet: true, oppna: [] });
    expect(avslutsregel([
      { kod: 'L1', status: 'godkand' },
      { kod: 'L2', status: 'godkand' },
    ])).toEqual({ tillatet: true, oppna: [] });
  });

  it('AR b varje annat läge ensamt fäller avslutet med regelns felkod', () => {
    for (const status of ['ej_paborjad', 'pagar', 'levererad', 'avvisad']) {
      const post = { kod: 'L1', status };
      expect(avslutsregel([post]), status).toEqual({
        tillatet: false, felkod: 'avslutsregel_obeslutad', oppna: [post],
      });
    }
  });

  it('AR c de öppna står i inmatningens ordning; okänt läge och versal räknas som öppna', () => {
    const a = { kod: 'L4', status: 'pagar' };
    const b = { kod: 'L1', status: 'godkand' };
    const c = { kod: 'L2', status: 'klar' };
    const d = { kod: 'L3', status: 'Godkand' };
    const e = { kod: 'L5', status: 'godkand' };
    const utfall = avslutsregel([a, b, c, d, e]);
    expect(utfall.tillatet).toBe(false);
    expect(utfall.oppna).toEqual([a, c, d]);
    // Posterna lämnas som de kom in, inte som kopior.
    expect(utfall.oppna[0]).toBe(a);
  });

  it('AR d källtexten har inga importer, och felkoden är konstanten', async () => {
    const text = await readFile(`${SRC}/lib/avslutsregel.ts`, 'utf8');
    expect(text.split('\n').filter((r) => r.startsWith('import'))).toEqual([]);
    expect(AVSLUTSREGEL_FELKOD).toBe('avslutsregel_obeslutad');
  });

  it('AR e felkodens sträng står i exakt en fil under server/src, regelns', () => {
    const traffar = [...kallor()]
      .filter(([, text]) => text.includes('avslutsregel_obeslutad'))
      .map(([fil]) => fil);
    expect(traffar).toEqual(['lib/avslutsregel.ts']);
  });
});

// ---------------------------------------------------------------------------
// FB: varje SQL-sats mot uppdrag_* i tjänstfilerna bär company_id
// (samma regel som Hermes prov flerbolag, regel 5)
// ---------------------------------------------------------------------------

/** Mallarna i en text som skriver till eller läser ur en uppdrag_*-tabell utan company_id. */
function mallarUtanBolag(text: string): string[] {
  return [...text.matchAll(/`([^`]*\buppdrag_\w+[^`]*)`/g)]
    .map((m) => m[1]!)
    .filter((mall) => /\b(from|into|update)\s+uppdrag_/i.test(mall) && !mall.includes('company_id'));
}

describe('FB tjänstfilerna bär company_id', () => {
  it('FB a varje mall mot uppdrag_* i services/uppdrag*.ts bär company_id, och en planterad mall utan fälls', () => {
    const filer = [...kallor()].filter(([fil]) => /^services\/uppdrag[^/]*\.ts$/.test(fil));
    expect(filer.length).toBeGreaterThan(10);
    const fynd = filer.flatMap(([fil, text]) => mallarUtanBolag(text).map((m) => `${fil}: ${m.slice(0, 80)}`));
    expect(fynd).toEqual([]);
    // Negativ kontroll: regeln fäller en mall som saknar bolaget.
    const planterad = 'const r = await client.query(`SELECT kod FROM uppdrag_leverabel WHERE contract_id = $1`, [id]);';
    expect(mallarUtanBolag(planterad)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// AV: regeln när förslaget läggs och när det verkställs
// ---------------------------------------------------------------------------

describe('AV regeln i åtgärden', () => {
  it('AV a en människas förslag med en öppen leverabel fälls med 409 före kön', async () => {
    const u = await nyttUppdrag('AV a', { L1: 'godkand', L2: 'pagar' });
    const fore = await koraknare();
    const res = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('avslutsregel_obeslutad');
    // Meddelandet (som vyn visar) nämner den öppna leverabeln och dess läge i ord.
    const fel = await executeAction({
      companyId, userId: user.userId, actor: 'human', actionName: 'avsluta_uppdrag', input: { project_id: u.projektId },
    }).then(() => null, (e: unknown) => e as { code: string; message: string });
    expect(fel?.code).toBe('avslutsregel_obeslutad');
    expect(fel?.message).toContain('L2');
    expect(fel?.message).toContain('pågår');
    expect(fel?.message).not.toContain('L1');
    expect(await koraknare()).toEqual(fore);
    expect(await projektstatus(u.projektId)).toBe('active');
    expect(await frystLista(u.avtalId)).toBeNull();
  });

  it('AV b agentens förslag fälls likadant, utan köpost', async () => {
    const u = await nyttUppdrag('AV b', { L1: 'godkand', L2: 'levererad' });
    const fore = await koraknare();
    const res = await act('avsluta_uppdrag', { project_id: u.projektId }, agentAuth());
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('avslutsregel_obeslutad');
    expect(await koraknare()).toEqual(fore);
    expect(await projektstatus(u.projektId)).toBe('active');
  });

  it('AV c alla godkända, och ett avtal utan leverabler: 202 och exakt en ny köpost per anrop', async () => {
    const fall: Array<Record<string, string>> = [{ L1: 'godkand', L2: 'godkand' }, {}];
    for (const koder of fall) {
      const u = await nyttUppdrag(`AV c ${Object.keys(koder).length}`, koder);
      const fore = await koraknare();
      const res = await act('avsluta_uppdrag', { project_id: u.projektId });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(res.body.status).toBe('pending_approval');
      expect(await koraknare()).toEqual({ koposter: fore.koposter + 1, auditrader: fore.auditrader + 1 });
      expect(await projektstatus(u.projektId)).toBe('active');
    }
  });

  it('AV d okänt uppdrag ger 404 och ett stängt uppdrag 409, båda utan köpost', async () => {
    const fore = await koraknare();
    const okant = await act('avsluta_uppdrag', { project_id: OKANT_ID });
    expect(okant.status, JSON.stringify(okant.body)).toBe(404);
    expect(okant.body.error).toBe('not_found');

    const u = await nyttUppdrag('AV d', { L1: 'godkand' });
    await ok('set_project_status', { project_id: u.projektId, status: 'closed' });
    const efterStangning = await koraknare();
    const stangt = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(stangt.status, JSON.stringify(stangt.body)).toBe(409);
    expect(stangt.body.error).toBe('uppdrag_redan_avslutat');
    expect(await koraknare()).toEqual(efterStangning);
    expect(efterStangning.koposter).toBe(fore.koposter);
  });

  it('AV e verkställigheten prövar regeln igen: en leverabel som blev öppen efter förslaget fäller jat', async () => {
    const u = await nyttUppdrag('AV e', { L1: 'godkand', L2: 'godkand' });
    const res = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const koad = (res.body.approval as { id: string }).id;
    const versionerFore = await withAdmin(async (c) => Number((await c.query<{ n: string }>(
      'SELECT count(*) AS n FROM uppdrag_registerkopia WHERE company_id = $1', [companyId],
    )).rows[0]!.n));

    await withAdmin((c) => c.query(
      "UPDATE uppdrag_leverabel SET status = 'avvisad' WHERE contract_id = $1 AND kod = 'L1'", [u.avtalId],
    ));

    const svar = await api.post(`/api/companies/${companyId}/approvals/${koad}/approve`).set(auth()).send({});
    await provaMottagetFel(svar, companyId, user, 'avslutsregel_obeslutad', verkstallLogg);
    expect(await projektstatus(u.projektId)).toBe('active');
    expect(await frystLista(u.avtalId)).toBeNull();
    expect(await withAdmin(async (c) => (await c.query(
      'SELECT id FROM uppdrag_beslut WHERE company_id = $1 AND approval_id = $2', [companyId, koad],
    )).rows)).toEqual([]);
    expect(await withAdmin(async (c) => Number((await c.query<{ n: string }>(
      'SELECT count(*) AS n FROM uppdrag_registerkopia WHERE company_id = $1', [companyId],
    )).rows[0]!.n))).toBe(versionerFore);
  });

  it('AV f grannbolagets uppdrag ger 404, och ingen köpost i något av bolagen', async () => {
    const granne = await nyttUppdrag('AV f', { L1: 'godkand' }, grannbolag);
    const fore = [await koraknare(), await koraknare(grannbolag)];
    const res = await act('avsluta_uppdrag', { project_id: granne.projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error).toBe('not_found');
    expect([await koraknare(), await koraknare(grannbolag)]).toEqual(fore);
    expect(await projektstatus(granne.projektId)).toBe('active');
  });
});

// ---------------------------------------------------------------------------
// VY: avslutsblocket på Leveranserna, där David ser registret
// ---------------------------------------------------------------------------

async function sida(path: string): Promise<string> {
  const res = await ua.get(path);
  expect(res.status, `${path} gav ${res.status}`).toBe(200);
  return res.text;
}

/** Sektionen `aria-labelledby="avslut-rubrik"` ur sidan, eller null. */
function avslutsblock(html: string): string | null {
  const i = html.indexOf('aria-labelledby="avslut-rubrik"');
  return i === -1 ? null : html.slice(i, html.indexOf('</section>', i));
}

const leveranserna = (projektId: string) => `/app/c/${companyId}/projects/${projektId}/leveranserna`;
const notis = (location: string | undefined): string =>
  decodeURIComponent(((location ?? '').split('fel=')[1] ?? '').replace(/\+/g, ' '));

describe('VY avslutet på Leveranserna', () => {
  let oppet: Uppdrag;
  let klart: Uppdrag;

  beforeAll(async () => {
    oppet = await nyttUppdrag('VY öppet', { L1: 'godkand', L2: 'pagar', L4: 'levererad' });
    klart = await nyttUppdrag('VY klart', { L1: 'godkand', L2: 'godkand' });
  });

  it('VY a öppna leverabler: blocket listar dem med läget i ord och har inget formulär', async () => {
    const html = await sida(leveranserna(oppet.projektId));
    const block = avslutsblock(html);
    expect(block).not.toBeNull();
    // Läget i ord, med brädans egen statusetikett.
    expect(block).toContain('>L2<');
    expect(block).toContain('Pågår');
    expect(block).toContain('>L4<');
    expect(block).toContain('Levererad');
    expect(block).not.toContain('>L1<');
    expect(block).not.toContain('Godkänd');
    expect(html).not.toContain('name="handling" value="avsluta"');
    expect(html).not.toContain('Föreslå avslut');
  });

  it('VY b alla godkända: ett formulär till Lägets rutt med den dolda handlingen och knappen', async () => {
    const block = avslutsblock(await sida(leveranserna(klart.projektId)))!;
    expect(block).not.toBeNull();
    const form = block.slice(block.indexOf('<form'), block.indexOf('</form>'));
    expect(form).toContain('method="post"');
    expect(form).toContain(`action="/app/c/${companyId}/projects/${klart.projektId}/laget"`);
    expect(form).toContain('<input type="hidden" name="handling" value="avsluta">');
    expect(form).toContain('Föreslå avslut');
    expect(form).toContain('class="btn btn--ghost btn--sm"');
    // Uppdragets id kommer ur adressen, aldrig ur ett formulärfält.
    expect(form).not.toContain(`value="${klart.projektId}"`);
  });

  it('VY c formuläret köar förslaget och leder till undantagsvyn, där posten står', async () => {
    const fore = await koraknare();
    const res = await ua.post(`/app/c/${companyId}/projects/${klart.projektId}/laget`).type('form').send({ handling: 'avsluta' });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`/app/c/${companyId}/uppdrag`);
    const nya = await withAdmin(async (c) => (await c.query<{ id: string; input: { project_id: string } }>(
      "SELECT id, input FROM action_approvals WHERE company_id = $1 AND action = 'avsluta_uppdrag' ORDER BY created_at DESC, id DESC",
      [companyId],
    )).rows);
    expect((await koraknare()).koposter).toBe(fore.koposter + 1);
    expect(nya[0]!.input.project_id).toBe(klart.projektId);
    const vyn = await sida(`/app/c/${companyId}/uppdrag`);
    const i = vyn.indexOf(`id="post-${nya[0]!.id}"`);
    expect(i).toBeGreaterThan(-1);
    expect(vyn.slice(i, vyn.indexOf('>', i))).toContain('data-postslag="avslut"');
  });

  it('VY d formuläret för ett uppdrag med öppna leverabler ger en notis på förstasidan och ingen köpost', async () => {
    const fore = await koraknare();
    const res = await ua.post(`/app/c/${companyId}/projects/${oppet.projektId}/laget`).type('form').send({ handling: 'avsluta' });
    expect(res.status).toBe(302);
    expect(res.headers.location?.startsWith(`/app/c/${companyId}/projects/${oppet.projektId}?fel=`)).toBe(true);
    expect(notis(res.headers.location)).toContain('Öppna nu');
    expect(await koraknare()).toEqual(fore);
  });

  it('VY e ett stängt uppdrag, ett avtal utan leverabler och ett uppdrag utan avtal', async () => {
    const stangt = await nyttUppdrag('VY stängt', { L1: 'godkand' });
    await ok('set_project_status', { project_id: stangt.projektId, status: 'closed' });
    const stangd = await sida(leveranserna(stangt.projektId));
    expect(avslutsblock(stangd)).toContain('Uppdraget är avslutat');
    expect(stangd).not.toContain('name="handling" value="avsluta"');

    const tomt = await nyttUppdrag('VY tomt', {});
    expect(await sida(leveranserna(tomt.projektId))).toContain('name="handling" value="avsluta"');

    const utanAvtal = (await ok('create_project', { name: 'VY utan avtal' })).id as string;
    const res = await ua.get(leveranserna(utanAvtal));
    expect(res.text).not.toContain('avslut-rubrik');
  });
});

// ---------------------------------------------------------------------------
// UV: undantagsvyns post avslut visar registret per leverabel
// ---------------------------------------------------------------------------

interface Avslutsfalt {
  genomforbart: boolean;
  leverabler: Array<{ contract_name: string; kod: string; namn: string | null; status: string; lage_ord: string }>;
}
interface Post { id: string; slag: string; val: { text: string }; forslag: { varde: { till: string } | null }; ja_registrerar: string; avslut?: Avslutsfalt }

async function post(id: string): Promise<Post | undefined> {
  return ((await ok('las_undantag', {})).poster as Post[]).find((p) => p.id === id);
}

/** Postens artikel i undantagsvyn. */
async function postkort(id: string): Promise<string> {
  const html = await sida(`/app/c/${companyId}/uppdrag`);
  const i = html.search(new RegExp(`<article[^>]*\\bid="post-${id}"`));
  expect(i, `posten ${id} saknas i vyn`).toBeGreaterThan(-1);
  return html.slice(i, html.indexOf('</article>', i));
}

/** Fältet «Registret» i ett postkort. */
const registerfalt = (kort: string): string => {
  const i = kort.indexOf('data-falt="register"');
  return i === -1 ? '' : kort.slice(i, kort.indexOf('</dd>', i));
};

describe('UV posten avslut', () => {
  let tvaAvtal: { projektId: string; avtal1: string; avtal2: string; kopost: string };
  let hinder: { uppdrag: Uppdrag; kopost: string };

  beforeAll(async () => {
    const u = await nyttUppdrag('UV första', { U1: 'godkand' });
    const avtal2 = (await ok('skapa_uppdrag', { project_id: u.projektId, name: 'Leveranskontrakt NVR-001', signed_date: '2026-09-03' })).contract_id as string;
    await importeraOchGodkann(companyId, auth(), { contract_id: avtal2, kontraktstext: LEVERANSKONTRAKT_NVR001 });
    await withAdmin((c) => c.query("UPDATE uppdrag_leverabel SET status = 'godkand' WHERE contract_id = $1", [avtal2]));
    const res = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    tvaAvtal = { projektId: u.projektId, avtal1: u.avtalId, avtal2, kopost: (res.body.approval as { id: string }).id };

    const h = await nyttUppdrag('UV hinder', { L1: 'godkand', L2: 'pagar' });
    hinder = { uppdrag: h, kopost: (await withTenantTransaction(user.userId, companyId, (c) =>
      createApproval(c, companyId, user.userId, 'human', 'avsluta_uppdrag', { project_id: h.projektId }))).id };
  });

  it('UV a två avtal, alla godkända: posten bär registret och är genomförbar; kortet visar fältet och Ja och Nej', async () => {
    const delar = await withAdmin(async (c) => (await c.query<{ code: string; name: string }>(
      'SELECT code, name FROM contract_parts WHERE contract_id = $1 ORDER BY valid_from, id', [tvaAvtal.avtal2],
    )).rows);
    const koder = await withAdmin(async (c) => (await c.query<{ kod: string }>(
      'SELECT kod FROM uppdrag_leverabel WHERE contract_id = $1 ORDER BY kod', [tvaAvtal.avtal2],
    )).rows.map((r) => r.kod));
    expect(koder).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
    const p = await post(tvaAvtal.kopost);
    expect(p?.avslut?.genomforbart).toBe(true);
    expect(p?.avslut?.leverabler).toEqual([
      { contract_name: 'UV första', kod: 'U1', namn: null, status: 'godkand', lage_ord: 'godkänd' },
      ...koder.map((kod) => ({ contract_name: 'Leveranskontrakt NVR-001', kod,
        namn: delar.find((d) => d.code === kod)!.name, status: 'godkand', lage_ord: 'godkänd' })),
    ]);
    const kort = await postkort(tvaAvtal.kopost);
    const falt = registerfalt(kort);
    expect(kort).toContain('Registret');
    for (const kod of ['U1', ...koder]) expect(falt).toContain(`>${kod}<`);
    expect(falt).toContain('UV första');
    expect(falt).toContain('Leveranskontrakt NVR-001');
    expect(kort).toContain('name="handling" value="ja"');
    expect(kort).toContain('name="handling" value="nej"');
  });

  it('UV b en äldre köpost med en öppen leverabel: inte genomförbar, registret visar läget, och bara nej', async () => {
    const p = await post(hinder.kopost);
    expect(p?.avslut?.genomforbart).toBe(false);
    expect(p?.val.text).toBe('Avslutet kan inte godkännas medan någon leverabel är öppen, eftersom avslut med öppna leverabler inte är infört än. Säg nej med skäl.');
    const kort = await postkort(hinder.kopost);
    const falt = registerfalt(kort);
    expect(falt).toContain('>L2<');
    expect(falt).toContain('pågår');
    expect(kort).toContain('name="handling" value="nej"');
    expect(kort).toContain(`name="approval_id" value="${hinder.kopost}"`);
    expect(kort).not.toContain('name="handling" value="ja"');
  });

  it('UV c nej med skäl på posten registreras, och uppdraget står kvar öppet', async () => {
    const res = await ua.post(`/app/c/${companyId}/uppdrag`).type('form')
      .send({ handling: 'nej', approval_id: hinder.kopost, skal: 'Leverabel L2 pågår fortfarande' });
    expect(res.status).toBe(302);
    const q = await withAdmin(async (c) => (await c.query<{ status: string }>(
      'SELECT status FROM action_approvals WHERE id = $1', [hinder.kopost],
    )).rows[0]!);
    expect(q.status).toBe('rejected');
    const beslut = await withAdmin(async (c) => (await c.query<{ utfall: string; skal: string }>(
      'SELECT utfall, skal FROM uppdrag_beslut WHERE approval_id = $1', [hinder.kopost],
    )).rows);
    expect(beslut).toEqual([{ utfall: 'nej', skal: 'Leverabel L2 pågår fortfarande' }]);
    expect(await projektstatus(hinder.uppdrag.projektId)).toBe('active');
  });

  it('UV d förslagets text och vad ett ja registrerar är ordagrant desamma som före berättelsen', async () => {
    const p = await post(tvaAvtal.kopost);
    expect(p?.forslag.varde?.till).toBe('Uppdraget avslutas. Alla leverabler är godkända.');
    expect(p?.ja_registrerar).toBe('Uppdraget stängs. Listan över öppna leverabler fryses, och historiken blir skrivskyddad. '
      + 'Beslutet sparas i uppdragets historik med förslaget och källorna.');
  });

  it('UV e importerna och den enda jämförelsen med godkand', async () => {
    const k = kallor();
    expect(k.get('services/uppdragAvslut.ts')).toMatch(/import \{[^}]*\bavslutsregel\b[^}]*\} from '\.\.\/lib\/avslutsregel\.js'/);
    expect(k.get('services/uppdragUndantag.ts')).toMatch(/import \{[^}]*\blasAvslutsunderlag\b[^}]*\} from '\.\/uppdragAvslut\.js'/);
    const routes = k.get('http/view/routes.ts')!;
    expect(routes).toMatch(/import \{[^}]*\blasAvslutsunderlag\b[^}]*\} from '\.\.\/\.\.\/services\/uppdragAvslut\.js'/);
    expect(routes).not.toMatch(/\bavslutaUppdrag\b/);
    expect(k.get('services/uppdragAvslut.ts')).not.toContain("'godkand'");
    expect(k.get('services/uppdragUndantag.ts')).not.toContain("'godkand'");
    expect(k.get('lib/avslutsregel.ts')).toContain("'godkand'");
  });
});
