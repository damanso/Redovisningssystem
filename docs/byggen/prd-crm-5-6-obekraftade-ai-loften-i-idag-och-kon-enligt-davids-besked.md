# PRD-bygget crm 5-6-obekraftade-ai-loften-i-idag-och-kon-enligt-davids-besked — PRD crm 5-6-obekraftade-ai-loften-i-idag-och-kon-enligt-davids-besked: # Story 5.6: Obekräftade AI-l

Datum: 2026-12-06 20:28 · Branch: cto/prd-crm-5-6-obekraftade-ai-loften-i-idag-och-kon-enligt-davi-9429 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 5-6-obekraftade-ai-loften-i-idag-och-kon-enligt-davids-besked: # Story 5.6: Obekräftade AI-löften i Idag och kön enligt Davids besked Delberättelse: 1 av 2 ur 5-6-obekraftade-ai-lofte

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 5.6: Obekräftade AI-löften i Idag och kön enligt Davids besked
Delberättelse: 1 av 2 ur 5-6-obekraftade-ai-loften-i-idag-och-kon-enligt-davids-besked
Status: ready-for-dev
## Story
Som David
vill jag att obekräftade AI-löften når Idag och kön så som jag bestämt,
så att varken en gissning tränger sig på eller ett löfte göms längre än jag vill.
Kodbas: redovisning (kedjan cto) · Täcker: FR-39 (synligheten före bekräftelse), kriterium 1 ur epics.md; kriterium 2 bärs av 5.19 · Beror på: 5.5 (done: brytaren `true`, `unconfirmed_ai` och valet finns) · Kön är Hermes Din insats och märks i 5.15.
Besvarad 2026-10-16 13:22 (prd-tillagg/crm.md rad 25–28): Ja — ett löfte som AI:n fångat visas direkt i Idag och i kön, märkt ✦ och med knappen «Stämmer».
## Förkrav
```förkrav
fil: server/src/http/view/routes.ts ändras
fil: server/test/crm-ai-loften-idag.test.ts ny
fil: server/test/crm-ai-commitments.test.ts läses
fil: server/test/helpers.ts läses
fil: server/test/crm-today.test.ts läses
fil: server/test/crm-ai-commitments-mock.test.ts läses
fil: server/test/crm-design-parity.test.ts läses
tjanst: 127.0.0.1:5433 vitest kör provfilen mot testdatabasen
```
Ingen migration, rutt, åtgärd, CSS eller beroende; konstanten och tjänsterna rörs inte. Inga prov-rader: K4 fäller utanför kedjan hermes varje prov-rad som inte är GRÖN (som i 5.5); provvakt.json är läst. **Utan kommandon:** kedjan kör typecheck, build och sviten; fallen skrivs och visas röda (läskontroll) före koden.
## Acceptance Criteria
**Given** beskedet *direkt*
**When** konstanten ändras
**Then** Idag visar ett obekräftat AI-löfte med ✦ och *Stämmer* på kortet, och `list_crm_commitments` tar med det som standard med `unconfirmed_ai: true`
**And** kapet på fem löften gäller som för alla löften
**Mätbart:** Konstanten blev `true` i 5.5 och står kvar. Mekanismen är **ett villkor på kort ur samma rader**: Idag ritar bara raderna ur `todayView` (kapet `LIMIT` med `DEFAULT_TODAY_LIMIT` 5, efter FR-39-villkoret) och läser redan fältens ursprung med `getEventFields`; kortet får ✦ (`ursprungsMark`) och *Stämmer* för `body` exakt när textens ursprung är `ai`, samma definition som `UNCONFIRMED_AI_COMMITMENT_SQL`. Ingen egen fråga, inget extra kort. Fallista: IA1.1, IA1.2.
## Provskelett
```provskelett
kriterium 1 | server/test/crm-ai-loften-idag.test.ts | IA1.1
# Given agentens löfte AIA «Obekräftat Idag A.» med textens ursprung ai, förfaller dag(1)
# When Idag och list_crm_commitments med { status: 'open' } utan val läses
# Then AIA:s kort bär role="img", aria-label="Inte bekräftad av dig" och ett Stämmer-formulär mot /app/c/{B}/commitments/{AIA}/confirm med field body, och raden har unconfirmed_ai true
krav(harMarke(kortA) and stammerMal(kortA) == [mal(AIA)] and rad(AIA).unconfirmed_ai is True, "Idags kort saknar ✦ eller Stämmer")
kriterium 1 | server/test/crm-ai-loften-idag.test.ts | IA1.2
# Given sex öppna löften inom horisonten, AIA bland de fem tidigaste och «Sjätte löftet H6.» sist
# When Idag renderas
# Then exakt fem löfteskort, AIA:s är ett av dem och H6 saknas
krav(antalDone(sida) == 5 and "Obekräftat Idag A." in sida and "Sjätte löftet H6." not in sida, "kapet gäller inte AI-löftet som andra löften")
```
## Tasks / Subtasks
- [ ] **Uppgift 1 — ✦ och *Stämmer* på Idags kort** (AC: 1)
  - [ ] 1.1 Skapa `server/test/crm-ai-loften-idag.test.ts` (filhuvud om risken; fixturer och hjälpare nedan) med IA1.1 och IA1.2.
  - [ ] 1.2 I `server/src/http/view/routes.ts`, Idag (GET `/c/:companyId/idag`): ett predikat ur `lofteFalt` «textens ursprung är `ai`» med kommentar (FR-39, samma definition som `UNCONFIRMED_AI_COMMITMENT_SQL`); när det gäller får `today__why` `ursprungsMark(provenance.body)` direkt efter texten, och `.quick` får `rowAction` mot `/app/c/{B}/commitments/{id}/confirm`, etiketten Stämmer, `fields: { field: 'body' }` och `back`, före `rowMenu`. Inget annat kort ändras. **Körning 1a/1b:** IA1.1 RÖD före 1.2, IA1.2 GRÖN redan (kapet finns); efter 1.2 båda GRÖNA, liksom Idags befintliga prov (crm-today, I1 och N1 i 5.5:s två provfiler, crm-design-parity; alla fyra läsfiler i Förkrav).
