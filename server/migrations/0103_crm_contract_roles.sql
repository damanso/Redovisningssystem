-- Story 9.1, FR-42: en person i relationen kopplas till ett uppdrag med en roll.
--
-- Leverabelregistrets godkännare och mottagare ska kunna peka på verkliga
-- personer i crm.people i stället för namn som text. Arkitekturen (A-6) delar
-- kravet i två halvor, och den här filen är CRM-halvan: vem som har vilken roll
-- i vilket uppdrag. Frågan «vem godkänner leverabeln» besvaras sedan ur den här
-- tabellen i berättelse 9.2. Rollerna är en sluten lista: godkännare,
-- styrgrupp, leverantörsmotpart, referens och intern.
--
-- Kategori: ÄGD. Rollen är ett omdöme som bara en människa fäller, genom
-- link_crm_person_contract och unlink_crm_person_contract (kravManniska). Samma
-- sorts omdöme som crm.person_distinctions (migration 0061), och därmed samma
-- regel: en koppling läggs till eller tas bort, den skrivs aldrig om. Därför har
-- app SELECT, INSERT och DELETE men aldrig UPDATE. En sammanslagning av personer
-- flyttar kopplingarna med INSERT och låter kaskaden ta den inslagnas rader.
--
-- Kopplingen dör med personen eller uppdraget genom de sammansatta nycklarna
-- (ON DELETE CASCADE). GDPR-raderingen raderar personerna, så kaskaden tar deras
-- kopplingar i samma sats. Raden bär inga namn och ingen fritext, bara id:n och
-- rollens kod.
--
-- Uppdraget är contracts.id, samma nyckel som uppdragsytans tabeller bär.
-- Uppdragsytans tabeller rörs inte: filen använder bara nyckeln
-- contracts_id_company_uk från migration 0064 som mål för den sammansatta FK:n.
--
-- Filen är ADDITIV: en ny tabell, ett index, RLS och GRANT. Ingen befintlig
-- tabell rörs, och andra körningen är ett no-op.

-- Hellre avbruten migration än kö bakom en lång läsning.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS crm.contract_roles (
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  person_id   uuid NOT NULL,
  contract_id uuid NOT NULL,
  role        text NOT NULL
                CONSTRAINT contract_roles_role_ck
                CHECK (role IN ('approver', 'steering_group', 'supplier_counterpart', 'reference', 'internal')),
  created_by  uuid REFERENCES public.users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- Raden identifieras av sina fyra värden: samma koppling kan bara finnas en
  -- gång, och ON CONFLICT i skrivvägarna landar här.
  CONSTRAINT contract_roles_pkey PRIMARY KEY (company_id, person_id, contract_id, role),
  CONSTRAINT contract_roles_person_fk FOREIGN KEY (person_id, company_id)
    REFERENCES crm.people (id, company_id) ON DELETE CASCADE,
  CONSTRAINT contract_roles_contract_fk FOREIGN KEY (contract_id, company_id)
    REFERENCES contracts (id, company_id) ON DELETE CASCADE
);

-- Kaskaden från uppdraget och 9.2:s uppslag «personerna med rollen i
-- uppdraget». Personens kaskad och sammanslagningen går på primärnyckelns början.
CREATE INDEX IF NOT EXISTS contract_roles_contract_idx
  ON crm.contract_roles (company_id, contract_id);

COMMENT ON TABLE crm.contract_roles IS
  'Kategori: ÄGD — en persons roll i ett uppdrag ur den slutna listan (FR-42). Ett omdöme som bara en människa sätter genom link_crm_person_contract och unlink_crm_person_contract; läggs till eller tas bort, skrivs aldrig om. Dör med personen eller uppdraget.';

ALTER TABLE crm.contract_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.contract_roles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS contract_roles_select ON crm.contract_roles;
CREATE POLICY contract_roles_select ON crm.contract_roles FOR SELECT
  USING (public.app_has_company_access(company_id));
DROP POLICY IF EXISTS contract_roles_insert ON crm.contract_roles;
CREATE POLICY contract_roles_insert ON crm.contract_roles FOR INSERT
  WITH CHECK (public.app_has_company_access(company_id));
DROP POLICY IF EXISTS contract_roles_delete ON crm.contract_roles;
CREATE POLICY contract_roles_delete ON crm.contract_roles FOR DELETE
  USING (public.app_has_company_access(company_id));
-- Ingen UPDATE, varken policy eller GRANT: en koppling ändras inte, den tas
-- bort och läggs om.
GRANT SELECT, INSERT, DELETE ON crm.contract_roles TO app;
