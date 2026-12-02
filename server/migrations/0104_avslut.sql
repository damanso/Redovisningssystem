-- Story 8.3 (FR-8, B-17, architecture.md rad 390 och beslutet 2026-12-01 om
-- ompekningen): avslutet låser hela historiken, också anteckningarna.
--
-- Tre saker, och ingenting annat:
--
--   1. Triggerfunktionen `vagrar_skrivning_pa_avslutat()` prövar vid UPDATE både
--      den gamla och den nya kopplingen också för tabellerna med `contract_id`,
--      som den sedan 0068 gör för receipts och time_entries. Prövades bara den
--      nya kopplingen gick en rad att flytta UT ur ett avslutat uppdrag — till
--      exempel `UPDATE uppdrag_leverabel SET contract_id = <öppet avtal>`, som
--      rollen `app` har rättighet till — och därmed lyfta bort ur den frysta
--      historiken i tysthet. Funktionen får inget undantag här: Story 8.4 ger den
--      sitt snäva undantag och utgår från den här kroppen.
--   2. `uppdrag_anteckning` får avslutstriggern, som den saknat sedan 0073. En
--      anteckning gick annars att skriva på ett avslutat uppdrag, genom åtgärden
--      och direkt i tabellen. Därefter har varje `uppdrag_*`-tabell triggern utom
--      exakt tre: `uppdrag_beslut` (B-1, «Avslutstriggern») och
--      `uppdrag_dokument` och `uppdrag_dokumentrot` (cache med bara `project_id`,
--      som insamlaren skriver om också för avslutade uppdrag, FR-43).
--   3. Kolumnen `contracts.avslutat_med_oppna` får sin kommentar.
--
-- Ingen tabell, kolumn, RLS-regel eller rättighet ändras, och ingen tabellkommentar.
-- Triggern prövar inga befintliga rader. Filen tål att köras igen:
-- `CREATE OR REPLACE`, `DROP TRIGGER IF EXISTS` före `CREATE TRIGGER` och
-- `COMMENT ON` skriver samma sak en gång till.

-- ---------------------------------------------------------------------------
-- 1) Funktionen: 0068:s kropp, med den gamla kopplingen prövad vid UPDATE
-- ---------------------------------------------------------------------------
-- Triggrarna binder funktionen på namnet, så varje trigger som kör den — i
-- 0068, 0081, 0082, 0095, 0098, 0102 och nedan — får den nya regeln på en gång.
-- En UPDATE som inte byter avtal ger samma id två gånger och samma utfall som
-- förut.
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
-- 2) Triggern på anteckningsloggen
-- ---------------------------------------------------------------------------
-- Samma form som 0081, 0082, 0095, 0098 och 0102. UPDATE och DELETE kommer med
-- fast `app` saknar rättigheterna (0073): triggern skyddar då också mot
-- ägarrollen och mot en framtida rättighet, som på de andra append-only-
-- tabellerna. Tjänsten svarar med sin egen kod före INSERT; triggern är spärren
-- bakom, för varje väg in.
DROP TRIGGER IF EXISTS uppdrag_anteckning_vagrar_avslutat ON uppdrag_anteckning;
CREATE TRIGGER uppdrag_anteckning_vagrar_avslutat
  BEFORE INSERT OR UPDATE OR DELETE ON uppdrag_anteckning
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();

-- ---------------------------------------------------------------------------
-- 3) Kolumnens kommentar
-- ---------------------------------------------------------------------------
-- Typen och nullbarheten är 0068:s (`text[]`, nullbar) och ändras inte.
COMMENT ON COLUMN contracts.avslutat_med_oppna IS
  'FRYST HISTORIK. Leverablerna som stod öppna när uppdraget avslutades genom avsluta_uppdrag. Listan fryses i samma transaktion som stängningen, och den enda skrivaren, avsluta_uppdrag, vägrar ett uppdrag som redan är avslutat. En tom array betyder avslutat utan öppna leverabler, och NULL att uppdraget aldrig avslutats genom åtgärden. Story 8.2 fyller den med de öppna leverablerna enligt Davids beslut 2026-10-07.';
