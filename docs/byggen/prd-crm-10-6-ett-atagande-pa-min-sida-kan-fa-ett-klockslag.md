# PRD-bygget crm 10-6-ett-atagande-pa-min-sida-kan-fa-ett-klockslag — PRD crm 10-6-ett-atagande-pa-min-sida-kan-fa-ett-klockslag: # Story 10.6: Ett åtagande på Min sida k

Datum: 2026-12-06 19:21 · Branch: cto/prd-crm-10-6-ett-atagande-pa-min-sida-kan-fa-ett-klockslag-9428 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 10-6-ett-atagande-pa-min-sida-kan-fa-ett-klockslag: # Story 10.6: Ett åtagande på Min sida kan få ett klockslag Status: ready-for-dev ## Story Som David vill jag kunna sätt

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 10.6: Ett åtagande på Min sida kan få ett klockslag
Status: ready-for-dev
## Story
Som David vill jag kunna sätta ett klockslag på en rad på Min sida, så att raden har en tid som notisen i 10.1 kan gå på.
Kodbas: redovisning (kedjan cto) · Täcker: produktägarens tillägg 2026-11-30 (prd-tillagg/crm.md rad 90), Ö85 · Beror på: 10.8
Tillagd 2026-12-06 i correct-course av 10.1, som förberedande berättelse enligt vågplanens regel 8: «Kräver 10.1 ett klockslag på åtagandet, är det en ändring i redovisningen (migration, åtgärdens fält och snabbrutan). Den blir då en egen berättelse som 10.1 beror på.» Ett åtagande har i dag bara datum (`crm.commitments.due_date` och `snoozed_until` är `date`), och 10.1:s kriterium utgår från «en öppen rad med klockslag». Berättelsen bär bara det 10.1 läser.
*(Ändrat 2026-12-06, correct-course av 10.6: berättelsen ändrade sex filer, och regeln för delberättelser tillåter tre. Avsnittet har ett enda kriterium och kan inte delas i en kedja, så tjänsten ligger i 10.7 och åtgärderna i 10.8, och 10.6 bär snabbrutan. Kriteriet och raden Mätbart är oförändrade.)*
## Förkrav
```förkrav
fil: server/src/services/crmRelations.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/test/crm-commitment-due-at.test.ts ändras
fil: server/test/min-sida.test.ts läses
fil: server/test/crm-commitment-times.test.ts läses
tjanst: 127.0.0.1:5433 vitest kör provfilen mot testdatabasen
```
## Acceptance Criteria
**Given** snabbrutan på Min sida
**When** David lägger till en rad med datum och klockslag
**Then** sparas åtagandet med klockslaget, och `list_crm_commitments` svarar med det i fältet `due_at` (ISO 8601 med tidszon)
**And** en rad utan klockslag har `due_at` null och sparas som i dag
*Mätbart:* klockslaget skrivs bara genom `record_crm_commitment` och `update_crm_commitment` (fältet `due_at` i åtgärdernas strikta scheman; snabbrutan går genom `record_crm_commitment`), och när klockslaget finns är `due_date` dess datum i Europe/Stockholm, satt på ett ställe i tjänsten. Fallen är en rad med datum och klockslag, en med bara datum, en utan datum, en rättning som tar bort klockslaget och en rättning som byter bara datumet, som också tar bort klockslaget.
**Mekanism:** vyn skriver aldrig kolumnen: snabbrutan anropar `runViewAction` med `record_crm_commitment` och skickar `due_at` ur `dueAtFromLocal`, och åtgärden och tjänsten sätter datumet. Fältet i de två strikta schemana byggs i 10.8 och regeln för datumet (`dueFields`, regel a–c) i 10.7.
**Mätbart (fördelning):** fallen med en rättning och vägen genom de två åtgärderna prövas av 10.8:s KA1.1 i `server/test/crm-commitment-due-at.test.ts`, och regeln (klockslag efter midnatt med ett annat skickat datum, rättning med `due_at` null, rättning med bara ett nytt datum) av 10.7:s KT1.2 i `server/test/crm-commitment-times.test.ts`, båda i samma svit. Den här berättelsen prövar snabbrutan med KS1.1 (datum och klockslag, bara datum, utan datum, klockslag utan datum) och omräkningen med KS1.2, inget mer.
## Provskelett
```provskelett
kriterium 1 | server/test/crm-commitment-due-at.test.ts | KS1.1
# Given snabbrutan på Min sida med en relation i bolaget och Davids inloggade session
# When David postar F med datum 2026-12-10 och klockslag 00:30, G med bara datum 2026-12-10, H utan datum och I med klockslag 09:00 utan datum
# Then svarar alla fyra 302, list_crm_commitments ger F (2026-12-09T23:30:00.000Z, 2026-12-10), G (null, 2026-12-10) och H (null, null) med source_ref min-sida:, och I sparas inte
krav(svar == [302, 302, 302, 302] and tid(F) == ("2026-12-09T23:30:00.000Z", "2026-12-10") and tid(G) == (None, "2026-12-10") and tid(H) == (None, None) and ref(F).startswith("min-sida:") and ref(G).startswith("min-sida:") and not finns(I), "snabbrutan sparade inte klockslaget rätt")
kriterium 1 | server/test/crm-commitment-due-at.test.ts | KS1.2
# Given dueAtFromLocal exporterad ur tjänsten
# When den anropas med (2026-12-10, 00:30), (2027-06-10, 09:00), (2027-03-28, 02:30) och (2026-12-10, 9:00)
# Then blir svaren 2026-12-09T23:30:00.000Z, 2027-06-10T07:00:00.000Z, undefined och undefined
krav(svaren == ["2026-12-09T23:30:00.000Z", "2027-06-10T07:00:00.000Z", None, None], "väggtiden i Stockholm räknades om fel")
```
## Tasks / Subtasks
- [ ] **Uppgift 1 — Omräkningen** (AC: 1)
  - [ ] 1.1 Lägg KS1.2 i `server/test/crm-commitment-due-at.test.ts` (filen finns med 10.7:s och 10.8:s fall) och visa det rött.
  - [ ] 1.2 Exportera `dueAtFromLocal(datum, klockslag)` ur `server/src/services/crmRelations.ts` enligt Dev Notes. KS1.2 grön.
