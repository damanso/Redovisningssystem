-- Story 8.3 (FR-8, B-17): avslutet låser hela historiken, också anteckningarna.
-- architecture.md rad 390, beslutet 2026-12-01 om ompekningen och beslutet
-- 2026-12-03 om avslutslistans trigger.
--
-- 1. Triggerfunktionen `vagrar_skrivning_pa_avslutat()` prövar vid UPDATE både
--    den gamla och den nya kopplingen också för tabellerna med `contract_id`,
--    som den sedan 0068 gör för receipts och time_entries. En rad kan därmed
--    varken föras in i eller flyttas ut ur ett avslutat uppdrag. Funktionen får
--    inget undantag här: Story 8.4 ger den sitt snäva undantag för slutkopians
--    köpost och utgår från den här kroppen.
-- 2. `uppdrag_anteckning` får avslutstriggern, som den saknat sedan 0073.
--    Därefter har varje `uppdrag_*`-tabell triggern utom exakt tre:
--    `uppdrag_beslut` (B-1, «Avslutstriggern»: avslutets ja skrivs efter
--    stängningen) och `uppdrag_dokument` och `uppdrag_dokumentrot` (cache med
--    bara `project_id`, som insamlaren skriver om också för avslutade uppdrag,
--    FR-43).
-- 3. Kolumnen `contracts.avslutat_med_oppna` får sin kommentar, FRYST HISTORIK,
--    och triggern `contracts_avslutslista_vagrar_avslutat`, som vägrar att
--    listan skrivs om på ett avslutat uppdrag — samma form som rytmens (0095)
--    och parternas (0097) triggrar.
--
-- Ingen tabell, kolumn, policy eller rättighet ändras. Triggrarna prövar inga
-- befintliga rader. Filen tål att köras igen.

-- ---------------------------------------------------------------------------
-- 1) Funktionen: 0068:s kropp, med den gamla kopplingen prövad vid UPDATE
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 2) Anteckningsloggen tar inte emot något på ett avslutat uppdrag
-- ---------------------------------------------------------------------------
-- UPDATE och DELETE kommer med fast `app` saknar rättigheterna (0073): triggern
-- skyddar då också mot ägarrollen och mot framtida rättigheter, som på de andra
-- append-only-tabellerna (0081, 0082, 0095, 0098, 0102).
DROP TRIGGER IF EXISTS uppdrag_anteckning_vagrar_avslutat ON uppdrag_anteckning;
CREATE TRIGGER uppdrag_anteckning_vagrar_avslutat
  BEFORE INSERT OR UPDATE OR DELETE ON uppdrag_anteckning
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();

-- ---------------------------------------------------------------------------
-- 3) Listan över det som stod öppet är fryst historik
-- ---------------------------------------------------------------------------
COMMENT ON COLUMN contracts.avslutat_med_oppna IS
  'FRYST HISTORIK. Leverablerna som stod öppna när uppdraget avslutades genom avsluta_uppdrag. Listan fryses av avsluta_uppdrag i samma transaktion som stängningen, före den, och efter stängningen vägrar triggern contracts_avslutslista_vagrar_avslutat varje skrivning av listan. Tom array = avslutat utan öppna leverabler; NULL = uppdraget har aldrig avslutats genom åtgärden. Story 8.2 fyller den med de öppna leverablerna enligt Davids beslut 2026-10-07.';

-- `contracts` saknar `contract_id`, så funktionen ovan kan inte sitta här. En
-- egen funktion i 0095:s och 0097:s form, och triggern lyssnar bara på
-- kolumnen (`UPDATE OF`): avtalets övriga kolumner skrivs som förut.
-- `avsluta_uppdrag` skriver listan medan projektet är aktivt och stänger det
-- först därefter, i samma transaktion, så avslutets egen skrivning passerar.
CREATE OR REPLACE FUNCTION contracts_avslutslista_vagrar_avslutat() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM projects p
     WHERE p.id = NEW.project_id AND p.company_id = NEW.company_id AND p.status = 'closed'
  ) THEN
    RAISE EXCEPTION 'uppdraget är avslutat — listan över det som stod öppet på % är fryst historik', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS contracts_avslutslista_vagrar_avslutat ON contracts;
CREATE TRIGGER contracts_avslutslista_vagrar_avslutat
  BEFORE UPDATE OF avslutat_med_oppna ON contracts
  FOR EACH ROW EXECUTE FUNCTION contracts_avslutslista_vagrar_avslutat();
