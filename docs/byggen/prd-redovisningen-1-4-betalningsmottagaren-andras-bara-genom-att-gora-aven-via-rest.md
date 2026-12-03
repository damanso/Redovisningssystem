# PRD-bygget redovisningen 1-4-betalningsmottagaren-andras-bara-genom-att-gora-aven-via-rest — PRD redovisningen 1-4-betalningsmottagaren-andras-bara-genom-att-gora-aven-via-rest: # Story 1.4: Be

Datum: 2026-12-03 01:20 · Branch: cto/prd-redovisningen-1-4-betalningsmottagaren-andras-bara-genom-9418 · Kalla: 02-Områden/hermes/prd/redovisningen-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD redovisningen 1-4-betalningsmottagaren-andras-bara-genom-att-gora-aven-via-rest: # Story 1.4: Betalningsmottagaren ändras bara genom Att göra, även via REST Status: ready-for-dev <!-- Note: Validation 

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 1.4: Betalningsmottagaren ändras bara genom Att göra, även via REST

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

## Story

Som David,
vill jag att en leverantörs bankgiro och plusgiro bara kan ändras genom ett förslag jag godkänner, vilken väg ändringen än kommer,
så att ingen betalning kan styras om till ett annat konto utan mitt ja.

**Kodbas:** redovisning. **Krav:** FR-43 (hela lydelsen), FR-38. Arkitektur: AD-1 (REST-schemat `SupplierUpdate` förlorar `bankgiro` och `plusgiro`) och UX-mönstret «Inga tysta utfall» för kund- och leverantörskortet. **Beror på:** inga. **Senare berättelser som bygger på den här:** 1.10 (förslagskortets före → efter för betalningsmottagaren läser samma åtgärd; den här berättelsen rör inte kortet).

## Förkrav

```förkrav
fil: server/src/services/parties.ts ändras
fil: server/src/actions/registry.ts ändras
fil: server/src/http/routes/parties.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/test/party-update.test.ts ändras
fil: server/test/vy-kansliga-knappar.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/src/lib/updateBuilder.ts läses
fil: server/src/lib/errors.ts läses
fil: server/src/lib/validation.ts läses
fil: server/src/services/auditService.ts läses
fil: server/src/services/gdpr.ts läses
fil: server/src/services/approvalSummary.ts läses
fil: server/src/actions/execute.ts läses
fil: server/src/db/tx.ts läses
fil: server/src/http/routes/companies.ts läses
fil: server/src/http/routes/actions.ts läses
fil: server/src/http/middleware/errorHandler.ts läses
fil: server/src/http/middleware/companyAccess.ts läses
fil: server/migrations/0003_audit_log.sql läses
fil: server/test/helpers.ts läses
fil: server/test/setup.ts läses
fil: server/test/actions.test.ts läses
fil: server/test/business.test.ts läses
fil: server/test/view-create-flows.test.ts läses
fil: server/test/crm-sfar-3.test.ts läses
fil: server/test/forslagskort-klartext.test.ts läses
fil: server/test/voucher-links.test.ts läses
fil: server/vitest.config.ts läses
fil: server/package.json läses
fil: package.json läses
fil: CLAUDE.md läses
fil: docs/ARKITEKTUR.md läses
fil: docs/project-context.md läses
prov: party-update ändras GRÖN
prov: vy-kansliga-knappar ändras GRÖN
prov: business berörs GRÖN
prov: actions berörs GRÖN
prov: tenant-isolation berörs GRÖN
prov: view-create-flows berörs GRÖN
prov: forslagskort-klartext berörs GRÖN
prov: crm-sfar-3 berörs GRÖN
prov: gdpr berörs GRÖN
prov: entity-links berörs GRÖN
prov: radlangd berörs GRÖN
prov: kund-projekt-tid berörs GRÖN
prov: steering-liquidity berörs GRÖN
prov: crm-affarer-menyn berörs GRÖN
prov: crm-deals berörs GRÖN
prov: uppdragsytan-avslutsregel berörs GRÖN
prov: uppdragsytan-ytorna berörs GRÖN
prov: uppdragsytan-dokumenten berörs GRÖN
prov: uppdragsytan-eskalering berörs GRÖN
prov: uppdragsytan-kontraktslivscykel berörs GRÖN
prov: uppdragsytan-godkannandevag berörs GRÖN
prov: uppdragsytan-beslut berörs GRÖN
prov: uppdragsytan-utskick berörs GRÖN
prov: crm-sandvag berörs GRÖN
prov: handgrepp berörs GRÖN
prov: ovrigtforslag berörs GRÖN
prov: bakvag berörs GRÖN
prov: svepet berörs GRÖN
prov: manniskosparr berörs GRÖN
tjanst: 127.0.0.1:5433 vitest kör alla prov mot den stående testdatabasen redovisning-vitest-pg
```

