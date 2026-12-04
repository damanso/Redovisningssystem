// Story 8.1–8.2: riskerna är flera kopior av regeln, en spärr som står kvar
// efter Davids beslut 2026-10-07, en lista som fryses ur förslaget i stället
// för ur registret vid godkännandet, och en vy som påstår något annat än
// regeln. Rena regler, REST och de serverrenderade vyerna provas.
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import supertest from 'supertest';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { avslutsregel } from '../src/lib/avslutsregel.js';
import * as regelmodul from '../src/lib/avslutsregel.js';
import { avslutaUppdrag, provaAvslutsforslag } from '../src/services/uppdragAvslut.js';
import { paborjaLeverabel, bekraftaStatusbyte, godkannLeverabel } from '../src/services/uppdragStatus.js';
import { sattBaseline } from '../src/services/uppdragImport.js';
import { createApproval } from '../src/services/approvals.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import { importeraOchGodkann } from './uppdragImportHelper.js';
import { LEVERANSKONTRAKT_NVR001 } from './fixtures/leveranskontrakt-nvr-001.js';
import type { Undantag, Undantagspost } from '../src/services/uppdragUndantag.js';

const src = fileURLToPath(new URL('../src/', import.meta.url));
async function tsfiler(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map((e) => e.isDirectory()
    ? tsfiler(`${dir}/${e.name}`) : e.name.endsWith('.ts') ? [`${dir}/${e.name}`] : []))).flat();
}

