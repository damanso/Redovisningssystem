# PRD-bygget crm 7-5-pipen-pa-egen-rad-i-styrvyn-aldrig-inraknad — PRD crm 7-5-pipen-pa-egen-rad-i-styrvyn-aldrig-inraknad: # Story 7.5: Pipen på egen rad i styrvyn, a

Datum: 2026-11-29 23:49 · Branch: cto/prd-crm-7-5-pipen-pa-egen-rad-i-styrvyn-aldrig-inraknad-9396 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 7-5-pipen-pa-egen-rad-i-styrvyn-aldrig-inraknad: # Story 7.5: Pipen på egen rad i styrvyn, aldrig inräknad Status: ready-for-dev <!-- Note: Validation is optional. Run v

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 7.5: Pipen på egen rad i styrvyn, aldrig inräknad

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

Kodbas: redovisning · Täcker: FR-41 (pipens bidrag som egen, osäker rad), FR-25 (styrvyns väg till affärsvyn) · Beror på: 6.1 (kostnadstäckningen som schablon) och 7.1 (affärscachen och läsningen `openDeals`), båda `done` och byggda i kopian (Uppgift 0 prövar det). 7.3 (affärsvyn, med länken *Affärer →* i styrvyns sidhuvud) och 7.4 (affärsskälet) är `done`; 7.6 (menyposten) väntar och rörs inte här.

## Story

Som David
vill jag se de öppna affärernas värde bredvid kostnadstäckningen — märkt att det inte är intäkt,
så att pipen syns utan att den blåser upp täckningen.

## Förkrav

Blocket nedan är berättelsens hela yta i repot. Sökvägarna är relativa kedjans bas (redovisningens repo). Formen följer 6.3 och 7.3, som passerat förkontrollen:

- **Inga beroenderader.** Förkontrollens K5 läser för redovisningen bara manifestet i repots översta katalog, där inga paket står, så varje `beroende:`-rad blir RÖD (lärdom ur 6.2, 7.1 och 7.4). Berättelsen lägger inget paket till: vitest, supertest och pg finns redan i serverns manifest.
- **Inga kontraktsrader.** Berättelsen läser ingen annan dels rutt, fil eller funktion. Affärerna läses ur den egna cachen genom `openDeals` i samma kodbas, och ingen åtgärds indata eller svar ändras (styrvyns tjänst är ingen åtgärd i registret).
- **Inga kommandorader.** Byggarens verktyg i kedjan cto är Read, Glob, Grep, Write, Edit och TodoWrite, plus `npm run typecheck` och `npm test` med argument (underlaget om kedjans förmågor). De två npm-kommandona är byggarens verktyg, inte förkrav; förkontrollens K7 godtar en `kommando:`-rad bara i en git-läsform. Kedjan kör typkontrollen, bygget och hela vitest-sviten efter utvecklarens sista ändring.
- **Ingen kraver- eller namner-rad.** Berättelsen kräver ingen av kedjans förmågor (inget nät, ingen sockel, ingen levande tjänst, inget nytt beroende, ingen valvskrivning), och inget ord ur ordregeln står i texten.
- **Proven.** Raderna `prov:` är vitest-filer i `server/test/`, och alla är GRÖNA (förkontrollens K4 fäller i kedjan cto varje rad som inte är GRÖN). Berättelsens fall läggs sist i steering-liquidity, som arkitekturen pekar ut för A-8 och FR-41. Tre befintliga provfiler ändras därför att markup de läser ändras i samma ändring (projektets testregel: ändrad markup uppdaterar befintliga assertioner, ett prov försvagas aldrig): steering-liquidity, crm-views och crm-deals (Dev Notes, «Befintliga assertioner som ändras»). De berörda läser styrvyns sida, anropar `steeringOverview` eller läser källtext under `server/src` (Dev Notes, «Regressionsytan»). Inga berörs-rader för Hermes prov (Dev Notes, «Baslinjen»).
- **Tjänsten** är testdatabasen som kedjan cto kör sviten mot; proven får nå just den adressen.
- **Planeringsfilerna står inte i blocket.** PRD:n, epics.md, arkitekturen, UX-specifikationen, underlaget och berättelserna 6.1, 6.3, 7.1, 7.3 och 7.4 ligger i planeringens katalog, som byggkedjan lägger in i repot först när bygget startar; läsrader för dem blev RÖDA i K3 (correct-course 7.3, 2026-11-29). Utvecklaren läser dem ändå; de står under References i ord och utan kodformat.

