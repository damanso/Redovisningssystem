// Story 9.1, FR-42: en person i relationsdatan kopplas till ett uppdrag med en
// roll ur den slutna listan (godkännare, styrgrupp, leverantörsmotpart,
// referens, intern), så att systemet känner människorna kring uppdraget och
// inte bara deras namn som text.
//
// Risken provet täcker är sex sätt att få fel människor kring ett uppdrag: en
// roll som en agent sätter fast den är en människas omdöme, en koppling som
// dubbleras eller tappas när två personer slås ihop, en koppling som överlever
// en GDPR-radering av personen, ett annat bolags person eller uppdrag som går
// att koppla, en privat person som får en roll i ett uppdrag (bokföringsgränsen),
// och en roll som visas som ett rått databasvärde.
//
// Lagren: katalogen (kolumner, villkor, index, RLS, policyer, rättigheter,
// kommentar, funktionen och triggrarna), HTTP genom åtgärderna med supertest och
// ett agent-token, tabellerna som rollen app och som ägare, och den inloggade
// vyn (personhuvudet och dess formulär). Varje negativ kontroll är en ren
// funktion här i filen som får ett planterat fel, aldrig en planterad rad i drift.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg, { type QueryResultRow } from 'pg';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.js';
import { pool } from '../src/db/pool.js';
import { harStatusEtikett, statusChip, statusEtikett } from '../src/http/view/html.js';
import { parseEditTarget } from '../src/lib/crmRules.js';
import { api, app, createCompany, registerUser, withAdmin, type TestUser } from './helpers.js';

interface Bolag { user: TestUser; id: string; agent: string }
type Lasare = <T extends QueryResultRow>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
type Svar = { status: number; body: Record<string, any> };
interface Rollrad { person_id: string; contract_id: string; role: string; created_by: string | null }
interface Matt { kopplingar: number; crmAudit: number; utforda: number; koposter: number }

/** Rollerna med svenska etiketter, i CHECK-villkorets ordning. Facit som literal, aldrig ur koden. */
const ROLLER: Readonly<Record<string, string>> = {
  approver: 'godkännare',
  steering_group: 'styrgrupp',
  supplier_counterpart: 'leverantörsmotpart',
  reference: 'referens',
  internal: 'intern',
};
const KODER = ['approver', 'steering_group', 'supplier_counterpart', 'reference', 'internal'] as const;

/** En användare med ett eget bolag och ett agent-token, som Hermes har. */
async function bolag(prefix: string): Promise<Bolag> {
  const user = await registerUser(prefix);
  const id = await createCompany(user.token, `Roller ${prefix}`);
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

/** Ett uppdrag i bolaget: ett projekt och ett avtal på det. Svaret är avtalets id. */
async function uppdrag(b: Bolag, projektnamn: string, avtalsnamn: string): Promise<string> {
  const projekt = await ok(b, 'create_project', { name: projektnamn });
  expect(typeof projekt.id, JSON.stringify(projekt)).toBe('string');
  const avtal = await ok(b, 'create_contract', { project_id: projekt.id, name: avtalsnamn });
  expect(typeof avtal.id, JSON.stringify(avtal)).toBe('string');
  return avtal.id as string;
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

/** Bolagets kopplingar som ägaren ser dem, sorterade på person, uppdrag och roll. */
async function rader(bolagsId: string): Promise<Rollrad[]> {
  return withAdmin(async (db) => (await db.query<Rollrad>(
    `SELECT person_id, contract_id, role, created_by FROM crm.contract_roles
     WHERE company_id = $1 ORDER BY person_id, contract_id, role`, [bolagsId])).rows);
}

/** Ägaren lägger en koppling direkt i tabellen, förbi åtgärderna. */
async function agarKoppling(bolagsId: string, personId: string, contractId: string, role: string): Promise<void> {
  await withAdmin((db) => db.query(
    'INSERT INTO crm.contract_roles (company_id, person_id, contract_id, role) VALUES ($1, $2, $3, $4)',
    [bolagsId, personId, contractId, role]));
}

/**
 * De fyra måtten för «innan något skrivs»: domänens rader, domänens auditrader,
 * bokföringens `action.executed` för de två åtgärderna och godkännandekön.
 */
async function matt(bolagsId: string): Promise<Matt> {
  return withAdmin(async (db) => (await db.query<Matt>(`SELECT
    (SELECT count(*)::int FROM crm.contract_roles WHERE company_id = $1) AS kopplingar,
    (SELECT count(*)::int FROM crm.audit_log WHERE company_id = $1) AS "crmAudit",
    (SELECT count(*)::int FROM audit_log WHERE company_id = $1 AND action = 'action.executed'
       AND entity_id IN ('link_crm_person_contract', 'unlink_crm_person_contract')) AS utforda,
    (SELECT count(*)::int FROM action_approvals WHERE company_id = $1) AS koposter`, [bolagsId])).rows[0]!);
}

/** Läser som rollen app med användarens kontext; transaktionen rullas alltid tillbaka. */
async function asUser<T>(userId: string, bolagsId: string, fn: (las: Lasare) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)",
      [userId, bolagsId]);
    return await fn(<R extends QueryResultRow>(sql: string, params?: unknown[]) => client.query<R>(sql, params));
  } finally {
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }
}

/** Människan godkänner en köpost (202 med approval.id) i sitt bolag. */
async function godkann(b: Bolag, svar: Svar): Promise<Record<string, any>> {
  expect(svar.status, JSON.stringify(svar.body)).toBe(202);
  const r = await api.post(`/api/companies/${b.id}/approvals/${svar.body.approval!.id}/approve`)
    .set('Authorization', `Bearer ${b.user.token}`).send({});
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as Record<string, any>;
}

/** En webbläsarsession inloggad i vyn som användaren (lösenordet sätts av registerUser). */
async function inloggad(user: TestUser): Promise<ReturnType<typeof supertest.agent>> {
  const ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: 'mycket-hemligt-losen-123' });
  expect(login.status, login.text).toBe(302);
  return ua;
}

const PERSONHUVUD = '<section class="factcard" aria-labelledby="personhuvud-rubrik">';
/** Personhuvudet till och med dess första `</section>`, eller tom sträng (samma utsnitt som crm-thread-paging). */
function personhuvudet(html: string): string {
  const start = html.indexOf(PERSONHUVUD);
  if (start === -1) return '';
  const slut = html.indexOf('</section>', start);
  return slut === -1 ? '' : html.slice(start, slut + '</section>'.length);
}

/** Formulären i ett utsnitt: adressen, de dolda fälten och formulärets text. */
function formular(html: string): Array<{ action: string; falt: Record<string, string>; text: string }> {
  return [...html.matchAll(/<form method="post" action="([^"]*)">([\s\S]*?)<\/form>/g)].map((m) => ({
    action: m[1]!,
    falt: Object.fromEntries([...m[2]!.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((f) => [f[1]!, f[2]!])),
    text: m[2]!,
  }));
}

/** En lista i ett utsnitt: värdena och texterna i ordning. */
function lista(html: string, namn: string): { varden: string[]; texter: string[] } {
  const select = new RegExp(`<select name="${namn}">([\\s\\S]*?)</select>`).exec(html)?.[1] ?? '';
  const val = [...select.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)];
  return { varden: val.map((v) => v[1]!), texter: val.map((v) => v[2]!) };
}

