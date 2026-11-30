// Story 9.2, FR-42 och FR-30 (d): uppdragets godkännare och leverablernas
// mottagare pekar på verkliga personer i crm.people, med en roll i uppdraget,
// så att frågan «vem godkänner leverabel X» besvaras ur systemet och inte ur en
// text som ingen person står bakom.
//
// Risken provet täcker är sex sätt att få fel människa bakom ett godkännande:
// en godkännare som ingen person med rätt roll står bakom, en gammal pekare som
// står kvar bredvid en ny godkännartext efter en import, en agent som sätter
// omdömet om vem som godkänner, en GDPR-radering som stoppas av ett avslutat
// uppdrag eller lämnar en pekare kvar, en pekare mot en privat person
// (bokföringsgränsen) och ett annat bolags person eller avtal.
//
// Lagren: katalogen (kolumner, nycklar, villkor, funktioner och triggrar),
// tabellerna som ägare och som rollen app, och HTTP genom åtgärderna med
// supertest och ett agent-token. Facit står som literaler i fallen och
// importeras aldrig ur koden som prövas. Varje negativ kontroll är en ren
// funktion här i filen som får ett planterat fel.
//
// Samtidigheten prövas med verkliga transaktioner: en ägaranslutning håller
// en öppen ändring medan åtgärden körs, och låsväntan läses ur katalogen,
// aldrig ur en sovtid (samma grepp som registerkopians prov).
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { executeAction } from '../src/actions/execute.js';
import { migrate } from '../src/db/migrate.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { nollstallGodkannarpekare } from '../src/services/uppdragGodkannare.js';
import { upsertSvepvarden } from '../src/services/uppdragSvep.js';
import { api, createCompany, registerUser, withAdmin, type TestUser } from './helpers.js';
import { importeraOchGodkann } from './uppdragImportHelper.js';
import { LEVERANSKONTRAKT_NVR001 } from './fixtures/leveranskontrakt-nvr-001.js';

interface Bolag { user: TestUser; id: string; agent: string }
type Svar = { status: number; body: Record<string, any> };
interface Avtal { projectId: string; contractId: string }
interface Pekare {
  godkannare_person_id: string | null;
  godkannare_eskalering_person_id: string | null;
  godkannare_ar_styrgruppen: boolean;
}
interface Handelserad {
  id: string;
  kod: string;
  till: string;
  registrerad_av: string;
  mottagare: string | null;
  mottagare_person_id: string | null;
  mottagare_ar_styrgruppen: boolean;
}
interface Matt { pekare: Pekare; uppdragsaudit: number; utforda: number; koposter: number }

/** Avtalets parter som i förlagan (uppdragsytan-overlamning), satta av ägaren. */
const PARTER = {
  godkannare: 'Styrgruppen', godkannare_eskalering: 'Eva Larsson (VD)',
  godkannandeform: 'Telefon eller mejl från Eva Larsson räcker och loggas med datum och kanal', kalla: 'leveranskontraktet',
};
const TOMMA_PEKARE: Pekare = { godkannare_person_id: null, godkannare_eskalering_person_id: null, godkannare_ar_styrgruppen: false };
const APPEND_ONLY = 'uppdrag_leverabel_handelse är append-only — bara pekaren mot en raderad person nollas';

/** En användare med ett eget bolag och ett agent-token, som Hermes har. */
async function bolag(prefix: string): Promise<Bolag> {
  const user = await registerUser(prefix);
  const id = await createCompany(user.token, `Godkännare ${prefix}`);
  const token = await api.post(`/api/companies/${id}/agent-tokens`)
    .set('Authorization', `Bearer ${user.token}`).send({ name: 'synk' });
  expect(token.status, JSON.stringify(token.body)).toBe(201);
  return { user, id, agent: token.body.token as string };
}

const act = (token: string, bolagsId: string, namn: string, indata: Record<string, unknown>): Promise<Svar> =>
  api.post(`/api/companies/${bolagsId}/actions/${namn}`).set('Authorization', `Bearer ${token}`)
    .send(indata) as unknown as Promise<Svar>;

/** Människans anrop som ska lyckas; svaret är åtgärdens resultat. */
async function ok(b: Bolag, namn: string, indata: Record<string, unknown>): Promise<Record<string, any>> {
  const r = await act(b.user.token, b.id, namn, indata);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.result as Record<string, any>;
}

/**
 * Ett uppdrag med leverabelregister, som `nyttAvtal` i förlagan: projekt,
 * avtal, importen godkänd av människan och partsfälten satta av ägaren.
 * Projektet får kunden när den anges.
 */
async function avtal(b: Bolag, namn: string, kundId?: string): Promise<Avtal> {
  const projekt = await ok(b, 'create_project', { name: namn, ...(kundId ? { customer_id: kundId } : {}) });
  expect(typeof projekt.id, JSON.stringify(projekt)).toBe('string');
  const uppdrag = await ok(b, 'skapa_uppdrag', { project_id: projekt.id, name: namn, signed_date: '2026-09-03' });
  expect(typeof uppdrag.contract_id, JSON.stringify(uppdrag)).toBe('string');
  const contractId = uppdrag.contract_id as string;
  await importeraOchGodkann(b.id, { Authorization: `Bearer ${b.user.token}` },
    { contract_id: contractId, kontraktstext: LEVERANSKONTRAKT_NVR001 });
  await withAdmin((db) => db.query(`UPDATE contracts SET godkannare = $1, godkannare_eskalering = $2,
    godkannandeform = $3, godkannare_kalla = $4 WHERE id = $5 AND company_id = $6`,
  [PARTER.godkannare, PARTER.godkannare_eskalering, PARTER.godkannandeform, PARTER.kalla, contractId, b.id]));
  return { projectId: projekt.id as string, contractId };
}

async function relation(b: Bolag, namn: string, extra: Record<string, unknown> = {}): Promise<string> {
  const org = await ok(b, 'upsert_crm_organization', { name: namn, ...extra });
  expect(typeof org.id, JSON.stringify(org)).toBe('string');
  return org.id as string;
}

async function person(b: Bolag, org: string, namn: string, epost?: string, sfar?: 'privat'): Promise<string> {
  const p = await ok(b, 'upsert_crm_person', {
    name: namn, organization_id: org, ...(epost ? { email: epost } : {}), ...(sfar ? { sfar } : {}),
  });
  expect(typeof p.id, JSON.stringify(p)).toBe('string');
  return p.id as string;
}

/** En roll genom 9.1:s åtgärd med människans token. */
async function roll(b: Bolag, personId: string, contractId: string, rollkod: string): Promise<void> {
  await ok(b, 'link_crm_person_contract', { person_id: personId, contract_id: contractId, role: rollkod });
}

/** Ägaren lägger en roll direkt i tabellen, förbi åtgärderna (M-gruppen och G1). */
async function agarRoll(bolagsId: string, personId: string, contractId: string, rollkod: string): Promise<void> {
  await withAdmin((db) => db.query(
    'INSERT INTO crm.contract_roles (company_id, person_id, contract_id, role) VALUES ($1, $2, $3, $4)',
    [bolagsId, personId, contractId, rollkod]));
}

async function roller(bolagsId: string, personIds: readonly string[]): Promise<Array<[string, string, string]>> {
  return withAdmin(async (db) => (await db.query<{ person_id: string; contract_id: string; role: string }>(
    `SELECT person_id, contract_id, role FROM crm.contract_roles
     WHERE company_id = $1 AND person_id = ANY($2::uuid[]) ORDER BY person_id, contract_id, role`,
    [bolagsId, [...personIds]])).rows.map((r) => [r.person_id, r.contract_id, r.role] as [string, string, string]));
}

/** Ägarens läsning av avtalets tre pekare. */
async function pekare(bolagsId: string, contractId: string): Promise<Pekare> {
  return withAdmin(async (db) => (await db.query<Pekare>(
    `SELECT godkannare_person_id, godkannare_eskalering_person_id, godkannare_ar_styrgruppen
     FROM contracts WHERE company_id = $1 AND id = $2`, [bolagsId, contractId])).rows[0]!);
}

/** Ägaren sätter avtalets pekare direkt, förbi åtgärderna (M-gruppen och G1). */
async function agarPekare(bolagsId: string, contractId: string, varden: Partial<Pekare>): Promise<void> {
  const fullt = { ...(await pekare(bolagsId, contractId)), ...varden };
  await withAdmin((db) => db.query(
    `UPDATE contracts SET godkannare_person_id = $1, godkannare_eskalering_person_id = $2, godkannare_ar_styrgruppen = $3
     WHERE company_id = $4 AND id = $5`,
    [fullt.godkannare_person_id, fullt.godkannare_eskalering_person_id, fullt.godkannare_ar_styrgruppen, bolagsId, contractId]));
}

async function texter(bolagsId: string, contractId: string): Promise<{ godkannare: string | null; godkannare_eskalering: string | null }> {
  return withAdmin(async (db) => (await db.query<{ godkannare: string | null; godkannare_eskalering: string | null }>(
    'SELECT godkannare, godkannare_eskalering FROM contracts WHERE company_id = $1 AND id = $2',
    [bolagsId, contractId])).rows[0]!);
}

/** Ägarens läsning av avtalets händelser med mottagaren och dess två pekare. */
async function handelser(bolagsId: string, contractId: string): Promise<Handelserad[]> {
  return withAdmin(async (db) => (await db.query<Handelserad>(
    `SELECT h.id, l.kod, h.till, h.registrerad_av, h.mottagare, h.mottagare_person_id, h.mottagare_ar_styrgruppen
     FROM uppdrag_leverabel_handelse h
     JOIN uppdrag_leverabel l ON l.id = h.leverabel_id AND l.company_id = h.company_id
     WHERE h.company_id = $1 AND h.contract_id = $2 ORDER BY h.created_at, h.id`, [bolagsId, contractId])).rows);
}

/** En hel händelserad som ägaren ser den, för jämförelsen «i övrigt lika» (M4). */
async function handelserad(id: string): Promise<Record<string, unknown>> {
  return withAdmin(async (db) => (await db.query(
    'SELECT * FROM uppdrag_leverabel_handelse WHERE id = $1', [id])).rows[0]);
}

/**
 * De fyra måtten för «ingenting skrivs»: avtalets pekare, uppdragsytans
 * auditrader för godkännaren, bokföringens `action.executed` för
 * `koppla_godkannare` och godkännandekön.
 */
