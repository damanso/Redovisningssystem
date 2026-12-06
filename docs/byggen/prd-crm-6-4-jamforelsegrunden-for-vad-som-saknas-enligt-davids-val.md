# PRD-bygget crm 6-4-jamforelsegrunden-for-vad-som-saknas-enligt-davids-val — PRD crm 6-4-jamforelsegrunden-for-vad-som-saknas-enligt-davids-val: # Story 6.4: Jämförelsegrunden f

Datum: 2026-12-06 10:18 · Branch: cto/prd-crm-6-4-jamforelsegrunden-for-vad-som-saknas-enligt-davi-9425 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 6-4-jamforelsegrunden-for-vad-som-saknas-enligt-davids-val: # Story 6.4: Jämförelsegrunden för "vad som saknas" enligt Davids val Delberättelse: 1 av 3 ur 6-4-jamforelsegrunden-for

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 6.4: Jämförelsegrunden för "vad som saknas" enligt Davids val
Delberättelse: 1 av 3 ur 6-4-jamforelsegrunden-for-vad-som-saknas-enligt-davids-val
Status: ready-for-dev
## Story
Som David
vill jag att täckningsgapet mäts mot den grund jag valt,
så att "vad som saknas" svarar på min fråga om en flytande ekonomi.
Kodbas: redovisning
Besvarad 2026-10-16 12:40 (prd-tillagg/crm.md rad 10–13): Ja till «kostnaden» — «vad som saknas» mäts mot tre månaders kostnad, och 6.4 stängs enligt den grenen utan ny tabell eller åtgärd.
Täcker: FR-41 (jämförelsegrunden bortom kostnaden)
Beror på: 6.1
## Förkrav
```förkrav
fil: server/test/steering-liquidity.test.ts ändras
fil: docs/STATUS.md ändras
fil: server/src/services/steering.ts läses
fil: server/src/http/view/kostnadstackning.ts läses
fil: server/src/http/view/routes.ts läses
fil: server/test/helpers.ts läses
prov: steering-liquidity ändras GRÖN
tjanst: 127.0.0.1:5433 vitest återskapar testdatabasen och kör tjänsten och styrvyns rutt mot riktig Postgres
```
Ingen produktionskod, migration, åtgärd eller rutt ändras: 6.1 byggde `coverageGapOre` och renderaren. Byggaren har bara läs- och skrivverktyg plus `npm run typecheck` och `npm test`; kedjan kör typkontroll och svit efter sista ändringen.
## Acceptance Criteria
**Given** beskedet *kostnaden*
**When** berättelsen stängs
**Then** tre månaders kostnad står kvar som grund, ingen tabell och ingen åtgärd tillkommer, och beslutet antecknas i `docs/STATUS.md`
**And** provet i `steering-liquidity.test.ts` visar den valda grunden med tenant-isolering och en negativ kontroll där gapet räknas mot noll när beloppet saknas och provet blir rött

**Mätbart:** «Beloppet» är här tre månaders kostnad, `3 × cost.avg_month_ore`, och det saknas när bolaget inte har någon bokförd kostnad. Mekanism: en enda väg in — `gap_ore` sätts bara av `coverageGapOre(known3, avgCost)` i `steeringOverview` (null när snittet är ≤ 0), och bolagets tal läses bara i dess egen tenant-transaktion under RLS. *Ingen tabell och ingen åtgärd tillkommer* bärs av delberättelse 2 av 3 (6-7, JG2.1–JG2.2: migrationskedjan och registret `ACTIONS`), och vyns grundrad av delberättelse 3 av 3 (6-8, JG3.1–JG3.3); den här delen prövar dem inte. Fallista: JG1.1 (Grund AB, Grannbolag AB och Utan kostnad AB med var sitt facit ur tjänsten, grannen får 404, och kontrollen fäller ett gap räknat mot noll), JG1.2 (exakt en sessionspost med beslutet, och ingen när posten klipps bort).
## Provskelett
```provskelett
kriterium 1 | server/test/steering-liquidity.test.ts | JG1.1
# Given beskedet kostnaden och tre bolag: två med var sin bokförd kostnad och ett utan, där beloppet saknas
# When styrvyns tjänst räknar för vart och ett i sin egen tenant, grannen begär vår styrvy och kontrollen prövar en kopia med gapet räknat mot noll
# Then grunden är tre gånger bolagets egen snittkostnad, gapet räknas mot den, grannen får 404 och kopian fälls
krav(grund.coverage.gap_ore == 500000 - 3 * 100000 and granne.coverage.gap_ore == 0 - 3 * 500000 and grund.cost.total_12m_ore == 1200000 and utan.coverage.gap_ore is None and intrang.status == 404 and len(gapBrister(mot_noll)) > 0, "grunden ska vara bolagets egen tre månaders kostnad, okänd utan kostnad och aldrig räknad mot noll")
kriterium 1 | server/test/steering-liquidity.test.ts | JG1.2
# Given Davids besked kostnaden
# When berättelsen stängs
# Then sessionsloggen har exakt en post om Story 6.4 med beslutet, och loggen med posten bortklippt har ingen
krav(len(poster_64) == 1 and len(poster_utan_64) == 0, "beslutet ska stå i STATUS.md som exakt en post")
```
## Tasks / Subtasks
- [ ] Uppgift 1: Den valda grunden med tenant-isolering och negativ kontroll (AC: 1)
  - [ ] 1.1 Utgångskontroll: Grep efter `JG1.` i `server/test` ger noll träffar, och `coverageGapOre` står i `steering.ts` med grenen `avgCostOre <= 0`. Avviker något: ändra ingenting och skriv `HALT | basen avviker från 6.4 — berättelsen behöver ses över` som sista rad.
  - [ ] 1.2 Skriv `describe('jämförelsegrunden enligt Davids besked (6.4 JG1)')` sist i provfilen med fixturerna och JG1.1 (Dev Notes), och raden «6.4: grunden är tre månaders kostnad enligt Davids besked, per bolag, okänd utan kostnad.» sist i filhuvudet. JG1.1 är grön mot basen eftersom ingen produktionskod ändras; rött-först visas av den planterade kopian, och skälet skrivs i Debug Log.
