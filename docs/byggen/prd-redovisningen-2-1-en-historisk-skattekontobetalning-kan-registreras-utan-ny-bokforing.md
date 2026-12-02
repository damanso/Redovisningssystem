# PRD-bygget redovisningen 2-1-en-historisk-skattekontobetalning-kan-registreras-utan-ny-bokforing — PRD redovisningen 2-1-en-historisk-skattekontobetalning-kan-registreras-utan-ny-bokforing: # Story 2

Datum: 2026-12-02 17:15 · Branch: cto/prd-redovisningen-2-1-en-historisk-skattekontobetalning-kan--9417 · Kalla: 02-Områden/hermes/prd/redovisningen-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD redovisningen 2-1-en-historisk-skattekontobetalning-kan-registreras-utan-ny-bokforing: # Story 2.1: En historisk skattekontobetalning kan registreras utan ny bokföring Status: ready-for-dev <!-- Note: Valida

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 2.1: En historisk skattekontobetalning kan registreras utan ny bokföring

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

## Story

Som David,
vill jag kunna godkänna att en redan bokförd skattekontobetalning hör till en viss löneperiod, utan att något bokförs på nytt,
så att perioder som är betalda slutar visas som förfallna och CFO-överlämning 268 kan behandlas utan dubbelbokning.

**Kodbas:** redovisning. **Krav:** FR-23 (registreringsvägen och «betald räknas inte som förfallen»), genomfört enligt AD-3:s första del. AGI-skulden per period, Skatt-panelen och bruttolönens dubbelräkning hör till Story 2.2. **Beror på:** Story 1.1 (förslagskortet). Den är done enligt sprintplanen, och kortmodellen `forslagskort()` och etikettprovet finns i kopian (läst 2026-11-30). **Davids beslut 2026-10-16 (FR-23):** en godkänd registrering är slutgiltig. Ingen borttagningsväg byggs, och Davids ja per förslag är kontrollen.

**Hålet i dag, i en mening:** `payroll_tax_payments` skrivs bara av `bookPayrollTax`, som alltid bokför ett nytt verifikat först. En betalning som redan står i böckerna (2510 D / 1930 K) kan därför bara registreras genom att bokföras en gång till, och perioden räknas annars som förfallen i `tax_overview` och `liquidity_forecast` (kodgranskningen, FR-23; PRD lucka 1).

## Förkrav

```förkrav
fil: server/src/services/payroll.ts ändras
fil: server/src/actions/registry.ts ändras
fil: server/src/services/approvalSummary.ts ändras
fil: server/src/lib/errors.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/test/payroll-tax-link.test.ts ny
fil: server/test/forslagskort-klartext.test.ts ändras
fil: server/test/vy-kansliga-knappar.test.ts ändras
fil: server/test/payroll-tax-dublett.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/src/services/accounting/vouchers.ts ändras
fil: server/src/services/taxes.ts läses
fil: server/src/services/reports.ts läses
fil: server/src/actions/execute.ts läses
fil: server/src/http/routes/actions.ts läses
fil: server/src/services/auditService.ts läses
fil: server/src/domain/money.ts läses
fil: server/src/domain/taxTable30.ts läses
fil: server/src/http/middleware/errorHandler.ts läses
fil: server/src/db/pool.ts läses
fil: server/src/db/tx.ts läses
fil: server/migrations/0007_vouchers.sql läses
fil: server/migrations/0023_payroll.sql läses
fil: server/migrations/0037_voucher_reversal_unique.sql läses
fil: server/migrations/0039_payslip_payment_and_payroll_tax.sql läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/vitest.config.ts läses
fil: server/tsconfig.test.json läses
fil: server/test/liquiditySources.test.ts läses
fil: server/test/voucher-links.test.ts läses
fil: server/test/payroll-historical.test.ts läses
fil: server/test/payroll-payment.test.ts läses
fil: server/test/forslagskort-beslut.test.ts läses
fil: server/test/mcp.test.ts läses
fil: server/test/uppdragsytan-godkannandevag.test.ts läses
fil: server/test/uppdragsytan-utskick.test.ts läses
fil: server/test/steering-liquidity.test.ts läses
fil: server/test/accounting.test.ts läses
fil: server/test/crm-sandvag.test.ts läses
fil: server/test/sandvagHelper.ts läses
fil: CLAUDE.md läses
fil: docs/ARKITEKTUR.md läses
fil: docs/project-context.md läses
prov: payroll-tax-link nytt GRÖN
prov: forslagskort-klartext ändras GRÖN
prov: vy-kansliga-knappar ändras GRÖN
prov: payroll-tax-dublett ändras GRÖN
prov: liquiditySources berörs GRÖN
prov: payroll-payment berörs GRÖN
prov: payroll-historical berörs GRÖN
prov: voucher-links berörs GRÖN
prov: forslagskort-beslut berörs GRÖN
prov: mcp berörs GRÖN
prov: steering-liquidity berörs GRÖN
prov: accounting berörs GRÖN
prov: crm-sandvag berörs GRÖN
tjanst: 127.0.0.1:5433 vitest kör alla prov mot den stående testdatabasen redovisning-vitest-pg
```

