// Story 8.3: ett avslutat uppdrag tar inte emot någon skrivning, inte heller en
// anteckning, och hela historiken går att läsa. Riskerna är en `uppdrag_*`-tabell
// utan avslutstriggern, en skrivväg som tjänsten släpper igenom och ett
// skrivskydd som också stänger läsningen. Katalogen, ägarrollen, REST, vyn och
// rollen `app` provas.
import { readFile, readdir } from 'node:fs/promises';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withTenantTransaction } from '../src/db/tx.js';
import { loadMigrations } from '../src/db/migrate.js';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

// Verkställighetens och felhanterarens loggrader hör inte hemma i utskriften.
const felLogg = vi.spyOn(console, 'error');
afterAll(() => felLogg.mockRestore());
const PASSWORD = 'mycket-hemligt-losen-123';

let user: TestUser;
let companyId = '';
let ua: ReturnType<typeof supertest.agent>;

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = () => `/api/companies/${companyId}`;

type Svar = { status: number; body: Record<string, unknown> };

async function act(namn: string, kropp: Record<string, unknown>): Promise<Svar> {
  const res = await api.post(`${co()}/actions/${namn}`).set(auth()).send(kropp);
  return res as unknown as Svar;
}

async function ok(namn: string, kropp: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await act(namn, kropp);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

/** Begär en känslig åtgärd: 202 och en köpost — aldrig en skrivning. */
async function begar(namn: string, kropp: Record<string, unknown>): Promise<string> {
  const res = await act(namn, kropp);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(202);
  expect(res.body.status).toBe('pending_approval');
  return (res.body.approval as { id: string }).id;
}

async function godkann(id: string): Promise<Svar> {
  const res = await api.post(`${co()}/approvals/${id}/approve`).set(auth()).send({});
  return res as unknown as Svar;
}

/** Projektets status som den STÅR i tabellen, förbi hela applikationslagret. */
async function projektstatus(projectId: string): Promise<string> {
  return withAdmin(async (c) => (await c.query<{ status: string }>(
    'SELECT status FROM projects WHERE id = $1', [projectId],
  )).rows[0]!.status);
}

interface Uppdrag { projektId: string; avtalId: string; leverabler: Record<string, string> }

/**
 * Ett uppdrag med ett fryst avtal och leverabler i angivna statusar.
 * Leverablerna seedas som ägarrollen: importen föder alltid `ej_paborjad`, och
 * vägen därifrån är inte den här storyn.
 */
async function nyttUppdrag(namn: string, koder: Record<string, string>): Promise<Uppdrag> {
  const projektId = (await ok('create_project', { name: `Uppdrag ${namn}` })).id as string;
  const avtalId = (await ok('skapa_uppdrag', {
    project_id: projektId, name: namn, signed_date: '2026-01-01',
  })).contract_id as string;
  const leverabler: Record<string, string> = {};
  await withAdmin(async (c) => {
    for (const [kod, status] of Object.entries(koder)) {
      leverabler[kod] = (await c.query<{ id: string }>(
        `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [companyId, avtalId, kod, `§4.${kod}`, status],
      )).rows[0]!.id;
    }
  });
  return { projektId, avtalId, leverabler };
}

/** Avslutet som David gör det: förslaget köas, och hans ja stänger uppdraget. */
async function avsluta(u: Uppdrag): Promise<void> {
  const svar = await godkann(await begar('avsluta_uppdrag', { project_id: u.projektId }));
  expect(svar.status, `avsluta_uppdrag (godkännande): ${JSON.stringify(svar.body)}`).toBe(200);
  expect((svar.body.result as { status: string }).status).toBe('closed');
  expect(await projektstatus(u.projektId)).toBe('closed');
}

/** Samma kodning som husets `html`-mall, så att provet läser texten som sidan visar den. */
const KODNING: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function htmlKodad(text: string): string {
  return text.replace(/[&<>"']/g, (t) => KODNING[t]!);
}

// ---------------------------------------------------------------------------
// Skrivformerna — en sluten lista, minst en form per ord i kriterium 1
// ---------------------------------------------------------------------------

interface Skrivform {
  ord: string;
  tabell: string;
  form: string;
  sql: string;
  /** Läses inne i varje `it`, aldrig när listan byggs: riggen finns inte då. */
  parametrar: () => unknown[];
}

let T: Uppdrag;
let anteckningId = '';
let bedomningId = '';
let signalId = '';
const ANTECKNING = 'Ringde Karin om ILT:s momskod & rättade tre fakturor <ca 40 min>';

const FORMER: readonly Skrivform[] = [
  { ord: 'baseline', tabell: 'contract_parts', form: 'INSERT i contract_parts',
    sql: `INSERT INTO contract_parts (company_id, contract_id, code, name, valid_from)
          VALUES ($1, $2, 'TRB', 'Fas TRB', DATE '2026-02-01')`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'baseline', tabell: 'uppdrag_scopelinje', form: 'INSERT i uppdrag_scopelinje',
    sql: `INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text) VALUES ($1, $2, 'innanfor', 'Ingår')`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'register', tabell: 'uppdrag_leverabel_handelse', form: 'INSERT i uppdrag_leverabel_handelse',
    sql: `INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, till, bekraftat_av)
          VALUES ($1, $2, $3, 'pagar', 'riggning')`,
    parametrar: () => [companyId, T.avtalId, T.leverabler.L1] },
  { ord: 'register', tabell: 'uppdrag_registerkopia', form: 'INSERT i uppdrag_registerkopia',
    sql: `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
          VALUES ($1, $2, (SELECT COALESCE(max(registerversion), 0) + 1 FROM uppdrag_registerkopia WHERE contract_id = $2),
                  'fryst text', '[]'::jsonb, $3)`,
    parametrar: () => [companyId, T.avtalId, 'a'.repeat(64)] },
  { ord: 'register', tabell: 'uppdrag_leverabel', form: 'UPDATE av uppdrag_leverabel.status',
    sql: `UPDATE uppdrag_leverabel SET status = 'pagar' WHERE id = $1`,
    parametrar: () => [T.leverabler.L1] },
  { ord: 'bedömning', tabell: 'uppdrag_bedomning', form: 'INSERT i uppdrag_bedomning',
    sql: `INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska)
          VALUES ($1, $2, DATE '2026-02-01', DATE '2026-02-28', 'risk', true)`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'bedömning', tabell: 'uppdrag_bedomningsbegaran', form: 'INSERT i uppdrag_bedomningsbegaran',
    sql: 'INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av) VALUES ($1, $2, $3)',
    parametrar: () => [companyId, T.avtalId, user.userId] },
  { ord: 'signaler', tabell: 'uppdrag_scopesignal', form: 'INSERT i uppdrag_scopesignal',
    sql: `INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras) VALUES ($1, $2, 'även')`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'avgöranden', tabell: 'uppdrag_scopeavgorande', form: 'INSERT i uppdrag_scopeavgorande',
    sql: `INSERT INTO uppdrag_scopeavgorande (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar)
          VALUES ($1, $2, $3, (SELECT COALESCE(max(lopnummer), 0) + 1 FROM uppdrag_scopeavgorande WHERE signal_id = $3),
                  'innanfor', $4, now())`,
    parametrar: () => [companyId, T.avtalId, signalId, user.userId] },
  { ord: 'mått', tabell: 'uppdrag_matt', form: 'INSERT i uppdrag_matt',
    sql: `INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage)
          VALUES ($1, $2, 'Mått TR b', 'harleds_ej', 'harleds_ej')`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'mått', tabell: 'contracts', form: 'UPDATE av contracts.bedomning_intervall_dagar',
    sql: 'UPDATE contracts SET bedomning_intervall_dagar = 14 WHERE id = $1',
    parametrar: () => [T.avtalId] },
  { ord: 'anteckningar', tabell: 'uppdrag_anteckning', form: 'INSERT i uppdrag_anteckning',
    sql: `INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av)
          VALUES ($1, $2, 'Skriven efter avslutet', $3)`,
    parametrar: () => [companyId, T.avtalId, user.userId] },
];

/** Tabellerna i TR b:s lista, härledda ur formerna i stället för uppräknade en gång till. */
const TABELLER = [...new Set(FORMER.map((f) => f.tabell))];

/** Radantalet för T per tabell, läst som rollen `app` — den roll API:t läser med. */
async function radantal(): Promise<Record<string, number>> {
  return withTenantTransaction(user.userId, companyId, async (c) => {
    const antal: Record<string, number> = {};
    for (const tabell of TABELLER) {
      const villkor = tabell === 'contracts' ? 'id = $2' : 'contract_id = $2';
      antal[tabell] = (await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND ${villkor}`,
        [companyId, T.avtalId],
      )).rows[0]!.n;
    }
    return antal;
  });
}

