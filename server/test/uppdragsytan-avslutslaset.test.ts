// Story 8.3: ett avslutat uppdrag tar inte emot någon skrivning, inte heller en
// anteckning, och hela historiken går att läsa. Riskerna är en `uppdrag_*`-tabell
// utan avslutstriggern, en skrivväg som tjänsten släpper igenom och ett
// skrivskydd som också stänger läsningen. Katalogen, ägarrollen, REST, vyn och
// rollen `app` provas.
import supertest from 'supertest';
import { readFile } from 'node:fs/promises';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { withTenantTransaction } from '../src/db/tx.js';
import { loadMigrations } from '../src/db/migrate.js';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const verkstallLogg = vi.spyOn(console, 'error');
afterAll(() => verkstallLogg.mockRestore());
const PASSWORD = 'mycket-hemligt-losen-123';
// Tecken som HTML-kodas, så att TR d ser raden som sidan ritar den.
const ANTECKNING = 'Ringde Karin <ILT> om momskoden & rättade tre fakturor.';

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
 * Ett uppdrag vars avtal föds fryst, med leverablerna i angivna statusar.
 * Leverablerna seedas som ägarrollen, som i förlagan: vägen till `godkand` är
 * registrets egen, inte den här storyns.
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

/** Avslutet som David tar det: förslaget, kön och godkännandet genom REST. */
async function avsluta(u: Uppdrag): Promise<void> {
  const svar = await godkann(await begar('avsluta_uppdrag', { project_id: u.projektId }));
  expect(svar.status, `avsluta_uppdrag (godkännande): ${JSON.stringify(svar.body)}`).toBe(200);
  expect((svar.body.result as { status: string }).status).toBe('closed');
  expect(await projektstatus(u.projektId)).toBe('closed');
}

/** Uppdraget T och dess scopesignal, satta i `beforeAll`. */
let T: Uppdrag;
let signalId = '';

/**
 * Skrivningarna efter avslutet, en sluten lista med minst en form per ord i
 * kriteriet. Satserna har giltiga värden i övrigt, så att det är
 * avslutstriggern som fäller dem. Parametrarna är funktioner: riggens id:n
 * finns först när `beforeAll` har körts.
 */
interface Form { ord: string; tabell: string; form: string; sats: string; parametrar: () => unknown[] }

const FORMERNA: readonly Form[] = [
  { ord: 'baseline', tabell: 'contract_parts', form: 'INSERT i contract_parts',
    sats: "INSERT INTO contract_parts (company_id, contract_id, code, name, valid_from) VALUES ($1, $2, 'TRB', 'Fas TRB', DATE '2026-02-01')",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'baseline', tabell: 'uppdrag_scopelinje', form: 'INSERT i uppdrag_scopelinje',
    sats: "INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text) VALUES ($1, $2, 'innanfor', 'Ingår')",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'register', tabell: 'uppdrag_leverabel_handelse', form: 'INSERT i uppdrag_leverabel_handelse',
    sats: "INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, till, bekraftat_av) VALUES ($1, $2, $3, 'pagar', 'avslutslaset')",
    parametrar: () => [companyId, T.avtalId, T.leverabler.L1] },
  { ord: 'register', tabell: 'uppdrag_registerkopia', form: 'INSERT i uppdrag_registerkopia',
    sats: 'INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)'
      + ' VALUES ($1, $2, (SELECT COALESCE(max(registerversion), 0) + 1 FROM uppdrag_registerkopia'
      + " WHERE company_id = $1 AND contract_id = $2), 'Registret', '[]'::jsonb, repeat('a', 64))",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'register', tabell: 'uppdrag_leverabel', form: 'UPDATE av uppdrag_leverabel.status',
    sats: "UPDATE uppdrag_leverabel SET status = 'pagar' WHERE id = $1 AND company_id = $2",
    parametrar: () => [T.leverabler.L1, companyId] },
  { ord: 'bedömning', tabell: 'uppdrag_bedomning', form: 'INSERT i uppdrag_bedomning',
    sats: 'INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska, satt_av)'
      + " VALUES ($1, $2, DATE '2026-11-01', DATE '2026-11-30', 'pa_spar', true, $3)",
    parametrar: () => [companyId, T.avtalId, user.userId] },
  { ord: 'bedömning', tabell: 'uppdrag_bedomningsbegaran', form: 'INSERT i uppdrag_bedomningsbegaran',
    sats: 'INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av) VALUES ($1, $2, $3)',
    parametrar: () => [companyId, T.avtalId, user.userId] },
  { ord: 'signaler', tabell: 'uppdrag_scopesignal', form: 'INSERT i uppdrag_scopesignal',
    sats: "INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras) VALUES ($1, $2, 'även')",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'avgöranden', tabell: 'uppdrag_scopeavgorande', form: 'INSERT i uppdrag_scopeavgorande',
    sats: 'INSERT INTO uppdrag_scopeavgorande (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar)'
      + ' VALUES ($1, $2, $3, (SELECT COALESCE(max(lopnummer), 0) + 1 FROM uppdrag_scopeavgorande'
      + " WHERE company_id = $1 AND signal_id = $3), 'innanfor', $4, now())",
    parametrar: () => [companyId, T.avtalId, signalId, user.userId] },
  { ord: 'mått', tabell: 'uppdrag_matt', form: 'INSERT i uppdrag_matt',
    sats: "INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage) VALUES ($1, $2, 'Mått', 'harleds_ej', 'harleds_ej')",
    parametrar: () => [companyId, T.avtalId] },
  { ord: 'mått', tabell: 'contracts', form: 'UPDATE av contracts.bedomning_intervall_dagar',
    sats: 'UPDATE contracts SET bedomning_intervall_dagar = 14 WHERE id = $1 AND company_id = $2',
    parametrar: () => [T.avtalId, companyId] },
  { ord: 'anteckningar', tabell: 'uppdrag_anteckning', form: 'INSERT i uppdrag_anteckning',
    sats: 'INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av) VALUES ($1, $2, \'Efter avslutet\', $3)',
    parametrar: () => [companyId, T.avtalId, user.userId] },
];

