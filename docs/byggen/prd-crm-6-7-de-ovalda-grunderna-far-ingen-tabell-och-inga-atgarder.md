# PRD-bygget crm 6-7-de-ovalda-grunderna-far-ingen-tabell-och-inga-atgarder — PRD crm 6-7-de-ovalda-grunderna-far-ingen-tabell-och-inga-atgarder: # Story 6.7: De ovalda grunderna

Datum: 2026-12-09 17:27 · Branch: cto/prd-crm-6-7-de-ovalda-grunderna-far-ingen-tabell-och-inga-at-9435 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 6-7-de-ovalda-grunderna-far-ingen-tabell-och-inga-atgarder: # Story 6.7: De ovalda grunderna får ingen tabell och inga åtgärder Delberättelse: 2 av 3 ur 6-4-jamforelsegrunden-for-v

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 6.7: De ovalda grunderna får ingen tabell och inga åtgärder
Delberättelse: 2 av 3 ur 6-4-jamforelsegrunden-for-vad-som-saknas-enligt-davids-val
Status: ready-for-dev
## Story
Som David
vill jag att täckningsgapet mäts mot den grund jag valt,
så att "vad som saknas" svarar på min fråga om en flytande ekonomi.
Kodbas: redovisning
Besvarad 2026-10-16 12:40 (prd-tillagg/crm.md rad 10–13): Ja till «kostnaden» — «vad som saknas» mäts mot tre månaders kostnad, och 6.4 stängs enligt den grenen utan ny tabell eller åtgärd.
Täcker: FR-41 (jämförelsegrunden bortom kostnaden)
Beror på: 6.4
## Förkrav
```förkrav
fil: server/test/steering-liquidity.test.ts ändras
fil: docs/STATUS.md ändras
fil: docs/MCP_ACTIONS.md läses
fil: server/src/actions/execute.ts läses
fil: server/src/actions/registry.ts läses
fil: server/src/http/routes/actions.ts läses
fil: server/src/db/migrate.ts läses
fil: server/migrations läses
fil: server/test/helpers.ts läses
prov: steering-liquidity ändras GRÖN
tjanst: 127.0.0.1:5433 vitest återskapar testdatabasen ur migrationskedjan och kör registret och åtgärdsrutten mot riktig Postgres
```
## Acceptance Criteria
**Given** beskedet *kostnad plus buffert* eller *ett ARR-mål*
**When** berättelsens egen, additiva migration körs, och kedjan körs igen
**Then** tabellen `steering_coverage_basis` finns med `company_id` (primärnyckel, FK mot `companies`), `basis` (CHECK `cost_plus_buffer` eller `arr_target`, bara det värde beskedet anger), `amount_ore` (`bigint` ≥ 0 — bufferten för tre månader respektive ARR-målet per år), `updated_by` och `updated_at`, med ENABLE + FORCE RLS, GRANT `SELECT, INSERT, UPDATE` och tabellkommentaren *Kategori: ÄGD — Davids jämförelsegrund för styrvyn*
**And** den andra körningen ändrar ingenting

**Mätbart:** Davids besked är *kostnaden* (raden Besvarad), så kriteriets Given gäller inte: ingen migration skrivs, och det finns ingen körning att upprepa. Kriteriet hålls genom frånvaro, och frånvaron bärs av den enda vägen till en tabell, migrationskedjan: `loadMigrations` ger exakt de filer som kedjan kör och som testdatabasen byggs ur. Fallista: JG2.1 (tabellen saknas i databasen, ingen av kedjans filer nämner någon av de tre strängarna `steering_coverage_basis`, `cost_plus_buffer` och `arr_target`, och en planterad migration fälls).

**Given** åtgärden `set_steering_coverage_basis` (`write`, `kravManniska`, `.strict()`, `{ amount_ore: heltal ≥ 0 | null }`) och läsåtgärden `get_steering_coverage_basis` (`read`)
**When** en människa sätter beloppet, och ett agent-token försöker
**Then** värdet sparas för bolaget med en auditrad i samma transaktion, `null` tar bort det, och `get_steering_coverage_basis` returnerar grunden och beloppet; agent-tokenet avvisas med 403 `human_required` innan något skrivs
**And** `docs/MCP_ACTIONS.md` beskriver båda åtgärderna

