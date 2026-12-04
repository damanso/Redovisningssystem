// Story 8.4 (FR-8, FR-11, NFR-3): slutkopian fryses före stängningen,
// kvitteras genom ett snävt databasundantag och återtas ur fryst historik.
// REST, undantagsvyns Ja, svepets agentväg och riktiga Postgres provas.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenantTransaction } from '../src/db/tx.js';
import { loadMigrations } from '../src/db/migrate.js';
import { koaRegisterkopia, skapaReferens } from '../src/services/uppdragReferens.js';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

let user: TestUser;
let companyId: string;
let agentToken: string;
let ua: ReturnType<typeof supertest.agent>;
const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = () => `/api/companies/${companyId}`;
const act = (name: string, input: Record<string, unknown>, agent = false) =>
  api.post(`${co()}/actions/${name}`).set(agent ? { Authorization: `Bearer ${agentToken}` } : auth()).send(input);
async function ok(name: string, input: Record<string, unknown>, agent = false) {
  const res = await act(name, input, agent);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result;
}
interface Uppdrag { projektId: string; avtalId: string }
interface Version { id: string; contract_id: string; registerversion: number; registerhash: string; innehall: string; skapad_nar: string }
interface Kopost { id: string; registerkopia_id: string | null; registerhash: string | null; ko_status: string; ko_fel: string | null; forsok: number; extern_id: string; status: string; created_at: string }
// pg skriver annars tyst över fält med samma namn, även utan ORDER BY.
function rader<T>(resultat: { fields: Array<{ name: string }>; rows: T[] }): T[] {
  const namn = resultat.fields.map((f) => f.name);
  expect(new Set(namn).size, `Dubbla resultatkolumner: ${namn.join(', ')}`).toBe(namn.length);
  return resultat.rows;
}
function kopostMedTexttid({ created_at_text, ...rad }: Kopost & { created_at_text: string }): Kopost {
  return { ...rad, created_at: created_at_text };
}
async function nyttUppdrag(namn: string, koder: string[], projektId?: string): Promise<Uppdrag> {
  projektId ??= (await ok('create_project', { name: namn })).id as string;
  const avtalId = (await ok('skapa_uppdrag', { project_id: projektId, name: namn, signed_date: '2026-01-01' })).contract_id as string;
  await withAdmin(async (c) => {
    for (const kod of koder) await c.query(
      "INSERT INTO uppdrag_leverabel (company_id,contract_id,kod,klausul,status) VALUES ($1,$2,$3,'§4','godkand')",
      [companyId, avtalId, kod],
    );
  });
  return { projektId, avtalId };
}
const versioner = (avtal: string) => withAdmin(async (c) => rader(await c.query<Version & { skapad_nar_text: string }>(
  'SELECT r.*, r.skapad_nar::text AS skapad_nar_text FROM uppdrag_registerkopia r WHERE company_id=$1 AND contract_id=$2 ORDER BY r.registerversion',
  [companyId, avtal],
)).map(({ skapad_nar_text, ...rad }) => ({ ...rad, skapad_nar: skapad_nar_text })));
const koposter = (avtal: string) => withAdmin(async (c) => rader(await c.query<Kopost & { created_at_text: string }>(
  "SELECT r.*, r.created_at::text AS created_at_text FROM uppdrag_referens r WHERE company_id=$1 AND contract_id=$2 AND extern_nyckel='registerkopia' ORDER BY r.created_at,r.id",
  [companyId, avtal],
)).map(kopostMedTexttid));
const slutkopia = (v: Version) => ({ registerkopia_id: v.id, registerversion: v.registerversion, registerhash: v.registerhash });
async function gammalKopost(u: Uppdrag) {
  return withAdmin(async (c) => rader(await c.query<Kopost & { created_at_text: string }>(
    `INSERT INTO uppdrag_referens (company_id,contract_id,sort,extern_id,extern_nyckel,extern_kalla,ko_status,ko_fel)
     VALUES ($1,$2,'drive',$3,'registerkopia','drive:sparrmapp','fel','gammalt fel') RETURNING *, created_at::text AS created_at_text`,
    [companyId, u.avtalId, `registerkopia:${u.avtalId}`],
  )).map(kopostMedTexttid)[0]!);
}
async function vanligReferens(u: Uppdrag) {
  return (await withTenantTransaction(user.userId, companyId, (c) => skapaReferens(c, companyId, { contract_id: u.avtalId, sort: 'drive',
    extern_id: '1VanligReferensForSlutkopieprovet', extern_nyckel: 'handling', extern_kalla: 'drive:sparrmapp' }))).id;
}
async function avsluta(u: Uppdrag) {
  const res = await act('avsluta_uppdrag', { project_id: u.projektId });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const id = res.body.approval.id as string;
  const fore = await withAdmin(async (c) => (await c.query('SELECT status FROM projects WHERE id=$1', [u.projektId])).rows[0]);
  expect(fore.status).toBe('active');
  const ja = await ua.post(`/app/c/${companyId}/uppdrag`).type('form').send({ handling: 'ja', approval_id: id });
  expect(ja.status, ja.text).toBe(302);
  expect(ja.headers.location).not.toContain('fel=');
  return id;
}
async function historik(avtal: string[]) {
  return withAdmin(async (c) => {
    const resultat: Record<string, unknown> = {};
    for (const tabell of ['uppdrag_registerkopia', 'uppdrag_leverabel', 'uppdrag_leverabel_handelse', 'uppdrag_bedomning', 'uppdrag_beslut']) {
      resultat[tabell] = (await c.query(
        `SELECT row_to_json(r) AS rad FROM ${tabell} r WHERE company_id=$1 AND
         (contract_id=ANY($2::uuid[]) ${tabell === 'uppdrag_beslut' ? "OR (contract_id IS NULL AND kalla_typ='avslut' AND kalla_id=$3)" : ''}) ORDER BY id`,
        tabell === 'uppdrag_beslut' ? [companyId, avtal, H.projektId] : [companyId, avtal],
      )).rows;
    }
    resultat.avslutslistor = (await c.query('SELECT id,avslutat_med_oppna FROM contracts WHERE company_id=$1 AND id=ANY($2::uuid[]) ORDER BY id', [companyId, avtal])).rows;
    return JSON.stringify(resultat);
  });
}
let H: Uppdrag;
let B: Uppdrag;
let approvalId: string;
let vanlig: string;
let gammalB: Kopost;
let frystHistorik: string;
beforeAll(async () => {
  user = await registerUser('slutkopian');
  companyId = await createCompany(user.token, 'Slutkopian AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  const tok = await api.post(`${co()}/agent-tokens`).set(auth()).send({ name: 'Svepet' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentToken = tok.body.token;
  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: 'mycket-hemligt-losen-123' });
  expect([302, 303]).toContain(login.status);
  H = await nyttUppdrag('Slutkopian H', ['HA1', 'HA2']);
  B = await nyttUppdrag('Slutkopian B', ['HB1'], H.projektId);
  await withTenantTransaction(user.userId, companyId, (c) => koaRegisterkopia(c, companyId, H.avtalId));
  vanlig = await vanligReferens(H);
  gammalB = await gammalKopost(B);
  approvalId = await avsluta(H);
  frystHistorik = await historik([H.avtalId, B.avtalId]);
}, 120_000);

