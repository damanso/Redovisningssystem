-- Story 8.1 (FR-8, FR-11, NFR-3, B-17): avslutet låser historiken, och
-- slutkopian färdigställs ändå. Tre delar, additiva och idempotenta:
--
--   1) `vagrar_skrivning_pa_avslutat()` ersätts med samma kropp som i 0068 och
--      ett enda tillägg: på ett stängt uppdrag släpps en UPDATE på
--      registerkopians köpost igenom när bara köpostens fyra kolumner ändras.
--      Avslutet köar slutkopian före stängningen, och Hermes kvitterar den
--      efteråt; utan undantaget hade kvittensen fällts av databasen och kopian
--      aldrig kunnat färdigställas. Allt annat fälls som förut.
--   2) Triggern läggs på `uppdrag_anteckning`, som saknade den. Anteckningarna
--      är historik som allt annat i uppdraget.
--   3) `contracts.avslutat_med_oppna` får en kolumnkommentar: fryst historik.
--
-- Ingen tabell, kolumn, policy eller rättighet ändras. `uppdrag_beslut` (B-1:
-- avslutets ja skrivs efter stängningen), `uppdrag_dokument` och
-- `uppdrag_dokumentrot` (dokumentförteckningens cache med bara `project_id`,
-- som läses och skrivs också för avslutade uppdrag) får ingen trigger.

-- ---------------------------------------------------------------------------
-- 1) Triggerfunktionen med registerkopians undantag
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vagrar_skrivning_pa_avslutat() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  rad       record;
  avtal_ids uuid[];
  stangt    boolean;
  -- Tillåtelselistan i architecture.md B-17: köpostens fyra kolumner, och inget
  -- annat släpps. Raden jämförs hel utan dem, så att en ny kolumn aldrig släpps
  -- igenom av misstag.
  kokolumner constant text[] := ARRAY['ko_status', 'ko_fel', 'forsok', 'extern_id'];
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
    -- contract_parts och uppdrag_*-tabellerna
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
    -- Story 8.1: svepets kvittens av registerkopians köpost (slutkopian). Det
    -- yttre villkoret prövar bara tabell och operation; det inre läser raden
    -- genom `to_jsonb`, eftersom funktionen delas av sexton tabeller och plpgsql
    -- inte lovar någon ordning i ett AND. En direkt fältläsning hade kunnat ge
    -- fel meddelande på en tabell utan kolumnen eller på en INSERT.
    IF TG_TABLE_NAME = 'uppdrag_referens' AND TG_OP = 'UPDATE' THEN
      IF to_jsonb(OLD) ->> 'registerkopia_id' IS NOT NULL
         AND (to_jsonb(NEW) - kokolumner) = (to_jsonb(OLD) - kokolumner) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'uppdraget är avslutat — % på % går inte att skriva', TG_OP, TG_TABLE_NAME;
  END IF;

  RETURN rad;
END
$$;

-- ---------------------------------------------------------------------------
-- 2) Anteckningsloggen låses vid avslutet
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS uppdrag_anteckning_vagrar_avslutat ON uppdrag_anteckning;
CREATE TRIGGER uppdrag_anteckning_vagrar_avslutat
  BEFORE INSERT OR UPDATE OR DELETE ON uppdrag_anteckning
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();

-- ---------------------------------------------------------------------------
-- 3) Den frysta listan över det som stod öppet
-- ---------------------------------------------------------------------------
COMMENT ON COLUMN contracts.avslutat_med_oppna IS
  'FRYST HISTORIK. Leverablerna som stod öppna vid avslutet, frysta i samma transaktion som stängningen och aldrig omskrivna. En tom array betyder avslutat utan öppna leverabler, och NULL betyder att avtalet aldrig avslutats genom avsluta_uppdrag. Story 8.2 fyller listan med de öppna leverablerna enligt Davids beslut 2026-10-07.';
