# PRD-bygget redovisningen 2-16-kontantperioden-raknas-en-gang-och-en-betald-period-ar-inte-forfallen — PRD redovisningen 2-16-kontantperioden-raknas-en-gang-och-en-betald-period-ar-inte-forfallen: # Stor

Datum: 2026-12-09 16:17 · Branch: cto/prd-redovisningen-2-16-kontantperioden-raknas-en-gang-och-en-9434 · Kalla: 02-Områden/hermes/prd/redovisningen-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD redovisningen 2-16-kontantperioden-raknas-en-gang-och-en-betald-period-ar-inte-forfallen: # Story 2.16: Kontantperioden räknas en gång och en betald period är inte förfallen Delberättelse: 6 av 6 ur 2-2-agi-sku

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 2.16: Kontantperioden räknas en gång och en betald period är inte förfallen
Delberättelse: 6 av 6 ur 2-2-agi-skulden-raknas-exakt-en-gang-och-visas-per-loneperiod
Status: ready-for-dev
## Story
Som David vill jag att en obetald kontantperiod räknas en gång och att en period med registrerad skattebetalning inte står som förfallen, varken i skatteöversikten eller i prognosen, så att talet på Skatt går att följa tillbaka period för period.
**Kodbas:** redovisning. **Krav:** FR-23 (en AGI-period med bokförd och registrerad skattekontobetalning räknas inte som förfallet utflöde; andra förfallna skulder berörs inte). **Beror på:** 2.2 (`agiLiability` i `tax_overview.liability.agi`). Kriteriet håller på koden ur 2.2; delen bevisar det i provfilen och ändrar ingen kod. Periodernas läge och betalning och `overdue_ore` byggs i 2.9.
## Förkrav
```förkrav
fil: server/test/skatt-agi-skuld.test.ts ändras
fil: docs/STATUS.md ändras
fil: server/test/steering-liquidity.test.ts läses
fil: server/src/services/taxes.ts läses
fil: server/src/services/payroll.ts läses
fil: server/src/services/reports.ts läses
prov: skatt-agi-skuld ändras GRÖN
prov: crm-affarer-menyn berörs GRÖN
prov: crm-deals berörs GRÖN
prov: steering-liquidity berörs GRÖN
prov: uppdragsytan-avslutslaset berörs GRÖN
prov: uppdragsytan-avslutsregel berörs GRÖN
prov: uppdragsytan-dokumenten berörs GRÖN
prov: uppdragsytan-eskalering berörs GRÖN
prov: uppdragsytan-kontraktslivscykel berörs GRÖN
prov: uppdragsytan-slutkopian berörs GRÖN
prov: uppdragsytan-ytorna berörs GRÖN
tjanst: 127.0.0.1:5433 vitest kör alla prov mot den stående testdatabasen redovisning-vitest-pg
```
## Acceptance Criteria
**Given** en obetald kontantperiod före 2026-09 och en betald period med `payment_date` senast `as_of` **When** samma läsningar görs **Then** kontantperioden räknas en gång och den betalda perioden räknas inte som förfallen; andra förfallna skulder påverkas inte
3. **Given** en obetald kontantperiod före 2026-09 och en betald period med `payment_date` senast `as_of` **When** samma läsningar görs **Then** kontantperioden räknas en gång och den betalda perioden räknas inte som förfallen; andra förfallna skulder påverkas inte
   - *Mätbart:* R1 (regression, grönt före och efter), F1.
