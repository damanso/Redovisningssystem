// Story 8.1 (FR-8, FR-11, B-11, B-17): slutkopian fryses och köas i avslutets
// transaktion, före stängningen, och färdigställs av svepet efter avslutet.
//
// Fem risker prövas här, genom hela stacken och mot databasen:
//
//   * **En slutkopia som renderas om efter stängningen.** Kopian ska bära det
//     register som gällde när uppdraget stängdes, aldrig ett senare läge, och
//     dess hash ska vara den frysta textens (SK, SV c).
//   * **En stängning utan kopia.** Versionen och köposten skrivs i samma
//     transaktion som stängningen och före den; triggern fäller varje ny
//     version efteråt (SK a–b).
//   * **En kopia som kvitterar en annan version.** Kvittensen ekar version och
//     hash, och en annan version fälls (SV f).
//   * **En kvittens som öppnar historiken.** Triggerns undantag släpper bara
//     köpostens fyra kolumner på registerkopians köpost; allt annat på ett stängt
//     uppdrag fälls som förut (TR).
//   * **En köpost som blir Davids fråga.** Kön och dess fel syns bara på
//     driftytan, aldrig i vyerna eller som en post i undantagsvyn (SV h, NFR-3).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadMigrations } from '../src/db/migrate.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { koaRegisterkopia } from '../src/services/uppdragReferens.js';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const PASSWORD = 'mycket-hemligt-losen-123';
const PROJEKTNAMN = 'Uppdrag Slutkopian';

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

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

interface Versionsrad {
  id: string; contract_id: string; registerversion: number; innehall: string; registerhash: string; skapad_nar: Date;
}
interface Referensrad {
  id: string; contract_id: string; extern_id: string; extern_nyckel: string | null; status: string;
  ko_status: string | null; ko_fel: string | null; forsok: number;
  registerkopia_id: string | null; registerhash: string | null; created_at: Date;
}

/** Avtalets versioner, i stigande version, lästa som ägarrollen. */
async function versioner(contractId: string): Promise<Versionsrad[]> {
  return withAdmin(async (c) => (await c.query<Versionsrad>(
    'SELECT * FROM uppdrag_registerkopia WHERE contract_id = $1 ORDER BY registerversion', [contractId],
  )).rows);
}

/** Avtalets registerkopiaköposter, äldst först. */
async function koposter(contractId: string): Promise<Referensrad[]> {
  return withAdmin(async (c) => (await c.query<Referensrad>(
    `SELECT * FROM uppdrag_referens WHERE contract_id = $1 AND extern_nyckel = 'registerkopia'
      ORDER BY created_at, id`, [contractId],
  )).rows);
}

async function referensrad(id: string): Promise<Referensrad> {
  return withAdmin(async (c) => (await c.query<Referensrad>(
    'SELECT * FROM uppdrag_referens WHERE id = $1', [id],
  )).rows[0]!);
}

// ---------------------------------------------------------------------------
// Riggen: huvudfallet för SK och SV. Ett uppdrag med avtal A och B, alla
// leverabler godkända, version 1 för A, en köpost utan version för B och en
// vanlig Drive-referens på A, allt före förslaget.
// ---------------------------------------------------------------------------

let projektId = '';
let avtalA = '';
let avtalB = '';
let version1: Versionsrad;
let version1Kopost = '';
let gammalKopostB: Referensrad;
let vanligReferens = '';
let koadAvslut = '';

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
  avtalA = (await ok('skapa_uppdrag', { project_id: projektId, name: 'Avtal A', signed_date: '2026-01-01' })).contract_id as string;
  avtalB = (await ok('skapa_uppdrag', { project_id: projektId, name: 'Avtal B', signed_date: '2026-02-01' })).contract_id as string;
  await withAdmin(async (c) => {
    for (const [avtal, kod] of [[avtalA, 'A1'], [avtalA, 'A2'], [avtalB, 'B1']] as const) {
      await c.query(
        `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
         VALUES ($1, $2, $3, $4, 'godkand')`,
        [companyId, avtal, kod, `§4.${kod}`],
      );
    }
  });
  version1Kopost = (await withTenantTransaction(user.userId, companyId, (c) => koaRegisterkopia(c, companyId, avtalA))).referens_id;
  version1 = (await versioner(avtalA))[0]!;
  gammalKopostB = await withAdmin(async (c) => (await c.query<Referensrad>(
    `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
     VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING *`,
    [companyId, avtalB, `registerkopia:${avtalB}`],
  )).rows[0]!);
  vanligReferens = await withAdmin(async (c) => (await c.query<{ id: string }>(
    `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id)
     VALUES ($1, $2, 'drive', '1VaNlIgReFeReNs000000000000000001') RETURNING id`,
    [companyId, avtalA],
  )).rows[0]!.id);
});

// ---------------------------------------------------------------------------
// SK: slutkopian vid avslutet
// ---------------------------------------------------------------------------