## Dev Notes
### Läsbudget
```lasbudget
epics.md rad 1664-1685
implementation-artifacts/5-5-loften-som-ai-n-fangar-i-samtalet-marks-tills-david-bekraftat-dem.md ### Davids besked och mellanläget
ux-design-specification.md rad 634-653
server/src/http/view/routes.ts rad 7386-7632
server/src/http/view/routes.ts rad 8758-8810
```
### Fixturerna och hjälparna
- Mönstret är `server/test/crm-ai-commitments.test.ts` rad 10–131 (`NU`, `dag(n)`, `atgard`, `agenten`, `las`, `posta`): `registerUser('ailoftenidag')`, bolaget «AI-löften Idag AB», relationen «Idagens AI-kund AB», agentnyckeln (`{ name: 'Idagagenten' }`, 201) och den inloggade vyn.
- Löftena på relationen, `we_owe`, källan `manual`, löftestid «2026-11-22T09:00:00Z»: agenten AIA «Obekräftat Idag A.» `dag(1)` och AIB «Bekräftas på Idag B.» `dag(2)`; användaren «Människans Idag 1.» `dag(3)`, «… 2.» `dag(4)`, «… 3.» `dag(5)` och «Sjätte löftet H6.» `dag(6)`. Inget förfallet löfte (relationskortets skäl citerar annars en löftestext). AIB används av 5.19. Hjälparna: `kortet(sida, text)`: första `<article class="today__card">…</article>` med texten; `harMarke`: `role="img"`, `aria-label="Inte bekräftad av dig"` och `>Stämmer<`; `stammerMal`: `action` för formulären med `name="field" value="body"`; `antalDone`: antalet `/commitments/<id>/done"`.
### Beslutslogg (create-story i autonomt läge)
- **Bara texten får Stämmer på kortet:** obekräftat betyder textens ursprung `ai`; övriga fält bekräftas i tråden och åtagandevyn (1.2, orört).
- **Adressen `commitments/:id/confirm`** gäller också relationslösa löften, och `backToCrm` godtar `/app/c/{B}/idag`.
### Ordningskontroll: fall → uppgift
| Fall | Uppgift |
|---|---|
| IA1.1, IA1.2 | 1 (IA1.2 grön redan i 1a) |
### Självprövning före validering
- (1) ordning: en uppgift; IA1.1 kräver bara 1.2, IA1.2 kapet som redan finns.
- (2) arkitektur: K-6:s enda konstant rörs inte; *Stämmer* går `runViewAction` → `confirm_crm_value`; husets `rowAction`, inga nya klasser (R-12).
- (3) befintlig_kod: läst Idags rutt, `lofteFalt`, `ursprungsMark`, `rowAction`, `todayView`, och att `backToCrm` och confirm-rutten (rad 8758 och 8802) finns.
- (4) mekanism: «som för alla löften» bärs av att kortet ritas ur `todayView`s kapade rader; fallista IA1.2.
- (5) motsagelse: Mätbart, uppgiften och skeletten nämner samma två fall och samma definition.
- (6) forkrav och checklista: två filer ändras eller är nya; varje provfil som körningsraden kräver grön (crm-today, crm-ai-commitments, crm-ai-commitments-mock, crm-design-parity) står som läses, liksom helpers.ts och testdatabasen; varje filsökväg i texten är en Förkrav-fil, en läsbudgetpekare eller provvaktens fil (statusfilen nämns bara i 5.19); inga ordregelord; ingen kontroll i drift som uppgift.
## Change Log
- 2026-12-06 correct-course: delad (94 rader mot taket 80); kriterium 2, IA2.1, IA2.2 och uppgift 2 flyttade till 5.19. Andra correct-course samma dag: tre läsfiler (crm-today, crm-ai-commitments-mock, crm-design-parity) införda i Förkrav efter valideringens fel (forkrav). Tredje correct-course samma dag: beslutsraden om delningen flyttad ordagrant till 5.19:s beslutslogg, där statusfilen står i Förkrav (förkontrollens K1).
## Dev Agent Record
### Agent Model Used
Skapad av create-story med Claude Opus 5.5 (claude-opus-5-5), 2026-12-06, i #yolo-läge; omskriven av correct-course samma dag; dev-story skriver sin egen modell här.
### Debug Log References
### Completion Notes List
### File List
```

## Utfall
Tester: 246 passed | 1 skipped (247) · Granskning: GODKANT | Acceptanskriteriet och samtliga kryssade uppgifter är implementerade; inga konkreta fel har identifierats. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
