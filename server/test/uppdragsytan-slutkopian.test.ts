// Uppdragsytan Story 8.1 (FR-8, FR-11, B-11, B-17): slutkopian vid avslutet,
// skrivskyddet efteråt och svepet som färdigställer kopian.
//
// Riskerna provet täcker, genom åtgärden, vyn, svepet och databasen:
//
//   * **En slutkopia som renderas om efter stängningen.** Kopian ska skrivas ur
//     sitt frysta innehåll och sin hash, aldrig ur en ny rendering av ett
//     register som kan ha ändrats (eller ett projekt som bytt namn).
//   * **En stängning utan kopia.** Versionen och köposten skrivs i avslutets
//     transaktion, före stängningen; efter stängningen fäller triggern varje
//     ny version.
//   * **En kopia som kvitterar en annan version.** Kvittensen ekar köpostens
//     version och hash, och en annan version fälls.
//   * **En kvittens som öppnar historiken.** Undantaget i triggern släpper bara
//     köpostens fyra kolumner för registerkopian, inget annat.
//   * **En köpost som blir Davids fråga.** Kön och dess fel syns bara på
//     driftytan (NFR-3), aldrig i vyerna.
//   * **En rad som flyttas ut ur historiken.** En UPDATE som byter radens avtal,
//     eller avtalets projekt, prövas mot båda kopplingarna: en rad förs varken in
//     i eller lyfts bort från ett avslutat uppdrag (TR i).
//   * **En skrivning som hinner in under avslutet.** Avslutet och varje skrivning
//     mot historiken delar ett lås på projektraden till commit: en registerändring
//     som pågår väntas ut innan regeln prövas, och en skrivning medan stängningen
//     ännu inte är committad väntar och fälls sedan (SM).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { PoolClient } from 'pg';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { app, api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import { provaMottagetFel } from './uppdragImportHelper.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { setProjectStatus } from '../src/services/projects.js';
import { avslutaUppdrag } from '../src/services/uppdragAvslut.js';
import { skrivUppdragsanteckning } from '../src/services/uppdragAnteckning.js';
import { koaRegisterkopia, rapporteraDriveKopia } from '../src/services/uppdragReferens.js';

const PASSWORD = 'mycket-hemligt-losen-123';
const VANLIG_DRIVE_ID = '1VaNlIgReFeReNsPaAvTaLa00000000001';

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

async function begar(namn: string, kropp: Record<string, unknown>, headers = auth()): Promise<string> {
  const res = await act(namn, kropp, headers);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(202);
  return (res.body.approval as { id: string }).id;
}

/** Ett avtal på projektet med leverabler i angivna lägen, seedade som ägarrollen. */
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

/** David godkänner köposten i undantagsvyn, som webbläsaren skickar formuläret. */
async function jaIUndantagsvyn(approvalId: string): Promise<void> {
  const res = await ua.post(`/app/c/${companyId}/uppdrag`).type('form').send({ handling: 'ja', approval_id: approvalId });
  expect(res.status, res.text.slice(0, 300)).toBe(302);
}

interface Versionsrad {
  id: string; contract_id: string; registerversion: number; innehall: string; registerhash: string; skapad_nar: string;
}

async function versioner(contractId: string): Promise<Versionsrad[]> {
  return withAdmin(async (c) => (await c.query<Versionsrad>(
    `SELECT id, contract_id, registerversion, innehall, registerhash, skapad_nar::text
       FROM uppdrag_registerkopia WHERE company_id = $1 AND contract_id = $2 ORDER BY registerversion`,
    [companyId, contractId],
  )).rows);
}

interface Kopostrad { [kolumn: string]: unknown; id: string; ko_status: string | null; registerkopia_id: string | null }

/** Avtalets registerkopiaköposter som hela rader, sorterade på id. */
async function koposter(contractId: string): Promise<Kopostrad[]> {
  return withAdmin(async (c) => (await c.query<{ rad: Kopostrad }>(
    `SELECT row_to_json(r) AS rad FROM uppdrag_referens r
      WHERE company_id = $1 AND contract_id = $2 AND extern_nyckel = 'registerkopia' ORDER BY id`,
    [companyId, contractId],
  )).rows.map((r) => r.rad));
}