describe('SK slutkopian vid avslutet', () => {
  it('SK a godkänt i undantagsvyn: en ny version och en ny köpost per avtal, listan tom och uppdraget stängt', async () => {
    const res = await act('avsluta_uppdrag', { project_id: projektId });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    koadAvslut = (res.body.approval as { id: string }).id;
    const foreA = await koposter(avtalA);
    const foreB = await koposter(avtalB);

    const ja = await ua.post(`/app/c/${companyId}/uppdrag`).type('form').send({ handling: 'ja', approval_id: koadAvslut });
    expect(ja.status, ja.text.slice(0, 300)).toBe(302);

    for (const [avtal, tidigare, koder, fore] of [
      [avtalA, 1, ['A1', 'A2'], foreA], [avtalB, 0, ['B1'], foreB],
    ] as const) {
      const v = await versioner(avtal);
      expect(v).toHaveLength(tidigare + 1);
      const ny = v[v.length - 1]!;
      expect(ny.registerversion).toBe(tidigare + 1);
      expect(ny.registerhash).toBe(sha256(ny.innehall));
      expect(ny.innehall).toContain(PROJEKTNAMN);
      for (const kod of koder) expect(ny.innehall).toContain(kod);
      const nya = (await koposter(avtal)).filter((k) => !fore.some((f) => f.id === k.id));
      expect(nya).toHaveLength(1);
      expect(nya[0]).toMatchObject({ ko_status: 'koad', registerkopia_id: ny.id, registerhash: ny.registerhash });
    }
    const listor = await withAdmin(async (c) => (await c.query<{ id: string; avslutat_med_oppna: string[] | null }>(
      'SELECT id, avslutat_med_oppna FROM contracts WHERE project_id = $1 ORDER BY id', [projektId],
    )).rows);
    expect(listor.map((r) => r.avslutat_med_oppna)).toEqual([[], []]);
    expect(await withAdmin(async (c) => (await c.query<{ status: string }>(
      'SELECT status FROM projects WHERE id = $1', [projektId],
    )).rows[0]!.status)).toBe('closed');
  });

  it('SK b ordningen och transaktionen: samma now(), listans auditrader före stängningen, ingen version efteråt', async () => {
    const slutA = (await versioner(avtalA)).at(-1)!;
    const slutB = (await versioner(avtalB)).at(-1)!;
    const kopostA = (await koposter(avtalA)).find((k) => k.registerkopia_id === slutA.id)!;
    const beslut = await withAdmin(async (c) => (await c.query<{ created_at: Date }>(
      'SELECT created_at FROM uppdrag_beslut WHERE approval_id = $1', [koadAvslut],
    )).rows[0]!);
    expect(slutA.skapad_nar.getTime()).toBe(kopostA.created_at.getTime());
    expect(slutA.skapad_nar.getTime()).toBe(beslut.created_at.getTime());
    expect(slutB.skapad_nar.getTime()).toBe(beslut.created_at.getTime());

    const audit = await withAdmin(async (c) => (await c.query<{ id: string; action: string; entity_id: string }>(
      `SELECT id::text, action, entity_id FROM audit_log
        WHERE company_id = $1 AND entity_id = ANY($2::text[])
          AND action IN ('uppdrag.avslutat_med_oppna', 'project.set_status')`,
      [companyId, [avtalA, avtalB, projektId]],
    )).rows);
    const stangning = audit.filter((r) => r.action === 'project.set_status');
    expect(stangning).toHaveLength(1);
    const listrader = audit.filter((r) => r.action === 'uppdrag.avslutat_med_oppna');
    expect(listrader.map((r) => r.entity_id).sort()).toEqual([avtalA, avtalB].sort());
    for (const r of listrader) expect(BigInt(r.id)).toBeLessThan(BigInt(stangning[0]!.id));

    await expect(withAdmin((c) => c.query(
      `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
       VALUES ($1, $2, 99, 'efter avslutet', '[]'::jsonb, $3)`,
      [companyId, avtalA, sha256('efter avslutet')],
    ))).rejects.toThrow(/uppdraget är avslutat/);
  });

  it('SK c beslutsraden pekar på varje avtals slutkopia', async () => {
    const rad = await withAdmin(async (c) => (await c.query<{
      kalla_typ: string; contract_id: string | null;
      handling: { typ: string; avtal: Array<{ contract_id: string; oppna: string[]; slutkopia: unknown }> };
    }>('SELECT kalla_typ, contract_id, handling FROM uppdrag_beslut WHERE approval_id = $1', [koadAvslut])).rows[0]!);
    expect(rad.kalla_typ).toBe('avslut');
    expect(rad.contract_id).toBeNull();
    expect(rad.handling.typ).toBe('uppdrag_avslutat');
    expect(rad.handling.avtal).toHaveLength(2);
    for (const avtal of [avtalA, avtalB]) {
      const slut = (await versioner(avtal)).at(-1)!;
      const post = rad.handling.avtal.find((a) => a.contract_id === avtal)!;
      expect(post.oppna).toEqual([]);
      expect(post.slutkopia).toEqual({
        registerkopia_id: slut.id, registerversion: slut.registerversion, registerhash: slut.registerhash,
      });
    }
  });

  it('SK d B:s köpost utan version står ersatt och i övrigt orörd; version 1:s köpost för A står kvar koad', async () => {
    const b = await referensrad(gammalKopostB.id);
    expect(b.ko_status).toBe('ersatt');
    expect({ ...b, ko_status: gammalKopostB.ko_status }).toEqual(gammalKopostB);
    const v1 = await referensrad(version1Kopost);
    expect(v1).toMatchObject({ ko_status: 'koad', registerkopia_id: version1.id, registerhash: version1.registerhash });
  });
});