- [ ] Uppgift 2: Beslutet i sessionsloggen (AC: 1)
  - [ ] 2.1 Skriv JG1.2 i samma `describe`. Den är röd tills posten finns, eftersom ingen post har Story 6.4 (crm) på första raden; skriv skälet i Debug Log.
  - [ ] 2.2 Skriv posten överst under `## Sessionslogg (nyaste överst — FYLL PÅ HÄR)` i `docs/STATUS.md` (Dev Notes); inget annat i filen ändras. JG1.2 grön.
## Dev Notes
- **Återanvänd, kopiera aldrig:** `auth`, `action`, `customerInvoice`, `kostnadSeed`, `iTenant`, `gapBrister`, `steeringOverview` och `readFile` finns i provfilen; ingen ny import och ingen ny fil — allt nytt ligger i provfilen och sessionsloggen. Statusassertioner bär kroppen i meddelandet, som filen gör.
- **Fixturerna:** varje bolag får räkenskapsåret 2026 med `createFiscalYear` som 6.1:s K-fixtur. `registerUser('grund64')` äger Grund AB (`kostnadSeed` 1 200 000 den 2026-10-15, `customerInvoice` 2026-11-10/2026-12-10 netto 400 000) och Utan kostnad AB (samma faktura, ingen kostnad); `registerUser('granne64')` äger Grannbolag AB (`kostnadSeed` 6 000 000 den 2026-10-15, ingen faktura). Svaren läses med `iTenant(ägaren, bolaget, (k) => steeringOverview(k, bolaget, { as_of: '2026-11-20' }))`. En `supertest.agent(app)` per användare loggar in som 6.1:s S-fixtur (`POST /app/login`, lösenordet ur `registerUser`).
- **JG1.1, facit räknat för hand ur tjänstens svar:** Grund AB `cost` `{ total_12m_ore: 1200000, avg_month_ore: 100000 }`, `known_next_3_months_ore` 500 000 och `gap_ore` 200 000; Grannbolag AB `cost.avg_month_ore` 500 000, `known_next_3_months_ore` 0 och `gap_ore` −1 500 000; Utan kostnad AB `cost` `{ total_12m_ore: 0, avg_month_ore: 0 }` och `gap_ore` `null`. Ägaren får 200 och grannen 404 på `/app/c/<Grund AB>/steering`, och 404-svaret innehåller inte *Grund AB*. `gapBrister` ger `[]` för de tre svaren, och en `structuredClone` av Utan kostnad AB med `gap_ore` 500 000 (mot noll) ger minst en brist.
- **JG1.2 och sessionsposten:** posterna delas som i 7.5:s Z1. Exakt en post har `Story 6.4 (crm)` på första raden och innehåller *tre månaders kostnad*, *2026-10-16* och *ingen tabell och ingen åtgärd*; negativ kontroll: filtret på loggen med posten bortklippt ger noll poster. Posten: «- **<sessionens datum> — Story 6.4 (crm): jämförelsegrunden enligt Davids besked (FR-41):**» och sedan indragen löptext: grunden står kvar som tre månaders kostnad enligt Davids svar 2026-10-16 (PRD fråga 16), ingen tabell och ingen åtgärd, fallen JG1.1–JG1.2, och vad som körts och inte körts. Första raden nämner ingen annan berättelse, ingen följande rad börjar med `- **` (andra prov delar loggen så), och inget tal står direkt före ordet «actions» (6.6 D2).
- **Rör inte:** `steering.ts`, `kostnadstackning.ts`, registret, migrationerna, befintliga fall och hjälpare och rubrikstycket i STATUS.md. Kedjan kontrollerar i drift: inget, eftersom ingenting i driften ändras. Baslinjen: provvakt.json lästes, men K9 gäller inte kedjan cto och ingen ändrad fil ligger under Hermes prov/, så inga berörsrader. Beslutslogg (autonomt läge): kedjan om tre delar, eftersom de fyra kriterierna inte ryms i 80 rader; de ovalda grenarna står i 6.7 och 6.8.
| Fall | Behöver | Skrivs och blir grönt i |
|---|---|---|
| JG1.1 | `coverageGapOre`, `steeringOverview` och styrvyns rutt (6.1 och 7.5, i basen), fixturerna (1.2) | Uppgift 1 |
| JG1.2 | posten i STATUS.md (2.2) | Uppgift 2 |
### Läsbudget
```lasbudget
epics.md rad 1960-1990
server/test/steering-liquidity.test.ts rad 957-1073
server/test/steering-liquidity.test.ts rad 2301-2310
```
### Lärdomar ur fabrikens minne
Fabrikens minne kunde inte läsas: fabrikens minne är inte installerat — 
```

## Utfall
Tester: 244 passed | 1 skipped (245) · Granskning: GODKANT | AC 1 och de kryssade uppgifterna är uppfyllda; inga konkreta fel hittades i ändringen. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