async function matt(bolagsId: string, contractId: string): Promise<Matt> {
  const tal = await withAdmin(async (db) => (await db.query<Omit<Matt, 'pekare'>>(`SELECT
    (SELECT count(*)::int FROM audit_log WHERE company_id = $1 AND action LIKE 'uppdrag.godkannare\\_%') AS uppdragsaudit,
    (SELECT count(*)::int FROM audit_log WHERE company_id = $1 AND action = 'action.executed'
       AND entity_id = 'koppla_godkannare') AS utforda,
    (SELECT count(*)::int FROM action_approvals WHERE company_id = $1) AS koposter`, [bolagsId])).rows[0]!);
  return { pekare: await pekare(bolagsId, contractId), ...tal };
}

/** En sats som ägaren: koden, villkoret och meddelandet när den fälls, annars «gick igenom». */
async function forsok(sql: string, params: unknown[]): Promise<{ code?: string; constraint?: string; message?: string } | 'gick igenom'> {
  return withAdmin(async (db) => {
    try {
      await db.query(sql, params);
      return 'gick igenom' as const;
    } catch (err) {
      const e = err as { code?: string; constraint?: string; message?: string };
      return { code: e.code, constraint: e.constraint, message: e.message };
    }
  });
}

/**
 * Ägarens INSERT i händelsetabellen: en överlämning av leverabeln `kod` som
 * människa, med de pekarkolumner fallet anger. Radformen är den som 0101:s
 * `uppdrag_leverabel_handelse_registrering_check` tillåter för en människa.
 */
const PEKARTYP: Readonly<Record<string, string>> = { mottagare_person_id: 'uuid', mottagare_ar_styrgruppen: 'boolean' };
function agarhandelseSql(pekarkolumner: Record<string, unknown>): { sql: string; extra: unknown[] } {
  const kolumner = Object.keys(pekarkolumner);
  const platser = kolumner.map((k, i) => `$${i + 5}::${PEKARTYP[k]}`);
  return {
    sql: `INSERT INTO uppdrag_leverabel_handelse
       (company_id, contract_id, leverabel_id, fran, till, bekraftat_av, revision, mottagare${kolumner.map((k) => `, ${k}`).join('')})
     SELECT $1::uuid, $2::uuid, l.id, 'pagar', 'levererad', $4::text, 1, 'Styrgruppen'${platser.map((p) => `, ${p}`).join('')}
       FROM uppdrag_leverabel l WHERE l.company_id = $1 AND l.contract_id = $2 AND l.kod = $3
     RETURNING id`,
    extra: Object.values(pekarkolumner),
  };
}

async function agarhandelse(b: Bolag, contractId: string, kod: string, pekarkolumner: Record<string, unknown>): Promise<string> {
  const { sql, extra } = agarhandelseSql(pekarkolumner);
  const rad = await withAdmin(async (db) => (await db.query<{ id: string }>(sql,
    [b.id, contractId, kod, b.user.userId, ...extra])).rows[0]);
  expect(rad, `leverabeln ${kod} saknas i avtalet`).toBeDefined();
  return rad!.id;
}

async function stang(bolagsId: string, projectId: string): Promise<void> {
  await withAdmin((db) => db.query("UPDATE projects SET status = 'closed' WHERE company_id = $1 AND id = $2", [bolagsId, projectId]));
}

/** Rollregelns tre texter, ordagrant. Facit som literal, aldrig ur koden. */
const ROLLREGELTEXT: Readonly<Record<string, string>> = {
  godkannare_saknar_roll: 'Personen har inte rollen godkännare i uppdraget. Koppla rollen under Roller i uppdrag först. Inget sparades.',
  styrgruppen_saknas: 'Ingen person har rollen styrgrupp i uppdraget. Koppla styrgruppens personer under Roller i uppdrag först. Inget sparades.',
  eskalering_saknar_roll: 'Eskaleringsgodkännaren har varken rollen godkännare eller styrgrupp i uppdraget. Koppla rollen först. Inget sparades.',
};

/** Utfallet av ett anrop som rollregeln ska fälla: svaret och de fyra måtten före och efter. */
interface Rollregelutfall { status: number; error: unknown; regel: unknown; fore: Matt; efter: Matt }

/**
 * En brist när rollregeln inte fällde anropet: en annan status än 400, en annan
 * felkod än `rollregeln`, en saknad regel eller ett mått som ändrats. Rent.
 */
function rollregelbrister(utfall: Rollregelutfall): string[] {
  const brister: string[] = [];
  if (utfall.status !== 400) brister.push(`status ${utfall.status}, inte 400`);
  if (utfall.error !== 'rollregeln') brister.push(`felkoden ${String(utfall.error)}, inte rollregeln`);
  if (utfall.regel === undefined || utfall.regel === null) brister.push('regeln saknas i svaret');
  for (const nyckel of ['pekare', 'uppdragsaudit', 'utforda', 'koposter'] as const) {
    if (JSON.stringify(utfall.efter[nyckel]) !== JSON.stringify(utfall.fore[nyckel])) {
      brister.push(`${nyckel} ändrades från ${JSON.stringify(utfall.fore[nyckel])} till ${JSON.stringify(utfall.efter[nyckel])}`);
    }
  }
  return brister;
}

/** Ett anrop som rollregeln ska fälla, med måtten före och efter. */
async function rollregelforsok(b: Bolag, contractId: string, indata: Record<string, unknown>): Promise<Rollregelutfall> {
  const fore = await matt(b.id, contractId);
  const svar = await act(b.user.token, b.id, 'koppla_godkannare', { contract_id: contractId, ...indata });
  return {
    status: svar.status, error: svar.body.error, regel: (svar.body.details as { regel?: unknown } | undefined)?.regel,
    fore, efter: await matt(b.id, contractId),
  };
}

/** Samma anrop genom exekveringen som människa: det kastade felets kod, meddelande och detaljer. */
async function rollregelfel(b: Bolag, contractId: string, indata: Record<string, unknown>): Promise<unknown> {
  try {
    await executeAction({
      companyId: b.id, userId: b.user.userId, actor: 'human', actionName: 'koppla_godkannare',
      input: { contract_id: contractId, ...indata },
    });
    return 'gick igenom';
  } catch (err) {
    const e = err as { code?: string; message?: string; details?: unknown };
    return { code: e.code, message: e.message, details: e.details };
  }
}

/** En egen ägaranslutning med en öppen transaktion, som provet håller tills det avslutar den. */
interface Oppen { db: pg.Client; pid: number; avsluta: (sats: 'COMMIT' | 'ROLLBACK') => Promise<void> }

async function oppen(): Promise<Oppen> {
  const db = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await db.connect();
  const pid = (await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
  await db.query('BEGIN');
  let avslutad = false;
  return {
    db, pid,
    avsluta: async (sats) => {
      if (avslutad) return;
      avslutad = true;
      try { await db.query(sats); } finally { await db.end(); }
    },
  };
}

/**
 * Väntar tills en anslutning står i låsväntan, eller tills `klar` säger att
 * anropet redan är avgjort. `vem` är antingen en bestämd anslutning eller vilken
 * som helst utom de uteslutna. Svarar om en låsväntan sågs.
 */
async function lasvantan(vem: { pid: number } | { utom: readonly number[] }, klar: () => boolean): Promise<boolean> {
  return withAdmin(async (db) => {
    const egen = (await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    const slut = Date.now() + 10_000;
    while (!klar() && Date.now() < slut) {
      const r = 'pid' in vem
        ? await db.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid = $1",
          [vem.pid])
        : await db.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> ALL($1::int[])",
          [[...vem.utom, egen]]);
      if ((r.rowCount ?? 0) > 0) return true;
      await new Promise((res) => setTimeout(res, 10));
    }
    return false;
  });
}

/**
 * Ett anrop som startas medan `hallare` hålls öppen. Anropet får nå sin
 * låsväntan (eller bli klart), och sedan checkas hållaren in.
 */
async function medanOppen(hallare: Oppen, anrop: () => PromiseLike<Svar>): Promise<{ svar: Svar; vantade: boolean }> {
  let klar = false;
  const pagaende = Promise.resolve(anrop()).finally(() => { klar = true; });
  let vantade = false;
  try {
    vantade = await lasvantan({ utom: [hallare.pid] }, () => klar);
  } finally {
    await hallare.avsluta('COMMIT');
  }
  return { svar: await pagaende, vantade };
}