Blocket deklarerar filer i repot och vitest-sviter, alla GRÖNA. Berättelsen lägger inte till något paket, ingen migration och ingen rutt. Inga `beroende:`-, `kontrakt:`-, `kommando:`-, `kraver:`- eller `namner:`-rader står i blocket. Skälen står i Dev Notes under «Förkravsblocket och kedjan cto», och provvaktens baslinje står under «Baslinjen (provvakten)».

## Acceptance Criteria

Kriterierna står ordagrant som i epics.md (Story 2.1). Raderna *Mätbart (berättelsen)* säger hur kriteriet uppfylls och visas: mekanismen som gör det sant genom konstruktion och den ändliga listan av fall som proven prövar. Ingen rad ändrar ett kriteriums innebörd. Fallens id (R, S, A, F, K, V, D) står först i provens titlar och förklaras under Dev Notes → Testkrav.

1. **Given** en löneperiod med bokförda lönebesked och utan rad i `payroll_tax_payments`, och ett befintligt bokfört verifikat i bolaget som betalar skatten från bankkontot
   **When** den nya åtgärden `link_payroll_tax_payment` (`sensitivity: 'sensitive'`, indata `{ period: 'YYYY-MM', voucher_id }`) begärs av agent eller människa
   **Then** svaret är 202 och ingenting skrivs före godkännandet

   *Mätbart (berättelsen):*
   - **Mekanismen är en enda väg in.** Åtgärden har ett bokstavligt `sensitivity: 'sensitive'` i registret, och `executeAction` köar varje sådan åtgärd utan att köra handlern (`server/src/actions/execute.ts` rad 91). REST, MCP och vyn går alla genom `executeAction`. Tjänstefunktionen `linkPayrollTaxPayment` anropas bara av registrets handler. VK1.1 i `server/test/vy-kansliga-knappar.test.ts` fäller en känslig åtgärd utan rad i tabellen `KANSLIGA_FUNKTIONER`, och VK1.2 fäller en import av funktionen under `server/src/http/`.
   - **Fallistan:** A1 (agent-token och människa ger 202 var, och efter båda är antalet betalningsrader för bolaget 0, verifikatantalet oförändrat och antalet auditrader `payroll_tax.linked` 0); A1 prövar också att en användare utan medlemskap får 403 eller 404 och att ogiltig indata (`period: '2026-13'`, saknat `voucher_id`, en okänd nyckel) ger 400 `validation_error`, i båda fallen utan nytt förslag i kön.

2. **Given** det väntande förslaget
   **When** en människa godkänner det
   **Then** exakt en rad skrivs i `payroll_tax_payments` som pekar på det befintliga verifikatet, med `amount_ore` ur verifikatets kredit på bankkontot (samma kontokonstant som `bookPayrollTax`), `tax_ore` och `employer_contribution_ore` ur periodens lönebesked och betaldatum lika med verifikatets datum
   **And** inget verifikat skapas (verifikatantalet är oförändrat), och auditraden `payroll_tax.linked` skrivs i samma transaktion

   *Mätbart (berättelsen):*
   - **Mekanismen:** `linkPayrollTaxPayment` i `server/src/services/payroll.ts` gör en enda INSERT i `payroll_tax_payments` och anropar aldrig `postVoucher`. Beloppen läses av en enda läsfunktion, `payrollTaxLinkFacts`, som också förslagskortet läser (uppgift 4). Verifikatet och dess rader läses genom bokföringstjänstens exporterade `getVoucher` (`server/src/services/accounting/vouchers.ts`), aldrig med egen SQL mot `vouchers` eller `voucher_lines` (architecture.md, Service Boundaries). Kreditsumman är summan av radernas `credit_ore` på kontokonstanten `BANK_ACCOUNT` (1930), samma konstant som `bookPayrollTax` krediterar. Skatt och avgift summeras över periodens lönebesked med `status = 'booked'`, samma urval som `unpaidPayrollPeriods` i `server/src/services/taxes.ts` räknar som skuld. `writeAudit` körs med samma `client` som INSERT.
   - **Fallistan:** S1 (tjänsten i en öppen transaktion: resultatets fält, en rad och en auditrad synliga i transaktionen, oförändrat verifikatantal, och efter ROLLBACK varken rad eller auditrad, som visar att båda hör till samma transaktion); A2 (godkännandet över REST ger 200, exakt en rad med väntade värden, oförändrat verifikatantal, auditraderna `payroll_tax.linked` och `action.approved_executed`).

3. **Given** var och en av följande lägen: verifikatet finns inte i bolaget; verifikatet är återfört eller är
```

## Utfall
Tester: 240 passed | 1 skipped (241) · Granskning: GODKANT | Alla sex acceptanskriterier är implementerade och båda tidigare UUID-låsfynden är åtgärdade med samtidighetsprov. · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **gpt-6.1-sol** (RESERVVAG - forstahandsvalet hade natt sitt tak)
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade gpt-6.1-sols arbete.

effort: ingen Claude-start i den här körningen
Allt pa Davids abonnemang - inga API-tokens.