describe('SK slutkopian i avslutet', () => {
  it('SK a varje avtal får nästa version med rätt innehåll, hash och köpost före closed', async () => {
    for (const [u, antal, koder] of [[H, 2, ['HA1', 'HA2']], [B, 1, ['HB1']]] as const) {
      const vs = await versioner(u.avtalId);
      expect(vs).toHaveLength(antal);
      const v = vs.at(-1)!;
      expect(v.registerversion).toBe(antal);
      expect(v.registerhash).toBe(createHash('sha256').update(v.innehall).digest('hex'));
      expect(v.innehall).toContain('Slutkopian H');
      for (const kod of koder) expect(v.innehall).toContain(kod);
      const ko = (await koposter(u.avtalId)).filter((k) => k.registerkopia_id === v.id);
      expect(ko).toHaveLength(1);
      expect(ko[0]).toMatchObject({ ko_status: 'koad', registerhash: v.registerhash });
      const rad = await withAdmin(async (c) => (await c.query('SELECT p.status,c.avslutat_med_oppna FROM contracts c JOIN projects p ON p.id=c.project_id WHERE c.id=$1', [u.avtalId])).rows[0]);
      expect(rad).toEqual({ status: 'closed', avslutat_med_oppna: [] });
    }
  });
  it('SK b version, kö och beslut delar transaktion; audit föregår stängningen och sen INSERT fälls', async () => {
    // Negativ kontroll för båda tidsfälten: inget resultat får tappa ett fält.
    for (const tid of ['created_at', 'skapad_nar']) {
      expect(() => rader({ fields: [{ name: 'id' }, { name: tid }, { name: tid }], rows: [] }))
        .toThrow(/Dubbla resultatkolumner/);
    }
    const beslut = await withAdmin(async (c) => (await c.query('SELECT created_at::text FROM uppdrag_beslut WHERE approval_id=$1', [approvalId])).rows[0]);
    for (const u of [H, B]) {
      const v = (await versioner(u.avtalId)).at(-1)!;
      expect(v).toBeDefined();
      expect(v.skapad_nar).toBe(beslut.created_at);
      expect((await koposter(u.avtalId)).find((k) => k.registerkopia_id === v.id)?.created_at).toBe(beslut.created_at);
    }
    const audit = await withAdmin(async (c) => (await c.query(
      "SELECT id,action FROM audit_log WHERE company_id=$1 AND ((action='uppdrag.avslutat_med_oppna' AND details->>'project_id'=$2) OR (action='project.set_status' AND entity_id::text=$2)) ORDER BY id", [companyId, H.projektId],
    )).rows);
    expect(audit.map((r) => r.action)).toEqual(['uppdrag.avslutat_med_oppna', 'uppdrag.avslutat_med_oppna', 'project.set_status']);
    await expect(withAdmin((c) => c.query(
      "INSERT INTO uppdrag_registerkopia (company_id,contract_id,registerversion,innehall,rader,registerhash) VALUES ($1,$2,99,'sen text','[]',$3)",
      [companyId, H.avtalId, createHash('sha256').update('sen text').digest('hex')],
    ))).rejects.toThrow(/uppdraget är avslutat/);
  });
  it('SK c beslutsraden bär slutkopians identitet per avtal', async () => {
    const beslut = await withAdmin(async (c) => (await c.query('SELECT * FROM uppdrag_beslut WHERE approval_id=$1', [approvalId])).rows);
    expect(beslut).toHaveLength(1);
    expect(beslut[0]).toMatchObject({ kalla_typ: 'avslut', contract_id: null, handling: { typ: 'uppdrag_avslutat' } });
    for (const u of [H, B]) {
      const v = (await versioner(u.avtalId)).at(-1)!;
      expect(v).toBeDefined();
      expect(beslut[0].handling.avtal).toContainEqual({ contract_id: u.avtalId, oppna: [], slutkopia: slutkopia(v) });
    }
  });
  it('SK d bara köposten utan version ersätts vid avslutet', async () => {
    expect((await koposter(B.avtalId)).find((k) => k.id === gammalB.id)).toEqual({ ...gammalB, ko_status: 'ersatt' });
    const a1 = (await versioner(H.avtalId))[0]!;
    expect((await koposter(H.avtalId)).find((k) => k.registerkopia_id === a1.id)?.ko_status).toBe('koad');
  });
});