// ---------------------------------------------------------------------------
// TR: triggern och undantaget. Eget uppdrag T, så att huvudfallets köposter
// står orörda för SV.
// ---------------------------------------------------------------------------

/** Tabellerna i TR b, med frågan som räknar T:s rader i var och en. */
const LASBARA = [
  'uppdrag_anteckning', 'uppdrag_bedomning', 'uppdrag_bedomningsbegaran', 'uppdrag_scopesignal',
  'uppdrag_scopeavgorande', 'uppdrag_matt', 'uppdrag_leverabel_handelse', 'uppdrag_scopelinje',
  'uppdrag_registerkopia', 'uppdrag_leverabel', 'contract_parts',
] as const;

describe('TR triggern och undantaget', () => {
  let tProjekt = '';
  let tAvtal = '';
  let tLeverabel = '';
  let tSignal = '';
  let tVanlig = '';
  let tUtanVersion = '';
  let tSlutkopia: Referensrad;
  let raknatFore: Record<string, number> = {};

  /** T:s rader per tabell, lästa som `app` genom tenanttransaktionen. */
  async function rakna(): Promise<Record<string, number>> {
    return withTenantTransaction(user.userId, companyId, async (c) => {
      const ut: Record<string, number> = {};
      for (const tabell of LASBARA) {
        ut[tabell] = Number((await c.query<{ n: string }>(
          `SELECT count(*) AS n FROM ${tabell} WHERE company_id = $1 AND contract_id = $2`, [companyId, tAvtal],
        )).rows[0]!.n);
      }
      ut.contracts = Number((await c.query<{ n: string }>(
        'SELECT count(*) AS n FROM contracts WHERE company_id = $1 AND id = $2', [companyId, tAvtal],
      )).rows[0]!.n);
      return ut;
    });
  }

  beforeAll(async () => {
    tProjekt = (await ok('create_project', { name: 'Uppdrag T' })).id as string;
    tAvtal = (await ok('skapa_uppdrag', { project_id: tProjekt, name: 'Avtal T', signed_date: '2026-01-01' })).contract_id as string;
    tLeverabel = await withAdmin(async (c) => (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_leverabel (company_id, contract_id, kod, klausul, status)
       VALUES ($1, $2, 'T1', '§4.T1', 'godkand') RETURNING id`, [companyId, tAvtal],
    )).rows[0]!.id);
    await ok('skriv_uppdragsanteckning', { contract_id: tAvtal, text: 'Före avslutet' });
    await ok('satt_bedomning', { contract_id: tAvtal, period_start: '2026-09-01', period_slut: '2026-09-30', lage: 'pa_spar' });
    tSignal = (await ok('tand_scopesignal', { contract_id: tAvtal, fras: 'kan ni även' })).id as string;
    tVanlig = await withAdmin(async (c) => (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id)
       VALUES ($1, $2, 'drive', '1TvAnLiGrEfErEnS00000000000000001') RETURNING id`, [companyId, tAvtal],
    )).rows[0]!.id);
    tUtanVersion = await withAdmin(async (c) => (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
       VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
      [companyId, tAvtal, `registerkopia:${tAvtal}`],
    )).rows[0]!.id);
    raknatFore = await rakna();

    const res = await act('avsluta_uppdrag', { project_id: tProjekt });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const ja = await api.post(`/api/companies/${companyId}/approvals/${(res.body.approval as { id: string }).id}/approve`)
      .set(auth()).send({});
    expect(ja.status, JSON.stringify(ja.body)).toBe(200);
    const slut = (await versioner(tAvtal)).at(-1)!;
    tSlutkopia = (await koposter(tAvtal)).find((k) => k.registerkopia_id === slut.id)!;
    expect(tSlutkopia).toBeDefined();
  });

  it('TR a katalogen: varje uppdrag_*-tabell har triggern utom exakt beslut, dokument och dokumentrot', async () => {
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
            AND k.relnamespace = 'public'::regnamespace AND left(k.relname, 8) = 'uppdrag_'
          ORDER BY k.relname`,
      )).rows.map((r) => r.relname),
      handelser: (await c.query<{ event_manipulation: string }>(
        `SELECT event_manipulation FROM information_schema.triggers
          WHERE trigger_name = 'uppdrag_anteckning_vagrar_avslutat' AND event_object_table = 'uppdrag_anteckning'
          ORDER BY event_manipulation`,
      )).rows.map((r) => r.event_manipulation),
    }));
    expect(alla.filter((t) => !medTrigger.includes(t))).toEqual(['uppdrag_beslut', 'uppdrag_dokument', 'uppdrag_dokumentrot']);
    expect(medTrigger).toContain('uppdrag_anteckning');
    expect(handelser).toEqual(['DELETE', 'INSERT', 'UPDATE']);
  });

  it('TR b efter avslutet fälls varje skrivning mot baseline, register, bedömning, signaler, avgöranden, mått och anteckningar', async () => {
    const skrivningar: Array<[string, string, unknown[]]> = [
      ['uppdrag_anteckning', `INSERT INTO uppdrag_anteckning (company_id, contract_id, "text", skriven_av)
        VALUES ($1, $2, 'Efter avslutet', $3)`, [companyId, tAvtal, user.userId]],
      ['uppdrag_bedomning', `INSERT INTO uppdrag_bedomning (company_id, contract_id, period_start, period_slut, lage, satt_av_manniska)
        VALUES ($1, $2, '2026-10-01', '2026-10-31', 'risk', true)`, [companyId, tAvtal]],
      ['uppdrag_bedomningsbegaran', `INSERT INTO uppdrag_bedomningsbegaran (company_id, contract_id, begard_av)
        VALUES ($1, $2, $3)`, [companyId, tAvtal, user.userId]],
      ['uppdrag_scopesignal', `INSERT INTO uppdrag_scopesignal (company_id, contract_id, fras)
        VALUES ($1, $2, 'kan ni också')`, [companyId, tAvtal]],
      ['uppdrag_scopeavgorande', `INSERT INTO uppdrag_scopeavgorande (company_id, contract_id, signal_id, lopnummer, avgorande, avgjort_av, avgjort_nar)
        VALUES ($1, $2, $3, 99, 'innanfor', $4, now())`, [companyId, tAvtal, tSignal, user.userId]],
      ['uppdrag_matt', `INSERT INTO uppdrag_matt (company_id, contract_id, namn, larmregel_lage, utfall_lage)
        VALUES ($1, $2, 'Mått efter avslutet', 'harleds_ej', 'harleds_ej')`, [companyId, tAvtal]],
      ['uppdrag_leverabel_handelse', `INSERT INTO uppdrag_leverabel_handelse (company_id, contract_id, leverabel_id, fran, till, bekraftat_av, bekraftat_nar)
        VALUES ($1, $2, $3, 'godkand', 'pagar', $4, now())`, [companyId, tAvtal, tLeverabel, user.userId]],
      ['uppdrag_scopelinje', `INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text)
        VALUES ($1, $2, 'innanfor', 'Efter avslutet')`, [companyId, tAvtal]],
      ['uppdrag_registerkopia', `INSERT INTO uppdrag_registerkopia (company_id, contract_id, registerversion, innehall, rader, registerhash)
        VALUES ($1, $2, 99, 'efter avslutet', '[]'::jsonb, $3)`, [companyId, tAvtal, sha256('efter avslutet')]],
      ['contract_parts', `INSERT INTO contract_parts (company_id, contract_id, code, name, valid_from, change_reason)
        VALUES ($1, $2, 'TX', 'Del efter avslutet', '2026-11-01', 'Efter avslutet')`, [companyId, tAvtal]],
      ['uppdrag_leverabel.status', `UPDATE uppdrag_leverabel SET status = 'pagar'
        WHERE company_id = $1 AND contract_id = $2`, [companyId, tAvtal]],
      ['contracts.bedomning_intervall_dagar', `UPDATE contracts SET bedomning_intervall_dagar = 14
        WHERE company_id = $1 AND id = $2`, [companyId, tAvtal]],
    ];
    for (const [namn, sql, params] of skrivningar) {
      await expect(withAdmin((c) => c.query(sql, params)), namn).rejects.toThrow(/uppdraget är avslutat/);
    }
  });

  it('TR c åtgärderna på T: anteckningen ger 409 uppdrag_avslutat och Lägets formulär en notis; bedömning och signal 409', async () => {
    const fore = await rakna();
    const anteckning = await act('skriv_uppdragsanteckning', { contract_id: tAvtal, text: 'Efter avslutet' });
    expect(anteckning.status, JSON.stringify(anteckning.body)).toBe(409);
    expect(anteckning.body.error).toBe('uppdrag_avslutat');

    const form = await ua.post(`/app/c/${companyId}/projects/${tProjekt}/laget`).type('form')
      .send({ contract_id: tAvtal, text: 'Efter avslutet i vyn' });
    expect(form.status).toBe(302);
    const fel = decodeURIComponent((form.headers.location ?? '').split('fel=')[1] ?? '').replace(/\+/g, ' ');
    expect(fel).toContain('Anteckningsloggen är läsbar');

    const bedomning = await act('satt_bedomning', { contract_id: tAvtal, period_start: '2026-10-01', period_slut: '2026-10-31', lage: 'risk' });
    expect(bedomning.status, JSON.stringify(bedomning.body)).toBe(409);
    const signal = await act('tand_scopesignal', { contract_id: tAvtal, fras: 'kan ni också' });
    expect(signal.status, JSON.stringify(signal.body)).toBe(409);
    expect(await rakna()).toEqual(fore);
  });

  it('TR d läsbart: T:s rader läses som app som före avslutet, och fem sidor öppnas', async () => {
    const efter = await rakna();
    // Avslutet självt skrev T:s slutkopia (SK a); varje annan tabell är oförändrad.
    expect(efter).toEqual({ ...raknatFore, uppdrag_registerkopia: raknatFore.uppdrag_registerkopia! + 1 });
    expect(raknatFore.uppdrag_anteckning).toBe(1);
    expect(raknatFore.uppdrag_bedomning).toBe(1);
    expect(raknatFore.uppdrag_scopesignal).toBe(1);
    for (const sida of ['', '/laget', '/leveranserna', '/kontraktet', '/bedomning']) {
      const res = await ua.get(`/app/c/${companyId}/projects/${tProjekt}${sida}`);
      expect(res.status, `${sida || '/'} gav ${res.status}`).toBe(200);
    }
  });

  it('TR e undantaget släpper köpostens fyra kolumner på slutkopians köpost', async () => {
    await withAdmin((c) => c.query(
      `UPDATE uppdrag_referens SET ko_status = 'fel', ko_fel = 'Drive svarar inte', forsok = forsok + 1
        WHERE id = $1`, [tSlutkopia.id],
    ));
    await withAdmin((c) => c.query(
      `UPDATE uppdrag_referens SET ko_status = 'skriven', ko_fel = NULL, extern_id = '1TsLuTkOpIa000000000000000000001'
        WHERE id = $1`, [tSlutkopia.id],
    ));
    const rad = await referensrad(tSlutkopia.id);
    expect(rad).toMatchObject({ ko_status: 'skriven', ko_fel: null, forsok: 1, extern_id: '1TsLuTkOpIa000000000000000000001' });
    expect({ ...rad, ko_status: tSlutkopia.ko_status, ko_fel: tSlutkopia.ko_fel, forsok: tSlutkopia.forsok, extern_id: tSlutkopia.extern_id })
      .toEqual(tSlutkopia);
  });

  it('TR f undantaget släpper inget annat', async () => {
    const version = (await versioner(tAvtal)).at(-1)!;
    const forsok: Array<[string, string, unknown[]]> = [
      ['status på slutkopians köpost', "UPDATE uppdrag_referens SET status = 'levande' WHERE id = $1", [tSlutkopia.id]],
      ['ko_status med senast_verifierad', "UPDATE uppdrag_referens SET ko_status = 'fel', senast_verifierad = now() WHERE id = $1", [tSlutkopia.id]],
      ['titel_vid_lankning', "UPDATE uppdrag_referens SET titel_vid_lankning = 'Ny titel' WHERE id = $1", [tSlutkopia.id]],
      ['DELETE av köposten', 'DELETE FROM uppdrag_referens WHERE id = $1', [tSlutkopia.id]],
      ['INSERT av en ny köpost', `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
        VALUES ($1, $2, 'drive', '1TnYkOpOsT0000000000000000000001', 'registerkopia', 'drive:sparrmapp', 'koad')`, [companyId, tAvtal]],
      ['ko_status på en vanlig referens', "UPDATE uppdrag_referens SET ko_status = 'koad' WHERE id = $1", [tVanlig]],
      ['ko_status på en köpost utan version', "UPDATE uppdrag_referens SET ko_status = 'fel' WHERE id = $1", [tUtanVersion]],
      ['innehall på versionsraden', "UPDATE uppdrag_registerkopia SET innehall = 'omskriven' WHERE id = $1", [version.id]],
    ];
    for (const [namn, sql, params] of forsok) {
      await expect(withAdmin((c) => c.query(sql, params)), namn).rejects.toThrow(/uppdraget är avslutat/);
    }
  });

  it('TR g på ett aktivt uppdrag går status och senast_verifierad att skriva på en köpost som förut', async () => {
    const gProjekt = (await ok('create_project', { name: 'Uppdrag G' })).id as string;
    const gAvtal = (await ok('skapa_uppdrag', { project_id: gProjekt, name: 'Avtal G', signed_date: '2026-01-01' })).contract_id as string;
    const kopost = await withTenantTransaction(user.userId, companyId, (c) => koaRegisterkopia(c, companyId, gAvtal));
    await withAdmin((c) => c.query(
      "UPDATE uppdrag_referens SET status = 'levande', senast_verifierad = now() WHERE id = $1", [kopost.referens_id],
    ));
    expect((await referensrad(kopost.referens_id)).status).toBe('levande');
  });

  it('TR h migrationen går att köra igen, kolumnen står kvar, och kommentaren och funktionen bär sitt innehåll', async () => {
    const migration = (await loadMigrations()).find((m) => m.name === 'avslut');
    expect(migration, 'migrationen med namnet avslut saknas i kedjan').toBeDefined();
    await withAdmin((c) => c.query(migration!.sql));
    const { kolumn, funktion } = await withAdmin(async (c) => ({
      kolumn: (await c.query<{ data_type: string; is_nullable: string; kommentar: string | null }>(
        `SELECT data_type, is_nullable, col_description('contracts'::regclass, ordinal_position::int) AS kommentar
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'contracts' AND column_name = 'avslutat_med_oppna'`,
      )).rows[0]!,
      funktion: (await c.query<{ def: string }>(
        "SELECT pg_get_functiondef('vagrar_skrivning_pa_avslutat'::regproc) AS def",
      )).rows[0]!.def,
    }));
    expect(kolumn.data_type).toBe('ARRAY');
    expect(kolumn.is_nullable).toBe('YES');
    expect(kolumn.kommentar?.startsWith('FRYST HISTORIK.')).toBe(true);
    expect(kolumn.kommentar).toContain('Story 8.2');
    for (const namn of ['ko_status', 'ko_fel', 'forsok', 'extern_id']) expect(funktion).toContain(namn);
  });
});

// ---------------------------------------------------------------------------
// SV: svepet efter avslutet, på huvudfallets köposter i filens ordning. SV h
// står direkt efter SV b, eftersom det läser SV b:s felkvittens.
// ---------------------------------------------------------------------------

interface Kopostsvar {
  referens_id: string; contract_id: string; ko_status: string; ko_fel: string | null;
  registerkopia_id: string; registerversion: number; registerhash: string; registertext: string;
}
interface Svepresultat {
  lage: string;
  hoppade_kopior: Array<{ referens_id: string; contract_id: string; project_id: string; projektstatus: string }>;
  arbetslista: { referenser: Array<{ referens_id: string; contract_id: string }>; drive_ko: Kopostsvar[] };
}

const DRIVE_A = '1SlUtKoPiAnSkRiVeN0000000000000001';
const DRIVE_B = '1SlUtKoPiAnSkRiVeN0000000000000002';

async function svep(indata: Record<string, unknown> = {}): Promise<Svepresultat> {
  const s = await ok('kor_uppdragssvep', indata, agentAuth()) as unknown as Svepresultat;
  expect(s.lage).toBe('svep_kort');
  return s;
}

/** Den frysta historiken för huvudfallets uppdrag, rad för rad som ägarrollen läser den. */
async function frystHistorik(): Promise<Record<string, unknown[]>> {
  return withAdmin(async (c) => {
    const avtal = [avtalA, avtalB];
    const rader = async (sql: string, p: unknown[]) => (await c.query(sql, p)).rows.map((r) => r.rad as unknown);
    return {
      registerkopia: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_registerkopia t WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtal]),
      leverabel: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_leverabel t WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtal]),
      handelse: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_leverabel_handelse t WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtal]),
      bedomning: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_bedomning t WHERE contract_id = ANY($1::uuid[]) ORDER BY id', [avtal]),
      beslut: await rader('SELECT row_to_json(t) AS rad FROM uppdrag_beslut t WHERE contract_id = ANY($1::uuid[]) OR kalla_id = $2 ORDER BY id', [avtal, projektId]),
      avslutat: await rader('SELECT json_build_object(\'id\', id, \'avslutat_med_oppna\', avslutat_med_oppna) AS rad FROM contracts WHERE project_id = $1 ORDER BY id', [projektId]),
    };
  });
}

/** Antalet versioner och registerkopiaköposter för huvudfallets avtal. */
async function antal(): Promise<{ versioner: number; koposter: number }> {
  return {
    versioner: (await versioner(avtalA)).length + (await versioner(avtalB)).length,
    koposter: (await koposter(avtalA)).length + (await koposter(avtalB)).length,
  };
}

async function radJson(id: string): Promise<unknown> {
  return withAdmin(async (c) => (await c.query('SELECT row_to_json(t) AS rad FROM uppdrag_referens t WHERE id = $1', [id])).rows[0]!.rad);
}

describe('SV svepet efter avslutet', () => {
  let slutA: Versionsrad;
  let slutB: Versionsrad;
  let kopostA = '';
  let kopostB = '';

  beforeAll(async () => {
    slutA = (await versioner(avtalA)).at(-1)!;
    slutB = (await versioner(avtalB)).at(-1)!;
    kopostA = (await koposter(avtalA)).find((k) => k.registerkopia_id === slutA.id)!.id;
    kopostB = (await koposter(avtalB)).find((k) => k.registerkopia_id === slutB.id)!.id;
  });

  it('SV a arbetslistan bär det stängda uppdragets köade kopior ur den frysta texten, men inga referenser', async () => {
    const s = await svep();
    const ko = (avtal: string) => s.arbetslista.drive_ko.filter((k) => k.contract_id === avtal);
    expect(ko(avtalA).map((k) => k.referens_id)).toEqual([version1Kopost, kopostA]);
    expect(ko(avtalB).map((k) => k.referens_id)).toEqual([kopostB]);
    for (const [k, v] of [[ko(avtalA)[0]!, version1], [ko(avtalA)[1]!, slutA], [ko(avtalB)[0]!, slutB]] as const) {
      expect(k).toMatchObject({
        registerkopia_id: v.id, registerversion: v.registerversion, registerhash: v.registerhash, registertext: v.innehall,
      });
    }
    expect(s.arbetslista.referenser.filter((r) => r.contract_id === avtalA || r.contract_id === avtalB)).toEqual([]);
    expect(s.arbetslista.referenser.map((r) => r.referens_id)).not.toContain(vanligReferens);
  });

  it('SV b ett fel från Drive tas emot på det stängda uppdraget, och historiken står orörd', async () => {
    const fore = await frystHistorik();
    const s = await svep({ drive_kopior: [{ referens_id: kopostA, registerversion: slutA.registerversion,
      registerhash: slutA.registerhash, utfall: { lage: 'fel', fel: 'Drive: avbrott' } }] });
    expect(s.hoppade_kopior).toEqual([]);
    expect(await referensrad(kopostA)).toMatchObject({ ko_status: 'fel', ko_fel: 'Drive: avbrott', forsok: 1 });
    expect(await frystHistorik()).toEqual(fore);
  });

  it('SV h kön syns bara på driftytan: inga sidor och ingen post i undantagsvyn bär köposten eller dess fel', async () => {
    for (const sida of [
      `/app/c/${companyId}/uppdrag`, `/app/c/${companyId}/projects/${projektId}/laget`, `/app/c/${companyId}/projects/${projektId}`,
      `/app/c/${companyId}/projects/${projektId}/leveranserna`,
    ]) {
      const res = await ua.get(sida);
      expect(res.status, `${sida} gav ${res.status}`).toBe(200);
      expect(res.text, sida).not.toContain(kopostA);
      expect(res.text, sida).not.toContain('Drive: avbrott');
    }
    // Kontraktet visar registerkopians referensrad som pekare till filen i
    // Drive (`listaReferenser` med `SENASTE_KOPIEPOST`, Story 3.3 och 6.4):
    // köposten och referensen är samma rad (0071). Id:t får därför stå där, men
    // bara som referensens `data-referens`, och köns läge och fel aldrig.
    const kontraktet = await ua.get(`/app/c/${companyId}/projects/${projektId}/kontraktet`);
    expect(kontraktet.status).toBe(200);
    expect(kontraktet.text).not.toContain('Drive: avbrott');
    const traffar = kontraktet.text.split(kopostA).length - 1;
    expect(kontraktet.text.split(`data-referens="${kopostA}"`).length - 1).toBe(traffar);
    // Mekanismen: ingen vy läser köns kolumner.
    const vyer = readdirSync(fileURLToPath(new URL('../src/http/view/', import.meta.url)))
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => /\bko_(status|fel)\b/.test(readFileSync(fileURLToPath(new URL(`../src/http/view/${f}`, import.meta.url)), 'utf8')));
    expect(vyer).toEqual([]);
    const undantag = await ok('las_undantag', {}) as { poster: unknown[] };
    for (const post of undantag.poster) {
      const text = JSON.stringify(post);
      for (const id of [projektId, avtalA, avtalB, kopostA]) expect(text).not.toContain(id);
    }
    const ko = await ok('hamta_drive_ko', {}, agentAuth()) as unknown as Kopostsvar[];
    expect(ko.find((k) => k.referens_id === kopostA)).toMatchObject({ ko_status: 'fel', ko_fel: 'Drive: avbrott' });
  });

  it('SV c «omstarten»: ett nytt svep bär samma frysta text och hash, aldrig en ny rendering', async () => {
    const fore = await antal();
    await withAdmin((c) => c.query("UPDATE projects SET name = 'Nytt namn efter avslutet' WHERE id = $1", [projektId]));
    const s = await svep();
    const k = s.arbetslista.drive_ko.find((x) => x.referens_id === kopostA)!;
    expect(k.registertext).toBe(slutA.innehall);
    expect(k.registertext).toContain(PROJEKTNAMN);
    expect(k.registertext).not.toContain('Nytt namn efter avslutet');
    expect(k.registerhash).toBe(slutA.registerhash);
    expect(await antal()).toEqual(fore);
    const kalla = readFileSync(fileURLToPath(new URL('../src/services/uppdragSvep.ts', import.meta.url)), 'utf8');
    expect(kalla).not.toContain('renderaRegisterkopia');
    expect(kalla).toContain('frysOversattaKoposter(client, companyId, oppna)');
  });

  it('SV d Drive-id:t tas emot: bara köpostens kolumner skrivs, version 1 ersätts, och historiken står orörd', async () => {
    const fore = { historik: await frystHistorik(), antal: await antal(), a: await referensrad(kopostA), v1: await referensrad(version1Kopost) };
    const s = await svep({ drive_kopior: [{ referens_id: kopostA, registerversion: slutA.registerversion,
      registerhash: slutA.registerhash, utfall: { lage: 'skriven', drive_id: DRIVE_A } }] });
    expect(s.hoppade_kopior).toEqual([]);
    const a = await referensrad(kopostA);
    expect(a).toMatchObject({ ko_status: 'skriven', extern_id: DRIVE_A, forsok: 2, ko_fel: null, status: fore.a.status });
    const v1 = await referensrad(version1Kopost);
    expect(v1.ko_status).toBe('ersatt');
    expect({ ...v1, ko_status: fore.v1.ko_status }).toEqual(fore.v1);
    expect(s.arbetslista.drive_ko.map((k) => k.referens_id)).not.toContain(kopostA);
    expect(s.arbetslista.drive_ko.map((k) => k.referens_id)).not.toContain(version1Kopost);
    expect(await antal()).toEqual(fore.antal);
    expect(await frystHistorik()).toEqual(fore.historik);
  });

  it('SV e ett förlorat svar: samma kvittens igen ändrar ingenting, och ett fel efteråt fälls', async () => {
    const fore = { rad: await radJson(kopostA), antal: await antal() };
    const kvittens = { referens_id: kopostA, registerversion: slutA.registerversion, registerhash: slutA.registerhash,
      utfall: { lage: 'skriven', drive_id: DRIVE_A } };
    await svep({ drive_kopior: [kvittens] });
    expect(await radJson(kopostA)).toEqual(fore.rad);
    const igen = await act('rapportera_drive_kopia', kvittens, agentAuth());
    expect(igen.status, JSON.stringify(igen.body)).toBe(200);
    expect(await radJson(kopostA)).toEqual(fore.rad);
    const fel = await act('rapportera_drive_kopia', { ...kvittens, utfall: { lage: 'fel', fel: 'Sent fel' } }, agentAuth());
    expect(fel.status, JSON.stringify(fel.body)).toBe(409);
    expect(fel.body.error).toBe('ingen_oppen_kopost');
    expect(await radJson(kopostA)).toEqual(fore.rad);
    expect(await antal()).toEqual(fore.antal);
  });

  it('SV f direkt på B:s köpost: fel tas emot, en annan version fälls, och rätt version skrivs', async () => {
    const fel = await act('rapportera_drive_kopia', { referens_id: kopostB, utfall: { lage: 'fel', fel: 'Drive: kvot' } }, agentAuth());
    expect(fel.status, JSON.stringify(fel.body)).toBe(200);
    expect((await referensrad(kopostB)).forsok).toBe(1);
    const fore = await radJson(kopostB);
    const annan = await act('rapportera_drive_kopia', { referens_id: kopostB, registerversion: slutB.registerversion + 1,
      registerhash: slutB.registerhash, utfall: { lage: 'skriven', drive_id: DRIVE_B } }, agentAuth());
    expect(annan.status, JSON.stringify(annan.body)).toBe(409);
    expect(annan.body.error).toBe('kvittens_annan_version');
    expect(await radJson(kopostB)).toEqual(fore);
    const ratt = await act('rapportera_drive_kopia', { referens_id: kopostB, registerversion: slutB.registerversion,
      registerhash: slutB.registerhash, utfall: { lage: 'skriven', drive_id: DRIVE_B } }, agentAuth());
    expect(ratt.status, JSON.stringify(ratt.body)).toBe(200);
    expect((await referensrad(kopostB)).ko_status).toBe('skriven');
  });

  it('SV g ett uppdrag stängt med set_project_status: en köpost utan version hoppas i svepet och fälls direkt', async () => {
    const sProjekt = (await ok('create_project', { name: 'Uppdrag S' })).id as string;
    const sAvtal = (await ok('skapa_uppdrag', { project_id: sProjekt, name: 'Avtal S', signed_date: '2026-01-01' })).contract_id as string;
    const sKopost = await withAdmin(async (c) => (await c.query<{ id: string }>(
      `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
       VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
      [companyId, sAvtal, `registerkopia:${sAvtal}`],
    )).rows[0]!.id);
    await ok('set_project_status', { project_id: sProjekt, status: 'closed' });
    const fore = await radJson(sKopost);
    const s = await svep({ drive_kopior: [{ referens_id: sKopost, utfall: { lage: 'fel', fel: 'Drive: avbrott' } }] });
    expect(s.hoppade_kopior).toContainEqual({ referens_id: sKopost, contract_id: sAvtal, project_id: sProjekt, projektstatus: 'closed' });
    expect(await radJson(sKopost)).toEqual(fore);
    const direkt = await act('rapportera_drive_kopia', { referens_id: sKopost, utfall: { lage: 'fel', fel: 'Drive: avbrott' } }, agentAuth());
    expect(direkt.status, JSON.stringify(direkt.body)).toBe(409);
    expect(direkt.body.error).toBe('uppdrag_avslutat');
    expect(await radJson(sKopost)).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// DK: dokumentationen
// ---------------------------------------------------------------------------

describe('DK dokumentationen', () => {
  const dokument = (namn: string) => readFileSync(fileURLToPath(new URL(`../../docs/${namn}`, import.meta.url)), 'utf8');

  it('DK a åtgärdsdokumentet, arkitekturen och sessionsloggen bär avslutet', () => {
    const atgarder = dokument('MCP_ACTIONS.md');
    for (const namn of ['avslutsregel_obeslutad', 'slutkopia', 'uppdrag_avslutat']) expect(atgarder).toContain(namn);
    const arkitektur = dokument('ARKITEKTUR.md');
    expect(arkitektur).toContain('**Avslutet och slutkopian (FR-8, FR-11, B-17, Story 8.1).**');
    expect(arkitektur).toContain('uppdrag_anteckning');
    const status = dokument('STATUS.md');
    const logg = status.slice(status.indexOf('## Sessionslogg'));
    const forsta = logg.split('\n').find((r) => r.startsWith('- **'));
    expect(forsta).toContain('8-1-avslutet');
  });
});
