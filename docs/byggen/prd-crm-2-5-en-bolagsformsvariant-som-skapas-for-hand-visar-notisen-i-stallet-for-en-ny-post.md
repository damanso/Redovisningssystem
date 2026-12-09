# PRD-bygget crm 2-5-en-bolagsformsvariant-som-skapas-for-hand-visar-notisen-i-stallet-for-en-ny-post — PRD crm 2-5-en-bolagsformsvariant-som-skapas-for-hand-visar-notisen-i-stallet-for-en-ny-post: # Stor

Datum: 2026-12-09 15:25 · Branch: cto/prd-crm-2-5-en-bolagsformsvariant-som-skapas-for-hand-visar--9433 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 2-5-en-bolagsformsvariant-som-skapas-for-hand-visar-notisen-i-stallet-for-en-ny-post: # Story 2.5: En bolagsformsvariant som skapas för hand visar notisen i stället för en ny post Delberättelse: 1 av 3 ur 2

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 2.5: En bolagsformsvariant som skapas för hand visar notisen i stället för en ny post
Delberättelse: 1 av 3 ur 2-5-en-bolagsformsvariant-som-skapas-for-hand-visar-notisen-i-stallet-for-en-ny-post
Status: ready-for-dev
## Story
Som David
vill jag att *Ny relation* och *Rätta uppgifter* säger till när namnet bara skiljer sig i bolagsform från en befintlig relation, och låter mig välja *Öppna {X}* eller *Det är ett annat bolag*,
så att jag inte skapar en dubblett av misstag men kan skapa ett annat bolag med avsikt.
Täcker: FR-14 (en handskapad bolagsformsvariant ger notisen och valet i stället för en ny post)
Kodbas: redovisning (kedjan cto) · Beror på: 2.3, 2.11 och 2.14 (`distinct_from` och sex av de sju fixturerna, båda done) · Den här delen gör den sjunde fixturen redo för regeln; 2.12 slår på regeln i tjänsten och ritar notisen och valen, och 2.13 prövar tenant-isoleringen och adressen och skriver dokumenten.
## Förkrav
```förkrav
fil: server/test/crm-name-alias.test.ts ändras
fil: server/test/crm-org-name-norm.test.ts läses
fil: server/test/crm-cadence-merge-search.test.ts läses
fil: server/test/crm-contract-roles.test.ts läses
fil: server/src/services/crmRelations.ts läses
fil: server/migrations/0092_crm_organization_distinctions.sql läses
tjanst: 127.0.0.1:5433 vitest kör provfilen mot testdatabasen
```
## Acceptance Criteria
**Given** de befintliga prov som skapar två relationer med samma `name_norm` för hand (`server/test/crm-name-alias.test.ts`, `server/test/crm-cadence-merge-search.test.ts` och 2.3:s fixturer i `crm-org-name-norm.test.ts`)
**When** regeln gäller också för människan
**Then** fixturerna skickar `distinct_from` med den första relationens id, så att människans beslut att skapa båda står i fixturen
**And** ingen assertion ändras eller försvagas, och synkens beteende från 2.3 är oförändrat
**Mätbart:** «ingen assertion ändras» bärs av en sluten lista, ingen sökning. Svepet över server/test 2026-12-07 fann sju fixturer med handskapade varianter i fyra filer: de tre i kriteriet och rollprovet. 2.11:s DF-fall räknas inte, eftersom de själva prövar `distinct_from`. Sex fixturer skickar `distinct_from` sedan 2.11 (DF1.3) och 2.14 (DK1.1, DR1.1). Den sjunde, crm-name-alias rad 132, ändras här. Provfilens diff är den raden, hjälparen `nyOrg` och fallet HV1.3, utan ändrad `expect`-rad. «Synken oförändrad» bärs av att delen inte ändrar någon fil under server/src. Fallistan är 2.3:s synkfall i crm-org-name-norm, BS1–BS5 och BI1–BI9, som kedjan kör oförändrade. Regeln för människan slås på i 2.12, och då är fixturerna i alla fyra filerna redo.
## Provskelett
```provskelett
kriterium 1 | server/test/crm-name-alias.test.ts | HV1.3
# Given testet «kedjan håller», där fixturen skapar Nordic Vision Retail AB efter Nordic Vision Retail, och inget test före det skickar distinct_from
# When fixturen skickar distinct_from med Nordic Vision Retails id och testet går igenom med oförändrade assertioner
# Then bär bolagets auditlogg exakt en rad crm.organization_distinction_saved, med saved 1
krav(beslut == [{"saved": 1}], "fixturen skapade varianten utan distinct_from")
```
## Tasks / Subtasks
- [ ] **Uppgift 1 — Fixturen i crm-name-alias-provet** (AC: 1)
  - [ ] 1.1 Lägg HV1.3 som ett eget test direkt efter «kedjan håller» (rad 127–142), med en titel som börjar med fall-id:t. Läs bolagets rader `crm.organization_distinction_saved` i `crm.audit_log` med `withAdmin`, som loggtestet gör (rad 191–203). Visa testet rött med en tom lista.
  - [ ] 1.2 Ge `nyOrg` (rad 58–62) en valfri andra parameter, som skickas som `distinct_from` bara när den är satt, efter kadensprovets `nyOrg` (rad 26–30). Rad 132 blir `nyOrg('Nordic Vision Retail AB', b)`. Ingen `expect`-rad ändras. HV1.3 och hela provfilen gröna.
