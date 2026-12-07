# PRD-bygget crm 2-14-tva-provs-fixturer-skapar-bolagsformsvarianten-med-distinct-from — PRD crm 2-14-tva-provs-fixturer-skapar-bolagsformsvarianten-med-distinct-from: # Story 2.14: Två pro

Datum: 2026-12-07 12:06 · Branch: cto/prd-crm-2-14-tva-provs-fixturer-skapar-bolagsformsvarianten--9432 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 2-14-tva-provs-fixturer-skapar-bolagsformsvarianten-med-distinct-from: # Story 2.14: Två provs fixturer skapar bolagsformsvarianten med `distinct_from` Status: ready-for-dev ## Story Som Davi

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 2.14: Två provs fixturer skapar bolagsformsvarianten med `distinct_from`
Status: ready-for-dev
## Story
Som David
vill jag att kadensprovets och rollprovets fixturer som skapar ett namn som bara skiljer sig i bolagsform säger att det är ett annat bolag,
så att 2.5 kan slå på regeln för människan utan att proven blir röda.
Kodbas: redovisning
Täcker: FR-14 (förberedande för 2.5: kadens- och rollprovets fixturer)
Beror på: 2.11
Tillagd 2026-12-07 i correct-course av 2.5 som andra förberedande berättelse, ur samma svep över `server/test`: de två provfilerna ryms varken i 2.11 eller i 2.5 utan att bryta regeln om högst tre filer.
## Förkrav
```förkrav
fil: server/test/crm-cadence-merge-search.test.ts ändras
fil: server/test/crm-contract-roles.test.ts ändras
fil: server/src/services/crmRelations.ts läses
fil: server/migrations/0092_crm_organization_distinctions.sql läses
fil: server/test/crm-org-name-norm.test.ts läses
tjanst: 127.0.0.1:5433 vitest kör de två provfilerna mot testdatabasen
```
## Acceptance Criteria
**Given** fixturerna i `server/test/crm-cadence-merge-search.test.ts` rad 113 och 189 och i `server/test/crm-contract-roles.test.ts` rad 685, som skapar en andra relation med samma `name_norm` för hand
**When** de körs med `distinct_from` från 2.11
**Then** skickar var och en `distinct_from` med den första relationens id, och paret står i `crm.organization_distinctions`
**And** ingen assertion i de två filerna ändras eller försvagas, och båda filerna är gröna
*Mätbart:* mekanismen är en sluten lista av tre fixturrader och kadensprovets hjälpare, inte en sökning. Fallen är kadensprovets två par och rollprovets par, lästa ur `crm.organization_distinctions` per bolag.
## Provskelett
```provskelett
kriterium 1 | server/test/crm-cadence-merge-search.test.ts | DK1.1
# Given kadensprovets bolag efter fixturerna som skapar Nordic Vision Retail och Krockbolaget efter sina AB-former
# When fixturerna skickar distinct_from med den första relationens id
# Then står bolagets alla par i crm.organization_distinctions, exakt de två, med AB-formen som relation och varianten som namn
krav(par == [("Krockbolaget AB", "Krockbolaget"), ("Nordic Vision Retail AB", "Nordic Vision Retail")], "kadensprovets fixturer skapade varianten utan distinct_from")
kriterium 1 | server/test/crm-contract-roles.test.ts | DR1.1
# Given sammanslagningsblockets bolag efter G2:s fixtur som skapar Krockrollen efter Krockrollen AB
# When fixturen skickar distinct_from med Krockrollen AB:s id
# Then står bolagets enda par i crm.organization_distinctions, och G2 är grönt med oförändrade assertioner
krav(par == [("Krockrollen AB", "Krockrollen")], "rollprovets fixtur skapade varianten utan distinct_from")
```
## Tasks / Subtasks
- [ ] **Uppgift 1 — Kadensprovets två fixturer och hjälparen** (AC: 1)
  - [ ] 1.1 Lägg DK1.1 ur Provskelett sist i describe-blocket «sammanslagning: ingenting kastas, tomma fält fylls» (efter testet på rad 202–212). Läs paren med `withAdmin` som DF1.3 i crm-org-name-norm (rad 1579–1583), filtrerat på `companyId` och sorterat på relationens namn och varianten. Visa det rött: listan är tom.
  - [ ] 1.2 `nyOrg` (rad 26–30) får en valfri andra parameter som skickas som `distinct_from` bara när den är satt. Rad 189 skickar `behall`. Vid rad 112–114: läs `behallId` före rad 113 och skicka `distinct_from: behallId` i rad 113:s anrop. Ingen assertion ändras. DK1.1 och hela kadensprovet gröna.
- [ ] **Uppgift 2 — Rollprovets fixtur** (AC: 1)
  - [ ] 2.1 Lägg DR1.1 sist i describe-blocket «sammanslagningen flyttar kopplingarna (9.1 G)», efter G2 (där `vart` finns), med samma läsning filtrerad på `vart.id`. Visa det rött.
  - [ ] 2.2 Rad 685 blir `relation(vart, 'Krockrollen', { distinct_from: behall })`; hjälparen `relation` (rad 75–79) har redan parametern `extra` och rörs inte. Ingen assertion ändras. DR1.1 och hela rollprovet gröna.
