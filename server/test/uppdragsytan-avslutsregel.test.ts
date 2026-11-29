// Uppdragsytan Story 8.1 (FR-8, NFR-3, B-17): avslutsregeln på ett ställe.
//
// Fyra risker bär filen:
//
//   * **Ett avslut som låser historiken på ett ogodkänt register** innan Davids
//     regel för avslut med öppna leverabler finns (Story 8.2). Avslutet går inte
//     att ångra: 0068:s trigger stänger varje skrivning i samma ögonblick. Därför
//     fälls avslutet med regelns felkod tills regeln är beslutad och byggd.
//   * **En regel som skrivs om på flera ställen.** Förslaget, verkställigheten,
//     Leveranserna och undantagsvyns post läser samma funktion och samma läsning;
//     en andra jämförelse med `godkand` hade kunnat glida isär från den första.
//   * **En knapp som bara kan ge 409.** Vyn ritar avslutets formulär och Ja bara
//     när regeln släpper; annars står de öppna leverablerna och bara nej med skäl.
//   * **En köpost som aldrig kan verkställas.** Regeln prövas innan förslaget
//     köas (`provaForslag`), så att ett fällt förslag aldrig blir ett mottaget ja
//     som svepet tar om i varje körning.
//
// Lagren: den rena funktionen (AR), åtgärden genom REST med människa och agent
// mot riktig Postgres (AV), tjänstfilernas SQL (FB), Leveranserna och Lägets
// POST genom sessionen (VY) och undantagsvyns läsväg och postkort (UV).
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { executeAction } from '../src/actions/execute.js';
import { AVSLUTSREGEL_FELKOD, avslutsregel } from '../src/lib/avslutsregel.js';
import { importeraOchGodkann, provaMottagetFel } from './uppdragImportHelper.js';
import { LEVERANSKONTRAKT_NVR001 } from './fixtures/leveranskontrakt-nvr-001.js';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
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
let granne: TestUser;
let grannbolag = '';

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const agentAuth = () => ({ Authorization: `Bearer ${agentToken}` });
const grannAuth = () => ({ Authorization: `Bearer ${granne.token}` });

type Svar = { status: number; body: Record<string, unknown> };

async function act(
  namn: string, kropp: Record<string, unknown>, headers = auth(), bolag = companyId,
): Promise<Svar> {
  return await api.post(`/api/companies/${bolag}/actions/${namn}`).set(headers).send(kropp) as unknown as Svar;
}

