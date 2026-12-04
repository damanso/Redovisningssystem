-- Story 8.4 (FR-8, B-17): kvittera frysta slutkopior efter avslutet.
-- 0104:s kropp med ett snävt undantag; båda avtalskopplingarna prövas kvar.
CREATE OR REPLACE FUNCTION vagrar_skrivning_pa_avslutat() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  rad       record;
  avtal_ids uuid[];
  stangt    boolean;
  -- B-17: tillåtelselistan omfattar bara slutkopians fyra köfält.
  kofalt    text[] := ARRAY['ko_status', 'ko_fel', 'forsok', 'extern_id'];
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
    IF TG_TABLE_NAME = 'uppdrag_referens' AND TG_OP = 'UPDATE' THEN
      IF (to_jsonb(OLD) ->> 'registerkopia_id') IS NOT NULL
         AND (to_jsonb(NEW) - kofalt) = (to_jsonb(OLD) - kofalt) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'uppdraget är avslutat — % på % går inte att skriva', TG_OP, TG_TABLE_NAME;
  END IF;

  RETURN rad;
END
$$;