- [ ] **Uppgift 2 — Snabbrutan** (AC: 1)
  - [ ] 2.1 Lägg KS1.1 i provfilen i mönstret från `server/test/min-sida.test.ts` (`supertest.agent` med inloggning, testhjälparna) och visa det rött.
  - [ ] 2.2 Tidsfältet och POST-grenen i `server/src/http/view/routes.ts` enligt Dev Notes. KS1.1 grön.
## Dev Notes
- **Det 10.7 och 10.8 har byggt (Beror på: 10.8):** kolumnen `due_at timestamptz`, `dueFields` i tjänsten (regel a–c), `c.due_at` i `listCommitments`, fältet `due_at` i de två strikta schemana och avsnittet i MCP-förteckningen, KA1.1–KA1.4 i `server/test/crm-commitment-due-at.test.ts` (10.8) och KT1.1–KT1.2 i `server/test/crm-commitment-times.test.ts` (10.7, bara läst). Saknas något av det i kopian när bygget startar: HALT, bygg det inte här.
- **`dueAtFromLocal(datum, klockslag)`:** form `^\d{4}-\d{2}-\d{2}$` och `^\d{2}:\d{2}$`, annars undefined. Den prövar +01:00 och +02:00 (i den ordningen) och returnerar `toISOString()` för den första tidpunkt vars väggtid i Europe/Stockholm, läst med `toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm' })`, är just datum och klockslag. Ingen träff (sommartidens hopp) ger undefined.
- **Snabbrutan:** formuläret (rad 12103) får `<input type="time" name="klockslag" aria-label="Klockslag">` efter datumfältet, utan nya klasser; väljaren `.ms-ny input[type=date]` (rad 11992) får `.ms-ny input[type=time]` bredvid sig, så att fältet får samma höjd och storlek. POST-rutten (rad 12137): ett tomt eller utelämnat klockslag sparar raden som i dag; ett ifyllt klockslag med giltigt datum skickar `due_at` ur `dueAtFromLocal` i stället för `due_date`; ett ifyllt klockslag utan giltigt datum, med fel form eller med svaret undefined ger samma fel-redirect som rad 12147 med texten «Klockslaget kräver ett datum och anges som TT:MM.». Importen läggs på rad 74.
- **Rör inte:** åtgärdsregistret, MCP-förteckningen, migrationerna, `dueFields`, COMMITMENT_RETURNING, ORDER BY i `listCommitments`, `snoozed_until`, crmRules, kortets visning (inget klockslag på kortet) och navigationskontraktet (ingen ny rutt). Byggaren kör inga kommandon; kedjan kör typecheck och sviten mot testdatabasen. Inget kontrolleras i drift för den här berättelsen: migrationen hör till 10.7. Inga prov-rader: K4 fäller i kedjan cto varje prov-rad som inte är GRÖN.
### Läsbudget
```lasbudget
epics.md rad 2685-2742
server/src/http/view/routes.ts rad 12095-12161
server/src/services/crmRelations.ts rad 1448-1484
```
### Beslutslogg (create-story i autonomt läge)
- **Klockslaget vinner över ett skickat datum**, ett klockslag utan datum eller som inte finns i Stockholm vägras av snabbrutan, och kortet visar inget klockslag (Mätbart: datumet sätts på ett ställe; berättelsen bär bara det 10.1 läser). **Delas inte:** avsnittet i epics.md har ett enda kriterium och en delberättelse måste bära minst ett. Sex filer ändras (migration, tjänst, register, vy, MCP_ACTIONS.md och prov), så taket på tre filer kan inte nås genom delning. *(Ersatt 2026-12-06 av beslutet nedan.)*
- **Beslut i correct-course 2026-12-06 (autonomt läge):** valideringen underkände berättelsen för sex filer. En kedja av delberättelser håller inte (ett enda kriterium), så tjänsten och åtgärderna blev förberedande berättelser 10.7 och 10.8 i vågor före 10.6, och 10.6 bär snabbrutan och kriteriet, oförändrat.
### Ordningskontroll
| Fall | Uppgift |
|---|---|
| KS1.2 | 1 (`dueAtFromLocal`) |
| KS1.1 | 2 (G och H gröna reda
```

## Utfall
Tester: 245 passed | 1 skipped (246) · Granskning: GODKANT | Acceptanskriteriet och samtliga kryssade uppgifter är implementerade; inga konkreta fel hittades. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
