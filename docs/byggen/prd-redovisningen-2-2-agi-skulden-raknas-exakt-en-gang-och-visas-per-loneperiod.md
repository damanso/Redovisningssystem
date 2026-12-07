# PRD-bygget redovisningen 2-2-agi-skulden-raknas-exakt-en-gang-och-visas-per-loneperiod — PRD redovisningen 2-2-agi-skulden-raknas-exakt-en-gang-och-visas-per-loneperiod: # Story 2.2: AGI-sk

Datum: 2026-12-07 11:12 · Branch: cto/prd-redovisningen-2-2-agi-skulden-raknas-exakt-en-gang-och-v-9431 · Kalla: 02-Områden/hermes/prd/redovisningen-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD redovisningen 2-2-agi-skulden-raknas-exakt-en-gang-och-visas-per-loneperiod: # Story 2.2: AGI-skulden räknas exakt en gång och visas per löneperiod Delberättelse: 1 av 6 ur 2-2-agi-skulden-raknas-e

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 2.2: AGI-skulden räknas exakt en gång och visas per löneperiod
Delberättelse: 1 av 6 ur 2-2-agi-skulden-raknas-exakt-en-gang-och-visas-per-loneperiod
Status: ready-for-dev
## Story
Som David,
vill jag att skatteöversikten och likviditetsprognosen visar samma AGI-skuld, räknad en gång, och att jag kan se den period för period,
så att talet på Skatt går att lita på och att följa tillbaka.
**Kodbas:** redovisning. **Krav:** FR-23 (exakt en skuld och samma betalningsfakta), FR-17 (bruttometodens dubbelräkning, PRD lucka 2). **Beror på:** inga. Den här delen: bruttolönen räknas en gång, genom funktionen `agiLiability` som `taxLiability` läser. Kontantperioden och periodernas lägen (2.16), panelen (2.9), resten på Skatt (2.10), en enda väg in (2.11) och Kassaflödet (2.12) följer.
## Förkrav
```förkrav
fil: server/src/services/taxes.ts ändras
fil: server/src/services/reports.ts ändras
fil: docs/STATUS.md ändras
fil: server/src/services/payroll.ts läses
fil: server/test/payroll-tax-link.test.ts läses
prov: skatt-agi-skuld nytt GRÖN
prov: payroll-tax-link berörs GRÖN
prov: taxes berörs GRÖN
prov: liquiditySources berörs GRÖN
prov: steering-liquidity berörs GRÖN
prov: crm-affarer-menyn berörs GRÖN
prov: crm-deals berörs GRÖN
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
**Given** en bokförd bruttolön för en period från och med 2026-09 utan skattekontobetalning **When** `tax_overview` och `liquidity_forecast` läses **Then** AGI-skulden är exakt lönebeskedets skatt plus arbetsgivaravgift i båda, inte två gånger, och de två visar samma AGI-tal
2. **Given** en bokförd bruttolön för en period från och med 2026-09 utan skattekontobetalning **When** `tax_overview` och `liquidity_forecast` läses **Then** AGI-skulden är exakt lönebeskedets skatt plus arbetsgivaravgift i båda, inte två gånger, och de två visar samma AGI-tal
   - *Mätbart:* E1.
**Mätbart:** E1 är skeletten E1.1 och E1.2. Kontantkriteriet och dess fall R1 och F1 står i 2.16.
## Provskelett
```provskelett
kriterium 1 | server/test/skatt-agi-skuld.test.ts | E1.1
# Given Bruttolön AB med ett bokfört lönebesked för 2026-09 och ingen skattekontobetalning
# When tax_overview och liquidity_forecast läses med as_of 2026-10-20
# Then AGI-talet är lönebeskedets skatt plus avgift i båda, en gång
krav(skuld.agi_total_ore === agi['2026-09'] && agiKalla(f).amount_ore === agi['2026-09'] && forfallet(f) === agi['2026-09'], "bruttoperioden räknas en gång och lika i skatteöversikten och prognosen")
kriterium 2 | server/test/skatt-agi-skuld.test.ts | E1.2
# Given samma bolag och samma as_of
# When tax_overview och liquidity_forecast läses
# Then skatten och avgiften är var för sig lönebeskedets, och prognosens AGI-källa är samma tal
krav(skuld.employee_tax_ore === skatt['2026-09'] && skuld.employer_contribution_ore === avgift['2026-09'] && agiKalla(f).amount_ore === skuld.agi_total_ore, "skatt och avgift räknas inte två gånger")
```
## Tasks / Subtasks
- [ ] **Uppgift 1: `agiLiability` och månadsrullningens rest (AC: 1, 2)** — i taxes-tjänsten `agiLiability(client, companyId, asOf)` enligt Dev Notes → Funktionen (kontrakt), med JSDoc på svenska. I reports-tjänstens `liquidityByMonth` blir `agi_account_rest_ore` `rest_ore` ur `agiLiability(client, companyId, cash.as_of)`, och `agiRestFromParts` tas bort med importer som blir oanvända (`GROSS_METHOD_FROM_PERIOD` i reports-tjänsten). `taxLiability` och `agiPartsFor` ändras inte i uppgiften. **Körning 1b:** steering-liquidity (N3: resten 30 000 före och efter, eftersom saldot minus de obetalda bruttoperioderna är dagens rest), liquiditySources och `npm run typecheck`.
- [ ] **Uppgift 2: Riggen, `taxLiability` och sessionsloggen (AC: 1, 2)** — ny provfil skatt-agi-skuld i server/test (prov-raden i Förkrav) med filhuvud på svenska (risken: AGI-skulden räknas två gånger för bruttoperioder eller olika i skatteöversikten, prognosen och vyerna; FR-23, FR-17, AD-3; lagren: funktionen i en transaktion, REST och vyerna). Kopiera riggen ur `server/test/payroll-tax-link.test.ts` rad 19–106 och 140–157 (`koa`, `godkann`, `nyttLonebolag`, `prognos`, `forfallet`, `inTenantTransaction`, toppnivåns `registerUser('agiskuld')` och vyns session `ua`); `nyttLonebolag` ger också `skatt[period]` och `avgift[period]` ur `create_payslip`. Nya hjälpare: `skuld(bolag, asOf)` (`result.liability` ur `tax_overview`) och `agiKalla(f)` (källan `agi`, som måste finnas). Förfallodagar med `agiDueDateForPeriod`, aldrig som literal. E1.1 och E1.2 först, i `describe` «Bruttolön AB» (2026-09, `as_of` 2026-10-20). **Körning 2a:** röda (två gånger). Sedan får `TaxLiability` fältet `agi: AgiLiability`, och `employee_tax_ore`, `employer_contribution_ore` och `agi_total_ore` tas ur det (kommentarerna rad 21–26 och 79–83 skrivs om). `agiPartsFor` ändras inte: dess rest mot `agi_total_ore` blir 0 (reports rad 691). `unpaidPayrollPeriods` står kvar exporterad tills 2.11. Sist en ny post överst under `## Sessionslogg (nyaste överst — FYLL PÅ HÄR)` i `docs/STATUS.md`, med huvudraden «- **{dagens datum} — Story 2.2 (redovisningen): AGI-skulden räknas en gång för bruttoperioder:**» och **Ändrat** (`agiLiability` i taxes-tjänsten; `taxLiability` och månadsrullningens AGI-rest läser den), **Prov** (E1.1, E1.2 och N3), **Körning** (varje Körning med utfall, eller «inte kört — {skälet}») och **Driftnot** (septemberlönen och senare räknas en gång efter driftsättningen, så AGI-talet på Skatt och i prognosen sjunker med en obetald bruttoperiods skatt och avgift; antalet actions är oförändrat). Ingen befintlig post ändras. **Körning 2b:** skatt-agi-skuld, payroll-tax-link, taxes, liquiditySources, steering-liquidity och `npm run typecheck`, en i taget; de andra berörda proven läser sessionsloggen och körs av kedjan i hela sviten; går en inte att köra skrivs «inte kört — {skälet}» (inget HALT-skäl).
## Dev Notes
### Läsbudget
```lasbudget
architecture.md rad 207-213
prd.md rad 318-322
implementation-artifacts/2-1-en-historisk-skattekontobetalning-kan-registreras-utan-ny-bokforing.md ### Körmiljön i kedjans bygge
```
Kod: `server/src/services/taxes.ts` rad 21–107; `server/src/services/payroll.ts` rad 37 och 300–345; `server/src/services/reports.ts` rad 664–705 och 1065–1134; sessionsproven Z1 och JG1.2 i provet steering-liquidity rad 2302–2390.
### Funktionen (kontrakt)
- `AgiLiability`: `as_of`; `rest_ore` = kreditsaldot på 2710–2719 och 2730–2739 till `as_of` (`accountSums`, `creditBalance`) minus de obetalda bruttoperiodernas skatt och avgift; `employee_tax_ore` (saldot 2710–2719 plus de obetalda kontantperiodernas skatt); `employer_contribution_ore` (saldot 2730–2739 plus deras avgift); `total_ore` (summan av de två, lika med de obetalda periodernas belopp plus `rest_ore`).
- De obetalda perioderna är `unpaidPayrollPeriods(client, companyId, asOf)`, och en period är brutto när den är `>= GROSS_METHOD_FROM_PERIOD` (payroll-tjänsten rad 37). Bruttoperioden räknas en gång eftersom `bookPayslip` krediterar 2710 och 2731 från 2026-09 (payroll-tjänsten rad 335–341), så den läggs inte till en andra gång.
- Gränser: `(client, companyId, asOf)`, `company_id` i varje fråga, parametriserad SQL; importen taxes → payroll är ny och utan cykel. Perioderna med läge, betalning och `overdue_ore` byggs i 2.16, `rest_text` i 2.10 och `method` i 2.11.
### Ordningskontroll (fall → uppgift)
| Fall | Behöver | Uppgift |
|---|---|---|
| N3 i steering-liquidity (befintligt) | `agiLiability` och `rest_ore` i månadsrullningen | 1 |
| E1.1, E1.2; Z1 och JG1.2 i steering-liquidity (befintliga) | `taxLiability` ur funktionen, prognosens rest mot `agi_total_ore` (reports rad 691) f
```

## Utfall
Tester: 247 passed | 1 skipped (248) · Granskning: GODKANT | Båda acceptanskriterierna och de kryssade uppgifterna är implementerade; inga konkreta fel hittades inom delberättelsens omfattning. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
