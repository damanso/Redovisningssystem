-- Story 8.1 (FR-8, FR-11, B-17): avslutet låser historiken, och slutkopian
-- färdigställs ändå. Fyra delar, additiva och idempotenta:
--
--   1. `vagrar_skrivning_pa_avslutat()` ersätts. Mot 0068 har den tre tillägg:
--      (a) ett snävt undantag för registerkopians köpost. Avslutet köar
--          slutkopian före stängningen, och Hermes skriver den i ett senare
--          svep; utan undantaget hade kvittensen fällts av triggern, och kopian
--          hade aldrig kunnat färdigställas utan handpåläggning (NFR-3).
--      (b) Vid UPDATE prövas BÅDA kopplingarna till uppdraget, den gamla och
--          den nya, för varje tabell. 0068 gjorde det bara för receipts och
--          time_entries; för övriga lästes bara NEW, så en rad kunde lyftas
--          bort från ett avslutat uppdrag genom att byta avtal.
--      (c) Statusen läses ur projektraden låst FOR SHARE, och låset står till
--          commit. Avslutet tar FOR UPDATE och set_project_status en UPDATE på
--          samma rad, och båda krockar med FOR SHARE: en skrivning väntar ut en
--          stängning som inte är committad och läser sedan `closed`, och
--          stängningen väntar ut varje skrivning som redan pågår. Utan låset såg
--          en samtidig skrivning `active` och kunde committas efter avslutet.
--   2. Triggern läggs på `uppdrag_anteckning`, som saknade den. Anteckningsloggen
--      är historik som allt annat i modulen.
--   3. Triggern läggs på `contracts.project_id`: avtalets koppling till
--      uppdraget är historikens koppling, och ett avtal flyttas varken ut ur
--      eller in i ett avslutat uppdrag (samma regel som (b)).
--   4. `contracts.avslutat_med_oppna` får en kolumnkommentar: fryst historik,
--      fylld av avslutet, och av Story 8.2 med de öppna leverablerna.
--
-- Ingen tabell, kolumn, policy eller rättighet ändras. `uppdrag_beslut` (B-1:
-- avslutets ja skrivs efter stängningen), `uppdrag_dokument` och
-- `uppdrag_dokumentrot` (cache med bara project_id, som läses och skrivs också
-- för avslutade uppdrag) får ingen trigger.

CREATE OR REPLACE FUNCTION vagrar_skrivning_pa_avslutat() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  rad           record;
  projekt_ids   uuid[];
  projektstatus text;
  stangt        boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN rad := OLD; ELSE rad := NEW; END IF;

  -- Uppdragen raden hör till. Vid UPDATE både den gamla och den nya kopplingen:
  -- en rad får varken föras in i eller lyftas bort från ett avslutat uppdrag.
  IF TG_TABLE_NAME = 'contracts' THEN
    -- Bara `UPDATE OF project_id` (del 3).
    projekt_ids := ARRAY[OLD.project_id, NEW.project_id];
  ELSIF TG_TABLE_NAME IN ('receipts', 'time_entries') THEN
    IF TG_OP = 'UPDATE' THEN
      SELECT array_agg(c.project_id) INTO projekt_ids
        FROM contract_parts cp JOIN contracts c ON c.id = cp.contract_id
       WHERE cp.id IN (NEW.contract_part_id, OLD.contract_part_id);
    ELSE
      SELECT array_agg(c.project_id) INTO projekt_ids
        FROM contract_parts cp JOIN contracts c ON c.id = cp.contract_id
       WHERE cp.id = rad.contract_part_id;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    -- contract_parts + uppdrag_*-tabellerna
    SELECT array_agg(c.project_id) INTO projekt_ids
      FROM contracts c
     WHERE c.id IN (OLD.contract_id, NEW.contract_id);
  ELSE
    SELECT array_agg(c.project_id) INTO projekt_ids
      FROM contracts c
     WHERE c.id = rad.contract_id;
  END IF;

  -- Statusen ur de låsta projektraderna, i id-ordning (del 1c). Efter en
  -- låsväntan ger FOR SHARE radens senaste committade version, så en stängning
  -- som just committats läses som `closed`.
  FOR projektstatus IN
    SELECT p.status FROM projects p WHERE p.id = ANY (projekt_ids) ORDER BY p.id FOR SHARE
  LOOP
    IF projektstatus = 'closed' THEN stangt := true; END IF;
  END LOOP;

  IF stangt THEN
    -- Story 8.1: undantaget för registerkopians köpost. Det yttre villkoret
    -- prövar bara tabell och operation; funktionen delas av sjutton tabeller,
    -- och plpgsql lovar ingen ordning i ett AND, så versionen läses ur
    -- `to_jsonb(OLD)` först här inne. En direkt fältläsning hade kunnat ge
    -- «record has no field» på en tabell utan kolumnen i stället för undantaget nedan.
    IF TG_TABLE_NAME = 'uppdrag_referens' AND TG_OP = 'UPDATE' THEN
      -- Tillåtelselistan i architecture.md B-17: bara köpostens ko_status,
      -- ko_fel, forsok och extern_id får ändras, och bara på en köpost med
      -- fryst version. Raden jämförs hel utan de fyra kolumnerna, så att en ny
      -- kolumn aldrig släpps igenom av misstag. Inget annat släpps.
      IF to_jsonb(OLD) ->> 'registerkopia_id' IS NOT NULL
         AND (to_jsonb(NEW) - ARRAY['ko_status', 'ko_fel', 'forsok', 'extern_id'])
           = (to_jsonb(OLD) - ARRAY['ko_status', 'ko_fel', 'forsok', 'extern_id']) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'uppdraget är avslutat — % på % går inte att skriva', TG_OP, TG_TABLE_NAME;
  END IF;

  RETURN rad;
END
$$;

DROP TRIGGER IF EXISTS uppdrag_anteckning_vagrar_avslutat ON uppdrag_anteckning;
CREATE TRIGGER uppdrag_anteckning_vagrar_avslutat
  BEFORE INSERT OR UPDATE OR DELETE ON uppdrag_anteckning
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();

-- Avtalets koppling till uppdraget. Avtalets övriga kolumner skrivs som förut
-- (0095 och 0097 spärrar baselinens kolumner själva).
DROP TRIGGER IF EXISTS contracts_projekt_vagrar_avslutat ON contracts;
CREATE TRIGGER contracts_projekt_vagrar_avslutat
  BEFORE UPDATE OF project_id ON contracts
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();

COMMENT ON COLUMN contracts.avslutat_med_oppna IS
  'FRYST HISTORIK. Leverablerna som stod öppna vid avslutet, frysta av avsluta_uppdrag i samma transaktion som stängningen och aldrig omskrivna. Tom array = avslutat utan öppna leverabler; NULL = aldrig avslutat genom åtgärden. Story 8.2 fyller den med de öppna leverablerna enligt Davids beslut 2026-10-07.';