describe('migrationen och raderingen (9.2 M)', () => {
  let vart: Bolag;
  let org: string;
  let anna: string;
  let bo: string;
  let a: Avtal;

  beforeAll(async () => {
    vart = await bolag('godk-m');
    org = await relation(vart, 'Pekarrelationen AB');
    anna = await person(vart, org, 'Anna Pekare', 'anna@pekare.example');
    bo = await person(vart, org, 'Bo Pekare', 'bo@pekare.example');
    a = await avtal(vart, 'Projekt Pekare');
  });

  it('M1 katalogen: kolumner, nycklar, villkor, funktioner och triggrar med exakta literaler', async () => {
    await withAdmin(async (db) => {
      expect((await db.query(`SELECT table_name, column_name, data_type, is_nullable, column_default
        FROM information_schema.columns WHERE table_schema = 'public'
          AND (table_name, column_name) IN (('contracts', 'godkannare_person_id'), ('contracts', 'godkannare_eskalering_person_id'),
            ('contracts', 'godkannare_ar_styrgruppen'), ('uppdrag_leverabel_handelse', 'mottagare_person_id'),
            ('uppdrag_leverabel_handelse', 'mottagare_ar_styrgruppen'))
        ORDER BY table_name, column_name`)).rows).toEqual([
        { table_name: 'contracts', column_name: 'godkannare_ar_styrgruppen', data_type: 'boolean', is_nullable: 'NO', column_default: 'false' },
        { table_name: 'contracts', column_name: 'godkannare_eskalering_person_id', data_type: 'uuid', is_nullable: 'YES', column_default: null },
        { table_name: 'contracts', column_name: 'godkannare_person_id', data_type: 'uuid', is_nullable: 'YES', column_default: null },
        { table_name: 'uppdrag_leverabel_handelse', column_name: 'mottagare_ar_styrgruppen', data_type: 'boolean', is_nullable: 'NO', column_default: 'false' },
        { table_name: 'uppdrag_leverabel_handelse', column_name: 'mottagare_person_id', data_type: 'uuid', is_nullable: 'YES', column_default: null },
      ]);
      // Textfälten står kvar som historik.
      expect((await db.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
          AND (table_name, column_name) IN (('contracts', 'godkannare'), ('contracts', 'godkannare_eskalering'),
            ('uppdrag_leverabel_handelse', 'mottagare'))
        ORDER BY table_name, column_name`)).rows).toEqual([
        { table_name: 'contracts', column_name: 'godkannare' },
        { table_name: 'contracts', column_name: 'godkannare_eskalering' },
        { table_name: 'uppdrag_leverabel_handelse', column_name: 'mottagare' },
      ]);
      const villkor = await db.query<{ conname: string; definition: string }>(
        `SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
         WHERE conname = ANY($1::text[]) ORDER BY conname`, [[
          'contracts_godkannare_person_fk', 'contracts_godkannare_eskalering_person_fk',
          'uppdrag_leverabel_handelse_mottagare_person_fk', 'contracts_godkannare_pekare_ck',
          'uppdrag_leverabel_handelse_mottagare_pekare_ck',
        ]]);
      expect(Object.fromEntries(villkor.rows.map((r) => [r.conname, r.definition]))).toEqual({
        contracts_godkannare_person_fk: 'FOREIGN KEY (godkannare_person_id, company_id) REFERENCES crm.people(id, company_id) ON DELETE SET NULL (godkannare_person_id)',
        contracts_godkannare_eskalering_person_fk: 'FOREIGN KEY (godkannare_eskalering_person_id, company_id) REFERENCES crm.people(id, company_id) ON DELETE SET NULL (godkannare_eskalering_person_id)',
        uppdrag_leverabel_handelse_mottagare_person_fk: 'FOREIGN KEY (mottagare_person_id, company_id) REFERENCES crm.people(id, company_id) ON DELETE SET NULL (mottagare_person_id)',
        contracts_godkannare_pekare_ck: 'CHECK ((NOT ((godkannare_person_id IS NOT NULL) AND godkannare_ar_styrgruppen)))',
        uppdrag_leverabel_handelse_mottagare_pekare_ck: 'CHECK ((NOT ((mottagare_person_id IS NOT NULL) AND mottagare_ar_styrgruppen)))',
      });
      expect(villkor.rows).toHaveLength(5);
      expect((await db.query(`SELECT
        to_regprocedure('uppdrag_handelse_bara_pekaren_nollas()') IS NOT NULL AS handelsen,
        to_regprocedure('contracts_pekare_vagrar_avslutat()') IS NOT NULL AS avslutet,
        to_regprocedure('crm.uppdragspekare_utanfor_privat()') IS NOT NULL AS gransen`)).rows)
        .toEqual([{ handelsen: true, avslutet: true, gransen: true }]);
      expect((await db.query(`SELECT tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger
        WHERE tgname = ANY($1::text[]) AND NOT tgisinternal ORDER BY tgname`, [[
        'contracts_pekare_privat_utanfor_bokforingen', 'contracts_pekare_vagrar_avslutat',
        'people_pekare_privat_utanfor_bokforingen', 'uppdrag_leverabel_handelse_bara_pekaren_nollas',
        'uppdrag_leverabel_handelse_pekare_privat_utanfor_bokforingen', 'uppdrag_leverabel_handelse_vagrar_avslutat',
      ]])).rows).toEqual([
        {
          tgname: 'contracts_pekare_privat_utanfor_bokforingen',
          definition: 'CREATE TRIGGER contracts_pekare_privat_utanfor_bokforingen BEFORE INSERT OR UPDATE OF godkannare_person_id, godkannare_eskalering_person_id ON public.contracts FOR EACH ROW EXECUTE FUNCTION crm.uppdragspekare_utanfor_privat()',
        },
        {
          tgname: 'contracts_pekare_vagrar_avslutat',
          definition: 'CREATE TRIGGER contracts_pekare_vagrar_avslutat BEFORE UPDATE OF godkannare_person_id, godkannare_eskalering_person_id, godkannare_ar_styrgruppen ON public.contracts FOR EACH ROW EXECUTE FUNCTION contracts_pekare_vagrar_avslutat()',
        },
        {
          tgname: 'people_pekare_privat_utanfor_bokforingen',
          definition: 'CREATE TRIGGER people_pekare_privat_utanfor_bokforingen BEFORE UPDATE ON crm.people FOR EACH ROW EXECUTE FUNCTION crm.uppdragspekare_utanfor_privat()',
        },
        {
          tgname: 'uppdrag_leverabel_handelse_bara_pekaren_nollas',
          definition: 'CREATE TRIGGER uppdrag_leverabel_handelse_bara_pekaren_nollas BEFORE UPDATE ON public.uppdrag_leverabel_handelse FOR EACH ROW EXECUTE FUNCTION uppdrag_handelse_bara_pekaren_nollas()',
        },
        {
          tgname: 'uppdrag_leverabel_handelse_pekare_privat_utanfor_bokforingen',
          definition: 'CREATE TRIGGER uppdrag_leverabel_handelse_pekare_privat_utanfor_bokforingen BEFORE INSERT ON public.uppdrag_leverabel_handelse FOR EACH ROW EXECUTE FUNCTION crm.uppdragspekare_utanfor_privat()',
        },
        {
          tgname: 'uppdrag_leverabel_handelse_vagrar_avslutat',
          definition: 'CREATE TRIGGER uppdrag_leverabel_handelse_vagrar_avslutat BEFORE INSERT OR DELETE ON public.uppdrag_leverabel_handelse FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat()',
        },
      ]);
      // Händelsetabellen förblir append-only för app: migrationen rör inga rättigheter.
      expect((await db.query(`SELECT has_table_privilege('app', 'uppdrag_leverabel_handelse', 'UPDATE') AS uppdatera,
        has_table_privilege('app', 'uppdrag_leverabel_handelse', 'DELETE') AS radera`)).rows)
        .toEqual([{ uppdatera: false, radera: false }]);
    });
  });

  it('M2 migrationskedjan igen ändrar ingenting och registrerar namnet en gång', async () => {
    expect((await migrate(process.env.DATABASE_ADMIN_URL!)).applied).toEqual([]);
    expect(await withAdmin(async (db) => (await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM schema_migrations WHERE name = 'uppdrag_personpekare'")).rows[0]!.n)).toBe(1);
  });

  it('M3 en rad bär aldrig både personpekare och styrgruppsmarkering, i avtalet eller i händelsen', async () => {
    const fore = await pekare(vart.id, a.contractId);
    const foreHandelser = await handelser(vart.id, a.contractId);
    expect(await forsok(`UPDATE contracts SET godkannare_person_id = $1, godkannare_ar_styrgruppen = true
      WHERE company_id = $2 AND id = $3`, [anna, vart.id, a.contractId]))
      .toMatchObject({ code: '23514', constraint: 'contracts_godkannare_pekare_ck' });
    const { sql, extra } = agarhandelseSql({ mottagare_person_id: anna, mottagare_ar_styrgruppen: true });
    expect(await forsok(sql, [vart.id, a.contractId, 'L1', vart.user.userId, ...extra]))
      .toMatchObject({ code: '23514', constraint: 'uppdrag_leverabel_handelse_mottagare_pekare_ck' });
    expect(await pekare(vart.id, a.contractId)).toEqual(fore);
    expect(await handelser(vart.id, a.contractId)).toEqual(foreHandelser);
  });

  it('M4 händelsetabellen släpper bara nollningen av pekaren, också för ägaren; app får varken UPDATE eller DELETE', async () => {
    const id = await agarhandelse(vart, a.contractId, 'L2', { mottagare_person_id: anna });
    const fore = await handelserad(id);
    expect(fore.mottagare_person_id).toBe(anna);

    for (const sats of [
      "UPDATE uppdrag_leverabel_handelse SET mottagare = 'Någon annan' WHERE id = $1",
      "UPDATE uppdrag_leverabel_handelse SET mottagare_person_id = NULL, mottagare = 'Någon annan' WHERE id = $1",
      'UPDATE uppdrag_leverabel_handelse SET mottagare_ar_styrgruppen = true WHERE id = $1',
    ]) {
      expect(await forsok(sats, [id]), sats).toMatchObject({ code: 'P0001', message: APPEND_ONLY });
      expect(await handelserad(id)).toEqual(fore);
    }

    // Den positiva kontrollen: bara pekaren nollas, och resten av raden är som förut.
    expect(await forsok('UPDATE uppdrag_leverabel_handelse SET mottagare_person_id = NULL WHERE id = $1', [id])).toBe('gick igenom');
    const efter = await handelserad(id);
    expect(efter.mottagare_person_id).toBeNull();
    expect({ ...efter, mottagare_person_id: anna }).toEqual(fore);

    // Som app, en egen transaktion per försök: ett avvisat försök aborterar den.
    await expect(withTenantTransaction(vart.user.userId, vart.id, (c) => c.query(
      'UPDATE uppdrag_leverabel_handelse SET mottagare_person_id = NULL WHERE id = $1', [id],
    ))).rejects.toThrow(/permission denied/);
    await expect(withTenantTransaction(vart.user.userId, vart.id, (c) => c.query(
      'DELETE FROM uppdrag_leverabel_handelse WHERE id = $1', [id],
    ))).rejects.toThrow(/permission denied/);
    expect(await handelserad(id)).toEqual(efter);
  });

  it('M5 bokföringsgränsen: ett uppdrag pekar aldrig på en privat person, och en utpekad person blir aldrig privat', async () => {
    // En relation utan kundkoppling, så att 0089:s regel inte fäller något först.
    const m5org = await relation(vart, 'Gränsrelationen Pekare');
    const fia = await person(vart, m5org, 'Fia Foretag', 'fia@grans.example');
    const pia = await person(vart, m5org, 'Pia Privat', undefined, 'privat');
    const m5bo = await person(vart, m5org, 'Bo Utan Roll', 'bo@grans.example');
    const dag = await person(vart, m5org, 'Dag Mottagare', 'dag@grans.example');
    const tor = await person(vart, m5org, 'Tor Utan Pekare', 'tor@grans.example');
    const m5 = await avtal(vart, 'Projekt Gränsen');
    await agarRoll(vart.id, fia, m5.contractId, 'approver');
    const sfar = async (id: string) => withAdmin(async (db) => (await db.query<{ sfar: string }>(
      'SELECT sfar FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, id])).rows[0]?.sfar);
    const gransfel = { code: 'P0001', message: 'ett uppdrag kan inte peka på en privat person' };
    const blirPrivat = { code: 'P0001', message: 'en person som ett uppdrag pekar på kan inte bli privat' };

    // (a) avtalet pekar inte på en privat person, varken som godkännare eller eskalering; Fia går igenom.
    expect(await forsok('UPDATE contracts SET godkannare_person_id = $1 WHERE company_id = $2 AND id = $3',
      [pia, vart.id, m5.contractId])).toMatchObject(gransfel);
    expect(await forsok('UPDATE contracts SET godkannare_eskalering_person_id = $1 WHERE company_id = $2 AND id = $3',
      [pia, vart.id, m5.contractId])).toMatchObject(gransfel);
    expect(await pekare(vart.id, m5.contractId)).toEqual(TOMMA_PEKARE);
    expect(await forsok('UPDATE contracts SET godkannare_person_id = $1 WHERE company_id = $2 AND id = $3',
      [fia, vart.id, m5.contractId])).toBe('gick igenom');

    // (b) händelsen pekar inte på en privat person.
    const foreHandelser = await handelser(vart.id, m5.contractId);
    const { sql, extra } = agarhandelseSql({ mottagare_person_id: pia });
    expect(await forsok(sql, [vart.id, m5.contractId, 'L1', vart.user.userId, ...extra])).toMatchObject(gransfel);
    expect(await handelser(vart.id, m5.contractId)).toEqual(foreHandelser);

    // (c) en person som avtalet pekar på blir inte privat, fast hon saknar roll.
    await agarPekare(vart.id, m5.contractId, { godkannare_eskalering_person_id: m5bo });
    expect(await forsok("UPDATE crm.people SET sfar = 'privat' WHERE company_id = $1 AND id = $2", [vart.id, m5bo]))
      .toMatchObject(blirPrivat);
    expect(await sfar(m5bo)).toBe('foretag');

    // (d) samma sak för en person som bara en händelse pekar på.
    await agarhandelse(vart, m5.contractId, 'L2', { mottagare_person_id: dag });
    expect(await forsok("UPDATE crm.people SET sfar = 'privat' WHERE company_id = $1 AND id = $2", [vart.id, dag]))
      .toMatchObject(blirPrivat);
    expect(await sfar(dag)).toBe('foretag');

    // (e) triggern utan kolumnlista fäller bara bytet: en annan ändring av en
    // utpekad person går igenom, och en person utan pekare och roll blir privat.
    expect(await forsok("UPDATE crm.people SET phone = '070-000 00 00' WHERE company_id = $1 AND id = $2", [vart.id, m5bo]))
      .toBe('gick igenom');
    expect(await forsok("UPDATE crm.people SET sfar = 'privat' WHERE company_id = $1 AND id = $2", [vart.id, tor]))
      .toBe('gick igenom');
    expect(await sfar(tor)).toBe('privat');
  });

  it('M6 ett avslutat uppdrag tar inte emot en ny pekare eller markering, men en nollning går igenom', async () => {
    const m6 = await avtal(vart, 'Projekt Avslutat Pekare');
    await agarPekare(vart.id, m6.contractId, { godkannare_eskalering_person_id: bo });
    await stang(vart.id, m6.projectId);
    const fore = await pekare(vart.id, m6.contractId);
    const avslutat = { code: 'P0001', message: expect.stringContaining('uppdraget är avslutat — avtalets godkännarpekare') };

    expect(await forsok('UPDATE contracts SET godkannare_person_id = $1 WHERE company_id = $2 AND id = $3',
      [anna, vart.id, m6.contractId])).toMatchObject(avslutat);
    expect(await forsok('UPDATE contracts SET godkannare_ar_styrgruppen = true WHERE company_id = $1 AND id = $2',
      [vart.id, m6.contractId])).toMatchObject(avslutat);
    expect(await pekare(vart.id, m6.contractId)).toEqual(fore);

    expect(await forsok('UPDATE contracts SET godkannare_eskalering_person_id = NULL WHERE company_id = $1 AND id = $2',
      [vart.id, m6.contractId])).toBe('gick igenom');
    expect(await pekare(vart.id, m6.contractId)).toEqual(TOMMA_PEKARE);
  });

  it('M7 en radering av en person i ett redan avslutat uppdrag går igenom och nollar avtalets och händelsens pekare', async () => {
    const m7org = await relation(vart, 'Raderingsrelationen Pekare');
    const ulf = await person(vart, m7org, 'Ulf Raderas', 'ulf@radering.example');
    const m7 = await avtal(vart, 'Projekt Radering Avslutat');
    await agarRoll(vart.id, ulf, m7.contractId, 'approver');
    await agarPekare(vart.id, m7.contractId, { godkannare_person_id: ulf });
    const handelseId = await agarhandelse(vart, m7.contractId, 'L1', { mottagare_person_id: ulf });
    await stang(vart.id, m7.projectId);

    expect(await forsok('DELETE FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, ulf])).toBe('gick igenom');
    expect(await pekare(vart.id, m7.contractId)).toEqual(TOMMA_PEKARE);
    expect((await handelser(vart.id, m7.contractId)).find((h) => h.id === handelseId))
      .toMatchObject({ mottagare: 'Styrgruppen', mottagare_person_id: null, mottagare_ar_styrgruppen: false });
    expect(await texter(vart.id, m7.contractId)).toEqual({ godkannare: 'Styrgruppen', godkannare_eskalering: 'Eva Larsson (VD)' });
    expect(await roller(vart.id, [ulf])).toEqual([]);
  });

  it('G1 GDPR-raderingen av en kund stänger projektet, nollar alla tre pekarna och tar rollerna; ett annat avtals pekare står kvar', async () => {
    const kund = await api.post(`/api/companies/${vart.id}/customers`)
      .set('Authorization', `Bearer ${vart.user.token}`).send({ name: 'Pekarkunden AB' });
    expect(kund.status, JSON.stringify(kund.body)).toBe(201);
    const kundId = kund.body.customer.id as string;
    const kundrelation = await relation(vart, 'Pekarkunden AB', { customer_id: kundId });
    const eva = await person(vart, kundrelation, 'Eva Larsson', 'eva@pekarkunden.example');
    const geir = await person(vart, kundrelation, 'Geir Alliance', 'geir@pekarkunden.example');
    const g1 = await avtal(vart, 'Projekt Pekarkunden', kundId);
    await agarRoll(vart.id, eva, g1.contractId, 'approver');
    await agarRoll(vart.id, geir, g1.contractId, 'steering_group');
    await agarPekare(vart.id, g1.contractId, { godkannare_person_id: eva, godkannare_eskalering_person_id: geir });
    const handelseId = await agarhandelse(vart, g1.contractId, 'L1', { mottagare_person_id: eva });

    // Ett annat avtal i en annan kunds projekt pekar på en tredje person.
    const annanKund = await api.post(`/api/companies/${vart.id}/customers`)
      .set('Authorization', `Bearer ${vart.user.token}`).send({ name: 'Kvarstående Kund AB' });
    expect(annanKund.status, JSON.stringify(annanKund.body)).toBe(201);
    const tredje = await person(vart, await relation(vart, 'Kvarstående Relation Pekare'), 'Tredje Person', 'tredje@kvar.example');
    const annat = await avtal(vart, 'Projekt Kvarstående', annanKund.body.customer.id as string);
    await agarPekare(vart.id, annat.contractId, { godkannare_person_id: tredje });

    const begaran = await act(vart.user.token, vart.id, 'anonymize_party', { party_type: 'customer', party_id: kundId });
    expect(begaran.status, JSON.stringify(begaran.body)).toBe(202);
    const godkant = await api.post(`/api/companies/${vart.id}/approvals/${begaran.body.approval.id}/approve`)
      .set('Authorization', `Bearer ${vart.user.token}`).send({});
    expect(godkant.status, JSON.stringify(godkant.body)).toBe(200);

    expect(await withAdmin(async (db) => (await db.query<{ status: string }>(
      'SELECT status FROM projects WHERE company_id = $1 AND id = $2', [vart.id, g1.projectId])).rows[0]!.status)).toBe('closed');
    expect(await pekare(vart.id, g1.contractId)).toEqual(TOMMA_PEKARE);
    expect((await handelser(vart.id, g1.contractId)).find((h) => h.id === handelseId))
      .toMatchObject({ mottagare: 'Styrgruppen', mottagare_person_id: null, mottagare_ar_styrgruppen: false });
    expect(await roller(vart.id, [eva, geir])).toEqual([]);
    expect(await texter(vart.id, g1.contractId)).toEqual({ godkannare: 'Styrgruppen', godkannare_eskalering: 'Eva Larsson (VD)' });
    expect(await pekare(vart.id, annat.contractId)).toEqual({ ...TOMMA_PEKARE, godkannare_person_id: tredje });
  });
});

describe('koppla_godkannare (9.2 K)', () => {
  let vart: Bolag;
  let granne: Bolag;
  let anna: string;
  let sven: string;
  let tea: string;
  let rolf: string;
  let ida: string;
  let lisa: string;
  let olle: string;
  let kA: Avtal;
  let kB: Avtal;
  let kC: Avtal;
  let kD: Avtal;
  let grannperson: string;
  let grannavtal: Avtal;
  // K4:s första verkliga utfall, som K8 prövar hjälparen mot.
  let k4forsta: Rollregelutfall | undefined;

  beforeAll(async () => {
    vart = await bolag('godk-k');
    granne = await bolag('godk-k-granne');
    const org = await relation(vart, 'Kopplingsrelationen AB');
    anna = await person(vart, org, 'Anna Koppling', 'anna@koppling.example');
    sven = await person(vart, org, 'Sven Koppling', 'sven@koppling.example');
    tea = await person(vart, org, 'Tea Koppling', 'tea@koppling.example');
    rolf = await person(vart, org, 'Rolf Referens', 'rolf@koppling.example');
    ida = await person(vart, org, 'Ida Intern', 'ida@koppling.example');
    lisa = await person(vart, org, 'Lisa Bada', 'lisa@koppling.example');
    olle = await person(vart, org, 'Olle Annat Avtal', 'olle@koppling.example');
    kA = await avtal(vart, 'Projekt K1');
    await roll(vart, anna, kA.contractId, 'approver');
    await roll(vart, sven, kA.contractId, 'steering_group');
    kB = await avtal(vart, 'Projekt K2');
    await roll(vart, anna, kB.contractId, 'approver');
    await roll(vart, sven, kB.contractId, 'steering_group');
    await roll(vart, tea, kB.contractId, 'steering_group');
    await roll(vart, olle, kB.contractId, 'approver');
    kC = await avtal(vart, 'Projekt K3');
    await roll(vart, anna, kC.contractId, 'approver');
    await roll(vart, sven, kC.contractId, 'steering_group');
    await roll(vart, lisa, kC.contractId, 'approver');
    await roll(vart, lisa, kC.contractId, 'steering_group');
    await roll(vart, rolf, kC.contractId, 'reference');
    await roll(vart, ida, kC.contractId, 'internal');
    kD = await avtal(vart, 'Projekt K4 utan styrgrupp');
    await roll(vart, anna, kD.contractId, 'approver');
    const grannorg = await relation(granne, 'Grannrelationen AB');
    grannperson = await person(granne, grannorg, 'Gunnar Granne', 'gunnar@granne.example');
    grannavtal = await avtal(granne, 'Projekt Grannen');
    await roll(granne, grannperson, grannavtal.contractId, 'approver');
  });

  it('K1 människan kopplar en godkännare med approver, med och utan eskalering: pekarna, svaret och auditraderna', async () => {
    const svar = await ok(vart, 'koppla_godkannare', { contract_id: kA.contractId, godkannare_person_id: anna });
    expect(svar).toEqual({
      contract_id: kA.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: null, godkannare_ar_styrgruppen: false,
    });
    expect(await pekare(vart.id, kA.contractId)).toEqual({ ...TOMMA_PEKARE, godkannare_person_id: anna });
    const rader = await withAdmin(async (db) => (await db.query<{ entity_type: string; entity_id: string; details: unknown }>(
      `SELECT entity_type, entity_id, details FROM audit_log
       WHERE company_id = $1 AND action = 'uppdrag.godkannare_kopplad' ORDER BY id`, [vart.id])).rows);
    expect(rader).toEqual([{
      entity_type: 'contract', entity_id: kA.contractId,
      details: {
        godkannare_person_id: anna, godkannare_eskalering_person_id: null, godkannare_ar_styrgruppen: false,
        fore: { godkannare_person_id: null, godkannare_eskalering_person_id: null, godkannare_ar_styrgruppen: false },
      },
    }]);
    const utford = await withAdmin(async (db) => (await db.query<{ details: { actor: string } }>(
      `SELECT details FROM audit_log WHERE company_id = $1 AND action = 'action.executed' AND entity_id = 'koppla_godkannare'`,
      [vart.id])).rows);
    expect(utford).toHaveLength(1);
    expect(utford[0]!.details.actor).toBe('human');

    const medEskalering = await ok(vart, 'koppla_godkannare', {
      contract_id: kA.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: sven,
    });
    expect(medEskalering).toEqual({
      contract_id: kA.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: sven, godkannare_ar_styrgruppen: false,
    });
    expect(await pekare(vart.id, kA.contractId)).toEqual({
      godkannare_person_id: anna, godkannare_eskalering_person_id: sven, godkannare_ar_styrgruppen: false,
    });
  });

  it('K2 styrgruppen som helhet, och tillbaka till en person: markeringen följer, och en utelämnad eskalering nollas', async () => {
    await ok(vart, 'koppla_godkannare', { contract_id: kB.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: sven });
    expect(await pekare(vart.id, kB.contractId)).toEqual({
      godkannare_person_id: anna, godkannare_eskalering_person_id: sven, godkannare_ar_styrgruppen: false,
    });

    const styrgruppen = await ok(vart, 'koppla_godkannare', { contract_id: kB.contractId, godkannare_ar_styrgruppen: true });
    expect(styrgruppen).toEqual({
      contract_id: kB.contractId, godkannare_person_id: null, godkannare_eskalering_person_id: null, godkannare_ar_styrgruppen: true,
    });
    expect(await pekare(vart.id, kB.contractId)).toEqual({ ...TOMMA_PEKARE, godkannare_ar_styrgruppen: true });

    await ok(vart, 'koppla_godkannare', { contract_id: kB.contractId, godkannare_person_id: anna });
    expect(await pekare(vart.id, kB.contractId)).toEqual({ ...TOMMA_PEKARE, godkannare_person_id: anna });
  });

  it('K3 eskaleringen godtar approver och steering_group, också en person med båda; reference fälls', async () => {
    await ok(vart, 'koppla_godkannare', { contract_id: kC.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: sven });
    expect(await pekare(vart.id, kC.contractId)).toEqual({
      godkannare_person_id: anna, godkannare_eskalering_person_id: sven, godkannare_ar_styrgruppen: false,
    });
    await ok(vart, 'koppla_godkannare', { contract_id: kC.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: lisa });
    await ok(vart, 'koppla_godkannare', { contract_id: kC.contractId, godkannare_person_id: lisa, godkannare_eskalering_person_id: sven });
    expect(await pekare(vart.id, kC.contractId)).toEqual({
      godkannare_person_id: lisa, godkannare_eskalering_person_id: sven, godkannare_ar_styrgruppen: false,
    });
    const rolfSomEskalering = await rollregelforsok(vart, kC.contractId, { godkannare_person_id: anna, godkannare_eskalering_person_id: rolf });
    expect(rolfSomEskalering).toMatchObject({ status: 400, error: 'rollregeln', regel: 'eskalering_saknar_roll' });
    expect(rolfSomEskalering.efter).toEqual(rolfSomEskalering.fore);
  });

  it('K4 rollregeln: varje brott ger 400 rollregeln med sin regel och sin text, och fyra mått står still', async () => {
    const forsok = [
      { avtal: kC, indata: { godkannare_person_id: rolf }, regel: 'godkannare_saknar_roll' },
      { avtal: kD, indata: { godkannare_ar_styrgruppen: true }, regel: 'styrgruppen_saknas' },
      { avtal: kC, indata: { godkannare_person_id: anna, godkannare_eskalering_person_id: ida }, regel: 'eskalering_saknar_roll' },
      // Olle har approver i K2:s avtal men ingen roll i det här.
      { avtal: kC, indata: { godkannare_person_id: olle }, regel: 'godkannare_saknar_roll' },
    ];
    for (const [i, f] of forsok.entries()) {
      const utfall = await rollregelforsok(vart, f.avtal.contractId, f.indata);
      if (i === 0) k4forsta = utfall;
      expect(utfall, JSON.stringify(f)).toMatchObject({ status: 400, error: 'rollregeln', regel: f.regel });
      expect(utfall.efter, JSON.stringify(f)).toEqual(utfall.fore);
      expect(await rollregelfel(vart, f.avtal.contractId, f.indata), JSON.stringify(f)).toEqual({
        code: 'rollregeln', message: ROLLREGELTEXT[f.regel], details: { regel: f.regel },
      });
      expect(await matt(vart.id, f.avtal.contractId)).toEqual(utfall.fore);
    }
  });

  it('K5 schemat avvisar båda formerna, ingen form, falsk markering, extra nyckel och fel id med 400 utan skrivning', async () => {
    const fore = await matt(vart.id, kA.contractId);
    for (const indata of [
      { contract_id: kA.contractId, godkannare_person_id: anna, godkannare_ar_styrgruppen: true },
      { contract_id: kA.contractId },
      { contract_id: kA.contractId, godkannare_ar_styrgruppen: false },
      { contract_id: kA.contractId, godkannare_person_id: anna, company_id: vart.id },
      { contract_id: kA.contractId, godkannare_person_id: 'x' },
    ]) {
      const svar = await act(vart.user.token, vart.id, 'koppla_godkannare', indata);
      expect(svar.status, JSON.stringify([indata, svar.body])).toBe(400);
      expect(svar.body.error).toBe('validation_error');
    }
    expect(await matt(vart.id, kA.contractId)).toEqual(fore);
  });

  it('K6 ett agent-token avvisas med 403 human_required, och fyra mått står still', async () => {
    const fore = await matt(vart.id, kA.contractId);
    const svar = await act(vart.agent, vart.id, 'koppla_godkannare', { contract_id: kA.contractId, godkannare_person_id: anna });
    expect(svar.status, JSON.stringify(svar.body)).toBe(403);
    expect(svar.body.error).toBe('human_required');
    expect(await matt(vart.id, kA.contractId)).toEqual(fore);
  });

  it('K7 ett annat bolags person eller avtal ger 404, och grannen når inte pekarna rakt mot tabellen som app', async () => {
    const k7 = await avtal(vart, 'Projekt K7');
    await roll(vart, anna, k7.contractId, 'approver');
    await ok(vart, 'koppla_godkannare', { contract_id: k7.contractId, godkannare_person_id: anna });
    const vartFore = await matt(vart.id, k7.contractId);
    const grannFore = await matt(granne.id, grannavtal.contractId);

    for (const [token, bolagsId, indata] of [
      [vart.user.token, vart.id, { contract_id: k7.contractId, godkannare_person_id: grannperson }],
      [vart.user.token, vart.id, { contract_id: grannavtal.contractId, godkannare_person_id: anna }],
      [granne.user.token, vart.id, { contract_id: k7.contractId, godkannare_person_id: anna }],
    ] as const) {
      const svar = await act(token, bolagsId, 'koppla_godkannare', indata);
      expect(svar.status, JSON.stringify([indata, svar.body])).toBe(404);
    }

    const rakt = await withTenantTransaction(granne.user.userId, granne.id, async (c) => ({
      uppdaterade: (await c.query(
        'UPDATE contracts SET godkannare_person_id = NULL, godkannare_ar_styrgruppen = false WHERE id = $1', [k7.contractId])).rowCount,
      lasta: (await c.query(
        'SELECT godkannare_person_id, godkannare_ar_styrgruppen FROM contracts WHERE id = $1', [k7.contractId])).rows,
    }));
    expect(rakt).toEqual({ uppdaterade: 0, lasta: [] });
    expect(await matt(vart.id, k7.contractId)).toEqual(vartFore);
    expect(await matt(granne.id, grannavtal.contractId)).toEqual(grannFore);
    expect(vartFore.pekare).toEqual({ ...TOMMA_PEKARE, godkannare_person_id: anna });
  });

  it('K8 negativ kontroll: ett planterat godtagande av en person utan roll fälls', () => {
    expect(k4forsta, 'K4 har inget utfall').toBeDefined();
    const verkligt = k4forsta!;
    expect(rollregelbrister(verkligt)).toEqual([]);
    const planterat: Rollregelutfall = {
      status: 200, error: undefined, regel: undefined, fore: verkligt.fore,
      efter: { ...verkligt.fore, pekare: { ...verkligt.fore.pekare, godkannare_person_id: rolf } },
    };
    const brister = rollregelbrister(planterat);
    expect(brister.some((b) => b.includes('status')), JSON.stringify(brister)).toBe(true);
    expect(brister.some((b) => b.includes('felkoden')), JSON.stringify(brister)).toBe(true);
    expect(brister.some((b) => b.includes('pekare')), JSON.stringify(brister)).toBe(true);
  });

  it('K9 ett avslutat uppdrag ger 409 rule_violation för varje skrivning av pekarna, också en ren nollning, och ingenting skrivs', async () => {
    const k9 = await avtal(vart, 'Projekt K9 avslutat');
    await roll(vart, anna, k9.contractId, 'approver');
    // Ett avtal vars pekare kopplades medan uppdraget var öppet. Databasen släpper
    // en nollning i ett avslutat uppdrag för personraderingens skull (M6, M7);
    // tjänsten gör det aldrig.
    const k9b = await avtal(vart, 'Projekt K9 avslutat med pekare');
    await roll(vart, anna, k9b.contractId, 'approver');
    await roll(vart, sven, k9b.contractId, 'steering_group');
    await roll(vart, tea, k9b.contractId, 'steering_group');
    await ok(vart, 'koppla_godkannare', { contract_id: k9b.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: sven });
    await stang(vart.id, k9.projectId);
    await stang(vart.id, k9b.projectId);

    for (const [a, indata] of [
      [k9, { godkannare_person_id: anna }],
      // Samma godkännare och utelämnad eskalering: bara eskaleringen hade nollats.
      [k9b, { godkannare_person_id: anna }],
      [k9b, { godkannare_person_id: anna, godkannare_eskalering_person_id: sven }],
      [k9b, { godkannare_person_id: anna, godkannare_eskalering_person_id: tea }],
      [k9b, { godkannare_ar_styrgruppen: true }],
    ] as const) {
      const fore = await matt(vart.id, a.contractId);
      const svar = await act(vart.user.token, vart.id, 'koppla_godkannare', { contract_id: a.contractId, ...indata });
      expect(svar.status, JSON.stringify([indata, svar.body])).toBe(409);
      expect(svar.body.error, JSON.stringify(indata)).toBe('rule_violation');
      expect(await matt(vart.id, a.contractId), JSON.stringify(indata)).toEqual(fore);
    }

    // Importens nollning, tjänstens andra skrivväg till pekarna, har samma spärr.
    const fore = await matt(vart.id, k9b.contractId);
    expect(fore.pekare).toEqual({ godkannare_person_id: anna, godkannare_eskalering_person_id: sven, godkannare_ar_styrgruppen: false });
    const nollning = await withTenantTransaction(vart.user.userId, vart.id,
      (c) => nollstallGodkannarpekare(c, vart.id, vart.user.userId, k9b.contractId))
      .then(() => 'gick igenom', (err: { status?: number; code?: string }) => ({ status: err.status, code: err.code }));
    expect(nollning).toEqual({ status: 409, code: 'rule_violation' });
    expect(await matt(vart.id, k9b.contractId)).toEqual(fore);
  });

  it('K10 id med versaler: personerna och avtalet känns igen, och svaret, pekarna och auditraden bär databasens form', async () => {
    const k10 = await avtal(vart, 'Projekt K10 versaler');
    await roll(vart, anna, k10.contractId, 'approver');
    await roll(vart, sven, k10.contractId, 'steering_group');
    const STOR = (id: string) => id.toUpperCase();
    expect(STOR(anna)).not.toBe(anna);

    const forsok = [
      { indata: { contract_id: k10.contractId, godkannare_person_id: STOR(anna) },
        pekare: { ...TOMMA_PEKARE, godkannare_person_id: anna } },
      { indata: { contract_id: k10.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: STOR(sven) },
        pekare: { godkannare_person_id: anna, godkannare_eskalering_person_id: sven, godkannare_ar_styrgruppen: false } },
      { indata: { contract_id: STOR(k10.contractId), godkannare_ar_styrgruppen: true },
        pekare: { ...TOMMA_PEKARE, godkannare_ar_styrgruppen: true } },
      { indata: { contract_id: STOR(k10.contractId), godkannare_person_id: STOR(anna), godkannare_eskalering_person_id: STOR(sven) },
        pekare: { godkannare_person_id: anna, godkannare_eskalering_person_id: sven, godkannare_ar_styrgruppen: false } },
    ];
    for (const f of forsok) {
      const svar = await ok(vart, 'koppla_godkannare', f.indata);
      expect(svar, JSON.stringify(f.indata)).toEqual({ contract_id: k10.contractId, ...f.pekare });
      expect(await pekare(vart.id, k10.contractId), JSON.stringify(f.indata)).toEqual(f.pekare);
    }
    // Auditraderna: avtalets id och varje person-id i databasens form, i anropens ordning.
    const rader = await withAdmin(async (db) => (await db.query<{ entity_id: string; details: { fore: Pekare } & Pekare }>(
      `SELECT entity_id, details FROM audit_log
       WHERE company_id = $1 AND action = 'uppdrag.godkannare_kopplad' AND lower(entity_id) = $2 ORDER BY id`,
      [vart.id, k10.contractId])).rows);
    expect(rader.map((r) => r.entity_id)).toEqual(forsok.map(() => k10.contractId));
    expect(rader.map(({ details: { fore: _f, ...nya } }) => nya)).toEqual(forsok.map((f) => f.pekare));
    expect(rader.map((r) => r.details.fore)).toEqual([TOMMA_PEKARE, ...forsok.slice(0, -1).map((f) => f.pekare)]);
    // Läsningen med versaler ger samma svar som med databasens form.
    const lasning = await ok(vart, 'las_leverabelregister', { contract_id: STOR(k10.contractId) }) as unknown as Array<Record<string, any>>;
    expect(lasning.length).toBeGreaterThan(0);
    expect(lasning[0]!.godkannare).toMatchObject({ kopplad: true, form: 'person', personer: [{ person_id: anna, roll: 'approver' }] });

    // Formen öppnar aldrig rollregeln: Rolf utan roll i uppdraget fälls också med versaler.
    const fore = await matt(vart.id, k10.contractId);
    for (const indata of [{ godkannare_person_id: STOR(rolf) }, { godkannare_person_id: anna, godkannare_eskalering_person_id: STOR(rolf) }]) {
      const svar = await act(vart.user.token, vart.id, 'koppla_godkannare', { contract_id: k10.contractId, ...indata });
      expect(svar.status, JSON.stringify([indata, svar.body])).toBe(400);
      expect(svar.body.error).toBe('rollregeln');
    }
    expect(await matt(vart.id, k10.contractId)).toEqual(fore);
  });

  it('K11 samtidigt: ett avslut som pågår väntas ut, och kopplingen fälls mot läget efter, också en ren nollning', async () => {
    // Ett avslut i gång, i uppdragAvslut:s form: avtalets rad skriven och
    // projektet stängt, ännu inte incheckat. Kopplingen väntar och fälls sedan,
    // också när den bara hade nollat eskaleringen.
    const a = await avtal(vart, 'Projekt K11 avslut');
    await roll(vart, anna, a.contractId, 'approver');
    await roll(vart, sven, a.contractId, 'steering_group');
    await ok(vart, 'koppla_godkannare', { contract_id: a.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: sven });
    const fore = await matt(vart.id, a.contractId);
    const avslut = await oppen();
    await avslut.db.query("UPDATE contracts SET avslutat_med_oppna = '{}' WHERE company_id = $1 AND id = $2", [vart.id, a.contractId]);
    await avslut.db.query("UPDATE projects SET status = 'closed' WHERE company_id = $1 AND id = $2", [vart.id, a.projectId]);
    const { svar, vantade } = await medanOppen(avslut,
      () => act(vart.user.token, vart.id, 'koppla_godkannare', { contract_id: a.contractId, godkannare_person_id: anna }));
    expect(svar.status, JSON.stringify(svar.body)).toBe(409);
    expect(svar.body.error).toBe('rule_violation');
    expect(vantade, 'kopplingen ska vänta på avslutets lås på avtalet').toBe(true);
    expect(await matt(vart.id, a.contractId)).toEqual(fore);
  });
});

describe('importen och pekarna (9.2 I)', () => {
  let vart: Bolag;
  let anna: string;
  let sven: string;
  let tea: string;
  const auth = () => ({ Authorization: `Bearer ${vart.user.token}` });
  const nollstallda = async (contractId: string) => withAdmin(async (db) => (await db.query<{ details: unknown }>(
    `SELECT details FROM audit_log WHERE company_id = $1 AND action = 'uppdrag.godkannare_nollstalld'
       AND entity_type = 'contract' AND entity_id = $2 ORDER BY id`, [vart.id, contractId])).rows);

  beforeAll(async () => {
    vart = await bolag('godk-i');
    const org = await relation(vart, 'Importrelationen AB');
    anna = await person(vart, org, 'Anna Import', 'anna@import.example');
    sven = await person(vart, org, 'Sven Import', 'sven@import.example');
    tea = await person(vart, org, 'Tea Import', 'tea@import.example');
  });

  it('I1 importen skriver bara texten: en ny form behåller pekarna, en ny godkännartext nollar dem i samma transaktion', async () => {
    const i1 = await avtal(vart, 'Projekt Import I1');
    await roll(vart, anna, i1.contractId, 'approver');
    await roll(vart, sven, i1.contractId, 'steering_group');
    await ok(vart, 'koppla_godkannare', { contract_id: i1.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: sven });
    const kopplade: Pekare = { godkannare_person_id: anna, godkannare_eskalering_person_id: sven, godkannare_ar_styrgruppen: false };

    // (a) importens schema har inga pekarfält.
    const medPekare = await act(vart.user.token, vart.id, 'importera_leveranskontrakt', {
      contract_id: i1.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001, godkannare_person_id: anna,
    });
    expect(medPekare.status, JSON.stringify(medPekare.body)).toBe(400);
    expect(medPekare.body.error).toBe('validation_error');
    expect(await pekare(vart.id, i1.contractId)).toEqual(kopplade);

    // (b) samma godkännar- och eskaleringstext, ny godkännandeform: pekarna står kvar.
    await importeraOchGodkann(vart.id, auth(), {
      contract_id: i1.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001,
      manifest: { kalla: 'projekt.yaml', godkannare: 'Styrgruppen', godkannare_eskalering: 'Eva Larsson (VD)',
        godkannandeform: 'Mejl från styrgruppens ordförande räcker' },
    });
    expect(await withAdmin(async (db) => (await db.query(
      'SELECT godkannandeform, godkannare_kalla FROM contracts WHERE company_id = $1 AND id = $2', [vart.id, i1.contractId])).rows[0]))
      .toEqual({ godkannandeform: 'Mejl från styrgruppens ordförande räcker', godkannare_kalla: 'projekt.yaml' });
    expect(await pekare(vart.id, i1.contractId)).toEqual(kopplade);
    expect(await nollstallda(i1.contractId)).toEqual([]);

    // (c) en ny godkännartext: pekarna och markeringen nollas, och auditraden bär de gamla värdena.
    await importeraOchGodkann(vart.id, auth(), {
      contract_id: i1.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001,
      manifest: { kalla: 'projekt.yaml', godkannare: 'Styrgruppen NVR', godkannare_eskalering: 'Eva Larsson (VD)',
        godkannandeform: 'Mejl från styrgruppens ordförande räcker' },
    });
    expect(await texter(vart.id, i1.contractId)).toEqual({ godkannare: 'Styrgruppen NVR', godkannare_eskalering: 'Eva Larsson (VD)' });
    expect(await pekare(vart.id, i1.contractId)).toEqual(TOMMA_PEKARE);
    expect(await nollstallda(i1.contractId)).toEqual([{ details: { fore: kopplade } }]);
  });

  it('I2 en ändrad eskaleringstext nollar styrgruppsmarkeringen', async () => {
    const i2 = await avtal(vart, 'Projekt Import I2');
    await roll(vart, sven, i2.contractId, 'steering_group');
    await roll(vart, tea, i2.contractId, 'steering_group');
    await ok(vart, 'koppla_godkannare', { contract_id: i2.contractId, godkannare_ar_styrgruppen: true });
    expect(await pekare(vart.id, i2.contractId)).toEqual({ ...TOMMA_PEKARE, godkannare_ar_styrgruppen: true });

    await importeraOchGodkann(vart.id, auth(), {
      contract_id: i2.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001,
      manifest: { kalla: 'projekt.yaml', godkannare: 'Styrgruppen', godkannare_eskalering: 'Eva Larsson',
        godkannandeform: PARTER.godkannandeform },
    });
    expect(await texter(vart.id, i2.contractId)).toEqual({ godkannare: 'Styrgruppen', godkannare_eskalering: 'Eva Larsson' });
    expect(await pekare(vart.id, i2.contractId)).toEqual(TOMMA_PEKARE);
    expect(await nollstallda(i2.contractId)).toEqual([{ details: { fore: { ...TOMMA_PEKARE, godkannare_ar_styrgruppen: true } } }]);
  });

  it('I3 samtidigt: steg g jämför med avtalets lagrade parter under låset, så en text som ändrats sedan importen lästes nollar pekarna', async () => {
    const kopplad: Pekare = { ...TOMMA_PEKARE, godkannare_person_id: anna };
    for (const f of [
      { namn: 'godkännartexten', kolumn: 'godkannare', varde: 'Styrgruppen B', nollas: true },
      { namn: 'eskaleringstexten', kolumn: 'godkannare_eskalering', varde: 'Eva Larsson', nollas: true },
      // Positiv kontroll: bara formen ändrades, och texterna står kvar som Anna kopplades mot.
      { namn: 'formen', kolumn: 'godkannandeform', varde: 'Mejl från B räcker', nollas: false },
    ] as const) {
      const a = await avtal(vart, `Projekt Import I3 ${f.namn}`);
      await roll(vart, anna, a.contractId, 'approver');
      // Import A köas med avtalets nuvarande texter och en egen form.
      const forslag = await act(vart.user.token, vart.id, 'importera_leveranskontrakt', {
        contract_id: a.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001,
        manifest: { kalla: 'projekt.yaml', godkannare: PARTER.godkannare, godkannare_eskalering: PARTER.godkannare_eskalering,
          godkannandeform: 'Mejl från A räcker' },
      });
      expect(forslag.status, JSON.stringify(forslag.body)).toBe(200);
      // B: en annan import har skrivit sin text och David har kopplat Anna mot
      // den, ännu inte incheckat. A:s godkännande läser avtalet före B:s incheckning.
      const b = await oppen();
      await b.db.query(`UPDATE contracts SET ${f.kolumn} = $1, godkannare_person_id = $2 WHERE company_id = $3 AND id = $4`,
        [f.varde, anna, vart.id, a.contractId]);
      const { svar, vantade } = await medanOppen(b, () => api.post(
        `/api/companies/${vart.id}/approvals/${forslag.body.result.approval_id}/approve`).set(auth()).send({}) as unknown as Promise<Svar>);
      expect(svar.status, JSON.stringify([f.namn, svar.body])).toBe(200);
      expect(svar.body.approval.status, f.namn).toBe('executed');
      expect(vantade, `${f.namn}: A ska vänta på B:s lås`).toBe(true);
      expect(await texter(vart.id, a.contractId), f.namn)
        .toEqual({ godkannare: PARTER.godkannare, godkannare_eskalering: PARTER.godkannare_eskalering });
      expect(await pekare(vart.id, a.contractId), f.namn).toEqual(f.nollas ? TOMMA_PEKARE : kopplad);
      expect(await nollstallda(a.contractId), f.namn).toEqual(f.nollas ? [{ details: { fore: kopplad } }] : []);
    }
  });
});

describe('överlämningen bär pekaren (9.2 H)', () => {
  let vart: Bolag;
  let org: string;
  let anna: string;
  let sven: string;
  let tea: string;
  const mejl = (kod: string) => ({ sort: 'mejl', extern_id: `<overlamning-${kod}@nvr.se>`, extern_kalla: 'gmail:locollabs' });
  const paborja = (a: Avtal, kod: string) => ok(vart, 'paborja_leverabel', { contract_id: a.contractId, leverabel_kod: kod });
  const overlamna = (a: Avtal, kod: string, tillagg: Record<string, unknown> = {}) => ok(vart, 'bekrafta_statusbyte', {
    contract_id: a.contractId, leverabel_kod: kod, utfall: 'bekraftad', handling: mejl(kod), ...tillagg,
  });
  const senaste = async (a: Avtal, kod: string) => (await handelser(vart.id, a.contractId)).filter((h) => h.kod === kod).at(-1);
  const status = async (a: Avtal, kod: string) => withAdmin(async (db) => (await db.query<{ status: string }>(
    'SELECT status FROM uppdrag_leverabel WHERE company_id = $1 AND contract_id = $2 AND kod = $3',
    [vart.id, a.contractId, kod])).rows[0]?.status);

  beforeAll(async () => {
    vart = await bolag('godk-h');
    org = await relation(vart, 'Överlämningsrelationen AB');
    anna = await person(vart, org, 'Anna Överlämning', 'anna@overlamning.example');
    sven = await person(vart, org, 'Sven Överlämning', 'sven@overlamning.example');
    tea = await person(vart, org, 'Tea Överlämning', 'tea@overlamning.example');
  });

  it('H1 bekrafta_statusbyte kopierar avtalets personpekare bara när mottagaren är avtalets godkännare; utan pekare stoppas inget', async () => {
    const aA = await avtal(vart, 'Projekt H1 A');
    await roll(vart, anna, aA.contractId, 'approver');
    await ok(vart, 'koppla_godkannare', { contract_id: aA.contractId, godkannare_person_id: anna });
    const aB = await avtal(vart, 'Projekt H1 B');

    // (a) avtalets godkännartext som mottagare: pekaren följer med.
    await paborja(aA, 'L1');
    await overlamna(aA, 'L1');
    expect(await senaste(aA, 'L1')).toMatchObject({
      till: 'levererad', mottagare: 'Styrgruppen', mottagare_person_id: anna, mottagare_ar_styrgruppen: false,
    });

    // (b) en annan mottagare än avtalets godkännare: texten skrivs, pekaren blir tom.
    await paborja(aA, 'L2');
    await overlamna(aA, 'L2', { mottagare: 'Någon annan' });
    expect(await senaste(aA, 'L2')).toMatchObject({
      till: 'levererad', mottagare: 'Någon annan', mottagare_person_id: null, mottagare_ar_styrgruppen: false,
    });

    // (c) en retur har ingen mottagare och ingen pekare.
    await paborja(aA, 'L3');
    await ok(vart, 'bekrafta_statusbyte', { contract_id: aA.contractId, leverabel_kod: 'L3', utfall: 'retur' });
    expect(await senaste(aA, 'L3')).toMatchObject({
      till: 'avvisad', mottagare: null, mottagare_person_id: null, mottagare_ar_styrgruppen: false,
    });

    // (d) ett avtal utan pekare: överlämningen går igenom med texten och tom pekare.
    await paborja(aB, 'L1');
    await overlamna(aB, 'L1');
    expect(await status(aB, 'L1')).toBe('levererad');
    expect(await senaste(aB, 'L1')).toMatchObject({
      till: 'levererad', mottagare: 'Styrgruppen', mottagare_person_id: null, mottagare_ar_styrgruppen: false,
    });
  });

  it('H2 godkann_leverabel i ett avtal kopplat till styrgruppen ger styrgruppsmarkeringen och ingen personpekare', async () => {
    const aC = await avtal(vart, 'Projekt H2 C');
    await roll(vart, sven, aC.contractId, 'steering_group');
    await roll(vart, tea, aC.contractId, 'steering_group');
    await ok(vart, 'koppla_godkannare', { contract_id: aC.contractId, godkannare_ar_styrgruppen: true });
    await paborja(aC, 'L1');
    await overlamna(aC, 'L1');
    await ok(vart, 'godkann_leverabel', { contract_id: aC.contractId, leverabel_kod: 'L1', kanal: 'mejl' });
    expect(await status(aC, 'L1')).toBe('godkand');
    expect(await senaste(aC, 'L1')).toMatchObject({
      till: 'godkand', mottagare: 'Styrgruppen', mottagare_person_id: null, mottagare_ar_styrgruppen: true,
    });
  });

  it('H3 rutinvägen kopierar avtalets personpekare till den systemregistrerade överlämningen', async () => {
    const aD = await avtal(vart, 'Projekt H3 D');
    await roll(vart, anna, aD.contractId, 'approver');
    await ok(vart, 'koppla_godkannare', { contract_id: aD.contractId, godkannare_person_id: anna });
    // En frisk indikator, som 14.1-A1: rutinregeln kräver en läst tröskelindikator utan larm.
    await withTenantTransaction(vart.user.userId, vart.id, (c) => upsertSvepvarden(c, vart.id, aD.contractId, [{
      nyckel: 'troskellarm', kalla: 'redovisning',
      varde: { trosklar: { procent: 5, golv_ore: 0, golv_timmar: 0, dagar: 5 }, larm: [], utan_egen_ram: [] },
    }]));
    await paborja(aD, 'L1');
    const svar = await act(vart.agent, vart.id, 'registrera_rutinstatus', {
      contract_id: aD.contractId, leverabel_kod: 'L1',
      kallhandelse: { typ: 'transmittal', handling: mejl('L1'), handelse_datum: '2026-09-12' },
    });
    expect(svar.status, JSON.stringify(svar.body)).toBe(200);
    expect(svar.body.result).toMatchObject({ utfall: 'registrerad', status: 'levererad' });
    expect(await senaste(aD, 'L1')).toMatchObject({
      till: 'levererad', registrerad_av: 'system', mottagare: 'Styrgruppen', mottagare_person_id: anna, mottagare_ar_styrgruppen: false,
    });
  });

  it('H4 samtidigt: en person som raderas medan överlämningen skrivs ger händelsen tom pekare, och varken överlämningen eller raderingen stoppas', async () => {
    interface Vag { namn: string; handling: boolean; till: string; forbered: (a: Avtal) => Promise<void>; anrop: (a: Avtal) => Promise<Svar> }
    const vagar: Vag[] = [
      { namn: 'bekrafta_statusbyte', handling: true, till: 'levererad',
        forbered: async (a) => { await paborja(a, 'L1'); },
        anrop: (a) => act(vart.user.token, vart.id, 'bekrafta_statusbyte',
          { contract_id: a.contractId, leverabel_kod: 'L1', utfall: 'bekraftad', handling: mejl('L1') }) },
      { namn: 'godkann_leverabel', handling: false, till: 'godkand',
        forbered: async (a) => { await paborja(a, 'L1'); await overlamna(a, 'L1'); },
        anrop: (a) => act(vart.user.token, vart.id, 'godkann_leverabel', { contract_id: a.contractId, leverabel_kod: 'L1', kanal: 'mejl' }) },
      { namn: 'registrera_rutinstatus', handling: true, till: 'levererad',
        forbered: async (a) => {
          await withTenantTransaction(vart.user.userId, vart.id, (c) => upsertSvepvarden(c, vart.id, a.contractId, [{
            nyckel: 'troskellarm', kalla: 'redovisning',
            varde: { trosklar: { procent: 5, golv_ore: 0, golv_timmar: 0, dagar: 5 }, larm: [], utan_egen_ram: [] },
          }]));
          await paborja(a, 'L1');
        },
        anrop: (a) => act(vart.agent, vart.id, 'registrera_rutinstatus', {
          contract_id: a.contractId, leverabel_kod: 'L1',
          kallhandelse: { typ: 'transmittal', handling: mejl('L1'), handelse_datum: '2026-09-12' },
        }) },
    ];
    /** Ett eget avtal vars godkännare är en egen person, kopplad, med leverabeln redo för vägen. */
    const uppstallning = async (vag: Vag, fall: string): Promise<{ a: Avtal; hedda: string }> => {
      const hedda = await person(vart, org, `Hedda ${vag.namn} ${fall}`, `hedda.${fall}.${vag.namn}@overlamning.example`);
      const a = await avtal(vart, `Projekt H4${fall} ${vag.namn}`);
      await roll(vart, hedda, a.contractId, 'approver');
      await ok(vart, 'koppla_godkannare', { contract_id: a.contractId, godkannare_person_id: hedda });
      await vag.forbered(a);
      return { a, hedda };
    };
    const granska = async (vag: Vag, fall: string, a: Avtal, hedda: string, svar: Svar): Promise<void> => {
      const etikett = `${vag.namn} (${fall})`;
      expect(svar.status, `${etikett}: ${JSON.stringify(svar.body)}`).toBe(200);
      expect(await status(a, 'L1'), etikett).toBe(vag.till);
      expect(await senaste(a, 'L1'), etikett).toMatchObject({
        till: vag.till, mottagare: 'Styrgruppen', mottagare_person_id: null, mottagare_ar_styrgruppen: false,
      });
      expect(await pekare(vart.id, a.contractId), etikett).toEqual(TOMMA_PEKARE);
      expect(await withAdmin(async (db) => (await db.query(
        'SELECT id FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, hedda])).rows), etikett).toEqual([]);
    };
    const radera = (db: pg.Client, hedda: string) =>
      db.query('DELETE FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, hedda]);

    for (const vag of vagar) {
      // (a) Raderingen först: den håller personen och avtalets rad när överlämningen kommer.
      {
        const { a, hedda } = await uppstallning(vag, 'a');
        const radering = await oppen();
        await radera(radering.db, hedda);
        const { svar } = await medanOppen(radering, () => vag.anrop(a));
        await granska(vag, 'a', a, hedda, svar);
      }
      // (b) Överlämningen först: den håller avtalets rad när raderingen kommer, och
      // raderingen väntar på den raden (nyckelns ON DELETE SET NULL). En handling med
      // samma nyckel, inlagd men inte incheckad, håller överlämningen kvar efter
      // avtalslåset (uppdrag_referens_uk) tills provet släpper den.
      if (vag.handling) {
        const { a, hedda } = await uppstallning(vag, 'b');
        const handling = await oppen();
        await handling.db.query(
          `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla)
           VALUES ($1, $2, 'mejl', 'overlamning-L1@nvr.se', 'rfc822#message-id', 'gmail:locollabs')`, [vart.id, a.contractId]);
        const radering = await oppen();
        let klar = false;
        let raderingsfel: unknown = null;
        try {
          const pagaende = Promise.resolve(vag.anrop(a)).finally(() => { klar = true; });
          expect(await lasvantan({ utom: [handling.pid, radering.pid] }, () => klar), `${vag.namn}: överlämningen ska vänta på handlingen`)
            .toBe(true);
          const raderad = radera(radering.db, hedda).then(() => undefined, (err: unknown) => { raderingsfel = err; });
          expect(await lasvantan({ pid: radering.pid }, () => false), `${vag.namn}: raderingen ska vänta på avtalets rad`).toBe(true);
          await handling.avsluta('ROLLBACK');
          const svar = await pagaende;
          await raderad;
          await radering.avsluta('COMMIT');
          expect(raderingsfel, `${vag.namn}: raderingen`).toBeNull();
          await granska(vag, 'b', a, hedda, svar);
        } finally {
          await handling.avsluta('ROLLBACK');
          await radering.avsluta('ROLLBACK');
        }
      }
    }
  });
});

describe('vem godkänner leverabeln (9.2 R)', () => {
  let vart: Bolag;
  let anna: string;
  let sven: string;
  let tea: string;
  /** Registrets rader genom åtgärden, som Hermes läser dem. */
  const register = async (a: Avtal): Promise<Array<Record<string, any>>> => {
    const rader = await ok(vart, 'las_leverabelregister', { contract_id: a.contractId }) as unknown as Array<Record<string, any>>;
    expect(rader.length, 'registret är tomt').toBeGreaterThan(0);
    return rader;
  };

  beforeAll(async () => {
    vart = await bolag('godk-r');
    const org = await relation(vart, 'Kunden AB');
    anna = await person(vart, org, 'Anna Ek', 'anna@kund.se');
    sven = await person(vart, org, 'Sven Berg', 'sven@kund.se');
    tea = await person(vart, org, 'Tea Ström', 'tea@kund.se');
  });

  it('R1 en kopplad person med eskalering: namn, roll och e-post ur pekarna, eskaleringen märkt sista ordet, ingen text', async () => {
    const r1 = await avtal(vart, 'Projekt R1');
    await roll(vart, anna, r1.contractId, 'approver');
    await roll(vart, sven, r1.contractId, 'steering_group');
    await ok(vart, 'koppla_godkannare', { contract_id: r1.contractId, godkannare_person_id: anna, godkannare_eskalering_person_id: sven });
    for (const rad of await register(r1)) {
      expect(rad.godkannare, rad.kod).toEqual({
        kopplad: true, form: 'person',
        personer: [{ person_id: anna, namn: 'Anna Ek', roll: 'approver', epost: 'anna@kund.se' }],
        eskalering: { person_id: sven, namn: 'Sven Berg', roll: 'steering_group', epost: 'sven@kund.se', markering: 'sista ordet' },
      });
      expect(Object.keys(rad.godkannare), rad.kod).not.toContain('text');
      expect(Object.keys(rad), rad.kod).not.toContain('text');
    }
  });

  it('R2 styrgruppen som helhet: alla personer med steering_group i namnordning, ingen eskalering', async () => {
    const r2 = await avtal(vart, 'Projekt R2');
    await roll(vart, tea, r2.contractId, 'steering_group');
    await roll(vart, sven, r2.contractId, 'steering_group');
    await ok(vart, 'koppla_godkannare', { contract_id: r2.contractId, godkannare_ar_styrgruppen: true });
    for (const rad of await register(r2)) {
      expect(rad.godkannare, rad.kod).toEqual({
        kopplad: true, form: 'styrgruppen',
        personer: [
          { person_id: sven, namn: 'Sven Berg', roll: 'steering_group', epost: 'sven@kund.se' },
          { person_id: tea, namn: 'Tea Ström', roll: 'steering_group', epost: 'tea@kund.se' },
        ],
        eskalering: null,
      });
    }
  });

  it('R3 ett avtal utan pekare visar texten märkt ej kopplad till personer, utan personer', async () => {
    const r3 = await avtal(vart, 'Projekt R3');
    for (const rad of await register(r3)) {
      expect(rad.godkannare, rad.kod).toEqual({
        kopplad: false, text: 'Styrgruppen', eskalering_text: 'Eva Larsson (VD)', markering: 'ej kopplad till personer',
      });
      expect(Object.keys(rad.godkannare), rad.kod).not.toContain('personer');
    }
  });

  it('R4 en person som förlorat sin roll efter kopplingen står kvar med roll: null, så att felet syns', async () => {
    const r4 = await avtal(vart, 'Projekt R4');
    await roll(vart, anna, r4.contractId, 'approver');
    await ok(vart, 'koppla_godkannare', { contract_id: r4.contractId, godkannare_person_id: anna });
    await ok(vart, 'unlink_crm_person_contract', { person_id: anna, contract_id: r4.contractId, role: 'approver' });
    for (const rad of await register(r4)) {
      expect(rad.godkannare, rad.kod).toEqual({
        kopplad: true, form: 'person',
        personer: [{ person_id: anna, namn: 'Anna Ek', roll: null, epost: 'anna@kund.se' }],
        eskalering: null,
      });
    }
  });
});

describe('dokumentet (9.2 D)', () => {
  it('D1 MCP_ACTIONS.md beskriver åtgärden och svaret i ett eget avsnitt efter crm 9.1, utan underrubriker', async () => {
    const dok = await readFile(fileURLToPath(new URL('../../docs/MCP_ACTIONS.md', import.meta.url)), 'utf8');
    const RUBRIK_92 = '## Godkännaren och mottagaren pekar på personer (crm 9.2)';
    const RUBRIK_91 = '## Rollerna i uppdragen (crm 9.1)';
    expect(dok.split('\n').filter((rad) => rad === RUBRIK_92)).toHaveLength(1);
    expect(dok.indexOf(`\n${RUBRIK_91}\n`)).toBeGreaterThan(-1);
    const start = dok.indexOf(`\n${RUBRIK_92}\n`);
    expect(start).toBeGreaterThan(dok.indexOf(`\n${RUBRIK_91}\n`));
    const efter = dok.indexOf('\n## ', start + 1);
    const avsnitt = dok.slice(start + 1, efter === -1 ? undefined : efter);
    expect(avsnitt.split('\n').filter((rad) => rad.startsWith('###'))).toEqual([]);
    // Dokumentet är radbrutet vid cirka 80 tecken: termerna prövas i det normaliserade avsnittet.
    const text = avsnitt.replace(/\s+/g, ' ');
    for (const term of [
      'koppla_godkannare', 'godkannare_person_id', 'godkannare_ar_styrgruppen', 'godkannare_eskalering_person_id',
      'human_required', 'rollregeln', 'godkannare_saknar_roll', 'styrgruppen_saknas', 'eskalering_saknar_roll',
      'rule_violation', 'importera_leveranskontrakt', 'bekrafta_statusbyte', 'godkann_leverabel', 'mottagare_person_id',
      'mottagare_ar_styrgruppen', 'las_leverabelregister', 'anonymize_party',
    ]) {
      expect(text, term).toContain(`\`${term}\``);
    }
    expect(text).toContain('*sista ordet*');
    expect(text).toContain('*ej kopplad till personer*');
  });
});