describe('UN triggerns undantag', () => {
  let U: Uppdrag;
  let utanVersion: Kopost;
  let referens: string;
  let ko: Kopost;
  let version: Version;
  beforeAll(async () => {
    U = await nyttUppdrag('Undantaget U', ['U1']);
    utanVersion = await gammalKopost(U);
    referens = await vanligReferens(U);
    await avsluta(U);
    version = (await versioner(U.avtalId)).at(-1)!;
    expect(version).toBeDefined();
    ko = (await koposter(U.avtalId)).find((k) => k.registerkopia_id === version.id)!;
    expect(ko).toBeDefined();
  }, 120_000);
  it('UN a bara köfälten får ändras på slutkopians köpost', async () => {
    await withAdmin(async (c) => {
      const fel = await c.query("UPDATE uppdrag_referens SET ko_status='fel',ko_fel='Drive nere',forsok=forsok+1 WHERE id=$1 RETURNING *", [ko.id]);
      expect(fel.rows[0]).toMatchObject({ ko_status: 'fel', ko_fel: 'Drive nere', forsok: 1 });
      const skriven = await c.query("UPDATE uppdrag_referens SET ko_status='skriven',ko_fel=NULL,forsok=forsok+1,extern_id='1UndantagetSkrivenFil' WHERE id=$1 RETURNING *", [ko.id]);
      expect(skriven.rows[0]).toMatchObject({ ko_status: 'skriven', ko_fel: null, forsok: 2, extern_id: '1UndantagetSkrivenFil', status: ko.status });
    });
  });
  it('UN b åtta otillåtna former fälls också för ägarrollen', async () => {
    const former: Array<[string, string, unknown[]]> = [
      ['status', "UPDATE uppdrag_referens SET status='levande' WHERE id=$1", [ko.id]],
      ['kö och verifiering', "UPDATE uppdrag_referens SET ko_status='fel',senast_verifierad=now() WHERE id=$1", [ko.id]],
      ['titel', "UPDATE uppdrag_referens SET titel_vid_lankning='Ny titel' WHERE id=$1", [ko.id]],
      ['DELETE', 'DELETE FROM uppdrag_referens WHERE id=$1', [ko.id]],
      ['INSERT', "INSERT INTO uppdrag_referens (company_id,contract_id,sort,extern_id,extern_nyckel,ko_status) VALUES ($1,$2,'drive','1NyOtillatenKopost','registerkopia','koad')", [companyId, U.avtalId]],
      ['vanlig referens', "UPDATE uppdrag_referens SET ko_status='fel' WHERE id=$1", [referens]],
      ['utan version', "UPDATE uppdrag_referens SET ko_status='fel' WHERE id=$1", [utanVersion.id]],
      ['versionsinnehåll', "UPDATE uppdrag_registerkopia SET innehall='ny rendering' WHERE id=$1", [version.id]],
    ];
    expect(former).toHaveLength(8);
    for (const [namn, sql, args] of former) {
      const fore = await koposter(U.avtalId);
      await expect(withAdmin((c) => c.query(sql, args)), namn).rejects.toThrow(/uppdraget är avslutat/);
      expect(await koposter(U.avtalId), namn).toEqual(fore);
    }
  });
  it('UN c negativ kontroll: öppet uppdrag tillåter status och verifiering', async () => {
    const u = await nyttUppdrag('Öppet UN c', []);
    const k = await gammalKopost(u);
    const res = await withAdmin((c) => c.query("UPDATE uppdrag_referens SET status='levande',senast_verifierad=now() WHERE id=$1 RETURNING status,senast_verifierad", [k.id]));
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].status).toBe('levande');
    expect(res.rows[0].senast_verifierad).not.toBeNull();
  }, 120_000);
  it('UN d migrationen tål omkörning och funktionen bär tillåtelselistans fyra namn', async () => {
    const m = (await loadMigrations()).find((x) => x.name === 'slutkopians_undantag');
    expect(m, 'migrationen slutkopians_undantag saknas').toBeDefined();
    await withAdmin(async (c) => {
      await c.query(m!.sql);
      const def = (await c.query<{ def: string }>("SELECT pg_get_functiondef('vagrar_skrivning_pa_avslutat()'::regprocedure) AS def")).rows[0]!.def;
      for (const kolumn of ['ko_status', 'ko_fel', 'forsok', 'extern_id']) expect(def).toContain(kolumn);
      expect(def).toContain('ARRAY[OLD.contract_id, NEW.contract_id]');
    });
  });
});

