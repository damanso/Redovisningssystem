// Story 9.1, FR-42: en person i relationen kopplas till ett uppdrag med en roll.
//
// Leverabelregistrets godkännare och mottagare ska kunna peka på verkliga
// personer i crm.people i stället för namn som text. Arkitekturen (A-6) delar
// kravet i två halvor; den här filen är CRM-halvan, och svaret på «vem godkänner
// leverabeln» byggs på den i berättelse 9.2.
//
// En roll i ett uppdrag är ett omdöme som bara en människa sätter. Därför bär
// båda åtgärderna `kravManniska`, och spärren sitter i executeAction så att REST,
// MCP och vyn omfattas. Tabellen crm.contract_roles skrivs bara här: av
// linkPersonContract och unlinkPersonContract, och av moveContractRolesOnMerge
// när två personer slås ihop. Uppdragets tabeller läses (contracts som
// nyckelmål och val, projects för namnet) och ändras aldrig.
import type { PoolClient } from 'pg';
import { NotFoundError } from '../lib/errors.js';
import { writeCrmAudit } from './crmRelations.js';

/**
 * Den slutna rollistan, i samma ordning som tabellens CHECK-villkor (migration
 * 0103). Registret bygger sitt schema av den och vyn sina val; ordningen är
 * också sorteringen för roller inom ett uppdrag.
 */
export const CONTRACT_ROLES = Object.freeze(
  ['approver', 'steering_group', 'supplier_counterpart', 'reference', 'internal'] as const,
);
export type ContractRole = typeof CONTRACT_ROLES[number];
export interface ContractRoleInput { person_id: string; contract_id: string; role: ContractRole }

/**
 * Personen och uppdraget slås upp i bolaget innan något skrivs: ett annat
 * bolags id ger 404, aldrig ett databasfel och aldrig ett tyst nej. Personen
 * låses `FOR SHARE`, så att en samtidig sammanslagning (som håller personen
 * `FOR UPDATE`) körs före eller efter, aldrig mitt i.
 */
async function assertPersonAndContract(client: PoolClient, companyId: string, input: ContractRoleInput): Promise<void> {
  const p = await client.query('SELECT id FROM crm.people WHERE company_id = $1 AND id = $2 FOR SHARE',
    [companyId, input.person_id]);
  if (!p.rows[0]) throw new NotFoundError('person');
  const c = await client.query('SELECT id FROM contracts WHERE company_id = $1 AND id = $2',
    [companyId, input.contract_id]);
  if (!c.rows[0]) throw new NotFoundError('contract');
}

/**
 * Kopplar personen till uppdraget med rollen. Samma koppling två gånger ger en
 * rad genom primärnyckeln och svaret `created: false`, så ett dubbelklick är
 * ofarligt men ändå synligt. Auditraden skrivs bara när en rad lades till, och
 * bär bara id och kod: loggen överlever både gallring och GDPR-radering.
 */
export async function linkPersonContract(
  client: PoolClient, companyId: string, userId: string, input: ContractRoleInput,
): Promise<ContractRoleInput & { created: boolean }> {
  await assertPersonAndContract(client, companyId, input);
  // ON CONFLICT i stället för ett fångat fel: ett fångat INSERT-fel förgiftar
  // transaktionen (lärdom 2).
  const r = await client.query(
    `INSERT INTO crm.contract_roles (company_id, person_id, contract_id, role, created_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (company_id, person_id, contract_id, role) DO NOTHING`,
    [companyId, input.person_id, input.contract_id, input.role, userId],
  );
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
 * Tar bort personens roll i uppdraget. En koppling som inte finns ger
 * `removed: false` och ingen auditrad; ett annat bolags id ger 404, också här.
 * En roll byts genom att tas bort och läggas om, eftersom tabellen saknar UPDATE.
 */
export async function unlinkPersonContract(
  client: PoolClient, companyId: string, userId: string, input: ContractRoleInput,
): Promise<ContractRoleInput & { removed: boolean }> {
  await assertPersonAndContract(client, companyId, input);
  const r = await client.query(
    `DELETE FROM crm.contract_roles
     WHERE company_id = $1 AND person_id = $2 AND contract_id = $3 AND role = $4`,
    [companyId, input.person_id, input.contract_id, input.role],
  );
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
 * Sammanslagningens flytt: den inslagna personens kopplingar kopieras till den
 * kvarvarande med sitt `created_by` och `created_at`. En koppling som båda bar
 * blir en rad genom primärnyckeln. Den inslagnas egna rader raderas inte här;
 * de går med personen genom kaskaden. Ger antalet inlagda rader, som
 * sammanslagningens auditrad bär; ingen egen auditrad.
 */
export async function moveContractRolesOnMerge(
  client: PoolClient, companyId: string, keepId: string, mergeId: string,
): Promise<number> {
  const r = await client.query(
    `INSERT INTO crm.contract_roles (company_id, person_id, contract_id, role, created_by, created_at)
     SELECT company_id, $2, contract_id, role, created_by, created_at
     FROM crm.contract_roles WHERE company_id = $1 AND person_id = $3
     ON CONFLICT (company_id, person_id, contract_id, role) DO NOTHING`,
    [companyId, keepId, mergeId],
  );
  return r.rowCount ?? 0;
}
