// Story 9.1, FR-42: en person i crm.people kopplas till ett uppdrag med en roll
// ur den slutna listan (godkännare, styrgrupp, leverantörsmotpart, referens,
// intern), så att systemet känner människorna kring uppdraget och inte bara
// deras namn som text.
//
// Risken provet täcker är fem sätt att få fel människor kring ett uppdrag: en
// roll som en agent sätter (rollen är ett omdöme som bara en människa fäller),
// en koppling som dubbleras eller tappas när två personer slås ihop, en koppling
// som överlever att personen GDPR-raderas, ett annat bolags person eller uppdrag
// som går att koppla, och en roll utanför listan eller utan svensk etikett.
//
// Lagren: katalogen (kolumner, villkor, index, RLS, policyer, rättigheter och
// kommentar), HTTP genom åtgärderna med supertest och ett agent-token,
// tabellerna som rollen app och som ägare, och den inloggade vyn
// (personhuvudet på relationssidan). Varje negativ kontroll är en ren funktion
// här i filen som får ett planterat fel, aldrig en planterad rad i drift.
// Facit står som literaler i provet, aldrig importerat ur koden som prövas.
import pg, { type QueryResultRow } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.js';
import { pool } from '../src/db/pool.js';
import { harStatusEtikett, statusChip, statusEtikett } from '../src/http/view/html.js';
import { api, createCompany, registerUser, withAdmin, type TestUser } from './helpers.js';

interface Bolag { user: TestUser; id: string; agent: string }
type Lasare = <T extends QueryResultRow>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
interface Rollrad { person_id: string; contract_id: string; role: string; created_by: string | null; created_at: string }

/** En användare med ett eget bolag och ett agent-token. */
async function bolag(prefix: string): Promise<Bolag> {
  const user = await registerUser(prefix);
  const id = await createCompany(user.token, `Roller ${prefix}`);
  const token = await api.post(`/api/companies/${id}/agent-tokens`)
    .set('Authorization', `Bearer ${user.token}`).send({ name: 'agent' });
  expect(token.status, JSON.stringify(token.body)).toBe(201);
  return { user, id, agent: token.body.token as string };
}

const act = (token: string, bolagsId: string, namn: string, indata: Record<string, unknown>) =>
  api.post(`/api/companies/${bolagsId}/actions/${namn}`).set('Authorization', `Bearer ${token}`).send(indata);

/** Människans anrop som ska lyckas; ger åtgärdens resultat. */
async function ok(b: Bolag, namn: string, indata: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await act(b.user.token, b.id, namn, indata);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.result as Record<string, unknown>;
}

/** Ett uppdrag: ett projekt och ett avtal på det. Ger avtalets id. */
async function uppdrag(b: Bolag, projektnamn: string, avtalsnamn: string): Promise<string> {
  const projekt = await ok(b, 'create_project', { name: projektnamn });
  expect(typeof projekt.id, JSON.stringify(projekt)).toBe('string');
  const avtal = await ok(b, 'create_contract', { project_id: projekt.id, name: avtalsnamn });
  expect(typeof avtal.id, JSON.stringify(avtal)).toBe('string');
  return avtal.id as string;
}

async function relation(b: Bolag, namn: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await ok(b, 'upsert_crm_organization', { name: namn, ...extra });
  expect(typeof r.id, JSON.stringify(r)).toBe('string');
  return r.id as string;
}

async function person(b: Bolag, org: string, namn: string, epost?: string): Promise<string> {
  const r = await ok(b, 'upsert_crm_person', { name: namn, organization_id: org, ...(epost ? { email: epost } : {}) });
  expect(typeof r.id, JSON.stringify(r)).toBe('string');
  return r.id as string;
}

