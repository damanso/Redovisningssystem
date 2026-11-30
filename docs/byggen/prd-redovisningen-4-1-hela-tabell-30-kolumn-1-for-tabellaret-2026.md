# PRD-bygget redovisningen 4-1-hela-tabell-30-kolumn-1-for-tabellaret-2026 — PRD redovisningen 4-1-hela-tabell-30-kolumn-1-for-tabellaret-2026: # Story 4.1: Hela tabell 30 kolum

Datum: 2026-11-30 16:36 · Branch: cto/prd-redovisningen-4-1-hela-tabell-30-kolumn-1-for-tabellaret-9407 · Kalla: 02-Områden/hermes/prd/redovisningen-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD redovisningen 4-1-hela-tabell-30-kolumn-1-for-tabellaret-2026: # Story 4.1: Hela tabell 30 kolumn 1 för tabellåret 2026 Status: ready-for-dev <!-- Note: Validation is optional. Run va

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 4.1: Hela tabell 30 kolumn 1 för tabellåret 2026

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

## Story

Som David,
vill jag att preliminärskatten räknas ur hela Skatteverkets tabell 30, även för lägre löner,
så att varje lönebesked har exakt den skatt tabellen anger och ingen schablon.

**Kodbas:** redovisning. **Krav:** FR-16 (preliminärskatt enligt tabell 30 kolumn 1, årsversionerad; regression för övrig lydelse). **Beror på:** inga.