**Mätbart:** Given gäller inte av samma skäl. En åtgärd nås bara genom registret `ACTIONS`, som `getAction` slår upp och `executeAction` frågar för REST, MCP och webbvyn, och ett okänt namn ger 404 innan något körs eller skrivs. Fallista: JG2.2 (inget av de två namnen i registret eller i åtgärdsdokumentet, båda anropen ger 404 för bolagets ägare medan en befintlig läsåtgärd på samma rutt ger 200, och en planterad registerpost fälls).
## Provskelett
```provskelett
kriterium 1 | server/test/steering-liquidity.test.ts | JG2.1
# Given Davids besked kostnaden, inte kostnad plus buffert eller ett ARR-mål
# When testdatabasen är byggd ur migrationskedjan och kontrollen läser kedjans filer genom loadMigrations
# Then tabellen saknas, ingen migration nämner den eller dess två grunder, och en planterad migration fälls
krav(regclass is None and migrationsBrister(migrationer) == [] and len(migrationsBrister(planterad)) > 0, "beskedet kostnaden ger ingen tabell för en ovald grund")
kriterium 2 | server/test/steering-liquidity.test.ts | JG2.2
# Given Davids besked kostnaden, så att ingen av de två åtgärderna byggs
# When bolagets ägare anropar dem och en befintlig läsåtgärd på samma rutt, och kontrollen läser registret och åtgärdsdokumentet
# Then båda anropen ger 404 medan läsåtgärden ger 200, inget av namnen står i registret eller dokumentet, och en planterad registerpost fälls
krav(satt.status == 404 and hamta.status == 404 and kontroll.status == 200 and atgardsBrister(namn, dokument) == [] and len(atgardsBrister(namn_med_planterad, dokument)) > 0, "beskedet kostnaden ger inga åtgärder för en ovald grund")
```
## Tasks / Subtasks
- [ ] Uppgift 1: Tabellen för en ovald grund finns inte (AC: 1)
  - [ ] 1.1 Utgångskontroll: Grep visar att JG1.1 och JG1.2 (6.4) finns i provfilen och att `JG2.` inte gör det, och Grep efter `steering_coverage_basis` i `server/migrations`, `server/src/actions/registry.ts` och `docs/MCP_ACTIONS.md` ger noll träffar. Avviker något: ändra ingenting och skriv `HALT | basen avviker från 6.7 — berättelsen behöver ses över` som sista rad.
  - [ ] 1.2 Skriv `describe('de ovalda grunderna byggs inte (6.7 JG2)')` sist i provfilen med den rena kontrollen `migrationsBrister` och JG2.1 (Dev Notes). JG2.1 är grön mot basen eftersom ingen produktionskod ändras; rött-först visas av den planterade migrationen, och skälet skrivs i Debug Log.
- [ ] Uppgift 2: Åtgärderna för en ovald grund finns inte (AC: 2)
  - [ ] 2.1 Skriv den rena kontrollen `atgardsBrister` och JG2.2 i samma `describe`, med fixturen i Dev Notes; den planterade registerposten visar fallet rött före den riktiga jämförelsen. Skriv sedan en post överst under `## Sessionslogg (nyaste överst — FYLL PÅ HÄR)` i `docs/STATUS.md` (Dev Notes); inget annat i filen ändras. JG1.2 och JG2.2 gröna.
## Dev Notes
- **Ingen produktionskod, migration, åtgärd eller rutt ändras.** Byggaren har läs- och skrivverktyg plus `npm run typecheck` och `npm test -- test/steering-liquidity.test.ts`; kedjan kör typkontroll och svit. Återanvänd, kopiera aldrig: `auth`, `co`, `api`, `pool` (rollen `app`, som får läsa katalogen), `readFile`, `ACTIONS`, `registerUser`, `createCompany` och `createFiscalYear` (redan importerade). Den enda nya importen är `loadMigrations` ur `server/src/db/migrate.ts`, som migrationsproven redan importerar. Statusassertioner bär kroppen i meddelandet.
- **`migrationsBrister(filer: readonly { filename: string; sql: string }[]): string[]`** är ren och ger en brist per fil vars `sql` innehåller någon av de tre strängarna. JG2.1 skickar `await loadMigrations()` (kedjans filer ur `server/migrations`, ingen egen katalogläsning) och läser `SELECT to_regclass('public.steering_coverage_basis')::text AS t` med `pool.query`, som ska ge `t` null (formen finns i migrationsproven 0081 och 0082). Planteringen är kedjans filer plus `{ filename: '9999_plantering.sql', sql: 'CREATE TABLE steering_coverage_basis ()' }`.
- **`atgardsBrister(namn: readonly string[], dokument: string): string[]`** är ren och ger en brist per namn av de två som står i listan och en per namn som står i dokumentet. JG2.2 skickar `ACTIONS.map((a) => a.name)` och texten i `docs/MCP_ACTIONS.md`; planteringen är listan plus `'set_steering_coverage_basis'`. Fixturen: `registerUser('ovald67')`, `createCompany(user.token, 'Ovald AB')` och räkenskapsåret 2026 med `createFiscalYear`. `POST ${co(bolag)}/actions/set_steering_coverage_basis` med `{ amount_ore: 100000 }` och `POST …/get_steering_coverage_basis` med `{}`, båda med `auth(user)`, ger 404 och kroppen `{ error: 'not_found' }`: `executeAction` kastar `NotFoundError` när `getAction` inte hittar namnet, före schemat och människospärren. Kontrollen på samma rutt: `liquidity_by_month` med `{ as_of: '2026-11-20' }` ger 200 (formen i 6.6 T2), så 404 kommer från registret och inte från vägen.
- **Sessionsposten:** «- **<sessionens datum> — Story 6.7 (crm): de ovalda grunderna får ingen tabell och inga åtgärder (FR-41):**» med indragen löptext om fallen JG2.1–JG2.2 och vad som körts. Första raden nämner ingen annan berättelse (JG1.2 kräver exakt en post om Story 6.4), ingen följande rad börjar med `- **
```

## Utfall
Tester: 247 passed | 1 skipped (248) · Granskning: GODKANT | Båda acceptanskriterierna och samtliga kryssade uppgifter är uppfyllda; inga konkreta fel har identifierats. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