```förkrav
fil: server/src/services/steering.ts ändras
fil: server/src/http/view/pipen.ts ny
fil: server/src/http/view/kostnadstackning.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/test/steering-liquidity.test.ts ändras
fil: server/test/crm-views.test.ts ändras
fil: server/test/crm-deals.test.ts ändras
fil: docs/STATUS.md ändras
fil: server/src/services/crmDeals.ts läses
fil: server/src/lib/crmRules.ts läses
fil: server/src/http/view/html.ts läses
fil: server/src/http/view/likviditet.ts läses
fil: server/src/services/reports.ts läses
fil: server/src/domain/money.ts läses
fil: server/src/actions/registry.ts läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/vitest.config.ts läses
fil: server/test/tid-rapporter.test.ts läses
fil: server/test/crm-derivations.test.ts läses
fil: server/test/entity-links.test.ts läses
fil: server/test/crm-contractor-role.test.ts läses
fil: server/test/radlangd.test.ts läses
fil: server/test/crm-sandvag.test.ts läses
fil: server/test/sandvagHelper.ts läses
fil: server/test/utskickHelper.ts läses
fil: server/test/uppdragsytan-utskick.test.ts läses
fil: server/test/vy-kansliga-knappar.test.ts läses
fil: docs/MCP_ACTIONS.md läses
fil: docs/crm/API_KONTRAKT.md läses
fil: docs/project-context.md läses
fil: docs/ARKITEKTUR.md läses
fil: CLAUDE.md läses
prov: steering-liquidity ändras GRÖN
prov: crm-views ändras GRÖN
prov: crm-deals ändras GRÖN
prov: tid-rapporter berörs GRÖN
prov: crm-derivations berörs GRÖN
prov: entity-links berörs GRÖN
prov: crm-contractor-role berörs GRÖN
prov: radlangd berörs GRÖN
prov: vy-kansliga-knappar berörs GRÖN
prov: uppdragsytan-utskick berörs GRÖN
prov: crm-sandvag berörs GRÖN
prov: crm-sfar-3 berörs GRÖN
prov: crm-calendar-capture berörs GRÖN
prov: kvittobilagor-lagring berörs GRÖN
prov: vat-declaration berörs GRÖN
prov: uppdragsytan-stromniva berörs GRÖN
prov: uppdragsytan-troskel berörs GRÖN
prov: uppdragsytan-troskelmandat berörs GRÖN
prov: uppdragsytan-prognosplats berörs GRÖN
prov: uppdragsytan-baselineorsak berörs GRÖN
prov: uppdragsytan-beslut berörs GRÖN
prov: uppdragsytan-eskalering berörs GRÖN
prov: uppdragsytan-faktureringsunderlag berörs GRÖN
prov: uppdragsytan-godkannandevag berörs GRÖN
prov: uppdragsytan-kontraktslivscykel berörs GRÖN
prov: uppdragsytan-registerkopia berörs GRÖN
prov: uppdragsytan-rutinforslag berörs GRÖN
prov: uppdragsytan-signalunderlag berörs GRÖN
prov: uppdragsytan-tomlagesgrammatik berörs GRÖN
prov: uppdragsytan-undantag berörs GRÖN
prov: uppdragsytan-ytorna berörs GRÖN
prov: uppdragsytan-lagets-delar berörs GRÖN
prov: uppdragsytan-lasvarde berörs GRÖN
prov: uppdragsytan-overlamning berörs GRÖN
tjanst: 127.0.0.1:5433 vitest-sviten återskapar testdatabasen ur mallen före varje fil och kör tjänsten, åtgärden sync_crm_deals och styrvyns sida mot riktig Postgres
```

## Acceptance Criteria

Lydelsen är epics.md:s (Story 7.5), ordagrant och numrerad. Under varje kriterium står raden *Mätbart*: mekanismen som gör kriteriet sant genom konstruktion och den ändliga listan av fall i `server/test/steering-liquidity.test.ts`, i berättelsens egna `describe` vars titlar slutar på *(7.5 …)*. Fallens namn står först i titeln (P, Q, W, Y, Z) och krockar inte med 6.1:s, 6.2:s, 6.3:s, 6.5:s och 6.6:s fall i samma fil (U, G, A, O, R, E, N, T, D, K, V, S och L finns redan). Dev Notes, «Fallen», beskriver varje fall. Facit står i fallen som literaler, aldrig importerat ur koden som prövas; husets hjälpare `amount` och `farskhetstid` får användas för att skriva facit i husets talform.

1. **Given** `steeringOverview`
   **When** den räknar
   **Then** svaret bär `pipeline: { status, open_value_ore, open_count, unknown_value_count, observed_at }` ur affärscachen, där `open_value_ore` summerar affärer med känt värde och `unknown_value_count` räknar dem utan
   **And** `known_next_3_months_ore` och `coverage.gap_ore` är identiska med och utan affärer — pipen räknas aldrig in
   - *Mätbart (Then):* Mekanismen är en enda väg in och en ren sammanfattning. `steeringOverview` i `server/src/services/steering.ts` läser affärerna bara genom `openDeals` i `server/src/services/crmDeals.ts` (grinden `dealSnapshotStatus` avgör läget, och affärerna läses bara i läget `ok`), och svaret från `openDeals` går bara in i den rena, exporterade `pipelineSummary`. Den returnerar en diskriminerad union `SteeringPipeline`: i läget `unknown` är de tre talen `null` till typen, så ett okänt läge kan aldrig bära 0; i lägena `ok` och `empty` är de heltal. `open_value_ore` är summan av de icke-null `value_ore` (genom `assertSafeOre`), `open_count` antalet affärer och `un
```

## Utfall
Tester: 233 passed (233) · Granskning: GODKANT | Alla acceptanskriterier och kryssade uppgifter är implementerade; inga konkreta fel har identifierats. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
