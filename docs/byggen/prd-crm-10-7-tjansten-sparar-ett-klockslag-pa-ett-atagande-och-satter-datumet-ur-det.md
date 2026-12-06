# PRD-bygget crm 10-7-tjansten-sparar-ett-klockslag-pa-ett-atagande-och-satter-datumet-ur-det — PRD crm 10-7-tjansten-sparar-ett-klockslag-pa-ett-atagande-och-satter-datumet-ur-det: # Story 10.7: 

Datum: 2026-12-06 17:05 · Branch: cto/prd-crm-10-7-tjansten-sparar-ett-klockslag-pa-ett-atagande-o-9426 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 10-7-tjansten-sparar-ett-klockslag-pa-ett-atagande-och-satter-datumet-ur-det: # Story 10.7: Tjänsten sparar ett klockslag på ett åtagande och sätter datumet ur det Status: ready-for-dev ## Story Som

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 10.7: Tjänsten sparar ett klockslag på ett åtagande och sätter datumet ur det
Status: ready-for-dev
## Story
Som David vill jag att ett åtagande kan bära ett klockslag, så att Min sida och notisen i 10.1 har en tid att gå på. · Kodbas: redovisning (kedjan cto) · Täcker: produktägarens tillägg 2026-11-30 (prd-tillagg/crm.md rad 90), Ö85 · Beror på: —
Tillagd 2026-12-06 i correct-course av 10.6, som förberedande berättelse: 10.6 ändrade sex filer och regeln för delberättelser tillåter tre. Den bär kolumnen, regeln för datumet och listans fält, så att 10.8 och 10.6 bygger på dem.
## Förkrav
```förkrav
fil: server/migrations/0107_crm_commitment_due_at.sql ny
fil: server/src/services/crmRelations.ts ändras
fil: server/test/crm-commitment-times.test.ts ändras
fil: server/src/services/crmProvenance.ts läses
fil: server/test/crm-event-provenance.test.ts läses
tjanst: 127.0.0.1:5433 vitest kör provfilen mot testdatabasen
```
## Acceptance Criteria
**Given** ett åtagande som tjänsten sparar eller rättar
**When** det får ett klockslag (`due_at`), får `due_at` null eller får bara ett nytt datum
**Then** står klockslaget på raden, `listCommitments` svarar med det i fältet `due_at`, och `due_date` är klockslagets datum i Europe/Stockholm
**And** `due_at` null eller ett nytt datum utan klockslag tar bort klockslaget, och en rad utan klockslag sparas som i dag
*Mätbart:* regeln står på ett ställe i tjänsten och anropas av båda skrivvägarna innan vakten prövar fälten. Fallen är en rad utan datum, en med bara datum, en med klockslag efter midnatt i Stockholm och ett annat skickat datum, en rättning med `due_at` null och en rättning med bara ett nytt datum.
**Mekanism:** en enda funktion, `dueFields(indata, radens due_at)` i `server/src/services/crmRelations.ts`, ger paret `due_at`/`due_date` för `recordCommitment` (ny rad och omsändning) och `updateCommitment`; ingen annan kod räknar `due_date` ur ett klockslag. Efter vakten följs paret åt: stoppas det ena fältet stryks det andra ur skrivningen. **Fördelning:** KT1.1 prövar raden utan datum och den med bara datum, KT1.2 de tre andra fallen, omsändningen och paret efter vakten; åtgärdernas scheman (10.8) och snabbrutan (10.6) prövas inte här.
## Provskelett
```provskelett
kriterium 1 | server/test/crm-commitment-times.test.ts | KT1.1
# Given en organisation i bolaget och recordCommitment med källan human, anropad i withTenantTransaction
# When A sparas utan datum och B med bara due_date 2026-12-10, och listCommitments läses
# Then har A due_at null och due_date null, B due_at null och due_date 2026-12-10, båda har nyckeln due_at, och B saknar ursprungsrad för due_at
krav(rad(A).due_at is None and rad(A).due_date is None and rad(B).due_at is None and rad(B).due_date == "2026-12-10" and "due_at" in rad(A) and "due_at" not in ursprung(B), "en rad utan klockslag sparades inte som i dag")
kriterium 1 | server/test/crm-commitment-times.test.ts | KT1.2
# Given recordCommitment och updateCommitment med källan human, omsändningen med källan sync, G (sparad av David med due_date 2026-12-10 utan klockslag) och H (sparad av ai med klockslag, sedan rättad av David med due_at null), och tid() läst ur listCommitments
# When C sparas med due_at 2026-12-09T23:30:00Z och due_date 2026-12-01 och rättas med due_at null; D sparas med due_at 2027-06-10T07:00:00Z och rättas med bara due_date 2027-06-12; E (source_ref) sänds med due_at 2026-12-10T08:00:00Z och igen med bara due_date 2026-12-11; F rättas med due_at "inte-en-tid"; ai sätter due_at 2026-12-11T08:00:00Z på G och H
# Then har C först (2026-12-09T23:30:00.000Z, 2026-12-10) och sedan (null, 2026-12-10), D (null, 2027-06-12) med rättelsens fields [due_at, due_date], E (null, 2026-12-11), F fälls med invalid_due_at, G står kvar (null, 2026-12-10) med kept_human_fields [due_date] och H med sitt datum och [due_at]
krav(tid(C1) == ("2026-12-09T23:30:00.000Z", "2026-12-10") and tid(C2) == (None, "2026-12-10") and tid(D) == (None, "2027-06-12") and falt(D) == ["due_at", "due_date"] and tid(E) == (None, "2026-12-11") and kod(F) == "invalid_due_at" and tid(G) == (None, "2026-12-10") and kept(G) == ["due_date"] and datum(H) == datum_fore(H) and kept(H) == ["due_at"], "regeln satte inte klockslaget och datumet rätt")
```
## Tasks / Subtasks
- [ ] **Uppgift 1 — Kolumnen och listan** (AC: 1)
  - [ ] 1.1 Lägg KT1.1 i ett eget describe-block i `server/test/crm-commitment-times.test.ts`, med tjänsten i `withTenantTransaction` som i `server/test/crm-event-provenance.test.ts` (registerUser och createCompany finns redan i filen), och visa det rött.
  - [ ] 1.2 Migrationen, `due_at` i COMMITMENT_RETURNING och i `listCommitments`, och A2 i samma fil uppdaterad enligt Dev Notes. KT1.1 och A2 gröna.