/** Ägaren lägger en koppling direkt i tabellen, förbi åtgärderna. */
async function agarKoppling(bolagsId: string, personId: string, avtalId: string, roll: string): Promise<void> {
  await withAdmin((db) => db.query(
    'INSERT INTO crm.contract_roles (company_id, person_id, contract_id, role) VALUES ($1, $2, $3, $4)',
    [bolagsId, personId, avtalId, roll]));
}

/** Bolagets kopplingar som ägaren ser dem, sorterade på person, uppdrag och roll. */
async function rader(bolagsId: string): Promise<Rollrad[]> {
  return withAdmin(async (db) => (await db.query<Rollrad>(
    `SELECT person_id::text, contract_id::text, role, created_by::text, created_at::text
     FROM crm.contract_roles WHERE company_id = $1 ORDER BY person_id, contract_id, role`, [bolagsId])).rows);
}

/** Par (uppdrag, roll) i en ordning som inte beror på hur de lästes. */
const sorteradePar = (par: ReadonlyArray<[string, string]>): Array<[string, string]> =>
  [...par].sort((a, b) => `${a[0]}|${a[1]}`.localeCompare(`${b[0]}|${b[1]}`));

/** En persons kopplingar som par (uppdrag, roll), sorterade. */
async function parAv(bolagsId: string, personId: string): Promise<Array<[string, string]>> {
  return sorteradePar((await rader(bolagsId)).filter((r) => r.person_id === personId)
    .map((r): [string, string] => [r.contract_id, r.role]));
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

/** Människans godkännande av en köpost (202 med approval.id) i sitt bolag. */
async function godkann(b: Bolag, svar: { status: number; body: { approval?: { id?: string } } }) {
  expect(svar.status, JSON.stringify(svar.body)).toBe(202);
  const r = await api.post(`/api/companies/${b.id}/approvals/${svar.body.approval!.id}/approve`)
    .set('Authorization', `Bearer ${b.user.token}`).send({});
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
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

/** Rollernas svenska etiketter. Facit står här som literal, aldrig ur koden som prövas. */
const ROLLER: Readonly<Record<string, string>> = {
  approver: 'godkännare', steering_group: 'styrgrupp', supplier_counterpart: 'leverantörsmotpart',
  reference: 'referens', internal: 'intern',
};
const ROLLKODER = ['approver', 'steering_group', 'supplier_counterpart', 'reference', 'internal'];

/**
 * En brist för varje kod som saknar etikett, vars text skiljer sig från facit,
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
      brister.push(`${kod} har etiketten «${statusEtikett(kod)}», facit «${etikett ?? '(saknas i facit)'}»`);
    }
    // Etiketten är det sista i chippen, direkt efter glyfen: `…</span>godkännare</span>`.
    if (etikett === undefined || !statusChip(kod).value.includes(`>${etikett}</span>`)) {
      brister.push(`${kod} visar inte «${etikett ?? '(saknas i facit)'}» i chippen`);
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
  let alfa: string;
  let beta: string;
  let grannensAvtal: string;
  beforeAll(async () => {
    vart = await bolag('roll-m');
    granne = await bolag('roll-m-granne');
    org = await relation(vart, 'Rollkatalogen AB');
    anna = await person(vart, org, 'Anna Katalog', 'anna@rollkatalogen.example');
    bo = await person(vart, org, 'Bo Katalog', 'bo@rollkatalogen.example');
    alfa = await uppdrag(vart, 'Projekt Katalog Alfa', 'Avtal Katalog Alfa');
    beta = await uppdrag(vart, 'Projekt Katalog Beta', 'Avtal Katalog Beta');
    grannensAvtal = await uppdrag(granne, 'Grannens projekt', 'Grannens avtal');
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
      // En koppling skrivs aldrig om: den tas bort och läggs om. Ingen UPDATE.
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
    expect(koder).toEqual(ROLLKODER);
    expect(etikettbrister(koder, ROLLER)).toEqual([]);
    for (const kod of koder) {
      expect(harStatusEtikett(kod), kod).toBe(true);
      expect(statusEtikett(kod)).toBe(ROLLER[kod]);
      expect(statusChip(kod).value).toContain(`>${ROLLER[kod]}</span>`);
    }
  });

  it('M4 negativ kontroll: en planterad kod utan etikett och ett fel facit fälls', () => {
    expect(etikettbrister(ROLLKODER, ROLLER)).toEqual([]);
    const brister = etikettbrister([...ROLLKODER, 'owner'], { ...ROLLER, approver: 'godkänd' });
    expect(brister.some((b) => b.includes('owner')), JSON.stringify(brister)).toBe(true);
    expect(brister.some((b) => b.includes('approver')), JSON.stringify(brister)).toBe(true);
    expect(brister.filter((b) => !b.includes('owner') && !b.includes('approver'))).toEqual([]);
  });

  it('M5 grannen ser inga rader, app kan inte ändra en rad, och villkoren fäller fel roll, dubblett och främmande uppdrag', async () => {
    await agarKoppling(vart.id, anna, alfa, 'approver');
    const rakna = async (las: Lasare) => (await las<{ n: number }>(
      'SELECT count(*)::int AS n FROM crm.contract_roles WHERE company_id = $1', [vart.id])).rows[0]!.n;
    expect(await asUser(vart.user.userId, vart.id, rakna)).toBe(1);
    expect(await asUser(granne.user.userId, vart.id, rakna)).toBe(0);
    await expect(asUser(vart.user.userId, vart.id, (las) => las(
      "UPDATE crm.contract_roles SET role = 'internal' WHERE company_id = $1", [vart.id]))).rejects.toThrow(/permission denied/);
    await expect(agarKoppling(vart.id, anna, alfa, 'owner')).rejects.toThrow(/contract_roles_role_ck/);
    await expect(agarKoppling(vart.id, anna, alfa, 'approver')).rejects.toThrow(/contract_roles_pkey/);
    await expect(agarKoppling(vart.id, anna, grannensAvtal, 'approver')).rejects.toThrow(/contract_roles_contract_fk/);
    expect((await rader(vart.id)).map((r) => [r.person_id, r.contract_id, r.role])).toEqual([[anna, alfa, 'approver']]);
    expect(await rader(granne.id)).toEqual([]);
  });

  it('M6 en raderad person och ett raderat uppdrag tar sina kopplingar med sig, andras står kvar', async () => {
    const cilla = await person(vart, org, 'Cilla Kaskad', 'cilla@rollkatalogen.example');
    await agarKoppling(vart.id, cilla, alfa, 'reference');
    await agarKoppling(vart.id, cilla, beta, 'internal');
    await agarKoppling(vart.id, bo, beta, 'steering_group');
    await withAdmin((db) => db.query('DELETE FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, cilla]));
    expect(await parAv(vart.id, cilla)).toEqual([]);
    expect(await parAv(vart.id, bo)).toEqual([[beta, 'steering_group']]);

    const gamma = await uppdrag(vart, 'Projekt Katalog Gamma', 'Avtal Katalog Gamma');
    await agarKoppling(vart.id, bo, gamma, 'approver');
    await withAdmin((db) => db.query('DELETE FROM contracts WHERE company_id = $1 AND id = $2', [vart.id, gamma]));
    expect(await parAv(vart.id, bo)).toEqual([[beta, 'steering_group']]);
    expect(await parAv(vart.id, anna)).toEqual([[alfa, 'approver']]);
  });

  it('M7 en GDPR-raderad kunds personer tar sina kopplingar med sig, en annan relations person står kvar', async () => {
    const kund = await api.post(`/api/companies/${vart.id}/customers`)
      .set('Authorization', `Bearer ${vart.user.token}`).send({ name: 'Raderas Roll AB' });
    expect(kund.status, JSON.stringify(kund.body)).toBe(201);
    const kundId = kund.body.customer.id as string;
    const raderas = await relation(vart, 'Raderas Roll AB', { customer_id: kundId });
    const stannar = await relation(vart, 'Stannar Roll AB');
    const dora = await person(vart, raderas, 'Dora Raderas', 'dora@raderas.example');
    const erik = await person(vart, stannar, 'Erik Stannar', 'erik@stannar.example');
    await agarKoppling(vart.id, dora, beta, 'approver');
    await agarKoppling(vart.id, erik, beta, 'approver');
    await godkann(vart, await act(vart.user.token, vart.id, 'anonymize_party', { party_type: 'customer', party_id: kundId }));
    expect(await parAv(vart.id, dora)).toEqual([]);
    expect(await parAv(vart.id, erik)).toEqual([[beta, 'approver']]);
  });
});

const ATGARDERNA = ['link_crm_person_contract', 'unlink_crm_person_contract'];

/** De fyra måtten som «innan något skrivs» mäts på, i bolaget. */
interface Matt { kopplingar: number; crmAudit: number; utforda: number; koposter: number }
async function matt(bolagsId: string): Promise<Matt> {
  return withAdmin(async (db) => (await db.query<Matt>(
    `SELECT (SELECT count(*)::int FROM crm.contract_roles WHERE company_id = $1) AS kopplingar,
            (SELECT count(*)::int FROM crm.audit_log WHERE company_id = $1) AS "crmAudit",
            (SELECT count(*)::int FROM audit_log WHERE company_id = $1 AND action = 'action.executed'
               AND entity_id = ANY($2::text[])) AS utforda,
            (SELECT count(*)::int FROM action_approvals WHERE company_id = $1) AS koposter`,
    [bolagsId, ATGARDERNA])).rows[0]!);
}

/** Bolagets rader i crm.audit_log för en händelse, äldst först. */
async function crmAuditrader(bolagsId: string, handelse: string) {
  return withAdmin(async (db) => (await db.query<{ entity_type: string; entity_id: string; details: unknown }>(
    `SELECT entity_type, entity_id, details FROM crm.audit_log
     WHERE company_id = $1 AND action = $2 ORDER BY occurred_at, id`, [bolagsId, handelse])).rows);
}

/** Bokföringens rader `action.executed` för en åtgärd, som aktörer, äldst först. */
async function utforda(bolagsId: string, atgard: string): Promise<string[]> {
  return withAdmin(async (db) => (await db.query<{ actor: string }>(
    `SELECT details->>'actor' AS actor FROM audit_log
     WHERE company_id = $1 AND action = 'action.executed' AND entity_id = $2 ORDER BY occurred_at, id`,
    [bolagsId, atgard])).rows.map((r) => r.actor));
}

/** Ett agentanrops utfall: svaret och måtten före och efter. */
interface Utfall { status: number; error: unknown; fore: Matt; efter: Matt }

/**
 * En brist för ett svar som inte är 403, ett fel som inte är human_required och
 * varje mått som ändrats. Rent, ingen databas.
 */
function manniskobrister(utfall: readonly Utfall[]): string[] {
  const brister: string[] = [];
  utfall.forEach((u, i) => {
    if (u.status !== 403) brister.push(`anrop ${i}: svaret är ${u.status}, inte 403`);
    if (u.error !== 'human_required') brister.push(`anrop ${i}: felet är ${JSON.stringify(u.error)}, inte human_required`);
    for (const matt of ['kopplingar', 'crmAudit', 'utforda', 'koposter'] as const) {
      if (u.efter[matt] !== u.fore[matt]) brister.push(`anrop ${i}: ${matt} gick från ${u.fore[matt]} till ${u.efter[matt]}`);
    }
  });
  return brister;
}

describe('åtgärderna kopplar och tar bort (9.1 A)', () => {
  let vart: Bolag;
  let granne: Bolag;
  let anna: string;
  let alfa: string;
  let grannensPerson: string;
  let grannensAvtal: string;
  const agentensUtfall: Utfall[] = [];
  beforeAll(async () => {
    vart = await bolag('roll-a');
    granne = await bolag('roll-a-granne');
    const org = await relation(vart, 'Rollåtgärden AB');
    anna = await person(vart, org, 'Anna Åtgärd', 'anna@rollatgarden.example');
    alfa = await uppdrag(vart, 'Projekt Åtgärd', 'Avtal Åtgärd');
    const grannensOrg = await relation(granne, 'Grannens relation AB');
    grannensPerson = await person(granne, grannensOrg, 'Gustav Granne', 'gustav@granne.example');
    grannensAvtal = await uppdrag(granne, 'Grannens projekt', 'Grannens avtal');
  });

  it('A1 en människa kopplar: raden, svaret, domänens auditrad med bara id och kod, och åtgärden i bokföringens logg', async () => {
    const r = await act(vart.user.token, vart.id, 'link_crm_person_contract', { person_id: anna, contract_id: alfa, role: 'approver' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.result).toEqual({ person_id: anna, contract_id: alfa, role: 'approver', created: true });
    expect((await rader(vart.id)).map((x) => [x.person_id, x.contract_id, x.role, x.created_by]))
      .toEqual([[anna, alfa, 'approver', vart.user.userId]]);
    expect(await crmAuditrader(vart.id, 'crm.contract_role_linked')).toEqual([
      { entity_type: 'person', entity_id: anna, details: { contract_id: alfa, role: 'approver' } },
    ]);
    expect(await utforda(vart.id, 'link_crm_person_contract')).toEqual(['human']);
  });

  it('A2 samma koppling igen ger created: false och fortfarande en rad; en andra roll i samma uppdrag ger två', async () => {
    const igen = await ok(vart, 'link_crm_person_contract', { person_id: anna, contract_id: alfa, role: 'approver' });
    expect(igen).toEqual({ person_id: anna, contract_id: alfa, role: 'approver', created: false });
    expect(await parAv(vart.id, anna)).toEqual([[alfa, 'approver']]);
    expect(await crmAuditrader(vart.id, 'crm.contract_role_linked')).toHaveLength(1);
    const andra = await ok(vart, 'link_crm_person_contract', { person_id: anna, contract_id: alfa, role: 'steering_group' });
    expect(andra).toEqual({ person_id: anna, contract_id: alfa, role: 'steering_group', created: true });
    expect(await parAv(vart.id, anna)).toEqual([[alfa, 'approver'], [alfa, 'steering_group']]);
    expect(await crmAuditrader(vart.id, 'crm.contract_role_linked')).toHaveLength(2);
  });

  it('A3 borttagningen tar raden och skriver en auditrad; igen ger removed: false och ingen ny rad', async () => {
    const bort = await ok(vart, 'unlink_crm_person_contract', { person_id: anna, contract_id: alfa, role: 'approver' });
    expect(bort).toEqual({ person_id: anna, contract_id: alfa, role: 'approver', removed: true });
    expect(await parAv(vart.id, anna)).toEqual([[alfa, 'steering_group']]);
    expect(await crmAuditrader(vart.id, 'crm.contract_role_unlinked')).toEqual([
      { entity_type: 'person', entity_id: anna, details: { contract_id: alfa, role: 'approver' } },
    ]);
    const igen = await ok(vart, 'unlink_crm_person_contract', { person_id: anna, contract_id: alfa, role: 'approver' });
    expect(igen).toEqual({ person_id: anna, contract_id: alfa, role: 'approver', removed: false });
    expect(await crmAuditrader(vart.id, 'crm.contract_role_unlinked')).toHaveLength(1);
    expect(await utforda(vart.id, 'unlink_crm_person_contract')).toEqual(['human', 'human']);
  });

  it('A4 agentens koppling och borttagning med giltigt indata ger 403 human_required, och inget av de fyra måtten rör sig', async () => {
    const anrop: Array<[string, Record<string, unknown>]> = [
      ['link_crm_person_contract', { person_id: anna, contract_id: alfa, role: 'approver' }],
      ['unlink_crm_person_contract', { person_id: anna, contract_id: alfa, role: 'steering_group' }],
    ];
    for (const [namn, indata] of anrop) {
      const fore = await matt(vart.id);
      const r = await act(vart.agent, vart.id, namn, indata);
      const efter = await matt(vart.id);
      expect(r.status, `${namn}: ${JSON.stringify(r.body)}`).toBe(403);
      expect(r.body.error, namn).toBe('human_required');
      expect(efter, namn).toEqual(fore);
      agentensUtfall.push({ status: r.status, error: r.body.error, fore, efter });
    }
    expect(await parAv(vart.id, anna)).toEqual([[alfa, 'steering_group']]);
  });

  it('A5 en roll utanför listan, saknad roll, en extra nyckel och ett id som inte är en uuid ger 400 utan skrivning', async () => {
    const fall: Array<[string, Record<string, unknown>]> = [
      ['rollen owner', { person_id: anna, contract_id: alfa, role: 'owner' }],
      ['rollen Approver', { person_id: anna, contract_id: alfa, role: 'Approver' }],
      ['tom roll', { person_id: anna, contract_id: alfa, role: '' }],
      ['saknad roll', { person_id: anna, contract_id: alfa }],
      ['extra nyckeln company_id', { person_id: anna, contract_id: alfa, role: 'approver', company_id: granne.id }],
      ['person_id x', { person_id: 'x', contract_id: alfa, role: 'approver' }],
    ];
    const fore = await matt(vart.id);
    for (const [namn, indata] of fall) {
      const r = await act(vart.user.token, vart.id, 'link_crm_person_contract', indata);
      expect(r.status, `${namn}: ${JSON.stringify(r.body)}`).toBe(400);
      expect(r.body.error, namn).toBe('validation_error');
    }
    expect(await matt(vart.id)).toEqual(fore);
  });

  it('A6 eget bolag ger 200; grannens person, grannens uppdrag och grannens token mot vårt bolag ger 404 och skriver inget', async () => {
    const egen = await ok(vart, 'link_crm_person_contract', { person_id: anna, contract_id: alfa, role: 'reference' });
    expect(egen.created).toBe(true);
    const vartFore = await rader(vart.id);
    const grannensFore = await rader(granne.id);
    const fall: Array<[string, string, string, Record<string, unknown>]> = [
      ['grannens person', vart.user.token, 'link_crm_person_contract',
        { person_id: grannensPerson, contract_id: alfa, role: 'approver' }],
      ['grannens uppdrag', vart.user.token, 'link_crm_person_contract',
        { person_id: anna, contract_id: grannensAvtal, role: 'approver' }],
      ['borttagning med grannens person', vart.user.token, 'unlink_crm_person_contract',
        { person_id: grannensPerson, contract_id: alfa, role: 'reference' }],
      ['grannens token mot vårt bolag', granne.user.token, 'link_crm_person_contract',
        { person_id: anna, contract_id: alfa, role: 'internal' }],
    ];
    for (const [namn, token, atgard, indata] of fall) {
      const r = await act(token, vart.id, atgard, indata);
      expect(r.status, `${namn}: ${JSON.stringify(r.body)}`).toBe(404);
    }
    expect(await rader(vart.id)).toEqual(vartFore);
    expect(await rader(granne.id)).toEqual(grannensFore);
    expect(grannensFore).toEqual([]);
  });

  it('A7 negativ kontroll: A4:s verkliga utfall ger inga brister, ett planterat agentutfall med 200 och en rad fälls', () => {
    expect(agentensUtfall).toHaveLength(2);
    expect(manniskobrister(agentensUtfall)).toEqual([]);
    const fore = agentensUtfall[0]!.fore;
    const planterat: Utfall = { status: 200, error: undefined, fore, efter: { ...fore, kopplingar: fore.kopplingar + 1 } };
    const brister = manniskobrister([planterat]);
    expect(brister.some((b) => b.includes('200')), JSON.stringify(brister)).toBe(true);
    expect(brister.some((b) => b.includes('kopplingar')), JSON.stringify(brister)).toBe(true);
  });
});

describe('sammanslagningen flyttar kopplingarna (9.1 G)', () => {
  let vart: Bolag;
  let c1: string;
  let c2: string;
  const koppla = (personId: string, avtal: string, roll: string) =>
    ok(vart, 'link_crm_person_contract', { person_id: personId, contract_id: avtal, role: roll });
  beforeAll(async () => {
    vart = await bolag('roll-g');
    c1 = await uppdrag(vart, 'Projekt Flytt Ett', 'Avtal Flytt Ett');
    c2 = await uppdrag(vart, 'Projekt Flytt Två', 'Avtal Flytt Två');
  });

  it('G1 merge_crm_people genom kön: den kvarvarande har exakt tre kopplingar, den inslagnas följer med sitt ursprung, och antalet står i svaret och auditraden', async () => {
    const org = await relation(vart, 'Flyttbolaget AB');
    const k = await person(vart, org, 'Karl Flytt', 'karl@flyttbolaget.example');
    const p = await person(vart, org, 'Karl F');
    await koppla(k, c1, 'approver');
    await koppla(p, c1, 'approver');
    await koppla(p, c1, 'steering_group');
    await koppla(p, c2, 'reference');
    const pFore = (await rader(vart.id)).filter((r) => r.person_id === p);
    expect(pFore).toHaveLength(3);

    const svar = await godkann(vart, await act(vart.user.token, vart.id, 'merge_crm_people', { keep_id: k, merge_id: p }));
    expect(svar.result?.contract_roles_moved, JSON.stringify(svar)).toBe(2);

    expect(await parAv(vart.id, k)).toEqual(sorteradePar([[c1, 'approver'], [c1, 'steering_group'], [c2, 'reference']]));
    expect(await parAv(vart.id, p)).toEqual([]);
    expect(await withAdmin(async (db) => (await db.query(
      'SELECT id FROM crm.people WHERE company_id = $1 AND id = $2', [vart.id, p])).rows)).toEqual([]);
    const kEfter = (await rader(vart.id)).filter((r) => r.person_id === k);
    for (const flyttad of pFore.filter((r) => !(r.contract_id === c1 && r.role === 'approver'))) {
      const rad = kEfter.find((r) => r.contract_id === flyttad.contract_id && r.role === flyttad.role);
      expect(rad, `${flyttad.contract_id} ${flyttad.role}`).toBeDefined();
      expect([rad?.created_by, rad?.created_at]).toEqual([flyttad.created_by, flyttad.created_at]);
    }
    const audit = await crmAuditrader(vart.id, 'crm.people_merged');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity_type: 'person', entity_id: k, details: { merged_id: p, contract_roles_moved: 2 } });
  });

  it('G2 merge_crm_organizations med två namnlösa personer med samma namn: kopplingarna hamnar på den kvarvarande utan dubbletter', async () => {
    const behall = await relation(vart, 'Rollkrock AB');
    const dubblett = await relation(vart, 'Rollkrock');
    const kvar = await person(vart, behall, 'Lisa Krock');
    const inslagen = await person(vart, dubblett, 'Lisa Krock');
    expect(kvar).not.toBe(inslagen);
    await koppla(kvar, c1, 'internal');
    await koppla(inslagen, c1, 'internal');
    await koppla(inslagen, c2, 'reference');

    await godkann(vart, await act(vart.user.token, vart.id, 'merge_crm_organizations', { keep_id: behall, merge_id: dubblett }));
    expect(await parAv(vart.id, kvar)).toEqual(sorteradePar([[c1, 'internal'], [c2, 'reference']]));
    expect(await parAv(vart.id, inslagen)).toEqual([]);
  });
});
