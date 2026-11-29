# PRD-bygget crm 7-3-affarsvyn — PRD crm 7-3-affarsvyn: # Story 7.3: Affärsvyn Status: ready-for-dev <!-- Note: Validation is optiona

Datum: 2026-11-29 22:42 · Branch: cto/prd-crm-7-3-affarsvyn-9395 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 7-3-affarsvyn: # Story 7.3: Affärsvyn Status: ready-for-dev <!-- Note: Validation is optional. Run validate-create-story for quality ch

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 7.3: Affärsvyn

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

Kodbas: redovisning · Täcker: FR-25 (affärsvyn besvarar skede, värde, nästa steg och stillestånd per affär) · Beror på: 7.1 (affärscachen och `crm_open_deals`), `done` och byggd i kopian (Uppgift 0 prövar det). 7.2 (Hermes avsändare) och 7.4 (affärsskälet) är `done`; 7.5 (pipraden) och 7.6 (menyposten) väntar.

## Story

Som David
vill jag öppna *Affärer* och se varje öppen affär med relation, skede, värde, nästa steg och hur länge den stått stilla,
så att jag ser pipen utan att fråga en agent.

## Förkrav

Blocket nedan är berättelsens hela yta i repot. Sökvägarna är relativa kedjans bas (redovisningens repo). Sju saker om formen:

- **Inga beroenderader.** Förkontrollens K5 läser för redovisningen bara manifestet i repots översta katalog, där inga paket står, så varje `beroende:`-rad blir RÖD (lärdom ur 6.2, 7.1 och 7.4). Berättelsen lägger inget paket till: vitest, supertest och playwright (dev) finns redan i serverns manifest. B-gruppens mätning startar playwrights chromium, som webbmeny-provet redan gör i kedjans svit.
- **Inga kontraktsrader.** Sidan anropar ingen annan del. Länkarna till ärendeplattformen är strängar som läsarens webbläsare öppnar: ärendelänken byggs av den befintliga grammatiken i vyn (story 4.2), och plattformens adress läses ur den egna kopian av navigationskontraktet (destinationen `cases_all`). Ingen rutt, fil eller funktion i en annan del läses eller anropas.
- **Inga kommandorader.** Byggarens verktyg i kedjan cto är Read, Glob, Grep, Write, Edit och TodoWrite, plus `npm run typecheck` och `npm test` (underlaget om kedjans förmågor). De två npm-kommandona är byggarens verktyg, inte förkrav: förkontrollens K7 godtar en `kommando:`-rad bara i en git-läsform, så en rad för npm hade blivit RÖD. Berättelsen kräver inget annat kommando; kedjan kör typkontrollen, bygget och hela vitest-sviten efter utvecklarens sista ändring.
- **Ingen kraver- eller namner-rad.** Berättelsen kräver ingen av kedjans förmågor (inget nät, ingen sockel utanför provprocessen, ingen levande tjänst, inget nytt beroende, ingen valvskrivning), och inget ord ur ordregeln står i texten. B-gruppens server (`app.listen(0)`) och chromium startas inne i vitest-processen och stängs i samma `describe`, som webbmeny-provet gör i kedjans svit; det är ingen tjänst kedjan startar.
- **Proven.** Raderna `prov:` är vitest-filer i `server/test/`. Berättelsens fall läggs sist i crm-deals, som arkitekturen pekar ut för FR-25 (Beslutslogg, punkt 1); den står därför som `ändras` och ska vara GRÖN med 7.1:s och 7.4:s fall orörda. De berörda läser en ändrad fil, renderar en ändrad sida eller läser källtext under `server/src` (Dev Notes, «Regressionsytan»). Inga berörs-rader för Hermes prov (Dev Notes, «Baslinjen»). Mobilprovet och webbmenyn läses som förlagor för mätningen i webbläsare på 390 px (B-gruppen); mobilprovet berörs inte, eftersom det bara öppnar uppdragsytans sidor.
- **Tjänsten** är testdatabasen som kedjan cto kör sviten mot; proven får nå just den adressen. B-gruppens egen server lyssnar på en port som operativsystemet väljer (`listen(0)`) på samma maskin och finns bara medan gruppen körs; den har ingen fast adress och därför ingen tjänsterad (K6 hade försökt ansluta till den före bygget).
- **Planeringsfilerna står inte i blocket.** PRD:n, epics.md, arkitekturen, UX-specifikationen, underlaget (kodgranskningen, Davids svar och kedjans förmågor) och berättelserna 7.1 och 7.4 ligger i planeringens katalog. Byggkedjan lägger in den katalogen i repot först när bygget startar och tar bort den efter bygget. Förkontrollen prövar varje läsrad mot repot innan dess, så läsrader för planeringsfilerna blev RÖDA i K3 (nio rader, correct-course 2026-11-29). Utvecklaren läser filerna ändå. De står under References och i Dev Notes, i ord och utan kodformat, så att K1 inte kräver rader för dem.

