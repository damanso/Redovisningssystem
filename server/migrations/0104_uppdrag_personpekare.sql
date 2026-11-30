-- Story 9.2, FR-42: uppdragets godkännare och leverablernas mottagare pekar på
-- verkliga personer i crm.people, så att frågan «vem godkänner leverabel X»
-- besvaras ur systemet och inte ur en text som ingen person står bakom.
--
-- Arkitekturens A-6 delar kravet i två halvor. 0103 var CRM-halvan (rollerna i
-- crm.contract_roles). Det här är uppdragshalvan: tre pekare och två
-- styrgruppsmarkeringar.
--
--   * contracts.godkannare_person_id och godkannare_eskalering_person_id pekar
--     på avtalets godkännare och eskaleringsgodkännaren med sista ordet, och
--     contracts.godkannare_ar_styrgruppen säger att godkännaren är styrgruppen
--     som helhet. Bara koppla_godkannare sätter dem, efter rollregeln, och de
--     nollas när importen ändrar godkännartexten.
--   * uppdrag_leverabel_handelse.mottagare_person_id och
--     mottagare_ar_styrgruppen kopieras ur avtalets pekare när händelsen skrivs.
--
-- Textfälten godkannare, godkannare_eskalering och mottagare står kvar som
-- historik. Inget av dem tas bort eller döps om.
--
-- Pekarna dör inte med personen, de nollas: ON DELETE SET NULL med en
-- kolumnlista. Nyckeln är sammansatt med company_id, och utan kolumnlistan
-- hade Postgres också satt company_id till NULL och fällt raderingen.
--
-- Händelsetabellen förblir append-only, och blir strängare än förut. En
-- radering av en person ger en UPDATE av pekaren genom nyckeln, och 0068:s
-- avslutsspärr fällde varje UPDATE i ett avslutat uppdrag. anonymizeParty
-- stänger kundens projekt innan personerna raderas, så utan ändringen hade
-- varje GDPR-radering av en mottagare stoppats. Därför bär en ny trigger UPDATE
-- och släpper bara den uppdatering som nollar mottagare_person_id och lämnar
-- allt annat orört, också för ägaren. 0068:s trigger behåller INSERT och
-- DELETE. app har fortfarande bara SELECT och INSERT, och filen rör inga
-- rättigheter. Avtalets pekare får en egen avslutsspärr som också släpper
-- nollningen.
--
-- Pekarna är de första nycklarna från bokföringen in i relationsdatan.
-- Bokföringsgränsen täcker dem därför: ett uppdrag pekar aldrig på en privat
-- person, och en utpekad person blir aldrig privat. Rollregeln räcker inte
-- ensam, eftersom en roll kan tas bort efter kopplingen och personen därefter
-- bli privat. Tre triggrar på en egen funktion bär regeln, i 0103:s mönster;
-- vagrar_skrivning_pa_avslutat(), crm.uppdragsroll_utanfor_privat() och den
-- delade gränsfunktionen ur 0087–0089 rörs inte.
--
-- Inga index: avtalen och händelserna är få per bolag, och ingen läsväg söker
-- på pekaren utom raderingen och gränsens trigger.
--
-- Filen är ADDITIV och idempotent: fem kolumner, fem namngivna villkor,
-- kommentarer, tre funktioner och fem nya triggrar plus en ersatt. Nya kolumner
-- med en konstant standard skriver inte om några rader.

-- Hellre avbruten migration än kö bakom en lång läsning.
SET LOCAL lock_timeout = '5s';

ALTER TABLE contracts
  ADD COLUMN IF NOT EXISTS godkannare_person_id uuid,
  ADD COLUMN IF NOT EXISTS godkannare_eskalering_person_id uuid,
  ADD COLUMN IF NOT EXISTS godkannare_ar_styrgruppen boolean NOT NULL DEFAULT false;

