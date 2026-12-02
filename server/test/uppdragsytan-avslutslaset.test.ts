// Story 8.3: ett avslutat uppdrag tar inte emot någon skrivning, inte heller en
// anteckning, och hela historiken går att läsa. Riskerna är en `uppdrag_*`-tabell
// utan avslutstriggern, en skrivväg som tjänsten släpper igenom och ett
// skrivskydd som också stänger läsningen. Katalogen, ägarrollen, REST, vyn och
// rollen `app` provas.
import { readdir, readFile } from 'node:fs/promises';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withTenantTransaction } from '../src/db/tx.js';
import { loadMigrations } from '../src/db/migrate.js';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const verkstallLogg = vi.spyOn(console, 'error');
afterAll(() => verkstallLogg.mockRestore());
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
 * Ett eget uppdrag med ett fryst avtal och leverabler i `godkand`. Leverablerna
 * seedas som ägarrollen, som i förlagan: importen föder `ej_paborjad`, och vägen
 * därifrån hör inte till den här berättelsen.
 */
async function nyttUppdrag(namn: string, koder: readonly string[]): Promise<Uppdrag> {
  const projektId = (await ok('create_project', { name: `Uppdrag ${namn}` })).id as string;
  const avtalId = (await ok('skapa_uppdrag', {
    project_id: projektId, name: namn, signed_date: '2026-01-01',
  })).contract_id as string;
  const leverabler: Record<string, string> = {};
  await withAdmin(async (c) => {
    for (const kod of koder) {
      leverabler[kod] = (await c.query<{ id: string }>(
        `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
         VALUES ($1, $2, $3, $4, 'godkand') RETURNING id`,
        [companyId, avtalId, kod, `§4.${kod}`],
      )).rows[0]!.id;
    }
  });
  return { projektId, avtalId, leverabler };
}

/** Avslutet som David tar det: förslaget köas, och godkännandet stänger. */
async function avsluta(u: Uppdrag): Promise<void> {
  const svar = await godkann(await begar('avsluta_uppdrag', { project_id: u.projektId }));
  expect(svar.status, `avsluta_uppdrag (godkännande): ${JSON.stringify(svar.body)}`).toBe(200);
  expect((svar.body.result as { status: string }).status).toBe('closed');
  expect(await projektstatus(u.projektId)).toBe('closed');
}

// ---------------------------------------------------------------------------
// Riggen: uppdraget T, skrivet i medan det var öppet och sedan avslutat
// ---------------------------------------------------------------------------

let T: Uppdrag;
let anteckningId = '';
let signalId = '';
const ANTECKNINGSTEXT = 'Samtal med Karin & Eva om "fas 2", ca 40 min.';

/**
 * Kriteriets skrivningar, en sluten lista med minst en form per ord. Satserna
 * körs som ägarrollen: `app` saknar UPDATE och DELETE på flera av tabellerna,
 * och då hade rättigheten fällt skrivningen före triggern. Parametrarna läses
 * när fallet körs, aldrig när listan byggs — riggen finns först efter beforeAll.
 */