/** Den frysta historiken för uppdraget, läst som ägarrollen (Riggarna, «Ögonblicksbilder»). */
async function frystHistorik(avtal: string[]): Promise<Record<string, unknown>> {
  return withAdmin(async (c) => {
    const las = async (sql: string) => (await c.query(sql, [companyId, avtal])).rows.map((r) => r.rad);
    return {
      registerkopia: await las(`SELECT row_to_json(t) AS rad FROM uppdrag_registerkopia t
        WHERE company_id = $1 AND contract_id = ANY($2::uuid[]) ORDER BY id`),
      leverabel: await las(`SELECT row_to_json(t) AS rad FROM uppdrag_leverabel t
        WHERE company_id = $1 AND contract_id = ANY($2::uuid[]) ORDER BY id`),
      handelse: await las(`SELECT row_to_json(t) AS rad FROM uppdrag_leverabel_handelse t
        WHERE company_id = $1 AND contract_id = ANY($2::uuid[]) ORDER BY id`),
      bedomning: await las(`SELECT row_to_json(t) AS rad FROM uppdrag_bedomning t
        WHERE company_id = $1 AND contract_id = ANY($2::uuid[]) ORDER BY id`),
      beslut: await las(`SELECT row_to_json(t) AS rad FROM uppdrag_beslut t
        WHERE company_id = $1 AND (contract_id = ANY($2::uuid[]) OR kalla_id IN (
          SELECT project_id FROM contracts WHERE id = ANY($2::uuid[]))) ORDER BY id`),
      avslutat_med_oppna: await las(`SELECT row_to_json(t) AS rad FROM (SELECT id, avslutat_med_oppna FROM contracts
        WHERE company_id = $1 AND id = ANY($2::uuid[])) t ORDER BY id`),
    };
  });
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Ett fels kod och meddelande, eller «skrev» när skrivningen gick igenom. */
type Skrivutfall = 'skrev' | { code?: string; message?: string };
const utfallet = (p: Promise<unknown>): Promise<Skrivutfall> =>
  p.then(() => 'skrev' as const, (e: unknown) => e as { code?: string; message?: string });

interface OppenTransaktion { slapp: () => Promise<void> }

/**
 * Kör `fn` i en tenanttransaktion och håller transaktionen öppen, utan COMMIT,
 * tills `slapp()` anropas. Provet ser alltså läget mitt i transaktionen, med
 * dess lås kvar. `slapp()` committar och väntar ut transaktionen; den tål att
 * anropas igen, så att ett `finally` alltid kan släppa låsen.
 */
async function hallOppen(fn: (c: PoolClient) => Promise<unknown>): Promise<OppenTransaktion> {
  let oppna!: () => void;
  const grind = new Promise<void>((r) => { oppna = r; });
  let redo!: () => void;
  const ilage = new Promise<'redo'>((r) => { redo = () => r('redo'); });
  const klar = withTenantTransaction(user.userId, companyId, async (c) => {
    await fn(c);
    redo();
    await grind;
  });
  const forst = await Promise.race([ilage, klar.then(() => 'slut' as const, (e: unknown) => ({ fel: e }))]);
  if (forst !== 'redo') throw forst === 'slut' ? new Error('transaktionen gick till commit för tidigt') : forst.fel;
  return { slapp: async () => { oppna(); await klar; } };
}

/**
 * Väntar, högst fem sekunder, tills minst `antal` anslutningar i testdatabasen
 * står blockerade av ett lås (`pg_blocking_pids`). Returnerar antalet. Filerna
 * körs en i taget, så bara provets egna anslutningar räknas.
 */
async function blockerade(antal: number): Promise<number> {
  return withAdmin(async (c) => {
    let n = 0;
    for (let i = 0; i < 100 && n < antal; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 50));
      n = (await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`,
      )).rows[0]!.n;
    }
    return n;
  });
}

// Huvudfallet (Riggarna): ett uppdrag med avtal A och B, alla leverabler
// godkända, version 1 för A, en köpost utan version för B och en vanlig
// Drive-referens på A, allt före förslaget.
let projektId = '';
let projektnamn = '';
let avtalA = '';
let avtalB = '';
let vanligReferens = '';
let v1Kopost = '';
let bUtanVersion: Kopostrad;
let fore: { versioner: Record<string, Versionsrad[]>; koposter: Record<string, Kopostrad[]> };
let avslutsKopost = '';
const slutkopia: Record<string, { version: Versionsrad; kopost: Kopostrad }> = {};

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

  projektnamn = 'Uppdrag Slutkopian NVR-001';
  projektId = (await ok('create_project', { name: projektnamn })).id as string;
  avtalA = await nyttAvtal(projektId, 'Avtal A', { L1: 'godkand', L2: 'godkand' });
  avtalB = await nyttAvtal(projektId, 'Avtal B', { L3: 'godkand', L4: 'godkand' });

  v1Kopost = (await withTenantTransaction(user.userId, companyId, (c) => koaRegisterkopia(c, companyId, avtalA))).referens_id;
  await withAdmin(async (c) => {
    await c.query(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
       VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad')`,
      [companyId, avtalB, `registerkopia:${avtalB}`],
    );
    vanligReferens = (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla)
       VALUES ($1, $2, 'drive', $3, 'drive:fileId', 'drive:locollabs') RETURNING id`,
      [companyId, avtalA, VANLIG_DRIVE_ID],
    )).rows[0]!.id;
  });
  bUtanVersion = (await koposter(avtalB))[0]!;
  expect(bUtanVersion.registerkopia_id).toBeNull();

  fore = {
    versioner: { [avtalA]: await versioner(avtalA), [avtalB]: await versioner(avtalB) },
    koposter: { [avtalA]: await koposter(avtalA), [avtalB]: await koposter(avtalB) },
  };
  expect(fore.versioner[avtalA]!.map((v) => v.registerversion)).toEqual([1]);
  expect(fore.versioner[avtalB]).toEqual([]);
});

// ---------------------------------------------------------------------------
// SK: slutkopian fryses och köas vid avslutet (Task 3)
// ---------------------------------------------------------------------------

describe('SK slutkopian vid avslutet', () => {
  it('SK a det godkända avslutet fryser en ny version per avtal och köar den', async () => {
    avslutsKopost = await begar('avsluta_uppdrag', { project_id: projektId });
    await jaIUndantagsvyn(avslutsKopost);

    for (const avtal of [avtalA, avtalB]) {
      const tidigare = fore.versioner[avtal]!;
      const hogsta = Math.max(0, ...tidigare.map((v) => v.registerversion));
      const nya = (await versioner(avtal)).filter((v) => !tidigare.some((t) => t.id === v.id));
      expect(nya, avtal).toHaveLength(1);
      const version = nya[0]!;
      expect(version.registerversion).toBe(hogsta + 1);
      expect(version.registerhash).toBe(sha256(version.innehall));
      expect(version.innehall).toContain(projektnamn);
      const koder = avtal === avtalA ? ['L1', 'L2'] : ['L3', 'L4'];
      for (const kod of koder) expect(version.innehall).toContain(`| ${kod} |`);

      const nyaKoposter = (await koposter(avtal)).filter((k) => !fore.koposter[avtal]!.some((t) => t.id === k.id));
      expect(nyaKoposter, avtal).toHaveLength(1);
      const kopost = nyaKoposter[0]!;
      expect(kopost).toMatchObject({ ko_status: 'koad', registerkopia_id: version.id, registerhash: version.registerhash });
      slutkopia[avtal] = { version, kopost };
    }

    const lage = await withAdmin(async (c) => (await c.query<{ id: string; avslutat_med_oppna: string[] | null; status: string }>(
      `SELECT c.id, c.avslutat_med_oppna, p.status FROM contracts c JOIN projects p ON p.id = c.project_id
        WHERE c.company_id = $1 AND c.project_id = $2 ORDER BY c.id`,
      [companyId, projektId],
    )).rows);
    expect(lage).toHaveLength(2);
    for (const rad of lage) expect(rad).toMatchObject({ avslutat_med_oppna: [], status: 'closed' });
  });

  it('SK b versionen, köposten och beslutsraden skrevs i samma transaktion, före stängningen', async () => {
    const beslutNar = await withAdmin(async (c) => (await c.query<{ t: string }>(
      'SELECT created_at::text AS t FROM uppdrag_beslut WHERE company_id = $1 AND approval_id = $2',
      [companyId, avslutsKopost],
    )).rows.map((r) => r.t));
    expect(beslutNar).toHaveLength(1);
    for (const avtal of [avtalA, avtalB]) {
      const { version, kopost } = slutkopia[avtal]!;
      const kopostNar = await withAdmin(async (c) => (await c.query<{ t: string }>(
        'SELECT created_at::text AS t FROM uppdrag_referens WHERE id = $1', [kopost.id],
      )).rows[0]!.t);
      expect(version.skapad_nar).toBe(kopostNar);
      expect(version.skapad_nar).toBe(beslutNar[0]);
    }

    const audit = await withAdmin(async (c) => (await c.query<{ id: string; action: string; entity_id: string }>(
      `SELECT id::text, action, entity_id FROM audit_log
        WHERE company_id = $1 AND action IN ('uppdrag.avslutat_med_oppna', 'project.set_status')
          AND entity_id = ANY($2::text[]) ORDER BY id`,
      [companyId, [avtalA, avtalB, projektId]],
    )).rows);
    const stangning = audit.filter((r) => r.action === 'project.set_status');
    expect(stangning).toHaveLength(1);
    for (const avtal of [avtalA, avtalB]) {
      const listrad = audit.find((r) => r.action === 'uppdrag.avslutat_med_oppna' && r.entity_id === avtal);
      expect(listrad, avtal).toBeDefined();
      expect(BigInt(listrad!.id) < BigInt(stangning[0]!.id)).toBe(true);
    }

    // En version som finns skrevs före stängningen: efter den fäller triggern varje ny.
    await expect(withAdmin((c) => c.query(
      `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
       VALUES ($1, $2, 99, 'efter avslutet', '[]'::jsonb, $3)`,
      [companyId, avtalA, sha256('efter avslutet')],
    ))).rejects.toThrow(/uppdraget är avslutat/);
  });

  it('SK c beslutsraden pekar på slutkopian per avtal', async () => {
    const rad = await withAdmin(async (c) => (await c.query<{
      kalla_typ: string; contract_id: string | null;
      handling: { typ: string; avtal: Array<{ contract_id: string; slutkopia: unknown }> };
    }>(
      'SELECT kalla_typ, contract_id, handling FROM uppdrag_beslut WHERE company_id = $1 AND approval_id = $2',
      [companyId, avslutsKopost],
    )).rows[0]!);
    expect(rad.kalla_typ).toBe('avslut');
    expect(rad.contract_id).toBeNull();
    expect(rad.handling.typ).toBe('uppdrag_avslutat');
    expect(rad.handling.avtal.map((a) => a.contract_id).sort()).toEqual([avtalA, avtalB].sort());
    for (const a of rad.handling.avtal) {
      const { version } = slutkopia[a.contract_id]!;
      expect(a.slutkopia).toEqual({
        registerkopia_id: version.id, registerversion: version.registerversion, registerhash: version.registerhash,
      });
    }
  });

  it('SK d köposten utan version ersätts; den äldre versionens köpost står kvar', async () => {
    const b = (await koposter(avtalB)).find((k) => k.id === bUtanVersion.id)!;
    expect(b).toEqual({ ...bUtanVersion, ko_status: 'ersatt' });
    const v1 = (await koposter(avtalA)).find((k) => k.id === v1Kopost)!;
    expect(v1).toEqual(fore.koposter[avtalA]!.find((k) => k.id === v1Kopost));
    expect(v1.ko_status).toBe('koad');
  });
});

// ---------------------------------------------------------------------------
// TR: triggern på varje modultabell och det snäva undantaget (Task 4)
// ---------------------------------------------------------------------------

describe('TR triggern och undantaget', () => {
  // Uppdraget T (Riggarna): egna köposter, så att huvudfallets står orörda för SV.
  let projektT = '';
  let avtalT = '';
  let signalT = '';
  let leverabelT = '';
  let vanligT = '';
  let utanVersionT = '';
  let slutkopiaT = '';
  let versionT = '';
  let raknatFore: Record<string, number> = {};

  const AVSLUTAT = /uppdraget är avslutat/;
  /** Tabellerna i TR b, räknade för T. `contract_parts` per avtal, som de andra. */
  const LASTABELLER = ['uppdrag_anteckning', 'uppdrag_bedomning', 'uppdrag_bedomningsbegaran', 'uppdrag_scopesignal',
    'uppdrag_scopeavgorande', 'uppdrag_matt', 'uppdrag_leverabel', 'uppdrag_leverabel_handelse', 'uppdrag_scopelinje',
    'uppdrag_registerkopia', 'contract_parts'] as const;

  /** Antalet rader per tabell för T, läst som `app` genom tenanttransaktionen. */
  async function raknaSomApp(): Promise<Record<string, number>> {
    return withTenantTransaction(user.userId, companyId, async (c) => {
      const ut: Record<string, number> = {};
      for (const t of LASTABELLER) {
        ut[t] = (await c.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${t} WHERE company_id = $1 AND contract_id = $2`, [companyId, avtalT],
        )).rows[0]!.n;
      }
      return ut;
    });
  }

  beforeAll(async () => {
    projektT = (await ok('create_project', { name: 'Uppdrag T' })).id as string;
    avtalT = await nyttAvtal(projektT, 'Avtal T', { T1: 'godkand' });
    leverabelT = await withAdmin(async (c) => (await c.query<{ id: string }>(
      'SELECT id FROM uppdrag_leverabel WHERE company_id = $1 AND contract_id = $2', [companyId, avtalT],
    )).rows[0]!.id);
    await ok('skriv_uppdragsanteckning', { contract_id: avtalT, text: 'Före avslutet' });
    await ok('satt_bedomning', { contract_id: avtalT, period_start: '2026-01-01', period_slut: '2026-01-31', lage: 'pa_spar' });
    signalT = (await ok('tand_scopesignal', { contract_id: avtalT, fras: 'kan ni även' })).id as string;
    await withAdmin(async (c) => {
      vanligT = (await c.query<{ id: string }>(
        `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla)
         VALUES ($1, $2, 'drive', '1VaNlIgReFeReNsPaAvTaLt00000000001', 'drive:fileId', 'drive:locollabs') RETURNING id`,
        [companyId, avtalT],
      )).rows[0]!.id;
      utanVersionT = (await c.query<{ id: string }>(
        `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
         VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
        [companyId, avtalT, `registerkopia:${avtalT}`],
      )).rows[0]!.id;
    });
    raknatFore = await raknaSomApp();

    const koad = await begar('avsluta_uppdrag', { project_id: projektT });
    const ja = await api.post(`${co()}/approvals/${koad}/approve`).set(auth()).send({});
    expect(ja.status, JSON.stringify(ja.body)).toBe(200);
    const slut = await withAdmin(async (c) => (await c.query<{ id: string; registerkopia_id: string }>(
      `SELECT id, registerkopia_id FROM uppdrag_referens
        WHERE company_id = $1 AND contract_id = $2 AND registerkopia_id IS NOT NULL AND ko_status = 'koad'`,
      [companyId, avtalT],
    )).rows);
    expect(slut).toHaveLength(1);
    slutkopiaT = slut[0]!.id;
    versionT = slut[0]!.registerkopia_id;
  });

  it('TR a varje uppdrag_-tabell utom tre har triggern, också anteckningen', async () => {
    const tabeller = await withAdmin(async (c) => (await c.query<{ relname: string; har: boolean }>(
      `SELECT c.relname, EXISTS (
         SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = c.oid AND NOT t.tgisinternal AND p.proname = 'vagrar_skrivning_pa_avslutat'
       ) AS har
         FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND left(c.relname, 8) = 'uppdrag_'
        ORDER BY c.relname`,
    )).rows);
    expect(tabeller.length).toBeGreaterThanOrEqual(16);
    expect(tabeller.filter((t) => !t.har).map((t) => t.relname))
      .toEqual(['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot']);
    expect(tabeller.find((t) => t.relname === 'uppdrag_anteckning')?.har).toBe(true);

    const handelser = await withAdmin(async (c) => (await c.query<{ event_manipulation: string }>(
      `SELECT event_manipulation FROM information_schema.triggers
        WHERE trigger_name = 'uppdrag_anteckning_vagrar_avslutat' AND event_object_table = 'uppdrag_anteckning'
        ORDER BY event_manipulation`,
    )).rows.map((r) => r.event_manipulation));
    expect(handelser).toEqual(['DELETE', 'INSERT', 'UPDATE']);
  });

  it('TR b varje skrivning i kriteriets lista fälls av triggern på det avslutade uppdraget', async () => {
    const skrivningar: Array<[string, string, unknown[]]> = [
      ['anteckningar', `INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av)
        VALUES ($1, $2, 'Efter avslutet', $3)`, [companyId, avtalT, user.userId]],
      ['bedömning', `INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska)
        VALUES ($1, $2, DATE '2026-02-01', DATE '2026-02-28', 'pa_spar', true)`, [companyId, avtalT]],
      ['bedömningsbegäran', `INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av)
        VALUES ($1, $2, $3)`, [companyId, avtalT, user.userId]],
      ['signaler', `INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras)
        VALUES ($1, $2, 'även efter avslutet')`, [companyId, avtalT]],
      ['avgöranden', `INSERT INTO uppdrag_scopeavgorande (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar)
        VALUES ($1, $2, $3, 99, 'innanfor', $4, now())`, [companyId, avtalT, signalT, user.userId]],
      ['mått', `INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage)
        VALUES ($1, $2, 'Mått efter avslutet', 'harleds_ej', 'harleds_ej')`, [companyId, avtalT]],
      ['registrets händelser', `INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, till, bekraftat_av)
        VALUES ($1, $2, $3, 'pagar', 'riggning')`, [companyId, avtalT, leverabelT]],
      ['baselinens scopelinje', `INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text)
        VALUES ($1, $2, 'innanfor', 'Ingår efter avslutet')`, [companyId, avtalT]],
      ['registrets kopia', `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
        VALUES ($1, $2, 99, 'efter avslutet', '[]'::jsonb, $3)`, [companyId, avtalT, sha256('efter avslutet')]],
      ['baselinens avtalsdel', `INSERT INTO contract_parts (company_id, contract_id, code, name, valid_from)
        VALUES ($1, $2, 'T9', 'Fas efter avslutet', '2026-03-01')`, [companyId, avtalT]],
      ['registrets läge', `UPDATE uppdrag_leverabel SET status = 'pagar' WHERE company_id = $1 AND contract_id = $2`, [companyId, avtalT]],
      ['måttens rytm', 'UPDATE contracts SET bedomning_intervall_dagar = 14 WHERE company_id = $1 AND id = $2', [companyId, avtalT]],
    ];
    for (const [ord, sql, varden] of skrivningar) {
      await expect(withAdmin((c) => c.query(sql, varden)), ord).rejects.toThrow(AVSLUTAT);
    }
  });

  it('TR c tjänsterna svarar med 409 och skriver ingen rad; Lägets formulär får en notis', async () => {
    const anteckningar = async (): Promise<number> => withAdmin(async (c) => (await c.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM uppdrag_anteckning WHERE company_id = $1 AND contract_id = $2', [companyId, avtalT],
    )).rows[0]!.n);
    const fore = await anteckningar();
    const skriv = await act('skriv_uppdragsanteckning', { contract_id: avtalT, text: 'Efter avslutet' });
    expect(skriv.status, JSON.stringify(skriv.body)).toBe(409);
    expect(skriv.body.error).toBe('uppdrag_avslutat');
    expect(await anteckningar()).toBe(fore);

    const form = await ua.post(`/app/c/${companyId}/projects/${projektT}/laget`).type('form')
      .send({ contract_id: avtalT, text: 'Efter avslutet i vyn' });
    expect(form.status, form.text.slice(0, 200)).toBe(302);
    const fel = new URL(form.headers.location as string, 'http://vy').searchParams.get('fel');
    expect(fel).toContain('Anteckningsloggen är läsbar');
    expect(await anteckningar()).toBe(fore);

    const rader = async (tabell: 'uppdrag_bedomning' | 'uppdrag_scopesignal'): Promise<number> => withAdmin(async (c) => (await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`, [companyId, avtalT],
    )).rows[0]!.n);
    const bedomningar = await rader('uppdrag_bedomning');
    const signaler = await rader('uppdrag_scopesignal');
    const bedomning = await act('satt_bedomning', { contract_id: avtalT, period_start: '2026-02-01', period_slut: '2026-02-28', lage: 'pa_spar' });
    expect(bedomning.status, JSON.stringify(bedomning.body)).toBe(409);
    const signal = await act('tand_scopesignal', { contract_id: avtalT, fras: 'kan ni även' });
    expect(signal.status, JSON.stringify(signal.body)).toBe(409);
    expect(await rader('uppdrag_bedomning')).toBe(bedomningar);
    expect(await rader('uppdrag_scopesignal')).toBe(signaler);
  });

  it('TR d historiken är läsbar som app och sidorna öppnas', async () => {
    // Avslutets egen rad är slutkopians version; varje rad som fanns före står kvar.
    expect(await raknaSomApp()).toEqual({ ...raknatFore, uppdrag_registerkopia: raknatFore.uppdrag_registerkopia! + 1 });
    const bas = `/app/c/${companyId}/projects/${projektT}`;
    for (const sida of [bas, `${bas}/laget`, `${bas}/leveranserna`, `${bas}/kontraktet`, `${bas}/bedomning`]) {
      const res = await ua.get(sida);
      expect(res.status, sida).toBe(200);
    }
  });

  it('TR e undantaget släpper köpostens fyra kolumner på slutkopian', async () => {
    await withAdmin((c) => c.query(
      `UPDATE uppdrag_referens SET ko_status = 'fel', ko_fel = 'Drive svarar inte', forsok = forsok + 1
        WHERE id = $1`, [slutkopiaT],
    ));
    await withAdmin((c) => c.query(
      `UPDATE uppdrag_referens SET ko_status = 'skriven', ko_fel = NULL, extern_id = '1SlUtKoPiAnTtRiGgErN000000000000001'
        WHERE id = $1`, [slutkopiaT],
    ));
    const rad = await withAdmin(async (c) => (await c.query<{ ko_status: string; ko_fel: string | null; forsok: number; extern_id: string }>(
      'SELECT ko_status, ko_fel, forsok, extern_id FROM uppdrag_referens WHERE id = $1', [slutkopiaT],
    )).rows[0]!);
    expect(rad).toEqual({ ko_status: 'skriven', ko_fel: null, forsok: 1, extern_id: '1SlUtKoPiAnTtRiGgErN000000000000001' });
  });

  it('TR f undantaget släpper inget annat', async () => {
    const forsok: Array<[string, string, unknown[]]> = [
      ['status på slutkopian', "UPDATE uppdrag_referens SET status = 'levande' WHERE id = $1", [slutkopiaT]],
      ['ko_status med senast_verifierad', "UPDATE uppdrag_referens SET ko_status = 'fel', senast_verifierad = now() WHERE id = $1", [slutkopiaT]],
      ['titel_vid_lankning', "UPDATE uppdrag_referens SET titel_vid_lankning = 'Ny titel' WHERE id = $1", [slutkopiaT]],
      ['DELETE av köposten', 'DELETE FROM uppdrag_referens WHERE id = $1', [slutkopiaT]],
      ['INSERT av en ny köpost', `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
        VALUES ($1, $2, 'drive', '1NyKoPoStEfTeRaVsLuT0000000000001', 'registerkopia', 'drive:sparrmapp', 'koad')`, [companyId, avtalT]],
      ['ko_status på en vanlig referens', "UPDATE uppdrag_referens SET ko_status = 'koad' WHERE id = $1", [vanligT]],
      ['ko_status på en köpost utan version', "UPDATE uppdrag_referens SET ko_status = 'fel' WHERE id = $1", [utanVersionT]],
      ['innehall på versionsraden', "UPDATE uppdrag_registerkopia SET innehall = 'omskriven' WHERE id = $1", [versionT]],
    ];
    for (const [ord, sql, varden] of forsok) {
      await expect(withAdmin((c) => c.query(sql, varden)), ord).rejects.toThrow(AVSLUTAT);
    }
  });

  it('TR g på ett aktivt uppdrag går en köpost att skriva som förut', async () => {
    const projekt = (await ok('create_project', { name: 'Uppdrag aktivt TR g' })).id as string;
    const avtal = await nyttAvtal(projekt, 'Avtal TR g', { G1: 'pagar' });
    const kopost = (await withTenantTransaction(user.userId, companyId, (c) => koaRegisterkopia(c, companyId, avtal))).referens_id;
    await withAdmin((c) => c.query(
      "UPDATE uppdrag_referens SET status = 'levande', senast_verifierad = now() WHERE id = $1", [kopost],
    ));
    const rad = await withAdmin(async (c) => (await c.query<{ status: string; verifierad: boolean }>(
      'SELECT status, senast_verifierad IS NOT NULL AS verifierad FROM uppdrag_referens WHERE id = $1', [kopost],
    )).rows[0]!);
    expect(rad).toEqual({ status: 'levande', verifierad: true });
  });

  it('TR h migrationen är idempotent, kolumnen står kvar och funktionen bär tillåtelselistan', async () => {
    const sql = await readFile(fileURLToPath(new URL('../migrations/0103_avslut.sql', import.meta.url)), 'utf8');
    await withAdmin((c) => c.query(sql));
    const kolumn = await withAdmin(async (c) => (await c.query<{ data_type: string; is_nullable: string; kommentar: string | null }>(
      `SELECT data_type, is_nullable, col_description('contracts'::regclass, ordinal_position::int) AS kommentar
         FROM information_schema.columns WHERE table_name = 'contracts' AND column_name = 'avslutat_med_oppna'`,
    )).rows[0]!);
    expect(kolumn.data_type).toBe('ARRAY');
    expect(kolumn.is_nullable).toBe('YES');
    const typ = await withAdmin(async (c) => (await c.query<{ t: string }>(
      "SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = 'contracts'::regclass AND attname = 'avslutat_med_oppna'",
    )).rows[0]!.t);
    expect(typ).toBe('text[]');
    expect(kolumn.kommentar).toMatch(/^FRYST HISTORIK\./);
    expect(kolumn.kommentar).toContain('Story 8.2');
    const funktion = await withAdmin(async (c) => (await c.query<{ def: string }>(
      "SELECT pg_get_functiondef('vagrar_skrivning_pa_avslutat'::regproc) AS def",
    )).rows[0]!.def);
    for (const namn of ['ko_status', 'ko_fel', 'forsok', 'extern_id']) expect(funktion).toContain(namn);
  });

  it('TR i en rad flyttas varken ut ur eller in i ett avslutat uppdrag, som app eller som ägarrollen', async () => {
    // Två egna uppdrag: F avslutas genom åtgärden, O står öppet. Båda avtalen får
    // en rad i varje tabell som riggen kan fylla, medan uppdragen är öppna.
    const projektF = (await ok('create_project', { name: 'Uppdrag TR i avslutat' })).id as string;
    const avtalF = await nyttAvtal(projektF, 'Avtal TR i F', { F1: 'godkand' });
    const projektO = (await ok('create_project', { name: 'Uppdrag TR i öppet' })).id as string;
    const avtalO = await nyttAvtal(projektO, 'Avtal TR i O', { O1: 'pagar' });
    for (const [avtal, kod] of [[avtalF, 'F'], [avtalO, 'O']] as const) {
      await withAdmin(async (c) => {
        const leverabel = (await c.query<{ id: string }>(
          'SELECT id FROM uppdrag_leverabel WHERE company_id = $1 AND contract_id = $2', [companyId, avtal],
        )).rows[0]!.id;
        const signal = (await c.query<{ id: string }>(
          "INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras) VALUES ($1, $2, 'kan ni även') RETURNING id",
          [companyId, avtal],
        )).rows[0]!.id;
        const satser: Array<[string, unknown[]]> = [
          [`INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av)
            VALUES ($1, $2, 'Före flytten', $3)`, [companyId, avtal, user.userId]],
          [`INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska)
            VALUES ($1, $2, DATE '2026-01-01', DATE '2026-01-31', 'pa_spar', true)`, [companyId, avtal]],
          [`INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av)
            VALUES ($1, $2, $3)`, [companyId, avtal, user.userId]],
          [`INSERT INTO uppdrag_scopeavgorande (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar)
            VALUES ($1, $2, $3, 1, 'innanfor', $4, now())`, [companyId, avtal, signal, user.userId]],
          [`INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage)
            VALUES ($1, $2, 'Mått före flytten', 'harleds_ej', 'harleds_ej')`, [companyId, avtal]],
          [`INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, till, bekraftat_av)
            VALUES ($1, $2, $3, 'pagar', 'riggning')`, [companyId, avtal, leverabel]],
          [`INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text)
            VALUES ($1, $2, 'innanfor', 'Ingår före flytten')`, [companyId, avtal]],
          [`INSERT INTO uppdrag_svepvarde (company_id, contract_id, nyckel, varde)
            VALUES ($1, $2, 'flytt', '1'::jsonb)`, [companyId, avtal]],
          [`INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla)
            VALUES ($1, $2, 'drive', $3, 'drive:fileId', 'drive:locollabs')`, [companyId, avtal, `1FlYtTrEfErEnS${kod}00000000000000001`]],
        ];
        for (const [sql, varden] of satser) await c.query(sql, varden);
      });
    }
    const koad = await begar('avsluta_uppdrag', { project_id: projektF });
    const ja = await api.post(`${co()}/approvals/${koad}/approve`).set(auth()).send({});
    expect(ja.status, JSON.stringify(ja.body)).toBe(200);

    // Varje uppdrag_-tabell med triggern. Avtalsdelarna (contract_parts) prövas
    // inte här: 0079 fryser varje lagrad version på plats före avslutstriggern.
    const tabeller = await withAdmin(async (c) => (await c.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND left(c.relname, 8) = 'uppdrag_'
          AND EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                       WHERE t.tgrelid = c.oid AND NOT t.tgisinternal AND p.proname = 'vagrar_skrivning_pa_avslutat')
        ORDER BY c.relname`,
    )).rows.map((r) => r.relname));
    const rader = async (): Promise<Record<string, unknown[]>> => withAdmin(async (c) => {
      const ut: Record<string, unknown[]> = {};
      for (const t of tabeller) {
        ut[t] = (await c.query<{ rad: unknown }>(
          `SELECT row_to_json(r) AS rad FROM ${t} r WHERE company_id = $1 AND contract_id = ANY($2::uuid[]) ORDER BY id`,
          [companyId, [avtalF, avtalO]],
        )).rows.map((r) => r.rad);
      }
      ut.contracts = (await c.query<{ rad: unknown }>(
        'SELECT row_to_json(r) AS rad FROM contracts r WHERE company_id = $1 AND id = ANY($2::uuid[]) ORDER BY id',
        [companyId, [avtalF, avtalO]],
      )).rows.map((r) => r.rad);
      return ut;
    });
    const fore = await rader();

    // Som app: granskarens fall (scopelinjen flyttas ut med ny text), vägen in,
    // och avtalets egen koppling till uppdraget åt båda hållen.
    const somApp: Array<[string, string, unknown[]]> = [
      ['scopelinjen ut med ny text', `UPDATE uppdrag_scopelinje SET contract_id = $2, text = 'Flyttad'
        WHERE company_id = $1 AND contract_id = $3`, [companyId, avtalO, avtalF]],
      ['scopelinjen in', 'UPDATE uppdrag_scopelinje SET contract_id = $2 WHERE company_id = $1 AND contract_id = $3',
        [companyId, avtalF, avtalO]],
      ['leverabeln ut', 'UPDATE uppdrag_leverabel SET contract_id = $2 WHERE company_id = $1 AND contract_id = $3',
        [companyId, avtalO, avtalF]],
      ['avtalet ut ur det avslutade uppdraget', 'UPDATE contracts SET project_id = $2 WHERE company_id = $1 AND id = $3',
        [companyId, projektO, avtalF]],
      ['ett öppet avtal in i det avslutade uppdraget', 'UPDATE contracts SET project_id = $2 WHERE company_id = $1 AND id = $3',
        [companyId, projektF, avtalO]],
    ];
    for (const [ord, sql, varden] of somApp) {
      await expect(withTenantTransaction(user.userId, companyId, (c) => c.query(sql, varden)), ord).rejects.toThrow(AVSLUTAT);
    }

    // Som ägarrollen: varje tabell med en rad på avtalet, åt båda hållen.
    const fyllda: string[] = [];
    for (const t of tabeller) {
      const antal = async (avtal: string): Promise<number> => withAdmin(async (c) => (await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${t} WHERE company_id = $1 AND contract_id = $2`, [companyId, avtal],
      )).rows[0]!.n);
      if (await antal(avtalF) === 0) continue;
      fyllda.push(t);
      await expect(withAdmin((c) => c.query(
        `UPDATE ${t} SET contract_id = $2 WHERE company_id = $1 AND contract_id = $3`, [companyId, avtalO, avtalF],
      )), `${t} ut`).rejects.toThrow(AVSLUTAT);
      if (await antal(avtalO) === 0) continue;
      await expect(withAdmin((c) => c.query(
        `UPDATE ${t} SET contract_id = $2 WHERE company_id = $1 AND contract_id = $3`, [companyId, avtalF, avtalO],
      )), `${t} in`).rejects.toThrow(AVSLUTAT);
    }
    expect(fyllda).toEqual(expect.arrayContaining(['uppdrag_anteckning', 'uppdrag_bedomning', 'uppdrag_bedomningsbegaran',
      'uppdrag_leverabel', 'uppdrag_leverabel_handelse', 'uppdrag_matt', 'uppdrag_referens', 'uppdrag_registerkopia',
      'uppdrag_scopeavgorande', 'uppdrag_scopelinje', 'uppdrag_scopesignal', 'uppdrag_svepvarde']));
    expect(await rader()).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// SV: svepet färdigställer slutkopian på det stängda uppdraget (Task 5)
