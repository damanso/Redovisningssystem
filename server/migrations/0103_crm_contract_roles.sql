-- Story 9.1, FR-42: en person i relationsdatan kopplas till ett uppdrag med en
-- roll ur en sluten lista.
--
-- Arkitekturens A-6 delar kravet i två halvor. Det här är CRM-halvan: vem kring
-- ett uppdrag är godkännare, styrgrupp, leverantörsmotpart, referens eller
-- intern, uttryckt som en pekare från en verklig person i crm.people i stället
-- för ett namn som text. Uppdragshalvan (berättelse 9.2) läser kopplingarna för
-- att kunna besvara «vem godkänner leverabeln» ur systemet.
--
-- Kategori: ÄGD. Rollen är ett omdöme som bara en människa sätter, genom
-- link_crm_person_contract och unlink_crm_person_contract. Samma regel som
-- crm.person_distinctions (migration 0061): ett omdöme läggs till eller tas bort,
-- det skrivs aldrig om. Därför har app SELECT, INSERT och DELETE men aldrig
-- UPDATE. En roll byts genom att kopplingen tas bort och läggs om.
--
-- Kopplingen dör med personen eller uppdraget (ON DELETE CASCADE på båda de
-- sammansatta nycklarna). GDPR-raderingen raderar personerna och tar därmed
-- deras kopplingar; sammanslagningen flyttar dem före raderingen av den
-- inslagna personen (services/crmMerge.ts).
--
-- Uppdraget identifieras av contracts.id, samma nyckel som uppdragsytans
-- tabeller bär. Uppdragsytans tabeller rörs inte: bara nyckeln
-- contracts_id_company_uk från 0064 används som mål.
--
-- Nyckeln mot contracts är relationsdatans andra väg in i bokföringen, efter
-- kundkopplingen crm.organizations.customer_id (0087–0089). Bokföringsgränsen
-- täcker därför också den: en privat person har aldrig en roll i ett uppdrag,
-- och en person med en roll blir aldrig privat. Två triggrar på en egen funktion
-- sist i filen bär regeln; den delade gränsfunktionen ur 0087–0089 rörs inte.
--
-- Filen är ADDITIV: en ny tabell, ett index, RLS, GRANT, en ny funktion och två
-- nya triggrar. Ingen befintlig tabell skrivs om, och andra körningen är ett no-op.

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
  -- Kriteriets «unikt (company_id, person_id, contract_id, role)». Raden
  -- identifieras av sina fyra värden; samma koppling två gånger blir en rad.
  CONSTRAINT contract_roles_pkey PRIMARY KEY (company_id, person_id, contract_id, role),
  CONSTRAINT contract_roles_person_fk FOREIGN KEY (person_id, company_id)
    REFERENCES crm.people (id, company_id) ON DELETE CASCADE,
  CONSTRAINT contract_roles_contract_fk FOREIGN KEY (contract_id, company_id)
    REFERENCES contracts (id, company_id) ON DELETE CASCADE
);

-- Kaskaden från uppdraget och 9.2:s uppslag «personerna med rollen i uppdraget».
-- Personens kaskad och sammanslagningen går på primärnyckelns början.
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
-- Ingen policy och ingen rättighet för att ändra en rad: en koppling ändras
-- inte, den tas bort och läggs om.
GRANT SELECT, INSERT, DELETE ON crm.contract_roles TO app;

-- Bokföringsgränsen för rollkopplingen. En privat person med en roll kan bara
-- uppstå på två sätt: en INSERT i crm.contract_roles, eller en UPDATE som gör
-- en person privat. De två triggrarna nedan täcker båda, oavsett skrivväg.
--
-- En egen funktion, inte den delade gränsfunktionen ur 0087–0089: den delade
-- tas bort utan CASCADE i provet som spelar upp 0087 baklänges, och en trigger
-- till på den hade fällt den satsen.
--
-- Personens trigger är utan kolumnlista och utan WHEN: en kolumnlista eller ett
-- villkor på kolumnen sfar gör triggern beroende av kolumnen, som samma prov tar
-- bort utan CASCADE. Därför fångar den varje UPDATE av en person, och villkoret
-- står i funktionen. Utan byte till privat görs ingen fråga.
--
-- Låsen: INSERT-grenen läser personen FOR SHARE, och ett sfärbyte håller
-- personens rad. De väntar därför på varandra, och under READ COMMITTED ser den
-- som kommer sist den förras utfall. Främmande nyckeln tar bara FOR KEY SHARE,
-- som inte krockar med en UPDATE av sfar; därför låser funktionen själv
-- (samma skäl som 0088).
CREATE OR REPLACE FUNCTION crm.uppdragsroll_utanfor_privat() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  personens_sfar text;
BEGIN
  IF TG_TABLE_NAME = 'contract_roles' THEN
    -- Personen läses på id och prövas EFTER låset, aldrig med villkoret i WHERE
    -- (0088:s regel): en rad vars synliga version inte uppfyller villkoret låses
    -- inte alls, och då väntar ingen på ett samtidigt sfärbyte.
    SELECT p.sfar INTO personens_sfar FROM crm.people p
     WHERE p.id = NEW.person_id AND p.company_id = NEW.company_id
     FOR SHARE;
    IF personens_sfar = 'privat' THEN
      RAISE EXCEPTION 'en privat person kan inte ha en roll i ett uppdrag';
    END IF;
  ELSIF TG_TABLE_NAME = 'people' THEN
    IF NEW.sfar = 'privat' AND OLD.sfar IS DISTINCT FROM 'privat' THEN
      IF EXISTS (SELECT 1 FROM crm.contract_roles r
                  WHERE r.company_id = NEW.company_id AND r.person_id = NEW.id) THEN
        RAISE EXCEPTION 'en person med en roll i ett uppdrag kan inte bli privat';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- CREATE OR REPLACE TRIGGER (Postgres 14 och senare) gör filen idempotent utan
-- DROP TRIGGER, som tar ACCESS EXCLUSIVE på crm.people (0089:s skäl).
CREATE OR REPLACE TRIGGER contract_roles_privat_utanfor_bokforingen
  BEFORE INSERT ON crm.contract_roles
  FOR EACH ROW EXECUTE FUNCTION crm.uppdragsroll_utanfor_privat();

-- Personen: varje UPDATE, utan kolumnlista (se ovan).
CREATE OR REPLACE TRIGGER people_roller_privat_utanfor_bokforingen
  BEFORE UPDATE ON crm.people
  FOR EACH ROW EXECUTE FUNCTION crm.uppdragsroll_utanfor_privat();