interface Skrivning { ord: string; tabell: string; form: string; sql: string; parametrar: () => unknown[] }
const SKRIVNINGAR: readonly Skrivning[] = [
  { ord: 'baseline', tabell: 'contract_parts', form: 'INSERT av en ny avtalsdel',
    sql: `INSERT INTO contract_parts (company_id, contract_id, code, name, valid_from)
          VALUES ($1, $2, 'TRB', 'Fas efter avslutet', '2026-03-01')`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'baseline', tabell: 'uppdrag_scopelinje', form: 'INSERT av en scopelinje',
    sql: `INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text)
          VALUES ($1, $2, 'innanfor', 'Ingår efter avslutet')`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'register', tabell: 'uppdrag_leverabel_handelse', form: 'INSERT av en händelse',
    sql: `INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, till, bekraftat_av)
          VALUES ($1, $2, $3, 'pagar', 'riggning')`,
    parametrar: () => [companyId, T.avtalId, T.leverabler.L1] },
  { ord: 'register', tabell: 'uppdrag_registerkopia', form: 'INSERT av en registerkopia',
    sql: `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
          VALUES ($1, $2,
                  (SELECT COALESCE(max(registerversion), 0) + 1 FROM uppdrag_registerkopia
                    WHERE company_id = $1 AND contract_id = $2),
                  'Registret efter avslutet', '[]'::jsonb, repeat('a', 64))`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'register', tabell: 'uppdrag_leverabel', form: 'UPDATE av leverabelns status',
    sql: `UPDATE uppdrag_leverabel SET status = 'pagar' WHERE company_id = $1 AND id = $2`,
    parametrar: () => [companyId, T.leverabler.L1] },
  { ord: 'bedömning', tabell: 'uppdrag_bedomning', form: 'INSERT av en bedömning',
    sql: `INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska)
          VALUES ($1, $2, DATE '2026-02-01', DATE '2026-02-28', 'pa_spar', true)`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'bedömning', tabell: 'uppdrag_bedomningsbegaran', form: 'INSERT av en begäran',
    sql: `INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av) VALUES ($1, $2, $3)`,
    parametrar: () => [companyId, T.avtalId, user.userId] },
  { ord: 'signaler', tabell: 'uppdrag_scopesignal', form: 'INSERT av en signal',
    sql: `INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras) VALUES ($1, $2, 'även efter avslutet')`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'avgöranden', tabell: 'uppdrag_scopeavgorande', form: 'INSERT av ett avgörande',
    sql: `INSERT INTO uppdrag_scopeavgorande
            (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar)
          VALUES ($1, $2, $3,
                  (SELECT COALESCE(max(lopnummer), 0) + 1 FROM uppdrag_scopeavgorande
                    WHERE company_id = $1 AND signal_id = $3),
                  'innanfor', $4, now())`,
    parametrar: () => [companyId, T.avtalId, signalId, user.userId] },
  { ord: 'mått', tabell: 'uppdrag_matt', form: 'INSERT av ett mått',
    sql: `INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage)
          VALUES ($1, $2, 'Mått efter avslutet', 'harleds_ej', 'harleds_ej')`,
    parametrar: () => [companyId, T.avtalId] },
  // `contracts` saknar `contract_id`, så rytmen har en egen trigger ur 0095 med
  // samma inledning i meddelandet.
  { ord: 'mått', tabell: 'contracts', form: 'UPDATE av rytmens intervall',
    sql: 'UPDATE contracts SET bedomning_intervall_dagar = 14 WHERE company_id = $1 AND id = $2',
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'anteckningar', tabell: 'uppdrag_anteckning', form: 'INSERT av en anteckning',
    sql: `INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av)
          VALUES ($1, $2, 'Rad efter avslutet', $3)`,
    parametrar: () => [companyId, T.avtalId, user.userId] },
];

/** Tabellerna i listan ovan, i listans ordning. */
const RAKNADE = [...new Set(SKRIVNINGAR.map((s) => s.tabell))];

