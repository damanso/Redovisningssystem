// Uppdragsytan Story 8.1 (FR-8, FR-11, FR-17, NFR-3, B-11, B-17): avslutet låser
// historiken, och slutkopian färdigställs ändå.
//
// Fem risker bär filen:
//
//   * **En slutkopia som renderas om efter stängningen.** Kopian ska vara det
//     register som gällde vid avslutet, fryst i avslutets transaktion, och svepet
//     skriver den ur den frysta texten och hashen, aldrig ur en ny rendering.
//   * **En stängning utan kopia.** Versionen fryses och köas före stängningen;
//     triggern fäller varje ny version efteråt, så en kopia som saknas vid
//     stängningen kan aldrig skrivas.
//   * **En kopia som kvitterar en annan version.** Kvittensen ekar version och
//     hash, och en annan version fälls också på ett stängt uppdrag.
//   * **En kvittens som öppnar historiken.** Triggerns undantag släpper bara
//     köpostens fyra kolumner, bara för registerkopians köpost.
//   * **En köpost som blir Davids fråga.** Kön och dess fel syns bara på
//     driftytan, aldrig i vyerna eller i undantagsvyn.
//
// Lagren: undantagsvyns formulär och REST med människa och agent mot riktig
// Postgres, triggern direkt som ägarrollen, katalogen och svepet genom
// åtgärden `kor_uppdragssvep`.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenantTransaction } from '../src/db/tx.js';
import { koaRegisterkopia } from '../src/services/uppdragReferens.js';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const PASSWORD = 'mycket-hemligt-losen-123';
const PROJEKTNAMN = 'Slutkopian NVR-001';
const VANLIG_DRIVE_ID = '1VaNlIgDrIvErEfErEnS0000000000001';

let user: TestUser;
let companyId = '';
let agentToken = '';
let ua: ReturnType<typeof supertest.agent>;

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const agentAuth = () => ({ Authorization: `Bearer ${agentToken}` });

type Svar = { status: number; body: Record<string, unknown> };

async function act(namn: string, kropp: Record<string, unknown>, headers = auth()): Promise<Svar> {
  return await api.post(`/api/companies/${companyId}/actions/${namn}`).set(headers).send(kropp) as unknown as Svar;
}