/** Tabellerna i TR b:s lista, var och en en gång, i listans ordning. */
const TABELLERNA = [...new Set(FORMERNA.map((f) => f.tabell))];

/**
 * Radantalet för T per tabell, läst som rollen `app` genom tenant-transaktionen.
 * Tabellnamnen kommer ur den fasta listan ovan, aldrig ur indata.
 */
async function radantal(): Promise<Record<string, number>> {
  return withTenantTransaction(user.userId, companyId, async (c) => {
    const ut: Record<string, number> = {};
    for (const tabell of TABELLERNA) {
      const sats = tabell === 'contracts'
        ? 'SELECT count(*)::int AS n FROM contracts WHERE company_id = $1 AND id = $2'
        : `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`;
      ut[tabell] = (await c.query<{ n: number }>(sats, [companyId, T.avtalId])).rows[0]!.n;
    }
    return ut;
  });
}

/** Antalet rader för ett avtal, rakt ur tabellen. Tabellnamnet är en av tre fasta. */
async function antal(tabell: 'uppdrag_anteckning' | 'uppdrag_bedomning' | 'uppdrag_scopesignal', avtalId: string): Promise<number> {
  return withAdmin(async (c) => (await c.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`, [companyId, avtalId],
  )).rows[0]!.n);
}

/** Panelen Övrigt ur Läget: från rubrikens id till närmaste `</section>`, som `ovrigtformular` i kedjaRigg. */
async function ovrigtpanel(u: Uppdrag): Promise<string> {
  const res = await ua.get(`/app/c/${companyId}/projects/${u.projektId}/laget`);
  expect(res.status, res.text.slice(0, 200)).toBe(200);
  const delar = res.text.split('aria-labelledby="kort-ovrigt"');
  expect(delar.length, 'Läget saknar panelen Övrigt').toBeGreaterThan(1);
  return delar[1]!.split('</section>')[0]!;
}

/** De tabeller i `alla` som saknar triggern, sorterade. Ren, så att den negativa kontrollen kan plantera. */
function utanTrigger(alla: readonly string[], medTrigger: ReadonlySet<string>): string[] {
  return alla.filter((t) => !medTrigger.has(t)).sort();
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

  // T: ett eget uppdrag med ett helt godkänt register, så att avslutet släpps.
  T = await nyttUppdrag('T', { L1: 'godkand', L2: 'godkand' });

  // Historiken skrivs medan uppdraget är öppet, genom åtgärderna, som människan.
  await ok('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: ANTECKNING });
  await ok('satt_bedomning', {
    contract_id: T.avtalId, period_start: '2026-10-01', period_slut: '2026-10-31', lage: 'pa_spar',
  });
  signalId = (await ok('tand_scopesignal', { contract_id: T.avtalId, fras: 'kan ni även titta på' })).id as string;

  fore = await radantal();
  await avsluta(T);
  // Före varje skrivförsök: TR d beror därför inte på ordningen mellan fallen.
  efter = await radantal();
});

// ---------------------------------------------------------------------------
// Task 1: triggern per tabell, skrivningarna och läsbarheten (AC 1, 2)
// ---------------------------------------------------------------------------

describe('TR triggern per tabell, skrivningarna och läsbarheten', () => {
  it('TR a varje uppdrag_*-tabell har avslutstriggern, utom exakt de tre undantagen', async () => {
    const rader = await withAdmin(async (c) => (await c.query<{ tabell: string; har: boolean }>(
      `SELECT c.relname AS tabell,
              EXISTS (SELECT 1 FROM pg_trigger t
                       WHERE t.tgrelid = c.oid AND NOT t.tgisinternal
                         AND t.tgfoid = 'vagrar_skrivning_pa_avslutat'::regproc) AS har
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND left(c.relname, 8) = 'uppdrag_'
        ORDER BY c.relname`,
    )).rows);
    const alla = rader.map((r) => r.tabell);
    const medTrigger = new Set(rader.filter((r) => r.har).map((r) => r.tabell));

    // Undantagen finns, så att listan inte är tom av en slump.
    for (const t of ['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot']) expect(alla).toContain(t);
    expect(utanTrigger(alla, medTrigger)).toEqual(['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot']);

    const anteckningen = await withAdmin(async (c) => (await c.query<{
      event_manipulation: string; action_timing: string; action_orientation: string; event_object_table: string;
    }>(
      `SELECT event_manipulation, action_timing, action_orientation, event_object_table
         FROM information_schema.triggers WHERE trigger_name = 'uppdrag_anteckning_vagrar_avslutat'`,
    )).rows);
    expect(anteckningen.map((r) => r.event_manipulation).sort()).toEqual(['DELETE', 'INSERT', 'UPDATE']);
    for (const r of anteckningen) {
      expect(r.action_timing).toBe('BEFORE');
      expect(r.action_orientation).toBe('ROW');
      expect(r.event_object_table).toBe('uppdrag_anteckning');
    }

    // Negativ kontroll: en planterad tabell utan triggern syns i svaret.
    expect(utanTrigger([...alla, 'uppdrag_planterad'], medTrigger)).toContain('uppdrag_planterad');
  });

  for (const f of FORMERNA) {
    it(`TR b ${f.ord}: ${f.form} fälls efter avslutet`, async () => {
      await expect(withAdmin((c) => c.query(f.sats, f.parametrar()))).rejects.toThrow(/uppdraget är avslutat/);
    });
  }

  it('TR b register: leverabeln står kvar som godkänd efter skrivförsöken', async () => {
    expect(await withAdmin(async (c) => (await c.query<{ status: string }>(
      'SELECT status FROM uppdrag_leverabel WHERE id = $1', [T.leverabler.L1],
    )).rows[0]!.status)).toBe('godkand');
  });

  it('TR d historiken läses som app efter avslutet, och fem sidor svarar', async () => {
    expect(Object.keys(fore).sort()).toEqual([...TABELLERNA].sort());
    expect(efter).toEqual(fore);
    // Ingen jämförelse av noll med noll: riggens tre rader syns.
    expect(efter.uppdrag_anteckning).toBeGreaterThanOrEqual(1);
    expect(efter.uppdrag_bedomning).toBeGreaterThanOrEqual(1);
    expect(efter.uppdrag_scopesignal).toBeGreaterThanOrEqual(1);

    const bas = `/app/c/${companyId}/projects/${T.projektId}`;
    for (const sida of ['', '/laget', '/leveranserna', '/kontraktet', '/bedomning']) {
      const res = await ua.get(`${bas}${sida}`);
      expect(res.status, `${bas}${sida}: ${res.text.slice(0, 200)}`).toBe(200);
      if (sida === '/laget') {
        expect(res.text).toContain('Ringde Karin &lt;ILT&gt; om momskoden &amp; rättade tre fakturor.');
      }
    }
  });

  it('TR h migrationen tål en omkörning, och kolumnen är fryst historik', async () => {
    const avslut = (await loadMigrations()).filter((m) => m.name === 'avslut');
    expect(avslut).toHaveLength(1);
    await withAdmin((c) => c.query(avslut[0]!.sql));
    expect(await withAdmin(async (c) => (await c.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'uppdrag_anteckning_vagrar_avslutat'",
    )).rows[0]!.n)).toBe(1);

    const kolumn = await withAdmin(async (c) => (await c.query<{ typ: string; attnotnull: boolean; kommentar: string | null }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS typ, a.attnotnull, col_description(a.attrelid, a.attnum) AS kommentar
         FROM pg_attribute a WHERE a.attrelid = 'contracts'::regclass AND a.attname = 'avslutat_med_oppna' AND NOT a.attisdropped`,
    )).rows);
    expect(kolumn).toHaveLength(1);
    expect(kolumn[0]!.typ).toBe('text[]');
    expect(kolumn[0]!.attnotnull).toBe(false);
    expect(kolumn[0]!.kommentar ?? '').toMatch(/^FRYST HISTORIK\./);
    expect(kolumn[0]!.kommentar).toContain('Story 8.2');
  });
});