Davids svar 2026-10-24 (/beslut #295): «Ja». Hermes startar en driftsession med nätåtkomst som hämtar Skatteverkets öppna textfil för månadslön 2026 (inte Excel eller pdf, ingen inloggning), prövar de sex kontrollvärdena och, om alla stämmer, checkar in filen oförändrad med källraden KALLA.md i main i server/test/fixtures/skatteverket/. Avviker något stoppar sessionen och frågar David. Ingen fråga till David återstår för berättelsen. Bygget hämtar ingenting, och saknas filerna i main när bygget startar stannar uppgift 1.1 med det röda besked som kriteriet föreskriver (Dev Notes → Väntan och släppet). Redan före bygget stoppar förkontrollens K3 det så länge KALLA.md saknas (bygget #9282, 2026-10-24, Varv 4). Raden står också i berättelsens text i _bmad-output/planning-artifacts/epics.md.

Förkrav i drift: Skatteverkets publicerade fil för tabell 30, tabellår 2026 (månadslön, i textform), ligger oförändrad och incheckad i main i katalogen server/test/fixtures/skatteverket/, tillsammans med källraden KALLA.md (filnamn, adress, sha256, hämtdatum och format), innan bygget startar. Den som lägger in filerna är Hermes driftsession enligt Davids ja 2026-10-24. Kedjan cto når inte nätet («nat: nej» i kedjornas förmågor), så varken utvecklaren eller kedjan kan hämta filen.

**Läget i dag, i fyra meningar** (läst 2026-10-21 i kopian av main):
- `TABLE_30_2026` i `server/src/domain/taxTable30.ts` (rad 26–34) börjar på 39 801 kr. Under det ger `table30TaxOre` `null` (rad 78–91).
- `computePayslipTax` i `server/src/services/payroll.ts` (rad 99–109) gör då `null` till en platt sats ur den anställdas `tax_rate`, märkt `flat_rate`. Det sker för löner under 39 801 kr och för varje år utan tabell, alltså en tyst reservberäkning.
- Ingen fil från Skatteverket fanns i repot 2026-10-21. Tabellvärdena står inmatade i koden, och ingen källa, adress eller sha256 står där. Sedan driftsessionens incheckning ligger källfilen och KALLA.md i main (Dev Notes → Väntan och släppet, Varv 5).
- Bygget lägger in hela kolumn 1 ur Skatteverkets fil, låter ett prov jämföra varje krona med filen och tar bort den platta satsen. Ett år utan tabell ger då felet `tax_table_missing`.

## Förkrav

```förkrav
fil: server/src/domain/taxTable30.ts ändras
fil: server/src/services/payroll.ts ändras
fil: server/src/actions/registry.ts ändras
fil: server/test/payroll-tax.test.ts ändras
fil: server/test/payroll-historical.test.ts ändras
fil: server/test/agi.test.ts ändras
fil: server/test/draft-delete.test.ts ändras
fil: server/test/k10-new-model.test.ts ändras
fil: server/test/k10.test.ts ändras
fil: server/test/ku10.test.ts ändras
fil: server/test/payroll.test.ts ändras
fil: server/test/taxes.test.ts ändras
fil: server/test/voucher-links.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/ACCEPTANS.md ändras
fil: README.md ändras
fil: docs/STATUS.md ändras
fil: server/test/fixtures/skatteverket/KALLA.md läses
fil: server/test/fixtures/skatteverket/allmanna-tabeller-manad.txt läses
fil: server/src/lib/errors.ts läses
fil: server/src/http/middleware/errorHandler.ts läses
fil: server/src/actions/execute.ts läses
fil: server/src/services/agi.ts läses
fil: server/src/services/payslipPdf.ts läses
fil: server/src/http/view/routes.ts läses
fil: server/src/domain/bankdays.ts läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/test/payroll-payment.test.ts läses
fil: server/test/payroll-tax-dublett.test.ts läses
fil: server/test/payslip-ackumulerat.test.ts läses
fil: server/test/documents.test.ts läses
fil: server/test/liquiditySources.test.ts läses
fil: server/test/usability-fixes.test.ts läses
fil: server/test/acceptans-k2.test.ts läses
fil: server/test/utskickHelper.ts läses
fil: server/test/uppdragsytan-utskick.test.ts läses
fil: server/test/uppdragsytan-undantag.test.ts läses
fil: server/test/uppdragsytan-beslut.test.ts läses
fil: server/test/uppdragsytan-godkannandevag.test.ts läses
fil: server/test/uppdragsytan-baselineorsak.test.ts läses
fil: server/test/fakturanummer-samtidighet.test.ts läses
fil: server/test/crm-sandvag.test.ts läses
fil: server/test/sandvagHelper.ts läses
fil: server/test/kvittobilagor-lagring.test.ts läses
fil: server/test/vat-declaration.test.ts läses
fil: server/test/uppdragsytan-stromniva.test.ts läses
fil: server/test/stromnivaHelper.ts läses
fil: server/test/steering-liquidity.test.ts läses
fil: server/test/crm-affarer-menyn.test.ts läses
fil: server/test/crm-deals.test.ts läses
fil: server/test/uppdragsytan-kontraktslivscykel.test.ts läses
fil: server/test/uppdragsytan-ytorna.test.ts läses
fil: server/test/uppdragsytan-eskalering.test.ts läses
fil: server/src/lib/validation.ts läses
fil: server/src/services/vatDeclaration.ts läses
fil: server/src/domain/money.ts läses
fil: server/migrations/0043_payslip_tax_source_historical.sql läses
fil: Dockerfile läses
fil: server/vitest.config.ts läses
fil: server/tsconfig.json läses
fil: server/tsconfig.test.json läses
fil: server/package.json läses
fil: package.json läses
fil: CLAUDE.md läses
fil: docs/ARKITEKTUR.md läses
fil: docs/project-context.md läses
prov: payroll-tax ändras GRÖN
prov: payroll-historical ändras GRÖN
prov: agi ändras GRÖN
prov: draft-delete ändras GRÖN
prov: k10-new-model ändras GRÖN
prov: k10 ändras GRÖN
prov: ku10 ändras GRÖN
prov: payroll ändras GRÖN
prov: taxes ändras GRÖN
prov: voucher-links ändras GRÖN
prov: payroll-payment berörs GRÖN
prov: payroll-tax-dublett berörs GRÖN
prov: payslip-ackumulerat berörs GRÖN
prov: documents berörs GRÖN
prov: liquiditySources berörs GRÖN
prov: usability-fixes berörs GRÖN
prov: acceptans-k2 berörs GRÖN
prov: uppdragsytan-utskick berörs GRÖN
prov: uppdragsytan-undantag berörs GRÖN
prov: uppdragsytan-beslut berörs GRÖN
prov: uppdragsytan-godkannandevag berörs GRÖN
prov: uppdragsytan-baselineorsak berörs GRÖN
prov: fakturanummer-samtidighet berörs GRÖN
prov: crm-sandvag berörs GRÖN
prov: kvittobilagor-lagring berörs GRÖN
prov: vat-declaration berörs GRÖN
prov: uppdragsytan-stromniva berörs GRÖN
prov: steering-liquidity berörs GRÖN
prov: crm-affarer-menyn berörs GRÖN
prov: crm-deals berörs GRÖN
prov: uppdragsytan-kontraktslivscykel berörs GRÖN
prov: uppdragsytan-ytorna berörs GRÖN
prov: uppdragsytan-eskalering berörs GRÖN
tjanst: 127.0.0.1:5433 vitest kör alla prov mot den stående testdatabasen redovisning-vitest-pg
kommando: git status --porcelain -- server/src/domain/taxTable30.ts server/src/services/payroll.ts server/src/actions/registry.ts server/test/payroll-tax.test.ts server/test/payroll-historical.test.ts server/test/agi.test.ts server/test/draft-delete.test.ts server/test/k10-new-model.test.ts server/test/k10.test.ts server/test/ku10.test.ts server/test/payroll.test.ts server/test/taxes.test.ts server/test/voucher-links.test.ts docs/MCP_ACTIONS.md docs/ACCEPTANS.md README.md docs/STATUS.md server/test/fixtures/skatteverket
kommando: git ls-files -- server/test/fixtures/skatteverket
```

Blocket är slutet, och det som saknas i det saknas med avsikt:
- **Inga läsrader för planeringen eller för hermes/** (correct-course varv 5, 2026-11-30). För kedjan cto prövar K3 varje `läses`-rad med lstat i redovisningens repo (/opt/redovisning). Där finns ingen hermes/, och _bmad/ och _bmad-output/ läggs in av kedjan först efter förkontrollen och tas bort efter varje bygge (installera() och stada() i hermes/skills/bmad_story.py). En sådan rad blev därför RÖD «fi
```

## Utfall
Tester: 238 passed | 1 skipped (239) · Granskning: GODKANT | Alla acceptanskriterier är implementerade; inga konkreta fel har identifierats och kedjans typkontroll och testsvit är gröna. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **gpt-6.1-sol** (RESERVVAG - forstahandsvalet hade natt sitt tak)
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5 och gpt-6.1-sols arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
