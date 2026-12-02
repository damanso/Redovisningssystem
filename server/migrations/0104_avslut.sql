-- Story 8.3 (FR-8, B-17; architecture.md rad 390 och beslutet 2026-12-01).
-- Vid UPDATE prövas både den gamla och den nya kopplingen också för tabellerna
-- med contract_id: historiken kan inte flyttas ut ur ett avslutat uppdrag.
-- Anteckningen får avslutstriggern som saknats sedan 0073. Därefter har varje
-- uppdrag_*-tabell triggern utom uppdrag_beslut (B-1, Avslutstriggern),
-- uppdrag_dokument och uppdrag_dokumentrot (cache med bara project_id, FR-43).
-- Funktionen får inget undantag här; Story 8.4 ger sitt snäva undantag och
-- utgår från den här kroppen. avslutat_med_oppna får sin kolumnkommentar.
-- Ingen tabell, kolumn, policy eller rättighet ändras. Filen tål omkörning.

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
    -- contract_parts + uppdrag_*-tabellerna med contract_id. Vid UPDATE prövas
    -- både den gamla och den nya kopplingen, som för receipts/time_entries ovan:
    -- en rad kan varken föras in i eller flyttas ut ur ett avslutat uppdrag.
    IF TG_OP = 'UPDATE' THEN
      avtal_ids := ARRAY[OLD.contract_id, NEW.contract_id];
    ELSE
      avtal_ids := ARRAY[rad.contract_id];
    END IF;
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
  'FRYST HISTORIK. Leverablerna som stod öppna när uppdraget avslutades genom avsluta_uppdrag. Listan fryses i samma transaktion som stängningen; den enda skrivaren avsluta_uppdrag vägrar ett uppdrag som redan är avslutat. En tom array betyder avslutat utan öppna leverabler, NULL att uppdraget aldrig avslutats genom åtgärden. Story 8.2 fyller listan med de öppna leverablerna enligt Davids beslut 2026-10-07.';
