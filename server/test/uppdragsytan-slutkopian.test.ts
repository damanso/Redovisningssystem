// Story 8.1 (FR-8, FR-11, B-11, B-17): slutkopian vid avslutet, skrivskyddet
// efteråt och svepet som färdigställer kopian på ett stängt uppdrag.
//
// Riskerna provet täcker, genom åtgärden, undantagsvyn, svepet och databasen:
//
//   * **En slutkopia som renderas om efter stängningen.** Kopian ska skrivas ur
//     det innehåll och den hash som frystes i avslutets transaktion, aldrig ur
//     dagens rader; annars är kopian inte registret som David avslutade mot.
//   * **En stängning utan kopia.** Versionen fryses och köas före stängningen, i
//     samma transaktion, så att ett stängt uppdrag aldrig saknar sin sista version.
//   * **En kopia som kvitterar en annan version.** Kvittensen ekar version och hash,
//     och en upprepad kvittens efter ett förlorat svar ger ingen andra kopia.
//   * **En kvittens som öppnar historiken.** Triggerns undantag släpper bara fyra
//     kolumner på registerkopians köpost; allt annat på ett stängt uppdrag fälls.
//   * **En köpost som blir Davids fråga.** Kön och dess fel syns bara på driftytan,
//     aldrig i en vy eller i undantagsvyns poster (NFR-3).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Client } from 'pg';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { loadMigrations } from '../src/db/migrate.js';
import { koaRegisterkopia } from '../src/services/uppdragReferens.js';

const PASSWORD = 'mycket-hemligt-losen-123';

let user: TestUser;
let companyId = '';
let agentToken = '';
let ua: ReturnType<typeof supertest.agent>;

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const agentAuth = () => ({ Authorization: `Bearer ${agentToken}` });
const co = () => `/api/companies/${companyId}`;

type Svar = { status: number; body: Record<string, unknown> };

async function act(namn: string, kropp: Record<string, unknown>, headers = auth()): Promise<Svar> {
  return await api.post(`${co()}/actions/${namn}`).set(headers).send(kropp) as unknown as Svar;
}