ALTER TABLE uppdrag_leverabel_handelse
  ADD COLUMN IF NOT EXISTS mottagare_person_id uuid,
  ADD COLUMN IF NOT EXISTS mottagare_ar_styrgruppen boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contracts_godkannare_person_fk') THEN
    ALTER TABLE contracts ADD CONSTRAINT contracts_godkannare_person_fk
      FOREIGN KEY (godkannare_person_id, company_id) REFERENCES crm.people (id, company_id)
      ON DELETE SET NULL (godkannare_person_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contracts_godkannare_eskalering_person_fk') THEN
    ALTER TABLE contracts ADD CONSTRAINT contracts_godkannare_eskalering_person_fk
      FOREIGN KEY (godkannare_eskalering_person_id, company_id) REFERENCES crm.people (id, company_id)
      ON DELETE SET NULL (godkannare_eskalering_person_id);
  END IF;
  -- En godkännare är en person eller styrgruppen, aldrig båda.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contracts_godkannare_pekare_ck') THEN
    ALTER TABLE contracts ADD CONSTRAINT contracts_godkannare_pekare_ck
      CHECK (NOT (godkannare_person_id IS NOT NULL AND godkannare_ar_styrgruppen));
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uppdrag_leverabel_handelse_mottagare_person_fk') THEN
    ALTER TABLE uppdrag_leverabel_handelse ADD CONSTRAINT uppdrag_leverabel_handelse_mottagare_person_fk
      FOREIGN KEY (mottagare_person_id, company_id) REFERENCES crm.people (id, company_id)
      ON DELETE SET NULL (mottagare_person_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uppdrag_leverabel_handelse_mottagare_pekare_ck') THEN
    ALTER TABLE uppdrag_leverabel_handelse ADD CONSTRAINT uppdrag_leverabel_handelse_mottagare_pekare_ck
      CHECK (NOT (mottagare_person_id IS NOT NULL AND mottagare_ar_styrgruppen));
  END IF;
END
$$;

COMMENT ON COLUMN contracts.godkannare_person_id IS
  'BASELINE: pekaren till avtalets godkännare, en person med rollen approver i uppdraget; sätts bara av koppla_godkannare och nollas när godkännartexten ändras eller personen raderas.';
COMMENT ON COLUMN contracts.godkannare_eskalering_person_id IS
  'BASELINE: pekaren till eskaleringsgodkännaren med sista ordet, en person med rollen approver eller steering_group i uppdraget; sätts bara av koppla_godkannare och nollas när godkännar- eller eskaleringstexten ändras eller personen raderas.';
COMMENT ON COLUMN contracts.godkannare_ar_styrgruppen IS
  'BASELINE: avtalets godkännare är styrgruppen som helhet, alla personer med rollen steering_group i uppdraget; sätts bara av koppla_godkannare och nollas när godkännar- eller eskaleringstexten ändras.';
COMMENT ON COLUMN uppdrag_leverabel_handelse.mottagare_person_id IS
  'ÄGD, append-only: mottagarens person enligt avtalets pekare när händelsen skrevs; nollas bara när personen raderas.';
COMMENT ON COLUMN uppdrag_leverabel_handelse.mottagare_ar_styrgruppen IS
  'ÄGD, append-only: mottagaren var styrgruppen enligt avtalets markering när händelsen skrevs.';

-- Händelsetabellen: en UPDATE går igenom bara när den nollar pekaren mot en
-- person och lämnar resten av raden orörd. Det är nyckelns ON DELETE SET NULL,
-- som Postgres kör som tabellens ägare och därför når radtriggrarna. Allt annat
-- fälls, också för ägaren.
CREATE OR REPLACE FUNCTION uppdrag_handelse_bara_pekaren_nollas() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.mottagare_person_id IS NOT NULL AND NEW.mottagare_person_id IS NULL
     AND (to_jsonb(NEW) - 'mottagare_person_id') = (to_jsonb(OLD) - 'mottagare_person_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'uppdrag_leverabel_handelse är append-only — bara pekaren mot en raderad person nollas';
END
$$;

-- CREATE OR REPLACE TRIGGER (Postgres 14 och senare) gör filen idempotent utan
-- DROP TRIGGER.
CREATE OR REPLACE TRIGGER uppdrag_leverabel_handelse_bara_pekaren_nollas
  BEFORE UPDATE ON uppdrag_leverabel_handelse
  FOR EACH ROW EXECUTE FUNCTION uppdrag_handelse_bara_pekaren_nollas();

-- 0068:s avslutsspärr, samma namn och samma funktion, utan UPDATE: den nya
-- triggern ovan bär UPDATE. INSERT och DELETE i ett avslutat uppdrag fälls som
-- förut.
CREATE OR REPLACE TRIGGER uppdrag_leverabel_handelse_vagrar_avslutat
  BEFORE INSERT OR DELETE ON uppdrag_leverabel_handelse
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();

-- Avtalets pekare i ett avslutat uppdrag: husets regel 4 ur 0068, i 0097:s
-- form. En ny pekare och ett byte av styrgruppsmarkeringen fälls, men en
-- nollning av en pekare går alltid igenom, så att en radering av en person
-- aldrig stoppas av ett avslutat uppdrag. Kolumnerna står inte i 0097:s lista,
-- och den triggern rörs inte.
CREATE OR REPLACE FUNCTION contracts_pekare_vagrar_avslutat() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.godkannare_person_id IS NOT NULL
        AND NEW.godkannare_person_id IS DISTINCT FROM OLD.godkannare_person_id)
     OR (NEW.godkannare_eskalering_person_id IS NOT NULL
        AND NEW.godkannare_eskalering_person_id IS DISTINCT FROM OLD.godkannare_eskalering_person_id)
     OR NEW.godkannare_ar_styrgruppen IS DISTINCT FROM OLD.godkannare_ar_styrgruppen THEN
    IF EXISTS (
      SELECT 1 FROM projects p
       WHERE p.id = NEW.project_id AND p.company_id = NEW.company_id AND p.status = 'closed'
    ) THEN
      RAISE EXCEPTION 'uppdraget är avslutat — avtalets godkännarpekare på % går inte att skriva', TG_TABLE_NAME;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE TRIGGER contracts_pekare_vagrar_avslutat
  BEFORE UPDATE OF godkannare_person_id, godkannare_eskalering_person_id, godkannare_ar_styrgruppen ON contracts
  FOR EACH ROW EXECUTE FUNCTION contracts_pekare_vagrar_avslutat();

-- Bokföringsgränsen för pekarna. En pekare mot en privat person kan bara
-- uppstå på två sätt: en pekare sätts (INSERT eller UPDATE av contracts, INSERT
-- i händelsetabellen), eller en utpekad person blir privat (UPDATE av
-- crm.people). De tre triggrarna nedan täcker båda, oavsett skrivväg.
--
-- Personen läses på id och prövas EFTER låset, aldrig med villkoret i WHERE
-- (0088:s och 0103:s regel). Grenarna för avtalet och händelsen låser personen
-- FOR SHARE, och ett sfärbyte håller personens rad, så under READ COMMITTED
-- ser den som kommer sist den förras utfall. OLD läses bara i ett eget block
-- för UPDATE: SQL lovar inte att AND utvärderas från vänster.
--
-- Personens trigger är utan kolumnlista och utan WHEN, av 0103:s skäl: provet
-- som spelar upp 0087 baklänges tar bort crm.people.sfar utan CASCADE.
CREATE OR REPLACE FUNCTION crm.uppdragspekare_utanfor_privat() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  personens_sfar text;
  gammal_godkannare uuid;
  gammal_eskalering uuid;
BEGIN
  IF TG_TABLE_NAME = 'contracts' THEN
    IF TG_OP = 'UPDATE' THEN
      gammal_godkannare := OLD.godkannare_person_id;
      gammal_eskalering := OLD.godkannare_eskalering_person_id;
    END IF;
    IF NEW.godkannare_person_id IS NOT NULL AND NEW.godkannare_person_id IS DISTINCT FROM gammal_godkannare THEN
      SELECT p.sfar INTO personens_sfar FROM crm.people p
       WHERE p.id = NEW.godkannare_person_id AND p.company_id = NEW.company_id
       FOR SHARE;
      IF personens_sfar = 'privat' THEN
        RAISE EXCEPTION 'ett uppdrag kan inte peka på en privat person';
      END IF;
    END IF;
    IF NEW.godkannare_eskalering_person_id IS NOT NULL
       AND NEW.godkannare_eskalering_person_id IS DISTINCT FROM gammal_eskalering THEN
      SELECT p.sfar INTO personens_sfar FROM crm.people p
       WHERE p.id = NEW.godkannare_eskalering_person_id AND p.company_id = NEW.company_id
       FOR SHARE;
      IF personens_sfar = 'privat' THEN
        RAISE EXCEPTION 'ett uppdrag kan inte peka på en privat person';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'uppdrag_leverabel_handelse' THEN
    IF NEW.mottagare_person_id IS NOT NULL THEN
      SELECT p.sfar INTO personens_sfar FROM crm.people p
       WHERE p.id = NEW.mottagare_person_id AND p.company_id = NEW.company_id
       FOR SHARE;
      IF personens_sfar = 'privat' THEN
        RAISE EXCEPTION 'ett uppdrag kan inte peka på en privat person';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'people' THEN
    IF NEW.sfar = 'privat' AND OLD.sfar IS DISTINCT FROM 'privat' THEN
      IF EXISTS (SELECT 1 FROM public.contracts c
                  WHERE c.company_id = NEW.company_id
                    AND (c.godkannare_person_id = NEW.id OR c.godkannare_eskalering_person_id = NEW.id))
         OR EXISTS (SELECT 1 FROM public.uppdrag_leverabel_handelse h
                     WHERE h.company_id = NEW.company_id AND h.mottagare_person_id = NEW.id) THEN
        RAISE EXCEPTION 'en person som ett uppdrag pekar på kan inte bli privat';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE TRIGGER contracts_pekare_privat_utanfor_bokforingen
  BEFORE INSERT OR UPDATE OF godkannare_person_id, godkannare_eskalering_person_id ON contracts
  FOR EACH ROW EXECUTE FUNCTION crm.uppdragspekare_utanfor_privat();

CREATE OR REPLACE TRIGGER uppdrag_leverabel_handelse_pekare_privat_utanfor_bokforingen
  BEFORE INSERT ON uppdrag_leverabel_handelse
  FOR EACH ROW EXECUTE FUNCTION crm.uppdragspekare_utanfor_privat();

-- Personen: varje UPDATE, utan kolumnlista (se ovan).
CREATE OR REPLACE TRIGGER people_pekare_privat_utanfor_bokforingen
  BEFORE UPDATE ON crm.people
  FOR EACH ROW EXECUTE FUNCTION crm.uppdragspekare_utanfor_privat();