/** T:s rader per tabell, lästa som rollen `app` — den roll vyn och REST läser med. */
async function radantal(avtalId: string): Promise<Record<string, number>> {
  return withTenantTransaction(user.userId, companyId, async (c) => {
    const antal: Record<string, number> = {};
    for (const tabell of RAKNADE) {
      const villkor = tabell === 'contracts' ? 'id = $2' : 'contract_id = $2';
      antal[tabell] = (await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND ${villkor}`, [companyId, avtalId],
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

  T = await nyttUppdrag('T', ['L1', 'L2']);

  // Medan T är öppet skriver människan genom åtgärderna, som David gör.
  anteckningId = (await ok('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: ANTECKNINGSTEXT })).id as string;
  expect(anteckningId).toMatch(/^[0-9a-f-]{36}$/);
  const bedomning = await ok('satt_bedomning', {
    contract_id: T.avtalId, period_start: '2026-01-01', period_slut: '2026-01-31', lage: 'pa_spar',
  });
  expect(bedomning.id).toMatch(/^[0-9a-f-]{36}$/);
  signalId = (await ok('tand_scopesignal', { contract_id: T.avtalId, fras: 'även' })).id as string;
  expect(signalId).toMatch(/^[0-9a-f-]{36}$/);

  fore = await radantal(T.avtalId);
  await avsluta(T);
  efter = await radantal(T.avtalId);
});

// ---------------------------------------------------------------------------
// Task 1: triggern per tabell, skrivningarna, läsbarheten och migrationen
// ---------------------------------------------------------------------------

/** De enda `uppdrag_*`-tabellerna utan avslutstriggern, med skälet i B-1 och FR-43. */
const UNDANTAGNA = ['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot'] as const;

/** Tabellerna i `alla` som saknas i `medTrigger`, sorterade. */
function utanTrigger(alla: readonly string[], medTrigger: readonly string[]): string[] {
  return alla.filter((t) => !medTrigger.includes(t)).sort();
}

const SRC = new URL('../src/', import.meta.url);
async function kallfiler(): Promise<Map<string, string>> {
  const namn = (await readdir(SRC, { recursive: true })).filter((n) => n.endsWith('.ts')).sort();
  const filer = new Map<string, string>();
  for (const n of namn) filer.set(n.replaceAll('\\', '/'), await readFile(new URL(n, SRC), 'utf8'));
  return filer;
}

/**
 * De tre former en sats i huset skriver en kolumn med: tilldelningen i en
 * SET-lista, kolumnnamnet ensamt i ett strängliteral (en tillåtelselista eller
 * en byggd kolumnlista) och en INSERT i `contracts` som nämner kolumnen.
 */
const SKRIVFORMER = {
  tilldelning: /avslutat_med_oppna\s*=/g,
  strang: /(['"])avslutat_med_oppna\1/g,
  insert: /INSERT\s+INTO\s+contracts\b[^;`]*?avslutat_med_oppna/gi,
} as const;
type Skrivform = keyof typeof SKRIVFORMER;

/** Per form: filerna med träffar och antalet, sorterade på sökvägen. */
function skrivare(filer: ReadonlyMap<string, string>): Record<Skrivform, Array<[string, number]>> {
  const traffar: Record<Skrivform, Array<[string, number]>> = { tilldelning: [], strang: [], insert: [] };
  for (const [namn, text] of [...filer].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    for (const form of Object.keys(SKRIVFORMER) as Skrivform[]) {
      const n = [...text.matchAll(SKRIVFORMER[form])].length;
      if (n > 0) traffar[form].push([namn, n]);
    }
  }
  return traffar;
}

describe('TR triggern per tabell, skrivningarna och läsbarheten', () => {
  it('TR a varje uppdrag_*-tabell kör avslutstriggern utom exakt de tre undantagen', async () => {
    const rader = await withAdmin(async (c) => (await c.query<{ tabell: string; har_triggern: boolean }>(
      `SELECT c.relname AS tabell,
              EXISTS (SELECT 1 FROM pg_trigger t
                       WHERE t.tgrelid = c.oid AND NOT t.tgisinternal
                         AND t.tgfoid = 'vagrar_skrivning_pa_avslutat'::regproc) AS har_triggern
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND left(c.relname, 8) = 'uppdrag_'
        ORDER BY c.relname`,
    )).rows);
    const alla = rader.map((r) => r.tabell);
    const med = rader.filter((r) => r.har_triggern).map((r) => r.tabell);

    // Undantaget är aldrig tomt: alla tre finns, och inget annat saknar triggern.
    for (const u of UNDANTAGNA) expect(alla, u).toContain(u);
    expect(utanTrigger(alla, med)).toEqual([...UNDANTAGNA]);
    // Kriteriets namngivna tabeller, bland dem anteckningen som saknade den.
    for (const t of ['uppdrag_anteckning', 'uppdrag_scopeavgorande', 'uppdrag_bedomningsbegaran', 'uppdrag_registerkopia']) {
      expect(med, t).toContain(t);
    }

    const handelser = await withAdmin(async (c) => (await c.query<{
      event_manipulation: string; action_timing: string; action_orientation: string;
    }>(
      `SELECT event_manipulation, action_timing, action_orientation FROM information_schema.triggers
        WHERE trigger_schema = 'public' AND trigger_name = 'uppdrag_anteckning_vagrar_avslutat'
          AND event_object_table = 'uppdrag_anteckning'
        ORDER BY event_manipulation`,
    )).rows);
    expect(handelser.map((h) => h.event_manipulation)).toEqual(['DELETE', 'INSERT', 'UPDATE']);
    for (const h of handelser) {
      expect(h.action_timing).toBe('BEFORE');
      expect(h.action_orientation).toBe('ROW');
    }

    // Negativ kontroll: en ny tabell utan triggern fälls av hjälparen.
    expect(utanTrigger([...alla, 'uppdrag_planterad'], med)).toEqual([...UNDANTAGNA, 'uppdrag_planterad'].sort());
  });

  for (const s of SKRIVNINGAR) {
    it(`TR b ${s.ord}: ${s.form} i ${s.tabell} fälls av triggern`, async () => {
      await expect(withAdmin((c) => c.query(s.sql, s.parametrar()))).rejects.toThrow(/uppdraget är avslutat/);
    });
  }

  it('TR b efteråt: T:s leverabel står kvar i godkand', async () => {
    const status = await withAdmin(async (c) => (await c.query<{ status: string }>(
      'SELECT status FROM uppdrag_leverabel WHERE id = $1', [T.leverabler.L1],
    )).rows[0]!.status);
    expect(status).toBe('godkand');
  });

  it('TR d historiken är läsbar: samma rader före och efter avslutet, och fem sidor öppnas', async () => {
    expect(Object.keys(fore)).toEqual(RAKNADE);
    expect(efter).toEqual(fore);
    // Läsningen jämför inte noll med noll: riggen skrev genom åtgärderna.
    for (const t of ['uppdrag_anteckning', 'uppdrag_bedomning', 'uppdrag_scopesignal']) {
      expect(fore[t], t).toBeGreaterThanOrEqual(1);
    }

    const bas = `/app/c/${companyId}/projects/${T.projektId}`;
    for (const sida of ['', '/laget', '/leveranserna', '/kontraktet', '/bedomning']) {
      const res = await ua.get(`${bas}${sida}`);
      expect(res.status, `${sida || '/'}: ${res.text.slice(0, 200)}`).toBe(200);
    }
    const laget = (await ua.get(`${bas}/laget`)).text;
    expect(laget).toContain('Samtal med Karin &amp; Eva om &quot;fas 2&quot;, ca 40 min.');
  });

  it('TR h migrationen tål en omkörning, och kolumnen är fryst historik med en enda skrivare', async () => {
    const migrationer = (await loadMigrations()).filter((m) => m.name === 'avslut');
    expect(migrationer).toHaveLength(1);
    await withAdmin((c) => c.query(migrationer[0]!.sql));
    const triggrar = await withAdmin(async (c) => (await c.query(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'uppdrag_anteckning'::regclass AND tgname = 'uppdrag_anteckning_vagrar_avslutat'`,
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

    // Den enda skrivaren är avslutets UPDATE.
    const filer = await kallfiler();
    expect(skrivare(filer)).toEqual({
      tilldelning: [['services/uppdragAvslut.ts', 1]],
      strang: [],
      insert: [],
    });

    // Negativa kontroller: en planterad andra skrivare per form fälls.
    const planterad = new Map(filer);
    planterad.set('planterad/tilldelning.ts',
      "await client.query('UPDATE contracts SET notes = $1, avslutat_med_oppna = $2 WHERE id = $3', [a, b, c]);");
    planterad.set('planterad/strang.ts', "const TILLATNA = ['notes', 'avslutat_med_oppna'] as const;");
    planterad.set('planterad/insert.ts',
      'await client.query(`INSERT INTO contracts (company_id, project_id, name, avslutat_med_oppna) VALUES ($1, $2, $3, $4)`);');
    expect(skrivare(planterad)).toEqual({
      tilldelning: [['planterad/tilldelning.ts', 1], ['services/uppdragAvslut.ts', 1]],
      strang: [['planterad/strang.ts', 1]],
      insert: [['planterad/insert.ts', 1]],
    });
  });

  // Sist i blocket: går en utflyttning igenom i den röda körningen ska den inte
  // hinna flytta T:s rader före TR b och TR d.
  it('TR e en rad kan varken flyttas ut ur eller in i ett avslutat uppdrag', async () => {
    // Koden är inte L1 eller L2: (contract_id, kod) är unik, och en krock hade
    // fällt utflyttningen på nyckeln i stället för på triggern.
    const U = await nyttUppdrag('U', ['LU']);
    expect(await projektstatus(U.projektId)).toBe('active');

    // 1. Ut, ägarrollen: anteckningen.
    await expect(withAdmin((c) => c.query(
      'UPDATE uppdrag_anteckning SET contract_id = $1 WHERE id = $2', [U.avtalId, anteckningId],
    ))).rejects.toThrow(/uppdraget är avslutat/);
    // 2. Ut, rollen `app`, som har UPDATE på tabellen — det är triggern som fäller.
    await expect(withTenantTransaction(user.userId, companyId, (c) => c.query(
      'UPDATE uppdrag_leverabel SET contract_id = $1 WHERE company_id = $2 AND id = $3',
      [U.avtalId, companyId, T.leverabler.L1],
    ))).rejects.toThrow(/uppdraget är avslutat/);
    // 3. In, ägarrollen (vakt).
    await expect(withAdmin((c) => c.query(
      'UPDATE uppdrag_leverabel SET contract_id = $1 WHERE id = $2', [T.avtalId, U.leverabler.LU],
    ))).rejects.toThrow(/uppdraget är avslutat/);
    // 4. Negativ kontroll: båda kopplingarna hör till ett öppet uppdrag.
    const oppen = await withTenantTransaction(user.userId, companyId, (c) => c.query(
      'UPDATE uppdrag_leverabel SET status = status WHERE company_id = $1 AND id = $2', [companyId, U.leverabler.LU],
    ));
    expect(oppen.rowCount).toBe(1);

    const avtal = await withAdmin(async (c) => ({
      anteckning: (await c.query<{ contract_id: string }>(
        'SELECT contract_id FROM uppdrag_anteckning WHERE id = $1', [anteckningId])).rows[0]!.contract_id,
      l1: (await c.query<{ contract_id: string }>(
        'SELECT contract_id FROM uppdrag_leverabel WHERE id = $1', [T.leverabler.L1])).rows[0]!.contract_id,
      lu: (await c.query<{ contract_id: string }>(
        'SELECT contract_id FROM uppdrag_leverabel WHERE id = $1', [U.leverabler.LU])).rows[0]!.contract_id,
    }));
    expect(avtal).toEqual({ anteckning: T.avtalId, l1: T.avtalId, lu: U.avtalId });
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Task 2: anteckningen i tjänsten och på Läget, och åtgärderna utan egen prövning
// ---------------------------------------------------------------------------

/** Panelen Övrigt, från rubrikens id till närmaste `</section>` — samma avgränsning som `ovrigtformular`. */
function ovrigtpanel(laget: string): string {
  const delar = laget.split('aria-labelledby="kort-ovrigt"');
  expect(delar.length, 'Läget saknar panelen Övrigt').toBeGreaterThan(1);
  return delar[1]!.split('</section>')[0]!;
}

/** Radantalet för ett avtal i en tabell, förbi applikationslagret. */
async function antal(tabell: 'uppdrag_anteckning' | 'uppdrag_bedomning' | 'uppdrag_scopesignal', avtalId: string): Promise<number> {
  return withAdmin(async (c) => (await c.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`, [companyId, avtalId],
  )).rows[0]!.n);
}

describe('TR anteckningen och åtgärderna på ett avslutat uppdrag', () => {
  it('TR c tjänsten svarar uppdrag_avslutat, Läget ritar inget formulär och triggern fäller resten', async () => {
    const lagetT = `/app/c/${companyId}/projects/${T.projektId}/laget`;
    const anteckningarFore = await antal('uppdrag_anteckning', T.avtalId);

    // Genom åtgärden: tjänstens eget besked, före INSERT.
    const rest = await act('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: 'Rad efter avslutet' });
    expect(rest.status, JSON.stringify(rest.body)).toBe(409);
    expect(rest.body.error).toBe('uppdrag_avslutat');

    // En post från en flik som öppnades före avslutet: tillbaka till Läget med beskedet.
    const post = await ua.post(lagetT).type('form').send({ contract_id: T.avtalId, text: 'Från en gammal flik' });
    expect(post.status, post.text.slice(0, 200)).toBe(302);
    const plats = String(post.headers.location ?? '');
    expect(plats.startsWith(lagetT), plats).toBe(true);
    const fel = new URLSearchParams(plats.slice(plats.indexOf('?') + 1)).get('fel') ?? '';
    expect(fel).toContain('Anteckningsloggen är läsbar');

    // Ett stängt uppdrag är det starkare skälet: en blank rad får samma besked.
    const blank = await act('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: '   ' });
    expect(blank.status, JSON.stringify(blank.body)).toBe(409);
    expect(blank.body.error).toBe('uppdrag_avslutat');
    expect(await antal('uppdrag_anteckning', T.avtalId)).toBe(anteckningarFore);

    // Bedömningen och signalen har ingen egen prövning: triggerns svar och inget annat 409.
    const bedomningarFore = await antal('uppdrag_bedomning', T.avtalId);
    const signalerFore = await antal('uppdrag_scopesignal', T.avtalId);
    const bedomning = await act('satt_bedomning', {
      contract_id: T.avtalId, period_start: '2026-03-01', period_slut: '2026-03-31', lage: 'pa_spar',
    });
    expect(bedomning.status, JSON.stringify(bedomning.body)).toBe(409);
    expect(bedomning.body.error).toBe('rule_violation');
    const signal = await act('tand_scopesignal', { contract_id: T.avtalId, fras: 'också efter avslutet' });
    expect(signal.status, JSON.stringify(signal.body)).toBe(409);
    expect(signal.body.error).toBe('rule_violation');
    expect(await antal('uppdrag_bedomning', T.avtalId)).toBe(bedomningarFore);
    expect(await antal('uppdrag_scopesignal', T.avtalId)).toBe(signalerFore);

    // Läget för T: raderna står kvar, formuläret är borta och beskedet står i dess ställe.
    const resT = await ua.get(lagetT);
    expect(resT.status, resT.text.slice(0, 200)).toBe(200);
    const panelT = ovrigtpanel(resT.text);
    expect(panelT).not.toContain('<form');
    expect(panelT).not.toContain('<textarea');
    expect(panelT).toContain('Anteckningsloggen är läsbar men tar inte emot fler rader');
    expect(panelT).toContain('Samtal med Karin &amp; Eva om &quot;fas 2&quot;, ca 40 min.');

    // S: stängt utan en enda rad. Tomlägets väg pekar på beskedet, som finns på sidan.
    const S = await nyttUppdrag('S', ['LS']);
    await avsluta(S);
    const resS = await ua.get(`/app/c/${companyId}/projects/${S.projektId}/laget`);
    expect(resS.status, resS.text.slice(0, 200)).toBe(200);
    const panelS = ovrigtpanel(resS.text);
    expect(panelS).toContain('data-tomlage="ovrigt_inga"');
    expect(panelS).toContain('href="#anteckningar-stangda"');
    expect(panelS).toContain('id="anteckningar-stangda"');
    expect(panelS).toContain('Uppdraget avslutades utan att någon rad skrevs');
    expect(panelS).not.toContain('<form');
    expect(panelS).not.toContain('<textarea');
    expect(panelS).not.toContain('href="#anteckning-text"');

    // Negativ kontroll: ett öppet uppdrag i samma bolag har kvar formuläret och saknar beskedet.
    const O = await nyttUppdrag('Ö', []);
    const resO = await ua.get(`/app/c/${companyId}/projects/${O.projektId}/laget`);
    expect(resO.status, resO.text.slice(0, 200)).toBe(200);
    const panelO = ovrigtpanel(resO.text);
    expect(panelO).toContain('<textarea name="text"');
    expect(panelO).not.toContain('Anteckningsloggen är läsbar');
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Task 3: dokumentationen speglar spärren
// ---------------------------------------------------------------------------

describe('DK dokumentationen', () => {
  const DOCS = new URL('../../docs/', import.meta.url);

  it('DK a MCP_ACTIONS, arkitekturens avslutsstycke och sessionsloggen speglar spärren', async () => {
    const actions = await readFile(new URL('MCP_ACTIONS.md', DOCS), 'utf8');
    const rubrik = '### Övrigt — anteckningsloggen (överlämning #268)';
    const start = actions.indexOf(rubrik);
    expect(start, 'avsnittet saknas').toBeGreaterThan(-1);
    const resten = actions.slice(start + rubrik.length);
    const slut = resten.search(/^### /m);
    const avsnitt = slut === -1 ? resten : resten.slice(0, slut);
    expect(avsnitt).toContain('uppdrag_avslutat');
    expect(avsnitt).toContain('uppdrag_anteckning_vagrar_avslutat');

    const arkitektur = await readFile(new URL('ARKITEKTUR.md', DOCS), 'utf8');
    const borjan = arkitektur.indexOf('**Avslutet (FR-8, B-17, Story 8.1).**');
    expect(borjan, 'avslutsstycket saknas').toBeGreaterThan(-1);
    const tomrad = arkitektur.indexOf('\n\n', borjan);
    const stycke = arkitektur.slice(borjan, tomrad === -1 ? undefined : tomrad);
    for (const ord of ['uppdrag_anteckning', 'uppdrag_dokumentrot', 'ompekning', 'FRYST HISTORIK']) {
      expect(stycke, ord).toContain(ord);
    }

    // Vilken rad som helst i loggen: en senare berättelses rad överst fäller inte fallet.
    const status = await readFile(new URL('STATUS.md', DOCS), 'utf8');
    const logg = status.slice(status.indexOf('## Sessionslogg (nyaste överst — FYLL PÅ HÄR)'));
    expect(logg.split('\n').some((r) => r.startsWith('- **') && r.includes('8-3-avslutet'))).toBe(true);
  });
});
