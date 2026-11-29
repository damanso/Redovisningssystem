-- Story 7.1 (FR-7, FR-42, B-5): eskaleringens utkast till styrgruppen. När David
-- eskalerar en scopesignal förbereds ett utkast som han själv läser och skickar.
-- Utkastet fryses i samma transaktion som stämpeln `uppdrag_scopesignal.eskalerad_nar`
-- (0070) och ändras aldrig: app har SELECT och INSERT och ingenting annat. Markören
-- är uppdragets nummer, E för eskalering och bolagets löpnummer ur number_sequences,
-- samma form som nej-utkastets `-B` (0084) men en egen serie. En signal har högst
-- ett utkast. Additiv och idempotent; ingen befintlig rad och ingen annan tabell
-- skrivs om.
CREATE TABLE IF NOT EXISTS uppdrag_eskaleringsutkast (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  -- Triggern `vagrar_skrivning_pa_avslutat()` läser `rad.contract_id`.
  contract_id uuid NOT NULL,
  signal_id   uuid NOT NULL,
  utkast      jsonb NOT NULL,
  markor      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uppdrag_eskaleringsutkast_contract_fk FOREIGN KEY (contract_id, company_id)
    REFERENCES contracts (id, company_id),
  -- Signalen i SAMMA bolag och SAMMA avtal som raden säger (0081:s nyckel).
  CONSTRAINT uppdrag_eskaleringsutkast_signal_fk FOREIGN KEY (signal_id, company_id, contract_id)
    REFERENCES uppdrag_scopesignal (id, company_id, contract_id),
  CONSTRAINT uppdrag_eskaleringsutkast_signal_uk UNIQUE (company_id, signal_id),
  CONSTRAINT uppdrag_eskaleringsutkast_markor_uk UNIQUE (company_id, markor),
  CONSTRAINT uppdrag_eskaleringsutkast_markor_form
    CHECK (markor ~ '^\[ref U[1-9][0-9]*-E[1-9][0-9]*\]$'),
  CONSTRAINT uppdrag_eskaleringsutkast_form
    CHECK (CASE WHEN jsonb_typeof(utkast) = 'object' THEN
      utkast ?& ARRAY['mottagare', 'amne', 'text']
      AND (utkast - 'mottagare' - 'amne' - 'text') = '{}'::jsonb
      AND jsonb_typeof(utkast -> 'mottagare') IN ('string', 'null')
      AND jsonb_typeof(utkast -> 'amne') = 'string'
      AND jsonb_typeof(utkast -> 'text') = 'string'
    ELSE false END),
  CONSTRAINT uppdrag_eskaleringsutkast_amne_bar_markor
    CHECK (strpos(utkast ->> 'amne', markor) > 0)
);
COMMENT ON TABLE uppdrag_eskaleringsutkast IS
  'Kategori: FRYST HISTORIK, append-only. Eskaleringens utkast till styrgruppen fryses i samma transaktion som eskaleringen (uppdrag_scopesignal.eskalerad_nar). Det ändras aldrig och räknas aldrig om. app har SELECT och INSERT och ingenting annat.';
COMMENT ON COLUMN uppdrag_eskaleringsutkast.markor IS
  'Story 7.1 (B-5): korrelationsmarkören [ref U<uppdragsnummer>-E<löpnummer>], unik per bolag. Ämnet bär den.';
COMMENT ON COLUMN uppdrag_eskaleringsutkast.utkast IS
  'Mottagare (kontraktets eskalering eller null), ämne och text ur en fast mall med signalens egna värden. Skickas aldrig av redovisningen.';

ALTER TABLE uppdrag_eskaleringsutkast ENABLE ROW LEVEL SECURITY;
ALTER TABLE uppdrag_eskaleringsutkast FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS uppdrag_eskaleringsutkast_select ON uppdrag_eskaleringsutkast;
CREATE POLICY uppdrag_eskaleringsutkast_select ON uppdrag_eskaleringsutkast FOR SELECT
  USING (app_has_company_access(company_id));
DROP POLICY IF EXISTS uppdrag_eskaleringsutkast_insert ON uppdrag_eskaleringsutkast;
CREATE POLICY uppdrag_eskaleringsutkast_insert ON uppdrag_eskaleringsutkast FOR INSERT
  WITH CHECK (app_has_company_access(company_id));
GRANT SELECT, INSERT ON uppdrag_eskaleringsutkast TO app;

DROP TRIGGER IF EXISTS uppdrag_eskaleringsutkast_vagrar_avslutat ON uppdrag_eskaleringsutkast;
CREATE TRIGGER uppdrag_eskaleringsutkast_vagrar_avslutat
  BEFORE INSERT OR UPDATE OR DELETE ON uppdrag_eskaleringsutkast
  FOR EACH ROW EXECUTE FUNCTION vagrar_skrivning_pa_avslutat();