async function ok(namn: string, kropp: Record<string, unknown>, headers = auth()): Promise<Record<string, unknown>> {
  const res = await act(namn, kropp, headers);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

/** Ett avtal på projektet med leverabler i angivna lägen, inlagda som ägarrollen. */
async function nyttAvtal(projektId: string, namn: string, koder: Record<string, string>): Promise<string> {
  const avtalId = (await ok('skapa_uppdrag', {
    project_id: projektId, name: namn, signed_date: '2026-01-01',
  })).contract_id as string;
  await withAdmin(async (c) => {
    for (const [kod, status] of Object.entries(koder)) {
      await c.query(
        `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [companyId, avtalId, kod, `§4.${kod}`, status],
      );
    }
  });
  return avtalId;
}

/** Köar avslutet och godkänner det i undantagsvyn, som David gör. Köpostens id. */
async function avslutaIUndantagsvyn(projektId: string): Promise<string> {
  const res = await act('avsluta_uppdrag', { project_id: projektId });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const id = (res.body.approval as { id: string }).id;
  const ja = await ua.post(`/app/c/${companyId}/uppdrag`).type('form').send({ handling: 'ja', approval_id: id });
  expect(ja.status, ja.text.slice(0, 300)).toBe(302);
  expect(ja.headers.location ?? '').not.toContain('fel=');
  return id;
}

interface Versionsrad {
  id: string; contract_id: string; registerversion: number; innehall: string; registerhash: string; skapad_nar: Date;
}

async function versioner(contractId: string): Promise<Versionsrad[]> {
  return withAdmin(async (c) => (await c.query<Versionsrad>(
    `SELECT id, contract_id, registerversion, innehall, registerhash, skapad_nar
       FROM uppdrag_registerkopia WHERE contract_id = $1 ORDER BY registerversion`,
    [contractId],
  )).rows);
}

/** Registerkopians köposter för avtalet, hela raderna. */
async function koposter(contractId: string): Promise<Record<string, any>[]> {
  return withAdmin(async (c) => (await c.query(
    `SELECT * FROM uppdrag_referens WHERE contract_id = $1 AND extern_nyckel = 'registerkopia'
      ORDER BY created_at, id`,
    [contractId],
  )).rows);
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// Huvudfallet: ett uppdrag med avtal A och B, alla leverabler godkända, version
// 1 för A, en köpost utan version för B och en vanlig Drive-referens på A, allt
// före förslaget. SK a avslutar; SK b–d och SV läser och kvitterar i ordning.
// ---------------------------------------------------------------------------

let projektId = '';
let avtalA = '';
let avtalB = '';
let version1A: Versionsrad;
let kopost1A: Record<string, any>;
let gammalB: Record<string, any>;
let vanligA = '';
let approvalId = '';
const foreAvslut: { versioner: Record<string, Versionsrad[]>; koposter: Record<string, Record<string, any>[]> } = {
  versioner: {}, koposter: {},
};

beforeAll(async () => {
  user = await registerUser('slutkopian');
  companyId = await createCompany(user.token, 'Locollabs AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  const tok = await api.post(`/api/companies/${companyId}/agent-tokens`).set(auth()).send({ name: 'Hermes' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentToken = tok.body.token;
  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303]).toContain(login.status);

  projektId = (await ok('create_project', { name: PROJEKTNAMN })).id as string;
  avtalA = await nyttAvtal(projektId, 'Avtal A', { L1: 'godkand', L2: 'godkand' });
  avtalB = await nyttAvtal(projektId, 'Avtal B', { L3: 'godkand' });

  await withTenantTransaction(user.userId, companyId, (c) => koaRegisterkopia(c, companyId, avtalA));
  version1A = (await versioner(avtalA))[0]!;
  kopost1A = (await koposter(avtalA))[0]!;
  gammalB = await withAdmin(async (c) => (await c.query(
    `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
     VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING *`,
    [companyId, avtalB, `registerkopia:${avtalB}`],
  )).rows[0]);
  vanligA = await withAdmin(async (c) => (await c.query<{ id: string }>(
    "INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id) VALUES ($1, $2, 'drive', $3) RETURNING id",
    [companyId, avtalA, VANLIG_DRIVE_ID],
  )).rows[0]!.id);

  for (const a of [avtalA, avtalB]) {
    foreAvslut.versioner[a] = await versioner(a);
    foreAvslut.koposter[a] = await koposter(a);
  }
}, 120_000);

// ---------------------------------------------------------------------------
// SK: slutkopian vid avslutet
// ---------------------------------------------------------------------------

describe('SK slutkopian vid avslutet', () => {
  it('SK a varje avtal får en ny version och en köad slutkopia, och uppdraget stängs', async () => {
    approvalId = await avslutaIUndantagsvyn(projektId);

    const projekt = await withAdmin(async (c) => (await c.query<{ status: string }>(
      'SELECT status FROM projects WHERE id = $1', [projektId],
    )).rows[0]!.status);
    expect(projekt).toBe('closed');

    for (const [avtal, koder] of [[avtalA, ['L1', 'L2']], [avtalB, ['L3']]] as const) {
      const fore = foreAvslut.versioner[avtal]!;
      const efter = await versioner(avtal);
      const nya = efter.filter((v) => !fore.some((f) => f.id === v.id));
      expect(nya, avtal).toHaveLength(1);
      const slut = nya[0]!;
      expect(slut.registerversion).toBe(Math.max(0, ...fore.map((v) => v.registerversion)) + 1);
      expect(slut.registerhash).toBe(sha256(slut.innehall));
      expect(slut.innehall).toContain(PROJEKTNAMN);
      for (const kod of koder) expect(slut.innehall).toContain(kod);

      const nyaPoster = (await koposter(avtal)).filter((r) => !foreAvslut.koposter[avtal]!.some((f) => f.id === r.id));
      expect(nyaPoster, avtal).toHaveLength(1);
      expect(nyaPoster[0]).toMatchObject({ ko_status: 'koad', registerkopia_id: slut.id, registerhash: slut.registerhash });

      const lista = await withAdmin(async (c) => (await c.query<{ avslutat_med_oppna: string[] | null }>(
        'SELECT avslutat_med_oppna FROM contracts WHERE id = $1', [avtal],
      )).rows[0]!.avslutat_med_oppna);
      expect(lista).toEqual([]);
    }
    expect((await versioner(avtalA)).map((v) => v.registerversion)).toEqual([1, 2]);
    expect((await versioner(avtalB)).map((v) => v.registerversion)).toEqual([1]);
  });

  it('SK b versionen, köposten och beslutsraden skrevs i samma transaktion, före stängningen', async () => {
    const tider = await withAdmin(async (c) => (await c.query<{ version: Date; kopost: Date; beslut: Date }>(
      `SELECT (SELECT k.skapad_nar FROM uppdrag_registerkopia k
                WHERE k.contract_id = $1 ORDER BY k.registerversion DESC LIMIT 1) AS version,
              (SELECT r.created_at FROM uppdrag_referens r
                WHERE r.contract_id = $1 AND r.extern_nyckel = 'registerkopia'
                ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS kopost,
              (SELECT b.created_at FROM uppdrag_beslut b WHERE b.approval_id = $2) AS beslut`,
      [avtalA, approvalId],
    )).rows[0]!);
    expect(tider.version.getTime()).toBe(tider.beslut.getTime());
    expect(tider.kopost.getTime()).toBe(tider.beslut.getTime());

    const audit = await withAdmin(async (c) => (await c.query<{ id: string; action: string; entity_id: string }>(
      `SELECT id::text, action, entity_id FROM audit_log
        WHERE company_id = $1 AND action IN ('uppdrag.avslutat_med_oppna', 'project.set_status')
          AND entity_id = ANY($2::text[]) ORDER BY id`,
      [companyId, [avtalA, avtalB, projektId]],
    )).rows);
    const stangning = audit.find((r) => r.action === 'project.set_status' && r.entity_id === projektId);
    expect(stangning, JSON.stringify(audit)).toBeDefined();
    for (const avtal of [avtalA, avtalB]) {
      const lista = audit.find((r) => r.action === 'uppdrag.avslutat_med_oppna' && r.entity_id === avtal);
      expect(lista, avtal).toBeDefined();
      expect(BigInt(lista!.id) < BigInt(stangning!.id)).toBe(true);
    }

    await expect(withAdmin((c) => c.query(
      `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
       VALUES ($1, $2, 99, 'efter avslutet', '[]'::jsonb, $3)`,
      [companyId, avtalA, sha256('efter avslutet')],
    ))).rejects.toThrow(/uppdraget är avslutat/);
  });

  it('SK c beslutsraden pekar på varje avtals slutkopia', async () => {
    const beslut = await withAdmin(async (c) => (await c.query(
      'SELECT kalla_typ, contract_id, handling FROM uppdrag_beslut WHERE company_id = $1 AND approval_id = $2',
      [companyId, approvalId],
    )).rows);
    expect(beslut).toHaveLength(1);
    expect(beslut[0]!.kalla_typ).toBe('avslut');
    expect(beslut[0]!.contract_id).toBeNull();
    expect(beslut[0]!.handling.typ).toBe('uppdrag_avslutat');
    const avtal = beslut[0]!.handling.avtal as Array<{ contract_id: string; slutkopia: unknown }>;
    expect(avtal.map((a) => a.contract_id).sort()).toEqual([avtalA, avtalB].sort());
    for (const a of avtal) {
      const slut = (await versioner(a.contract_id)).at(-1)!;
      expect(a.slutkopia).toEqual({
        registerkopia_id: slut.id, registerversion: slut.registerversion, registerhash: slut.registerhash,
      });
    }
  });

  it('SK d köposten utan version ersätts, och version 1:s köpost står kvar', async () => {
    const b = (await koposter(avtalB)).find((r) => r.id === gammalB.id)!;
    expect(b).toEqual({ ...gammalB, ko_status: 'ersatt' });
    const a1 = (await koposter(avtalA)).find((r) => r.id === kopost1A.id)!;
    expect(a1).toEqual(kopost1A);
    expect(a1.ko_status).toBe('koad');
    expect((await versioner(avtalA))[0]).toEqual(version1A);
  });
});

// ---------------------------------------------------------------------------
// TR: triggern på varje tabell och det snäva undantaget för registerkopians
// köpost. Uppdraget T har egna rader, så att huvudfallets köposter står orörda
// för SV.
// ---------------------------------------------------------------------------

/** Tabellerna som TR b skriver i, med hur raderna för avtalet räknas. */
const TR_TABELLER = [
  'uppdrag_anteckning', 'uppdrag_bedomning', 'uppdrag_bedomningsbegaran', 'uppdrag_scopesignal',
  'uppdrag_scopeavgorande', 'uppdrag_matt', 'uppdrag_leverabel_handelse', 'uppdrag_scopelinje',
  'uppdrag_registerkopia', 'uppdrag_leverabel', 'contract_parts',
] as const;

describe('TR triggern och undantaget', () => {
  let tProjekt = '';
  let tAvtal = '';
  let tSignal = '';
  let tLeverabel = '';
  let tVanlig = '';
  let tGammal = '';
  let tSlut: Record<string, any>;
  let raknatFore: Record<string, number> = {};

  /** Raderna per tabell för avtalet, lästa som `app` genom tenant-transaktionen. */
  async function raknaSomApp(contractId: string): Promise<Record<string, number>> {
    return withTenantTransaction(user.userId, companyId, async (c) => {
      const antal: Record<string, number> = {};
      for (const tabell of TR_TABELLER) {
        antal[tabell] = (await c.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`,
          [companyId, contractId],
        )).rows[0]!.n;
      }
      antal.contracts = (await c.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM contracts WHERE company_id = $1 AND id = $2', [companyId, contractId],
      )).rows[0]!.n;
      return antal;
    });
  }

  beforeAll(async () => {
    tProjekt = (await ok('create_project', { name: 'Uppdraget T' })).id as string;
    tAvtal = await nyttAvtal(tProjekt, 'Avtal T', { L1: 'godkand' });
    tLeverabel = await withAdmin(async (c) => (await c.query<{ id: string }>(
      "SELECT id FROM uppdrag_leverabel WHERE contract_id = $1 AND kod = 'L1'", [tAvtal],
    )).rows[0]!.id);
    await ok('skriv_uppdragsanteckning', { contract_id: tAvtal, text: 'Skriven före avslutet' });
    await ok('satt_bedomning', { contract_id: tAvtal, period_start: '2026-09-01', period_slut: '2026-09-30', lage: 'pa_spar' });
    tSignal = (await ok('tand_scopesignal', { contract_id: tAvtal, fras: 'kan ni även', klausul: '5.4' })).id as string;
    tVanlig = await withAdmin(async (c) => (await c.query<{ id: string }>(
      "INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id) VALUES ($1, $2, 'drive', $3) RETURNING id",
      [companyId, tAvtal, '1TvAnLiGdRiVeReFeReNs00000000001'],
    )).rows[0]!.id);
    tGammal = await withAdmin(async (c) => (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
       VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
      [companyId, tAvtal, `registerkopia:${tAvtal}`],
    )).rows[0]!.id);
    raknatFore = await raknaSomApp(tAvtal);

    const res = await act('avsluta_uppdrag', { project_id: tProjekt });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const ja = await api.post(`/api/companies/${companyId}/approvals/${(res.body.approval as { id: string }).id}/approve`)
      .set(auth()).send({});
    expect(ja.status, JSON.stringify(ja.body)).toBe(200);
    tSlut = (await koposter(tAvtal)).find((r) => r.registerkopia_id !== null)!;
    expect(tSlut).toBeDefined();
  }, 120_000);

  it('TR a varje uppdrag_*-tabell utom tre bär triggern, och anteckningen har den för tre händelser', async () => {
    const katalog = await withAdmin(async (c) => (await c.query<{ relname: string; har: boolean }>(
      `SELECT c.relname, EXISTS (
         SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = c.oid AND NOT t.tgisinternal AND p.proname = 'vagrar_skrivning_pa_avslutat'
       ) AS har
         FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND left(c.relname, 8) = 'uppdrag_'
        ORDER BY c.relname`,
    )).rows);
    expect(katalog).toHaveLength(16);
    expect(katalog.filter((r) => !r.har).map((r) => r.relname))
      .toEqual(['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot']);
    const handelser = await withAdmin(async (c) => (await c.query<{ event_manipulation: string }>(
      `SELECT event_manipulation FROM information_schema.triggers
        WHERE trigger_name = 'uppdrag_anteckning_vagrar_avslutat' AND event_object_table = 'uppdrag_anteckning'
        ORDER BY event_manipulation`,
    )).rows.map((r) => r.event_manipulation));
    expect(handelser).toEqual(['DELETE', 'INSERT', 'UPDATE']);
  });

  it('TR b varje skrivning i kriteriets lista fälls av triggern efter avslutet', async () => {
    const forsok: Array<[string, string, unknown[]]> = [
      ['anteckning', `INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av) VALUES ($1, $2, 'Efter avslutet', $3)`,
        [companyId, tAvtal, user.userId]],
      ['bedömning', `INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska)
        VALUES ($1, $2, DATE '2026-10-01', DATE '2026-10-31', 'risk', true)`, [companyId, tAvtal]],
      ['begäran', 'INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av) VALUES ($1, $2, $3)',
        [companyId, tAvtal, user.userId]],
      ['signal', "INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras) VALUES ($1, $2, 'även')", [companyId, tAvtal]],
      ['avgörande', `INSERT INTO uppdrag_scopeavgorande (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar)
        VALUES ($1, $2, $3, 1, 'innanfor', $4, now())`, [companyId, tAvtal, tSignal, user.userId]],
      ['mått', `INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage)
        VALUES ($1, $2, 'Mått', 'harleds_ej', 'harleds_ej')`, [companyId, tAvtal]],
      ['händelse', `INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, till, bekraftat_av)
        VALUES ($1, $2, $3, 'pagar', 'riggning')`, [companyId, tAvtal, tLeverabel]],
      ['scopelinje', "INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text) VALUES ($1, $2, 'innanfor', 'Ingår')",
        [companyId, tAvtal]],
      ['registerkopia', `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
        VALUES ($1, $2, 99, 'Efter avslutet', '[]'::jsonb, $3)`, [companyId, tAvtal, sha256('Efter avslutet')]],
      ['avtalsdel', `INSERT INTO contract_parts (company_id, contract_id, code, name, valid_from, change_reason)
        VALUES ($1, $2, 'S3', 'Fas efter avslutet', '2026-03-01', 'avtal')`, [companyId, tAvtal]],
      ['leverabelns läge', "UPDATE uppdrag_leverabel SET status = 'pagar' WHERE id = $1", [tLeverabel]],
      ['rytmen', 'UPDATE contracts SET bedomning_intervall_dagar = 14 WHERE id = $1', [tAvtal]],
    ];
    for (const [namn, sql, varden] of forsok) {
      await expect(withAdmin((c) => c.query(sql, varden)), namn).rejects.toThrow(/uppdraget är avslutat/);
    }
  });

  it('TR c åtgärderna och Lägets formulär svarar med 409 och skriver ingenting', async () => {
    const fore = await raknaSomApp(tAvtal);
    const anteckning = await act('skriv_uppdragsanteckning', { contract_id: tAvtal, text: 'Efter avslutet' });
    expect(anteckning.status, JSON.stringify(anteckning.body)).toBe(409);
    expect(anteckning.body.error).toBe('uppdrag_avslutat');

    const vyn = await ua.post(`/app/c/${companyId}/projects/${tProjekt}/laget`).type('form')
      .send({ contract_id: tAvtal, text: 'Efter avslutet i vyn' });
    expect(vyn.status, vyn.text.slice(0, 300)).toBe(302);
    const plats = vyn.headers.location ?? '';
    expect(plats).toContain('fel=');
    expect(decodeURIComponent(plats.split('fel=')[1] ?? '')).toContain('Anteckningsloggen är läsbar');

    const bedomning = await act('satt_bedomning', {
      contract_id: tAvtal, period_start: '2026-10-01', period_slut: '2026-10-31', lage: 'risk',
    });
    expect(bedomning.status, JSON.stringify(bedomning.body)).toBe(409);
    const signal = await act('tand_scopesignal', { contract_id: tAvtal, fras: 'kan ni även' });
    expect(signal.status, JSON.stringify(signal.body)).toBe(409);
    expect(await raknaSomApp(tAvtal)).toEqual(fore);
  });

  it('TR d historiken är läsbar: samma rader som app före och efter, och fem sidor svarar 200', async () => {
    const efter = await raknaSomApp(tAvtal);
    // Avslutet lade till slutkopians version; inget annat ändrades.
    expect(efter).toEqual({ ...raknatFore, uppdrag_registerkopia: raknatFore.uppdrag_registerkopia! + 1 });
    for (const sida of ['', '/laget', '/leveranserna', '/kontraktet', '/bedomning']) {
      const res = await ua.get(`/app/c/${companyId}/projects/${tProjekt}${sida}`);
      expect(res.status, `${sida || 'förstasidan'} gav ${res.status}`).toBe(200);
    }
  });

  it('TR e undantaget släpper köpostens fyra kolumner på slutkopian', async () => {
    await withAdmin((c) => c.query(
      "UPDATE uppdrag_referens SET ko_status = 'fel', ko_fel = 'Drive svarar inte', forsok = forsok + 1 WHERE id = $1",
      [tSlut.id],
    ));
    await withAdmin((c) => c.query(
      "UPDATE uppdrag_referens SET ko_status = 'skriven', ko_fel = NULL, extern_id = $2 WHERE id = $1",
      [tSlut.id, '1TsLuTkOpIaSkRiVeN0000000000001'],
    ));
    const rad = (await koposter(tAvtal)).find((r) => r.id === tSlut.id)!;
    expect(rad).toEqual({
      ...tSlut, ko_status: 'skriven', ko_fel: null, forsok: tSlut.forsok + 1, extern_id: '1TsLuTkOpIaSkRiVeN0000000000001',
    });
  });

  it('TR f undantaget släpper inget annat', async () => {
    const forsok: Array<[string, string, unknown[]]> = [
      ['status på slutkopian', "UPDATE uppdrag_referens SET status = 'levande' WHERE id = $1", [tSlut.id]],
      ['ko_status med senast_verifierad', "UPDATE uppdrag_referens SET ko_status = 'fel', senast_verifierad = now() WHERE id = $1", [tSlut.id]],
      ['titel_vid_lankning', "UPDATE uppdrag_referens SET titel_vid_lankning = 'Ny titel' WHERE id = $1", [tSlut.id]],
      ['DELETE av köposten', 'DELETE FROM uppdrag_referens WHERE id = $1', [tSlut.id]],
      ['ny köpost', `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
        VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad')`, [companyId, tAvtal, '1TnYkOpOsT00000000000000000001']],
      ['vanlig referens', "UPDATE uppdrag_referens SET ko_status = 'koad' WHERE id = $1", [tVanlig]],
      ['köpost utan version', "UPDATE uppdrag_referens SET ko_status = 'fel' WHERE id = $1", [tGammal]],
      ['versionens text', "UPDATE uppdrag_registerkopia SET innehall = 'omskriven' WHERE id = $1", [tSlut.registerkopia_id]],
    ];
    for (const [namn, sql, varden] of forsok) {
      await expect(withAdmin((c) => c.query(sql, varden)), namn).rejects.toThrow(/uppdraget är avslutat/);
    }
  });

  it('TR g på ett aktivt uppdrag skrivs köpostens status och verifiering som förut', async () => {
    const pid = (await ok('create_project', { name: 'Uppdraget G' })).id as string;
    const aid = await nyttAvtal(pid, 'Avtal G', { L1: 'pagar' });
    const kopost = await withTenantTransaction(user.userId, companyId, (c) => koaRegisterkopia(c, companyId, aid));
    await expect(withAdmin((c) => c.query(
      "UPDATE uppdrag_referens SET status = 'levande', senast_verifierad = now() WHERE id = $1", [kopost.referens_id],
    ))).resolves.toBeTruthy();
    const rad = (await koposter(aid)).find((r) => r.id === kopost.referens_id)!;
    expect(rad.status).toBe('levande');
    expect(rad.senast_verifierad).not.toBeNull();
  });

  it('TR h migrationen går att köra igen, kolumnen är oförändrad och kommentaren säger fryst historik', async () => {
    const sql = await readFile(fileURLToPath(new URL('../migrations/0103_avslut.sql', import.meta.url)), 'utf8');
    await withAdmin((c) => c.query(sql));
    const kolumn = await withAdmin(async (c) => (await c.query<{ udt_name: string; is_nullable: string; kommentar: string | null }>(
      `SELECT udt_name, is_nullable, col_description('contracts'::regclass, ordinal_position::int) AS kommentar
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'contracts' AND column_name = 'avslutat_med_oppna'`,
    )).rows[0]!);
    expect(kolumn.udt_name).toBe('_text');
    expect(kolumn.is_nullable).toBe('YES');
    expect(kolumn.kommentar ?? '').toMatch(/^FRYST HISTORIK\./);
    expect(kolumn.kommentar ?? '').toContain('Story 8.2');
    const kropp = await withAdmin(async (c) => (await c.query<{ def: string }>(
      "SELECT pg_get_functiondef('vagrar_skrivning_pa_avslutat'::regproc) AS def",
    )).rows[0]!.def);
    for (const kolumnnamn of ['ko_status', 'ko_fel', 'forsok', 'extern_id']) expect(kropp).toContain(kolumnnamn);
  });
});