## Dev Notes
- **Varför anropet lyckas med 2.11:s kod** (`upsertOrganization`, crmRelations rad 382–494): användarens token ger ursprunget `human`, så spärren `human_required` (rad 388–390) släpper igenom anropet. `lockNameVariantCandidates` (rad 323–371) finner exakt en kandidat, Nordic Vision Retail. NVR-piloten har ett annat normaliserat namn, och inget alias finns förrän sammanslagningen på rad 134. Id:t matchar, och `saveOrganizationDistinction` (rad 655–669) skriver paret och auditraden `{ saved: 1 }` före INSERT.
- **Varför HV1.3 läser auditraden:** paret pekar på Nordic Vision Retail. Den relationen slås in i Nordic Vision Retail AB på rad 135 och tas bort, och FK:n i migration 0092 har ON DELETE CASCADE, så paret försvinner med raden. Migrationen ger `app` varken DELETE eller en DELETE-policy, men kaskaden går ändå: Postgres kör en främmande nyckels kaskad som tabellens ägare och utan FORCE RLS. Faller sammanslagningen på rad 135 ändå är det ett fynd och HALT, eftersom en körd migration aldrig ändras och delen inte har någon egen. Sammanslagningen läser inga par, så `aliases_kept` och omstyrningen är oförändrade. Inget test före HV1.3 skickar `distinct_from`, så raden är bolagets enda. HV1.3 bygger på testet före och körs med provfilen hel, i filens ordning. Loggtestet filtrerar på andra åtgärder, och auditraden bär inget namn.
- **Rör inte** tjänsten, registret, vyn, intaget, dokumenten eller andra provfiler. Regeln för människan och agenten byggs i 2.12. Delen har ingen migration. Byggaren kör bara crm-name-alias-provet. Kedjan kör typkontrollen och hela sviten, med 2.3:s synkfall och 2.11:s och 2.14:s fixturer, och kontrollerar i drift.
### Läsbudget
```lasbudget
epics.md rad 773-799
architecture.md rad 244-250
server/src/services/crmRelations.ts rad 316-510
server/src/services/crmRelations.ts rad 655-669
server/test/crm-name-alias.test.ts rad 19-252
server/test/crm-cadence-merge-search.test.ts rad 26-30
```
### Beslut i correct-course 2026-12-07 (autonomt läge)
- 2.5 delas i tre delar efter tre kriterier (regeln och fixturerna här, notisen i 2.12, tenant, adress och dokument i 2.13). `distinct_from` bröts ut till den förberedande 2.11 och kadens- och rollprovets fixturer till den förberedande 2.14: regeln för människan fäller fixturer i fyra provfiler, och de ryms inte i en del om tre filer. Två kandidater ger `name_variant_ambiguous` också för människan, som för synken.
- Beslut i correct-course 2026-12-07, åttonde varvet: regeln i tjänsten flyttas till 2.12, som bär kriteriet om 400 `name_variant_of`. Det gäller låset, grenen för en ny relation och för ett namnbyte, och fallen HV1.1 och HV1.2. Delregeln säger att ett «aldrig»-löfte bärs av sin mekanism i en egen del, inte tillsammans med ett annat beteende. Därför bär den här delen bara fixturen och löftet om oförändrade assertioner och synk, med sin slutna lista. Beslutet ersätter «regeln och fixturerna här» i beslutet ovan. HV1.4 tas bort, eftersom delen inte ändrar någon kod och 2.3:s synkfall bär synkens oförändrade beteende.
### Ordningskontroll
| Fall | Uppgift |
|---|---|
| HV1.3 och fixturen | 1 (`nyOrg` och rad 132) |
### Självprövning före validering
- (1) ordning: en enda uppgift. HV1.3 visar en tom lista tills 1.2 lägger `distinct_from` på rad 132, eftersom provfilen i dag aldrig skickar fältet. Fallet blir grönt med 2.11:s kod och uppgiftens egen ändring.
- (2) arkitektur: följer A-4 (rad 248). Människan skapar posten med `distinct_from`, och paret sparas. Provet går genom hela stacken mot riktig databas (R-11), och ingen fil under server/src rörs.
- (3) befintlig_kod: läst om i femtonde varvet mot arbetsytan, och varje radnummer stämmer. Det gäller spärren (388–390), låset (323–371), id-jämförelsen och sparandet (487–494), `saveOrganizationDistinction` med `{ saved }` (655–669), «kedjan håller» (127–142), `nyOrg` (58–62), loggtestet (191–203) och kadensprovets `nyOrg` (26–30). Kaskaden i 0092 går som tabellens ägare, och Dev Notes anger HALT om den inte gör det.
- (4) mekanism: «ingen assertion ändras» bärs av den slutna listan med sju fixturer och av diffens gräns. «Synken oförändrad» bärs av att ingen fil under server/src ändras, och fallistan är BS1–BS5 och BI1–BI9.
- (
```

## Utfall
Tester: 247 passed | 1 skipped (248) · Granskning: GODKANT | Delberättelsens acceptanskriterium och samtliga kryssade uppgifter är uppfyllda; inga fynd. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
