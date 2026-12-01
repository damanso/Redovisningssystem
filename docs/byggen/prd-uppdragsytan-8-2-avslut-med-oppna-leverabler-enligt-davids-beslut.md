# PRD-bygget uppdragsytan 8-2-avslut-med-oppna-leverabler-enligt-davids-beslut — PRD uppdragsytan 8-2-avslut-med-oppna-leverabler-enligt-davids-beslut: # Story 8.2: Avslut med öppna

Datum: 2026-12-01 03:05 · Branch: cto/prd-uppdragsytan-8-2-avslut-med-oppna-leverabler-enligt-davi-9409 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 8-2-avslut-med-oppna-leverabler-enligt-davids-beslut: # Story 8.2: Avslut med öppna leverabler enligt Davids beslut Status: ready-for-dev <!-- Kodbas: redovisning (kedjan cto

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 8.2: Avslut med öppna leverabler enligt Davids beslut

Status: ready-for-dev

<!-- Kodbas: redovisning (kedjan cto). Epic 8 (Avslutet — historiken låses och slutkopian skrivs), andra berättelsen. Krav: FR-8 (avslutsvillkoret enligt Davids svar 2026-10-07). Beror på: Story 8.1 (done, granskad 2026-11-30 med utfallet Approve). Story key: 8-2-avslut-med-oppna-leverabler-enligt-davids-beslut · Story ID: 8.2 · Skapad 2026-12-01 med BMAD create-story i autonomt läge (YOLO). Radnumren i Dev Notes är lästa i arbetskatalogens kopia 2026-12-01, efter att 8.1 mergats. -->

## Story

As a David,
I want att avslutet följer det jag beslutat om öppna leverabler,
so that registret varken låses på kundens handling eller stängs i strid med min regel.

**Krav:** FR-8 (avslutsvillkoret enligt Davids svar 2026-10-07). Källan är epics.md, Story 8.2 (rad 3307–3326). PRD:ns FR-8 (prd.md rad 510–518) har avslutsvillkoret som `ÖPPET:`. Frågan till David löd: «Ska ett uppdrag få avslutas med leverabler som inte står i `godkand` (och då märkas `avslutat_med_oppna`)? Story 8.2 väntar. Till dess spärras sådant avslut.» Hans svar, ordagrant: «Ja, dess a skabhå att stönga, uppdrag ändras med tidens gång» (underlag/davids-svar.md rad 13–15, 2026-10-07 15:36). Svaret gäller som beslut bredvid den frysta PRD:n, som inte ändras. Arkitekturen säger samma sak: architecture.md B-17 rad 620 och 622 («Story 8.2 ändrar funktionen så att avslutet tillåts», och `avslutat_med_oppna` «fryses med de öppna leverablerna vid varje sådant avslut»).

**Läget i dag, i fyra punkter** (8.1 är byggd och mergad):
- Regeln `avslutsregel` i `server/src/lib/avslutsregel.ts` (13 rader) fäller varje register där någon leverabel inte står i `godkand`, med felkoden i konstanten `AVSLUTSREGEL_FELKOD`.
- `server/src/services/uppdragAvslut.ts` ger 409 med regelns felkod på två ställen: förprövningen före kön (`provaAvslutsforslag`, rad 57–65) och verkställigheten efter låsen (`avslutaUppdrag`, rad 122–124). Meddelandet byggs av `avslutsmeddelande` (rad 51–54).
- Leveransernas avslutsblock (`avslutsblock` i `server/src/http/view/routes.ts`, rad 5366–5390) visar de öppna leverablerna utan knapp. Undantagsvyns post `avslut` (`server/src/services/uppdragUndantag.ts` rad 864–874) har bara Nej, med texten att avslut med öppna leverabler «inte är infört än».
- Frysningen finns redan. `avslutaUppdrag` skriver per avtal `avslutat_med_oppna` med avtalets koder ur regelns `oppna` och en auditrad (rad 126–155). Förstasidan visar listan för ett stängt uppdrag i panelen «Öppet vid avslutet» (`lasAvslutslista` och `avslutspanel`, routes.ts rad 1772–1796). Med dagens regel är listan alltid tom.

**Vad berättelsen gör.**
1. **Regeln släpper avslutet** (Task 1). `avslutsregel` returnerar alltid `tillatet: true` med samma `oppna` som i dag, och felkoden försvinner ur regeln. Avslutstjänsten tappar sina två 409-grenar och spärrmeddelandet, och åtgärdens titel slutar lova godkända leverabler. Frysningen och förstasidans panel finns redan och prövas nu med öppna leverabler. Leveransernas prov (d) mäter sedan avslutsblockets formulär för sig, eftersom blocket får «Föreslå avslut» också bredvid öppna leverabler.
2. **Vyerna säger det som gäller** (Task 2). Avslutsblocket på Leveranserna listar de öppna leverablerna och har knappen «Föreslå avslut». Undantagsvyns post tappar spärrtexten. Posten har redan Ja och Nej när regeln släpper, och de öppna leverablerna står i förslaget och i fältet Registret.
3. **Dokumentationen** (Task 3).