// ---------------------------------------------------------------------------
// SV: svepet färdigställer slutkopian på det stängda huvuduppdraget. Fallen
// läser och kvitterar samma köposter i filens ordning.
// ---------------------------------------------------------------------------

interface Kopostsvar {
  referens_id: string; contract_id: string; ko_status: string; registerversion: number;
  registerhash: string; registertext: string;
}
type Svepsvar = {
  hoppade_kopior: Array<Record<string, unknown>>;
  arbetslista: { referenser: Array<{ referens_id: string; contract_id: string }>; drive_ko: Kopostsvar[] };
};

const DRIVE_A = '1SlUtKoPiAnSkRiVeN0000000000000001';
const DRIVE_B = '1SlUtKoPiAnSkRiVeN0000000000000002';

async function svep(indata: Record<string, unknown>): Promise<Svepsvar> {
  const svar = await ok('kor_uppdragssvep', indata, agentAuth());
  expect(svar.lage).toBe('svep_kort');
  return svar as unknown as Svepsvar;
}

async function referensrad(id: string): Promise<Record<string, any>> {
  return withAdmin(async (c) => (await c.query('SELECT * FROM uppdrag_referens WHERE id = $1', [id])).rows[0]);
}

/** Antalet versioner och köposter för huvuduppdragets avtal. */
async function antal(): Promise<{ versioner: number; koposter: number }> {
  return withAdmin(async (c) => (await c.query<{ versioner: number; koposter: number }>(
    `SELECT (SELECT count(*)::int FROM uppdrag_registerkopia WHERE contract_id = ANY($1::uuid[])) AS versioner,
            (SELECT count(*)::int FROM uppdrag_referens
              WHERE contract_id = ANY($1::uuid[]) AND extern_nyckel = 'registerkopia') AS koposter`,
    [[avtalA, avtalB]],
  )).rows[0]!);
}