const svep = (input: Record<string, unknown> = {}) => ok('kor_uppdragssvep', input, true);
async function slutpost(u: Uppdrag) {
  const v = (await versioner(u.avtalId)).at(-1)!;
  expect(v).toBeDefined();
  const k = (await koposter(u.avtalId)).find((k) => k.registerkopia_id === v.id)!;
  expect(k).toBeDefined();
  return { v, k };
}
function rapport(v: Version, k: Kopost, utfall: Record<string, unknown>) {
  return { referens_id: k.id, registerversion: v.registerversion, registerhash: v.registerhash, utfall };
}
const DRIVE_ID = '1SlutkopianEfterAvslutetSkriven';
const DRIVE_FEL = 'Drive svarade 503 (SV f)';
describe('SV slutkopian efter avslutet', () => {
  it('SV a arbetslistan delar ut stängda avtals kopior ur versionerna men inga referenser', async () => {
    const svar = await svep();
    const forvantade = [];
    for (const u of [H, B]) for (const v of await versioner(u.avtalId)) {
      const k = (await koposter(u.avtalId)).find((k) => k.registerkopia_id === v.id)!;
      expect(k).toBeDefined();
      forvantade.push(k.id);
      expect(svar.arbetslista.drive_ko).toContainEqual(expect.objectContaining({
        referens_id: k.id, registerkopia_id: v.id, registerversion: v.registerversion,
        registerhash: v.registerhash, registertext: v.innehall,
      }));
    }
    expect(forvantade).toHaveLength(3);
    expect(svar.arbetslista.drive_ko.filter((k: { contract_id: string }) => [H.avtalId, B.avtalId].includes(k.contract_id))).toHaveLength(3);
    expect(svar.arbetslista.referenser.map((r: { referens_id: string }) => r.referens_id)).not.toContain(vanlig);
    expect(svar.arbetslista.referenser.filter((r: { contract_id: string }) => [H.avtalId, B.avtalId].includes(r.contract_id))).toEqual([]);
  });
  it('SV b ett misslyckat försök kvitteras utan ändring av status eller historik', async () => {
    const { v, k } = await slutpost(H);
    const svar = await svep({ drive_kopior: [rapport(v, k, { lage: 'fel', fel: 'Drive nere (SV b)' })] });
    expect(svar.hoppade_kopior).toEqual([]);
    expect((await slutpost(H)).k).toEqual({ ...k, ko_status: 'fel', ko_fel: 'Drive nere (SV b)', forsok: 1 });
    expect(await historik([H.avtalId, B.avtalId])).toBe(frystHistorik);
  });
  it('SV c ny transaktion efter felet ger samma text och hash utan ny rendering', async () => {
    const fore = await versioner(H.avtalId);
    const { v, k } = await slutpost(H);
    expect(k.ko_status).toBe('fel');
    const svar = await svep();
    expect(svar.arbetslista.drive_ko).toContainEqual(expect.objectContaining({ referens_id: k.id, registertext: v.innehall, registerhash: v.registerhash }));
    expect(await versioner(H.avtalId)).toEqual(fore);
    expect(await historik([H.avtalId, B.avtalId])).toBe(frystHistorik);
    const text = await readFile(new URL('../src/services/uppdragSvep.ts', import.meta.url), 'utf8');
    expect(text).not.toContain('renderaRegisterkopia');
    expect(text).toContain('frysOversattaKoposter(client, companyId, oppna)');
  });
  it('SV d lyckat återförsök skriver bara köutfallet och ersätter äldre version', async () => {
    const { v, k } = await slutpost(H);
    expect(k.forsok).toBe(1);
    const svar = await svep({ drive_kopior: [rapport(v, k, { lage: 'skriven', drive_id: DRIVE_ID })] });
    expect(svar.hoppade_kopior).toEqual([]);
    expect((await slutpost(H)).k).toEqual({ ...k, ko_status: 'skriven', ko_fel: null, forsok: 2, extern_id: DRIVE_ID });
    const aldre = (await versioner(H.avtalId))[0]!;
    expect((await koposter(H.avtalId)).find((k) => k.registerkopia_id === aldre.id)?.ko_status).toBe('ersatt');
    expect(await historik([H.avtalId, B.avtalId])).toBe(frystHistorik);
    const nasta = await svep();
    expect(nasta.arbetslista.drive_ko.filter((k: { contract_id: string }) => k.contract_id === H.avtalId)).toEqual([]);
  });
  it('SV e upprepad skriven med samma fil-id ändrar ingenting', async () => {
    const { v, k } = await slutpost(H);
    expect(k.ko_status).toBe('skriven');
    const svar = await svep({ drive_kopior: [rapport(v, k, { lage: 'skriven', drive_id: DRIVE_ID })] });
    expect(svar.hoppade_kopior).toEqual([]);
    expect((await slutpost(H)).k).toEqual(k);
    expect(await historik([H.avtalId, B.avtalId])).toBe(frystHistorik);
  });
  it('SV f direkt kvittens prövar versionen också efter avslutet', async () => {
    const { v, k } = await slutpost(B);
    const fel = await act('rapportera_drive_kopia', { ...rapport(v, k, { lage: 'fel', fel: DRIVE_FEL }), registerversion: v.registerversion + 1 }, true);
    expect(fel.status, JSON.stringify(fel.body)).toBe(409);
    expect(fel.body.error).toBe('kvittens_annan_version');
    expect((await slutpost(B)).k).toEqual(k);
    const ratt = await act('rapportera_drive_kopia', rapport(v, k, { lage: 'fel', fel: DRIVE_FEL }), true);
    expect(ratt.status, JSON.stringify(ratt.body)).toBe(200);
    expect((await slutpost(B)).k).toEqual({ ...k, ko_status: 'fel', ko_fel: DRIVE_FEL, forsok: 1 });
    expect(await historik([H.avtalId, B.avtalId])).toBe(frystHistorik);
  });
  it('SV g stängd köpost utan version hoppas i svepet och får 409 direkt', async () => {
    const G = await nyttUppdrag('G utan version', []);
    const k = await gammalKopost(G);
    await ok('set_project_status', { project_id: G.projektId, status: 'closed' });
    const input = { referens_id: k.id, utfall: { lage: 'fel', fel: 'G ska hoppas' } };
    const svar = await svep({ drive_kopior: [input] });
    expect(svar.hoppade_kopior).toEqual([{ referens_id: k.id, contract_id: G.avtalId, project_id: G.projektId, projektstatus: 'closed' }]);
    expect(await koposter(G.avtalId)).toEqual([k]);
    expect(svar.arbetslista.drive_ko.filter((k: { contract_id: string }) => k.contract_id === G.avtalId)).toEqual([]);
    const direkt = await act('rapportera_drive_kopia', input, true);
    expect(direkt.status, JSON.stringify(direkt.body)).toBe(409);
    expect(direkt.body.error).toBe('uppdrag_avslutat');
    expect(await koposter(G.avtalId)).toEqual([k]);
  }, 120_000);
  it('SV h fem ytor visar inte köstatus eller fel men Kontraktets pekare finns', async () => {
    const { k } = await slutpost(B);
    expect(k.ko_fel).toBe(DRIVE_FEL);
    const bas = `/app/c/${companyId}/projects/${H.projektId}`;
    for (const path of [`/app/c/${companyId}/uppdrag`, `${bas}/laget`, bas, `${bas}/leveranserna`, `${bas}/kontraktet`]) {
      const res = await ua.get(path);
      expect(res.status, `${path}: ${res.text}`).toBe(200);
      for (const text of [DRIVE_FEL, 'Kopia köad', 'Kopian kunde inte skrivas']) expect(res.text, path).not.toContain(text);
      if (path.endsWith('/kontraktet')) expect(res.text).toContain(`data-referens="${k.id}"`);
    }
    expect(await historik([H.avtalId, B.avtalId])).toBe(frystHistorik);
  });
});