Blocket deklarerar filerna i repot, vitest-sviterna, testdatabasen och de Hermes-prov som läser en fil som berättelsen ändrar. De åtta vitest-sviterna från steering-liquidity till uppdragsytan-kontraktslivscykel läser docs/STATUS.md, som uppgift 5.3 ändrar; vad var och en kräver av sessionsposten står i Dev Notes → Befintliga prov som berörs. De fem sista prov-raderna är Hermes-prov (under hermes/prov, körs av provvakten): handgrepp och ovrigtforslag läser docs/MCP_ACTIONS.md, och bakvag, svepet och manniskosparr läser registret ur den driftsatta releasen. Alla fem är GRÖNA eller KUNDE_INTE med grunden GRON i provvaktens senaste körning (Dev Notes → Baslinjen). Det nya avsnittet i docs/MCP_ACTIONS.md hamnar utanför avsnittet «## Uppdragsytan», som är det enda handgrepp räknar åtgärdsnamn i.

Sex slag av rader står medvetet inte i blocket, med samma skäl som i Story 1.2 och 1.3, som godkändes med samma form:
- **Inga `beroende:`-rader.** I kedjan cto läser förkontrollens K5 bara rotens package.json, som saknar beroenden, så varje paketrad blir RÖD. Berättelsen lägger inte till något paket. Paketen den använder (express, zod, pg, vitest och supertest) står redan i `server/package.json`.
- **Inga `kommando:`-rader.** K7 godtar bara git-läsformer, och kedjans utvecklarroll har inget skal (Dev Notes → Körmiljön i kedjans bygge).
- **Inga `kontrakt:`-rader.** Allt fallen förutsätter (rutter, funktioner och tabeller) finns i samma repo och prövas av vitest-sviterna ovan.
- **Inga rader för Hermes-prov som inte är GRÖNA.** Fyra Hermes-prov nämner en modul som berättelsen ändrar och var inte GRÖNA i provvaktens senaste körning (Dev Notes → Baslinjen). I kedjan cto fäller K4 varje `prov:`-rad som inte är GRÖN, och K9 gäller inte där (underlaget kedjans-formagor.md).
- **Inga `kraver:`-rader.** Bygget kräver ingen förmåga som kedjan cto saknar.
- **Inga `namner:`-rader.** Inget av orden i ordregeln står i berättelsens text, och bygget rör varken schemaläggning, systemtjänster eller förhöjd behörighet.

Inget nytt paket, ingen migration, ingen ny rutt, ingen ny åtgärd, ingen ny provfil och ingen åtgärd som byter känslighet.

## Acceptance Criteria

1. **Given** en leverantör med bankgiro och plusgiro
   **When** `PATCH /api/companies/:id/suppliers/:supplierId` skickas med `bankgiro` eller `plusgiro`, med mänsklig identitet eller agent-token
   **Then** svaret är 400 `validation_error` (schemat `SupplierUpdate` saknar fälten och är `.strict()`), leverantörens bankgiro och plusgiro är oförändrade och ingen auditrad om ändring skrivs

2. **Given** samma leverantör
   **When** `update_supplier_payment_details` begärs av agent eller människa
   **Then** svaret är 202 och bankgiro eller plusgiro ändras först när en människa godkänt förslaget, med auditrad i samma transaktion

   *Mätbart (kriterium 1 och 2, och berättelsens «bara genom Att göra»):* invarianten är att bankgiro och plusgiro på en befintlig leverantör bara skrivs efter ett mänskligt godkännande av `update_supplier_payment_details`. Mekanismen är tre lager, alla genom konstruktion:
   - **En tillåtelselista i tjänsten.** `SUPPLIER_UPDATE` i `server/src/services/parties.ts` förlorar `bankgiro` och `plusgiro`. `updateSupplier` kan därför aldrig skriva fälten, vem som än anropar den (REST, `update_supplier`, vyns rättning); `buildAllowlistedUpdate` hoppar över nycklar utanför listan.
   - **En enda väg in.** Den nya funktionen `updateSupplierPaymentDetails` i samma fil är den enda funktion som skriver fälten på en befintlig leverantör. Bara handlaren för `update_supplier_payment_details` anropar den, och åtgärden är `sensitive`, så `executeAction` köar den alltid. Importprovet i `server/test/vy-kansliga-knappar.test.ts` fäller en import av funktionen i någon fil under server/src/http, eftersom funktionen står i provets tabell för åtgärden.
   - **Strikta scheman vid ingångarna.** REST-schemat `SupplierUpdate` och `update_supplier` saknar fälten och är `.strict()`, så anropet avvisas med 400 före varje transaktion, och ingen auditrad skrivs.

   Två kända skrivare står utanför invarianten med skäl: `createSupplier` sätter fälten när leverantören skapas (en ny part har ingen betalström att styra om; samma undantag som `create_*` har i det befintliga provet «INGEN write-åtgärd …»), och `anonymizeParty` nollar dem bakom den känsliga `anonymize_party`. Fallistan: P1.1–P1.4, B1.1, B1.2 och VK1.4 (uppgift 1), R2.1–R2.3 och R2.5 (uppgift 2), och de befintliga schemafallen i `server/test/party-update.test.ts`.

3. **Given** en leverantör *(regression)*
   **When** `PATCH /suppliers/:id` skickas med övriga fält (namn, ad
```

## Utfall
Tester: 240 passed | 1 skipped (241) · Granskning: GODKANT | Samtliga acceptanskriterier och kryssade uppgifter är implementerade; inga konkreta fel hittades. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **gpt-6.1-sol** (RESERVVAG - forstahandsvalet hade natt sitt tak)
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5 och gpt-6.1-sols arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