**Vad berättelsen inte gör:**
- ingen ny regel, ingen ny tabell, ingen migration, ingen ny åtgärd, inget nytt fält i `ActionDef` och ingen ny vyrutt;
- ingen ändring av låsordningen i `avslutaUppdrag`, av förprövningen `provaForslag` i `server/src/actions/execute.ts` eller av `lasAvslutsunderlag`;
- ingen slutkopia vid avslutet, inget undantag i triggern och ingen ändring av svepet (Story 8.4);
- ingen trigger på `uppdrag_anteckning` och ingen kolumnkommentar på `avslutat_med_oppna` (Story 8.3);
- ingen ändring av `set_project_status` (frågan från Story 8.1 står öppen, se «Frågor till David»);
- ingen ändring under hermes och ingen ändring av PRD:n eller av arkitekturens beslut.

**Storleken.** Tre uppgifter efter ingången och 14 nya fall (OR a–d, OA a–g, OV a–b och OD a) i den befintliga provfilen `server/test/uppdragsytan-avslutsregel.test.ts`. Tolv fall från 8.1 tas bort ur samma fil, eftersom deras kärna är spärren som Davids beslut tar bort (Dev Notes, «Fall som tas bort»). Två befintliga fall i `server/test/uppdragsytan-leveranserna.test.ts` mäter sedan avslutsblocket för sig (Dev Notes, «Befintliga prov som ändras»). Fem källfiler, tre provfiler och tre dokument ändras. Inga nya filer och ingen migration.

**Bygge och grind.** Byggkedjan bygger berättelsen i en kopia, en gren i redovisningens repo, och driftsätter först efter godkänd code-review. Varje uppgift och varje acceptanskriterium prövas i kopian med vitest-fall som utvecklaren kör där (Dev Notes, «Fallen» och «Ordningskontroll: fall → uppgift»). Kontrollerna i drift gör kedjan själv (Dev Notes, «Kedjan kontrollerar i drift»).

## Förkrav

Blocket räknar upp allt bygget kräver. Varje rad med läget `ändras` eller `läses` finns i arbetskatalogens kopia. Det kontrollerades med Glob, Grep och Read 2026-12-01. Berättelsen skapar ingen fil och har ingen migration. Den högsta migrationen på main 2026-12-01 är `server/migrations/0103_crm_contract_roles.sql`, och ingången prövar med den att kopian är färsk.

```förkrav
fil: server/src/lib/avslutsregel.ts ändras
fil: server/src/services/uppdragAvslut.ts ändras
fil: server/src/actions/registry.ts ändras
fil: server/src/services/uppdragUndantag.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/test/uppdragsytan-avslutsregel.test.ts ändras
fil: server/test/uppdragsytan-avslut.test.ts ändras
fil: server/test/uppdragsytan-leveranserna.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/ARKITEKTUR.md ändras
fil: docs/STATUS.md ändras
fil: server/src/actions/execute.ts läses
fil: server/src/http/view/undantagsvyn.ts läses
fil: server/src/services/uppdragBeslut.ts läses
fil: server/src/services/uppdragStatus.ts läses
fil: server/src/services/uppdragImport.ts läses
fil: server/src/services/approvals.ts läses
fil: server/src/services/projects.ts läses
fil: server/src/lib/bedomningsbegaran.ts läses
fil: server/src/db/tx.ts läses
fil: server/migrations/0068_uppdragsytan.sql läses
fil: server/migrations/0103_crm_contract_roles.sql läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/test/uppdragImportHelper.ts läses
fil: server/test/fixtures/leveranskontrakt-nvr-001.ts läses
fil: server/test/undantagsvynHelper.ts läses
fil: server/test/undantagsvynRigg.ts läses
fil: server/test/uppdragsytan-undantag.test.ts läses
fil: server/test/uppdragsytan-undantagsvyn.test.ts läses
fil: server/test/uppdragsytan-undantagsvyn-mobil.test.ts läses
fil: server/test/uppdragsytan-agandegrans-cache.test.ts läses
fil: server/test/uppdragsytan-mandat.test.ts läses
fil: server/test/uppdragsytan-beslut.test.ts läses
fil: server/test/uppdragsytan-lasvarde.test.ts läses
fil: server/test/uppdragsytan-kontraktsluckor.test.ts läses
fil: server/test/uppdragsytan-ytorna-mobil.test.ts läses
fil: server/test/uppdragsytan-registerkopia.test.ts läses
fil: server/test/uppdragsytan-prognosplats.test.ts läses
fil: server/test/uppdragsytan-tomlagesgrammatik.test.ts läses
fil: server/test/forslagskort-klartext.test.ts läses
fil: server/test/vy-kansliga-knappar.test.ts läses
fil: server/vitest.config.ts läses
fil: server/tsconfig.json läses
fil: server/tsconfig.test.json läses
fil: server/package.json läses
fil: package.json läses
fil: docs/project-context.md läses
fil: CLAUDE.md läses
fil: docs/byggen/prd-uppdragsytan-8-1-avslutet-laser-historiken-och-slutkopian-fardigstalls-anda.md läses
prov: flerbolag berörs GRÖN
prov: uppdragsta
```

## Utfall
Tester: 239 passed | 1 skipped (240) · Granskning: GODKANT | Båda acceptanskriterierna är implementerade och inga konkreta fel har identifierats i ändringen. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
