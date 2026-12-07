# PRD-bygget crm 2-11-manniskan-kan-skapa-ett-annat-bolag-med-distinct-from — PRD crm 2-11-manniskan-kan-skapa-ett-annat-bolag-med-distinct-from: # Story 2.11: Människan kan skap

Datum: 2026-12-07 10:26 · Branch: cto/prd-crm-2-11-manniskan-kan-skapa-ett-annat-bolag-med-distinc-9430 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 2-11-manniskan-kan-skapa-ett-annat-bolag-med-distinct-from: # Story 2.11: Människan kan skapa ett annat bolag med `distinct_from` Status: ready-for-dev ## Story Som David vill jag 

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 2.11: Människan kan skapa ett annat bolag med `distinct_from`
Status: ready-for-dev
## Story
Som David
vill jag kunna säga att ett namn som bara skiljer sig i bolagsform är ett annat bolag,
så att 2.5 kan slå på bolagsformsregeln för människan utan att mina avsiktliga relationer fastnar.
Kodbas: redovisning
Täcker: FR-14 (förberedande för 2.5: `distinct_from` för människan och 2.3:s fixturer), arkitekturens A-4 och åtgärdsraden för `upsert_crm_organization`
Beror på: 2.3
Tillagd 2026-12-07 i correct-course av 2.5 som förberedande berättelse. Regeln för människan i 2.5 fäller handskapade bolagsformsvarianter i fyra provfiler, och parametern, skrivvägen och fixturerna måste finnas före regeln; de ryms inte i delar om högst tre filer. Kriterierna för FR-14 står kvar i Story 2.5.
## Förkrav
```förkrav
fil: server/src/services/crmRelations.ts ändras
fil: server/src/actions/registry.ts ändras
fil: server/test/crm-org-name-norm.test.ts ändras
fil: server/src/services/crmMerge.ts läses
fil: server/src/lib/errors.ts läses
fil: server/src/services/projects.ts läses
fil: docs/MCP_ACTIONS.md läses
tjanst: 127.0.0.1:5433 vitest kör provfilen mot testdatabasen
```
## Acceptance Criteria
**Given** relationen *Alliance Optikk* i bolaget
**When** en människa skickar `upsert_crm_organization` med namnet *Alliance Optikk AS* och `distinct_from: <Alliance Optikk>`, eller döper om en annan relation till det namnet med samma `distinct_from`
**Then** skrivningen görs med ursprunget `human`, och paret (*Alliance Optikk*, *Alliance Optikk AS*) sparas i `crm.organization_distinctions` i samma transaktion
**And** ett agent-token som skickar `distinct_from` får 403 `human_required`, ett `distinct_from` som inte är namnets enda bolagsformskandidat i bolaget ger 400 `distinct_from_mismatch`, och i inget av fallen skrivs något
*Mätbart:* en enda väg in: `distinct_from` finns bara i schemat för `upsert_crm_organization` och läses bara i `upsertOrganization`; kandidaterna kommer ur synkens kandidatfråga, utbruten till en funktion som synken anropar oförändrat; paret skrivs bara genom `saveOrganizationDistinction`. 2.3:s handskapade varianter i `crm-org-name-norm.test.ts` (rad 794, 922 och 1068) skickar `distinct_from` utan att någon assertion ändras. Fallen är skapa och döpa om, och agenten och tre fel id (en relation utan samma `name_norm`, bolagets relation för ett namn utan variant, en relation i grannbolaget).
## Provskelett
```provskelett
kriterium 1 | server/test/crm-org-name-norm.test.ts | DF1.1
# Given relationerna Distinkt Optikk, Distinkt Byte och Bytesrelation, och Kopplingsoptik bredvid en kund som redan är kopplad till Kundrelation
# When människan skapar Distinkt Optikk AS med distinct_from Distinkt Optikk, döper om Bytesrelation till Distinkt Byte Oy med distinct_from Distinkt Byte, och skapar Kopplingsoptik AB med distinct_from Kopplingsoptik och den kopplade kunden
# Then svarar de två första 200 med namnets ursprung human och sitt par i crm.organization_distinctions, och den tredje 409 customer_already_linked utan par och utan relation
krav(skapad.status == 200 and bytt.status == 200 and ursprung == ["human", "human"] and par == [(distinkt, "Distinkt Optikk AS"), (byte, "Distinkt Byte Oy")] and kopplad.status == 409 and kopplingspar == 0 and kopplingsrelationer == 0, "distinct_from skrev inte paret med människans ursprung i samma transaktion")
kriterium 1 | server/test/crm-org-name-norm.test.ts | DF1.2
# Given relationerna Feloptik, Felgranne och Felrelation i bolaget, grannbolagets egen Feloptik och ett agent-token i bolaget
# When agenten skapar Feloptik AS och döper om Felrelation till Feloptik AS med distinct_from Feloptik, och människan gör samma två skrivningar med distinct_from Felgranne, med grannens Feloptik och med Feloptik för namnet Ensam Kedja AB
# Then svarar agenten 403 human_required två gånger och människan 400 distinct_from_mismatch sex gånger, och relationerna, paren, auditraderna och Felrelations rad är oförändrade
krav(agent == [(403, "human_required")] * 2 and manniska == [(400, "distinct_from_mismatch")] * 6 and antal_fore == antal_efter and felrelation_fore == felrelation_efter, "fel avsändare eller fel id skrev något")
kriterium 1 | server/test/crm-org-name-norm.test.ts | DF1.3
# Given 2.3:s fixturer som skapar Tvåkandidat AB, Gtre AB och Nordic Retail AB för hand
# When de skickar distinct_from med den första relationens id genom hjälparen nyOrganisation
# Then står de tre paren i crm.organization_distinctions, och BS2, BG3 och BI4 är gröna med oförändrade assertioner
krav(par == [("Gtre", "Gtre AB"), ("Nordic Retail", "Nordic Retail AB"), ("Tvåkandidat", "Tvåkandidat AB")], "2.3:s fixturer skapade varianten utan distinct_from")
```
## Tasks / Subtasks
- [ ] **Uppgift 1 — Parametern, spärren och skrivvägen** (AC: 1)
  - [ ] 1.1 Lägg ett describe-block «distinct_from för människan (story 2.11)» sist i provfilen (efter rad 1382) med DF1.1 och DF1.2 ur Provskelett, med egna relationer i en `beforeAll`, kunden genom `create_customer` som i rad 439–443 och `agentAct` och grannens anrop som i rad 41–42 och 459–461. Visa dem röda: basens strikta schema svarar 400 `validation_error` på den okända nyckeln.
  - [ ] 1.2 `distinct_from: UuidSchema.optional()` i schemat för `upsert_crm_organization` (registry rad 2916–2935) med en kommentar om att bara en människa får skicka det; handlern rörs inte. Samma fält i `UpsertOrganizationInput` (crmRelations rad 60–80).
  - [ ] 1.3 I `upsertOrganization`: spärren, den utbrutna kandidatfunktionen och grenen enligt Dev Notes. DF1.1, DF1.2 och hela provfilen gröna.