let fore: Record<string, number> = {};
let efter: Record<string, number> = {};

beforeAll(async () => {
  user = await registerUser('avslutslaset');
  companyId = await createCompany(user.token, 'Avslutslåset AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });

  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303]).toContain(login.status);

  // T: ett eget uppdrag i ett eget bolag, avslutat genom åtgärden och Davids ja.
  T = await nyttUppdrag('T', { L1: 'godkand', L2: 'godkand' });

  // Historiken skrivs medan uppdraget är öppet, genom åtgärderna, som människan.
  anteckningId = (await ok('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: ANTECKNING })).id as string;
  bedomningId = (await ok('satt_bedomning', {
    contract_id: T.avtalId, period_start: '2026-01-01', period_slut: '2026-01-31', lage: 'pa_spar',
  })).id as string;
  signalId = (await ok('tand_scopesignal', { contract_id: T.avtalId, fras: 'kan ni även' })).id as string;
  expect(anteckningId && bedomningId && signalId, 'riggens id:n saknas').toBeTruthy();

  fore = await radantal();
  await avsluta(T);
  // Direkt efter avslutet och före varje skrivförsök, så att TR d inte beror
  // på i vilken ordning fallen körs.
  efter = await radantal();
});

// ---------------------------------------------------------------------------
// Task 1: triggern per tabell, skrivningarna och läsbarheten
// ---------------------------------------------------------------------------

/** Tabellerna som saknar avslutstriggern, sorterade. */
function utanTrigger(alla: readonly string[], medTrigger: readonly string[]): string[] {
  const med = new Set(medTrigger);
  return alla.filter((t) => !med.has(t)).sort();
}

const SRC = new URL('../src/', import.meta.url);
async function kallfiler(): Promise<Map<string, string>> {
  const namn = (await readdir(SRC, { recursive: true })).filter((n) => n.endsWith('.ts')).sort();
  const filer = new Map<string, string>();
  for (const n of namn) filer.set(n.replaceAll('\\', '/'), await readFile(new URL(n, SRC), 'utf8'));
  return filer;
}

type Traffar = Array<[string, number]>;

/**
 * De tre formerna som en sats i huset skriver en kolumn med, räknade per fil:
 * tilldelningen i en SET-lista (var i listan den än står), kolumnnamnet ensamt
 * i ett strängliteral (en tillåtelselista eller en byggd kolumnlista) och en
 * INSERT i `contracts` som nämner kolumnen före nästa semikolon eller backtick.
 */
function skrivare(filer: ReadonlyMap<string, string>): { tilldelning: Traffar; strang: Traffar; insert: Traffar } {
  const rakna = (monster: RegExp): Traffar => [...filer]
    .map(([fil, text]): [string, number] => [fil, (text.match(monster) ?? []).length])
    .filter(([, n]) => n > 0);
  return {
    tilldelning: rakna(/avslutat_med_oppna\s*=/g),
    strang: rakna(/(['"])avslutat_med_oppna\1/g),
    insert: rakna(/INSERT\s+INTO\s+contracts\b[^;`]*avslutat_med_oppna/gi),
  };
}

describe('TR triggern per tabell, skrivningarna och läsbarheten', () => {
  it('TR a varje uppdrag_*-tabell har avslutstriggern utom exakt tre, och anteckningen har den', async () => {
    const katalog = await withAdmin(async (c) => (await c.query<{ tabell: string; har: boolean }>(
      `SELECT k.relname AS tabell,
              EXISTS (SELECT 1 FROM pg_trigger t
                       WHERE t.tgrelid = k.oid AND NOT t.tgisinternal
                         AND t.tgfoid = 'vagrar_skrivning_pa_avslutat'::regproc::oid) AS har
         FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace
        WHERE n.nspname = 'public' AND k.relkind = 'r' AND left(k.relname, 8) = 'uppdrag_'
        ORDER BY k.relname`,
    )).rows);
    const alla = katalog.map((r) => r.tabell);
    const medTrigger = katalog.filter((r) => r.har).map((r) => r.tabell);
    const UNDANTAG = ['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot'];
    // Undantaget är inte tomt: alla tre finns i katalogen.
    expect(alla).toEqual(expect.arrayContaining(UNDANTAG));
    expect(utanTrigger(alla, medTrigger)).toEqual(UNDANTAG);

    const handelser = await withAdmin(async (c) => (await c.query<{
      event_manipulation: string; action_timing: string; action_orientation: string;
    }>(
      `SELECT event_manipulation, action_timing, action_orientation FROM information_schema.triggers
        WHERE trigger_name = 'uppdrag_anteckning_vagrar_avslutat' ORDER BY event_manipulation`,
    )).rows);
    expect(handelser.map((h) => h.event_manipulation)).toEqual(['DELETE', 'INSERT', 'UPDATE']);
    for (const h of handelser) {
      expect(h.action_timing).toBe('BEFORE');
      expect(h.action_orientation).toBe('ROW');
    }

    // Negativ kontroll: en planterad tabell utan triggern fälls av samma hjälpare.
    expect(utanTrigger([...alla, 'uppdrag_planterad'], medTrigger)).toContain('uppdrag_planterad');
  });

  // Varje form som ägarrollen, så att det är avslutstriggern som fäller och
  // inte rättigheterna. Övriga värden är giltiga.
  for (const f of FORMER) {
    it(`TR b ${f.ord}: ${f.form}`, async () => {
      await expect(withAdmin((c) => c.query(f.sql, f.parametrar()))).rejects.toThrow(/uppdraget är avslutat/);
    });
  }

  it('TR b register: T:s leverabel står kvar i godkand efter formerna', async () => {
    expect(await withAdmin(async (c) => (await c.query<{ status: string }>(
      'SELECT status FROM uppdrag_leverabel WHERE id = $1', [T.leverabler.L1],
    )).rows[0]!.status)).toBe('godkand');
  });

  it('TR d hela historiken går att läsa efter avslutet, som app och på sidorna', async () => {
    // Varje antal lästes utan fel som `app` före och efter avslutet.
    expect(Object.keys(fore).sort()).toEqual([...TABELLER].sort());
    expect(efter).toEqual(fore);
    // Läsningen jämför inte noll med noll.
    for (const t of ['uppdrag_anteckning', 'uppdrag_bedomning', 'uppdrag_scopesignal']) {
      expect(fore[t], t).toBeGreaterThanOrEqual(1);
    }

    const bas = `/app/c/${companyId}/projects/${T.projektId}`;
    for (const sida of ['', '/laget', '/leveranserna', '/kontraktet', '/bedomning']) {
      const res = await ua.get(`${bas}${sida}`);
      expect(res.status, `${bas}${sida}: ${res.text.slice(0, 300)}`).toBe(200);
    }
    // Raden syns, den räknas inte bara.
    const laget = await ua.get(`${bas}/laget`);
    expect(laget.text).toContain(htmlKodad(ANTECKNING));
  });

  it('TR h den enda skrivaren av avslutat_med_oppna är avslutet', async () => {
    const filer = await kallfiler();
    expect(filer.size).toBeGreaterThanOrEqual(100);
    expect(skrivare(filer)).toEqual({
      tilldelning: [['services/uppdragAvslut.ts', 1]],
      strang: [],
      insert: [],
    });

    // Negativa kontroller: en planterad andra skrivare i var och en av formerna fälls.
    const plantera = (fil: string, text: string) => skrivare(new Map([...filer, [fil, text]]));
    expect(plantera('services/planterad.ts',
      "await client.query('UPDATE contracts SET notes = $1, avslutat_med_oppna = $2 WHERE id = $3', [a, b, c]);")
      .tilldelning).toEqual([['services/uppdragAvslut.ts', 1], ['services/planterad.ts', 1]]);
    expect(plantera('services/planterad.ts', "const TILLATNA = ['notes', 'avslutat_med_oppna'] as const;")
      .strang).toEqual([['services/planterad.ts', 1]]);
    expect(plantera('services/planterad.ts',
      'await client.query(`INSERT INTO contracts (company_id, project_id, name, avslutat_med_oppna) VALUES ($1, $2, $3, $4)`);')
      .insert).toEqual([['services/planterad.ts', 1]]);
  });

  it('TR h migrationen avslut tål att köras igen, och kolumnen är fryst historik', async () => {
    const m = (await loadMigrations()).filter((x) => x.name === 'avslut');
    expect(m, 'migrationen avslut saknas').toHaveLength(1);
    // En enda fråga utan parametrar, som Postgres kör i en implicit transaktion.
    await withAdmin((c) => c.query(m[0]!.sql));
    const triggrar = await withAdmin(async (c) => (await c.query(
      "SELECT tgname FROM pg_trigger WHERE tgname = 'uppdrag_anteckning_vagrar_avslutat' AND NOT tgisinternal",
    )).rows);
    expect(triggrar).toHaveLength(1);

    const kolumn = await withAdmin(async (c) => (await c.query<{ typ: string; attnotnull: boolean; kommentar: string | null }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS typ, a.attnotnull, col_description(a.attrelid, a.attnum) AS kommentar
         FROM pg_attribute a WHERE a.attrelid = 'contracts'::regclass AND a.attname = 'avslutat_med_oppna'`,
    )).rows);
    expect(kolumn).toHaveLength(1);
    expect(kolumn[0]!.typ).toBe('text[]');
    expect(kolumn[0]!.attnotnull).toBe(false);
    expect(kolumn[0]!.kommentar ?? '').toMatch(/^FRYST HISTORIK\./);
    expect(kolumn[0]!.kommentar).toContain('Story 8.2');
  });

  // Sist i blocket: går en utflyttning igenom i den röda körningen ska den inte
  // hinna flytta T:s rader före TR b och TR d.
  it('TR e en rad kan varken flyttas ut ur eller in i ett avslutat uppdrag', async () => {
    // Koden får inte vara L1 eller L2: (contract_id, kod) är unik, och då hade
    // utflyttningen fallit på nyckeln i stället för på triggern.
    const U = await nyttUppdrag('U', { LU: 'godkand' });

    // Vakterna först: inflyttningen och en UPDATE där båda kopplingarna är öppna.
    await expect(withAdmin((c) => c.query(
      'UPDATE uppdrag_leverabel SET contract_id = $1 WHERE id = $2', [T.avtalId, U.leverabler.LU],
    ))).rejects.toThrow(/uppdraget är avslutat/);
    const oppen = await withTenantTransaction(user.userId, companyId, async (c) => (await c.query(
      'UPDATE uppdrag_leverabel SET status = status WHERE id = $1', [U.leverabler.LU],
    )).rowCount);
    expect(oppen).toBe(1);

    // Ut, ägarrollen: anteckningen.
    await expect(withAdmin((c) => c.query(
      'UPDATE uppdrag_anteckning SET contract_id = $1 WHERE id = $2', [U.avtalId, anteckningId],
    ))).rejects.toThrow(/uppdraget är avslutat/);
    // Ut, rollen `app`, som har UPDATE på tabellen: det är triggern som fäller.
    await expect(withTenantTransaction(user.userId, companyId, (c) => c.query(
      'UPDATE uppdrag_leverabel SET contract_id = $1 WHERE id = $2', [U.avtalId, T.leverabler.L1],
    ))).rejects.toThrow(/uppdraget är avslutat/);

    const lage = await withAdmin(async (c) => ({
      anteckning: (await c.query<{ contract_id: string }>(
        'SELECT contract_id FROM uppdrag_anteckning WHERE id = $1', [anteckningId])).rows[0]!.contract_id,
      L1: (await c.query<{ contract_id: string }>(
        'SELECT contract_id FROM uppdrag_leverabel WHERE id = $1', [T.leverabler.L1])).rows[0]!.contract_id,
      LU: (await c.query<{ contract_id: string }>(
        'SELECT contract_id FROM uppdrag_leverabel WHERE id = $1', [U.leverabler.LU])).rows[0]!.contract_id,
    }));
    expect(lage).toEqual({ anteckning: T.avtalId, L1: T.avtalId, LU: U.avtalId });
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Task 2: anteckningen och åtgärderna på ett avslutat uppdrag
// ---------------------------------------------------------------------------

/** Panelen Övrigt, från dess rubrik till närmaste `</section>` — samma avgränsning som Lägets formulärprov. */
function ovrigtpanel(laget: string): string {
  const delar = laget.split('aria-labelledby="kort-ovrigt"');
  expect(delar.length, 'Läget saknar panelen Övrigt').toBeGreaterThan(1);
  return delar[1]!.split('</section>')[0]!;
}

/** T:s anteckningar, bedömningar och signaler, rakt ur tabellerna. */
async function historiken(): Promise<Record<string, number>> {
  return withAdmin(async (c) => {
    const antal: Record<string, number> = {};
    for (const tabell of ['uppdrag_anteckning', 'uppdrag_bedomning', 'uppdrag_scopesignal']) {
      antal[tabell] = (await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`, [companyId, T.avtalId],
      )).rows[0]!.n;
    }
    return antal;
  });
}

describe('TR anteckningen och åtgärderna på ett avslutat uppdrag', () => {
  it('TR c anteckningen svarar uppdrag_avslutat, och Läget visar beskedet i stället för formuläret', async () => {
    const bas = `/app/c/${companyId}/projects`;
    const fore = await historiken();

    // Vakterna först. Bedömningen och signalen har ingen egen prövning: det är
    // triggerns svar, och inget annat 409.
    for (const [namn, kropp] of [
      ['satt_bedomning', { contract_id: T.avtalId, period_start: '2026-02-01', period_slut: '2026-02-28', lage: 'risk' }],
      ['tand_scopesignal', { contract_id: T.avtalId, fras: 'kan ni också' }],
    ] as const) {
      const res = await act(namn, kropp);
      expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(409);
      expect(res.body.error, namn).toBe('rule_violation');
    }
    // Negativ kontroll: på det öppna uppdraget Ö står formuläret kvar, utan
    // beskedet. Avgränsningen och villkoret skiljer alltså de två lägena.
    const O = await nyttUppdrag('Ö', {});
    const lagetO = await ua.get(`${bas}/${O.projektId}/laget`);
    expect(lagetO.status, lagetO.text.slice(0, 300)).toBe(200);
    const panelO = ovrigtpanel(lagetO.text);
    expect(panelO).toContain('<textarea name="text"');
    expect(panelO).not.toContain('Anteckningsloggen är läsbar');

    // Anteckningen genom REST: tjänstens eget besked före INSERT.
    const rest = await act('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: 'Skriven efter avslutet' });
    expect(rest.status, JSON.stringify(rest.body)).toBe(409);
    expect(rest.body.error).toBe('uppdrag_avslutat');

    // En post från en flik som öppnades före avslutet leder tillbaka med beskedet.
    const post = await ua.post(`${bas}/${T.projektId}/laget`).type('form')
      .send({ contract_id: T.avtalId, text: 'Från en gammal flik' });
    expect(post.status, post.text.slice(0, 300)).toBe(302);
    const plats = String(post.headers.location ?? '');
    expect(plats.startsWith(`${bas}/${T.projektId}/laget`), plats).toBe(true);
    expect(new URLSearchParams(plats.split('?')[1] ?? '').get('fel') ?? '').toContain('Anteckningsloggen är läsbar');

    // Ett stängt uppdrag svarar med samma besked oavsett text.
    const blank = await act('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: '   ' });
    expect(blank.status, JSON.stringify(blank.body)).toBe(409);
    expect(blank.body.error).toBe('uppdrag_avslutat');

    // Ingen av vägarna lämnade någon rad.
    expect(await historiken()).toEqual(fore);

    // Panelen på T: raderna står kvar, formuläret är borta och beskedet står i dess ställe.
    const lagetT = await ua.get(`${bas}/${T.projektId}/laget`);
    expect(lagetT.status, lagetT.text.slice(0, 300)).toBe(200);
    const panelT = ovrigtpanel(lagetT.text);
    expect(panelT).not.toContain('<form');
    expect(panelT).not.toContain('<textarea');
    expect(panelT).toContain('Anteckningsloggen är läsbar men tar inte emot fler rader');
    expect(panelT).toContain(htmlKodad(ANTECKNING));

    // Tomläget på ett stängt uppdrag utan rader pekar på ett id som finns på sidan.
    const S = await nyttUppdrag('S', { LS: 'godkand' });
    await avsluta(S);
    const lagetS = await ua.get(`${bas}/${S.projektId}/laget`);
    expect(lagetS.status, lagetS.text.slice(0, 300)).toBe(200);
    const panelS = ovrigtpanel(lagetS.text);
    expect(panelS).toContain('data-tomlage="ovrigt_inga"');
    expect(panelS).toContain('href="#anteckningar-stangda"');
    expect(panelS).toContain('id="anteckningar-stangda"');
    expect(panelS).toContain('Uppdraget avslutades utan att någon rad skrevs');
    expect(panelS).not.toContain('<form');
    expect(panelS).not.toContain('<textarea');
    expect(panelS).not.toContain('href="#anteckning-text"');
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Task 3: dokumentationen
// ---------------------------------------------------------------------------

describe('DK dokumentationen', () => {
  it('DK a åtgärden, arkitekturen och sessionsloggen speglar spärren', async () => {
    const root = new URL('../../', import.meta.url);
    const actions = await readFile(new URL('docs/MCP_ACTIONS.md', root), 'utf8');
    const arkitektur = await readFile(new URL('docs/ARKITEKTUR.md', root), 'utf8');
    const status = await readFile(new URL('docs/STATUS.md', root), 'utf8');

    // Anteckningsavsnittet, från rubriken till nästa rad som börjar med `### `.
    const start = actions.indexOf('### Övrigt — anteckningsloggen (överlämning #268)');
    expect(start).toBeGreaterThan(-1);
    const nasta = actions.indexOf('\n### ', start);
    const avsnitt = actions.slice(start, nasta === -1 ? undefined : nasta);
    expect(avsnitt).toContain('uppdrag_avslutat');
    expect(avsnitt).toContain('uppdrag_anteckning_vagrar_avslutat');

    // Avslutsstycket, till nästa tomrad.
    const borjan = arkitektur.indexOf('**Avslutet (FR-8, B-17, Story 8.1).**');
    expect(borjan).toBeGreaterThan(-1);
    const slut = arkitektur.indexOf('\n\n', borjan);
    const stycke = arkitektur.slice(borjan, slut === -1 ? undefined : slut);
    for (const ord of ['uppdrag_anteckning', 'uppdrag_dokumentrot', 'ompekning', 'FRYST HISTORIK']) {
      expect(stycke, ord).toContain(ord);
    }

    // Vilken rad som helst i loggen: en senare berättelses rad överst fäller inte fallet.
    const logg = status.slice(status.indexOf('## Sessionslogg (nyaste överst — FYLL PÅ HÄR)'));
    expect(logg.split('\n').some((l) => l.startsWith('- **') && l.includes('8-3-avslutet'))).toBe(true);
  });
});
