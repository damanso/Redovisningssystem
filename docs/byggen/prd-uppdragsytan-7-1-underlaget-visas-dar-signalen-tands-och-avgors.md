# PRD-bygget uppdragsytan 7-1-underlaget-visas-dar-signalen-tands-och-avgors — PRD uppdragsytan 7-1-underlaget-visas-dar-signalen-tands-och-avgors: # Story 7.1: Underlaget visas d

Datum: 2026-11-29 09:29 · Branch: cto/prd-uppdragsytan-7-1-underlaget-visas-dar-signalen-tands-och-9389 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 7-1-underlaget-visas-dar-signalen-tands-och-avgors: # Story 7.1: Underlaget visas där signalen tänds och avgörs Status: ready-for-dev <!-- Validering är frivillig. Kör vali

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 7.1: Underlaget visas där signalen tänds och avgörs

Status: ready-for-dev

<!-- Validering är frivillig. Kör validate-create-story för kvalitetskontroll före dev-story. -->

<!-- Kodbas: redovisning (kedjan cto). Epic 7 (Scopesignalen avgörs där underlaget finns), första berättelsen. Krav: FR-7 (underlaget, rytmen och eskaleringen), FR-26, FR-42 (eskaleringens utkast, i Gmails utkastmapp enligt Davids svar 2026-10-07) och NFR-6. Beror på: Story 1.9, 1.19, 2.6 och 3.1, alla done med byggjournal under docs/byggen. Story key: 7-1-underlaget-visas-dar-signalen-tands-och-avgors · Story ID: 7.1 · Skapad 2026-11-29 med BMAD create-story i autonomt läge (YOLO). Radnumren i Dev Notes är lästa i arbetskatalogen samma dag. -->

## Story

As a David,
I want se meningen, mejlet och datumet där jag tänder och avgör en signal, utan att skriva in id:n,
so that jag avgör gränsen på underlaget och inte på minnet.

**Krav:** FR-7, FR-26, FR-42 och NFR-6. Källan är epics.md, Story 7.1 (rad 3197–3238). PRD:ns lydelse står i prd.md: FR-7 rad 498–508, FR-26 rad 786–792, FR-41 rad 871–885 (avgörandet registreras enligt FR-41), FR-42 rad 887–897 och NFR-6 rad 979–983. Davids svar 2026-09-03 (rytmen) står i PRD:ns FR-7, och svaret 2026-10-07 på FR-42 («Lägger utkast i gmails utkastfolder») står i underlag/davids-svar.md rad 33–35 och gäller som beslut.

**Arkitekturens grund** (architecture.md): B-8 (rad 324–333: «Underlaget väljs ur signalens länkade referenser i vyn och matas aldrig in som rått id», och «valet bland länkade referenser, veckorytmen och eskaleringen kommer i Epic 7»), B-5 (rad 749–766: eskaleringsutkastet, `mailto:` som reserv på Läget, markören `[ref <kod>-E<löpnummer>]` och den slutna listan `beslut | eskalering | rapport` för `oppna_utkast[]`), B-15 (rad 348–360: referensens händelsedatum) och ADR-5 (rad 239: vyerna renderar ur egna tabeller).

**Läget i dag, i fyra meningar.**
- Signalsidan ber David skriva in underlaget som ett rått Message-ID eller event-uid i ett textfält (`server/src/http/view/routes.ts` rad 3250–3271), fast uppdragets mejl, kalenderposter och dokument redan står som referenser med händelsedatum och öppningsväg (Story 3.1).
- Avgörandet tar alltid signalens eget underlag; David kan inte välja ett annat (`server/src/services/uppdragSignal.ts` rad 343–427, Story 1.9 Beslutslogg punkt 10).
- Eskalering finns bara som en bock när signalen tänds. Den stämplar `eskalerad_nar` (0070) men förbereder inget meddelande, och en redan tänd signal kan inte eskaleras.
- Lägets kort «Tända scopesignaler» listar de öppna fraserna utan vecka, utan torsdagsmötet och utan eskaleringsväg (`kortSignaler`, routes.ts rad 4326–4357).

**Vad berättelsen gör.**
1. **Underlaget väljs bland uppdragets länkade referenser** (Task 1–3). En enda läsning med en enda regel för vilka referenser som får vara underlag. Tänd- och avgörformulären på Signaler visar dem som radioval med händelsedatum och öppningsväg, och åtgärderna tar referensens id. Textfälten för rått id tas bort ur formuläret.
2. **Eskaleringen får ett fryst utkast** (Task 4–6). Ny append-only tabell (FRYST HISTORIK), ny åtgärd `eskalera_scopesignal` och samma frysning när en signal tänds med `eskalera: true`. Utkastet når Hermes genom `oppna_utkast[]` med `utkast_typ = eskalering`.
3. **Läget samlar veckans signaler till torsdagsmötet och erbjuder direkt eskalering** (Task 7), med `mailto:`-reserven på signalen.
4. **Dokumentationen** (Task 8).