describe('OR regeln efter Davids beslut (ren)', () => {
  it('OR a tomt och helt godkänt register släpps utan öppna', () => {
    expect(avslutsregel([])).toEqual({ tillatet: true, oppna: [] });
    expect(avslutsregel([{ status: 'godkand' }, { status: 'godkand' }])).toEqual({ tillatet: true, oppna: [] });
  });
  it('OR b varje öppet läge släpps och listas, blandat i inmatningens ordning', () => {
    for (const status of ['ej_paborjad', 'pagar', 'levererad', 'avvisad']) {
      const post = { status };
      expect(avslutsregel([post])).toEqual({ tillatet: true, oppna: [post] });
    }
    const poster = ['pagar', 'godkand', 'klar', 'Godkand', 'levererad'].map((status, id) => ({ status, id }));
    const utfall = avslutsregel(poster);
    expect(utfall.tillatet).toBe(true);
    expect(utfall.oppna).toEqual([poster[0], poster[2], poster[3], poster[4]]);
    [0, 2, 3, 4].forEach((i, n) => expect(utfall.oppna[n]).toBe(poster[i]));
    expect(Object.keys(utfall).sort()).toEqual(['oppna', 'tillatet']);
  });
  it('OR c regeln är ren och exporterar bara funktionen', async () => {
    const text = await readFile(`${src}/lib/avslutsregel.ts`, 'utf8');
    expect(text).not.toMatch(/^\s*import\b/m);
    expect(Object.keys(regelmodul)).toEqual(['avslutsregel']);
  });
  it('OR d felkoden finns i ingen fil, och regel, tjänst och register saknar spärrtexterna', async () => {
    const filer = await tsfiler(src);
    const traffar = [];
    for (const fil of filer) if ((await readFile(fil, 'utf8')).includes('avslutsregel_obeslutad')) traffar.push(fil.slice(src.length).replace(/^\//, ''));
    expect(traffar).toEqual([]);
    for (const fil of ['lib/avslutsregel.ts', 'services/uppdragAvslut.ts', 'actions/registry.ts']) {
      const text = await readFile(`${src}/${fil}`, 'utf8');
      for (const del of ['infört än', 'när varje leverabel är godkänd']) expect(text, `${fil}: ${del}`).not.toContain(del);
    }
  });
});

let user: TestUser;
let companyId = '';
let granne = '';
let agentToken = '';
let ua: ReturnType<typeof supertest.agent>;
const verkstallLogg = vi.spyOn(console, 'error');
afterAll(() => verkstallLogg.mockRestore());
const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = () => `/api/companies/${companyId}`;
const act = (namn: string, input: Record<string, unknown>, token?: string) =>
  api.post(`${co()}/actions/${namn}`).set(token ? { Authorization: `Bearer ${token}` } : auth()).send(input);
async function ok(namn: string, input: Record<string, unknown>) {
  const res = await act(namn, input);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result;
}
interface Uppdrag { projektId: string; avtalId: string }
async function nyttUppdrag(namn: string, koder: Record<string, string>, projektId?: string): Promise<Uppdrag> {
  projektId ??= (await ok('create_project', { name: namn })).id as string;
  const avtalId = (await ok('skapa_uppdrag', { project_id: projektId, name: namn, signed_date: '2026-01-01' })).contract_id as string;
  await withAdmin(async (c) => {
    for (const [kod, status] of Object.entries(koder)) await c.query(
      'INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status) VALUES ($1,$2,$3,$4,$5)',
      [companyId, avtalId, kod, `§4.${kod}`, status],
    );
  });
  return { projektId, avtalId };
}
async function kon() {
  return withAdmin(async (c) => (await c.query('SELECT id, action, input FROM action_approvals WHERE company_id=$1 ORDER BY created_at,id', [companyId])).rows);
}
async function tillstand(u: Uppdrag) {
  return withAdmin(async (c) => (await c.query(
    'SELECT p.status, c.avslutat_med_oppna FROM projects p JOIN contracts c ON c.project_id=p.id WHERE p.id=$1 AND c.id=$2',
    [u.projektId, u.avtalId],
  )).rows[0]);
}
async function begar(u: Uppdrag) {
  const res = await act('avsluta_uppdrag', { project_id: u.projektId });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  expect(res.body.status).toBe('pending_approval');
  return res.body.approval.id as string;
}
async function plantera(u: Uppdrag) {
  return withTenantTransaction(user.userId, companyId, async (c) =>
    (await createApproval(c, companyId, user.userId, 'human', 'avsluta_uppdrag', { project_id: u.projektId })).id);
}

/** Verkliga transaktioner: A har skrivit men inte committat när B börjar. */
async function samtidigaTransaktioner<T>(
  skriv: (c: PoolClient) => Promise<unknown>, efter: (c: PoolClient) => Promise<T>, rullaTillbaka = false,
) {
  let slapp!: () => void;
  let skrivit!: () => void;
  let startat!: () => void;
  const fortsatt = new Promise<void>((r) => { slapp = r; });
  const aRedo = new Promise<void>((r) => { skrivit = r; });
  const bRedo = new Promise<void>((r) => { startat = r; });
  const aterforing = new Error('provet återför A');
  let aPid = 0;
  let bPid = 0;
  const a = withTenantTransaction(user.userId, companyId, async (c) => {
    try {
      await c.query("SET LOCAL statement_timeout = '8s'");
      aPid = (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await skriv(c);
      skrivit();
      await fortsatt;
      if (rullaTillbaka) throw aterforing;
    } finally { skrivit(); }
  }).then(() => null, (fel: unknown) => fel).finally(skrivit);
  await aRedo;
  let avgjord = false;
  const b = withTenantTransaction(user.userId, companyId, async (c) => {
    try {
      await c.query("SET LOCAL statement_timeout = '8s'");
      bPid = (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      startat();
      return await efter(c);
    } finally { startat(); }
  }).then((varde) => ({ varde, fel: null }), (fel: unknown) => ({ varde: null, fel }))
    .then((utfall) => { avgjord = true; return utfall; }).finally(startat);
  let vantade = false;
  try {
    await bRedo;
    // Katalogen visar just A som blockerare; sovtid är aldrig bevis på lås.
    await withAdmin(async (c) => {
      const slut = Date.now() + 5000;
      while (!avgjord && Date.now() < slut) {
        vantade = (await c.query<{ blockerad: boolean }>(
          'SELECT $2::int = ANY(pg_blocking_pids($1)) AS blockerad', [bPid, aPid],
        )).rows[0]!.blockerad;
        if (vantade) break;
        await new Promise((r) => setTimeout(r, 10));
      }
    });
  } finally {
    slapp();
    await Promise.all([a, b]);
  }
  // Båda förloppen avslutas också vid fel innan påståendena får kasta.
  const [aFel, bUtfall] = await Promise.all([a, b]);
  expect(aFel).toBe(rullaTillbaka ? aterforing : null);
  expect(vantade, 'B ska vänta på A:s lås innan A committar eller återför').toBe(true);
  return bUtfall;
}
function samtidigtAvslut(u: Uppdrag, skriv: (c: PoolClient) => Promise<unknown>, rullaTillbaka = false) {
  return samtidigaTransaktioner(skriv, (c) => avslutaUppdrag(c, companyId, user.userId, u.projektId), rullaTillbaka);
}
beforeAll(async () => {
  user = await registerUser('avslutsregel');
  companyId = await createCompany(user.token, 'Avslutsregel AB');
  granne = await createCompany(user.token, 'Granne AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  const tok = await api.post(`${co()}/agent-tokens`).set(auth()).send({ name: 'Hermes' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentToken = tok.body.token;
  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: 'mycket-hemligt-losen-123' });
  expect([302, 303]).toContain(login.status);
});

describe('AV regeln i åtgärden', () => {
  it('AV c godkänt och tomt register köar exakt ett förslag vardera', async () => {
    for (const koder of [{ L1: 'godkand', L2: 'godkand' }, {}] as Record<string, string>[]) {
      const u = await nyttUppdrag('AV c', koder);
      const fore = await kon();
      const id = await begar(u);
      expect(await kon()).toHaveLength(fore.length + 1);
      expect((await kon()).find((r) => r.id === id)).toMatchObject({ action: 'avsluta_uppdrag', input: { project_id: u.projektId } });
    }
  });
  it('AV d okänt och stängt uppdrag fälls före kön', async () => {
    const u = await nyttUppdrag('AV d', {});
    await ok('set_project_status', { project_id: u.projektId, status: 'closed' });
    const fore = await kon();
    for (const [id, status, code] of [["00000000-0000-4000-8000-000000000000", 404, 'not_found'], [u.projektId, 409, 'uppdrag_redan_avslutat']] as const) {
      const res = await act('avsluta_uppdrag', { project_id: id });
      expect(res.status, JSON.stringify(res.body)).toBe(status);
      expect(res.body.error).toBe(code);
    }
    expect(await kon()).toEqual(fore);
  });
  it('AV f grannbolagets uppdrag ger 404 utan kö i något bolag', async () => {
    const p = await api.post(`/api/companies/${granne}/actions/create_project`).set(auth()).send({ name: 'Grannprojekt' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const alla = () => withAdmin(async (c) => (await c.query('SELECT id FROM action_approvals WHERE company_id=ANY($1::uuid[]) ORDER BY id', [[companyId, granne]])).rows);
    const fore = await alla();
    const res = await act('avsluta_uppdrag', { project_id: p.body.result.id });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error).toBe('not_found');
    expect(await alla()).toEqual(fore);
  });
});

describe('FB tjänstfilerna bär company_id', () => {
  it('FB a varje SQL-mall med en uppdragstabell bär bolaget och negativ kontroll fälls', async () => {
    const brister = (text: string) => [...text.matchAll(/`([^`]*\buppdrag_\w+[^`]*)`/g)]
      .map((m) => m[1]!).filter((sql) => /\b(from|into|update)\s+uppdrag_/i.test(sql) && !sql.includes('company_id'));
    expect(brister('`SELECT id FROM uppdrag_leverabel`')).toHaveLength(1);
    const filer = (await readdir(`${src}/services`)).filter((f) => /^uppdrag.*\.ts$/.test(f));
    for (const fil of filer) expect(brister(await readFile(`${src}/services/${fil}`, 'utf8')), fil).toEqual([]);
  });
});

const bas = (u: Uppdrag) => `/app/c/${companyId}/projects/${u.projektId}`;
async function sida(path: string) {
  const res = await ua.get(path);
  expect(res.status, path).toBe(200);
  return res.text;
}
function avslutssektion(text: string) {
  const start = text.indexOf('aria-labelledby="avslut-rubrik"');
  expect(start).toBeGreaterThan(-1);
  return text.slice(start, text.indexOf('</section>', start));
}
/** Avslutet är en egen läsyta: färskheten ska stå i blocket i varje läge. */
function provaAvslutsfarskhet(block: string) {
  const rader = block.match(/<p class="farskhet">[\s\S]*?<\/p>/g) ?? [];
  expect(rader).toHaveLength(1);
  expect(rader[0]).toMatch(/läst ur redovisningen \d{2}:\d{2}/);
}
/** Bara registrets rader bär kodmarkeringar; avslutet hänvisar till dem i text. */
function registerkoder(text: string): string[] {
  const main = text.slice(text.indexOf('<main>'), text.indexOf('</main>'));
  return [...main.matchAll(/class="code"[^>]*>([LT]\d+)</g)].map((m) => m[1]!).sort();
}
function postkort(text: string, id: string) {
  const start = text.lastIndexOf('<article', text.indexOf(`id="post-${id}"`));
  expect(start).toBeGreaterThan(-1);
  return text.slice(start, text.indexOf('</article>', start));
}
const formular = (text: string) => text.match(/<form\b[^>]*>[\s\S]*?<\/form>/g) ?? [];
const avslutsformular = (text: string) => formular(text).filter((f) => f.includes('name="handling" value="avsluta"'));
async function lasPost(id: string): Promise<Undantagspost> {
  const u = await ok('las_undantag', {}) as Undantag;
  const p = u.poster.find((p) => p.id === id);
  expect(p, id).toBeDefined();
  return p!;
}

describe('OA avslut med öppna leverabler', () => {
  it('OA a människans förslag på ett öppet register köas utan att något skrivs', async () => {
    const u = await nyttUppdrag('OA a', { L1: 'godkand', L2: 'pagar' });
    const fore = await kon();
    const audit = () => withAdmin(async (c) => (await c.query("SELECT id FROM audit_log WHERE company_id=$1 AND action='action.approval_requested' ORDER BY id", [companyId])).rows);
    const auditFore = await audit();
    const id = await begar(u);
    const nya = (await kon()).filter((r) => !fore.some((f) => f.id === r.id));
    expect(nya).toEqual([{ id, action: 'avsluta_uppdrag', input: { project_id: u.projektId } }]);
    expect(await audit()).toHaveLength(auditFore.length + 1);
    expect(await tillstand(u)).toEqual({ status: 'active', avslutat_med_oppna: null });
    await expect(withTenantTransaction(user.userId, companyId, (c) => provaAvslutsforslag(c, companyId, u.projektId)))
      .resolves.toBeUndefined();
  });
  it('OA b agentens förslag på ett öppet register köas', async () => {
    const u = await nyttUppdrag('OA b', { L2: 'pagar' });
    const fore = await kon();
    const res = await act('avsluta_uppdrag', { project_id: u.projektId }, agentToken);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.status).toBe('pending_approval');
    const nya = (await kon()).filter((r) => !fore.some((f) => f.id === r.id));
    expect(nya).toHaveLength(1);
    expect(nya[0]).toMatchObject({ action: 'avsluta_uppdrag', input: { project_id: u.projektId } });
  });
  it('OA c godkännandet fryser de öppna per avtal med audit, beslutsrad och panel', async () => {
    const u = await nyttUppdrag('OA c', { L1: 'godkand', L2: 'pagar', L4: 'levererad' });
    const t = await nyttUppdrag('OA c tillägg', { T1: 'avvisad', T2: 'godkand' }, u.projektId);
    const id = await begar(u);
    const res = await api.post(`${co()}/approvals/${id}/approve`).set(auth()).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.status).toBe('closed');
    const slutkopia = async (contractId: string) => withAdmin(async (c) => (await c.query(
      'SELECT id AS registerkopia_id,registerversion,registerhash FROM uppdrag_registerkopia WHERE company_id=$1 AND contract_id=$2 ORDER BY registerversion DESC LIMIT 1', [companyId, contractId],
    )).rows[0]);
    const uKopia = await slutkopia(u.avtalId);
    const tKopia = await slutkopia(t.avtalId);
    expect(uKopia).toBeDefined(); expect(tKopia).toBeDefined();
    expect(res.body.result.avtal).toEqual([
      { contract_id: u.avtalId, namn: 'OA c', oppna: ['L2', 'L4'], slutkopia: uKopia },
      { contract_id: t.avtalId, namn: 'OA c tillägg', oppna: ['T1'], slutkopia: tKopia },
    ]);
    expect(await tillstand(u)).toEqual({ status: 'closed', avslutat_med_oppna: ['L2', 'L4'] });
    expect(await tillstand(t)).toEqual({ status: 'closed', avslutat_med_oppna: ['T1'] });
    const audit = await withAdmin(async (c) => (await c.query(
      "SELECT entity_id, details FROM audit_log WHERE company_id=$1 AND action='uppdrag.avslutat_med_oppna' AND details->>'project_id'=$2 ORDER BY id",
      [companyId, u.projektId],
    )).rows);
    expect(audit.map((r) => ({ entity_id: r.entity_id, oppna: r.details.oppna }))).toEqual([
      { entity_id: u.avtalId, oppna: ['L2', 'L4'] },
      { entity_id: t.avtalId, oppna: ['T1'] },
    ]);
    const beslut = await withAdmin(async (c) => (await c.query(
      'SELECT utfall, handling FROM uppdrag_beslut WHERE company_id=$1 AND approval_id=$2', [companyId, id],
    )).rows);
    expect(beslut).toHaveLength(1);
    expect(beslut[0].utfall).toBe('ja');
    expect(beslut[0].handling.typ).toBe('uppdrag_avslutat');
    expect(beslut[0].handling.avtal).toEqual([
      { contract_id: u.avtalId, oppna: ['L2', 'L4'], slutkopia: uKopia },
      { contract_id: t.avtalId, oppna: ['T1'], slutkopia: tKopia },
    ]);
    const forsta = await sida(bas(u));
    const start = forsta.indexOf('aria-labelledby="avslut-oppet"');
    expect(start).toBeGreaterThan(-1);
    const panel = forsta.slice(start, forsta.indexOf('</section>', start));
    expect(panel).toContain('3 leverabler stod öppna');
    for (const kod of ['L2', 'L4', 'T1']) expect(panel).toContain(`>${kod}<`);
    for (const kod of ['L1', 'T2']) expect(panel).not.toContain(`>${kod}<`);
  });
  it('OA d listan läses ur registret vid godkännandet, inte ur förslaget', async () => {
    const u = await nyttUppdrag('OA d', { L1: 'godkand', L2: 'godkand' });
    const id = await begar(u);
    await withAdmin((c) => c.query("UPDATE uppdrag_leverabel SET status='avvisad' WHERE company_id=$1 AND contract_id=$2 AND kod='L2'", [companyId, u.avtalId]));
    const res = await api.post(`${co()}/approvals/${id}/approve`).set(auth()).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.avtal[0].oppna).toEqual(['L2']);
    expect(await tillstand(u)).toEqual({ status: 'closed', avslutat_med_oppna: ['L2'] });
    const beslut = await withAdmin(async (c) => (await c.query(
      'SELECT utfall FROM uppdrag_beslut WHERE company_id=$1 AND approval_id=$2', [companyId, id],
    )).rows);
    expect(beslut).toEqual([{ utfall: 'ja' }]);
  });
  it('OA e samtidiga skrivare: listan som fryses är det incheckade registrets', async () => {
    // Alla tre människostegen, även när flera avtal finns. Avslutet väntar på
    // skrivarens avtalslås och fryser läget efter skrivarens commit.
    for (const steg of ['paborja', 'retur', 'godkann'] as const) {
      const fran = { paborja: 'ej_paborjad', retur: 'pagar', godkann: 'levererad' }[steg];
      const samtidig = await nyttUppdrag(`OA e ${steg}`, { L1: fran });
      const andra = await nyttUppdrag(`OA e ${steg} andra`, { L1: 'godkand' }, samtidig.projektId);
      await withAdmin((c) => c.query('UPDATE contracts SET godkannare=$2 WHERE id=$1', [samtidig.avtalId, 'Avtalets godkännare']));
      const utfall = await samtidigtAvslut(samtidig, (c) => {
        const input = { contract_id: samtidig.avtalId, leverabel_kod: 'L1' };
        return steg === 'paborja' ? paborjaLeverabel(c, companyId, user.userId, input)
          : steg === 'retur' ? bekraftaStatusbyte(c, companyId, user.userId, { ...input, utfall: 'retur' })
            : godkannLeverabel(c, companyId, user.userId, { ...input, kanal: 'mejl' });
      });
      expect(utfall.fel).toBeNull();
      expect(utfall.varde?.status).toBe('closed');
      // `godkann` skiljer det incheckade registret ([]) från läget före skrivaren (['L1']).
      expect(await tillstand(samtidig)).toEqual({ status: 'closed', avslutat_med_oppna: steg === 'godkann' ? [] : ['L1'] });
      expect(await tillstand(andra)).toEqual({ status: 'closed', avslutat_med_oppna: [] });
    }

    // Importer kan skapa nya rader, också i ett hittills tomt avtal. Pröva
    // commit/rollback över ett/flera avtal.
    for (const rullaTillbaka of [false, true]) {
      for (const flera of [false, true]) {
        const samtidig = await nyttUppdrag(`OA e baseline ${rullaTillbaka} ${flera}`, flera ? { L1: 'godkand' } : {});
        const andra = flera ? await nyttUppdrag('OA e andra avtalet', { L1: 'godkand' }, samtidig.projektId) : null;
        const mal = andra ?? samtidig;
        const avtal = [samtidig, ...(andra ? [andra] : [])];
        const avslutsaudit = () => withAdmin(async (c) => (await c.query(
          `SELECT id FROM audit_log WHERE company_id=$1
             AND (action='uppdrag.avslutat_med_oppna' AND details->>'project_id'=$2
               OR action='project.set_status' AND entity_id=$2) ORDER BY id`,
          [companyId, samtidig.projektId],
        )).rows);
        const auditFore = await avslutsaudit();
        const utfall = await samtidigtAvslut(samtidig, async (c) => {
          const importerat = await sattBaseline(c, companyId, user.userId, {
            contract_id: mal.avtalId, kontraktstext: LEVERANSKONTRAKT_NVR001,
          });
          // Avslutet startar först sedan importens ej_paborjad-rader skrivits
          // och importen håller avtalslåset, men före importens commit.
          expect(importerat.leverabelrader_skapade).toBe(flera ? 5 : 6);
        }, rullaTillbaka);
        expect(utfall.fel).toBeNull();
        expect(utfall.varde?.status).toBe('closed');
        const listor = rullaTillbaka ? [[], []]
          : flera ? [[], ['L2', 'L3', 'L4', 'L5', 'L6']] : [['L1', 'L2', 'L3', 'L4', 'L5', 'L6']];
        for (const [i, a] of avtal.entries()) expect(await tillstand(a)).toEqual({ status: 'closed', avslutat_med_oppna: listor[i] });
        expect(await avslutsaudit()).toHaveLength(auditFore.length + avtal.length + 1);
        const rader = await withAdmin(async (c) => (await c.query(
          'SELECT kod,status FROM uppdrag_leverabel WHERE company_id=$1 AND contract_id=$2 ORDER BY kod',
          [companyId, mal.avtalId],
        )).rows);
        expect(rader).toEqual(rullaTillbaka ? (flera ? [{ kod: 'L1', status: 'godkand' }] : [])
          : ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'].map((kod) => ({ kod, status: flera && kod === 'L1' ? 'godkand' : 'ej_paborjad' })));
      }
    }

    // Omvänd ordning: importen kan ha hunnit skriva barnrader innan den når
    // kopieanropets avtalslås. Efter avslutets commit ska hela importen falla.
    const avslutForst = await nyttUppdrag('OA e avslut först', { L1: 'godkand' });
    const importutfall = await samtidigaTransaktioner(
      (c) => avslutaUppdrag(c, companyId, user.userId, avslutForst.projektId),
      (c) => sattBaseline(c, companyId, user.userId, {
        contract_id: avslutForst.avtalId, kontraktstext: LEVERANSKONTRAKT_NVR001,
      }),
    );
    expect(importutfall.fel).toMatchObject({ code: 'P0001' });
    expect(await tillstand(avslutForst)).toEqual({ status: 'closed', avslutat_med_oppna: [] });
    await withAdmin(async (c) => {
      const leverabler = (await c.query('SELECT kod,status FROM uppdrag_leverabel WHERE contract_id=$1 ORDER BY kod', [avslutForst.avtalId])).rows;
      expect(leverabler).toEqual([{ kod: 'L1', status: 'godkand' }]);
      expect((await c.query('SELECT id FROM contract_parts WHERE company_id=$1 AND contract_id=$2', [companyId, avslutForst.avtalId])).rows).toEqual([]);
      expect((await c.query('SELECT registerversion FROM uppdrag_registerkopia WHERE company_id=$1 AND contract_id=$2', [companyId, avslutForst.avtalId])).rows).toEqual([{ registerversion: 1 }]);
    });
  });
  it('OA f från Leveranserna genom undantagsvyns Ja till den frysta panelen', async () => {
    const u = await nyttUppdrag('OA f', { L1: 'godkand', L2: 'pagar' });
    const fore = await kon();
    const res = await ua.post(`${bas(u)}/laget`).type('form').send({ handling: 'avsluta' });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`/app/c/${companyId}/uppdrag`);
    const nya = (await kon()).filter((r) => !fore.some((f) => f.id === r.id));
    expect(nya).toHaveLength(1);
    expect(nya[0]).toMatchObject({ action: 'avsluta_uppdrag', input: { project_id: u.projektId } });
    const id = nya[0]!.id as string;
    const p = await lasPost(id);
    expect(p.avslut?.genomforbart).toBe(true);
    expect(p.avslut?.leverabler).toEqual([
      { contract_name: 'OA f', kod: 'L1', namn: null, status: 'godkand', lage_ord: 'godkänd' },
      { contract_name: 'OA f', kod: 'L2', namn: null, status: 'pagar', lage_ord: 'pågår' },
    ]);
    expect(p.forslag.varde).toEqual({ fran: null, till: 'Uppdraget avslutas. OA f: L2', belopp_ore: null });
    expect(p.val.text).toBe('Godkänn avslutet, eller säg nej med skäl.');
    const kort = postkort(await sida(res.headers.location!), id);
    expect(kort).toContain('Registret'); expect(kort).toContain('>L2<'); expect(kort).toContain('pågår');
    expect(formular(kort).some((f) => f.includes('value="ja"'))).toBe(true);
    expect(formular(kort).some((f) => f.includes('value="nej"'))).toBe(true);
    const ja = await ua.post(`/app/c/${companyId}/uppdrag`).type('form').send({ handling: 'ja', approval_id: id });
    expect(ja.status).toBe(302);
    expect(await tillstand(u)).toEqual({ status: 'closed', avslutat_med_oppna: ['L2'] });
    const forsta = await sida(bas(u));
    const start = forsta.indexOf('aria-labelledby="avslut-oppet"');
    expect(start).toBeGreaterThan(-1);
    const panel = forsta.slice(start, forsta.indexOf('</section>', start));
    expect(panel).toContain('1 leverabel stod öppen');
    expect(panel).toContain('>L2<');
    expect(panel).not.toContain('>L1<');
  });
  it('OA g en äldre köpost med öppen leverabel får Ja och Nej', async () => {
    const u = await nyttUppdrag('OA g', { L2: 'pagar' });
    const id = await plantera(u);
    const p = await lasPost(id);
    expect(p.avslut).toEqual({ genomforbart: true, leverabler: [{ contract_name: 'OA g', kod: 'L2', namn: null, status: 'pagar', lage_ord: 'pågår' }] });
    expect(p.val.text).toBe('Godkänn avslutet, eller säg nej med skäl.');
    const kort = postkort(await sida(`/app/c/${companyId}/uppdrag`), id);
    expect(formular(kort).some((f) => f.includes('value="ja"'))).toBe(true);
    expect(formular(kort).some((f) => f.includes('value="nej"'))).toBe(true);
  });
});

describe('VY avslutet på Leveranserna', () => {
  let godkant: Uppdrag;
  beforeAll(async () => {
    godkant = await nyttUppdrag('VY godkänt', { L1: 'godkand', L2: 'godkand' });
  });
  it('VY b godkänt register får formuläret till Läget utan id i indatat', async () => {
    const text = await sida(`${bas(godkant)}/leveranserna`);
    const forms = avslutsformular(text);
    expect(forms).toHaveLength(1);
    expect(forms[0]).toContain('method="post"');
    expect(forms[0]).toContain(`action="${bas(godkant)}/laget"`);
    expect(forms[0]).toContain('Föreslå avslut');
    expect(forms[0]).toContain('btn btn--ghost btn--sm');
    expect(forms[0]).not.toMatch(/name="project_id"|name="uppdrag_id"/);
    for (const lage of ['', '?lage=tabell']) {
      const markup = lage === '' ? text : await sida(`${bas(godkant)}/leveranserna${lage}`);
      expect(registerkoder(markup)).toEqual(['L1', 'L2']);
      provaAvslutsfarskhet(avslutssektion(markup));
    }
  });
  it('VY c förslaget från Leveranserna köas och leder till posten i undantagsvyn', async () => {
    const fore = await kon();
    const res = await ua.post(`${bas(godkant)}/laget`).type('form').send({ handling: 'avsluta' });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`/app/c/${companyId}/uppdrag`);
    const nya = (await kon()).filter((r) => !fore.some((f) => f.id === r.id));
    expect(nya).toHaveLength(1);
    expect(nya[0]).toMatchObject({ action: 'avsluta_uppdrag', input: { project_id: godkant.projektId } });
    const kort = postkort(await sida(res.headers.location!), nya[0]!.id);
    expect(kort).toContain('data-postslag="avslut"');
  });
  it('VY e stängt, tomt register och uppdrag utan avtal har skilda lägen', async () => {
    const stangt = await nyttUppdrag('VY stängt', { L1: 'godkand' });
    await ok('set_project_status', { project_id: stangt.projektId, status: 'closed' });
    const tomt = await nyttUppdrag('VY tomt', {});
    const utan = await ok('create_project', { name: 'VY utan avtal' });
    for (const lage of ['', '?lage=tabell']) {
      const text = await sida(`${bas(stangt)}/leveranserna${lage}`);
      expect(avslutssektion(text)).toContain('Uppdraget är avslutat');
      expect(avslutsformular(text)).toEqual([]);
      provaAvslutsfarskhet(avslutssektion(text));
      const tomsida = await sida(`${bas(tomt)}/leveranserna${lage}`);
      expect(avslutsformular(tomsida)).toHaveLength(1);
      provaAvslutsfarskhet(avslutssektion(tomsida));
      expect(await sida(`/app/c/${companyId}/projects/${utan.id}/leveranserna${lage}`)).not.toContain('avslut-rubrik');
    }
  });
});

