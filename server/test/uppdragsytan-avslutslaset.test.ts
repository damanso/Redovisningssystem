// Story 8.3: ett avslutat uppdrag tar inte emot någon skrivning, inte heller en
// anteckning, och hela historiken går att läsa. Riskerna är en `uppdrag_*`-tabell
// utan avslutstriggern, en skrivväg som tjänsten släpper igenom och ett
// skrivskydd som också stänger läsningen. Katalogen, ägarrollen, REST, vyn och
// rollen `app` provas.
import { readFile } from 'node:fs/promises';
import supertest from 'supertest';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { withTenantTransaction } from '../src/db/tx.js';
import { loadMigrations } from '../src/db/migrate.js';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const verkstallLogg = vi.spyOn(console, 'error');
afterAll(() => verkstallLogg.mockRestore());
const PASSWORD = 'mycket-hemligt-losen-123';
const AVSLUTAT = /uppdraget är avslutat/;

let user: TestUser;
let companyId = '';
let ua: ReturnType<typeof supertest.agent>;

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = () => `/api/companies/${companyId}`;

type Svar = { status: number; body: Record<string, unknown> };

async function act(namn: string, kropp: Record<string, unknown>, headers = auth()): Promise<Svar> {
  const res = await api.post(`${co()}/actions/${namn}`).set(headers).send(kropp);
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
 * Ett öppet uppdrag med ett fryst avtal och leverabler i angivna statusar.
 * Leverablerna seedas som ägarrollen, som i avslutsprovet: importen föder
 * alltid `ej_paborjad`, och vägen därifrån hör inte hit.
 */
async function nyttUppdrag(namn: string, koder: Record<string, string> = {}): Promise<Uppdrag> {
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

/** Avslutar genom åtgärden och godkännandet — den väg David tar. */
async function avsluta(projektId: string): Promise<void> {
  const svar = await godkann(await begar('avsluta_uppdrag', { project_id: projektId }));
  expect(svar.status, `avsluta_uppdrag (godkännande): ${JSON.stringify(svar.body)}`).toBe(200);
  expect((svar.body.result as { status: string }).status).toBe('closed');
  expect(await projektstatus(projektId)).toBe('closed');
}

/**
 * Tabellerna i TR b:s lista. Radantalet för T läses i var och en, före och
 * efter avslutet. `contracts` saknar `contract_id` och räknas på avtalets id.
 */
const LASTABELLER = [
  'contract_parts', 'uppdrag_scopelinje', 'uppdrag_leverabel_handelse', 'uppdrag_registerkopia',
  'uppdrag_leverabel', 'uppdrag_bedomning', 'uppdrag_bedomningsbegaran', 'uppdrag_scopesignal',
  'uppdrag_scopeavgorande', 'uppdrag_matt', 'uppdrag_anteckning', 'contracts',
] as const;

/** Radantalet för T, läst som rollen `app` genom tenant-transaktionen. */
async function radantal(avtalId: string): Promise<Record<string, number>> {
  return withTenantTransaction(user.userId, companyId, async (c) => {
    const antal: Record<string, number> = {};
    for (const tabell of LASTABELLER) {
      const sats = tabell === 'contracts'
        ? 'SELECT count(*)::int AS n FROM contracts WHERE company_id = $1 AND id = $2'
        : `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`;
      antal[tabell] = (await c.query<{ n: number }>(sats, [companyId, avtalId])).rows[0]!.n;
    }
    return antal;
  });
}

/** De tabeller i `alla` som saknar avslutstriggern, sorterade. Ren, för den negativa kontrollen. */
function utanTrigger(alla: readonly string[], medTrigger: readonly string[]): string[] {
  const med = new Set(medTrigger);
  return alla.filter((t) => !med.has(t)).sort();
}

// ---------------------------------------------------------------------------
// Riggen: uppdraget T, skrivet medan det var öppet och sedan avslutat
// ---------------------------------------------------------------------------

const ANTECKNING = 'Samtal med Karin & Co om momskoden, ca 40 min.';
let T: Uppdrag;
let anteckningId = '';
let bedomningId = '';
let signalId = '';
let fore: Record<string, number> = {};
let efter: Record<string, number> = {};

beforeAll(async () => {
  user = await registerUser('avslutslaset');
  companyId = await createCompany(user.token, 'Avslutslåset AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });

  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303]).toContain(login.status);

  // Med alla leverabler godkända släpper 8.1:s och 8.2:s regel avslutet.
  T = await nyttUppdrag('Avslutslåset T', { L1: 'godkand', L2: 'godkand' });

  // Före avslutet skriver människan genom åtgärderna.
  anteckningId = (await ok('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: ANTECKNING })).id as string;
  bedomningId = (await ok('satt_bedomning', {
    contract_id: T.avtalId, period_start: '2026-01-01', period_slut: '2026-01-31', lage: 'pa_spar',
  })).id as string;
  signalId = (await ok('tand_scopesignal', { contract_id: T.avtalId, fras: 'även detta' })).id as string;
  expect([anteckningId, bedomningId, signalId].every((id) => id.length > 0)).toBe(true);

  fore = await radantal(T.avtalId);
  await avsluta(T.projektId);
  efter = await radantal(T.avtalId);
}, 120_000);

// ---------------------------------------------------------------------------
// Task 1: triggern per tabell, skrivningarna och läsbarheten
// ---------------------------------------------------------------------------

type Form = { ord: string; form: string; sats: string; parametrar: () => unknown[] };

/**
 * Den slutna listan, minst en form per ord i kriteriet. Parametrarna läses inne
 * i varje fall, aldrig när listan byggs: `beforeAll` har inte körts då.
 */
const FORMER: readonly Form[] = [
  { ord: 'baseline', form: 'INSERT i contract_parts',
    sats: "INSERT INTO contract_parts (company_id, contract_id, code, name, valid_from) VALUES ($1, $2, 'TRB', 'Del TRB', DATE '2026-01-01')",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'baseline', form: 'INSERT i uppdrag_scopelinje',
    sats: "INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text) VALUES ($1, $2, 'innanfor', 'Ingår')",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'register', form: 'INSERT i uppdrag_leverabel_handelse',
    sats: "INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, till, bekraftat_av) VALUES ($1, $2, $3, 'pagar', 'riggning')",
    parametrar: () => [companyId, T.avtalId, T.leverabler.L1] },
  { ord: 'register', form: 'INSERT i uppdrag_registerkopia',
    sats: `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
           SELECT $1, $2, COALESCE(MAX(registerversion), 0) + 1, 'kopian', '[]'::jsonb, repeat('a', 64)
             FROM uppdrag_registerkopia WHERE company_id = $1 AND contract_id = $2`,
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'register', form: 'UPDATE av uppdrag_leverabel.status',
    sats: "UPDATE uppdrag_leverabel SET status = 'pagar' WHERE id = $1 AND company_id = $2",
    parametrar: () => [T.leverabler.L1, companyId] },
  { ord: 'bedömning', form: 'INSERT i uppdrag_bedomning',
    sats: "INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska) VALUES ($1, $2, DATE '2026-02-01', DATE '2026-02-28', 'pa_spar', true)",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'bedömning', form: 'INSERT i uppdrag_bedomningsbegaran',
    sats: 'INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av) VALUES ($1, $2, $3)',
    parametrar: () => [companyId, T.avtalId, user.userId] },
  { ord: 'signaler', form: 'INSERT i uppdrag_scopesignal',
    sats: "INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras) VALUES ($1, $2, 'även')",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'avgöranden', form: 'INSERT i uppdrag_scopeavgorande',
    sats: `INSERT INTO uppdrag_scopeavgorande (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar)
           VALUES ($1, $2, $3, 1, 'innanfor', $4, now())`,
    parametrar: () => [companyId, T.avtalId, signalId, user.userId] },
  { ord: 'mått', form: 'INSERT i uppdrag_matt',
    sats: "INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage) VALUES ($1, $2, 'Mått TR b', 'harleds_ej', 'harleds_ej')",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'mått', form: 'UPDATE av contracts.bedomning_intervall_dagar',
    sats: 'UPDATE contracts SET bedomning_intervall_dagar = 14 WHERE id = $1 AND company_id = $2',
    parametrar: () => [T.avtalId, companyId] },
  { ord: 'anteckningar', form: 'INSERT i uppdrag_anteckning',
    sats: `INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av) VALUES ($1, $2, 'Efter avslutet', $3)`,
    parametrar: () => [companyId, T.avtalId, user.userId] },
];

describe('TR triggern per tabell, skrivningarna och läsbarheten', () => {
  it('TR a varje uppdrag_*-tabell har avslutstriggern, utom exakt de tre undantagen', async () => {
    const { alla, medTrigger } = await withAdmin(async (c) => {
      // `left(…, 8)` och inte LIKE: i LIKE är `_` ett jokertecken.
      const tabeller = (await c.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND left(c.relname, 8) = 'uppdrag_'
          ORDER BY c.relname`,
      )).rows.map((r) => r.relname);
      const med = (await c.query<{ relname: string }>(
        `SELECT DISTINCT c.relname FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND left(c.relname, 8) = 'uppdrag_'
            AND NOT t.tgisinternal AND t.tgfoid = 'vagrar_skrivning_pa_avslutat'::regproc
          ORDER BY c.relname`,
      )).rows.map((r) => r.relname);
      return { alla: tabeller, medTrigger: med };
    });

    const UNDANTAG = ['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot'];
    // Undantaget är inte tomt: alla tre finns i schemat.
    for (const t of UNDANTAG) expect(alla).toContain(t);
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

    // Negativ kontroll: en planterad tabell utan triggern fälls av hjälparen.
    expect(utanTrigger([...alla, 'uppdrag_planterad'], medTrigger)).toEqual([...UNDANTAG, 'uppdrag_planterad']);
  });

  for (const f of FORMER) {
    it(`TR b ${f.ord}: ${f.form} fälls på T`, async () => {
      await expect(withAdmin((c) => c.query(f.sats, f.parametrar()))).rejects.toThrow(AVSLUTAT);
    });
  }

  it('TR b register: T:s leverabel står kvar i godkand efter formerna', async () => {
    expect(await withAdmin(async (c) => (await c.query<{ status: string }>(
      'SELECT status FROM uppdrag_leverabel WHERE id = $1', [T.leverabler.L1],
    )).rows[0]!.status)).toBe('godkand');
  });

  it('TR d historiken är läsbar: radantalen står kvar och fem sidor svarar', async () => {
    // «efter» lästes som `app` direkt efter avslutet, före varje skrivförsök.
    expect(efter).toEqual({ ...fore, uppdrag_registerkopia: fore.uppdrag_registerkopia! + 1 });
    for (const tabell of LASTABELLER) expect(typeof efter[tabell], tabell).toBe('number');
    // Läsningen jämför inte noll med noll.
    expect(efter.uppdrag_anteckning).toBeGreaterThanOrEqual(1);
    expect(efter.uppdrag_bedomning).toBeGreaterThanOrEqual(1);
    expect(efter.uppdrag_scopesignal).toBeGreaterThanOrEqual(1);

    const bas = `/app/c/${companyId}/projects/${T.projektId}`;
    for (const sida of ['', '/laget', '/leveranserna', '/kontraktet', '/bedomning']) {
      const res = await ua.get(`${bas}${sida}`);
      expect(res.status, `${bas}${sida} gav ${res.status}`).toBe(200);
      if (sida === '/laget') expect(res.text).toContain('Samtal med Karin &amp; Co om momskoden, ca 40 min.');
    }
  });

  it('TR h migrationen finns, tål att köras igen, och kolumnen bär sin kommentar', async () => {
    const migrationer = (await loadMigrations()).filter((m) => m.name === 'avslut');
    expect(migrationer).toHaveLength(1);
    await withAdmin((c) => c.query(migrationer[0]!.sql));

    const triggrar = await withAdmin(async (c) => (await c.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger
        WHERE tgname IN ('uppdrag_anteckning_vagrar_avslutat', 'contracts_avslutslista_vagrar_avslutat')
        ORDER BY tgname`,
    )).rows.map((r) => r.tgname));
    expect(triggrar).toEqual(['contracts_avslutslista_vagrar_avslutat', 'uppdrag_anteckning_vagrar_avslutat']);

    const kolumn = await withAdmin(async (c) => (await c.query<{ typ: string; attnotnull: boolean; kommentar: string | null }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS typ, a.attnotnull, col_description(a.attrelid, a.attnum) AS kommentar
         FROM pg_attribute a WHERE a.attrelid = 'contracts'::regclass AND a.attname = 'avslutat_med_oppna'`,
    )).rows);
    expect(kolumn).toHaveLength(1);
    expect(kolumn[0]!.typ).toBe('text[]');
    expect(kolumn[0]!.attnotnull).toBe(false);
    expect(kolumn[0]!.kommentar ?? '').toMatch(/^FRYST HISTORIK\./);
    expect(kolumn[0]!.kommentar ?? '').toContain('Story 8.2');
  });

  it('TR i listan över det som stod öppet är spärrad på T men inte på ett öppet uppdrag', async () => {
    // 1. Katalogen: triggern på exakt kolumnen.
    const rader = await withAdmin(async (c) => (await c.query<{
      event_object_table: string; event_manipulation: string; action_timing: string; action_orientation: string;
    }>(
      `SELECT event_object_table, event_manipulation, action_timing, action_orientation
         FROM information_schema.triggers WHERE trigger_name = 'contracts_avslutslista_vagrar_avslutat'`,
    )).rows);
    expect(rader).toEqual([{
      event_object_table: 'contracts', event_manipulation: 'UPDATE', action_timing: 'BEFORE', action_orientation: 'ROW',
    }]);
    const kolumner = await withAdmin(async (c) => (await c.query<{ event_object_column: string }>(
      `SELECT event_object_column FROM information_schema.triggered_update_columns
        WHERE trigger_name = 'contracts_avslutslista_vagrar_avslutat' ORDER BY event_object_column`,
    )).rows.map((r) => r.event_object_column));
    expect(kolumner).toEqual(['avslutat_med_oppna']);

    // 2. Rollen `app` har UPDATE på contracts, så det är triggern som fäller.
    await expect(withTenantTransaction(user.userId, companyId, (c) => c.query(
      "UPDATE contracts SET avslutat_med_oppna = ARRAY['X'] WHERE id = $1 AND company_id = $2", [T.avtalId, companyId],
    ))).rejects.toThrow(AVSLUTAT);

    // 3. Ägarrollen fälls också.
    await expect(withAdmin((c) => c.query(
      'UPDATE contracts SET avslutat_med_oppna = NULL WHERE id = $1', [T.avtalId],
    ))).rejects.toThrow(AVSLUTAT);

    // 4. Negativ kontroll: samma UPDATE på ett öppet uppdrag går igenom.
    const V = await nyttUppdrag('Avslutslåset V');
    const oppen = await withTenantTransaction(user.userId, companyId, (c) => c.query(
      "UPDATE contracts SET avslutat_med_oppna = ARRAY['X'] WHERE id = $1 AND company_id = $2", [V.avtalId, companyId],
    ));
    expect(oppen.rowCount).toBe(1);

    // T:s lista är den som avslutet frös: tom, eftersom L1 och L2 var godkända.
    expect(await withAdmin(async (c) => (await c.query<{ avslutat_med_oppna: string[] | null }>(
      'SELECT avslutat_med_oppna FROM contracts WHERE id = $1', [T.avtalId],
    )).rows[0]!.avslutat_med_oppna)).toEqual([]);
  }, 120_000);

  // Sist i blocket: en utflyttning som går igenom i den röda körningen ska inte
  // flytta T:s rader före TR b och TR d.
  it('TR e en rad kan varken flyttas ut ur eller in i T', async () => {
    // Koden är inte L1 eller L2: med samma kod hade utflyttningen fallit på
    // `uppdrag_leverabel_kod_uk` i stället för på triggern.
    const U = await nyttUppdrag('Avslutslåset U', { LU: 'godkand' });

    // 1. Ut, ägarrollen.
    await expect(withAdmin((c) => c.query(
      'UPDATE uppdrag_anteckning SET contract_id = $1 WHERE id = $2', [U.avtalId, anteckningId],
    ))).rejects.toThrow(AVSLUTAT);
    // 2. Ut, rollen `app`, som har UPDATE på tabellen.
    await expect(withTenantTransaction(user.userId, companyId, (c) => c.query(
      'UPDATE uppdrag_leverabel SET contract_id = $1 WHERE id = $2', [U.avtalId, T.leverabler.L1],
    ))).rejects.toThrow(AVSLUTAT);
    // 3. In, ägarrollen.
    await expect(withAdmin((c) => c.query(
      'UPDATE uppdrag_leverabel SET contract_id = $1 WHERE id = $2', [T.avtalId, U.leverabler.LU],
    ))).rejects.toThrow(AVSLUTAT);
    // 4. Negativ kontroll: båda kopplingarna hör till ett öppet uppdrag.
    const oppen = await withTenantTransaction(user.userId, companyId, (c) => c.query(
      'UPDATE uppdrag_leverabel SET status = status WHERE id = $1', [U.leverabler.LU],
    ));
    expect(oppen.rowCount).toBe(1);

    const kopplingar = await withAdmin(async (c) => (await c.query<{ id: string; contract_id: string }>(
      `SELECT id, contract_id FROM uppdrag_anteckning WHERE id = $1
       UNION ALL SELECT id, contract_id FROM uppdrag_leverabel WHERE id = ANY($2::uuid[])`,
      [anteckningId, [T.leverabler.L1, U.leverabler.LU]],
    )).rows);
    const avtalFor = new Map(kopplingar.map((r) => [r.id, r.contract_id]));
    expect(avtalFor.get(anteckningId)).toBe(T.avtalId);
    expect(avtalFor.get(T.leverabler.L1!)).toBe(T.avtalId);
    expect(avtalFor.get(U.leverabler.LU!)).toBe(U.avtalId);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Task 2: anteckningen och åtgärderna på ett avslutat uppdrag
// ---------------------------------------------------------------------------

/** Radantalet för ett avtal i en tabell, läst som ägarrollen. */
async function antal(tabell: 'uppdrag_anteckning' | 'uppdrag_bedomning' | 'uppdrag_scopesignal', avtalId: string): Promise<number> {
  return withAdmin(async (c) => (await c.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`, [companyId, avtalId],
  )).rows[0]!.n);
}

/** Panelen Övrigt på Läget, samma avgränsning som `ovrigtformular` i kedjaRigg. */
async function ovrigtpanel(projektId: string): Promise<string> {
  const res = await ua.get(`/app/c/${companyId}/projects/${projektId}/laget`);
  expect(res.status, `Läget gav ${res.status}`).toBe(200);
  const delar = res.text.split('aria-labelledby="kort-ovrigt"');
  expect(delar.length, 'Läget saknar panelen Övrigt').toBeGreaterThan(1);
  return delar[1]!.split('</section>')[0]!;
}

const STANGD = 'Anteckningsloggen är läsbar men tar inte emot fler rader';

describe('TR anteckningen och åtgärderna på ett avslutat uppdrag', () => {
  it('TR c REST: anteckningen ger uppdrag_avslutat före INSERT', async () => {
    const anteckningar = await antal('uppdrag_anteckning', T.avtalId);
    const rest = await act('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: 'En rad efter avslutet' });
    expect(rest.status, JSON.stringify(rest.body)).toBe(409);
    expect(rest.body.error).toBe('uppdrag_avslutat');
    expect(await antal('uppdrag_anteckning', T.avtalId)).toBe(anteckningar);
  });

  it('TR c vyn: en post från en gammal flik leder tillbaka till Läget med beskedet', async () => {
    const anteckningar = await antal('uppdrag_anteckning', T.avtalId);
    const lagetsVag = `/app/c/${companyId}/projects/${T.projektId}/laget`;
    const post = await ua.post(lagetsVag).type('form').send({ contract_id: T.avtalId, text: 'En rad från en gammal flik' });
    expect(post.status, post.text.slice(0, 200)).toBe(302);
    const plats = String(post.headers.location ?? '');
    expect(plats.startsWith(lagetsVag), plats).toBe(true);
    expect(new URLSearchParams(plats.split('?')[1] ?? '').get('fel') ?? '').toContain('Anteckningsloggen är läsbar');
    expect(await antal('uppdrag_anteckning', T.avtalId)).toBe(anteckningar);
  });

  it('TR c blank text: ett stängt uppdrag är det starkare skälet', async () => {
    const blank = await act('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: '   ' });
    expect(blank.status, JSON.stringify(blank.body)).toBe(409);
    expect(blank.body.error).toBe('uppdrag_avslutat');
  });

  it('TR c satt_bedomning och tand_scopesignal: triggerns svar och inget annat 409', async () => {
    const bedomningar = await antal('uppdrag_bedomning', T.avtalId);
    const signaler = await antal('uppdrag_scopesignal', T.avtalId);
    const bedomning = await act('satt_bedomning', {
      contract_id: T.avtalId, period_start: '2026-03-01', period_slut: '2026-03-31', lage: 'pa_spar',
    });
    expect(bedomning.status, JSON.stringify(bedomning.body)).toBe(409);
    expect(bedomning.body.error).toBe('rule_violation');
    const signal = await act('tand_scopesignal', { contract_id: T.avtalId, fras: 'även det här' });
    expect(signal.status, JSON.stringify(signal.body)).toBe(409);
    expect(signal.body.error).toBe('rule_violation');
    expect(await antal('uppdrag_bedomning', T.avtalId)).toBe(bedomningar);
    expect(await antal('uppdrag_scopesignal', T.avtalId)).toBe(signaler);
  });

  it('TR c Läget på T: raderna står kvar och beskedet står i formulärets ställe', async () => {
    const panelT = await ovrigtpanel(T.projektId);
    expect(panelT).not.toContain('<form');
    expect(panelT).not.toContain('<textarea');
    expect(panelT).toContain(STANGD);
    expect(panelT).toContain('Samtal med Karin &amp; Co om momskoden, ca 40 min.');
  });

  it('TR c tomläget på ett stängt uppdrag utan rader pekar på beskedet', async () => {
    const S = await nyttUppdrag('Avslutslåset S', { LS: 'godkand' });
    await avsluta(S.projektId);
    const panelS = await ovrigtpanel(S.projektId);
    expect(panelS).toContain('data-tomlage="ovrigt_inga"');
    expect(panelS).toContain('href="#anteckningar-stangda"');
    expect(panelS).toContain('id="anteckningar-stangda"');
    expect(panelS).toContain('Uppdraget avslutades utan att någon rad skrevs');
    expect(panelS).not.toContain('<form');
    expect(panelS).not.toContain('<textarea');
    expect(panelS).not.toContain('href="#anteckning-text"');
  }, 120_000);

  it('TR c negativ kontroll: ett öppet uppdrag har formuläret och inget besked', async () => {
    const O = await nyttUppdrag('Avslutslåset Ö');
    const panelO = await ovrigtpanel(O.projektId);
    expect(panelO).toContain('<textarea name="text"');
    expect(panelO).not.toContain(STANGD);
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

    const start = actions.indexOf('### Övrigt — anteckningsloggen (överlämning #268)');
    expect(start).toBeGreaterThan(-1);
    const nasta = actions.indexOf('\n### ', start);
    const avsnitt = actions.slice(start, nasta === -1 ? undefined : nasta);
    expect(avsnitt).toContain('uppdrag_avslutat');
    expect(avsnitt).toContain('uppdrag_anteckning_vagrar_avslutat');

    const borjan = arkitektur.indexOf('**Avslutet (FR-8, B-17, Story 8.1).**');
    expect(borjan).toBeGreaterThan(-1);
    const slut = arkitektur.indexOf('\n\n', borjan);
    const stycke = arkitektur.slice(borjan, slut === -1 ? undefined : slut);
    for (const ord of ['uppdrag_anteckning', 'uppdrag_dokumentrot', 'ompekning', 'FRYST HISTORIK', 'contracts_avslutslista_vagrar_avslutat']) {
      expect(stycke, ord).toContain(ord);
    }

    // Vilken rad som helst i loggen: en senare berättelses rad överst fäller inte fallet.
    const logg = status.slice(status.indexOf('## Sessionslogg (nyaste överst — FYLL PÅ HÄR)'));
    expect(logg.split('\n').some((l) => l.startsWith('- **') && l.includes('8-3-avslutet'))).toBe(true);
  });
});