- [ ] **Uppgift 2 — 2.3:s fixturer** (AC: 1)
  - [ ] 2.1 Lägg DF1.3 sist i samma block och visa det rött (inget av paren finns).
  - [ ] 2.2 `nyOrganisation` (rad 303–307) får en valfri andra parameter som skickas som `distinct_from`; rad 793 och 1067 sparar id:t och rad 794 och 1068 skickar det, och rad 922 skickar `gtre`. Ingen assertion ändras. DF1.3 och hela provfilen gröna.
## Dev Notes
- **Mekanismen, en enda väg in:** `distinct_from` läses en gång överst i `upsertOrganization` och förs aldrig vidare (inte i `writeInput`, `guardHumanFields` eller ursprunget). (a) Är `origin.source` inte `human` kastas `ForbiddenError('human_required', …)` före varje läsning, som tjänstespärren i projects.ts rad 514–519; `kravManniska` gäller hela åtgärden och kan inte användas här. (b) Efter `name_taken` (rad 389–401) och före synkens gren: kandidaterna för `writeName`, utan relationen själv (`hit`), ska vara exakt en med samma id som `distinct_from` (jämför i gemener, `UuidSchema` normaliserar inte); annars `BadRequestError('distinct_from_mismatch', …)` utan details. Inget namn, eller exakt namn eller alias just nu, ger också mismatch. (c) `saveOrganizationDistinction(client, companyId, userId, <kandidatens id>, writeName)` före INSERT eller UPDATE, så att ett senare fel (409 i DF1.1) rullar tillbaka paret med raden i executeAction-transaktionen; ursprunget `human` skrivs av befintlig `recordProvenance`.
- **Kandidatfunktionen:** låsslingan (rad 407–443) blir en funktion i samma fil som tar (client, companyId, name) och ger `null` när exakt namn eller alias finns efter låset, annars de låsta kandidaterna. Synkens gren anropar den och gör `return upsertOrganization(…)` vid `null` som i dag; kast, texter och BS1–BS6 och BI1–BI9 är oförändrade.
- **Varför 2.3:s fall håller:** kandidatfrågan utesluter bara en relation med besked för just det prövade namnet, så Tvåkandidat Oy och Nordic Retail Oy har kvar två kandidater (BS2, BI4), och `acceptNameVariant` läser inga besked (crmMerge rad 427–440), så BG3 ger `name_exists`. Alliance Optikk finns redan i BI-blocket (rad 981), därför egna namn i DF-fallen. Ett sparat par är ingen kandidat längre, så samma `distinct_from` en andra gång ger mismatch, enligt kriteriets lydelse.
- **Avvikelse (M-2) och gränsen:** project-context rad 132 och architecture rad 416 säger att en ändrad åtgärd beskrivs i docs/MCP_ACTION
```

## Utfall
Tester: 246 passed | 1 skipped (247) · Granskning: GODKANT | Acceptanskriteriet är implementerat, tidigare fynd är åtgärdade och inga nya konkreta fel har identifierats. · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **gpt-6.1-sol** (RESERVVAG - forstahandsvalet hade natt sitt tak)
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5 och gpt-6.1-sols arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