**Vad berättelsen inte gör:**
- ingen automatisk detektion och inga maskinella scopeförslag (FR-7 ÖPPET);
- ingen ändring under hermes: Hermes lägger eskaleringsutkastet i Gmail med den befintliga koden från Story 1.20, som inte läser `utkast_typ` (Dev Notes, «Hermes och Gmail»);
- ingen ändring i undantagsvyns scopeformulär, i `SvepIndataSchema` eller i konstanten `UNDERLAGSSORTER`;
- inget utfall för skickade eskaleringsutkast (Story 12.5–12.6);
- ingen ändring av PRD:n eller av arkitekturens beslut.

**Bygge och grind.** Byggkedjan bygger berättelsen i en kopia, en gren i redovisningens repo, och driftsätter först efter godkänd code-review. Varje uppgift och varje acceptanskriterium prövas i kopian med vitest-fall som utvecklaren kör där (Dev Notes, «Fallen» och «Ordningskontroll: fall → uppgift»). Kontrollerna i drift gör kedjan själv (Dev Notes, «Kedjan kontrollerar i drift»).

## Förkrav

Blocket räknar upp allt bygget kräver. Varje rad med läget `ändras` eller `läses` finns i arbetskatalogens kopia (kontrollerat med Glob, Grep och Read 2026-11-29), och varje rad med läget `ny` saknas där. Migrationens nummer är nästa lediga, uppmätt till 0102 (den högsta är `server/migrations/0101_rutinstatus.sql`).

```förkrav
fil: server/migrations/0102_eskaleringsutkast.sql ny
fil: server/src/lib/eskaleringsutkast.ts ny
fil: server/src/lib/signalvecka.ts ny
fil: server/test/uppdragsytan-signalunderlag.test.ts ny
fil: server/test/uppdragsytan-eskalering.test.ts ny
fil: server/src/services/uppdragReferens.ts ändras
fil: server/src/services/uppdragSignal.ts ändras
fil: server/src/services/uppdragSvep.ts ändras
fil: server/src/actions/registry.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/test/uppdragsytan-signaler.test.ts ändras
fil: server/test/uppdragsytan-referens.test.ts ändras
fil: server/test/uppdragsytan-ytorna-mobil.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/ARKITEKTUR.md ändras
fil: docs/STATUS.md ändras
fil: server/src/lib/utkast.ts läses
fil: server/src/lib/referens.ts läses
fil: server/src/lib/scopeavgorande.ts läses
fil: server/src/lib/validation.ts läses
fil: server/src/lib/errors.ts läses
fil: server/src/services/uppdragBeslut.ts läses
fil: server/src/services/accounting/numbering.ts läses
fil: server/src/services/uppdragLage.ts läses
fil: server/src/services/uppdragKontrakt.ts läses
fil: server/src/services/uppdragUndantag.ts läses
fil: server/src/services/uppdragOvrigt.ts läses
fil: server/src/services/auditService.ts läses
fil: server/src/actions/execute.ts läses
fil: server/src/http/middleware/errorHandler.ts läses
fil: server/src/http/view/html.ts läses
fil: server/src/http/view/undantagsvyn.ts läses
fil: server/src/db/tx.ts läses
fil: server/migrations/0064_avtal_och_avtalsdelar.sql läses
fil: server/migrations/0068_uppdragsytan.sql läses
fil: server/migrations/0070_eskaleringsstampel.sql läses
fil: server/migrations/0081_scopeavgorande.sql läses
fil: server/migrations/0084_utkast_markor.sql läses
fil: server/migrations/0093_referens.sql läses
fil: server/migrations/0098_registerkopia.sql läses
fil: server/migrations/0101_rutinstatus.sql läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/test/utkastRigg.ts läses
fil: server/test/undantagsvynRigg.ts läses
fil: server/test/ovrigtRigg.ts läses
fil: server/test/utskickHelper.ts läses
fil: server/test/uppdragsytan-utskick.test.ts läses
fil: server/test/uppdragsytan-ovrigt.test.ts läses
fil: server/test/uppdragsytan-scopeavgorande.test.ts läses
fil: server/test/uppdragsytan-scopelinje.test.ts läses
fil: server/test/uppdragsytan-tillagg.test.ts läses
fil: server/test/uppdragsytan-baselineorsak.test.ts läses
fil: server/test/uppdragsytan-lagets-delar.test.ts läses
fil: server/test/uppdragsytan-laget.test.ts läses
fil: server/test/uppdragsytan-tomlagesgrammatik.test.ts läses
fil: server/test/uppdragsytan-agandegrans-cache.test.ts läses
fil: server/test/uppdragsytan-registerkopia.test.ts läses
fil: server/test/uppdragsytan-ytorna.test.ts läses
fil: server/test/uppdragsytan-undantagsvyn.test.ts läses
fil: server/test/uppdragsytan-beslut.test.ts läses
fil: server/vitest.config.ts läses
fil: server/tsconfig.json läses
fil: server/tsconfig.test.json läses
fil: server/package.json läses
fil: package.json läses
fil: docs/project-context.md läses
fil: CLAUDE.md läses
fil: docs/byggen/prd-uppdragsytan-1-9-ett-scopeavgorande-blir-en-ny-rad-i-historiken.md läses
fil: docs/byggen/
```

## Utfall
Tester: 233 passed (233) · Granskning: GODKANT | Alla sex acceptanskriterier är implementerade, båda tidigare fynden är åtgärdade och inga nya belagda fynd kvarstår. · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
