# PRD-bygget crm 7-6-affarer-i-menyn — PRD crm 7-6-affarer-i-menyn: # Story 7.6: *Affärer* i menyn Status: ready-for-dev <!-- Note: Validat

Datum: 2026-11-30 00:49 · Branch: cto/prd-crm-7-6-affarer-i-menyn-9397 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 7-6-affarer-i-menyn: # Story 7.6: *Affärer* i menyn Status: ready-for-dev <!-- Note: Validation is optional. Run validate-create-story for qu

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 7.6: *Affärer* i menyn

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

Kodbas: redovisning (epiken anger valvet; se «Avgränsad» under Acceptance Criteria) · Täcker: FR-25 (affärsvyn nås från menyn, inte bara från styrvyn och relationssidan) · Beror på: 7.3 (affärsvyn på `/app/c/:companyId/affarer`), `done` och byggd i kopian (Uppgift 0 prövar det). 7.1, 7.2, 7.4 och 7.5 är `done` och rörs inte.

## Story

Som David
vill jag hitta *Affärer* i menyn under CRM,
så att pipen är en sida jag går till och inte en jag måste minnas vägen till.

## Förkrav

Blocket nedan är berättelsens hela yta i repot. Sökvägarna är relativa kedjans bas (redovisningens repo). Formen följer 7.3 och 7.5, som har passerat förkontrollen:

- **Inga beroenderader.** Förkontrollens K5 läser för redovisningen bara manifestet i repots översta katalog, och där står inga paket. Varje `beroende:`-rad blir därför RÖD (lärdom ur 6.2, 7.1, 7.3 och 7.4). Berättelsen lägger inte till något paket: vitest ^3.2 och supertest finns redan i serverns manifest, och `vi.mock` med `importOriginal` hör till vitest.
- **Inga kontraktsrader.** Berättelsen läser ingen annan dels rutt, fil eller funktion. Navigationskontraktet läses ur redovisningens egen kopia (K-9: varje kodbas har en egen kopia), och kopian ändras inte.
- **Inga kommandorader.** Byggarens verktyg i kedjan cto är Read, Glob, Grep, Write, Edit och TodoWrite, plus `npm run typecheck` och `npm test` med argument (underlaget om kedjans förmågor). De två npm-kommandona är byggarens verktyg och inga förkrav. Förkontrollens K7 godtar en `kommando:`-rad bara i en git-läsform. Generatorn i valvet och spridningen av kontraktet körs utanför bygget (avsnittet «Utanför bygget»), och de kräver inget av kedjan.
- **Ingen kraver- eller namner-rad.** Berättelsen kräver ingen av kedjans förmågor: inget nät, ingen sockel, ingen levande tjänst, inget nytt beroende och ingen skrivning eller läsning i valvet. Inget ord ur ordregeln står i texten.
- **Proven.** Raderna `prov:` är vitest-filer i `server/test/`. De två nya står som `nytt GRÖN`, och båda blir gröna i bygget utan synken eftersom de godtar båda lägena i kopian. Berörda prov läser antingen kopian av kontraktet eller sessionsloggen i `docs/STATUS.md`, som är den enda fil som ändras (Dev Notes, «Regressionsytan»). Alla berörda står som GRÖNA, eftersom förkontrollens K4 i kedjan cto fäller varje rad som inte är GRÖN. Det finns inga berörs-rader för Hermes prov (Dev Notes, «Baslinjen»).
- **Tjänsten** är testdatabasen som kedjan cto kör sviten mot. Proven får nå bara den adressen.
- **Planeringsfilerna står inte i blocket.** PRD:n, epics.md, arkitekturen, UX-specifikationen, underlaget och berättelserna 7.3 och 7.5 ligger i planeringens katalog. Byggkedjan lägger in den katalogen i repot först när bygget startar, och läsrader för dem blev RÖDA i K3 (correct-course 7.3, 2026-11-29). Utvecklaren läser dem ändå. De står under References i ord, utan kodformat.

```förkrav
fil: server/test/affarsmenyRigg.ts ny
fil: server/test/crm-affarer-menyn.test.ts ny
fil: server/test/crm-affarer-menyn-mock.test.ts ny
fil: docs/STATUS.md ändras
fil: server/kontrakt/navigation.v1.json läses
fil: server/kontrakt/README.md läses
fil: server/src/http/view/kontrakt.ts läses
fil: server/src/http/view/html.ts läses
fil: server/src/http/view/routes.ts läses
fil: server/src/scripts/navmodell.ts läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/vitest.config.ts läses
fil: server/test/uppdragsytan-menyn.test.ts läses
fil: server/test/navigation.test.ts läses
fil: server/test/webbmeny.test.ts läses
fil: server/test/crm-deals.test.ts läses
fil: server/test/crm-ai-capture-mock.test.ts läses
fil: server/test/steering-liquidity.test.ts läses
fil: docs/project-context.md läses
fil: docs/ARKITEKTUR.md läses
fil: CLAUDE.md läses
prov: crm-affarer-menyn nytt GRÖN
prov: crm-affarer-menyn-mock nytt GRÖN
prov: crm-deals berörs GRÖN
prov: steering-liquidity berörs GRÖN
prov: uppdragsytan-eskalering berörs GRÖN
prov: uppdragsytan-kontraktslivscykel berörs GRÖN
prov: uppdragsytan-ytorna berörs GRÖN
prov: navigation berörs GRÖN
prov: webbmeny berörs GRÖN
prov: uppdragsytan-menyn berörs GRÖN
prov: uppdragsytan-overlamning berörs GRÖN
prov: uppdragsytan-undantag berörs GRÖN
prov: crm-today berörs GRÖN
tjanst: 127.0.0.1:5433 vitest-sviten återskapar testdatabasen ur mallen före varje fil och renderar affärsvyn och relationssidan mot riktig Postgres
```

