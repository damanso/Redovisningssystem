-- Story 9.2 (FR-43, NFR-12): ett saknat manifest är en omräkningsbar orsak
-- i rotradens CACHE. Nästa vanliga push ersätter orsaken med rotmappen.
-- Tabellkommentarer, RLS och rättigheter är oförändrade. Tål omkörning.
ALTER TABLE uppdrag_dokumentrot ADD COLUMN IF NOT EXISTS orsak text;
ALTER TABLE uppdrag_dokumentrot ALTER COLUMN namn DROP NOT NULL;
ALTER TABLE uppdrag_dokumentrot ALTER COLUMN lank DROP NOT NULL;
ALTER TABLE uppdrag_dokumentrot DROP CONSTRAINT IF EXISTS uppdrag_dokumentrot_orsak_ck;
ALTER TABLE uppdrag_dokumentrot ADD CONSTRAINT uppdrag_dokumentrot_orsak_ck CHECK (
  (orsak IS NULL AND namn IS NOT NULL AND lank IS NOT NULL)
  OR (orsak IS NOT NULL AND orsak = 'manifest_saknas' AND namn IS NULL AND lank IS NULL)
);

COMMENT ON COLUMN uppdrag_dokumentrot.orsak IS
  'Kategori: CACHE. Orsaken manifest_saknas betyder att uppdraget saknar manifest i valvet och förteckningen inte kan räknas om. Nästa push räknar om raden; en vanlig push nollställer orsaken och återställer rotmappen.';
