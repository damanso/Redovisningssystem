-- Story 10.7 (produktägarens tillägg 2026-11-30, Ö85): ett åtagande kan bära ett
-- klockslag. Min sida och notisen i 10.1 behöver en tid att gå på, och i dag har
-- åtagandet bara datum (due_date och snoozed_until är date).
--
-- Klockslaget är en egen kolumn bredvid förfallodagen, inte en ersättning för
-- den: en rad utan klockslag sparas som i dag, och listor, filter och sortering
-- läser fortsatt due_date. När klockslaget finns är due_date dess datum i
-- Europe/Stockholm, satt på ett ställe i tjänsten (dueFields i
-- services/crmRelations.ts). Ingen bakåtfyllnad: befintliga rader har inget
-- klockslag. Ingen ny tabell och ingen policy — RLS och app:s GRANT på
-- crm.commitments (0052) gäller redan raden och därmed kolumnen.

-- Hellre avbruten migration än kö bakom en lång läsning.
SET LOCAL lock_timeout = '5s';

ALTER TABLE crm.commitments ADD COLUMN IF NOT EXISTS due_at timestamptz;

COMMENT ON COLUMN crm.commitments.due_at IS
  'Klockslaget för förfallodagen, eller NULL när åtagandet bara har datum. När det finns är due_date dess datum i Europe/Stockholm, satt av tjänsten (dueFields). Skrivs bara genom recordCommitment och updateCommitment, bär ursprung per fält som datumet och skyddas av samma vakt.';
