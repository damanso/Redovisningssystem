# PRD-bygget redovisningen 1-10-forslagskortet-visar-bokslut-sie-import-och-ny-betalningsmottagare-i-klartext — PRD redovisningen 1-10-forslagskortet-visar-bokslut-sie-import-och-ny-betalningsmottagare-i-klartext

Datum: 2026-12-04 07:56 · Branch: cto/prd-redovisningen-1-10-forslagskortet-visar-bokslut-sie-impo-9423 · Kalla: 02-Områden/hermes/prd/redovisningen-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD redovisningen 1-10-forslagskortet-visar-bokslut-sie-import-och-ny-betalningsmottagare-i-klartext: # Story 1.10: Förslagskortet visar bokslut, SIE-import och ny betalningsmottagare i klartext Status: ready-for-dev Skapa

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 1.10: Förslagskortet visar bokslut, SIE-import och ny betalningsmottagare i klartext

Status: ready-for-dev

Skapad av create-story (BMAD v6.0.1, #yolo) 2026-12-03. Kodbas: redovisning. Krav: FR-27 (postbeteckningen och före → efter för bokslutets bokningar, SIE-importen och betalningsmottagaren; utdelat ur Story 1.1 2026-11-20). Beror på: 1.1 (done).

## Story

As a David (ägare av Locollabs AB och den som godkänner varje förslag i Att göra),
I want att förslagen för bokslutet, SIE-importen och en ny betalningsmottagare visar räkenskapsåret, beloppet och vad som ändras,
so that jag ser vad jag godkänner utan att räkna eller slå upp något själv.

## Förkrav

```förkrav
fil: server/src/services/sieImport.ts ändras
fil: server/src/services/bokslut.ts ändras
fil: server/src/services/approvalSummary.ts ändras
fil: server/test/forslagskort-bokslut-sie.test.ts ny
fil: server/test/bokslut.test.ts ändras
fil: docs/STATUS.md ändras
fil: server/src/services/reports.ts läses
fil: server/src/services/parties.ts läses
fil: server/src/services/approvals.ts läses
fil: server/src/actions/registry.ts läses
fil: server/src/http/view/routes.ts läses
fil: server/src/db/tx.ts läses
fil: server/src/domain/money.ts läses
fil: server/test/helpers.ts läses
fil: server/test/forslagskort-klartext.test.ts läses
fil: server/test/import.test.ts läses
fil: server/test/vy-kansliga-knappar.test.ts läses
fil: docs/project-context.md läses
fil: docs/MCP_ACTIONS.md läses
prov: forslagskort-bokslut-sie nytt GRÖN
prov: bokslut ändras GRÖN
prov: forslagskort-klartext berörs GRÖN
prov: import berörs GRÖN
prov: party-update berörs GRÖN
prov: vy-kansliga-knappar berörs GRÖN
prov: crm-org-name-norm berörs GRÖN
prov: uppdragsytan-luckunderlag berörs GRÖN
prov: uppdragsytan-import berörs GRÖN
prov: uppdragsytan-undantag berörs GRÖN
tjanst: 127.0.0.1:5433 vitest kör alla prov mot den stående testdatabasen redovisning-vitest-pg
```

Blocket har bara filer i repot och vitest-sviter, alla GRÖNA. Inget paket, ingen migration, ingen rutt och ingen ny eller ändrad åtgärd (scheman orörda, så `docs/MCP_ACTIONS.md` ändras inte). Därför står inga `beroende:`-, `kontrakt:`-, `kommando:`-, `kraver:`- eller `namner:`-rader här. Planeringens filer (epics.md, architecture.md) finns inte i kopian och står därför inte här; det bygget behöver ur dem är avskrivet i «Läsbudget». Skälen finns under «Förkravsblocket och baslinjen».

## Acceptance Criteria

1. **Given** väntande förslag för `update_supplier_payment_details`, `book_periodiseringsfond`, `book_corporate_tax`, `book_year_result` och `import_sie` **When** korten renderas **Then** `.ai-card__subject` visar "Leverantör: {namn}", "Periodiseringsfond {räkenskapsår} · {belopp}", "Bolagsskatt {räkenskapsår} · {belopp}", "Årets resultat {räkenskapsår} · {belopp}" respektive "SIE-import · räkenskapsår {label} · {antal} verifikat, {antal} nya konton".
2. **And** kortet för `update_supplier_payment_details` visar före → efter som "Bankgiro {gammalt} → {nytt}" och "Plusgiro {gammalt} → {nytt}" för de fält som ändras.
3. **And** den inklistrade SIE-texten visas aldrig i kortet, varken i huvudet eller i detaljdelen.

*Mätbart (epics.md, correct-course 2026-11-20; mekanism och fallista i Dev Notes «Invarianter och fallistor»):*
- **SIE-texten** hålls borta av ett fält som aldrig förs vidare: `describeFields` visar redan en fast text med radantalet, och `describeApproval` läser texten bara genom `previewSieImport`, som ger två tal eller null. Markören "Kanelbulle" får inte finnas någonstans i sidans HTML.
- **Årets resultat** räknas med `computeYearResult`, samma summa som `bookYearResult` bokför; provet `bokslut` ger samma tal. **Före → efter** kommer ur `explainApproval` som listan `changes`; vyn ritar redan en `.andring` per post, och `change` är den första posten.
- **Ingen ny fråga förgiftar sidans transaktion:** `planSieImport` skickar bara kontonummer 1000–9999 till uppslaget; `parseSie` körs före varje fråga och dess fel fångas; `computeYearResult` anropas bara efter strikt `asUuid` och en träff på räkenskapsåret. Varje fall visas med `SELECT 1` i samma transaktion efteråt.

## Tasks / Subtasks

- [ ] **Uppgift 1: planen och förhandsvisningen av en SIE-import (AC: 1, 3)**
  - [ ] 1.1 Skapa `server/test/forslagskort-bokslut-sie.test.ts` med riggen (se «Testkrav») och fallen F1.1–F1.3. Visa dem röda.
  - [ ] 1.2 `planSieImport(client, companyId, parsed)` i `server/src/services/sieImport.ts` ger `{ nyaKonton, verifikat }`. Bara heltal 1000–9999 går till dagens uppslag (`SELECT … account_number = ANY($2::int[])`); `verifikat` är antalet verifikat med minst en rad.
  - [ ] 1.3 `importSie` hämtar kontona att skapa ur `planSieImport` (en enda väg). Returformen, `accounts_skipped` (antal konton i filen minus nya) och auditraden är oförändrade.
  - [ ] 1.4 `previewSieImport(client, companyId, sieContent: unknown)` ger `{ verifikat, nyaKonton }` (två tal) eller null. Inte en sträng → null. `parseSie` körs i try före varje fråga; ett fel ger null, och felets text läses aldrig (den kan bära SIE-text).
  - [ ] 1.5 F1.1–F1.3 och `import` gröna.
- [ ] **Uppgift 2: årets resultat på ett ställe (AC: 1)**
  - [ ] 2.1 I `server/test/bokslut.test.ts`, fallet «överför årets resultat» (rad 69): lägg F2.1 före godkännandet. Visa rött.
  - [ ] 2.2 Exportera `computeYearResult(client, companyId, fiscalYearId)` ur `server/src/services/bokslut.ts`: `loadFy`, `accountSums` och summan över 3000–8989 som i dag. `bookYearResult` anropar den efter låskontrollen; bokningen i övrigt orörd.
  - [ ] 2.3 `bokslut` grön.
- [ ] **Uppgift 3: postbeteckningarna (AC: 1, 3)**
  - [ ] 3.1 Skriv F3.1–F3.6. Visa F3.1, F3.3 och F3.4 röda (F3.2, F3.5 och F3.6 är vakter som är gröna redan).
  - [ ] 3.2 Nya texter i `CARD_TEXT`: periodiseringsfond, bolagsskatt, årets resultat, SIE-import och oläsbar SIE-text (fast text "SIE-texten går inte att läsa"). "nya konton" böjs som `kontolista`: 1 → "1 nytt konto".
  - [ ] 3.3 `describeApproval`: fyra grenar på `action`, före de generiska delarna. Räkenskapsåret slås upp efter `asUuid` med `one()`; en miss ger texten i F3.3 och inget anrop av `computeYearResult` eller `previewSieImport`. Belopp genom `kr()` när `amount_ore` är ett säkert heltal, annars utan belopp. `update_supplier_payment_details` får ingen gren: den generiska slingan ger redan "Leverantör: {namn}".
  - [ ] 3.4 F3.1–F3.6, `forslagskort-klartext` och `bokslut` gröna.
- [ ] **Uppgift 4: före → efter för betalningsmottagaren (AC: 2)**
  - [ ] 4.1 Skriv F4.1–F4.4. Visa F4.1, F4.2 och F4.4 röda (F4.3 är en vakt som är grön redan).
  - [ ] 4.2 `ApprovalExplanation` får fältet `changes?: { from; to }[]` (valfritt, så att `none` och `crm-org-name-norm`:s `toEqual` står kvar). Ny gren i `explainApproval` för `update_supplier_payment_details`: läs `name, bankgiro, plusgiro` ur `suppliers` efter `asUuid`; fel eller miss ger `none`.
  - [ ] 4.3 `forslagskort` bygger `andringar` ur `changes`, annars ur `change`, och maskar varje post med `utanUuid` som i dag.
  - [ ] 4.4 En rad överst i sessionsloggen i `docs/STATUS.md` (rad 154).
  - [ ] 4.5 F4.1–F4.4 gröna; `npm run typecheck`, `npm run build` och `npm test` gröna med inklistrad utdata.

## Dev Notes

### Läsbudget

Läs bara detta, utöver filerna i Förkrav som ändras:
- `docs/project-context.md` «### Testregler» (rad 91–111); `docs/STATUS.md` rad 154–165.
- epics.md (rad 340–347 Gemensamt, 721–742 Story 1.10) och architecture.md (AD-8, rad 312–325) ligger i planeringen, inte i kopian; stanna inte om de saknas. Avskrift: kriterierna ovan är epics.md rad 732–736 ordagrant och Mätbart sammanfattar rad 738–742; grindarna ur Gemensamt står i 4.5 och sessionsloggen i 4.4; AD-8 gör `server/src/services/approvalSummary.ts` till enda källan för kortets text, vyn får den bara genom `forslagskort()`/`avgjordRad()`, och `utanUuid`-passet körs innan modellen lämnas.
- `server/src/services/approvalSummary.ts` rad 24–66, 225–232, 289–338, 367–499, 515–531, 902–925, 963
```

## Utfall
Tester: 243 passed | 1 skipped (244) · Granskning: GODKANT | Samtliga acceptanskriterier och kryssade uppgifter är implementerade; inga konkreta fel hittades i ändringen. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
