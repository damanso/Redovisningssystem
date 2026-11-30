// Story 9.1, FR-42: rollerna i uppdragen — CRM-halvan av arkitekturens A-6.
//
// En person i relationsdatan kopplas till ett uppdrag (contracts.id) med en
// roll ur en sluten lista, så att systemet känner människorna kring uppdraget
// och inte bara deras namn som text. Uppdragshalvan (berättelse 9.2) läser
// kopplingarna; den här filen skriver dem.
//
// Tre regler bär modulen:
//
//   1. EN ROLL ÄR ETT OMDÖME. Bara en människa sätter den: båda åtgärderna är
//      kravManniska, och spärren sitter i executeAction före varje transaktion.
//   2. EN ENDA SKRIVVÄG. crm.contract_roles skrivs bara här: link och unlink
//      inne i åtgärdens transaktion, och flytten när två personer slås ihop
//      (anropad från mergePeople). Tabellen saknar UPDATE; en roll byts genom
//      att kopplingen tas bort och läggs om.
//   3. UPPDRAGET LÄSES, ÄNDRAS ALDRIG. contracts och projects läses som nyckel
//      och som val i vyn; uppdragsytans tabeller rörs inte.
//
// Bokföringsgränsen (migration 0103): en privat person har aldrig en roll i ett
// uppdrag. Kopplingen prövar regeln före skrivningen så att svaret blir
// begripligt; databasens trigger är den yttersta garanten.
import type { PoolClient } from 'pg';
import { NotFoundError } from '../lib/errors.js';
import { writeCrmAudit } from './crmRelations.js';
import { privatGransFel, PRIVAT_PERSON_SKAL } from './crmSfar.js';

/**
 * Rollerna i den slutna listan, i den ordning de visas och sorteras inom ett
 * uppdrag. Samma värden som CHECK-villkoret i migration 0103.
 */
export const CONTRACT_ROLES = ['approver', 'steering_group', 'supplier_counterpart', 'reference', 'internal'] as const;
export type ContractRole = (typeof CONTRACT_ROLES)[number];

export interface ContractRoleInput { person_id: string; contract_id: string; role: ContractRole }

/**
 * Slår upp personen och uppdraget i bolaget innan något skrivs: ett annat
 * bolags id ger 404, aldrig ett databasfel. Personen låses FOR SHARE (samma form
 * som crmPrivat och crmSfarByte), så att en samtidig sammanslagning eller ett
 * samtidigt sfärbyte, som båda håller personen FOR UPDATE, körs före eller
 * efter, aldrig mitt i.
 */
async function lasPersonOchUppdrag(
  client: PoolClient, companyId: string, input: ContractRoleInput,
): Promise<{ sfar: string }> {
  const person = await client.query<{ id: string; sfar: string }>(
    'SELECT id, sfar FROM crm.people WHERE company_id = $1 AND id = $2 FOR SHARE', [companyId, input.person_id]);
  if (!person.rows[0]) throw new NotFoundError('person');
  const uppdrag = await client.query(
    'SELECT id FROM contracts WHERE company_id = $1 AND id = $2', [companyId, input.contract_id]);
  if (!uppdrag.rows[0]) throw new NotFoundError('contract');
  return { sfar: person.rows[0].sfar };
}

/**
 * Kopplar en person till ett uppdrag med en roll. Samma koppling två gånger ger
 * en rad (primärnyckeln) och `created: false`, så ett dubbelklick är ofarligt
 * men syns. Auditraden skrivs bara när en rad faktiskt lades till, och bär bara
 * id och kod.
 */
export async function linkPersonContract(
  client: PoolClient, companyId: string, userId: string, input: ContractRoleInput,
): Promise<ContractRoleInput & { created: boolean }> {
  const { sfar } = await lasPersonOchUppdrag(client, companyId, input);
  // Efter uppslagen, så att ett annat bolags id alltid ger 404 och aldrig
  // avslöjar en sfär.
  if (sfar === 'privat') throw privatGransFel('privat_person_uppdragsroll', PRIVAT_PERSON_SKAL.uppdragsroll);
  // ON CONFLICT i stället för try/catch: ett fångat fel förgiftar transaktionen.
  const r = await client.query(
    `INSERT INTO crm.contract_roles (company_id, person_id, contract_id, role, created_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (company_id, person_id, contract_id, role) DO NOTHING`,
    [companyId, input.person_id, input.contract_id, input.role, userId]);
  const created = (r.rowCount ?? 0) > 0;
  if (created) {
    await writeCrmAudit(client, {
      companyId, userId, action: 'crm.contract_role_linked', entityType: 'person', entityId: input.person_id,
      details: { contract_id: input.contract_id, role: input.role },
    });
  }
  return { person_id: input.person_id, contract_id: input.contract_id, role: input.role, created };
}