async function ok(
  namn: string, kropp: Record<string, unknown>, headers = auth(), bolag = companyId,
): Promise<Record<string, unknown>> {
  const res = await act(namn, kropp, headers, bolag);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

/** Köar avslutet: 202 och exakt en köpost. */
async function koaAvslut(projektId: string, headers = auth()): Promise<string> {
  const res = await act('avsluta_uppdrag', { project_id: projektId }, headers);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  expect(res.body.status).toBe('pending_approval');
  return (res.body.approval as { id: string }).id;
}

interface Uppdrag { projektId: string; avtalId: string }

/** Ett uppdrag med ett avtal och leverabler i angivna lägen, inlagda som ägarrollen. */
async function nyttUppdrag(
  namn: string, koder: Record<string, string>, headers = auth(), bolag = companyId,
): Promise<Uppdrag> {
  const projektId = (await ok('create_project', { name: `Uppdrag ${namn}` }, headers, bolag)).id as string;
  const avtalId = await nyttAvtal(projektId, namn, koder, headers, bolag);
  return { projektId, avtalId };
}

/** Ett avtal till på ett projekt, med leverabler i angivna lägen. */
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

/** Köposter och köningens auditrader för bolaget, rakt ur tabellerna. */
async function koraknare(bolag = companyId): Promise<{ koposter: number; audit: number }> {
  return withAdmin(async (c) => (await c.query<{ koposter: number; audit: number }>(
    `SELECT (SELECT count(*)::int FROM action_approvals WHERE company_id = $1) AS koposter,
            (SELECT count(*)::int FROM audit_log
              WHERE company_id = $1 AND action = 'action.approval_requested') AS audit`,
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
  companyId = await createCompany(user.token, 'Locollabs AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  const tok = await api.post(`/api/companies/${companyId}/agent-tokens`).set(auth()).send({ name: 'Hermes' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentToken = tok.body.token;

  granne = await registerUser('avslutsregel-granne');
  grannbolag = await createCompany(granne.token, 'Grannbolaget AB');
  await createFiscalYear(grannbolag, grannAuth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });

  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303]).toContain(login.status);
}, 120_000);

/** Varje TypeScript-fil under `server/src`, med sökvägen relativ till katalogen. */
function kallfiler(): Map<string, string> {
  return new Map(readdirSync(SRC, { recursive: true })
    .filter((p): p is string => typeof p === 'string' && p.endsWith('.ts'))
    .map((p) => [p.replaceAll('\\', '/'), readFileSync(`${SRC}/${p}`, 'utf8')]));
}

// ---------------------------------------------------------------------------
// AR: regeln är ren
// ---------------------------------------------------------------------------

describe('AR regeln (ren)', () => {
  it('AR a en tom lista och en lista med bara godkända släpper avslutet', () => {
    expect(avslutsregel([])).toEqual({ tillatet: true, oppna: [] });
    expect(avslutsregel([{ kod: 'L1', status: 'godkand' }, { kod: 'L2', status: 'godkand' }]))
      .toEqual({ tillatet: true, oppna: [] });
  });

  it('AR b varje öppet läge ensamt fäller avslutet med regelns felkod', () => {
    for (const status of ['ej_paborjad', 'pagar', 'levererad', 'avvisad']) {
      const post = { kod: 'L1', status };
      expect(avslutsregel([post]), status).toEqual({
        tillatet: false, felkod: 'avslutsregel_obeslutad', oppna: [post],
      });
    }
  });

  it('AR c de öppna i inmatningens ordning; okänt läge och versal räknas som öppna', () => {
    const lista = [
      { kod: 'L4', status: 'pagar' },
      { kod: 'L1', status: 'godkand' },
      { kod: 'L2', status: 'klar' },
      { kod: 'L3', status: 'Godkand' },
      { kod: 'L5', status: 'godkand' },
      { kod: 'L0', status: 'levererad' },
    ];
    const utfall = avslutsregel(lista);
    expect(utfall.tillatet).toBe(false);
    expect(utfall.oppna.map((p) => p.kod)).toEqual(['L4', 'L2', 'L3', 'L0']);
    expect(utfall.oppna.some((p) => p.status === 'godkand')).toBe(false);
  });

  it('AR d regelns fil har inga importer, och felkoden är konstanten', async () => {
    const kalla = await readFile(`${SRC}/lib/avslutsregel.ts`, 'utf8');
    expect(kalla.split('\n').filter((rad) => rad.startsWith('import'))).toEqual([]);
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
// AV: regeln när förslaget läggs och när det verkställs
// ---------------------------------------------------------------------------

describe('AV regeln i åtgärden', () => {
  it('AV a människans förslag med en öppen leverabel fälls med 409 utan köpost och auditrad', async () => {
    const u = await nyttUppdrag('AV a', { L1: 'godkand', L2: 'pagar' });
    const fore = await koraknare();
    const res = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('avslutsregel_obeslutad');
    // Felhanteraren skickar aldrig felets text; vyn får den genom executeAction, som runViewAction.
    const e = await executeAction({
      companyId, userId: user.userId, actor: 'human', actionName: 'avsluta_uppdrag', input: { project_id: u.projektId },
    }).then(() => null, (err: unknown) => err as { code?: string; message: string });
    expect(e?.code).toBe('avslutsregel_obeslutad');
    expect(e?.message).toContain('L2 (pågår)');
    expect(e?.message).not.toContain('L1');
    expect(await koraknare()).toEqual(fore);
    expect(await projektlage(u)).toEqual({ status: 'active', avslutat_med_oppna: null });
  });

  it('AV b agentens förslag fälls på samma sätt', async () => {
    const u = await nyttUppdrag('AV b', { L1: 'levererad' });
    const fore = await koraknare();
    const res = await act('avsluta_uppdrag', { project_id: u.projektId }, agentAuth());
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('avslutsregel_obeslutad');
    expect(await koraknare()).toEqual(fore);
    expect(await projektlage(u)).toEqual({ status: 'active', avslutat_med_oppna: null });
  });

  it('AV c alla godkända, och ett avtal utan leverabler, köas med 202 och en köpost per anrop', async () => {
    const godkanda = await nyttUppdrag('AV c', { L1: 'godkand', L2: 'godkand' });
    const tomt = await nyttUppdrag('AV c tomt', {});
    for (const u of [godkanda, tomt]) {
      const fore = await koraknare();
      const id = await koaAvslut(u.projektId);
      const efter = await koraknare();
      expect(efter.koposter).toBe(fore.koposter + 1);
      const rad = await withAdmin(async (c) => (await c.query(
        'SELECT action, status, input FROM action_approvals WHERE company_id = $1 AND id = $2', [companyId, id],
      )).rows[0]);
      expect(rad).toEqual({ action: 'avsluta_uppdrag', status: 'pending', input: { project_id: u.projektId } });
      expect(await projektlage(u)).toEqual({ status: 'active', avslutat_med_oppna: null });
    }
  });

  it('AV d okänt uppdrag ger 404 och ett stängt uppdrag 409, båda utan köpost', async () => {
    const fore = await koraknare();
    const okant = await act('avsluta_uppdrag', { project_id: OKANT_ID });
    expect(okant.status, JSON.stringify(okant.body)).toBe(404);
    expect(okant.body.error).toBe('not_found');

    const u = await nyttUppdrag('AV d', { L1: 'godkand' });
    await ok('set_project_status', { project_id: u.projektId, status: 'closed' });
    const stangt = await act('avsluta_uppdrag', { project_id: u.projektId });
    expect(stangt.status, JSON.stringify(stangt.body)).toBe(409);
    expect(stangt.body.error).toBe('uppdrag_redan_avslutat');
    expect(await koraknare()).toEqual(fore);
  });

  it('AV e verkställigheten prövar regeln igen och stänger ingenting', async () => {
    const u = await nyttUppdrag('AV e', { L1: 'godkand', L2: 'godkand' });
    const id = await koaAvslut(u.projektId);
    await withAdmin((c) => c.query(
      "UPDATE uppdrag_leverabel SET status = 'avvisad' WHERE contract_id = $1 AND kod = 'L1'", [u.avtalId],
    ));
    const versioner = async () => withAdmin(async (c) => (await c.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM uppdrag_registerkopia WHERE contract_id = $1', [u.avtalId],
    )).rows[0]!.n);
    const foreVersioner = await versioner();
    const svar = await api.post(`/api/companies/${companyId}/approvals/${id}/approve`).set(auth()).send({});
    await provaMottagetFel(svar, companyId, user, 'avslutsregel_obeslutad', verkstallLogg);
    expect(await projektlage(u)).toEqual({ status: 'active', avslutat_med_oppna: null });
    expect(await withAdmin(async (c) => (await c.query(
      'SELECT id FROM uppdrag_beslut WHERE company_id = $1 AND approval_id = $2', [companyId, id],
    )).rows)).toEqual([]);
    expect(await versioner()).toBe(foreVersioner);
  });

  it('AV f grannbolagets uppdrag ger 404 och ingen köpost i något av bolagen', async () => {
    const grannens = await nyttUppdrag('AV f', { G1: 'godkand' }, grannAuth(), grannbolag);
    const fore = { egna: await koraknare(), grannens: await koraknare(grannbolag) };
    const res = await act('avsluta_uppdrag', { project_id: grannens.projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error).toBe('not_found');
    expect({ egna: await koraknare(), grannens: await koraknare(grannbolag) }).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// FB: varje SQL-mall mot uppdrag_* i tjänstfilerna bär company_id
// (samma regel som `tjanstfiler_utan_company_id` i Hermes prov flerbolag)
// ---------------------------------------------------------------------------

/** Mallarna i texten som läser eller skriver en `uppdrag_*`-tabell utan `company_id`. */
function mallarUtanCompanyId(text: string): string[] {
  return [...text.matchAll(/`([^`]*\buppdrag_\w+[^`]*)`/g)]
    .map((m) => m[1]!)
    .filter((mall) => /\b(from|into|update)\s+uppdrag_/i.test(mall) && !mall.includes('company_id'));
}

describe('FB tjänstfilerna bär company_id', () => {
  it('FB a ingen mall mot uppdrag_* utan company_id, och regeln fäller en planterad', () => {
    const dir = `${SRC}/services`;
    const filer = readdirSync(dir).filter((f) => f.startsWith('uppdrag') && f.endsWith('.ts'));
    expect(filer).toContain('uppdragAvslut.ts');
    const fynd = filer.flatMap((f) => mallarUtanCompanyId(readFileSync(`${dir}/${f}`, 'utf8')).map((m) => `${f}: ${m}`));
    expect(fynd).toEqual([]);
    // Negativ kontroll: en planterad mall utan company_id fälls.
    expect(mallarUtanCompanyId('const q = `SELECT kod FROM uppdrag_leverabel WHERE contract_id = $1`;'))
      .toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// VY: avslutsblocket på Leveranserna och Lägets POST
// ---------------------------------------------------------------------------

/** Sektionen som rubriken `id` märker, ur sidans HTML; tom sträng när den saknas. */
function sektion(html: string, rubrikId: string): string {
  const start = html.indexOf(`aria-labelledby="${rubrikId}"`);
  return start === -1 ? '' : html.slice(start, html.indexOf('</section>', start));
}

async function sida(path: string): Promise<string> {
  const res = await ua.get(path);
  expect(res.status, `${path} gav ${res.status}`).toBe(200);
  return res.text;
}

const leveranserna = (projektId: string) => `/app/c/${companyId}/projects/${projektId}/leveranserna`;

/** Avslutsförslag i kön för projektet, rakt ur tabellen. */
async function avslutsposter(projektId: string): Promise<string[]> {
  return withAdmin(async (c) => (await c.query<{ id: string }>(
    `SELECT id FROM action_approvals WHERE company_id = $1 AND action = 'avsluta_uppdrag'
        AND input->>'project_id' = $2 ORDER BY created_at, id`,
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

  it('VY a med öppna leverabler listas de med läget i ord, och ingen avslutsknapp finns', async () => {
    const html = await sida(leveranserna(oppet.projektId));
    const blocket = sektion(html, 'avslut-rubrik');
    expect(blocket).not.toBe('');
    expect(blocket).toContain('>L2<');
    expect(blocket).toContain('Pågår');
    expect(blocket).toContain('>L4<');
    expect(blocket).toContain('Levererad');
    expect(blocket).not.toContain('>L1<');
    expect(html).not.toMatch(/name="handling" value="avsluta"/);
    expect(html).not.toContain('Föreslå avslut');
  });

  it('VY b med alla godkända finns formuläret till Läget med det dolda fältet, och inget fält med uppdragets id', async () => {
    const blocket = sektion(await sida(leveranserna(klart.projektId)), 'avslut-rubrik');
    const formular = blocket.slice(blocket.indexOf('<form'), blocket.indexOf('</form>'));
    expect(formular).toContain('method="post"');
    expect(formular).toContain(`action="/app/c/${companyId}/projects/${klart.projektId}/laget"`);
    expect(formular).toMatch(/<input type="hidden" name="handling" value="avsluta">/);
    expect(formular).toContain('Föreslå avslut');
    expect(formular).toContain('class="btn btn--ghost btn--sm"');
    expect(formular).not.toContain(`value="${klart.projektId}"`);
  });

  it('VY c förslaget från Läget köas och leder till undantagsvyn, där posten står', async () => {
    const fore = await avslutsposter(klart.projektId);
    const res = await ua.post(`/app/c/${companyId}/projects/${klart.projektId}/laget`).type('form').send({ handling: 'avsluta' });
    expect(res.status, res.text.slice(0, 300)).toBe(302);
    expect(res.headers.location).toBe(`/app/c/${companyId}/uppdrag`);
    const efter = await avslutsposter(klart.projektId);
    expect(efter).toHaveLength(fore.length + 1);
    const ny = efter.find((id) => !fore.includes(id))!;
    const html = await sida(`/app/c/${companyId}/uppdrag`);
    expect(html).toContain(`id="post-${ny}"`);
    expect(html).toMatch(new RegExp(`id="post-${ny}" data-postslag="avslut"`));
  });

  it('VY d förslaget med öppna leverabler leder till förstasidan med skälet, och köar ingenting', async () => {
    const fore = await avslutsposter(oppet.projektId);
    const res = await ua.post(`/app/c/${companyId}/projects/${oppet.projektId}/laget`).type('form').send({ handling: 'avsluta' });
    expect(res.status, res.text.slice(0, 300)).toBe(302);
    const plats = res.headers.location ?? '';
    expect(plats.startsWith(`/app/c/${companyId}/projects/${oppet.projektId}?fel=`)).toBe(true);
    expect(decodeURIComponent(plats.split('fel=')[1] ?? '')).toContain('Öppna nu');
    expect(await avslutsposter(oppet.projektId)).toEqual(fore);
  });

  it('VY e stängt uppdrag säger det; ett avtal utan leverabler har formuläret; utan avtal finns inget block', async () => {
    const stangt = await nyttUppdrag('VY stängt', { L1: 'godkand' });
    await ok('set_project_status', { project_id: stangt.projektId, status: 'closed' });
    const stangd = await sida(leveranserna(stangt.projektId));
    expect(sektion(stangd, 'avslut-rubrik')).toContain('Uppdraget är avslutat');
    expect(stangd).not.toMatch(/name="handling" value="avsluta"/);

    const tomt = await nyttUppdrag('VY tomt avtal', {});
    expect(sektion(await sida(leveranserna(tomt.projektId)), 'avslut-rubrik'))
      .toMatch(/name="handling" value="avsluta"/);

    const utanAvtal = (await ok('create_project', { name: 'VY utan avtal' })).id as string;
    expect(await sida(leveranserna(utanAvtal))).not.toContain('avslut-rubrik');
  });

  it('VY f blocket håller Leveransernas sidregler i varje läge, i bräda och tabell', async () => {
    // Negativ kontroll: en andra placering av en kod och ett tal utan källa fälls.
    const planterad = '<main><strong class="code">L1</strong><section class="panel" aria-labelledby="avslut-rubrik">'
      + '<span class="code">L1</span> 1 leverabel öppen</section></main>';
    const fynd = sidregelbrister(planterad, ['L1']);
    expect(fynd.some((f) => f.startsWith('placering'))).toBe(true);
    expect(fynd.some((f) => f.startsWith('färskhet'))).toBe(true);

    const stangt = await nyttUppdrag('VY f stängt', { L1: 'godkand', L2: 'godkand' });
    await ok('set_project_status', { project_id: stangt.projektId, status: 'closed' });
    const tvaAvtal = await nyttUppdrag('VY f avtal A', { L1: 'pagar', L2: 'godkand' });
    await nyttAvtal(tvaAvtal.projektId, 'VY f avtal B', { L1: 'levererad', L3: 'ej_paborjad' });
    const tomt = await nyttUppdrag('VY f tomt avtal', {});
    const lagen: Array<[string, string]> = [
      ['öppna leverabler', oppet.projektId], ['alla godkända', klart.projektId], ['stängt', stangt.projektId],
      ['två avtal med öppna', tvaAvtal.projektId], ['avtal utan leverabler', tomt.projektId],
    ];
    for (const [lage, projektId] of lagen) {
      const register = await registerkoder(projektId);
      for (const vy of ['', '?lage=tabell']) {
        expect(sidregelbrister(await sida(`${leveranserna(projektId)}${vy}`), register), `${lage}${vy}`).toEqual([]);
      }
    }
  });
});

/**
 * Leveransernas två sidregler, som avslutsblocket ska hålla i varje läge:
 *
 *   * **Placeringen (KRAV-3, Story 4.1):** varje leverabelkod i husets `.code`
 *     i `<main>` är registrets placering av en rad, exakt en gång per rad.
 *     Blocket nämner de öppna leverablerna men placerar dem inte en gång till.
 *   * **Källa och lästid (FR-35, Story 6.1):** ett block med tal bär sin
 *     färskhetsrad. Blocket visar alltid lästa värden (registrets lägen eller
 *     uppdragets status) och bär därför exakt en rad, ur redovisningen.
 *
 * Tom lista när sidan håller.
 */
function sidregelbrister(html: string, register: readonly string[]): string[] {
  const brister: string[] = [];
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
  const placerade = [...main.matchAll(/class="code"[^>]*>(L\d+)</g)].map((m) => m[1]!).sort();
  if (JSON.stringify(placerade) !== JSON.stringify([...register].sort())) {
    brister.push(`placering: ${placerade.join(',')} i stället för ${[...register].sort().join(',')}`);
  }
  const blocket = sektion(html, 'avslut-rubrik');
  if (blocket === '') return [...brister, 'blocket saknas'];
  const rader = blocket.match(/<p class="farskhet">[\s\S]*?<\/p>/g) ?? [];
  const text = blocket.replace(/<p class="farskhet">[\s\S]*?<\/p>/g, ' ').replace(/<[^>]*>/g, ' ');
  if (/\d/.test(text) && rader.length === 0) brister.push('färskhet: tal i blocket utan källa och lästid');
  if (rader.length !== 1) brister.push(`färskhet: ${String(rader.length)} färskhetsrader i blocket`);
  else if (!rader[0]!.includes('läst ur redovisningen')) brister.push(`färskhet: källan saknas i ${rader[0]!}`);
  return brister;
}

/** Registrets koder för projektets alla avtal, rakt ur tabellen. */
async function registerkoder(projektId: string): Promise<string[]> {
  return withAdmin(async (c) => (await c.query<{ kod: string }>(
    `SELECT l.kod FROM uppdrag_leverabel l
       JOIN contracts c ON c.company_id = l.company_id AND c.id = l.contract_id
      WHERE c.project_id = $1`,
    [projektId],
  )).rows.map((r) => r.kod));
}

// ---------------------------------------------------------------------------
// UV: undantagsvyns post `avslut` visar registret per leverabel
// ---------------------------------------------------------------------------

interface Avslutsfalt {
  genomforbart: boolean;
  leverabler: Array<{ contract_name: string; kod: string; namn: string | null; status: string; lage_ord: string }>;
}
interface Postsvar {
  id: string; slag: string; val: { text: string }; ja_registrerar: string;
  forslag: { varde: { till: string } | null }; avslut?: Avslutsfalt;
}

async function posten(id: string): Promise<Postsvar> {
  const svar = await ok('las_undantag', {}) as { poster: Postsvar[] };
  const p = svar.poster.find((r) => r.id === id);
  expect(p, `posten ${id} saknas`).toBeDefined();
  return p!;
}

/** Postkortet ur undantagsvyns HTML. */
async function postkortet(id: string): Promise<string> {
  const html = await sida(`/app/c/${companyId}/uppdrag`);
  const start = html.indexOf(`id="post-${id}"`);
  expect(start, `postkortet ${id} saknas`).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf('</article>', start));
}

/** Ett avslutsförslag som köades före regeln, med människan som aktör. */
async function aldreAvslut(projektId: string): Promise<string> {
  return withTenantTransaction(user.userId, companyId, async (c) =>
    (await createApproval(c, companyId, user.userId, 'human', 'avsluta_uppdrag', { project_id: projektId })).id);
}

const OPPEN_TEXT = 'Avslutet kan inte godkännas medan någon leverabel är öppen, eftersom avslut med öppna leverabler inte är infört än. Säg nej med skäl.';
const JA_REGISTRERAR = 'Uppdraget stängs. Listan över öppna leverabler fryses, och historiken blir skrivskyddad. '
  + 'Beslutet sparas i uppdragets historik med förslaget och källorna.';

describe('UV posten avslut', () => {
  let tva: Uppdrag & { avtalB: string };
  let tvaPost = '';
  let oppen: Uppdrag;
  let oppenPost = '';

  beforeAll(async () => {
    // Avtal A ur leveranskontraktet (avtalsdelar med namn), avtal B med en
    // leverabel utan avtalsdel (namnet saknas). Alla leverabler godkända.
    const projektId = (await ok('create_project', { name: 'Uppdrag UV två avtal' })).id as string;
    const avtalA = await nyttAvtal(projektId, 'UV avtal A', {});
    await importeraOchGodkann(companyId, auth(), { contract_id: avtalA, kontraktstext: LEVERANSKONTRAKT_NVR001 });
    const avtalB = await nyttAvtal(projektId, 'UV avtal B', { M1: 'godkand' });
    await withAdmin((c) => c.query("UPDATE uppdrag_leverabel SET status = 'godkand' WHERE contract_id = $1", [avtalA]));
    tva = { projektId, avtalId: avtalA, avtalB };
    tvaPost = await koaAvslut(projektId);

    oppen = await nyttUppdrag('UV öppen', { L1: 'godkand', L2: 'pagar' });
    oppenPost = await aldreAvslut(oppen.projektId);
  }, 120_000);

  it('UV a två avtal med alla godkända: registret per leverabel i avtalets och kodens ordning, och både Ja och Nej', async () => {
    const p = await posten(tvaPost);
    const vantade = await withAdmin(async (c) => {
      const namn = new Map<string, string>();
      for (const r of (await c.query<{ code: string; name: string }>(
        'SELECT code, name FROM contract_parts WHERE contract_id = $1 ORDER BY valid_from DESC', [tva.avtalId],
      )).rows) namn.set(r.code, r.name);
      const a = (await c.query<{ kod: string; status: string }>(
        'SELECT kod, status FROM uppdrag_leverabel WHERE contract_id = $1 ORDER BY kod', [tva.avtalId],
      )).rows.map((r) => ({ contract_name: 'UV avtal A', kod: r.kod, namn: namn.get(r.kod) ?? null, status: r.status, lage_ord: 'godkänd' }));
      return [...a, { contract_name: 'UV avtal B', kod: 'M1', namn: null, status: 'godkand', lage_ord: 'godkänd' }];
    });
    expect(vantade.length).toBeGreaterThan(2);
    expect(vantade[0]!.namn).not.toBeNull();
    expect(p.avslut).toEqual({ genomforbart: true, leverabler: vantade });

    const kort = await postkortet(tvaPost);
    const registret = kort.slice(kort.indexOf('data-falt="register"'));
    expect(kort).toContain('>Registret<');
    for (const l of vantade) expect(registret).toContain(`>${l.kod}<`);
    expect(registret).toContain('UV avtal A');
    expect(registret).toContain('UV avtal B');
    expect(kort).toMatch(/name="handling" value="ja"/);
    expect(kort).toMatch(/name="handling" value="nej"/);
  });

  it('UV b en äldre köpost med en öppen leverabel: registret visar läget, och bara nej med skäl', async () => {
    const p = await posten(oppenPost);
    expect(p.avslut?.genomforbart).toBe(false);
    expect(p.avslut?.leverabler.map((l) => [l.kod, l.lage_ord])).toEqual([['L1', 'godkänd'], ['L2', 'pågår']]);
    expect(p.val.text).toBe(OPPEN_TEXT);
    const kort = await postkortet(oppenPost);
    const registret = kort.slice(kort.indexOf('data-falt="register"'));
    expect(registret).toContain('>L2<');
    expect(registret).toContain('pågår');
    expect(kort).toMatch(new RegExp(`name="handling" value="nej"><input type="hidden" name="approval_id" value="${oppenPost}"`));
    expect(kort).not.toMatch(/name="handling" value="ja"/);
  });

  it('UV c nej med skäl på posten avvisar förslaget, registreras och lämnar uppdraget aktivt', async () => {
    const res = await ua.post(`/app/c/${companyId}/uppdrag`).type('form')
      .send({ handling: 'nej', approval_id: oppenPost, skal: 'L2 är inte klar' });
    expect(res.status, res.text.slice(0, 300)).toBe(302);
    const rader = await withAdmin(async (c) => ({
      kopost: (await c.query<{ status: string }>('SELECT status FROM action_approvals WHERE id = $1', [oppenPost])).rows[0]!.status,
      beslut: (await c.query<{ utfall: string; skal: string | null }>(
        'SELECT utfall, skal FROM uppdrag_beslut WHERE approval_id = $1', [oppenPost])).rows,
      projekt: (await c.query<{ status: string }>('SELECT status FROM projects WHERE id = $1', [oppen.projektId])).rows[0]!.status,
    }));
    expect(rader).toEqual({ kopost: 'rejected', beslut: [{ utfall: 'nej', skal: 'L2 är inte klar' }], projekt: 'active' });
  });

  it('UV d förslagets text och vad ett ja registrerar är oförändrade', async () => {
    const p = await posten(tvaPost);
    expect(p.forslag.varde?.till).toBe('Uppdraget avslutas. Alla leverabler är godkända.');
    expect(p.ja_registrerar).toBe(JA_REGISTRERAR);
    const ny = await aldreAvslut((await nyttUppdrag('UV d öppen', { L2: 'pagar' })).projektId);
    expect((await posten(ny)).forslag.varde?.till).toBe('Uppdraget avslutas. UV d öppen: L2');
  });

  it('UV e importerna bär regeln och läsningen, och bara regeln jämför med godkand', async () => {
    const las = (fil: string) => readFileSync(`${SRC}/${fil}`, 'utf8');
    const avslut = las('services/uppdragAvslut.ts');
    const undantag = las('services/uppdragUndantag.ts');
    const routes = las('http/view/routes.ts');
    expect(avslut).toMatch(/import \{[^}]*\bavslutsregel\b[^}]*\} from '\.\.\/lib\/avslutsregel\.js'/);
    expect(undantag).toMatch(/import \{[^}]*\blasAvslutsunderlag\b[^}]*\} from '\.\/uppdragAvslut\.js'/);
    expect(routes).toMatch(/import \{[^}]*\blasAvslutsunderlag\b[^}]*\} from '\.\.\/\.\.\/services\/uppdragAvslut\.js'/);
    expect(routes).not.toMatch(/\bavslutaUppdrag\b/);
    expect(avslut).not.toContain("'godkand'");
    expect(undantag).not.toContain("'godkand'");
    expect(las('lib/avslutsregel.ts')).toContain("'godkand'");
  });
});