describe('UV posten avslut', () => {
  let godkandPost = '';
  let aldrePost = '';
  let aldre: Uppdrag;
  beforeAll(async () => {
    const a = await nyttUppdrag('UV NVR-001', {});
    await importeraOchGodkann(companyId, auth(), { contract_id: a.avtalId, kontraktstext: LEVERANSKONTRAKT_NVR001 });
    await nyttUppdrag('UV Tillägg', { T1: 'godkand', T2: 'godkand' }, a.projektId);
    await withAdmin((c) => c.query("UPDATE uppdrag_leverabel SET status='godkand' WHERE company_id=$1 AND contract_id=$2", [companyId, a.avtalId]));
    godkandPost = await begar(a);
    aldre = await nyttUppdrag('UV äldre', { L2: 'pagar' });
    aldrePost = await plantera(aldre);
  });
  it('UV a hela registret från två avtal visas med namn, läge och Ja och Nej', async () => {
    const p = await lasPost(godkandPost);
    const expected = await withAdmin(async (c) => {
      const q = (await c.query('SELECT input FROM action_approvals WHERE id=$1', [godkandPost])).rows[0]!;
      const avtal = (await c.query('SELECT id,name FROM contracts WHERE company_id=$1 AND project_id=$2 ORDER BY created_at,id', [companyId, q.input.project_id])).rows;
      const rows = [];
      for (const a of avtal) {
        const parts = (await c.query('SELECT code,name FROM contract_parts WHERE company_id=$1 AND contract_id=$2 ORDER BY valid_from', [companyId, a.id])).rows;
        for (const l of (await c.query('SELECT kod FROM uppdrag_leverabel WHERE company_id=$1 AND contract_id=$2 ORDER BY kod,id', [companyId, a.id])).rows) {
          const namn = parts.find((d) => d.code === l.kod)?.name ?? null;
          rows.push({ contract_name: a.name, kod: l.kod, namn: namn === l.kod ? null : namn, status: 'godkand', lage_ord: 'godkänd' });
        }
      }
      return rows;
    });
    expect(expected).toHaveLength(8);
    expect(expected.some((l) => l.namn === 'Nulägeskartläggning')).toBe(true);
    expect(expected.filter((l) => l.kod.startsWith('T')).map((l) => l.namn)).toEqual([null, null]);
    expect(p.avslut).toEqual({ genomforbart: true, leverabler: expected });
    const kort = postkort(await sida(`/app/c/${companyId}/uppdrag`), godkandPost);
    expect(kort).toContain('data-falt="register"');
    expect(kort).toContain('Registret');
    for (const l of expected) {
      expect(kort).toContain(`>${l.kod}<`); expect(kort).toContain(l.contract_name);
      if (l.namn) expect(kort).toContain(l.namn);
    }
    expect(kort).toContain('godkänd'); expect(kort).not.toContain('null');
    expect(formular(kort).some((f) => f.includes('value="ja"'))).toBe(true);
    expect(formular(kort).some((f) => f.includes('value="nej"'))).toBe(true);
  });
  it('UV c Nej med skäl registreras och lämnar uppdraget aktivt', async () => {
    const res = await ua.post(`/app/c/${companyId}/uppdrag`).type('form').send({ handling: 'nej', approval_id: aldrePost, skal: 'Vi fortsätter leveransen' });
    expect(res.status).toBe(302);
    const q = await withAdmin(async (c) => (await c.query('SELECT status FROM action_approvals WHERE id=$1', [aldrePost])).rows[0]);
    expect(q.status).toBe('rejected');
    const beslut = await withAdmin(async (c) => (await c.query('SELECT utfall,skal FROM uppdrag_beslut WHERE company_id=$1 AND approval_id=$2', [companyId, aldrePost])).rows);
    expect(beslut).toEqual([{ utfall: 'nej', skal: 'Vi fortsätter leveransen' }]);
    expect((await tillstand(aldre)).status).toBe('active');
  });
  it('UV d förslaget och registreringstexten bevaras ordagrant', async () => {
    const p = await lasPost(godkandPost);
    expect(p.forslag.varde).toEqual({ fran: null, till: 'Uppdraget avslutas. Alla leverabler är godkända.', belopp_ore: null });
    expect(p.ja_registrerar).toBe('Uppdraget stängs. Listan över öppna leverabler fryses, och historiken blir skrivskyddad. Beslutet sparas i uppdragets historik med förslaget och källorna.');
  });
  it('UV e läsningarna delar regeln och ingen visning jämför leverabelläget själv', async () => {
    const avslut = await readFile(`${src}/services/uppdragAvslut.ts`, 'utf8');
    const undantag = await readFile(`${src}/services/uppdragUndantag.ts`, 'utf8');
    const vy = await readFile(`${src}/http/view/undantagsvyn.ts`, 'utf8');
    const routes = await readFile(`${src}/http/view/routes.ts`, 'utf8');
    expect(avslut).toMatch(/import\s*\{[^}]*\bavslutsregel\b[^}]*\}\s*from/);
    expect(undantag).toMatch(/import\s*\{[^}]*\blasAvslutsunderlag\b[^}]*\}\s*from/);
    expect(routes).toMatch(/import\s*\{[^}]*\blasAvslutsunderlag\b[^}]*\}\s*from/);
    expect(routes).not.toMatch(/import\s*\{[^}]*\bavslutaUppdrag\b[^}]*\}\s*from/);
    const block = routes.match(/^function avslutsblock\([\s\S]*?(?=^(?:function |async function |viewRouter\.)|$(?![\s\S]))/m)?.[0];
    expect(block).toBeDefined();
    for (const text of [avslut, undantag, vy, block!]) expect(text).not.toMatch(/['"]godkand['"]/);
    expect(await readFile(`${src}/lib/avslutsregel.ts`, 'utf8')).toMatch(/['"]godkand['"]/);
  });
});

describe('OV avslutsblocket och spärrtexterna', () => {
  it('OV a öppna leverabler listas i avslutsblocket bredvid Föreslå avslut', async () => {
    const u = await nyttUppdrag('OV öppet', { L1: 'godkand', L2: 'pagar', L3: 'ej_paborjad', L4: 'levererad', L5: 'avvisad' });
    await nyttUppdrag('OV tillägg 2026', { L2: 'pagar', T1: 'avvisad' }, u.projektId);
    for (const lage of ['', '?lage=tabell']) {
      const text = await sida(`${bas(u)}/leveranserna${lage}`);
      const block = avslutssektion(text);
      expect(block).toContain('>L2<'); expect(block).toContain('pågår');
      expect(block).toContain('>L3<'); expect(block).toContain('ej påbörjad');
      expect(block).toContain('>L4<'); expect(block).toContain('levererad');
      expect(block).toContain('>L5<'); expect(block).toContain('avvisad');
      expect(block).toContain('>T1<'); expect(block).toContain('OV tillägg 2026');
      expect(block).not.toContain('>L1<');
      expect(block).toContain('Leverablerna nedan är inte godkända. Avslutet fryser dem som öppna i uppdragets historik, stänger uppdraget och gör hela historiken läsbar men skrivskyddad.');
      expect(block).not.toContain('Alla leverabler är godkända');
      expect(block).not.toContain('infört än');
      const forms = avslutsformular(text);
      expect(forms).toHaveLength(1);
      expect(block).toContain(forms[0]);
      expect(forms[0]).toContain('method="post"');
      expect(forms[0]).toContain(`action="${bas(u)}/laget"`);
      expect(forms[0]).toContain('Föreslå avslut');
      expect(forms[0]).toContain('btn btn--ghost btn--sm');
      expect(forms[0]).not.toMatch(/name="project_id"|name="uppdrag_id"/);
      // Två avtal kan ha samma kod; multipliciteten är registrets, aldrig
      // dubblerad av avslutets sammanfattning. Alla fyra öppna lägen prövas.
      expect(registerkoder(text)).toEqual(['L1', 'L2', 'L2', 'L3', 'L4', 'L5', 'T1']);
      expect(block).not.toContain('class="code"');
      expect(block).not.toContain('null');
      provaAvslutsfarskhet(block);
    }
  });
  it('OV b spärrtexternas fasta delar finns i ingen fil under server/src', async () => {
    const delar = ['infört än', 'när varje leverabel är godkänd'];
    const traffar = (text: string) => delar.filter((d) => text.includes(d));
    // Positiv kontroll: samma sökning hittar undantagsvyns gamla ordföljd och
    // den gamla titeln, så en sökning på fel ordföljd fälls här.
    expect(traffar('Avslutet kan inte godkännas medan någon leverabel är öppen, eftersom avslut med öppna leverabler inte är infört än. Säg nej med skäl.')).toEqual(['infört än']);
    expect(traffar('Avsluta uppdraget när varje leverabel är godkänd')).toEqual(['när varje leverabel är godkänd']);
    const funna: Record<string, string[]> = Object.fromEntries(delar.map((d) => [d, []]));
    for (const fil of await tsfiler(src)) {
      for (const d of traffar(await readFile(fil, 'utf8'))) funna[d]!.push(fil.slice(src.length).replace(/^\//, ''));
    }
    expect(funna).toEqual({ 'infört än': [], 'när varje leverabel är godkänd': [] });
  });
});

describe('OD dokumentationen', () => {
  it('OD a åtgärd, arkitektur och sessionslogg speglar Davids beslut', async () => {
    const root = new URL('../../', import.meta.url);
    const actions = await readFile(new URL('docs/MCP_ACTIONS.md', root), 'utf8');
    const arkitektur = await readFile(new URL('docs/ARKITEKTUR.md', root), 'utf8');
    const status = await readFile(new URL('docs/STATUS.md', root), 'utf8');
    expect(actions).not.toContain('avslutsregel_obeslutad');
    const start = actions.indexOf('### Avslutet med öppna leverabler (S8.1, våg 4)');
    expect(start).toBeGreaterThan(-1);
    const avsnitt = actions.slice(start, actions.indexOf('\n### ', start));
    expect(avsnitt).toContain('Davids beslut 2026-10-07');
    expect(avsnitt).toContain('Story 8.2');
    expect(avsnitt).not.toContain('väntar på Story 8.2');
    expect(avsnitt).not.toContain('tills Story 8.2');
    expect(arkitektur).not.toContain('avslutsregel_obeslutad');
    const borjan = arkitektur.indexOf('**Avslutet (FR-8, B-17, Story 8.1).**');
    expect(borjan).toBeGreaterThan(-1);
    const slut = arkitektur.indexOf('\n\n', borjan);
    const stycke = arkitektur.slice(borjan, slut === -1 ? undefined : slut);
    expect(stycke).toContain('Davids beslut 2026-10-07');
    expect(stycke).toContain('Story 8.2');
    // Vilken rad som helst i loggen: en senare berättelses rad överst fäller inte fallet.
    const logg = status.slice(status.indexOf('## Sessionslogg (nyaste överst — FYLL PÅ HÄR)'));
    expect(logg.split('\n').some((l) => l.startsWith('- **') && l.includes('8-2-avslut'))).toBe(true);
  });
});
