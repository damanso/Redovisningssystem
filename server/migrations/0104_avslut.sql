-- Story 8.3 (FR-8, B-17, architecture.md rad 390): avslutet låser hela
-- historiken, också anteckningarna. `uppdrag_anteckning` får avslutstriggern,
-- som den saknat sedan 0073 (mätt 2026-10-06). Därefter har varje
-- `uppdrag_*`-tabell med `contract_id` triggern. Undantagen är exakt tre:
-- `uppdrag_beslut` med flit (B-1, «Avslutstriggern»), och `uppdrag_dokument` och
-- `uppdrag_dokumentrot`, som är cache med bara `project_id` och som insamlaren
-- skriver om också för avslutade uppdrag (FR-43).
--
-- Triggerfunktionen `vagrar_skrivning_pa_avslutat()` ur 0068 ändras inte här
-- (Story 8.4 ger den sitt snäva undantag). Kolumnen `avslutat_med_oppna` får sin
-- kommentar. Ingen tabell, kolumn, policy eller rättighet ändras, och filen tål
-- att köras igen.

-- Samma form som 0081, 0082, 0095, 0098 och 0102. UPDATE och DELETE kommer med
-- fast `app` saknar rättigheterna: triggern skyddar då också mot ägarrollen och
-- mot framtida rättigheter, som på de andra append-only-tabellerna.
DROP TRIGGER IF EXISTS uppdrag_anteckning_vagrar_avslutat ON uppdrag_anteckning;
CREATE TRIGGER uppdrag_anteckning_vagrar_avslutat
  BEFORE INSERT OR UPDATE OR DELETE ON uppdrag_anteckning
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();

-- Kommentaren lovar inte mer än mekanismen bär: listan skrivs bara av
-- `avsluta_uppdrag`, som vägrar ett uppdrag som redan är avslutat.
COMMENT ON COLUMN contracts.avslutat_med_oppna IS
  'FRYST HISTORIK. Leverablerna som stod öppna när uppdraget avslutades genom avsluta_uppdrag. Listan fryses i samma transaktion som stängningen, och den enda skrivaren, avsluta_uppdrag, vägrar ett uppdrag som redan är avslutat. En tom array betyder avslutat utan öppna leverabler, och NULL att uppdraget aldrig avslutats genom åtgärden. Story 8.2 fyller den med de öppna leverablerna enligt Davids beslut 2026-10-07.';