/** En sats som ägaren: koden och meddelandet när den fälls, annars «gick igenom». */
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

/** Villkoren med namn, i Postgres återgivning. De namnlösa FK:erna mot bolaget och användaren väljs bort. */
async function villkor(db: pg.Client, tabell: string, namn: readonly string[]): Promise<Record<string, string>> {
  const r = await db.query<{ conname: string; definition: string }>(
    `SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
     WHERE conrelid = $1::regclass AND conname = ANY($2::text[])`, [tabell, [...namn]]);
  return Object.fromEntries(r.rows.map((rad) => [rad.conname, rad.definition]));
}

async function rattigheter(db: pg.Client, tabell: string): Promise<Record<string, boolean>> {
  const ut: Record<string, boolean> = {};
  for (const verb of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
    ut[verb] = (await db.query<{ allowed: boolean }>(
      'SELECT has_table_privilege(\'app\', $1::text, $2::text) AS allowed', [tabell, verb])).rows[0]!.allowed;
  }
  return ut;
}

/**
 * En brist för varje kod som saknar etikett, vars etikett skiljer sig från facit
 * eller vars chip inte visar facit. Rent, ingen databas.
 */
function etikettbrister(koder: readonly string[], facit: Readonly<Record<string, string>>): string[] {
  const brister: string[] = [];
  for (const kod of koder) {
    const etikett = Object.hasOwn(facit, kod) ? facit[kod] : undefined;
    if (!harStatusEtikett(kod)) {
      brister.push(`${kod} saknar svensk etikett`);
      continue;
    }
    if (etikett === undefined || statusEtikett(kod) !== etikett) {
      brister.push(`${kod} har etiketten «${statusEtikett(kod)}», inte «${etikett ?? '(saknas i facit)'}»`);
    }
    // Etiketten är det sista i chippen, direkt efter glyfen: `…</span>godkännare</span>`.
    if (etikett === undefined || !statusChip(kod).value.endsWith(`>${etikett}</span>`)) {
      brister.push(`${kod} visar inte etiketten «${etikett ?? '(saknas i facit)'}» i chippen`);
    }
  }
  return brister;
}

/** Utfallet av ett agentanrop: svarets status och felkod, och de fyra måtten före och efter. */
interface Agentutfall { status: number; error: unknown; fore: Matt; efter: Matt }

/**
 * En brist när agentens anrop inte fälldes av människospärren: en annan status
 * än 403, en annan felkod än `human_required`, eller ett mått som ändrats. Rent.
 */
function manniskobrister(utfall: Agentutfall): string[] {
  const brister: string[] = [];
  if (utfall.status !== 403) brister.push(`status ${utfall.status}, inte 403`);
  if (utfall.error !== 'human_required') brister.push(`felkoden ${String(utfall.error)}, inte human_required`);
  for (const nyckel of ['kopplingar', 'crmAudit', 'utforda', 'koposter'] as const) {
    if (utfall.efter[nyckel] !== utfall.fore[nyckel]) {
      brister.push(`${nyckel} ändrades från ${utfall.fore[nyckel]} till ${utfall.efter[nyckel]}`);
    }
  }
  return brister;
}

