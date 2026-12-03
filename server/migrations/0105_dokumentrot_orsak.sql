-- Story 9.2 (FR-43, NFR-12, FR-22, FR-35): ett saknat manifest sägs ärligt.
--
-- Hermes rapporterar ett uppdrag i redovisningen som saknar manifest i valvet
-- (Story 9.3). Utan manifest finns ingen koppling till projektets mapp, så
-- förteckningen kan inte räknas om. Ytan ska då säga varför den saknar
-- dokument, med färskhet, också när tabellerna redan tömts — och ingen rad för
-- uppdraget får bli beständig.
--
-- Orsaken bor därför i rotraden, som redan är CACHE (0076) och räknas om av
-- nästa push, och inte i en ny tabell:
--
--   1. `orsak` är NULL efter en vanlig push och 'manifest_saknas' efter
--      manifestpushen (`skriv_dokumentforteckning` med `{ project_id, orsak }`).
--   2. `namn` och `lank` släpper NOT NULL: utan manifest finns ingen rotmapp att
--      namnge. CHECK `uppdrag_dokumentrot_orsak_ck` binder formen: antingen
--      orsak NULL med namn och länk satta, eller orsaken med båda NULL. Samma
--      regel står i tjänstens schema; villkoret här gäller för varje väg in.
--      Andra ledet jämför med `IS NOT DISTINCT FROM` och inte med `=`: med
--      orsak NULL hade `=` gett NULL, och en CHECK som ger NULL släpper igenom
--      raden, så en rot utan namn och utan orsak hade gått att skriva.
--      Kolumnernas egna CHECK från 0076 står kvar och prövar ett satt värde.
--   3. Tabellkommentaren, policyerna och rättigheterna rörs inte: kategorin är
--      fortfarande CACHE.
--
-- Befintliga rader har namn och länk och får orsak NULL, så villkoret håller
-- för dem. Filen tål att köras igen.

ALTER TABLE uppdrag_dokumentrot ADD COLUMN IF NOT EXISTS orsak text;
ALTER TABLE uppdrag_dokumentrot ALTER COLUMN namn DROP NOT NULL;
ALTER TABLE uppdrag_dokumentrot ALTER COLUMN lank DROP NOT NULL;

ALTER TABLE uppdrag_dokumentrot DROP CONSTRAINT IF EXISTS uppdrag_dokumentrot_orsak_ck;
ALTER TABLE uppdrag_dokumentrot ADD CONSTRAINT uppdrag_dokumentrot_orsak_ck CHECK (
  (orsak IS NULL AND namn IS NOT NULL AND lank IS NOT NULL)
  OR (orsak IS NOT DISTINCT FROM 'manifest_saknas' AND namn IS NULL AND lank IS NULL)
);

COMMENT ON COLUMN uppdrag_dokumentrot.orsak IS
  'CACHE, som raden. Varför projektet saknar förteckning: ''manifest_saknas'' när Hermes rapporterat att uppdraget saknar manifest i valvet, annars NULL. Nästa push räknar om raden.';