/** Ögonblicksbild av huvuduppdragets frysta historik, rad för rad. */
async function frystHistorik(): Promise<Record<string, unknown[]>> {
  return withAdmin(async (c) => {
    const rader = async (sql: string, varden: unknown[]) => (await c.query(sql, varden)).rows;
    const avtal = [avtalA, avtalB];
    return {
      registerkopia: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_registerkopia t WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtal]),
      leverabel: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_leverabel t WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtal]),
      handelse: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_leverabel_handelse t WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtal]),
      bedomning: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_bedomning t WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtal]),
      beslut: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_beslut t WHERE approval_id = $1 ORDER BY id', [approvalId]),
      avslutat_med_oppna: await rader('SELECT id, avslutat_med_oppna FROM contracts WHERE id = ANY($1::uuid[]) ORDER BY id', [avtal]),
    };
  });
}

describe('SV svepet efter avslutet', () => {
  let slutA: Kopostsvar;
  let slutB: Kopostsvar;

  it('SV a arbetslistan bär köade kopior för det stängda uppdraget men inga referenser', async () => {
    const svar = await svep({});
    const versionerA = await versioner(avtalA);
    const versionerB = await versioner(avtalB);
    const koA = svar.arbetslista.drive_ko.filter((k) => k.contract_id === avtalA);
    const koB = svar.arbetslista.drive_ko.filter((k) => k.contract_id === avtalB);
    expect(koA.map((k) => k.registerversion)).toEqual([1, 2]);
    expect(koA[0]!.referens_id).toBe(kopost1A.id);
    expect(koB.map((k) => k.registerversion)).toEqual([1]);
    for (const [k, v] of [[koA[0]!, versionerA[0]!], [koA[1]!, versionerA[1]!], [koB[0]!, versionerB[0]!]] as const) {
      expect(k.registertext).toBe(v.innehall);
      expect(k.registerhash).toBe(v.registerhash);
      expect(k.registerversion).toBe(v.registerversion);
    }
    slutA = koA[1]!;
    slutB = koB[0]!;
    const referenser = svar.arbetslista.referenser;
    expect(referenser.filter((r) => r.contract_id === avtalA || r.contract_id === avtalB)).toEqual([]);
    expect(referenser.map((r) => r.referens_id)).not.toContain(vanligA);
  });

  it('SV b utfallet fel tas emot på det stängda uppdraget och historiken står still', async () => {
    const fore = await frystHistorik();
    const svar = await svep({ drive_kopior: [{
      referens_id: slutA.referens_id, registerversion: slutA.registerversion, registerhash: slutA.registerhash,
      utfall: { lage: 'fel', fel: 'Drive: avbrott' },
    }] });
    expect(svar.hoppade_kopior).toEqual([]);
    expect(await referensrad(slutA.referens_id)).toMatchObject({ ko_status: 'fel', ko_fel: 'Drive: avbrott', forsok: 1 });
    expect(await frystHistorik()).toEqual(fore);
  });

  // SV h står direkt efter SV b: den läser köposten i läget fel som SV b lämnade.
  it('SV h kön syns bara på driftytan', async () => {
    const sidor = [
      `/app/c/${companyId}/uppdrag`,
      `/app/c/${companyId}/projects/${projektId}/laget`,
      `/app/c/${companyId}/projects/${projektId}`,
      `/app/c/${companyId}/projects/${projektId}/leveranserna`,
      `/app/c/${companyId}/projects/${projektId}/kontraktet`,
    ];
    const forekomster = (text: string, nal: string): number => text.split(nal).length - 1;
    for (const sida of sidor) {
      const res = await ua.get(sida);
      expect(res.status, `${sida} gav ${res.status}`).toBe(200);
      expect(res.text, sida).not.toContain('Drive: avbrott');
      if (sida.endsWith('/kontraktet')) {
        // Kontraktets «Vägen till dokumentet» (Story 6.4) visar registerkopians
        // pekare till filen i spärrmappen, med samma id som köposten. Det är
        // vägen till dokumentet, inte kön: id:t står bara i pekarens attribut.
        expect(forekomster(res.text, slutA.referens_id), sida)
          .toBe(forekomster(res.text, `data-referens="${slutA.referens_id}"`));
      } else {
        expect(res.text, sida).not.toContain(slutA.referens_id);
      }
    }
    const undantag = await ok('las_undantag', {});
    expect(JSON.stringify(undantag.poster)).not.toContain(projektId);
    const ko = await ok('hamta_drive_ko', {}, agentAuth()) as unknown as Kopostsvar[];
    expect(ko.find((k) => k.referens_id === slutA.referens_id)?.ko_status).toBe('fel');
  });

  it('SV c efter en omstart skrivs slutkopian ur den frysta texten, aldrig ur en ny rendering', async () => {
    const fore = await antal();
    await withAdmin((c) => c.query('UPDATE projects SET name = $2 WHERE id = $1', [projektId, 'Nytt namn efter avslutet']));
    const svar = await svep({});
    const k = svar.arbetslista.drive_ko.find((r) => r.referens_id === slutA.referens_id)!;
    expect(k).toBeDefined();
    expect(k.registertext).toBe(slutA.registertext);
    expect(k.registertext).toContain(PROJEKTNAMN);
    expect(k.registertext).not.toContain('Nytt namn efter avslutet');
    expect(k.registerhash).toBe(slutA.registerhash);
    expect(await antal()).toEqual(fore);

    const kalla = await readFile(fileURLToPath(new URL('../src/services/uppdragSvep.ts', import.meta.url)), 'utf8');
    expect(kalla).not.toContain('renderaRegisterkopia');
    expect(kalla).toContain('frysOversattaKoposter(client, companyId, oppna)');
  });

  it('SV d utfallet skriven skriver bara köpostens kolumner och ersätter den äldre versionen', async () => {
    const fore = { historik: await frystHistorik(), antal: await antal(), slut: await referensrad(slutA.referens_id),
      v1: await referensrad(kopost1A.id) };
    const svar = await svep({ drive_kopior: [{
      referens_id: slutA.referens_id, registerversion: slutA.registerversion, registerhash: slutA.registerhash,
      utfall: { lage: 'skriven', drive_id: DRIVE_A },
    }] });
    expect(svar.hoppade_kopior).toEqual([]);
    expect(await referensrad(slutA.referens_id)).toEqual({
      ...fore.slut, ko_status: 'skriven', extern_id: DRIVE_A, forsok: 2, ko_fel: null, status: fore.slut.status,
    });
    expect(await referensrad(kopost1A.id)).toEqual({ ...fore.v1, ko_status: 'ersatt' });
    const ko = svar.arbetslista.drive_ko.map((k) => k.referens_id);
    expect(ko).not.toContain(slutA.referens_id);
    expect(ko).not.toContain(kopost1A.id);
    expect(await antal()).toEqual(fore.antal);
    expect(await frystHistorik()).toEqual(fore.historik);
  });

  it('SV e ett förlorat svar kvitteras igen utan ändring, och ett sent fel fälls', async () => {
    const fore = { rad: await referensrad(slutA.referens_id), antal: await antal() };
    const kvittens = {
      referens_id: slutA.referens_id, registerversion: slutA.registerversion, registerhash: slutA.registerhash,
      utfall: { lage: 'skriven', drive_id: DRIVE_A },
    };
    await svep({ drive_kopior: [kvittens] });
    expect(await referensrad(slutA.referens_id)).toEqual(fore.rad);
    const direkt = await act('rapportera_drive_kopia', kvittens, agentAuth());
    expect(direkt.status, JSON.stringify(direkt.body)).toBe(200);
    expect(await referensrad(slutA.referens_id)).toEqual(fore.rad);
    const sentFel = await act('rapportera_drive_kopia', { ...kvittens, utfall: { lage: 'fel', fel: 'För sent' } }, agentAuth());
    expect(sentFel.status, JSON.stringify(sentFel.body)).toBe(409);
    expect(sentFel.body.error).toBe('ingen_oppen_kopost');
    expect(await referensrad(slutA.referens_id)).toEqual(fore.rad);
    expect(await antal()).toEqual(fore.antal);
  });

  it('SV f kvittensen direkt på avtal B:s slutkopia: fel, annan version och rätt version', async () => {
    const version = { registerversion: slutB.registerversion, registerhash: slutB.registerhash };
    const fel = await act('rapportera_drive_kopia', {
      referens_id: slutB.referens_id, ...version, utfall: { lage: 'fel', fel: 'Drive: kvot' },
    }, agentAuth());
    expect(fel.status, JSON.stringify(fel.body)).toBe(200);
    expect(await referensrad(slutB.referens_id)).toMatchObject({ ko_status: 'fel', forsok: 1 });

    const efterFel = await referensrad(slutB.referens_id);
    const annan = await act('rapportera_drive_kopia', {
      referens_id: slutB.referens_id, registerversion: slutB.registerversion + 1, registerhash: slutB.registerhash,
      utfall: { lage: 'skriven', drive_id: DRIVE_B },
    }, agentAuth());
    expect(annan.status, JSON.stringify(annan.body)).toBe(409);
    expect(annan.body.error).toBe('kvittens_annan_version');
    expect(await referensrad(slutB.referens_id)).toEqual(efterFel);

    const ratt = await act('rapportera_drive_kopia', {
      referens_id: slutB.referens_id, ...version, utfall: { lage: 'skriven', drive_id: DRIVE_B },
    }, agentAuth());
    expect(ratt.status, JSON.stringify(ratt.body)).toBe(200);
    expect(await referensrad(slutB.referens_id)).toMatchObject({ ko_status: 'skriven', extern_id: DRIVE_B });
  });

  it('SV g en köpost utan version på ett uppdrag stängt utan avslutet hoppas och fälls direkt', async () => {
    const pid = (await ok('create_project', { name: 'Stängt utan avslutet' })).id as string;
    const aid = await nyttAvtal(pid, 'Avtal stängt utan avslutet', { L1: 'pagar' });
    const planterad = await withAdmin(async (c) => (await c.query(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
       VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING *`,
      [companyId, aid, `registerkopia:${aid}`],
    )).rows[0]);
    await ok('set_project_status', { project_id: pid, status: 'closed' });
    const rapport = { referens_id: planterad.id, utfall: { lage: 'skriven', drive_id: '1SlUtKoPiAnSkRiVeN0000000000000003' } };
    const svar = await svep({ drive_kopior: [rapport] });
    expect(svar.hoppade_kopior).toEqual([{ referens_id: planterad.id, contract_id: aid, project_id: pid, projektstatus: 'closed' }]);
    expect(await referensrad(planterad.id)).toEqual(planterad);
    const direkt = await act('rapportera_drive_kopia', rapport, agentAuth());
    expect(direkt.status, JSON.stringify(direkt.body)).toBe(409);
    expect(direkt.body.error).toBe('uppdrag_avslutat');
    expect(await referensrad(planterad.id)).toEqual(planterad);
  });
});

// ---------------------------------------------------------------------------
// DK: dokumentationen
// ---------------------------------------------------------------------------

describe('DK dokumentationen', () => {
  it('DK a åtgärdskatalogen, arkitekturen och sessionsloggen beskriver avslutet', async () => {
    const dok = (fil: string) => readFile(fileURLToPath(new URL(`../../docs/${fil}`, import.meta.url)), 'utf8');
    const mcp = await dok('MCP_ACTIONS.md');
    for (const namn of ['avslutsregel_obeslutad', 'slutkopia', 'uppdrag_avslutat']) expect(mcp, namn).toContain(namn);
    const arkitektur = await dok('ARKITEKTUR.md');
    expect(arkitektur).toContain('**Avslutet och slutkopian (FR-8, FR-11, B-17, Story 8.1).**');
    expect(arkitektur).toContain('uppdrag_anteckning');
    const status = await dok('STATUS.md');
    const logg = status.slice(status.indexOf('## Sessionslogg'));
    const forsta = logg.split('\n').find((rad) => rad.startsWith('- **'));
    expect(forsta).toContain('8-1-avslutet');
  });
});