describe('migrationen och rollerna (9.1 M)', () => {
  let vart: Bolag;
  let granne: Bolag;
  let org: string;
  let anna: string;
  let bo: string;
  let avtal: string;
  let grannavtal: string;

  beforeAll(async () => {
    vart = await bolag('roll-m');
    granne = await bolag('roll-m-granne');
    org = await relation(vart, 'Katalogrelationen AB');
    anna = await person(vart, org, 'Anna Katalog', 'anna@katalog.example');
    bo = await person(vart, org, 'Bo Katalog', 'bo@katalog.example');
    avtal = await uppdrag(vart, 'Projekt Katalog', 'Ramavtal Katalog');
    grannavtal = await uppdrag(granne, 'Projekt Grannen', 'Ramavtal Grannen');
  });

  it('M1 katalogen: kolumner, villkor, index, RLS, policyer, rättigheter och kommentar', async () => {
    await withAdmin(async (db) => {
      expect((await db.query(`SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'crm' AND table_name = 'contract_roles' ORDER BY ordinal_position`)).rows).toEqual([
        { column_name: 'company_id', data_type: 'uuid', is_nullable: 'NO' },
        { column_name: 'person_id', data_type: 'uuid', is_nullable: 'NO' },
        { column_name: 'contract_id', data_type: 'uuid', is_nullable: 'NO' },
        { column_name: 'role', data_type: 'text', is_nullable: 'NO' },
        { column_name: 'created_by', data_type: 'uuid', is_nullable: 'YES' },
        { column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
      ]);
      expect(await villkor(db, 'crm.contract_roles', [
        'contract_roles_pkey', 'contract_roles_person_fk', 'contract_roles_contract_fk', 'contract_roles_role_ck',
      ])).toEqual({
        contract_roles_pkey: 'PRIMARY KEY (company_id, person_id, contract_id, role)',
        contract_roles_person_fk: 'FOREIGN KEY (person_id, company_id) REFERENCES crm.people(id, company_id) ON DELETE CASCADE',
        contract_roles_contract_fk: 'FOREIGN KEY (contract_id, company_id) REFERENCES contracts(id, company_id) ON DELETE CASCADE',
        contract_roles_role_ck: "CHECK ((role = ANY (ARRAY['approver'::text, 'steering_group'::text, 'supplier_counterpart'::text, 'reference'::text, 'internal'::text])))",
      });
      expect((await db.query(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'crm'
        AND indexname = 'contract_roles_contract_idx'`)).rows).toEqual([
        { indexdef: 'CREATE INDEX contract_roles_contract_idx ON crm.contract_roles USING btree (company_id, contract_id)' },
      ]);
      expect((await db.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE oid = 'crm.contract_roles'::regclass`)).rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
      expect((await db.query(`SELECT policyname, cmd, qual, with_check FROM pg_policies
        WHERE schemaname = 'crm' AND tablename = 'contract_roles' ORDER BY policyname`)).rows).toEqual([
        { policyname: 'contract_roles_delete', cmd: 'DELETE', qual: 'app_has_company_access(company_id)', with_check: null },
        { policyname: 'contract_roles_insert', cmd: 'INSERT', qual: null, with_check: 'app_has_company_access(company_id)' },
        { policyname: 'contract_roles_select', cmd: 'SELECT', qual: 'app_has_company_access(company_id)', with_check: null },
      ]);
      // En koppling skrivs aldrig om: den tas bort och läggs om.
      expect(await rattigheter(db, 'crm.contract_roles')).toEqual({ SELECT: true, INSERT: true, UPDATE: false, DELETE: true });
      expect((await db.query(`SELECT obj_description('crm.contract_roles'::regclass, 'pg_class') AS comment`)).rows).toEqual([{
        comment: 'Kategori: ÄGD — en persons roll i ett uppdrag ur den slutna listan (FR-42). Ett omdöme som bara en människa sätter genom link_crm_person_contract och unlink_crm_person_contract; läggs till eller tas bort, skrivs aldrig om. Dör med personen eller uppdraget.',
      }]);
    });
  });

  it('M2 migrationskedjan igen ändrar ingenting och registrerar namnet en gång', async () => {
    expect((await migrate(process.env.DATABASE_ADMIN_URL!)).applied).toEqual([]);
    expect(await withAdmin(async (db) => (await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM schema_migrations WHERE name = 'crm_contract_roles'")).rows[0]!.n)).toBe(1);
  });

  it('M3 rollerna ur tabellens CHECK-villkor har var sin svensk etikett', async () => {
    const villkorsrader = await withAdmin(async (db) => (await db.query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
       WHERE conrelid = 'crm.contract_roles'::regclass AND conname = 'contract_roles_role_ck'`)).rows);
    expect(villkorsrader).toHaveLength(1);
    const koder = [...villkorsrader[0]!.definition.matchAll(/'([^']+)'::text/g)].map((m) => m[1]!);
    expect(koder).toEqual([...KODER]);
    for (const kod of koder) {
      expect(harStatusEtikett(kod), kod).toBe(true);
      expect(statusChip(kod).value, kod).toContain(ROLLER[kod]!);
      expect(statusEtikett(kod), kod).toBe(ROLLER[kod]);
    }
    expect(etikettbrister(koder, ROLLER)).toEqual([]);
  });

  it('M4 negativ kontroll: en planterad kod utan etikett och en kod med fel facit fälls', () => {
    expect(etikettbrister(KODER, ROLLER)).toEqual([]);
    const brister = etikettbrister([...KODER, 'owner'], { ...ROLLER, approver: 'godkänd', owner: 'ägare' });
    expect(brister.some((b) => b.includes('owner')), JSON.stringify(brister)).toBe(true);
    expect(brister.some((b) => b.includes('approver')), JSON.stringify(brister)).toBe(true);
  });

  it('M5 som app ser grannen inga rader och ingen ändrar en rad; som ägare fäller villkoren roll, dubblett och främmande uppdrag', async () => {
    await agarKoppling(vart.id, anna, avtal, 'reference');
    const rakna = async (las: Lasare) => (await las<{ n: number }>(
      'SELECT count(*)::int AS n FROM crm.contract_roles WHERE company_id = $1', [vart.id])).rows[0]!.n;
    expect(await asUser(vart.user.userId, vart.id, rakna)).toBe(1);
    expect(await asUser(granne.user.userId, vart.id, rakna)).toBe(0);
    await expect(asUser(vart.user.userId, vart.id, (las) => las(
      "UPDATE crm.contract_roles SET role = 'approver' WHERE company_id = $1", [vart.id]))).rejects.toThrow(/permission denied/);

    const fore = await rader(vart.id);
    const insattning = 'INSERT INTO crm.contract_roles (company_id, person_id, contract_id, role) VALUES ($1, $2, $3, $4)';
    expect(await forsok(insattning, [vart.id, anna, avtal, 'owner'])).toMatchObject({ code: '23514', constraint: 'contract_roles_role_ck' });
    expect(await forsok(insattning, [vart.id, anna, avtal, 'reference'])).toMatchObject({ code: '23505', constraint: 'contract_roles_pkey' });
    expect(await forsok(insattning, [vart.id, anna, grannavtal, 'reference'])).toMatchObject({ code: '23503', constraint: 'contract_roles_contract_fk' });
    expect(await rader(vart.id)).toEqual(fore);
  });

  it('M6 en raderad person och ett raderat uppdrag tar sina kopplingar med sig, andras står kvar', async () => {
    const m6org = await relation(vart, 'Kaskadrelationen AB');
    const raderas = await person(vart, m6org, 'Rut Raderas', 'rut@kaskad.example');
    const stannar = await person(vart, m6org, 'Sten Stannar', 'sten@kaskad.example');
    const ettAvtal = await uppdrag(vart, 'Projekt Kaskad', 'Ramavtal Kaskad');
    const andraAvtalet = await uppdrag(vart, 'Projekt Kaskad Två', 'Ramavtal Kaskad Två');
    await agarKoppling(vart.id, raderas, ettAvtal, 'approver');
    await agarKoppling(vart.id, raderas, andraAvtalet, 'internal');
    await agarKoppling(vart.id, stannar, ettAvtal, 'approver');
    await agarKoppling(vart.id, stannar, andraAvtalet, 'reference');

    await withAdmin((db) => db.query('DELETE FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, raderas]));
    const efterPerson = (await rader(vart.id)).filter((r) => [raderas, stannar].includes(r.person_id));
    expect(efterPerson.map((r) => [r.person_id, r.contract_id, r.role]).sort()).toEqual([
      [stannar, andraAvtalet, 'reference'], [stannar, ettAvtal, 'approver'],
    ].sort());

    await withAdmin((db) => db.query('DELETE FROM contracts WHERE company_id = $1 AND id = $2', [vart.id, andraAvtalet]));
    const efterAvtal = (await rader(vart.id)).filter((r) => r.person_id === stannar);
    expect(efterAvtal.map((r) => [r.person_id, r.contract_id, r.role])).toEqual([[stannar, ettAvtal, 'approver']]);
    // M5:s koppling i ett annat uppdrag står kvar.
    expect((await rader(vart.id)).some((r) => r.person_id === anna && r.contract_id === avtal)).toBe(true);
  });

  it('M7 GDPR-raderingen av en kund tar dess personers kopplingar genom kaskaden, en annan relations står kvar', async () => {
    const kund = await api.post(`/api/companies/${vart.id}/customers`)
      .set('Authorization', `Bearer ${vart.user.token}`).send({ name: 'Raderingskunden AB' });
    expect(kund.status, JSON.stringify(kund.body)).toBe(201);
    const kundrelation = await relation(vart, 'Raderingskunden AB', { customer_id: kund.body.customer.id });
    const annanRelation = await relation(vart, 'Kvarstående Relation AB');
    const kundensPerson = await person(vart, kundrelation, 'Greta Gdpr', 'greta@radering.example');
    const annanPerson = await person(vart, annanRelation, 'Karl Kvar', 'karl@kvar.example');
    await agarKoppling(vart.id, kundensPerson, avtal, 'approver');
    await agarKoppling(vart.id, annanPerson, avtal, 'steering_group');

    await godkann(vart, await act(vart.user.token, vart.id, 'anonymize_party',
      { party_type: 'customer', party_id: kund.body.customer.id }));

    const efter = (await rader(vart.id)).filter((r) => [kundensPerson, annanPerson].includes(r.person_id));
    expect(efter.map((r) => [r.person_id, r.contract_id, r.role])).toEqual([[annanPerson, avtal, 'steering_group']]);
  });

  it('M8 bokföringsgränsen i databasen: en privat person får ingen roll, och en person med en roll blir inte privat', async () => {
    await withAdmin(async (db) => {
      expect((await db.query<{ finns: boolean }>(
        "SELECT to_regprocedure('crm.uppdragsroll_utanfor_privat()') IS NOT NULL AS finns")).rows).toEqual([{ finns: true }]);
      expect((await db.query(`SELECT tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger
        WHERE tgname IN ('contract_roles_privat_utanfor_bokforingen', 'people_roller_privat_utanfor_bokforingen')
        ORDER BY tgname`)).rows).toEqual([
        {
          tgname: 'contract_roles_privat_utanfor_bokforingen',
          definition: 'CREATE TRIGGER contract_roles_privat_utanfor_bokforingen BEFORE INSERT ON crm.contract_roles FOR EACH ROW EXECUTE FUNCTION crm.uppdragsroll_utanfor_privat()',
        },
        {
          tgname: 'people_roller_privat_utanfor_bokforingen',
          definition: 'CREATE TRIGGER people_roller_privat_utanfor_bokforingen BEFORE UPDATE ON crm.people FOR EACH ROW EXECUTE FUNCTION crm.uppdragsroll_utanfor_privat()',
        },
      ]);
    });

    // En relation utan kundkoppling, så att 0089:s regler inte fäller något först.
    const m8org = await relation(vart, 'Gränsrelationen');
    const pia = await person(vart, m8org, 'Pia Privat', undefined, 'privat');
    const fia = await person(vart, m8org, 'Fia Foretag', 'fia@grans.example');
    const tor = await person(vart, m8org, 'Tor Utan Roll', 'tor@grans.example');
    await agarKoppling(vart.id, fia, avtal, 'approver');
    const fore = await rader(vart.id);
    const sfar = async (id: string) => withAdmin(async (db) => (await db.query<{ sfar: string }>(
      'SELECT sfar FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, id])).rows[0]?.sfar);

    // (a) en privat person får ingen roll.
    expect(await forsok('INSERT INTO crm.contract_roles (company_id, person_id, contract_id, role) VALUES ($1, $2, $3, $4)',
      [vart.id, pia, avtal, 'approver'])).toMatchObject({ code: 'P0001', message: 'en privat person kan inte ha en roll i ett uppdrag' });
    expect(await rader(vart.id)).toEqual(fore);

    // (b) en person med en roll blir inte privat.
    expect(await forsok("UPDATE crm.people SET sfar = 'privat' WHERE company_id = $1 AND id = $2", [vart.id, fia]))
      .toMatchObject({ code: 'P0001', message: 'en person med en roll i ett uppdrag kan inte bli privat' });
    expect(await sfar(fia)).toBe('foretag');

    // (c) triggern utan kolumnlista fäller bara bytet: en annan ändring av samma
    // person går igenom, och en person utan roll blir privat som förut.
    expect(await forsok("UPDATE crm.people SET phone = '070-000 00 00' WHERE company_id = $1 AND id = $2", [vart.id, fia])).toBe('gick igenom');
    expect(await forsok("UPDATE crm.people SET sfar = 'privat' WHERE company_id = $1 AND id = $2", [vart.id, tor])).toBe('gick igenom');
    expect(await sfar(tor)).toBe('privat');
    expect(await rader(vart.id)).toEqual(fore);
  });
});

/** Skälen ur bokföringsgränsen, ordagrant. Facit som literal, aldrig ur koden. */
const SKAL_UPPDRAGSROLL = 'en privat person kan inte ha en roll i ett uppdrag — uppdragen hör till bokföringen; byt personen till företag först';
const SKAL_BLIR_PRIVAT_MED_ROLL = 'personen har en roll i ett uppdrag och kan därför inte bli privat — ta bort rollen under Roller i uppdrag först';

describe('åtgärderna kopplar och tar bort (9.1 A)', () => {
  let vart: Bolag;
  let granne: Bolag;
  let org: string;
  let anna: string;
  let bo: string;
  let avtal: string;
  let grannperson: string;
  let grannavtal: string;
  let a4utfall: Agentutfall[] = [];

  /** Bolagets auditrader i relationsdatan för en åtgärd och en person, äldst först. */
  const crmAudit = async (bolagsId: string, action: string, personId: string) => withAdmin(async (db) => (await db.query<{
    entity_type: string; entity_id: string; user_id: string; details: Record<string, unknown>;
  }>(`SELECT entity_type, entity_id, user_id, details FROM crm.audit_log
      WHERE company_id = $1 AND action = $2 AND entity_id = $3 ORDER BY id`, [bolagsId, action, personId])).rows);

  beforeAll(async () => {
    vart = await bolag('roll-a');
    granne = await bolag('roll-a-granne');
    org = await relation(vart, 'Åtgärdsrelationen AB');
    anna = await person(vart, org, 'Anna Åtgärd', 'anna@atgard.example');
    bo = await person(vart, org, 'Bo Åtgärd', 'bo@atgard.example');
    avtal = await uppdrag(vart, 'Projekt Åtgärd', 'Ramavtal Åtgärd');
    const grannorg = await relation(granne, 'Grannrelationen AB');
    grannperson = await person(granne, grannorg, 'Greta Granne', 'greta@granne.example');
    grannavtal = await uppdrag(granne, 'Projekt Granne', 'Ramavtal Granne');
  });

  it('A1 en människa kopplar: raden, svaret, domänens auditrad och action.executed', async () => {
    const svar = await act(vart.user.token, vart.id, 'link_crm_person_contract',
      { person_id: anna, contract_id: avtal, role: 'approver' });
    expect(svar.status, JSON.stringify(svar.body)).toBe(200);
    expect(svar.body.result).toEqual({ person_id: anna, contract_id: avtal, role: 'approver', created: true });
    expect(await rader(vart.id)).toEqual([{ person_id: anna, contract_id: avtal, role: 'approver', created_by: vart.user.userId }]);
    expect(await crmAudit(vart.id, 'crm.contract_role_linked', anna)).toEqual([{
      entity_type: 'person', entity_id: anna, user_id: vart.user.userId, details: { contract_id: avtal, role: 'approver' },
    }]);
    const utford = await withAdmin(async (db) => (await db.query<{ details: Record<string, unknown> }>(
      `SELECT details FROM audit_log WHERE company_id = $1 AND action = 'action.executed'
         AND entity_id = 'link_crm_person_contract'`, [vart.id])).rows);
    expect(utford).toHaveLength(1);
    expect(utford[0]!.details).toMatchObject({ actor: 'human', sensitivity: 'write' });
  });

  it('A2 samma koppling igen ger created: false och en rad; en andra roll i samma uppdrag ger två', async () => {
    const igen = await act(vart.user.token, vart.id, 'link_crm_person_contract',
      { person_id: anna, contract_id: avtal, role: 'approver' });
    expect(igen.status, JSON.stringify(igen.body)).toBe(200);
    expect(igen.body.result).toEqual({ person_id: anna, contract_id: avtal, role: 'approver', created: false });
    expect((await rader(vart.id)).map((r) => [r.person_id, r.contract_id, r.role])).toEqual([[anna, avtal, 'approver']]);
    expect(await crmAudit(vart.id, 'crm.contract_role_linked', anna)).toHaveLength(1);

    const styrgrupp = await act(vart.user.token, vart.id, 'link_crm_person_contract',
      { person_id: anna, contract_id: avtal, role: 'steering_group' });
    expect(styrgrupp.status, JSON.stringify(styrgrupp.body)).toBe(200);
    expect(styrgrupp.body.result).toEqual({ person_id: anna, contract_id: avtal, role: 'steering_group', created: true });
    expect((await rader(vart.id)).map((r) => [r.person_id, r.contract_id, r.role])).toEqual([
      [anna, avtal, 'approver'], [anna, avtal, 'steering_group'],
    ]);
  });

  it('A3 borttagningen ger removed: true och en auditrad; igen ger removed: false utan ny rad', async () => {
    const bort = await act(vart.user.token, vart.id, 'unlink_crm_person_contract',
      { person_id: anna, contract_id: avtal, role: 'approver' });
    expect(bort.status, JSON.stringify(bort.body)).toBe(200);
    expect(bort.body.result).toEqual({ person_id: anna, contract_id: avtal, role: 'approver', removed: true });
    expect((await rader(vart.id)).map((r) => [r.person_id, r.contract_id, r.role])).toEqual([[anna, avtal, 'steering_group']]);
    expect(await crmAudit(vart.id, 'crm.contract_role_unlinked', anna)).toEqual([{
      entity_type: 'person', entity_id: anna, user_id: vart.user.userId, details: { contract_id: avtal, role: 'approver' },
    }]);

    const igen = await act(vart.user.token, vart.id, 'unlink_crm_person_contract',
      { person_id: anna, contract_id: avtal, role: 'approver' });
    expect(igen.status, JSON.stringify(igen.body)).toBe(200);
    expect(igen.body.result).toEqual({ person_id: anna, contract_id: avtal, role: 'approver', removed: false });
    expect(await crmAudit(vart.id, 'crm.contract_role_unlinked', anna)).toHaveLength(1);
  });

  it('A4 ett agent-token avvisas med 403 human_required innan något skrivs, vid koppling och vid borttagning', async () => {
    a4utfall = [];
    // Giltigt indata i eget bolag: utan det vore svaret 400 och spärren oprövad.
    // Borttagningen gäller A2:s befintliga koppling.
    for (const [namn, indata] of [
      ['link_crm_person_contract', { person_id: bo, contract_id: avtal, role: 'approver' }],
      ['unlink_crm_person_contract', { person_id: anna, contract_id: avtal, role: 'steering_group' }],
    ] as const) {
      const fore = await matt(vart.id);
      const svar = await act(vart.agent, vart.id, namn, indata);
      const efter = await matt(vart.id);
      expect(svar.status, JSON.stringify(svar.body)).toBe(403);
      expect(svar.body.error).toBe('human_required');
      expect(efter, namn).toEqual(fore);
      a4utfall.push({ status: svar.status, error: svar.body.error, fore, efter });
    }
    expect((await rader(vart.id)).map((r) => [r.person_id, r.contract_id, r.role])).toEqual([[anna, avtal, 'steering_group']]);
  });

  it('A5 en roll utanför listan, en saknad roll, en extra nyckel och ett felaktigt id avvisas av schemat', async () => {
    const fore = await matt(vart.id);
    for (const indata of [
      { person_id: bo, contract_id: avtal, role: 'owner' },
      { person_id: bo, contract_id: avtal, role: 'Approver' },
      { person_id: bo, contract_id: avtal, role: '' },
      { person_id: bo, contract_id: avtal },
      { person_id: bo, contract_id: avtal, role: 'approver', company_id: granne.id },
      { person_id: 'x', contract_id: avtal, role: 'approver' },
    ]) {
      for (const namn of ['link_crm_person_contract', 'unlink_crm_person_contract']) {
        const svar = await act(vart.user.token, vart.id, namn, indata);
        expect(svar.status, `${namn} ${JSON.stringify(indata)} ${JSON.stringify(svar.body)}`).toBe(400);
        expect(svar.body.error).toBe('validation_error');
      }
    }
    expect(await matt(vart.id)).toEqual(fore);
  });

  it('A6 ett annat bolags person eller uppdrag ger 404, också vid borttagning och med grannens token', async () => {
    const egen = await act(vart.user.token, vart.id, 'link_crm_person_contract',
      { person_id: bo, contract_id: avtal, role: 'internal' });
    expect(egen.status, JSON.stringify(egen.body)).toBe(200);
    const vara = await rader(vart.id);
    const deras = await rader(granne.id);
    const fore = await matt(vart.id);
    for (const [token, bolagsId, namn, indata] of [
      [vart.user.token, vart.id, 'link_crm_person_contract', { person_id: grannperson, contract_id: avtal, role: 'approver' }],
      [vart.user.token, vart.id, 'link_crm_person_contract', { person_id: bo, contract_id: grannavtal, role: 'approver' }],
      [vart.user.token, vart.id, 'unlink_crm_person_contract', { person_id: grannperson, contract_id: avtal, role: 'internal' }],
      [granne.user.token, vart.id, 'link_crm_person_contract', { person_id: bo, contract_id: avtal, role: 'approver' }],
    ] as const) {
      const svar = await act(token, bolagsId, namn, indata);
      expect(svar.status, `${namn} ${JSON.stringify(indata)} ${JSON.stringify(svar.body)}`).toBe(404);
    }
    expect(await rader(vart.id)).toEqual(vara);
    expect(await rader(granne.id)).toEqual(deras);
    expect(deras).toEqual([]);
    expect(await matt(vart.id)).toEqual(fore);
  });

  it('A7 negativ kontroll: ett planterat agentutfall med 200 och en ny rad fälls', () => {
    expect(a4utfall).toHaveLength(2);
    for (const utfall of a4utfall) expect(manniskobrister(utfall)).toEqual([]);
    const fore = a4utfall[0]!.fore;
    const brister = manniskobrister({ status: 200, error: undefined, fore, efter: { ...fore, kopplingar: fore.kopplingar + 1 } });
    expect(brister.some((b) => b.includes('status')), JSON.stringify(brister)).toBe(true);
    expect(brister.some((b) => b.includes('kopplingar')), JSON.stringify(brister)).toBe(true);
  });

  it('A8 bokföringsgränsen genom åtgärderna: en privat person kopplas inte, och en person med en roll blir inte privat', async () => {
    // En relation utan kundkoppling, så att 0089:s regel inte fäller först.
    const grans = await relation(vart, 'Gränsens relation');
    const pia = await person(vart, grans, 'Pia Privat', undefined, 'privat');
    const fia = await person(vart, grans, 'Fia Foretag', 'fia@gransen.example');

    // (a) kopplingen av en privat person.
    const fore = await matt(vart.id);
    const privat = await act(vart.user.token, vart.id, 'link_crm_person_contract',
      { person_id: pia, contract_id: avtal, role: 'approver' });
    expect(privat.status, JSON.stringify(privat.body)).toBe(400);
    expect(privat.body.error).toBe('privat_bokforingsgrans');
    expect(privat.body.details).toEqual({ regel: 'privat_person_uppdragsroll', skal: SKAL_UPPDRAGSROLL });
    expect(await matt(vart.id)).toEqual(fore);

    // (b) set_crm_sfar för en person med en roll.
    const koppling = await act(vart.user.token, vart.id, 'link_crm_person_contract',
      { person_id: fia, contract_id: avtal, role: 'approver' });
    expect(koppling.status, JSON.stringify(koppling.body)).toBe(200);
    const foreByte = await matt(vart.id);
    const byte = await act(vart.user.token, vart.id, 'set_crm_sfar', { person_id: fia, sfar: 'privat' });
    expect(byte.status, JSON.stringify(byte.body)).toBe(400);
    expect(byte.body.error).toBe('privat_bokforingsgrans');
    expect(byte.body.details).toEqual({ regel: 'privat_person_uppdragsroll', skal: SKAL_BLIR_PRIVAT_MED_ROLL });
    const fiasSfar = await withAdmin(async (db) => (await db.query<{ sfar: string }>(
      'SELECT sfar FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, fia])).rows[0]?.sfar);
    expect(fiasSfar).toBe('foretag');
    expect((await rader(vart.id)).some((r) => r.person_id === fia && r.contract_id === avtal && r.role === 'approver')).toBe(true);
    // Ingen auditrad för sfärbytet, och inget annat mått ändrat.
    expect(await matt(vart.id)).toEqual(foreByte);
  });
});

describe('sammanslagningen flyttar kopplingarna (9.1 G)', () => {
  let vart: Bolag;
  let c1: string;
  let c2: string;

  /** En persons kopplingar som ägaren ser dem, med tidpunkten som text, sorterade på uppdrag och roll. */
  const personensRader = async (personId: string) => withAdmin(async (db) => (await db.query<{
    contract_id: string; role: string; created_by: string | null; created_at: string;
  }>(`SELECT contract_id, role, created_by, created_at::text AS created_at FROM crm.contract_roles
      WHERE company_id = $1 AND person_id = $2 ORDER BY contract_id, role`, [vart.id, personId])).rows);
  const koppla = async (personId: string, contractId: string, role: string) => {
    const r = await act(vart.user.token, vart.id, 'link_crm_person_contract', { person_id: personId, contract_id: contractId, role });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.result.created).toBe(true);
  };
  const par = (rader: ReadonlyArray<{ contract_id: string; role: string }>) => rader.map((r) => [r.contract_id, r.role]);
  // Samma ordning som frågans ORDER BY contract_id, role: uuid och text i C-ordning.
  const sorterade = (lista: string[][]) => [...lista].sort((a, b) => {
    const x = `${a[0]} ${a[1]}`;
    const y = `${b[0]} ${b[1]}`;
    return x < y ? -1 : x > y ? 1 : 0;
  });

  beforeAll(async () => {
    vart = await bolag('roll-g');
    c1 = await uppdrag(vart, 'Projekt Sammanslagning Ett', 'Ramavtal Sammanslagning Ett');
    c2 = await uppdrag(vart, 'Projekt Sammanslagning Två', 'Ramavtal Sammanslagning Två');
  });

  it('G1 merge_crm_people genom godkännandekön: den kvarvarande får kopplingarna utan dubbletter, med ursprung och tid', async () => {
    const org = await relation(vart, 'Sammanslagningsrelationen AB');
    const k = await person(vart, org, 'Karin Kvar', 'karin@kvar.example');
    const p = await person(vart, org, 'Karin Kvar Dubblett');
    await koppla(k, c1, 'approver');
    await koppla(p, c1, 'approver');
    await koppla(p, c1, 'steering_group');
    await koppla(p, c2, 'reference');
    const pFore = await personensRader(p);

    const svar = await godkann(vart, await act(vart.user.token, vart.id, 'merge_crm_people', { keep_id: k, merge_id: p }));
    expect(svar.result?.contract_roles_moved, JSON.stringify(svar)).toBe(2);

    const kEfter = await personensRader(k);
    expect(par(kEfter)).toEqual(sorterade([[c1, 'approver'], [c1, 'steering_group'], [c2, 'reference']]));
    // De flyttade raderna bär den inslagnas created_by och created_at, inte flyttens.
    for (const flyttad of pFore.filter((r) => !(r.contract_id === c1 && r.role === 'approver'))) {
      expect(kEfter.find((r) => r.contract_id === flyttad.contract_id && r.role === flyttad.role), JSON.stringify(flyttad))
        .toEqual(flyttad);
    }
    expect(await personensRader(p)).toEqual([]);
    expect(await withAdmin(async (db) => (await db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, p])).rows[0]!.n)).toBe(0);
    const audit = await withAdmin(async (db) => (await db.query<{ details: Record<string, unknown> }>(
      `SELECT details FROM crm.audit_log WHERE company_id = $1 AND action = 'crm.people_merged' AND entity_id = $2`,
      [vart.id, k])).rows);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.details).toMatchObject({ merged_id: p, contract_roles_moved: 2 });
  });

  it('G2 merge_crm_organizations slår ihop två namnlösa personer med samma namn och flyttar kopplingarna utan dubbletter', async () => {
    const behall = await relation(vart, 'Krockrollen AB');
    const dubblett = await relation(vart, 'Krockrollen', { distinct_from: behall });
    const kvar = await person(vart, behall, 'Lena Lind');
    const inslagen = await person(vart, dubblett, 'Lena Lind');
    expect(kvar).not.toBe(inslagen);
    await koppla(kvar, c1, 'internal');
    await koppla(inslagen, c1, 'internal');
    await koppla(inslagen, c2, 'reference');

    await godkann(vart, await act(vart.user.token, vart.id, 'merge_crm_organizations', { keep_id: behall, merge_id: dubblett }));

    expect(par(await personensRader(kvar))).toEqual(sorterade([[c1, 'internal'], [c2, 'reference']]));
    expect(await personensRader(inslagen)).toEqual([]);
  });

  it('DR1.1 G2:s handskapade variant sparar sitt par genom distinct_from', async () => {
    // Given sammanslagningsblockets bolag efter G2:s fixtur som skapar Krockrollen efter Krockrollen AB
    // When fixturen skickar distinct_from med Krockrollen AB:s id
    // Then står bolagets enda par i crm.organization_distinctions, och G2 är grönt med oförändrade assertioner
    const bolagetsPar = await withAdmin(async (db) => (await db.query<{ name: string; variant_name: string }>(
      `SELECT o.name, d.variant_name FROM crm.organization_distinctions d
       JOIN crm.organizations o ON o.id = d.organization_id AND o.company_id = d.company_id
       WHERE d.company_id = $1 ORDER BY o.name, d.variant_name`,
      [vart.id])).rows.map((rad) => [rad.name, rad.variant_name]));
    // krav: rollprovets fixtur skapade varianten utan distinct_from
    expect(bolagetsPar, 'rollprovets fixtur skapade varianten utan distinct_from').toEqual([['Krockrollen AB', 'Krockrollen']]);
  });
});

/** Vyns texter, ordagrant. Facit som literaler, aldrig ur koden. */
const RUBRIK = '<h3 class="factcard__head" id="personroller-rubrik" style="margin:14px 0 0">Roller i uppdrag</h3>';
const KOPPLA_SUMMARY = '<summary>Koppla till uppdrag</summary>';
const TOMT_VAL = 'Välj ett uppdrag och en roll. Inget sparades.';
const FORM_FEL = 'Något i formuläret gick inte att spara — kontrollera fälten (belopp med siffror, t.ex. 1234,50) och försök igen.';
const REDAN_KOPPLAD = 'Personen har redan den rollen i uppdraget. Inget nytt sparades.';
const REDAN_BORTTAGEN = 'Kopplingen fanns inte längre. Inget togs bort.';
const INGA_UPPDRAG = '<p class="hint">Det finns inga uppdrag i bolaget ännu.</p>';
const PRIVAT_TEXT = '<p class="hint">Personen är privat och kopplas inte till uppdrag.</p>';

describe('Roller i uppdrag i personhuvudet (9.1 V)', () => {
  let vart: Bolag;
  let granne: Bolag;
  let tomt: Bolag;
  let ua: ReturnType<typeof supertest.agent>;
  let uaTomt: ReturnType<typeof supertest.agent>;
  let org: string;
  let annanOrg: string;
  let privatOrg: string;
  let tomOrg: string;
  let anna: string;
  let bo: string;
  let per: string;
  let pia: string;
  let tomPerson: string;
  let alfa: string;
  let beta: string;
  let gamma: string;

  const relationssida = (bolagsId: string, orgId: string) => `/app/c/${bolagsId}/relations/${orgId}`;
  const personlage = (bolagsId: string, orgId: string, personId: string) =>
    `${relationssida(bolagsId, orgId)}?visa=allt&person=${personId}`;
  const sida = async (agent: ReturnType<typeof supertest.agent>, url: string) => {
    const s = await agent.get(url);
    expect(s.status, s.text.slice(0, 500)).toBe(200);
    return s.text;
  };
  /** Ett formulär till relationens rättningsrutt med handgreppet, som vyn skickar det. */
  const posta = (orgId: string, handgrepp: string, falt: Record<string, string>) =>
    ua.post(`${relationssida(vart.id, orgId)}/edit?handgrepp=${handgrepp}`).type('form').send(falt);
  const medFel = (back: string, text: string) => `${back}&fel=${encodeURIComponent(text)}`;

  beforeAll(async () => {
    vart = await bolag('roll-v');
    granne = await bolag('roll-v-granne');
    tomt = await bolag('roll-v-tomt');
    // Beta skapas först, så att listornas ordning kommer ur namnet och inte ur tiden.
    beta = await uppdrag(vart, 'Projekt Beta', 'Ramavtal Beta');
    alfa = await uppdrag(vart, 'Projekt Alfa', 'Ramavtal Alfa');
    gamma = await uppdrag(granne, 'Projekt Gamma', 'Ramavtal Gamma');
    org = await relation(vart, 'Vyrelationen AB');
    annanOrg = await relation(vart, 'Annan Vyrelation AB');
    privatOrg = await relation(vart, 'Privatrelationen');
    anna = await person(vart, org, 'Anna Vy', 'anna@vy.example');
    bo = await person(vart, org, 'Bo Vy', 'bo@vy.example');
    per = await person(vart, annanOrg, 'Per Annan', 'per@annan.example');
    pia = await person(vart, privatOrg, 'Pia Privat', undefined, 'privat');
    tomOrg = await relation(tomt, 'Tomma bolagets relation AB');
    tomPerson = await person(tomt, tomOrg, 'Tora Tom', 'tora@tomt.example');
    for (const [avtal, role] of [[beta, 'approver'], [alfa, 'steering_group'], [alfa, 'approver']] as const) {
      const r = await act(vart.user.token, vart.id, 'link_crm_person_contract', { person_id: anna, contract_id: avtal, role });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    ua = await inloggad(vart.user);
    uaTomt = await inloggad(tomt.user);
  });

  it('V0 grenvalet tar de två nya handgreppen och inga stavningsvarianter', () => {
    expect(parseEditTarget('uppdragsroll')).toBe('uppdragsroll');
    expect(parseEditTarget('uppdragsroll_bort')).toBe('uppdragsroll_bort');
    for (const fel of ['UPPDRAGSROLL', 'uppdragsroll ', 'uppdragsroll_BORT', 'constructor', ['uppdragsroll']]) {
      expect(parseEditTarget(fel), JSON.stringify(fel)).toBeNull();
    }
    expect(parseEditTarget('person')).toBe('person');
    expect(parseEditTarget('kundkort')).toBe('kundkort');
  });

  it('V1 en person med tre kopplingar: rubriken, raderna i ordning och ett Ta bort-formulär per rad', async () => {
    const huvud = personhuvudet(await sida(ua, personlage(vart.id, org, anna)));
    expect(huvud).toContain(RUBRIK);
    const rader = [...huvud.matchAll(/<span class="v">(Ramavtal [^<]*)<\/span>/g)].map((m) => m[1]);
    expect(rader).toEqual(['Ramavtal Alfa · godkännare', 'Ramavtal Alfa · styrgrupp', 'Ramavtal Beta · godkännare']);
    const bort = formular(huvud).filter((f) => f.action.endsWith('/edit?handgrepp=uppdragsroll_bort'));
    expect(bort.map((f) => [f.falt.person_id, f.falt.contract_id, f.falt.role])).toEqual([
      [anna, alfa, 'approver'], [anna, alfa, 'steering_group'], [anna, beta, 'approver'],
    ]);
    for (const f of bort) {
      expect(f.action).toBe(`${relationssida(vart.id, org)}/edit?handgrepp=uppdragsroll_bort`);
      expect(f.falt.back).toBe(`${relationssida(vart.id, org)}?visa=allt&amp;person=${anna}`);
      expect(f.text).toContain('>Ta bort</button>');
    }
    // Sektionen står efter Rätta personen och före vägen tillbaka till hela relationen.
    expect(huvud.indexOf('<summary>Rätta personen</summary>')).toBeGreaterThan(-1);
    expect(huvud.indexOf(RUBRIK)).toBeGreaterThan(huvud.indexOf('<summary>Rätta personen</summary>'));
    expect(huvud.indexOf('← Hela relationen')).toBeGreaterThan(huvud.indexOf(RUBRIK));

    const utanPerson = await sida(ua, `${relationssida(vart.id, org)}?visa=allt`);
    expect(utanPerson).not.toContain('personroller-rubrik');
    expect(utanPerson).not.toContain('Roller i uppdrag');
  });

  it('V2 en person utan kopplingar: rubriken och formuläret med bolagets uppdrag och de fem rollerna', async () => {
    const huvud = personhuvudet(await sida(ua, personlage(vart.id, org, bo)));
    expect(huvud).toContain(RUBRIK);
    expect(huvud).not.toContain('handgrepp=uppdragsroll_bort');
    expect(huvud).toContain(KOPPLA_SUMMARY);
    expect(huvud).not.toContain('<details class="rattaform" open');
    const koppla = formular(huvud).filter((f) => f.action.endsWith('/edit?handgrepp=uppdragsroll'));
    expect(koppla).toHaveLength(1);
    const form = koppla[0]!;
    expect(form.action).toBe(`${relationssida(vart.id, org)}/edit?handgrepp=uppdragsroll`);
    expect(form.falt).toEqual({ back: `${relationssida(vart.id, org)}?visa=allt&amp;person=${bo}`, person_id: bo });
    expect(form.text).not.toContain('required');
    expect(lista(form.text, 'contract_id')).toEqual({
      varden: ['', alfa, beta],
      texter: ['Välj uppdrag…', 'Ramavtal Alfa (Projekt Alfa)', 'Ramavtal Beta (Projekt Beta)'],
    });
    expect(huvud).not.toContain(gamma);
    expect(huvud).not.toContain('Ramavtal Gamma');
    expect(lista(form.text, 'role')).toEqual({
      varden: ['', 'approver', 'steering_group', 'supplier_counterpart', 'reference', 'internal'],
      texter: ['Välj roll…', 'godkännare', 'styrgrupp', 'leverantörsmotpart', 'referens', 'intern'],
    });
    expect(form.text).toContain('<button class="btn btn--primary btn--sm" type="submit">Koppla</button>');
  });

  it('V3 koppla och ta bort genom vyn: tillbaka till personläget, raden finns och är sedan borta', async () => {
    const back = personlage(vart.id, org, bo);
    const falt = { back, person_id: bo, contract_id: alfa, role: 'reference' };
    const koppla = await posta(org, 'uppdragsroll', falt);
    expect(koppla.status, koppla.text).toBe(302);
    expect(koppla.headers.location).toBe(back);
    expect((await rader(vart.id)).some((r) => r.person_id === bo && r.contract_id === alfa && r.role === 'reference')).toBe(true);
    const utford = await withAdmin(async (db) => (await db.query<{ details: Record<string, unknown> }>(
      `SELECT details FROM audit_log WHERE company_id = $1 AND action = 'action.executed'
         AND entity_id = 'link_crm_person_contract' ORDER BY occurred_at DESC, id DESC LIMIT 1`, [vart.id])).rows);
    expect(utford[0]?.details).toMatchObject({ actor: 'human' });
    expect(personhuvudet(await sida(ua, back))).toContain('<span class="v">Ramavtal Alfa · referens</span>');

    const bort = await posta(org, 'uppdragsroll_bort', falt);
    expect(bort.status, bort.text).toBe(302);
    expect(bort.headers.location).toBe(back);
    expect((await rader(vart.id)).some((r) => r.person_id === bo && r.contract_id === alfa && r.role === 'reference')).toBe(false);
  });

  it('V4 vyns felvägar: tomt val, okänd roll, främmande person och uppdrag, dubbelklick, redan borttagen och bokföringsgränsen', async () => {
    const back = personlage(vart.id, org, bo);
    let fore = await rader(vart.id);

    const tomtVal = await posta(org, 'uppdragsroll', { back, person_id: bo, contract_id: '', role: 'approver' });
    expect(tomtVal.status, tomtVal.text).toBe(302);
    expect(tomtVal.headers.location).toBe(medFel(back, TOMT_VAL));
    expect(await rader(vart.id)).toEqual(fore);

    const okandRoll = await posta(org, 'uppdragsroll', { back, person_id: bo, contract_id: alfa, role: 'owner' });
    expect(okandRoll.status, okandRoll.text).toBe(302);
    expect(okandRoll.headers.location).toBe(medFel(back, FORM_FEL));
    expect(await rader(vart.id)).toEqual(fore);

    // En person i en annan relation i bolaget: relationens adress bär inte personen.
    const annanPerson = await posta(org, 'uppdragsroll', { back, person_id: per, contract_id: alfa, role: 'approver' });
    expect(annanPerson.status).toBe(404);
    expect(await rader(vart.id)).toEqual(fore);

    const grannensUppdrag = await posta(org, 'uppdragsroll', { back, person_id: bo, contract_id: gamma, role: 'approver' });
    expect(grannensUppdrag.status).toBe(404);
    expect(await rader(vart.id)).toEqual(fore);
    expect(await rader(granne.id)).toEqual([]);

    const forsta = await posta(org, 'uppdragsroll', { back, person_id: bo, contract_id: beta, role: 'internal' });
    expect(forsta.status, forsta.text).toBe(302);
    expect(forsta.headers.location).toBe(back);
    fore = await rader(vart.id);
    const andra = await posta(org, 'uppdragsroll', { back, person_id: bo, contract_id: beta, role: 'internal' });
    expect(andra.status, andra.text).toBe(302);
    expect(andra.headers.location).toBe(medFel(back, REDAN_KOPPLAD));
    expect(await rader(vart.id)).toEqual(fore);

    const borta = await posta(org, 'uppdragsroll_bort', { back, person_id: bo, contract_id: beta, role: 'reference' });
    expect(borta.status, borta.text).toBe(302);
    expect(borta.headers.location).toBe(medFel(back, REDAN_BORTTAGEN));
    expect(await rader(vart.id)).toEqual(fore);

    // Ett förfalskat formulär för den privata personen: gränsens skäl, inget skrivet.
    const privatBack = personlage(vart.id, privatOrg, pia);
    const privat = await posta(privatOrg, 'uppdragsroll', { back: privatBack, person_id: pia, contract_id: alfa, role: 'approver' });
    expect(privat.status, privat.text).toBe(302);
    expect(privat.headers.location).toBe(medFel(privatBack, SKAL_UPPDRAGSROLL));
    expect(await rader(vart.id)).toEqual(fore);
  });

  it('V5 ett bolag utan uppdrag: sektionen och Koppla till uppdrag finns, men i stället för formuläret en förklaring och ingen knapp', async () => {
    const huvud = personhuvudet(await sida(uaTomt, personlage(tomt.id, tomOrg, tomPerson)));
    expect(huvud).toContain(RUBRIK);
    expect(huvud).toContain(KOPPLA_SUMMARY);
    expect(huvud).toContain(INGA_UPPDRAG);
    expect(huvud).not.toContain('handgrepp=uppdragsroll"');
    expect(huvud).not.toContain('>Koppla</button>');
  });

  it('V6 en privat person: sektionen och Koppla till uppdrag finns, men i stället för formuläret gränsens förklaring', async () => {
    const huvud = personhuvudet(await sida(ua, personlage(vart.id, privatOrg, pia)));
    expect(huvud).toContain(RUBRIK);
    expect(huvud).toContain(KOPPLA_SUMMARY);
    expect(huvud).toContain(PRIVAT_TEXT);
    expect(huvud).not.toContain('handgrepp=uppdragsroll"');
    expect(huvud).not.toContain('name="contract_id"');
    expect(huvud).not.toContain('>Koppla</button>');
    // Grenen prövas före grenen utan uppdrag, och bolaget har uppdrag.
    expect(huvud).not.toContain(INGA_UPPDRAG);
  });
});

describe('dokumentet (9.1 D)', () => {
  it('D1 MCP_ACTIONS.md beskriver åtgärderna i ett eget avsnitt efter crm 8.2, utan underrubriker', async () => {
    const dok = await readFile(fileURLToPath(new URL('../../docs/MCP_ACTIONS.md', import.meta.url)), 'utf8');
    const RUBRIK_91 = '## Rollerna i uppdragen (crm 9.1)';
    const RUBRIK_82 = '## Gallringen rensar bara pekare till det som gallrats (crm 8.2)';
    expect(dok.split('\n').filter((rad) => rad === RUBRIK_91)).toHaveLength(1);
    const start = dok.indexOf(`\n${RUBRIK_91}\n`);
    expect(start).toBeGreaterThan(dok.indexOf(`\n${RUBRIK_82}\n`));
    expect(dok.indexOf(`\n${RUBRIK_82}\n`)).toBeGreaterThan(-1);
    const efter = dok.indexOf('\n## ', start + 1);
    const avsnitt = dok.slice(start + 1, efter === -1 ? undefined : efter);
    expect(avsnitt.split('\n').filter((rad) => rad.startsWith('###'))).toEqual([]);
    for (const term of [
      'link_crm_person_contract', 'unlink_crm_person_contract', 'human_required', 'created', 'removed',
      'contract_roles_moved', 'merge_crm_people', 'anonymize_party', 'privat_bokforingsgrans',
      'privat_person_uppdragsroll', 'set_crm_sfar', ...KODER,
    ]) {
      expect(avsnitt, term).toContain(`\`${term}\``);
    }
    expect(avsnitt).toContain('*Roller i uppdrag*');
  });
});
