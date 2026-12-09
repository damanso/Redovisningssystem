# PRD-bygget crm 6-8-grundraden-star-kvar-som-kostnad-och-okant-raknas-aldrig-mot-noll — PRD crm 6-8-grundraden-star-kvar-som-kostnad-och-okant-raknas-aldrig-mot-noll: # Story 6.8: Grundrad

Datum: 2026-12-09 18:51 · Branch: cto/prd-crm-6-8-grundraden-star-kvar-som-kostnad-och-okant-rakna-9436 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 6-8-grundraden-star-kvar-som-kostnad-och-okant-raknas-aldrig-mot-noll: # Story 6.8: Grundraden står kvar som kostnad, och okänt räknas aldrig mot noll Delberättelse: 3 av 3 ur 6-4-jamforelseg

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 6.8: Grundraden står kvar som kostnad, och okänt räknas aldrig mot noll
Delberättelse: 3 av 3 ur 6-4-jamforelsegrunden-for-vad-som-saknas-enligt-davids-val
Status: ready-for-dev
## Story
Som David
vill jag att täckningsgapet mäts mot den grund jag valt,
så att "vad som saknas" svarar på min fråga om en flytande ekonomi.
Kodbas: redovisning
Besvarad 2026-10-16 12:40 (prd-tillagg/crm.md rad 10–13): Ja till «kostnaden» — «vad som saknas» mäts mot tre månaders kostnad, och 6.4 stängs enligt den grenen utan ny tabell eller åtgärd.
Täcker: FR-41 (jämförelsegrunden bortom kostnaden)
Beror på: 6.7
## Förkrav
```förkrav
fil: server/test/steering-liquidity.test.ts ändras
fil: docs/STATUS.md ändras
fil: server/src/http/view/kostnadstackning.ts läses
fil: server/src/services/steering.ts läses
fil: server/src/http/view/routes.ts läses
fil: server/test/helpers.ts läses
prov: steering-liquidity ändras GRÖN
tjanst: 127.0.0.1:5433 vitest återskapar testdatabasen och kör styrvyns sida mot riktig Postgres
```
## Acceptance Criteria
**Given** ett satt belopp
**When** styrvyn renderas
**Then** raden *Kostnad tre månader* byter namn och belopp till den valda grunden — *Kostnad tre månader + buffert* (kostnaden plus bufferten) respektive *ARR-mål, tre månader* (målet ÷ 4) — gapet räknas mot den, och formen (schablon, rad med tecken, härledningsrad) står kvar
**And** utan satt belopp visas grunden som *okänd* och gapet som okänt, aldrig mot noll

**Mätbart:** Davids besked är *kostnaden* (raden Besvarad), så den valda grunden är tre månaders kostnad och raden heter *Kostnad tre månader* med beloppet `−3 × cost.avg_month_ore`; något annat belopp att sätta finns inte (6.7). «Gapet räknas mot den» betyder att slutradens belopp är Schablonens belopp plus grundradens. Beloppet saknas när bolaget inte har bokförd kostnad, och då står grunden och gapet som *Okänt*. Mekanism: en enda väg in — `kostnadstackning` är den enda renderaren av raden, och den läser gapet ur `coverage.gap_ore`, som bara `coverageGapOre` sätter (null när snittet är ≤ 0), så vyn räknar aldrig ett gap själv. Sluten fallista: JG3.1 (överskott och underskott: grundraden, schablonen, slutraden som Schablon plus grundraden med tecken och härledningsraden; de två ovalda namnen står inte i fragmentet; två planteringar fälls), JG3.2 (utan kostnad: *Okänt* på båda raderna, och två planterade fragment med 0,00 respektive ett gap mot noll fälls), JG3.3 (styrvyns sida för ett bolag utan kostnad).
## Provskelett
```provskelett
kriterium 1 | server/test/steering-liquidity.test.ts | JG3.1
# Given Davids besked kostnaden och ett svar med bokförd kostnad
# When renderaren ritar kostnadstäckningen för överskottet och underskottet
# Then grundraden har tre månaders kostnad med minustecken, slutraden är Schablon plus grundraden, formen står kvar och inget ovalt namn finns
krav(rad("Kostnad tre månader").belopp == "−3 000,00" and grundradBrister(overskott) == [] and grundradBrister(saknas) == [] and len(grundradBrister(fel_gap)) > 0 and len(grundradBrister(ovalt_namn)) > 0, "gapet ska räknas mot grunden under sitt namn")
kriterium 1 | server/test/steering-liquidity.test.ts | JG3.2
# Given ett svar utan bokförd kostnad, där beloppet saknas
# When renderaren ritar kostnadstäckningen och kontrollen prövar två planterade fragment
# Then grunden och gapet står som Okänt, och fragmenten med 0,00 och med ett gap mot noll fälls
krav(rad("Kostnad tre månader").belopp == "Okänt" and rad("Täckningsgap").belopp == "Okänt" and len(grundradBrister(noll)) > 0 and len(grundradBrister(mot_noll)) > 0, "okänd grund ska aldrig visas som noll eller räknas mot noll")
kriterium 1 | server/test/steering-liquidity.test.ts | JG3.3
# Given ett bolag utan bokförd kostnad
# When styrvyn renderas för ägaren
# Then sidan visar grunden och gapet som Okänt och inget av de ovalda namnen
krav(sida.status == 200 and grundradBrister(sida.text) == [] and rad("Täckningsgap").belopp == "Okänt", "styrvyn ska visa okänd grund i ord, aldrig mot noll")
```
## Tasks / Subtasks
- [ ] Uppgift 1: Grundraden i renderaren (AC: 1)
  - [ ] 1.1 Utgångskontroll: Grep visar att JG2.1 och JG2.2 (6.7) finns i provfilen och att `JG3.` inte gör det, och att `kostnadstackning.ts` skriver raden *Kostnad tre månader* med *Okänt* när `gap_ore` är null. Avviker något: ändra ingenting och skriv `HALT | basen avviker från 6.8 — berättelsen behöver ses över` som sista rad.
  - [ ] 1.2 Skriv `describe('grundraden enligt Davids besked (6.8 JG3)')` sist i provfilen med de rena hjälparna `beloppOre` och `grundradBrister`, JG3.1 och JG3.2 (Dev Notes). Fallen är gröna mot basen eftersom ingen produktionskod ändras; rött-först visas av de planterade fragmenten, och skälet skrivs i Debug Log.
