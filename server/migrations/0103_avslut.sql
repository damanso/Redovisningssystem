-- Story 8.1 (FR-8, FR-11, B-17): avslutet låser historiken, och slutkopian
-- färdigställs ändå. Tre delar, additiva och idempotenta:
--
--   1. `vagrar_skrivning_pa_avslutat()` ersätts med samma kropp som i 0068 och
--      ett enda tillägg: ett snävt undantag för registerkopians köpost. Avslutet
--      köar slutkopian före stängningen, och Hermes skriver den i ett senare
--      svep; utan undantaget hade kvittensen fällts av triggern, och kopian hade
--      aldrig kunnat färdigställas utan handpåläggning (NFR-3).
--   2. Triggern läggs på `uppdrag_anteckning`, som saknade den. Anteckningsloggen
--      är historik som allt annat i modulen.
--   3. `contracts.avslutat_med_oppna` får en kolumnkommentar: fryst historik,
--      fylld av avslutet, och av Story 8.2 med de öppna leverablerna.
--
-- Ingen tabell, kolumn, policy eller rättighet ändras. `uppdrag_beslut` (B-1:
-- avslutets ja skrivs efter stängningen), `uppdrag_dokument` och
-- `uppdrag_dokumentrot` (cache med bara project_id, som läses och skrivs också
-- för avslutade uppdrag) får ingen trigger.

CREATE OR REPLACE FUNCTION vagrar_skrivning_pa_avslutat() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  rad       record;
  avtal_ids uuid[];
  stangt    boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN rad := OLD; ELSE rad := NEW; END IF;

  IF TG_TABLE_NAME IN ('receipts', 'time_entries') THEN
    IF TG_OP = 'UPDATE' THEN
      SELECT array_agg(cp.contract_id) INTO avtal_ids
        FROM contract_parts cp
       WHERE cp.id IN (NEW.contract_part_id, OLD.contract_part_id);
    ELSE
      SELECT array_agg(cp.contract_id) INTO avtal_ids
        FROM contract_parts cp
       WHERE cp.id = rad.contract_part_id;
    END IF;
  ELSE
    -- contract_parts + uppdrag_*-tabellerna
    avtal_ids := ARRAY[rad.contract_id];
  END IF;

  IF avtal_ids IS NULL OR array_length(avtal_ids, 1) IS NULL THEN
    RETURN rad;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM contracts c
      JOIN projects p ON p.id = c.project_id
     WHERE c.id = ANY (avtal_ids)
       AND p.status = 'closed'
  ) INTO stangt;

  IF COALESCE(stangt, false) THEN
    -- Story 8.1: undantaget för registerkopians köpost. Det yttre villkoret
    -- prövar bara tabell och operation; funktionen delas av sexton tabeller,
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

COMMENT ON COLUMN contracts.avslutat_med_oppna IS
  'FRYST HISTORIK. Leverablerna som stod öppna vid avslutet, frysta av avsluta_uppdrag i samma transaktion som stängningen och aldrig omskrivna. Tom array = avslutat utan öppna leverabler; NULL = aldrig avslutat genom åtgärden. Story 8.2 fyller den med de öppna leverablerna enligt Davids beslut 2026-10-07.';
