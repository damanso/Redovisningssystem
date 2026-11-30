-- Story 8.1 (FR-8, FR-11, B-17): avslutet låser historiken, och slutkopian
-- färdigställs ändå.
--
-- Tre delar, additiva och idempotenta:
--
--   1. `vagrar_skrivning_pa_avslutat()` får ett snävt undantag. Avslutet fryser
--      och köar slutkopian före stängningen, och Hermes skriver den till Drive
--      först i nästa svep. Kvittensen landar alltså på ett stängt uppdrag, och
--      utan undantaget hade triggern fällt den. Undantaget släpper bara en
--      UPDATE av registerkopians köpost (`registerkopia_id` satt före
--      ändringen), och bara när raden är lika före och efter med köpostens fyra
--      kolumner borttagna. Allt annat fälls som förut, med samma meddelande.
--   2. Triggern läggs på `uppdrag_anteckning`, som saknade den. Anteckningarna
--      är historik som de andra modultabellerna. `uppdrag_beslut` (B-1, med
--      flit), `uppdrag_dokument` och `uppdrag_dokumentrot` (CACHE med bara
--      `project_id`, som FR-43 läser och skriver också för avslutade uppdrag)
--      får ingen trigger.
--   3. `contracts.avslutat_med_oppna` får en kolumnkommentar: den är fryst
--      historik, och Story 8.2 fyller den med de öppna leverablerna.
--
-- Ingen tabell, kolumn, policy eller rättighet ändras.

-- 1) Triggerfunktionen. Kroppen är 0068:s ordagrant, med undantaget som enda
-- tillägg. Funktionen delas av sexton tabeller, och plpgsql lovar ingen ordning
-- i ett AND: det yttre villkoret prövar därför bara tabellen och operationen,
-- och det inre läser versionen ur `to_jsonb(OLD)`, så att en tabell utan
-- kolumnen aldrig ger «record has no field» i stället för det väntade felet.
CREATE OR REPLACE FUNCTION vagrar_skrivning_pa_avslutat() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  rad       record;
  avtal_ids uuid[];
  stangt    boolean;
  -- Tillåtelselistan i architecture.md B-17: köpostens fyra kolumner, och inget
  -- annat. Raden jämförs hel utan dem, så att en ny kolumn aldrig släpps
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
    -- Undantaget (Story 8.1): svepets kvittens av registerkopians köpost.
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

-- 2) Triggern på anteckningarna, i samma form som de andra modultabellernas.
DROP TRIGGER IF EXISTS uppdrag_anteckning_vagrar_avslutat ON uppdrag_anteckning;
CREATE TRIGGER uppdrag_anteckning_vagrar_avslutat
  BEFORE INSERT OR UPDATE OR DELETE ON uppdrag_anteckning
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();

-- 3) Kolumnkommentaren. Typ och nullbarhet ändras inte.
COMMENT ON COLUMN contracts.avslutat_med_oppna IS
  'FRYST HISTORIK. De leverabelkoder som stod öppna när uppdraget avslutades, frysta i samma transaktion som stängningen och aldrig omskrivna. En tom array betyder avslutat utan öppna leverabler; NULL betyder att avtalet aldrig avslutats genom åtgärden. Story 8.2 fyller listan med de öppna leverablerna enligt Davids beslut 2026-10-07.';