## Acceptance Criteria

**Avgränsad (create-story 2026-11-29, autonomt läge).** I epics.md har Story 7.6 kodbasen *valvet* och två kriterier. Kriterium 1 säger: generatorn körs med destinationen *Affärer* under CRM, navigation.v1.json bär posten, och de tre lokala kopiorna är identiska med referenskontraktet (adresskontraktets K4) utan att någon är redigerad för hand. Kriterium 2 säger: Hermes prov adresskontraktet är GRÖN i K1–K4 efter synken, och raden från 7.3 i docs/STATUS.md ersätts med synkens datum och provets utfall. Delen crm byggs av kedjan cto i redovisningens repo. Enligt underlaget om kedjans förmågor kan kedjan inte skriva i valvet, inte läsa valvet, inte köra kommandon utöver byggarens npm-verktyg och inte köra något efter driftsättningen. Därför är varje kriterium delat i två halvor:

- **Halvan som byggkopian visar** står som kriterierna 1–4 nedan. Varje kriterium har en rad *Mätbart*, och code-review dömer bara dessa fyra.
- **Halvan som görs utanför bygget** står i avsnittet «Utanför bygget» i Dev Notes, med en fråga till David om vem som gör den. Den halvan är: generatorns körning, spridningen till de tre kopiorna, adresskontraktets utfall efter synken och utbytet av 7.3:s mening i STATUS.md. Code-review prövar den inte.

Epikens lydelse i epics.md behöver en correct-course för att stämma med delningen. Berättelsen ändrar inte epics.md (Beslutslogg, punkt 1).

Fallen ligger i två nya provfiler. `server/test/crm-affarer-menyn.test.ts` har grupperna N, R, P och D. `server/test/crm-affarer-menyn-mock.test.ts` har grupp M. Båda läser de rena hjälparna i `server/test/affarsmenyRigg.ts`. Fallens namn står först i titeln. Dev Notes, «Fallen», beskriver varje fall. Facit står i fallen som literaler (mallen, rutten, etiketten, dagens CRM-poster) och importeras aldrig ur koden som prövas.

1. **Given** kopian `server/kontrakt/navigation.v1.json` i redovisningens repo och den driftsatta rutten `/app/c/:companyId/affarer` (berättelse 7.3)
   **When** provet läser kopian
   **Then** kopian står i exakt ett av två tillåtna lägen. I läget *före synken* har ingen destination mallen `/app/c/:companyId/affarer`, ingen rutt-rad gäller affärsvyn och CRM-gruppen är dagens. I läget *genererat* finns exakt en destination *Affärer* i gruppen `crm` med bolagsadressen, matchningen och rutten `GET /c/:companyId/affarer` med sig själv som ägare, och CRM-gruppens befintliga poster står oflyttade. En halv handredigering fälls.
   **And** ingen kopia är redigerad för hand (`docs/project-context.md`: kontraktet är genererat). Bygget skriver aldrig kopian.
   - *Mätbart (Then):* Mekanismen är en enda fråga som avgör läget och en sluten regellista per läge. Den rena `affarsbrister(k)` i riggen frågar om någon destination har mallen `/app/c/:companyId/affarer` och prövar sedan bara det lägets regler. Varje brist är en rad som börjar med regelns märke. Före synken gäller (f1) ingen `active_match` täcker mallen, (f2) ingen rad i `routes` för redovisningens `GET /c/:companyId/affarer` och (f3) CRM-gruppens destinationer är exakt `DAGENS_CRM`, alltså id och ordningstal. Läget genererat har sex regler (a1)–(a6), som står i Dev Notes, «Invarianter och fallistor». Den rena `generatorsForm(k)` bygger generatorns form i minnet ur kopian och skriver aldrig till fil. Fall: **N1** (generatorns form godtas), **N2–N8** (sju planterade halvred
```

## Utfall
Tester: 235 passed (235) · Granskning: GODKANT | Alla fyra avgränsade acceptanskriterier är implementerade; inga belagda fynd kvarstår och generatorsynken ligger uttryckligen utanför bygget. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
