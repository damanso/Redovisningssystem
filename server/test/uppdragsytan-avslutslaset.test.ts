// Story 8.3: ett avslutat uppdrag tar inte emot någon skrivning, inte heller
// en anteckning, och hela historiken går att läsa. Riskerna är en uppdrag_*-tabell
// utan avslutstriggern, en skrivväg som tjänsten släpper igenom och ett
// skrivskydd som också stänger läsningen. Katalogen, ägarrollen, REST, vyn
// och rollen app provas.
import supertest from 'supertest';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import { withTenantTransaction } from '../src/db/tx.js';
import { loadMigrations } from '../src/db/migrate.js';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const fellogg = vi.spyOn(console, 'error');
afterAll(() => fellogg.mockRestore());
let user: TestUser;
let companyId = '';
let ua: ReturnType<typeof supertest.agent>;
const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = () => `/api/companies/${companyId}`;
interface Uppdrag { projektId: string; avtalId: string }
let t: Uppdrag;
let leverabelId = '';
let anteckningId = '';
let signalId = '';
const ANTECKNING = 'Historiken <står kvar> & går att läsa.';
const KODAD_ANTECKNING = 'Historiken &lt;står kvar&gt; &amp; går att läsa.';

async function act(namn: string, kropp: Record<string, unknown>) {
  return api.post(`${co()}/actions/${namn}`).set(auth()).send(kropp);
}

async function ok(namn: string, kropp: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await act(namn, kropp);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

async function begar(namn: string, kropp: Record<string, unknown>): Promise<string> {
  const res = await act(namn, kropp);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  expect(res.body.status).toBe('pending_approval');
  return res.body.approval.id as string;
}

async function godkann(id: string): Promise<void> {
  const res = await api.post(`${co()}/approvals/${id}/approve`).set(auth()).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.result.status).toBe('closed');
}

async function projektstatus(projectId: string): Promise<string> {
  return withAdmin(async (c) => (await c.query<{ status: string }>(
    'SELECT status FROM projects WHERE id = $1', [projectId],
  )).rows[0]!.status);
}

async function nyttUppdrag(namn: string, koder: string[]): Promise<Uppdrag> {
  const projektId = (await ok('create_project', { name: `Uppdrag ${namn}` })).id as string;
  const avtalId = (await ok('skapa_uppdrag', {
    project_id: projektId, name: namn, signed_date: '2026-01-01',
  })).contract_id as string;
  await withAdmin(async (c) => {
    for (const kod of koder) await c.query(
      `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
       VALUES ($1, $2, $3, $4, 'godkand')`, [companyId, avtalId, kod, `§4.${kod}`],
    );
  });
  return { projektId, avtalId };
}