// ---------------------------------------------------------------------------
// Task 2: anteckningen och åtgärderna på ett avslutat uppdrag (AC 1)
// ---------------------------------------------------------------------------

describe('TR anteckningen och åtgärderna på ett avslutat uppdrag', () => {
  it('TR c anteckningen på T ger uppdrag_avslutat genom REST, vyn och med blank text, och ingen rad', async () => {
    const fore = await antal('uppdrag_anteckning', T.avtalId);

    const rest = await act('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: 'En rad efter avslutet' });
    expect(rest.status, JSON.stringify(rest.body)).toBe(409);
    expect(rest.body.error).toBe('uppdrag_avslutat');

    // En post från en flik som öppnades före avslutet: beskedet som notis på Läget.
    const laget = `/app/c/${companyId}/projects/${T.projektId}/laget`;
    const post = await ua.post(laget).type('form').send({ contract_id: T.avtalId, text: 'En rad från en gammal flik' });
    expect(post.status, post.text.slice(0, 200)).toBe(302);
    const plats = String(post.headers.location);
    expect(plats.startsWith(laget), plats).toBe(true);
    expect(new URLSearchParams(plats.slice(plats.indexOf('?') + 1)).get('fel') ?? '').toContain('Anteckningsloggen är läsbar');

    // Ett stängt uppdrag är det starkare skälet: samma besked oavsett text.
    const blank = await act('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: '   ' });
    expect(blank.status, JSON.stringify(blank.body)).toBe(409);
    expect(blank.body.error).toBe('uppdrag_avslutat');

    expect(await antal('uppdrag_anteckning', T.avtalId)).toBe(fore);
  });

  it('TR c satt_bedomning och tand_scopesignal på T ger triggerns rule_violation, och ingen rad', async () => {
    const bedomningar = await antal('uppdrag_bedomning', T.avtalId);
    const signaler = await antal('uppdrag_scopesignal', T.avtalId);

    const bedomning = await act('satt_bedomning', {
      contract_id: T.avtalId, period_start: '2026-11-01', period_slut: '2026-11-30', lage: 'pa_spar',
    });
    expect(bedomning.status, JSON.stringify(bedomning.body)).toBe(409);
    expect(bedomning.body.error).toBe('rule_violation');

    const signal = await act('tand_scopesignal', { contract_id: T.avtalId, fras: 'kan ni även efter avslutet' });
    expect(signal.status, JSON.stringify(signal.body)).toBe(409);
    expect(signal.body.error).toBe('rule_violation');

    expect(await antal('uppdrag_bedomning', T.avtalId)).toBe(bedomningar);
    expect(await antal('uppdrag_scopesignal', T.avtalId)).toBe(signaler);
  });

  it('TR c panelen Övrigt på T:s Läget visar raden och beskedet, inget formulär', async () => {
    const panel = await ovrigtpanel(T);
    expect(panel).not.toContain('<form');
    expect(panel).not.toContain('<textarea');
    expect(panel).toContain('Anteckningsloggen är läsbar men tar inte emot fler rader');
    expect(panel).toContain('Ringde Karin &lt;ILT&gt; om momskoden &amp; rättade tre fakturor.');
  });

  it('TR c tomläget på det stängda uppdraget S pekar på beskedet, inte på ett fält som saknas', async () => {
    const S = await nyttUppdrag('S', { S1: 'godkand' });
    await avsluta(S);
    const panel = await ovrigtpanel(S);
    expect(panel).toContain('data-tomlage="ovrigt_inga"');
    expect(panel).toContain('href="#anteckningar-stangda"');
    expect(panel).toContain('id="anteckningar-stangda"');
    expect(panel).toContain('Uppdraget avslutades utan att någon rad skrevs');
    expect(panel).not.toContain('<form');
    expect(panel).not.toContain('<textarea');
    expect(panel).not.toContain('href="#anteckning-text"');
  });

  it('TR c negativ kontroll: det öppna uppdraget Ö har kvar formuläret och inget besked', async () => {
    const O = await nyttUppdrag('Ö', {});
    const panel = await ovrigtpanel(O);
    expect(panel).toContain('<textarea name="text"');
    expect(panel).not.toContain('Anteckningsloggen är läsbar men tar inte emot fler rader');
  });
});

// ---------------------------------------------------------------------------
// Task 3: dokumentationen (AC 1, 2)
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
    expect(stycke).toContain('uppdrag_anteckning');
    expect(stycke).toContain('uppdrag_dokumentrot');
    expect(stycke).toContain('FRYST HISTORIK');

    // Vilken rad som helst i loggen: en senare berättelses rad överst fäller inte fallet.
    const logg = status.slice(status.indexOf('## Sessionslogg (nyaste överst — FYLL PÅ HÄR)'));
    expect(logg.split('\n').some((l) => l.startsWith('- **') && l.includes('8-3-avslutet'))).toBe(true);
  });
});