/**
 * Tar bort en persons roll i ett uppdrag. En koppling som inte finns ger
 * `removed: false`; ett annat bolags id ger 404. Ingen gränskontroll: en privat
 * person kan inte ha en rad.
 */
export async function unlinkPersonContract(
  client: PoolClient, companyId: string, userId: string, input: ContractRoleInput,
): Promise<ContractRoleInput & { removed: boolean }> {
  await lasPersonOchUppdrag(client, companyId, input);
  const r = await client.query(
    `DELETE FROM crm.contract_roles
     WHERE company_id = $1 AND person_id = $2 AND contract_id = $3 AND role = $4`,
    [companyId, input.person_id, input.contract_id, input.role]);
  const removed = (r.rowCount ?? 0) > 0;
  if (removed) {
    await writeCrmAudit(client, {
      companyId, userId, action: 'crm.contract_role_unlinked', entityType: 'person', entityId: input.person_id,
      details: { contract_id: input.contract_id, role: input.role },
    });
  }
  return { person_id: input.person_id, contract_id: input.contract_id, role: input.role, removed };
}

/**
 * Sammanslagningen: kopierar den inslagna personens kopplingar till den
 * kvarvarande, med deras `created_by` och `created_at`. En koppling som båda
 * bar blir en rad genom primärnyckeln. Den inslagnas egna rader raderas inte
 * här; de går med personen genom kaskaden. Ingen egen auditrad: sammanslagningens
 * rad bär antalet. Svaret är antalet inlagda rader.
 */
export async function moveContractRolesOnMerge(
  client: PoolClient, companyId: string, keepId: string, mergeId: string,
): Promise<number> {
  const r = await client.query(
    `INSERT INTO crm.contract_roles (company_id, person_id, contract_id, role, created_by, created_at)
     SELECT company_id, $2, contract_id, role, created_by, created_at
     FROM crm.contract_roles WHERE company_id = $1 AND person_id = $3
     ON CONFLICT (company_id, person_id, contract_id, role) DO NOTHING`,
    [companyId, keepId, mergeId]);
  return r.rowCount ?? 0;
}

export interface PersonContractRole { contract_id: string; contract_name: string; role: ContractRole }

/**
 * Personens roller i uppdragen, för personhuvudet. Ordningen är total utan en
 * id-kolumn: uppdragets namn, dess id och rollens plats i den slutna listan.
 * För en person är paret (uppdrag, roll) unikt genom primärnyckeln.
 */
export async function listPersonContractRoles(
  client: PoolClient, companyId: string, personId: string,
): Promise<PersonContractRole[]> {
  const r = await client.query<PersonContractRole>(
    `SELECT r.contract_id, c.name AS contract_name, r.role
     FROM crm.contract_roles r
     JOIN contracts c ON c.id = r.contract_id AND c.company_id = r.company_id
     WHERE r.company_id = $1 AND r.person_id = $2
     ORDER BY c.name, c.id, array_position($3::text[], r.role)`,
    [companyId, personId, [...CONTRACT_ROLES]]);
  return r.rows;
}

export interface ContractChoice { id: string; name: string; project_name: string }

/**
 * Bolagets uppdrag som val i personhuvudets formulär, med projektets namn så
 * att två avtal med samma namn går att skilja åt. Alla avtal, också avslutade:
 * en koppling till ett avslutat uppdrag är fortfarande sann historik.
 */
export async function listContractChoices(client: PoolClient, companyId: string): Promise<ContractChoice[]> {
  const r = await client.query<ContractChoice>(
    `SELECT c.id, c.name, p.name AS project_name
     FROM contracts c
     JOIN projects p ON p.id = c.project_id AND p.company_id = c.company_id
     WHERE c.company_id = $1
     ORDER BY c.name, c.id`,
    [companyId]);
  return r.rows;
}