async function ok(namn: string, kropp: Record<string, unknown>, headers = auth()): Promise<Record<string, unknown>> {
  const res = await act(namn, kropp, headers);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

async function begar(namn: string, kropp: Record<string, unknown>): Promise<string> {
  const res = await act(namn, kropp);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(202);
  return (res.body.approval as { id: string }).id;
}

/** David säger ja i undantagsvyn, som kriterium 2 säger. */
async function jaIUndantagsvyn(approvalId: string): Promise<void> {
  const res = await ua.post(`/app/c/${companyId}/uppdrag`).type('form').send({ handling: 'ja', approval_id: approvalId });
  expect(res.status, res.text.slice(0, 300)).toBe(302);
}

async function nyttProjekt(namn: string): Promise<string> {
  return (await ok('create_project', { name: namn })).id as string;
}

/** Ett avtal på projektet, med leverabler som ägarrollen lägger in (importen föder `ej_paborjad`). */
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

interface Versionsrad {
  id: string; registerversion: number; innehall: string; registerhash: string; skapad_nar: string;
}

async function versioner(contractId: string): Promise<Versionsrad[]> {
  return withAdmin(async (c) => (await c.query<Versionsrad>(
    `SELECT id, registerversion, innehall, registerhash, skapad_nar::text AS skapad_nar
       FROM uppdrag_registerkopia WHERE contract_id = $1 ORDER BY registerversion`,
    [contractId],
  )).rows);
}

interface Kopostrad {
  id: string; ko_status: string | null; ko_fel: string | null; registerkopia_id: string | null;
  registerhash: string | null; extern_id: string; forsok: number; status: string; created_at: string;
}

/** Registerkopians köposter för avtalet, som ägarrollen läser dem. */
async function koposter(contractId: string): Promise<Kopostrad[]> {
  return withAdmin(async (c) => (await c.query<Kopostrad>(
    `SELECT id, ko_status, ko_fel, registerkopia_id, registerhash, extern_id, forsok, status,
            created_at::text AS created_at
       FROM uppdrag_referens WHERE contract_id = $1 AND extern_nyckel = 'registerkopia'
      ORDER BY created_at, id`,
    [contractId],
  )).rows);
}

/** Hela raden som JSON, för jämförelser av «i övrigt oförändrad». */
async function referensrad(id: string): Promise<Record<string, unknown>> {
  return withAdmin(async (c) => (await c.query<{ rad: Record<string, unknown> }>(
    'SELECT row_to_json(r) AS rad FROM uppdrag_referens r WHERE id = $1', [id],
  )).rows[0]!.rad);
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// Huvudfallet: ett uppdrag med avtal A och B, alla leverabler godkända, version 1
// för A, en köpost utan version för B och en vanlig Drive-referens på A, allt
// före förslaget. SK a gör avslutet; SK b–d läser samma uppdrag i filens ordning.
// ---------------------------------------------------------------------------

const PROJEKTNAMN = 'Uppdrag Slutkopian';
const KODER = { A: ['L1', 'L2'], B: ['M1'] } as const;

let projektId = '';
let avtal: { A: string; B: string } = { A: '', B: '' };
let forslag = '';
let version1A: Versionsrad;
let kopostUtanVersionB = '';
let fore: { versioner: Record<'A' | 'B', Versionsrad[]>; koposter: Record<'A' | 'B', Kopostrad[]>; radB: Record<string, unknown> };

beforeAll(async () => {
  user = await registerUser('slutkopian');
  companyId = await createCompany(user.token, 'Slutkopian AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });

  const tok = await api.post(`${co()}/agent-tokens`).set(auth()).send({ name: 'Hermes' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentToken = tok.body.token;

  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303]).toContain(login.status);

  projektId = await nyttProjekt(PROJEKTNAMN);
  avtal = {
    A: await nyttAvtal(projektId, 'Avtal A', { L1: 'godkand', L2: 'godkand' }),
    B: await nyttAvtal(projektId, 'Avtal B', { M1: 'godkand' }),
  };

  // En tidigare version för A, som en registerändring hade frusit den.
  await withTenantTransaction(user.userId, companyId, (c) => koaRegisterkopia(c, companyId, avtal.A));
  version1A = (await versioner(avtal.A))[0]!;

  // En äldre köpost utan version för B (köad före Story 3.3).
  kopostUtanVersionB = await withAdmin(async (c) => (await c.query<{ id: string }>(
    `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
     VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
    [companyId, avtal.B, `registerkopia:${avtal.B}`],
  )).rows[0]!.id);

  // En vanlig Drive-referens på A (SV a).
  await withAdmin((c) => c.query(
    `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id) VALUES ($1, $2, 'drive', $3)`,
    [companyId, avtal.A, '1VaNlIgDrIvErEfErEnS0000000000001'],
  ));

  fore = {
    versioner: { A: await versioner(avtal.A), B: await versioner(avtal.B) },
    koposter: { A: await koposter(avtal.A), B: await koposter(avtal.B) },
    radB: await referensrad(kopostUtanVersionB),
  };
  forslag = await begar('avsluta_uppdrag', { project_id: projektId });
});

/** Den nya versionen och dess köpost för avtalet efter avslutet. */
async function slutkopia(nyckel: 'A' | 'B'): Promise<{ version: Versionsrad; kopost: Kopostrad }> {
  const nya = (await versioner(avtal[nyckel])).filter((v) => !fore.versioner[nyckel].some((f) => f.id === v.id));
  expect(nya, `nya versioner för avtal ${nyckel}`).toHaveLength(1);
  const kopost = (await koposter(avtal[nyckel])).filter((k) => k.registerkopia_id === nya[0]!.id);
  expect(kopost, `köpost för avtal ${nyckel}s nya version`).toHaveLength(1);
  return { version: nya[0]!, kopost: kopost[0]! };
}

// ---------------------------------------------------------------------------
// SK: slutkopian fryses och köas i avslutets transaktion, före stängningen
// ---------------------------------------------------------------------------

describe('SK slutkopian vid avslutet', () => {
  it('SK a ja i undantagsvyn fryser en ny version per avtal och köar den', async () => {
    await jaIUndantagsvyn(forslag);

    for (const nyckel of ['A', 'B'] as const) {
      const hogsta = Math.max(0, ...fore.versioner[nyckel].map((v) => v.registerversion));
      const { version, kopost } = await slutkopia(nyckel);
      expect(version.registerversion).toBe(hogsta + 1);
      expect(version.registerhash).toBe(sha256(version.innehall));
      expect(version.innehall).toContain(PROJEKTNAMN);
      for (const kod of KODER[nyckel]) expect(version.innehall).toContain(`| ${kod} |`);
      expect(kopost.ko_status).toBe('koad');
      expect(kopost.registerhash).toBe(version.registerhash);
      const nyaKoposter = (await koposter(avtal[nyckel])).filter((k) => !fore.koposter[nyckel].some((f) => f.id === k.id));
      expect(nyaKoposter.map((k) => k.id)).toEqual([kopost.id]);
    }
    expect(fore.versioner.A.map((v) => v.registerversion)).toEqual([1]);

    const lage = await withAdmin(async (c) => (await c.query<{ status: string; avslutat_med_oppna: string[] | null }>(
      `SELECT p.status, c.avslutat_med_oppna FROM contracts c JOIN projects p ON p.id = c.project_id
        WHERE c.id = ANY($1::uuid[]) ORDER BY c.name`,
      [[avtal.A, avtal.B]],
    )).rows);
    expect(lage).toEqual([
      { status: 'closed', avslutat_med_oppna: [] },
      { status: 'closed', avslutat_med_oppna: [] },
    ]);
  });

  it('SK b versionen, köposten och beslutsraden skrevs i en transaktion, före stängningen', async () => {
    const beslut = await withAdmin(async (c) => (await c.query<{ created_at: string }>(
      'SELECT created_at::text AS created_at FROM uppdrag_beslut WHERE approval_id = $1', [forslag],
    )).rows);
    expect(beslut).toHaveLength(1);
    for (const nyckel of ['A', 'B'] as const) {
      const { version, kopost } = await slutkopia(nyckel);
      expect(version.skapad_nar).toBe(beslut[0]!.created_at);
      expect(kopost.created_at).toBe(beslut[0]!.created_at);
    }

    const audit = await withAdmin(async (c) => (await c.query<{ id: string; action: string; entity_id: string }>(
      `SELECT id::text, action, entity_id FROM audit_log
        WHERE company_id = $1 AND action IN ('uppdrag.avslutat_med_oppna', 'project.set_status')
        ORDER BY id`,
      [companyId],
    )).rows);
    const stangning = audit.filter((r) => r.action === 'project.set_status' && r.entity_id === projektId);
    expect(stangning).toHaveLength(1);
    for (const avtalId of [avtal.A, avtal.B]) {
      const listrad = audit.filter((r) => r.action === 'uppdrag.avslutat_med_oppna' && r.entity_id === avtalId);
      expect(listrad).toHaveLength(1);
      expect(BigInt(listrad[0]!.id) < BigInt(stangning[0]!.id)).toBe(true);
    }

    // En version efter stängningen fälls av triggern: en version som finns skrevs före den.
    await expect(withAdmin((c) => c.query(
      `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
       VALUES ($1, $2, 99, 'efter avslutet', '[]'::jsonb, $3)`,
      [companyId, avtal.A, sha256('efter avslutet')],
    ))).rejects.toThrow(/uppdraget är avslutat/);
  });

  it('SK c beslutsraden pekar på varje avtals slutkopia', async () => {
    const rad = await withAdmin(async (c) => (await c.query<{
      kalla_typ: string; contract_id: string | null;
      handling: { typ: string; avtal: Array<{ contract_id: string; slutkopia: unknown }> };
    }>('SELECT kalla_typ, contract_id, handling FROM uppdrag_beslut WHERE approval_id = $1', [forslag])).rows[0]!);
    expect(rad.kalla_typ).toBe('avslut');
    expect(rad.contract_id).toBeNull();
    expect(rad.handling.typ).toBe('uppdrag_avslutat');
    expect(rad.handling.avtal).toHaveLength(2);
    for (const nyckel of ['A', 'B'] as const) {
      const { version } = await slutkopia(nyckel);
      const post = rad.handling.avtal.find((a) => a.contract_id === avtal[nyckel]);
      expect(post?.slutkopia).toEqual({
        registerkopia_id: version.id, registerversion: version.registerversion, registerhash: version.registerhash,
      });
    }
  });

  it('SK d en köpost utan version ersätts; version 1:s köpost står kvar koad', async () => {
    expect(await referensrad(kopostUtanVersionB)).toEqual({ ...fore.radB, ko_status: 'ersatt' });
    const v1 = (await koposter(avtal.A)).filter((k) => k.registerkopia_id === version1A.id);
    expect(v1.map((k) => k.ko_status)).toEqual(['koad']);
  });
});

// ---------------------------------------------------------------------------
// TR: triggern på varje modultabell och undantaget för registerkopians köpost
// ---------------------------------------------------------------------------

/** Ett uppdrag för TR, med en rad i var och en av de tabeller som prövas. */
interface Truppdrag {
  projektId: string; avtalId: string; leverabelId: string; signalId: string;
  vanligRef: string; kopostUtanVersion: string;
}

async function trUppdrag(namn: string): Promise<Truppdrag> {
  const projektId = await nyttProjekt(namn);
  const avtalId = await nyttAvtal(projektId, `Avtal ${namn}`, { L1: 'godkand' });
  const leverabelId = await withAdmin(async (c) => (await c.query<{ id: string }>(
    "SELECT id FROM uppdrag_leverabel WHERE contract_id = $1 AND kod = 'L1'", [avtalId],
  )).rows[0]!.id);
  await ok('skriv_uppdragsanteckning', { contract_id: avtalId, text: 'Före avslutet' });
  await ok('satt_bedomning', { contract_id: avtalId, period_start: '2026-09-01', period_slut: '2026-09-30', lage: 'pa_spar' });
  const signalId = (await ok('tand_scopesignal', { contract_id: avtalId, fras: 'kan ni även' })).id as string;
  const [vanligRef, kopostUtanVersion] = await withAdmin(async (c) => [
    (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id) VALUES ($1, $2, 'drive', $3) RETURNING id`,
      [companyId, avtalId, '1TrVaNlIgReFeReNs00000000000000001'],
    )).rows[0]!.id,
    (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
       VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
      [companyId, avtalId, `registerkopia:${avtalId}`],
    )).rows[0]!.id,
  ]);
  return { projektId, avtalId, leverabelId, signalId, vanligRef, kopostUtanVersion };
}

/**
 * Kriteriets skrivningar, en form per ord: baseline, register, bedömning,
 * signaler, avgöranden, mått och anteckningar. Varje rad har giltiga värden i
 * övrigt; kontrollen på ett aktivt uppdrag visar att bara triggern fäller dem.
 */
const TR_SKRIVNINGAR: Array<[string, (c: Client, t: Truppdrag) => Promise<unknown>]> = [
  ['INSERT uppdrag_anteckning', (c, t) => c.query(
    `INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av) VALUES ($1, $2, 'Efter avslutet', $3)`,
    [companyId, t.avtalId, user.userId])],
  ['INSERT uppdrag_bedomning', (c, t) => c.query(
    `INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska)
     VALUES ($1, $2, '2026-10-01', '2026-10-31', 'risk', true)`, [companyId, t.avtalId])],
  ['INSERT uppdrag_bedomningsbegaran', (c, t) => c.query(
    'INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av) VALUES ($1, $2, $3)',
    [companyId, t.avtalId, user.userId])],
  ['INSERT uppdrag_scopesignal', (c, t) => c.query(
    `INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras) VALUES ($1, $2, 'också det här')`,
    [companyId, t.avtalId])],
  ['INSERT uppdrag_scopeavgorande', (c, t) => c.query(
    `INSERT INTO uppdrag_scopeavgorande (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar)
     VALUES ($1, $2, $3, 99, 'innanfor', $4, now())`, [companyId, t.avtalId, t.signalId, user.userId])],
  ['INSERT uppdrag_matt', (c, t) => c.query(
    `INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage)
     VALUES ($1, $2, 'Mått efter avslutet', 'harleds_ej', 'harleds_ej')`, [companyId, t.avtalId])],
  ['INSERT uppdrag_leverabel_handelse', (c, t) => c.query(
    `INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, fran, till, bekraftat_av)
     VALUES ($1, $2, $3, 'godkand', 'godkand', 'David')`, [companyId, t.avtalId, t.leverabelId])],
  ['INSERT uppdrag_scopelinje', (c, t) => c.query(
    `INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, "text") VALUES ($1, $2, 'innanfor', 'Efter avslutet')`,
    [companyId, t.avtalId])],
  ['INSERT uppdrag_registerkopia', (c, t) => c.query(
    `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
     VALUES ($1, $2, 99, 'efter avslutet', '[]'::jsonb, $3)`, [companyId, t.avtalId, sha256('efter avslutet')])],
  ['INSERT contract_parts', (c, t) => c.query(
    `INSERT INTO contract_parts (company_id, contract_id, code, name, valid_from)
     VALUES ($1, $2, 'S9', 'Fas efter avslutet', '2026-03-01')`, [companyId, t.avtalId])],
  ['UPDATE uppdrag_leverabel.status', (c, t) => c.query(
    "UPDATE uppdrag_leverabel SET status = 'levererad' WHERE id = $1", [t.leverabelId])],
  ['UPDATE contracts.bedomning_intervall_dagar', (c, t) => c.query(
    'UPDATE contracts SET bedomning_intervall_dagar = 14 WHERE id = $1', [t.avtalId])],
];

/** Tabellerna i TR b som TR d räknar per avtal; `contracts` räknas på sitt id. */
const TR_TABELLER = [
  'uppdrag_anteckning', 'uppdrag_bedomning', 'uppdrag_bedomningsbegaran', 'uppdrag_scopesignal',
  'uppdrag_scopeavgorande', 'uppdrag_matt', 'uppdrag_leverabel_handelse', 'uppdrag_scopelinje',
  'uppdrag_registerkopia', 'contract_parts', 'uppdrag_leverabel',
] as const;

/** Raderna per tabell för avtalet, lästa som `app` genom tenant-transaktionen. */
async function raknaSomApp(avtalId: string): Promise<Record<string, number>> {
  return withTenantTransaction(user.userId, companyId, async (c) => {
    const antal: Record<string, number> = {};
    for (const tabell of TR_TABELLER) {
      antal[tabell] = (await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`, [companyId, avtalId],
      )).rows[0]!.n;
    }
    antal.contracts = (await c.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM contracts WHERE company_id = $1 AND id = $2', [companyId, avtalId],
    )).rows[0]!.n;
    return antal;
  });
}

describe('TR triggern och undantaget', () => {
  let T: Truppdrag;
  let K: Truppdrag;
  let foreAvslut: Record<string, number>;
  let slutKopost = '';
  let slutVersion = '';

  beforeAll(async () => {
    T = await trUppdrag('Uppdrag T');
    K = await trUppdrag('Uppdrag K');
    foreAvslut = await raknaSomApp(T.avtalId);
    const q = await begar('avsluta_uppdrag', { project_id: T.projektId });
    const ja = await api.post(`${co()}/approvals/${q}/approve`).set(auth()).send({});
    expect(ja.status, JSON.stringify(ja.body)).toBe(200);
    [slutKopost, slutVersion] = await withAdmin(async (c) => {
      const r = (await c.query<{ id: string; registerkopia_id: string }>(
        'SELECT id, registerkopia_id FROM uppdrag_referens WHERE contract_id = $1 AND registerkopia_id IS NOT NULL',
        [T.avtalId],
      )).rows;
      expect(r).toHaveLength(1);
      return [r[0]!.id, r[0]!.registerkopia_id];
    });
  });

  it('TR a varje uppdrag_*-tabell har triggern utom beslutet och dokumentförteckningens två', async () => {
    const { alla, medTrigger, handelser } = await withAdmin(async (c) => ({
      alla: (await c.query<{ relname: string }>(
        `SELECT relname FROM pg_class
          WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND left(relname, 8) = 'uppdrag_'
          ORDER BY relname`,
      )).rows.map((r) => r.relname),
      medTrigger: (await c.query<{ relname: string }>(
        `SELECT DISTINCT k.relname FROM pg_trigger t
           JOIN pg_class k ON k.oid = t.tgrelid
           JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE NOT t.tgisinternal AND p.proname = 'vagrar_skrivning_pa_avslutat'
            AND k.relnamespace = 'public'::regnamespace AND k.relkind = 'r' AND left(k.relname, 8) = 'uppdrag_'
          ORDER BY k.relname`,
      )).rows.map((r) => r.relname),
      handelser: (await c.query<{ event_manipulation: string }>(
        `SELECT event_manipulation FROM information_schema.triggers
          WHERE trigger_name = 'uppdrag_anteckning_vagrar_avslutat' AND event_object_table = 'uppdrag_anteckning'
          ORDER BY event_manipulation`,
      )).rows.map((r) => r.event_manipulation),
    }));
    expect(alla).toHaveLength(16);
    expect(alla.filter((t) => !medTrigger.includes(t))).toEqual(['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot']);
    expect(medTrigger).toContain('uppdrag_anteckning');
    expect(handelser).toEqual(['DELETE', 'INSERT', 'UPDATE']);
  });

  it('TR b varje skrivning på det avslutade uppdraget fälls av triggern', async () => {
    // Kontroll: samma skrivningar går igenom på ett aktivt uppdrag, så att det
    // är triggern och inget annat villkor som fäller dem på T.
    await withAdmin(async (c) => {
      await c.query('BEGIN');
      try {
        for (const [namn, skriv] of TR_SKRIVNINGAR) {
          await skriv(c, K).catch((e: Error) => { throw new Error(`kontrollen ${namn}: ${e.message}`); });
        }
      } finally {
        await c.query('ROLLBACK');
      }
    });
    for (const [namn, skriv] of TR_SKRIVNINGAR) {
      await expect(withAdmin((c) => skriv(c, T)), namn).rejects.toThrow(/uppdraget är avslutat/);
    }
  });

  it('TR c åtgärderna och Lägets formulär skriver inget på det avslutade uppdraget', async () => {
    const fore = await raknaSomApp(T.avtalId);
    const anteckning = await act('skriv_uppdragsanteckning', { contract_id: T.avtalId, text: 'Efter avslutet' });
    expect(anteckning.status, JSON.stringify(anteckning.body)).toBe(409);
    expect(anteckning.body.error).toBe('uppdrag_avslutat');

    const res = await ua.post(`/app/c/${companyId}/projects/${T.projektId}/laget`).type('form')
      .send({ contract_id: T.avtalId, text: 'Efter avslutet i vyn' });
    expect(res.status, res.text.slice(0, 300)).toBe(302);
    const plats = String(res.headers.location);
    expect(plats).toContain('fel=');
    expect(decodeURIComponent(plats)).toContain('Anteckningsloggen är läsbar');

    const bedomning = await act('satt_bedomning', {
      contract_id: T.avtalId, period_start: '2026-10-01', period_slut: '2026-10-31', lage: 'risk',
    });
    expect(bedomning.status, JSON.stringify(bedomning.body)).toBe(409);
    const signal = await act('tand_scopesignal', { contract_id: T.avtalId, fras: 'kan ni även' });
    expect(signal.status, JSON.stringify(signal.body)).toBe(409);
    expect(await raknaSomApp(T.avtalId)).toEqual(fore);
  });

  it('TR d historiken är läsbar som app och sidorna öppnas', async () => {
    // Avslutet frös själv slutkopian (SK a); utöver den är varje tabell orörd.
    expect(await raknaSomApp(T.avtalId)).toEqual({ ...foreAvslut, uppdrag_registerkopia: foreAvslut.uppdrag_registerkopia! + 1 });
    for (const sida of ['', '/laget', '/leveranserna', '/kontraktet', '/bedomning']) {
      const res = await ua.get(`/app/c/${companyId}/projects/${T.projektId}${sida}`);
      expect(res.status, `${sida || 'förstasidan'} gav ${res.status}`).toBe(200);
    }
  });

  it('TR e undantaget släpper köpostens fyra kolumner på slutkopian', async () => {
    await withAdmin((c) => c.query(
      `UPDATE uppdrag_referens SET ko_status = 'fel', ko_fel = 'Drive svarar inte', forsok = forsok + 1 WHERE id = $1`,
      [slutKopost],
    ));
    await withAdmin((c) => c.query(
      `UPDATE uppdrag_referens SET ko_status = 'skriven', ko_fel = NULL, extern_id = $2 WHERE id = $1`,
      [slutKopost, '1TrSlUtKoPiAnSkRiVeN00000000000001'],
    ));
    const rad = await referensrad(slutKopost);
    expect(rad).toMatchObject({ ko_status: 'skriven', ko_fel: null, forsok: 1, extern_id: '1TrSlUtKoPiAnSkRiVeN00000000000001' });
  });

  it('TR f undantaget släpper inget annat', async () => {
    const forsok: Array<[string, (c: Client) => Promise<unknown>]> = [
      ['status på slutkopians köpost', (c) => c.query("UPDATE uppdrag_referens SET status = 'levande' WHERE id = $1", [slutKopost])],
      ['ko_status med senast_verifierad', (c) => c.query(
        "UPDATE uppdrag_referens SET ko_status = 'fel', senast_verifierad = now() WHERE id = $1", [slutKopost])],
      ['titel_vid_lankning', (c) => c.query("UPDATE uppdrag_referens SET titel_vid_lankning = 'Ny titel' WHERE id = $1", [slutKopost])],
      ['DELETE av köposten', (c) => c.query('DELETE FROM uppdrag_referens WHERE id = $1', [slutKopost])],
      ['INSERT av en ny köpost', (c) => c.query(
        `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
         VALUES ($1, $2, 'drive', 'registerkopia-efter', 'registerkopia', 'drive:sparrmapp', 'koad')`, [companyId, T.avtalId])],
      ['ko_status på en vanlig referens', (c) => c.query("UPDATE uppdrag_referens SET ko_status = 'koad' WHERE id = $1", [T.vanligRef])],
      ['ko_status på en köpost utan version', (c) => c.query(
        "UPDATE uppdrag_referens SET ko_status = 'koad' WHERE id = $1", [T.kopostUtanVersion])],
      ['innehall på versionsraden', (c) => c.query(
        "UPDATE uppdrag_registerkopia SET innehall = 'omskriven' WHERE id = $1", [slutVersion])],
    ];
    for (const [namn, skriv] of forsok) {
      await expect(withAdmin(skriv), namn).rejects.toThrow(/uppdraget är avslutat/);
    }
  });

  it('TR g triggern är oförändrad för ett aktivt uppdrag', async () => {
    const kopia = await withTenantTransaction(user.userId, companyId, (c) => koaRegisterkopia(c, companyId, K.avtalId));
    await withAdmin((c) => c.query(
      "UPDATE uppdrag_referens SET status = 'levande', senast_verifierad = now() WHERE id = $1", [kopia.referens_id],
    ));
    const rad = await referensrad(kopia.referens_id);
    expect(rad.status).toBe('levande');
    expect(rad.senast_verifierad).not.toBeNull();
  });

  it('TR h migrationen är idempotent, kolumnen fryst historik och undantaget namnger fyra kolumner', async () => {
    const m = (await loadMigrations()).find((x) => x.name === 'avslut');
    expect(m, 'migrationen avslut').toBeDefined();
    await withAdmin((c) => c.query(m!.sql));
    const { kolumn, funktion } = await withAdmin(async (c) => ({
      kolumn: (await c.query<{ typ: string; notnull: boolean; kommentar: string | null }>(
        `SELECT format_type(a.atttypid, a.atttypmod) AS typ, a.attnotnull AS notnull,
                col_description(a.attrelid, a.attnum) AS kommentar
           FROM pg_attribute a WHERE a.attrelid = 'contracts'::regclass AND a.attname = 'avslutat_med_oppna'`,
      )).rows[0]!,
      funktion: (await c.query<{ def: string }>(
        "SELECT pg_get_functiondef('vagrar_skrivning_pa_avslutat'::regproc) AS def",
      )).rows[0]!.def,
    }));
    expect(kolumn.typ).toBe('text[]');
    expect(kolumn.notnull).toBe(false);
    expect(kolumn.kommentar ?? '').toMatch(/^FRYST HISTORIK\./);
    expect(kolumn.kommentar ?? '').toContain('Story 8.2');
    for (const namn of ['ko_status', 'ko_fel', 'forsok', 'extern_id']) expect(funktion).toContain(namn);
  });
});

// ---------------------------------------------------------------------------
// SV: svepet färdigställer slutkopian på det stängda huvudfallet. Fallen läser
// och kvitterar samma köposter i filens ordning; SV h står efter SV b, eftersom
// dess sista påstående läser köposten i läget `fel` före SV d:s kvittens.
// ---------------------------------------------------------------------------

interface Kopost { referens_id: string; contract_id: string; registerversion: number; registerhash: string; registertext: string; ko_status: string }
interface Svepsvar {
  lage: string;
  hoppade_kopior: unknown[];
  arbetslista: { referenser: Array<{ referens_id: string; contract_id: string }>; drive_ko: Kopost[] };
}

async function svep(indata: Record<string, unknown>): Promise<Svepsvar> {
  const svar = await ok('kor_uppdragssvep', indata, agentAuth()) as unknown as Svepsvar;
  expect(svar.lage).toBe('svep_kort');
  return svar;
}

/** Den frysta historiken för huvudfallet, som ägarrollen läser den. */
async function frystHistorik(): Promise<Record<string, unknown[]>> {
  const avtalen = [avtal.A, avtal.B];
  return withAdmin(async (c) => {
    const las = async (sql: string, params: unknown[]) => (await c.query<{ rad: unknown }>(sql, params)).rows.map((r) => r.rad);
    return {
      registerkopia: await las('SELECT row_to_json(x) AS rad FROM uppdrag_registerkopia x WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtalen]),
      leverabel: await las('SELECT row_to_json(x) AS rad FROM uppdrag_leverabel x WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtalen]),
      handelse: await las('SELECT row_to_json(x) AS rad FROM uppdrag_leverabel_handelse x WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtalen]),
      bedomning: await las('SELECT row_to_json(x) AS rad FROM uppdrag_bedomning x WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtalen]),
      beslut: await las('SELECT row_to_json(x) AS rad FROM uppdrag_beslut x WHERE approval_id = $1 OR contract_id = ANY($2::uuid[]) ORDER BY id', [forslag, avtalen]),
      avslutat: await las('SELECT json_build_object($2::text, id, $3::text, avslutat_med_oppna) AS rad FROM contracts WHERE id = ANY($1::uuid[]) ORDER BY id', [avtalen, 'id', 'avslutat_med_oppna']),
    };
  });
}

/** Antalet versioner och köposter för huvudfallets avtal. */
async function antalKopior(): Promise<{ versioner: number; koposter: number }> {
  return withAdmin(async (c) => (await c.query<{ versioner: number; koposter: number }>(
    `SELECT (SELECT count(*)::int FROM uppdrag_registerkopia WHERE contract_id = ANY($1::uuid[])) AS versioner,
            (SELECT count(*)::int FROM uppdrag_referens WHERE contract_id = ANY($1::uuid[]) AND extern_nyckel = 'registerkopia') AS koposter`,
    [[avtal.A, avtal.B]],
  )).rows[0]!);
}

const DRIVE_A = '1SlUtKoPiAnSkRiVeNaVtAlA000000001';
const DRIVE_B = '1SlUtKoPiAnSkRiVeNaVtAlB000000001';

describe('SV svepet efter avslutet', () => {
  it('SV a arbetslistan bär varje köad kopia på det stängda uppdraget men inga referenser', async () => {
    const svar = await svep({});
    for (const nyckel of ['A', 'B'] as const) {
      const koade = (await koposter(avtal[nyckel])).filter((k) => k.ko_status === 'koad' && k.registerkopia_id !== null);
      const forvantat = (await versioner(avtal[nyckel])).flatMap((v) => koade.filter((k) => k.registerkopia_id === v.id)
        .map((k) => ({ referens_id: k.id, registerversion: v.registerversion, registerhash: v.registerhash, registertext: v.innehall })));
      const delad = svar.arbetslista.drive_ko.filter((k) => k.contract_id === avtal[nyckel])
        .map(({ referens_id, registerversion, registerhash, registertext }) => ({ referens_id, registerversion, registerhash, registertext }));
      expect(delad, `avtal ${nyckel}`).toEqual(forvantat);
    }
    expect(svar.arbetslista.drive_ko.filter((k) => k.contract_id === avtal.A).map((k) => k.registerversion)).toEqual([1, 2]);
    expect(svar.arbetslista.drive_ko.filter((k) => k.contract_id === avtal.B).map((k) => k.registerversion)).toEqual([1]);
    expect(svar.arbetslista.referenser.filter((r) => r.contract_id === avtal.A || r.contract_id === avtal.B)).toEqual([]);
  });

  it('SV b ett fel från Drive skrivs på köposten och historiken står orörd', async () => {
    const { version, kopost } = await slutkopia('A');
    const fore = await frystHistorik();
    const svar = await svep({ drive_kopior: [{
      referens_id: kopost.id, registerversion: version.registerversion, registerhash: version.registerhash,
      utfall: { lage: 'fel', fel: 'Drive: avbrott' },
    }] });
    expect(svar.hoppade_kopior).toEqual([]);
    expect(await referensrad(kopost.id)).toMatchObject({ ko_status: 'fel', ko_fel: 'Drive: avbrott', forsok: 1 });
    expect(await frystHistorik()).toEqual(fore);
  });

  it('SV h kön syns bara på driftytan', async () => {
    const { kopost } = await slutkopia('A');
    const sidor = [
      `/app/c/${companyId}/uppdrag`,
      `/app/c/${companyId}/projects/${projektId}/laget`,
      `/app/c/${companyId}/projects/${projektId}`,
      `/app/c/${companyId}/projects/${projektId}/leveranserna`,
      `/app/c/${companyId}/projects/${projektId}/kontraktet`,
    ];
    for (const sida of sidor) {
      const res = await ua.get(sida);
      expect(res.status, sida).toBe(200);
      // Kontraktet listar registerkopians pekare under «Vägen till dokumentet»
      // (Story 3.x), och pekaren är samma rad som köposten. Id:t får stå där
      // bara som pekarens attribut, aldrig som text; köns läge och fel läses av
      // ingen vy.
      expect(res.text.replaceAll(`data-referens="${kopost.id}"`, ''), sida).not.toContain(kopost.id);
      expect(res.text, sida).not.toContain('Drive: avbrott');
    }
    const undantag = await ok('las_undantag', {}) as { poster: unknown[] };
    expect(undantag.poster.filter((p) => JSON.stringify(p).includes(projektId))).toEqual([]);
    const ko = await ok('hamta_drive_ko', {}, agentAuth()) as unknown as Kopost[];
    expect(ko.find((k) => k.referens_id === kopost.id)?.ko_status).toBe('fel');
  });

  it('SV c en omstart skriver kopian ur den frysta texten, aldrig ur en ny rendering', async () => {
    const { version, kopost } = await slutkopia('A');
    const fore = await antalKopior();
    await withAdmin((c) => c.query("UPDATE projects SET name = 'Nytt namn efter avslutet' WHERE id = $1", [projektId]));
    const svar = await svep({});
    const post = svar.arbetslista.drive_ko.find((k) => k.referens_id === kopost.id);
    expect(post?.registertext).toBe(version.innehall);
    expect(post?.registertext).toContain(PROJEKTNAMN);
    expect(post?.registertext).not.toContain('Nytt namn efter avslutet');
    expect(post?.registerhash).toBe(version.registerhash);
    expect(await antalKopior()).toEqual(fore);

    const kalla = readFileSync(fileURLToPath(new URL('../src/services/uppdragSvep.ts', import.meta.url)), 'utf8');
    expect(kalla).not.toContain('renderaRegisterkopia');
    expect(kalla).toContain('frysOversattaKoposter(client, companyId, oppna)');
  });

  it('SV d kvittensen skriver köpostens kolumner, ersätter version 1 och rör ingen historik', async () => {
    const { version, kopost } = await slutkopia('A');
    const v1 = (await koposter(avtal.A)).find((k) => k.registerkopia_id === version1A.id)!;
    const fore = { historik: await frystHistorik(), rad: await referensrad(kopost.id), v1: await referensrad(v1.id), antal: await antalKopior() };
    const svar = await svep({ drive_kopior: [{
      referens_id: kopost.id, registerversion: version.registerversion, registerhash: version.registerhash,
      utfall: { lage: 'skriven', drive_id: DRIVE_A },
    }] });
    expect(svar.hoppade_kopior).toEqual([]);
    expect(await referensrad(kopost.id)).toEqual({
      ...fore.rad, ko_status: 'skriven', extern_id: DRIVE_A, forsok: 2, ko_fel: null,
    });
    expect(await referensrad(v1.id)).toEqual({ ...fore.v1, ko_status: 'ersatt' });
    expect(svar.arbetslista.drive_ko.map((k) => k.referens_id)).not.toContain(kopost.id);
    expect(svar.arbetslista.drive_ko.map((k) => k.referens_id)).not.toContain(v1.id);
    expect(await antalKopior()).toEqual(fore.antal);
    expect(await frystHistorik()).toEqual(fore.historik);
  });

  it('SV e ett förlorat svar kvitteras igen utan en andra kopia', async () => {
    const { version, kopost } = await slutkopia('A');
    const fore = { rad: await referensrad(kopost.id), antal: await antalKopior() };
    const skriven = {
      referens_id: kopost.id, registerversion: version.registerversion, registerhash: version.registerhash,
      utfall: { lage: 'skriven', drive_id: DRIVE_A },
    };
    expect((await svep({ drive_kopior: [skriven] })).hoppade_kopior).toEqual([]);
    expect(await referensrad(kopost.id)).toEqual(fore.rad);
    const direkt = await act('rapportera_drive_kopia', skriven, agentAuth());
    expect(direkt.status, JSON.stringify(direkt.body)).toBe(200);
    expect(await referensrad(kopost.id)).toEqual(fore.rad);
    const fel = await act('rapportera_drive_kopia', { ...skriven, utfall: { lage: 'fel', fel: 'Sent fel' } }, agentAuth());
    expect(fel.status, JSON.stringify(fel.body)).toBe(409);
    expect(fel.body.error).toBe('ingen_oppen_kopost');
    expect(await referensrad(kopost.id)).toEqual(fore.rad);
    expect(await antalKopior()).toEqual(fore.antal);
  });

  it('SV f rapportera_drive_kopia direkt på avtal B:s slutkopia', async () => {
    const { version, kopost } = await slutkopia('B');
    const bas = { referens_id: kopost.id, registerversion: version.registerversion, registerhash: version.registerhash };
    const fel = await act('rapportera_drive_kopia', { ...bas, utfall: { lage: 'fel', fel: 'Drive: kvot' } }, agentAuth());
    expect(fel.status, JSON.stringify(fel.body)).toBe(200);
    expect(await referensrad(kopost.id)).toMatchObject({ ko_status: 'fel', forsok: 1 });

    const efterFel = await referensrad(kopost.id);
    const annan = await act('rapportera_drive_kopia', {
      ...bas, registerversion: version.registerversion + 1, utfall: { lage: 'skriven', drive_id: DRIVE_B },
    }, agentAuth());
    expect(annan.status, JSON.stringify(annan.body)).toBe(409);
    expect(annan.body.error).toBe('kvittens_annan_version');
    expect(await referensrad(kopost.id)).toEqual(efterFel);

    const ratt = await act('rapportera_drive_kopia', { ...bas, utfall: { lage: 'skriven', drive_id: DRIVE_B } }, agentAuth());
    expect(ratt.status, JSON.stringify(ratt.body)).toBe(200);
    expect(await referensrad(kopost.id)).toMatchObject({ ko_status: 'skriven', extern_id: DRIVE_B });
  });

  it('SV g en köpost utan version på ett uppdrag stängt med set_project_status hoppas och fälls direkt', async () => {
    const p = await nyttProjekt('Uppdrag SV g');
    const a = await nyttAvtal(p, 'Avtal SV g', { G1: 'godkand' });
    const id = await withAdmin(async (c) => (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
       VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
      [companyId, a, `registerkopia:${a}`],
    )).rows[0]!.id);
    await ok('set_project_status', { project_id: p, status: 'closed' });
    const fore = await referensrad(id);
    const svar = await svep({ drive_kopior: [{ referens_id: id, utfall: { lage: 'skriven', drive_id: '1SvGuTaNvErSiOn0000000000000000001' } }] });
    expect(svar.hoppade_kopior).toEqual([{ referens_id: id, contract_id: a, project_id: p, projektstatus: 'closed' }]);
    expect(await referensrad(id)).toEqual(fore);
    const direkt = await act('rapportera_drive_kopia', { referens_id: id, utfall: { lage: 'fel', fel: 'Drive: avbrott' } }, agentAuth());
    expect(direkt.status, JSON.stringify(direkt.body)).toBe(409);
    expect(direkt.body.error).toBe('uppdrag_avslutat');
    expect(await referensrad(id)).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// DK: dokumentationen
// ---------------------------------------------------------------------------

describe('DK dokumentationen', () => {
  const dok = (namn: string) => readFileSync(fileURLToPath(new URL(`../../docs/${namn}`, import.meta.url)), 'utf8');

  it('DK a åtgärdsdokumentet, arkitekturen och sessionsloggen', () => {
    const atgarder = dok('MCP_ACTIONS.md');
    for (const namn of ['avslutsregel_obeslutad', 'slutkopia', 'uppdrag_avslutat']) expect(atgarder).toContain(namn);
    const arkitektur = dok('ARKITEKTUR.md');
    expect(arkitektur).toContain('**Avslutet och slutkopian (FR-8, FR-11, B-17, Story 8.1).**');
    expect(arkitektur).toContain('uppdrag_anteckning');
    const status = dok('STATUS.md');
    const logg = status.slice(status.indexOf('## Sessionslogg'));
    const oversta = logg.split('\n').find((rad) => rad.startsWith('- **'));
    expect(oversta).toContain('8-1-avslutet');
  });
});
