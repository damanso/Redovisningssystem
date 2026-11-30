-- Story 8.1 (FR-8, FR-11, architecture.md B-17): avslutet låser historiken, och
-- slutkopian färdigställs ändå.
--
-- Avslutet stänger varje skrivning mot uppdraget genom 0068:s
-- `vagrar_skrivning_pa_avslutat()`. Två luckor stod kvar, och en kolumn saknade
-- sin förklaring. Filen gör tre saker:
--
--   1. **Undantaget för registerkopians köpost.** Slutkopian fryses och köas i
--      avslutets transaktion, före stängningen, men Hermes skriver den till Drive
--      först i nästa svep. Kvittensen är en UPDATE på `uppdrag_referens`, som
--      triggern hittills fällde på ett stängt uppdrag. Funktionen ersätts med
--      samma kropp och ett enda tillägg: på ett stängt uppdrag släpps en UPDATE
--      av en köpost med version igenom när raden är lika före och efter utom i
--      köpostens fyra kolumner. Allt annat fälls som förut.
--   2. **Triggern på `uppdrag_anteckning`**, som saknade den sedan 0073.
--      Anteckningsloggen är historik som allt annat på uppdraget.
--   3. **Kolumnkommentaren på `contracts.avslutat_med_oppna`**, som säger att
--      kolumnen är fryst historik och att Story 8.2 fyller den.
--
-- Ingen tabell, kolumn, policy eller rättighet ändras. `uppdrag_beslut` (B-1),
-- `uppdrag_dokument` och `uppdrag_dokumentrot` (CACHE med bara `project_id`)
-- får ingen trigger. Additiv och idempotent: `CREATE OR REPLACE FUNCTION`,
-- `DROP TRIGGER IF EXISTS` och `COMMENT ON` går att köra igen.

CREATE OR REPLACE FUNCTION vagrar_skrivning_pa_avslutat() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  rad       record;
  avtal_ids uuid[];
  stangt    boolean;
  -- Tillåtelselistan i architecture.md B-17: köpostens fyra kolumner, och inget
  -- annat. Kolumnnamnen står bara här.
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
    -- contract_parts + modulens uppdrag_*-tabeller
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
    -- Story 8.1: kvittensen på registerkopians köpost efter avslutet. Två
    -- nästlade IF, eftersom funktionen delas av många tabeller och plpgsql inte
    -- lovar någon ordning i ett AND: versionen läses ur `to_jsonb(OLD)` och
    -- aldrig som `OLD.registerkopia_id`, som hade gett «record has no field» på
    -- en tabell utan kolumnen i stället för undantaget nedan.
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

DROP TRIGGER IF EXISTS uppdrag_anteckning_vagrar_avslutat ON uppdrag_anteckning;
CREATE TRIGGER uppdrag_anteckning_vagrar_avslutat
  BEFORE INSERT OR UPDATE OR DELETE ON uppdrag_anteckning
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();

COMMENT ON COLUMN contracts.avslutat_med_oppna IS
  'FRYST HISTORIK. Leverablerna som stod öppna när uppdraget avslutades, frysta vid avslutet i samma transaktion som stängningen och aldrig omskrivna. En tom array betyder avslutat utan öppna leverabler; NULL betyder aldrig avslutat genom åtgärden. Story 8.2 fyller den med de öppna leverablerna enligt Davids beslut 2026-10-07.';