## Dev Notes
- **Mekanismen, en sluten lista:** ändringen är exakt tre fixturrader (kadensprovet rad 113 och 189, rollprovet rad 685), kadensprovets hjälpare `nyOrg` och de två nya fallen. Ingen sökning efter andra fixturer, ingen ändring i `expect`-rader, inga andra provfiler. «Ingen assertion ändras» bärs av att diffen bara rör de raderna; fallistan är kadensprovets två par och rollprovets par, lästa per bolag ur `crm.organization_distinctions`, och DK1.1 och DR1.1 jämför bolagets alla par exakt, så ett extra eller saknat par fäller dem.
- **Varför anropen lyckas med 2.11:s kod** (läst i `upsertOrganization`, crmRelations rad 382–494): användarens token ger ursprunget `human`, så spärren `human_required` (rad 388–390) släpper igenom. `lockNameVariantCandidates` (rad 323–371) finner exakt en kandidat med samma `name_norm`, den första relationen, eftersom varianten inte finns exakt eller som alias än; id:t matchar och paret sparas genom `saveOrganizationDistinction` (rad 493) före INSERT. Alias för Nordic Vision Retail skapas först av sammanslagningen på rad 121, efter fixturen.
- **Sammanslagningarna efteråt:** paret pekar på den första relationen, som är `keep_id` i alla tre testerna (rad 121, 194 och 693); FK:n i migration 0092 har ON DELETE CASCADE mot relationen, så paret står kvar när dubbletten tas bort. `merge_crm_organizations` läser inga par (crmMerge sparar bara par vid avslag, rad 469), så G2 och sammanslagningstesterna ger samma utfall. Kadensprovets tester körs i filordning, och DK1.1 ligger efter båda fixturerna; bolaget är filens gemensamma `companyId`, och inga andra fixturer i filen delar `name_norm` (Alfa/Alfabolaget AB har olika normaliserade namn).
- **Rör inte** tjänsterna, registret, vyn, dokumenten eller andra provfiler; regeln för människan är 2.5. Ingen migration. Byggaren kör bara de två provfilerna; kedjan kör typkontrollen och hela sviten, och kontrollerar i drift. Baslinjen: provvakt.json nämner ingen av de två provfilerna; kedjan cto har inget prov/ i repot, så Förkrav har ingen provrad, och inga kommandon (kedjans förmågor saknar kommando).
### Läsbudget
```lasbudget
epics.md rad 901-918
architecture.md rad 244-248
server/src/services/crmRelations.ts rad 316-494
server/test/crm-cadence-merge-search.test.ts rad 23-30
server/test/crm-cadence-merge-search.test.ts rad 110-213
server/test/crm-contract-roles.test.ts rad 624-698
server/test/crm-org-name-norm.test.ts rad 1575-1588
docs/project-context.md rad 91-111
```
### Lärdomar ur fabrikens minne
Fabrikens minne kunde inte läsas: fabrikens minne är inte installerat — inga lärdomar hämtade (källa: 2-14-tva-provs-fixturer-skapar-bolagsformsvarianten-med-distinct-from.lardomar.md).
### Lärdomar ur föregående berättelser
- 2.11 (done) lade samma mönster i crm-org-name-norm: valfri parameter i hjälparen, id:t sparat före varianten, och ett fall som läser paren per bolag (DF1.3). Följ det. 2.11:s byggare nekades testdatabasen i sandlådan (EPERM); rapportera i så fall exakt utdata och påstå inget grönt utan körning (R-11, ankarets regel 9).
### Ordningskontroll
| Fall | Uppgift |
|---|---|
| DK1.1 | 1 (`nyOrg` och kadensprovets två fixturrader) |
| DR1.1 | 2 (rollprovets fixturrad) |
### Självprövning före validering
- (1) ordning: DK1.1 behöver bara `nyOrg` och kadensprovets två rader (uppgift 1); DR1.1 bara rad 685 (uppgift 2); båda visas röda först.
- (2) arkitektur: följer A-4 (architecture rad 244–248); fallen går genom hela stacken med supertest och läser tabellen med `withAdmin` (R-11).
- (3) befintlig_kod: omläst i correct-course: `upsertOrganization` sparar paret (andra relationen som variant mot den enda kandidaten, rad 487–494), `relation` har redan `extra`, `nyOrg` saknar andra parameter.
- (4) mekanism: «ingen assertion ändras» bärs av den slutna listan om tre rader och hjälparen; fallen jämför bolagets alla par exakt.
- (5) motsagelse: inget slår på regeln (2.5); uppgifterna, Dev Notes och skeletten rör bara de två filerna som ändras.
- (6) forkrav och checklista: två filer ändras, tre läses, testdatabasen; varje sökväg står i blocket; inga ordregel
```

## Utfall
Tester: 247 passed | 1 skipped (248) · Granskning: GODKANT | Acceptanskriteriet och samtliga kryssade uppgifter är uppfyllda utan identifierade fynd. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