- [ ] **Uppgift 2 — Regeln i båda skrivvägarna och paret efter vakten** (AC: 1)
  - [ ] 2.1 Lägg KT1.2 i provfilen och visa det rött.
  - [ ] 2.2 `dueFields`, allowlistorna, anropen i `recordCommitment` och `updateCommitment` och parregeln enligt Dev Notes. KT1.2 grön.
## Dev Notes
- **Migrationen (R-7):** `server/migrations/0107_crm_commitment_due_at.sql`, nästa lediga nummer (tar en annan berättelse 0107 först: nästa lediga). Inledande kommentar om varför, `SET LOCAL lock_timeout = '5s'` som i 0090, `ALTER TABLE crm.commitments ADD COLUMN IF NOT EXISTS due_at timestamptz` och COMMENT ON COLUMN: klockslaget för förfallodagen, och `due_date` är dess datum i Europe/Stockholm. Ingen ny tabell eller policy (RLS gäller redan raden), ingen bakåtfyllnad. **Listan och svaret:** `due_at` i COMMITMENT_RETURNING (rad 1438) och som `c.due_at` i `listCommitments` (rad 1683), utan `::text` som `occurred_at`: pg ger ett Date som JSON blir ISO 8601 med Z, och provet jämför `toISOString()`. ORDER BY och filtren rörs inte. **A2 i samma ändring (project-context.md rad 109):** `list_crm_commitments` lämnar tjänstens rader orörda, och A2 (`crm-commitment-times.test.ts` rad 237–249) låser radens nycklar exakt. NYCKLAR får `'due_at'` mellan `'direction'` och `'due_date'`, längden blir 19, och titeln nämner `due_at` bland fälten som tillkommit. Ingen kontroll tas bort; A1, A3 och övriga fall i filen ändras inte.
- **`dueFields(indata, nu)`** (ny, intill COMMITMENT_RETURNING; `nu` är radens `due_at` eller null): (a) `due_at` en sträng → `due_at` och `due_date` = dess datum med `toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' })`, och ett skickat datum ignoreras; ogiltig tid (`Date.parse` ger NaN) → `BadRequestError('invalid_due_at', 'Klockslaget är inte en giltig tidpunkt.')`. (b) `due_at` null → `due_at: null` och ett skickat `due_date`. (c) `due_at` utelämnat och `due_date` skickat → `due_date`, och `due_at: null` bara när `nu` inte är null. Annars tomt; utelämnade nycklar står aldrig i svaret.
- **Fälten och anropen:** `due_at` i COMMITMENT_PROVENANCE_FIELDS, COMMITMENT_UPDATE_FIELDS (SYNC ärver) och COMMITMENT_CORRECTION (rad 110–131), och `due_at?: string | null` i RecordCommitmentInput och `updateCommitment`s indata; klockslaget bär ursprung och skyddas som datumet (CRM-1). `recordCommitment`, ny rad: `values` får `dueFields(input, null)` i stället för `due_date: input.due_date`, och INSERT tar `due_at` och regelns `due_date`. Omsändning: `due_at` i den låsta SELECT:en (rad 1490) och värdena byggs med `dueFields(input, locked.due_at)` före vakten. `updateCommitment`: patchen samlas som i dag (nu med `due_at`; bara `due_at` är inte «nothing_to_update»), och efter låset ersätts paret med `dueFields(patch, locked.rows[0].due_at)` före vakten.
- **Parregeln och «som i dag»:** efter vakten, när källan inte är human, stryks båda fälten ur skrivningen om `due_at` eller `due_date` står i `blocked`; `kept_human_fields` listar bara det vakten stoppade. Regel (c) rör bara en rad med klockslag, så en rad utan klockslag får samma audit-`fields`, ursprung och `kept_human_fields` som förut (crm-event-provenance.test.ts rad 931 och 980, crm-views.test.ts rad 970 och 1043 ändras inte).
- **Rör inte:** åtgärdsregistret och d
```

## Utfall
Tester: 244 passed | 1 skipped (245) · Granskning: GODKANT | Acceptanskriteriet och de kryssade uppgifterna är implementerade; inga konkreta fel har identifierats. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