**Mätbart:** «samma läsningar» är `tax_overview` och `liquidity_forecast`, som i 2.2. R1 är skelettet R1.1 (`as_of` 2026-09-20) och F1 är skelettet F1.2 (`as_of` 2026-09-10, då bara den betalda perioden har passerat sin förfallodag). Båda är gröna på koden ur 2.2; fallistan står i Dev Notes → Mekanismen.
## Provskelett
```provskelett
kriterium 1 | server/test/skatt-agi-skuld.test.ts | R1.1
# Given Kontant AB med lönebesked 2026-07 och 2026-08, book_payroll_tax för 2026-07 med payment_date 2026-08-12 och en bokförd leverantörsfaktura på lev öre med förfallodag 2026-08-31
# When tax_overview och liquidity_forecast läses med as_of 2026-09-20
# Then AGI-skulden är 2026-08 en gång i båda, hink 0 är fakturan plus 2026-08, och leverantörskällan är fakturan
krav(skuld.agi_total_ore === agi['2026-08'] && agiKalla(f).amount_ore === agi['2026-08'] && forfallet(f) === lev + agi['2026-08'] && kalla(f, 'leverantorsfakturor').amount_ore === lev, "kontantperioden en gång, den betalda inte förfallen och fakturan orörd")
kriterium 2 | server/test/skatt-agi-skuld.test.ts | F1.2
# Given samma bolag, där den 10 september bara den betalda perioden 2026-07 har passerat sin förfallodag
# When tax_overview och liquidity_forecast läses med as_of 2026-09-10
# Then AGI-skulden är 2026-08 en gång i båda, och hink 0 är bara fakturan: den betalda perioden räknas inte som förfallen
krav(s10.agi_total_ore === agi['2026-08'] && agiKalla(f10).amount_ore === agi['2026-08'] && forfallet(f10) === lev && kalla(f10, 'leverantorsfakturor').amount_ore === lev, "den betalda perioden är inte förfallen och fakturan orörd")
```
## Tasks / Subtasks
- [ ] **Uppgift 1: Kontant AB och R1.1 (AC: 1)** — i provfilen ur 2.2, `describe` «Kontant AB»: `nyttLonebolag('Kontant AB', ['2026-07', '2026-08'])`; `book_payroll_tax` för 2026-07 med `payment_date` 2026-08-12 genom `koa` och `godkann` (svaret sparas som `betalning` och kräver 200); hjälparen `leverantorsfaktura(bolag, datum, forfallodag, netto)` efter mönstret i `server/test/steering-liquidity.test.ts` rad 186–192: `create_supplier` och `create_supplier_invoice` är inte känsliga och anropas direkt med `api.post`, som svarar 200 (som `create_employee` i `nyttLonebolag`), och bara `book_supplier_invoice` går genom `koa` och `godkann` (fakturadag 2026-08-01, förfallodag 2026-08-31, netto 80 000 öre med 25 % moms, `lev` = 100 000). Ny hjälpare `kalla(f, id)` (källan som måste finnas); `agiKalla(f)` blir `kalla(f, 'agi')`. R1.1 först. **Körning 1b:** grönt på koden ur 2.2 (regression), med skatt-agi-skuld och `npm run typecheck`.
- [ ] **Uppgift 2: F1.2 och sessionsloggen (AC: 2)** — F1.2 i «Kontant AB», med en kontroll med `expect` att 2026-09-10 ligger efter `agiDueDateForPeriod('2026-07')` och före `agiDueDateForPeriod('2026-08')`; grönt på koden ur 2.2 och uppgift 1 (regression). Sist en ny post överst under `## Sessionslogg (nyaste överst — FYLL PÅ HÄR)` i `docs/STATUS.md`, med huvudraden «- **{dagens datum} — Story 2.16 (redovisningen): en betald AGI-period står inte som förfallen:**» och **Ändrat** (fallen R1.1 och F1.2 i provfilen; ingen kod), **Prov** (R1.1 och F1.2), **Körning** (varje Körning med utfall, eller «inte kört — {skälet}») och **Driftnot** (ingen kod ändras; antalet actions är oförändrat). 2.2 har sin egen post; ingen befintlig post ändras. **Körning 2b:** skatt-agi-skuld och `npm run typecheck`, en i taget; proven som läser sessionsloggen körs av kedjan i hela sviten; går en inte att köra skrivs «inte kört — {skälet}» (inget HALT-skäl).
## Dev Notes
### Läsbudget
```lasbudget
prd.md rad 318-322
implementation-artifacts/2-2-agi-skulden-raknas-exakt-en-gang-och-visas-per-loneperiod.md ### Funktionen (kontrakt)
implementation-artifacts/2-1-en-historisk-skattekontobetalning-kan-registreras-utan-ny-bokforing.md ### Körmiljön i kedjans bygge
```
### Mekanismen
Kod: `server/src/services/taxes.ts` rad 41–113 (`unpaidPayrollPeriods`, `agiLiability`) och rad 203 (`agiDueDateForPeriod`); `server/src/services/reports.ts` rad 746–754 (`liquidityBucketIndex`). Kriteriet bärs av befintlig kod: `unpaidPayrollPeriods` väljer bara perioder utan betalningsrad med `payment_date <= as_of` (taxes rad 61–64), skulden och prognosens AGI-delar läser den, och en del hamnar i hink 0 bara när `due_date <= as_of`. Fallistan: betald period förbi förfallodagen (2026-07, båda fallen), obetald period förbi förfallodagen (2026-08 i R1.1), obetald period före förfallodagen (2026-08 i F1.2) och annan förfallen skuld (fakturan, båda fallen).
### Ordningskontroll (fall → uppgift)
| Fall | Behöver | Uppgift |
|---|---|---|
| R1.1 | riggen (1) och `taxLiability` ur 2.2 (grönt före och efter) | 1 |
| F1.2 | riggen (1), `agiDueDateForPeriod` och prognosen ur 2.2 | 2 |
### Beslutslogg (correct-course 2026-12-09)
- Beslut (valideringens fel 2–4 2026-12-07): delen bär bara kontantkriteriet, bevisat på kriteriets egna läsningar. Periodernas läge och betalning (frågan i `agiLiability`) och `overdue_ore` flyttas till 2.9, den första delen som läser dem; det ersätter 2.2:s beslut om var de byggs. Valideringens fel 1: leverantören och fakturan skapas med direkta anrop; bara bokföringen av fakturan går genom godkännandet.
### Självprövning före validering
- (1) ordning: R1.1 och F1.2 är gröna på koden ur 2.2 och riggen ur uppgift 1; ingen uppgift väntar på kod i en senare.
- (2) arkitektur: AD-3 (samma betalningsfakta); ingen migration, åtgärd, rutt eller kodändring.
- (3) befintlig_kod: kontantlön rör inte 2710/2731 (payroll rad 343–346); lönerna betalas ut den 25:e, före båda `as_of`; leverantörsmomsen blir en fordran utan hink och betalningens 2510 debet hamnar utanför hinkarna, så hink 0 är fakturan och AGI; `create_supplier` och `create_supplier_invoice` kör
```

## Utfall
Tester: 247 passed | 1 skipped (248) · Granskning: GODKANT | Kriteriet och båda kryssade uppgifterna är uppfyllda; inga konkreta fel hittades. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