```förkrav
fil: server/src/http/view/routes.ts ändras
fil: server/test/crm-deals.test.ts ändras
fil: docs/STATUS.md ändras
fil: server/src/services/crmDeals.ts läses
fil: server/src/lib/crmRules.ts läses
fil: server/src/http/view/html.ts läses
fil: server/src/http/view/kontrakt.ts läses
fil: server/src/http/view/kostnadstackning.ts läses
fil: server/src/actions/registry.ts läses
fil: server/src/db/tx.ts läses
fil: server/src/http/view/auth.ts läses
fil: server/kontrakt/navigation.v1.json läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/vitest.config.ts läses
fil: server/test/sandvagHelper.ts läses
fil: server/test/utskickHelper.ts läses
fil: server/test/crm-design-parity.test.ts läses
fil: server/test/steering-liquidity.test.ts läses
fil: server/test/crm-commitment-times.test.ts läses
fil: server/test/crm-views.test.ts läses
fil: server/test/crm-sandvag.test.ts läses
fil: server/test/uppdragsytan-tomlagesgrammatik.test.ts läses
fil: server/test/uppdragsytan-utskick.test.ts läses
fil: server/test/vy-kansliga-knappar.test.ts läses
fil: server/test/entity-links.test.ts läses
fil: server/test/uppdragsytan-ytorna-mobil.test.ts läses
fil: server/test/webbmeny.test.ts läses
fil: docs/MCP_ACTIONS.md läses
fil: docs/crm/API_KONTRAKT.md läses
fil: docs/project-context.md läses
fil: docs/ARKITEKTUR.md läses
fil: CLAUDE.md läses
prov: crm-deals ändras GRÖN
prov: crm-design-parity berörs GRÖN
prov: crm-views berörs GRÖN
prov: steering-liquidity berörs GRÖN
prov: crm-sandvag berörs GRÖN
prov: crm-today berörs GRÖN
prov: crm-commitment-times berörs GRÖN
prov: crm-thread-paging berörs GRÖN
prov: crm-calendar-capture berörs GRÖN
prov: crm-status-link berörs GRÖN
prov: crm-event-provenance berörs GRÖN
prov: crm-org-name-norm berörs GRÖN
prov: crm-cadence-merge-search berörs GRÖN
prov: crm-sfar-3 berörs GRÖN
prov: entity-links berörs GRÖN
prov: navigation berörs GRÖN
prov: webbmeny berörs GRÖN
prov: radlangd berörs GRÖN
prov: vy-kansliga-knappar berörs GRÖN
prov: uppdragsytan-utskick berörs GRÖN
prov: uppdragsytan-tomlagesgrammatik berörs GRÖN
prov: uppdragsytan-lasvarde berörs GRÖN
prov: uppdragsytan-lagets-delar berörs GRÖN
prov: uppdragsytan-ytorna berörs GRÖN
prov: uppdragsytan-overlamning berörs GRÖN
prov: uppdragsytan-menyn berörs GRÖN
prov: uppdragsytan-prognosplats berörs GRÖN
prov: uppdragsytan-registerkopia berörs GRÖN
prov: uppdragsytan-kontraktslivscykel berörs GRÖN
prov: uppdragsytan-eskalering berörs GRÖN
prov: uppdragsytan-beslut berörs GRÖN
prov: uppdragsytan-baselineorsak berörs GRÖN
prov: uppdragsytan-godkannandevag berörs GRÖN
prov: uppdragsytan-troskelmandat berörs GRÖN
prov: uppdragsytan-rutinforslag berörs GRÖN
prov: uppdragsytan-undantag berörs GRÖN
prov: uppdragsytan-faktureringsunderlag berörs GRÖN
prov: kvittobilagor-lagring berörs GRÖN
prov: vat-declaration berörs GRÖN
tjanst: 127.0.0.1:5433 vitest-sviten återskapar testdatabasen ur mallen före varje fil och kör åtgärderna, vyerna och tjänsterna mot riktig Postgres
```

## Acceptance Criteria

Lydelsen är epics.md:s (Story 7.3), ordagrant och numrerad. En ändring i formen: hermesprovets filnamn (adresskontraktet.py) står utan kodformat, eftersom förkontrollens K1 annars kräver en fil-rad för en fil utanför kedjans bas; lydelsen är densamma. Under varje kriterium står raden *Mätbart*: mekanismen som gör kriteriet sant genom konstruktion och den ändliga listan av fall i `server/test/crm-deals.test.ts`, i berättelsens egna `describe` vars titlar slutar på *(7.3 …)*. Fallens namn står först i titeln (H1, L1, T1, K1, W1, D6, B1) och krockar inte med 7.1:s och 7.4:s fall i samma fil (M, S, O, V, P, G, E, D1–D5, R, N, A, F och I finns redan). Dev Notes, «Fallen», beskriver varje fall. Facit står i fallen som literaler eller räknas ur provets egen klocka, aldrig importerat ur koden som prövas.

1. **Given** sidan `/app/c/:companyId/affarer` med ögonblicksbilder i cachen
   **When** d
```

## Utfall
Tester: 233 passed (233) · Granskning: GODKANT | Alla acceptanskriterier och kryssade uppgifter är implementerade; inga belagda fynd. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