/** Slutet av en punkt/ett avsnitt ingår inte i kontraktet som kontrolleras. */
function utsnitt(text: string, start: string, slut: RegExp): string {
  const index = text.indexOf(start);
  if (index < 0) return '';
  const rest = text.slice(index + start.length);
  const stopp = rest.search(slut);
  return start + (stopp < 0 ? rest : rest.slice(0, stopp));
}
function harOrd(text: string, start: string, slut: RegExp, ord: string[]): boolean {
  const del = utsnitt(text, start, slut);
  return ord.every((o) => del.includes(o));
}
describe('DK dokumentationen', () => {
  it('DK a åtgärdskontrakt, arkitektur och sessionslogg beskriver slutkopian', async () => {
    const las = (namn: string) => readFile(new URL(`../../docs/${namn}`, import.meta.url), 'utf8');
    const mcp = await las('MCP_ACTIONS.md');
    expect(harOrd(mcp, '### Avslutet med öppna leverabler', /^### /m, ['slutkopia'])).toBe(true);
    expect(harOrd(mcp, '- **`rapportera_drive_kopia`', /^- \*\*`/m, ['uppdrag_avslutat', 'ko_status'])).toBe(true);
    const ark = await las('ARKITEKTUR.md');
    expect(harOrd(ark, '**Avslutet (FR-8, B-17, Story 8.1).**', /\n\s*\n/, ['slutkopians_undantag', 'ko_status'])).toBe(true);
    expect(utsnitt(await las('STATUS.md'), '## Sessionslogg', /^## /m)).toContain('8-4-slutkopian');
    // Negativ kontroll: ord i nästa punkt får inte dölja en saknad beskrivning.
    const planterad = '- **`rapportera_drive_kopia`** saknar orden\n- **`annan`** uppdrag_avslutat ko_status';
    expect(harOrd(planterad, '- **`rapportera_drive_kopia`', /^- \*\*`/m, ['uppdrag_avslutat', 'ko_status'])).toBe(false);
    expect(harOrd('### Avslutet med öppna leverabler\nSaknar orden', '### Avslutet med öppna leverabler', /^### /m, ['slutkopia'])).toBe(false);
  });
});