- [ ] Uppgift 2: Grundraden på styrvyns sida (AC: 1)
  - [ ] 2.1 Skriv JG3.3 med fixturen i Dev Notes, i samma `describe`; en planterad sida där *Okänt* på raden *Kostnad tre månader* är bytt mot *0,00* visar fallet rött före den riktiga sidan. Skriv sedan en post överst under `## Sessionslogg (nyaste överst — FYLL PÅ HÄR)` i `docs/STATUS.md` (Dev Notes); inget annat i filen ändras. JG1.2 och JG3.3 gröna.
## Dev Notes
- **Ingen produktionskod ändras.** Byggaren har läs- och skrivverktyg plus `npm run typecheck` och `npm test -- test/steering-liquidity.test.ts`; kedjan kör typkontroll och svit. Återanvänd, kopiera aldrig: `kostnadstackning`, `tackningsrader`, `normalisera`, `MINUS`, `OVERSKOTT`, `SAKNAS`, `OKANT`, `FORKLARING`, `HARLEDNING`, `iTenant`, `steeringOverview` i provfilen och `app`, `registerUser`, `createCompany` ur `helpers.ts`. Statusassertioner bär kroppen i meddelandet.
- **`beloppOre(belopp: string): number | null`** är ren: ett belopp i husets form (valfritt tecken + eller U+2212, tusental med blanksteg, komma och två decimaler) blir heltal i ören; allt annat, också *Okänt*, ger null.
- **`grundradBrister(fragment: string): string[]`** är ren. Med `tackningsrader`: exakt en rad heter *Kostnad tre månader* med förklaringen `FORKLARING.kostnad`; raden *Schablon* finns; härledningsraden finns. Är slutraden *Överskott* eller *Saknas* ska grundraden ha ett belopp som börjar med U+2212 och inte är 0,00, slutradens belopp ett tecken (+ eller U+2212) utom vid 0,00, och `beloppOre(slutraden) === beloppOre(Schablon) + beloppOre(grundraden)`, där alla tre är tal. Är slutraden *Täckningsgap* ska både grundraden och slutraden ha beloppet *Okänt* och slutraden förklaringen `FORKLARING.okant`. Varken *Kostnad tre månader + buffert* eller *ARR-mål, tre månader* får stå i fragmentet.
- **JG3.1:** `kostnadstackning(OVERSKOTT)` har *Schablon* *21 000,00*, grundraden *−3 000,00* och *Överskott* *+18 000,00*; `kostnadstackning(SAKNAS)` *5 000,00*, *−15 000,00* och *Saknas* *−10 000,00*; `grundradBrister` ger `[]` för båda. Negativ kontroll på två kopior av överskottets fragment: slutradens *+18 000,00* bytt mot *+1,00* (rätt tecken, gapet inte räknat mot grunden), och grundradens namn bytt mot *Kostnad tre månader + buffert*; var och en ger minst en brist. **JG3.2:** `kostnadstackning(OKANT)` har *Kostnad tre månader* · *Okänt* och *Täckningsgap* · *Okänt*, och `grundradBrister` ger `[]`. Negativ kontroll på två kopior: grundradens *Okänt* bytt mot *0,00*, och slutraden bytt mot *Överskott* · *+5 000,00* (gapet mot noll); var och en ger minst en brist. Varje plantering asserteras först vara en ändring av fragmentet.
- **JG3.3, fixturen:** `registerUser('grundrad68')` och `createCompany(user.token, 'Grundrad AB')` utan räkenskapsår eller verifikat, och en inloggad `supertest.agent(app)` som 6.1:s S-fixtur (`POST /app/login` i `routes.ts`, lösenordet ur `registerUser`). Tjänstens svar i `iTenant` har `cost.avg_month_ore` 0 och `gap_ore` `null` (positiv kontroll). Sidan `/app/c/<bolag>/steering` (styrvyns rutt i `routes.ts`, som anropar `kostnadstackning`) svarar 200, och `grundradBrister` på sidan ger `[]`.
- **Sessionsposten:** «- **<sessionens datum> — Story 6.8 (crm): grundraden står kvar som kostnad, och ok
```

## Utfall
Tester: 247 passed | 1 skipped (248) · Granskning: GODKANT | Acceptanskriteriet och de kryssade uppgifterna är uppfyllda; inga konkreta fel hittades i diffen. · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