// ---------------------------------------------------------------------------

describe('SV svepet efter avslutet', () => {
  const DRIVE_A = '1SlUtKoPiAnSkRiVeN0000000000000001';
  const DRIVE_B = '1SlUtKoPiAnSkRiVeN0000000000000002';

  interface Arbetskopost { referens_id: string; contract_id: string; ko_status: string; registerkopia_id: string;
    registerversion: number; registerhash: string; registertext: string }
  interface Svepsvar { lage: string; hoppade_kopior: unknown[];
    arbetslista: { referenser: Array<{ referens_id: string; contract_id: string }>; drive_ko: Arbetskopost[] } }

  const svep = async (indata: Record<string, unknown>): Promise<Svepsvar> => {
    const svar = await ok('kor_uppdragssvep', indata, agentAuth()) as unknown as Svepsvar;
    expect(svar.lage).toBe('svep_kort');
    return svar;
  };
  const rapportera = (input: Record<string, unknown>): Promise<Svar> => act('rapportera_drive_kopia', input, agentAuth());
  const kopostrad = async (id: string): Promise<Kopostrad> => withAdmin(async (c) => (await c.query<{ rad: Kopostrad }>(
    'SELECT row_to_json(r) AS rad FROM uppdrag_referens r WHERE id = $1', [id],
  )).rows[0]!.rad);
  const antal = async (): Promise<{ versioner: number; koposter: number }> => withAdmin(async (c) => (await c.query<{ versioner: number; koposter: number }>(
    `SELECT (SELECT count(*)::int FROM uppdrag_registerkopia WHERE company_id = $1 AND contract_id = ANY($2::uuid[])) AS versioner,
            (SELECT count(*)::int FROM uppdrag_referens WHERE company_id = $1 AND contract_id = ANY($2::uuid[])
               AND extern_nyckel = 'registerkopia') AS koposter`,
    [companyId, [avtalA, avtalB]],
  )).rows[0]!);
  const slut = (avtal: string) => slutkopia[avtal]!;
  const kvittens = (avtal: string) => ({
    referens_id: slut(avtal).kopost.id,
    registerversion: slut(avtal).version.registerversion,
    registerhash: slut(avtal).version.registerhash,
  });

  it('SV a arbetslistan bär det stängda uppdragets köade kopior men inga referenser', async () => {
    const svar = await svep({});
    const versionerA = await versioner(avtalA);
    const versionerB = await versioner(avtalB);
    const ko = (avtal: string) => svar.arbetslista.drive_ko.filter((k) => k.contract_id === avtal);

    expect(ko(avtalA).map((k) => k.referens_id)).toEqual([v1Kopost, slut(avtalA).kopost.id]);
    expect(ko(avtalB).map((k) => k.referens_id)).toEqual([slut(avtalB).kopost.id]);
    for (const k of [...ko(avtalA), ...ko(avtalB)]) {
      const version = [...versionerA, ...versionerB].find((v) => v.id === k.registerkopia_id)!;
      expect(k.registertext).toBe(version.innehall);
      expect(k.registerhash).toBe(version.registerhash);
      expect(k.registerversion).toBe(version.registerversion);
    }
    expect(ko(avtalA).at(-1)!.registerversion).toBe(Math.max(...versionerA.map((v) => v.registerversion)));

    const referenser = svar.arbetslista.referenser;
    expect(referenser.filter((r) => r.contract_id === avtalA || r.contract_id === avtalB)).toEqual([]);
    expect(referenser.map((r) => r.referens_id)).not.toContain(vanligReferens);
  });

  it('SV b ett fel för slutkopian tas emot och den frysta historiken står orörd', async () => {
    const fore = await frystHistorik([avtalA, avtalB]);
    const svar = await svep({ drive_kopior: [{ ...kvittens(avtalA), utfall: { lage: 'fel', fel: 'Drive: avbrott' } }] });
    expect(svar.hoppade_kopior).toEqual([]);
    expect(await kopostrad(slut(avtalA).kopost.id)).toMatchObject({ ko_status: 'fel', ko_fel: 'Drive: avbrott', forsok: 1 });
    expect(await frystHistorik([avtalA, avtalB])).toEqual(fore);
  });

  it('SV h kön och dess fel syns bara på driftytan, aldrig i vyerna', async () => {
    const kopostId = slut(avtalA).kopost.id;
    const bas = `/app/c/${companyId}/projects/${projektId}`;
    // Kontraktets «Vägen till dokumentet» ritar registerkopians rad som en
    // dokumentpekare sedan Story 3.3 (namn, Drive-id, referensens läge och källa),
    // också för öppna uppdrag, och bär radens id i pekarens `data-referens`.
    // Köns läge och fel ritas inte där. Pekarens attribut tas därför bort före
    // sökningen; id:t får inte stå någon annanstans.
    const pekare = `data-referens="${kopostId}"`;
    for (const sida of [`/app/c/${companyId}/uppdrag`, `${bas}/laget`, bas, `${bas}/leveranserna`, `${bas}/kontraktet`]) {
      const res = await ua.get(sida);
      expect(res.status, sida).toBe(200);
      expect(res.text.replaceAll(pekare, ''), sida).not.toContain(kopostId);
      expect(res.text, sida).not.toContain('Drive: avbrott');
    }
    const undantag = await ok('las_undantag', {}) as { poster: unknown[] };
    expect(undantag.poster.filter((p) => JSON.stringify(p).includes(projektId))).toEqual([]);
    const drift = await ok('hamta_drive_ko', {}, agentAuth()) as unknown as Arbetskopost[];
    expect(drift.find((k) => k.referens_id === kopostId)?.ko_status).toBe('fel');
  });

  it('SV c «omstarten»: svepet bär samma frysta text och hash, aldrig en ny rendering', async () => {
    const fore = await antal();
    await withAdmin((c) => c.query('UPDATE projects SET name = $1 WHERE id = $2', ['Nytt namn efter avslutet', projektId]));
    const svar = await svep({});
    const k = svar.arbetslista.drive_ko.find((p) => p.referens_id === slut(avtalA).kopost.id)!;
    expect(k.registertext).toBe(slut(avtalA).version.innehall);
    expect(k.registertext).toContain(projektnamn);
    expect(k.registertext).not.toContain('Nytt namn efter avslutet');
    expect(k.registerhash).toBe(slut(avtalA).version.registerhash);
    expect(await antal()).toEqual(fore);

    const kalla = await readFile(fileURLToPath(new URL('../src/services/uppdragSvep.ts', import.meta.url)), 'utf8');
    expect(kalla).not.toContain('renderaRegisterkopia');
    expect(kalla).toContain('frysOversattaKoposter(client, companyId, oppna)');
  });

  it('SV d skriven kvitteras med bara köpostens kolumner och ersätter den äldre versionens köpost', async () => {
    const fore = { antal: await antal(), historik: await frystHistorik([avtalA, avtalB]),
      slut: await kopostrad(slut(avtalA).kopost.id), v1: await kopostrad(v1Kopost) };
    const svar = await svep({ drive_kopior: [{ ...kvittens(avtalA), utfall: { lage: 'skriven', drive_id: DRIVE_A } }] });
    expect(svar.hoppade_kopior).toEqual([]);
    expect(await kopostrad(slut(avtalA).kopost.id)).toEqual({
      ...fore.slut, ko_status: 'skriven', extern_id: DRIVE_A, forsok: 2, ko_fel: null,
    });
    expect(await kopostrad(v1Kopost)).toEqual({ ...fore.v1, ko_status: 'ersatt' });
    expect(svar.arbetslista.drive_ko.map((k) => k.referens_id)).not.toContain(slut(avtalA).kopost.id);
    expect(svar.arbetslista.drive_ko.map((k) => k.referens_id)).not.toContain(v1Kopost);
    expect(await antal()).toEqual(fore.antal);
    expect(await frystHistorik([avtalA, avtalB])).toEqual(fore.historik);
  });

  it('SV e ett förlorat svar kvitteras igen utan ändring och utan en andra kopia', async () => {
    const fore = { antal: await antal(), rad: await kopostrad(slut(avtalA).kopost.id) };
    const igen = { ...kvittens(avtalA), utfall: { lage: 'skriven', drive_id: DRIVE_A } };
    await svep({ drive_kopior: [igen] });
    expect(await kopostrad(slut(avtalA).kopost.id)).toEqual(fore.rad);
    const direkt = await rapportera(igen);
    expect(direkt.status, JSON.stringify(direkt.body)).toBe(200);
    expect(await kopostrad(slut(avtalA).kopost.id)).toEqual(fore.rad);

    const fel = await rapportera({ ...kvittens(avtalA), utfall: { lage: 'fel', fel: 'Sent fel' } });
    expect(fel.status, JSON.stringify(fel.body)).toBe(409);
    expect(fel.body.error).toBe('ingen_oppen_kopost');
    expect(await kopostrad(slut(avtalA).kopost.id)).toEqual(fore.rad);
    expect(await antal()).toEqual(fore.antal);
  });

  it('SV f kvittensen direkt på B:s slutkopia ekar version och hash', async () => {
    const id = slut(avtalB).kopost.id;
    const fel = await rapportera({ ...kvittens(avtalB), utfall: { lage: 'fel', fel: 'Drive: kvot' } });
    expect(fel.status, JSON.stringify(fel.body)).toBe(200);
    expect(await kopostrad(id)).toMatchObject({ ko_status: 'fel', forsok: 1 });

    const fore = await kopostrad(id);
    const annan = await rapportera({ ...kvittens(avtalB), registerversion: slut(avtalB).version.registerversion + 1,
      utfall: { lage: 'skriven', drive_id: DRIVE_B } });
    expect(annan.status, JSON.stringify(annan.body)).toBe(409);
    expect(annan.body.error).toBe('kvittens_annan_version');
    expect(await kopostrad(id)).toEqual(fore);

    const ratt = await rapportera({ ...kvittens(avtalB), utfall: { lage: 'skriven', drive_id: DRIVE_B } });
    expect(ratt.status, JSON.stringify(ratt.body)).toBe(200);
    expect(await kopostrad(id)).toMatchObject({ ko_status: 'skriven', extern_id: DRIVE_B, forsok: 2 });
  });

  it('SV g en köpost utan version på ett uppdrag stängt utan avslutet hoppas och fälls direkt', async () => {
    const projekt = (await ok('create_project', { name: 'Uppdrag SV g' })).id as string;
    const avtal = await nyttAvtal(projekt, 'Avtal SV g', { G1: 'pagar' });
    const kopost = await withAdmin(async (c) => (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
       VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
      [companyId, avtal, `registerkopia:${avtal}`],
    )).rows[0]!.id);
    await ok('set_project_status', { project_id: projekt, status: 'closed' });
    const fore = await kopostrad(kopost);

    const svar = await svep({ drive_kopior: [{ referens_id: kopost, utfall: { lage: 'fel', fel: 'Drive: avbrott' } }] });
    expect(svar.hoppade_kopior).toEqual([{ referens_id: kopost, contract_id: avtal, project_id: projekt, projektstatus: 'closed' }]);
    expect(await kopostrad(kopost)).toEqual(fore);

    const direkt = await rapportera({ referens_id: kopost, utfall: { lage: 'fel', fel: 'Drive: avbrott' } });
    expect(direkt.status, JSON.stringify(direkt.body)).toBe(409);
    expect(direkt.body.error).toBe('uppdrag_avslutat');
    expect(await kopostrad(kopost)).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// SM: samtidigheten med avslutet (omtaget efter granskningen, kriterium 1 och 4)
// ---------------------------------------------------------------------------

describe('SM samtidigheten med avslutet', () => {
  const verkstallLogg = vi.spyOn(console, 'error');
  afterAll(() => verkstallLogg.mockRestore());

  const AVSLUTAT = /uppdraget är avslutat/;

  it('SM a en registerändring som pågår när avslutet verkställs väntas ut, och regeln prövas på det committade registret', async () => {
    const andringar: Array<[string, (c: PoolClient, avtal: string, leverabel: string) => Promise<unknown>]> = [
      ['en ny leverabel under avtalslåset, som baselineimporten', async (c, avtal) => {
        await c.query('SELECT id FROM contracts WHERE id = $1 AND company_id = $2 FOR UPDATE', [avtal, companyId]);
        await c.query(`INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
          VALUES ($1, $2, 'N1', '§4.N1', 'ej_paborjad')`, [companyId, avtal]);
      }],
      ['en ny leverabel utan avtalslås', (c, avtal) => c.query(
        `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
         VALUES ($1, $2, 'N2', '§4.N2', 'ej_paborjad')`, [companyId, avtal])],
      ['en godkänd leverabel som blir öppen', (c, _avtal, leverabel) => c.query(
        "UPDATE uppdrag_leverabel SET status = 'pagar' WHERE id = $1 AND company_id = $2", [leverabel, companyId])],
    ];
    for (const [ord, andra] of andringar) {
      const projekt = (await ok('create_project', { name: `Uppdrag SM a: ${ord}` })).id as string;
      const avtal = await nyttAvtal(projekt, `Avtal SM a: ${ord}`, { S1: 'godkand' });
      const leverabel = await withAdmin(async (c) => (await c.query<{ id: string }>(
        'SELECT id FROM uppdrag_leverabel WHERE company_id = $1 AND contract_id = $2', [companyId, avtal],
      )).rows[0]!.id);
      const koad = await begar('avsluta_uppdrag', { project_id: projekt });
      const versionerFore = (await versioner(avtal)).length;

      // Ändringen står ocommittad när David godkänner; verkställigheten ska vänta.
      const skrivare = await hallOppen((c) => andra(c, avtal, leverabel));
      let godkannande: Promise<Svar> | undefined;
      try {
        godkannande = api.post(`${co()}/approvals/${koad}/approve`).set(auth()).send({})
          .then((r) => r as unknown as Svar);
        expect(await blockerade(1), ord).toBe(1);
      } finally {
        await skrivare.slapp();
      }
      await provaMottagetFel((await godkannande)!, companyId, user, 'avslutsregel_obeslutad', verkstallLogg);
      const lage = await withAdmin(async (c) => (await c.query<{ status: string; avslutat_med_oppna: string[] | null }>(
        'SELECT p.status, c.avslutat_med_oppna FROM projects p JOIN contracts c ON c.project_id = p.id WHERE c.id = $1',
        [avtal],
      )).rows[0]!);
      expect(lage, ord).toEqual({ status: 'active', avslutat_med_oppna: null });
      expect((await versioner(avtal)).length, ord).toBe(versionerFore);
    }
  });

  it('SM b en skrivning medan stängningen ännu inte är committad väntar och fälls sedan, för avslutet och för set_project_status', async () => {
    const stangningar: Array<[string, (c: PoolClient, projekt: string) => Promise<unknown>]> = [
      ['avslutet', (c, projekt) => avslutaUppdrag(c, companyId, user.userId, projekt)],
      ['set_project_status', (c, projekt) => setProjectStatus(c, companyId, user.userId, projekt, 'closed')],
    ];
    for (const [ord, stang] of stangningar) {
      const projekt = (await ok('create_project', { name: `Uppdrag SM b: ${ord}` })).id as string;
      const avtal = await nyttAvtal(projekt, `Avtal SM b: ${ord}`, { B1: 'godkand', B2: 'godkand' });
      const { svepvarde, kopost } = await withAdmin(async (c) => ({
        svepvarde: (await c.query<{ id: string }>(
          "INSERT INTO uppdrag_svepvarde (company_id, contract_id, nyckel, varde) VALUES ($1, $2, 'sm', '1'::jsonb) RETURNING id",
          [companyId, avtal],
        )).rows[0]!.id,
        kopost: (await c.query<{ id: string }>(
          `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
           VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
          [companyId, avtal, `registerkopia:${avtal}`],
        )).rows[0]!.id,
      }));
      const historik = async (): Promise<Record<string, unknown>> => withAdmin(async (c) => (await c.query(
        `SELECT (SELECT count(*)::int FROM uppdrag_anteckning WHERE company_id = $1 AND contract_id = $2) AS anteckningar,
                (SELECT count(*)::int FROM uppdrag_scopesignal WHERE company_id = $1 AND contract_id = $2) AS signaler,
                (SELECT array_agg(status ORDER BY kod) FROM uppdrag_leverabel WHERE company_id = $1 AND contract_id = $2) AS lagen,
                (SELECT count(*)::int FROM uppdrag_svepvarde WHERE id = $3) AS svepvarden,
                (SELECT row_to_json(k) FROM (SELECT ko_fel, forsok FROM uppdrag_referens WHERE id = $4) k) AS kopost`,
        [companyId, avtal, svepvarde, kopost],
      )).rows[0]!);
      const fore = await historik();

      const stangning = await hallOppen((c) => stang(c, projekt));
      let utfall: Skrivutfall[] = [];
      try {
        const skrivningar = [
          withTenantTransaction(user.userId, companyId, (c) => c.query(
            `INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av)
             VALUES ($1, $2, 'Under stängningen', $3)`, [companyId, avtal, user.userId])),
          withTenantTransaction(user.userId, companyId, (c) => skrivUppdragsanteckning(c, companyId, user.userId,
            { contract_id: avtal, text: 'Under stängningen, genom tjänsten' })),
          withAdmin((c) => c.query(
            "UPDATE uppdrag_leverabel SET status = 'pagar' WHERE company_id = $1 AND contract_id = $2", [companyId, avtal])),
          withAdmin((c) => c.query(
            "INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras) VALUES ($1, $2, 'under stängningen')", [companyId, avtal])),
          withAdmin((c) => c.query('DELETE FROM uppdrag_svepvarde WHERE id = $1', [svepvarde])),
          withTenantTransaction(user.userId, companyId, (c) => rapporteraDriveKopia(c, companyId,
            { referens_id: kopost, utfall: { lage: 'fel', fel: 'Drive: avbrott under stängningen' } })),
        ].map(utfallet);
        expect(await blockerade(skrivningar.length), ord).toBe(skrivningar.length);
        await stangning.slapp();
        utfall = await Promise.all(skrivningar);
      } finally {
        await stangning.slapp();
      }

      const [anteckning, tjanst, leverabel, signal, radering, kvittens] = utfall;
      for (const [namn, u] of [['anteckningens rad', anteckning], ['leverabelns läge', leverabel],
        ['signalen', signal], ['svepvärdet', radering]] as const) {
        expect(u === 'skrev' ? 'skrev' : u?.message, `${ord}: ${namn}`).toMatch(AVSLUTAT);
      }
      expect(tjanst === 'skrev' ? 'skrev' : tjanst?.code, `${ord}: anteckningen genom tjänsten`).toBe('uppdrag_avslutat');
      expect(kvittens === 'skrev' ? 'skrev' : kvittens?.code, `${ord}: kvittensen`).toBe('uppdrag_avslutat');
      expect(await historik(), ord).toEqual(fore);
      const status = await withAdmin(async (c) => (await c.query<{ status: string }>(
        'SELECT status FROM projects WHERE id = $1', [projekt],
      )).rows[0]!.status);
      expect(status, ord).toBe('closed');
    }
  });
});

// ---------------------------------------------------------------------------
// DK: dokumentationen (Task 7)
// ---------------------------------------------------------------------------

describe('DK dokumentationen', () => {
  const dokument = (namn: string): Promise<string> =>
    readFile(fileURLToPath(new URL(`../../docs/${namn}`, import.meta.url)), 'utf8');

  it('DK a åtgärdslistan, arkitekturen och sessionsloggen beskriver avslutet', async () => {
    const atgarder = await dokument('MCP_ACTIONS.md');
    for (const namn of ['avslutsregel_obeslutad', 'slutkopia', 'uppdrag_avslutat']) expect(atgarder, namn).toContain(namn);

    const arkitektur = await dokument('ARKITEKTUR.md');
    expect(arkitektur).toContain('**Avslutet och slutkopian (FR-8, FR-11, B-17, Story 8.1).**');
    expect(arkitektur).toContain('uppdrag_anteckning');

    const status = await dokument('STATUS.md');
    const logg = status.slice(status.indexOf('## Sessionslogg'));
    const forsta = logg.split('\n').find((rad) => rad.startsWith('- **'));
    expect(forsta).toContain('8-1-avslutet');
  });
});