// Samma tabeller som de slutna skrivformerna i TR b. Inga tabellnamn ur indata.
const TABELLER = [
  'contract_parts', 'uppdrag_scopelinje', 'uppdrag_leverabel_handelse',
  'uppdrag_registerkopia', 'uppdrag_leverabel', 'uppdrag_bedomning',
  'uppdrag_bedomningsbegaran', 'uppdrag_scopesignal', 'uppdrag_scopeavgorande',
  'uppdrag_matt', 'contracts', 'uppdrag_anteckning',
] as const;
async function radantal(): Promise<Record<string, number>> {
  return withTenantTransaction(user.userId, companyId, async (c) => {
    const antal: Record<string, number> = {};
    for (const tabell of TABELLER) {
      const nyckel = tabell === 'contracts' ? 'id' : 'contract_id';
      const res = await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND ${nyckel} = $2`,
        [companyId, t.avtalId],
      );
      antal[tabell] = res.rows[0]!.n;
    }
    return antal;
  });
}
let fore: Record<string, number>;
let efter: Record<string, number>;

beforeAll(async () => {
  user = await registerUser('avslutslaset');
  companyId = await createCompany(user.token, 'Avslutslåset AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: 'mycket-hemligt-losen-123' });
  expect([302, 303]).toContain(login.status);
  t = await nyttUppdrag('T', ['L1', 'L2']);
  leverabelId = await withAdmin(async (c) => (await c.query<{ id: string }>(
    "SELECT id FROM uppdrag_leverabel WHERE company_id = $1 AND contract_id = $2 AND kod = 'L1'",
    [companyId, t.avtalId],
  )).rows[0]!.id);
  anteckningId = (await ok('skriv_uppdragsanteckning', { contract_id: t.avtalId, text: ANTECKNING })).id as string;
  await ok('satt_bedomning', {
    contract_id: t.avtalId, period_start: '2026-01-01', period_slut: '2026-01-31', lage: 'pa_spar',
  });
  signalId = (await ok('tand_scopesignal', { contract_id: t.avtalId, fras: 'Kan ni även läsa detta?' })).id as string;
  fore = await radantal();
  await godkann(await begar('avsluta_uppdrag', { project_id: t.projektId }));
  expect(await projektstatus(t.projektId)).toBe('closed');
  efter = await radantal();
});

function utanTrigger(alla: readonly string[], medTrigger: readonly string[]): string[] {
  return alla.filter((namn) => !medTrigger.includes(namn)).sort();
}

// Sluten lista av skrivformer i husets TypeScript, inte en allmän SQL-parser.
const SKRIVFORMER = [
  /avslutat_med_oppna\s*=/g,
  /['"]avslutat_med_oppna['"]/g,
  /INSERT\s+INTO\s+contracts\b[^;`]*\bavslutat_med_oppna\b/gi,
];
function skrivare(filer: Map<string, string>, form: number): Array<[string, number]> {
  return [...filer].flatMap(([fil, text]): Array<[string, number]> => {
    const n = [...text.matchAll(SKRIVFORMER[form]!)].length;
    return n === 0 ? [] : [[fil, n]];
  }).sort(([a], [b]) => a.localeCompare(b));
}

describe('TR triggern per tabell, skrivningarna och läsbarheten', () => {
  it('TR a katalogen har exakt tre undantag och anteckningens tre radtriggrar', async () => {
    const katalog = await withAdmin(async (c) => (await c.query<{ namn: string; har_trigger: boolean }>(
      `SELECT r.relname AS namn, EXISTS (
         SELECT 1 FROM pg_trigger t WHERE t.tgrelid = r.oid AND NOT t.tgisinternal
           AND t.tgfoid = 'vagrar_skrivning_pa_avslutat'::regproc
       ) AS har_trigger FROM pg_class r JOIN pg_namespace n ON n.oid = r.relnamespace
       WHERE n.nspname = 'public' AND r.relkind = 'r' AND left(r.relname, 8) = 'uppdrag_'`,
    )).rows);
    const alla = katalog.map((r) => r.namn);
    const medTrigger = katalog.filter((r) => r.har_trigger).map((r) => r.namn);
    const undantag = ['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot'];
    for (const namn of undantag) expect(alla).toContain(namn);
    expect.soft(utanTrigger(alla, medTrigger)).toEqual(undantag);
    expect(utanTrigger([...alla, 'uppdrag_planterad'], medTrigger)).toContain('uppdrag_planterad');
    const handelser = await withAdmin(async (c) => (await c.query(
      `SELECT event_manipulation, action_timing, action_orientation FROM information_schema.triggers
       WHERE trigger_schema = 'public' AND trigger_name = 'uppdrag_anteckning_vagrar_avslutat'
       ORDER BY event_manipulation`,
    )).rows);
    expect(handelser).toEqual(['DELETE', 'INSERT', 'UPDATE'].map((event_manipulation) => ({
      event_manipulation, action_timing: 'BEFORE', action_orientation: 'ROW',
    })));
  });

  const former: Array<{ namn: string; sql: string; parametrar: () => unknown[] }> = [
    { namn: 'baseline: INSERT contract_parts', sql: "INSERT INTO contract_parts (company_id, contract_id, code, name, valid_from) VALUES ($1,$2,'TRB','Ny del','2026-02-01')", parametrar: () => [companyId, t.avtalId] },
    { namn: 'baseline: INSERT uppdrag_scopelinje', sql: "INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text) VALUES ($1,$2,'innanfor','Ingår')", parametrar: () => [companyId, t.avtalId] },
    { namn: 'register: INSERT uppdrag_leverabel_handelse', sql: "INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, till, bekraftat_av) VALUES ($1,$2,$3,'pagar',$4)", parametrar: () => [companyId, t.avtalId, leverabelId, user.userId] },
    { namn: 'register: INSERT uppdrag_registerkopia', sql: "INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash) SELECT $1,$2,COALESCE(max(registerversion),0)+1,'Fryst register','[]',repeat('a',64) FROM uppdrag_registerkopia WHERE company_id=$1 AND contract_id=$2", parametrar: () => [companyId, t.avtalId] },
    { namn: 'register: UPDATE uppdrag_leverabel', sql: "UPDATE uppdrag_leverabel SET status='pagar' WHERE company_id=$1 AND id=$2", parametrar: () => [companyId, leverabelId] },
    { namn: 'bedömning: INSERT uppdrag_bedomning', sql: "INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska) VALUES ($1,$2,'2026-02-01','2026-02-28','pa_spar',true)", parametrar: () => [companyId, t.avtalId] },
    { namn: 'bedömning: INSERT uppdrag_bedomningsbegaran', sql: 'INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av) VALUES ($1,$2,$3)', parametrar: () => [companyId, t.avtalId, user.userId] },
    { namn: 'signaler: INSERT uppdrag_scopesignal', sql: "INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras) VALUES ($1,$2,'även')", parametrar: () => [companyId, t.avtalId] },
    { namn: 'avgöranden: INSERT uppdrag_scopeavgorande', sql: "INSERT INTO uppdrag_scopeavgorande (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar) VALUES ($1,$2,$3,1,'innanfor',$4,now())", parametrar: () => [companyId, t.avtalId, signalId, user.userId] },
    { namn: 'mått: INSERT uppdrag_matt', sql: "INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage) VALUES ($1,$2,'Mått','harleds_ej','harleds_ej')", parametrar: () => [companyId, t.avtalId] },
    { namn: 'mått: UPDATE contracts rytm', sql: 'UPDATE contracts SET bedomning_intervall_dagar=14 WHERE company_id=$1 AND id=$2', parametrar: () => [companyId, t.avtalId] },
    { namn: 'anteckningar: INSERT uppdrag_anteckning', sql: 'INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av) VALUES ($1,$2,$3,$4)', parametrar: () => [companyId, t.avtalId, 'Efter avslutet', user.userId] },
  ];
  for (const form of former) it(`TR b ${form.namn}`, async () => {
    await expect(withAdmin((c) => c.query(form.sql, form.parametrar())))
      .rejects.toThrow(/uppdraget är avslutat/);
    const status = await withAdmin(async (c) => (await c.query(
      'SELECT status FROM uppdrag_leverabel WHERE company_id=$1 AND id=$2', [companyId, leverabelId],
    )).rows[0]!.status);
    expect(status).toBe('godkand');
  });

  it('TR d app läser samma historik och fem sidor efter avslutet', async () => {
    for (const tabell of TABELLER) expect(efter[tabell], tabell).toBe(fore[tabell]);
    for (const tabell of ['uppdrag_anteckning', 'uppdrag_bedomning', 'uppdrag_scopesignal']) {
      expect(efter[tabell], tabell).toBeGreaterThanOrEqual(1);
    }
    for (const sida of ['', '/laget', '/leveranserna', '/kontraktet', '/bedomning']) {
      const res = await ua.get(`/app/c/${companyId}/projects/${t.projektId}${sida}`);
      expect(res.status, `${sida}: ${res.text}`).toBe(200);
      if (sida === '/laget') expect(res.text).toContain(KODAD_ANTECKNING);
    }
  });

  it('TR h migrationen tål omkörning, kommenterar kolumnen och har en enda skrivare', async () => {
    const rot = new URL('../src/', import.meta.url);
    const filer = new Map(await Promise.all((await readdir(rot, { recursive: true }))
      .filter((f) => f.endsWith('.ts')).map(async (f): Promise<[string, string]> =>
        [f, await readFile(new URL(f, rot), 'utf8')])));
    expect(skrivare(filer, 0)).toEqual([['services/uppdragAvslut.ts', 1]]);
    expect(skrivare(filer, 1)).toEqual([]);
    expect(skrivare(filer, 2)).toEqual([]);
    const planteringar = [
      'UPDATE contracts SET notes = $1, avslutat_med_oppna = $2',
      "['notes', 'avslutat_med_oppna']",
      'INSERT INTO contracts (company_id, avslutat_med_oppna) VALUES ($1, $2)',
    ];
    for (const [form, text] of planteringar.entries()) {
      const planterad = new Map(filer).set('planterad.ts', text);
      expect(skrivare(planterad, form)).toContainEqual(['planterad.ts', 1]);
      expect(skrivare(planterad, form).reduce((n, [, antal]) => n + antal, 0)).toBe(form === 0 ? 2 : 1);
    }
    const migrationer = (await loadMigrations()).filter((m) => m.name === 'avslut');
    expect(migrationer).toHaveLength(1);
    await withAdmin((c) => c.query(migrationer[0]!.sql));
    const antal = await withAdmin(async (c) => (await c.query(
      "SELECT count(*)::int AS n FROM pg_trigger WHERE tgname='uppdrag_anteckning_vagrar_avslutat' AND tgrelid='uppdrag_anteckning'::regclass",
    )).rows[0]!.n);
    expect(antal).toBe(1);
    const kolumn = await withAdmin(async (c) => (await c.query(
      `SELECT format_type(atttypid, atttypmod) AS typ, attnotnull,
         col_description(attrelid, attnum) AS kommentar FROM pg_attribute
       WHERE attrelid='contracts'::regclass AND attname='avslutat_med_oppna'`,
    )).rows[0]!);
    expect(kolumn.typ).toBe('text[]');
    expect(kolumn.attnotnull).toBe(false);
    expect(kolumn.kommentar).toMatch(/^FRYST HISTORIK\./);
    expect(kolumn.kommentar).toContain('Story 8.2');
  });

  it('TR e gamla och nya kopplingen hindrar flytt ut och in, men släpper öppet', async () => {
    const u = await nyttUppdrag('U', ['LU']);
    const lu = await withAdmin(async (c) => (await c.query<{ id: string }>(
      'SELECT id FROM uppdrag_leverabel WHERE company_id=$1 AND contract_id=$2', [companyId, u.avtalId],
    )).rows[0]!.id);
    expect(await projektstatus(u.projektId)).toBe('active');
    await expect.soft(withAdmin((c) => c.query(
      'UPDATE uppdrag_anteckning SET contract_id=$1 WHERE company_id=$2 AND id=$3',
      [u.avtalId, companyId, anteckningId],
    ))).rejects.toThrow(/uppdraget är avslutat/);
    await expect.soft(withTenantTransaction(user.userId, companyId, (c) => c.query(
      'UPDATE uppdrag_leverabel SET contract_id=$1 WHERE company_id=$2 AND id=$3',
      [u.avtalId, companyId, leverabelId],
    ))).rejects.toThrow(/uppdraget är avslutat/);
    await expect.soft(withAdmin((c) => c.query(
      'UPDATE uppdrag_leverabel SET contract_id=$1 WHERE company_id=$2 AND id=$3',
      [t.avtalId, companyId, lu],
    ))).rejects.toThrow(/uppdraget är avslutat/);
    const kontroll = await withTenantTransaction(user.userId, companyId, (c) => c.query(
      'UPDATE uppdrag_leverabel SET status=status WHERE company_id=$1 AND id=$2', [companyId, lu],
    ));
    expect(kontroll.rowCount).toBe(1);
    const koppling = (tabell: 'uppdrag_anteckning' | 'uppdrag_leverabel', id: string) =>
      withAdmin(async (c) => (await c.query(
        `SELECT contract_id FROM ${tabell} WHERE company_id=$1 AND id=$2`, [companyId, id],
      )).rows[0]!.contract_id);
    expect(await koppling('uppdrag_anteckning', anteckningId)).toBe(t.avtalId);
    expect(await koppling('uppdrag_leverabel', leverabelId)).toBe(t.avtalId);
    expect(await koppling('uppdrag_leverabel', lu)).toBe(u.avtalId);
  }, 120_000);
});

describe('TR anteckningen och åtgärderna på ett avslutat uppdrag', () => {
  it('TR c REST och gammal flik avvisas, loggen läses och tomlägets väg finns', async () => {
    const antalFore = await radantal();
    const anteckning = await act('skriv_uppdragsanteckning', { contract_id: t.avtalId, text: 'För sent' });
    expect.soft(anteckning.status, JSON.stringify(anteckning.body)).toBe(409);
    expect.soft(anteckning.body.error).toBe('uppdrag_avslutat');
    expect.soft((await radantal()).uppdrag_anteckning).toBe(antalFore.uppdrag_anteckning);

    const laget = `/app/c/${companyId}/projects/${t.projektId}/laget`;
    const post = await ua.post(laget).type('form').send({ contract_id: t.avtalId, text: 'Från den gamla fliken' });
    expect.soft(post.status, JSON.stringify(post.body)).toBe(302);
    const plats = post.headers.location ?? '';
    expect.soft(plats).toMatch(new RegExp(`^${laget}\\?`));
    expect.soft(new URLSearchParams(plats.split('?')[1] ?? '').get('fel') ?? '')
      .toContain('Anteckningsloggen är läsbar');
    expect.soft((await radantal()).uppdrag_anteckning).toBe(antalFore.uppdrag_anteckning);
    const blank = await act('skriv_uppdragsanteckning', { contract_id: t.avtalId, text: '   ' });
    expect.soft(blank.status, JSON.stringify(blank.body)).toBe(409);
    expect.soft(blank.body.error).toBe('uppdrag_avslutat');

    const bedomning = await act('satt_bedomning', {
      contract_id: t.avtalId, period_start: '2026-03-01', period_slut: '2026-03-31', lage: 'risk',
    });
    const signal = await act('tand_scopesignal', { contract_id: t.avtalId, fras: 'Sent försök' });
    for (const svar of [bedomning, signal]) {
      expect(svar.status, JSON.stringify(svar.body)).toBe(409);
      expect(svar.body.error).toBe('rule_violation');
    }
    expect(await radantal()).toEqual(antalFore);

    const panel = async (u: Uppdrag): Promise<string> => {
      const sida = await ua.get(`/app/c/${companyId}/projects/${u.projektId}/laget`);
      expect(sida.status, sida.text).toBe(200);
      const start = sida.text.indexOf('aria-labelledby="kort-ovrigt"');
      expect(start).toBeGreaterThanOrEqual(0);
      return sida.text.slice(start, sida.text.indexOf('</section>', start));
    };
    const logg = await panel(t);
    expect.soft(logg).not.toContain('<form');
    expect.soft(logg).not.toContain('<textarea');
    expect.soft(logg).toContain('Anteckningsloggen är läsbar men tar inte emot fler rader');
    expect(logg).toContain(KODAD_ANTECKNING);

    const s = await nyttUppdrag('S utan anteckning', ['LS']);
    await godkann(await begar('avsluta_uppdrag', { project_id: s.projektId }));
    expect(await projektstatus(s.projektId)).toBe('closed');
    const tom = await panel(s);
    for (const text of ['data-tomlage="ovrigt_inga"', 'href="#anteckningar-stangda"',
      'id="anteckningar-stangda"', 'Uppdraget avslutades utan att någon rad skrevs']) {
      expect.soft(tom).toContain(text);
    }
    for (const text of ['<form', '<textarea', 'href="#anteckning-text"']) expect.soft(tom).not.toContain(text);

    const oppet = await nyttUppdrag('Ö öppet', []);
    expect(await projektstatus(oppet.projektId)).toBe('active');
    const formular = await panel(oppet);
    expect(formular).toContain('<textarea name="text"');
    expect(formular).toContain('href="#anteckning-text"');
    expect(formular).not.toContain('Anteckningsloggen är läsbar');
  }, 120_000);
});

describe('DK dokumentationen', () => {
  it('DK a åtgärdsbeskedet, avslutslåset och sessionsloggen speglar ändringen', async () => {
    const docs = new URL('../../docs/', import.meta.url);
    const [mcp, arkitektur, status] = await Promise.all([
      readFile(new URL('MCP_ACTIONS.md', docs), 'utf8'),
      readFile(new URL('ARKITEKTUR.md', docs), 'utf8'),
      readFile(new URL('STATUS.md', docs), 'utf8'),
    ]);
    const rubrik = '### Övrigt — anteckningsloggen (överlämning #268)';
    expect(mcp).toContain(rubrik);
    const anteckning = mcp.split(rubrik)[1]!.split(/\n### /)[0]!;
    expect.soft(anteckning).toContain('uppdrag_avslutat');
    expect.soft(anteckning).toContain('uppdrag_anteckning_vagrar_avslutat');
    const avslutsrubrik = '**Avslutet (FR-8, B-17, Story 8.1).**';
    expect(arkitektur).toContain(avslutsrubrik);
    const avslut = arkitektur.split(avslutsrubrik)[1]!.split('\n\n')[0]!;
    for (const ord of ['uppdrag_anteckning', 'uppdrag_dokumentrot', 'ompekning', 'FRYST HISTORIK']) {
      expect.soft(avslut).toContain(ord);
    }
    const sessionsrubrik = '## Sessionslogg (nyaste överst — FYLL PÅ HÄR)';
    expect(status).toContain(sessionsrubrik);
    expect(status.split(sessionsrubrik)[1]).toMatch(/^- \*\*[^\n]*8-3-avslutet/m);
  });
});
