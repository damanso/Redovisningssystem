# PRD-bygget uppdragsytan 8-1-avslutet-laser-historiken-och-slutkopian-fardigstalls-anda — PRD uppdragsytan 8-1-avslutet-laser-historiken-och-slutkopian-fardigstalls-anda: # Story 8.1: Avslut

Datum: 2026-11-30 22:52 · Branch: cto/prd-uppdragsytan-8-1-avslutet-laser-historiken-och-slutkopia-9408 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 8-1-avslutet-laser-historiken-och-slutkopian-fardigstalls-anda: # Story 8.1: Avslutet låser historiken och slutkopian färdigställs ändå Status: ready-for-dev <!-- Berättelsen är valide

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 8.1: Avslutet låser historiken och slutkopian färdigställs ändå

Status: ready-for-dev

<!-- Berättelsen är validerad i ny kontext fem gånger (2026-11-29 två gånger och 2026-11-30 tre gånger). Rättelserna står i 8-1-avslutet-laser-historiken-och-slutkopian-fardigstalls-anda.validering.md bredvid filen. Den delades i correct-course 2026-11-30 efter bygge #9405 (tidstaket); förslaget står i sprint-change-proposal-8-1-avslutet-laser-historiken-och-slutkopian-fardigstalls-anda.md. -->

<!-- Kodbas: redovisning (kedjan cto). Epic 8 (Avslutet — historiken låses och slutkopian skrivs), första berättelsen. Krav: FR-8 (regeln, förprövningen och vyn där David ser registret) och NFR-3. Beror på: Story 1.9 (redovisning, done med byggjournal under docs/byggen); epics.md namnger också 3.3 och 3.4, som är done och vars kod den här delen inte anropar. Story key: 8-1-avslutet-laser-historiken-och-slutkopian-fardigstalls-anda · Story ID: 8.1 · Skapad 2026-11-29 med BMAD create-story i autonomt läge (YOLO), delad med correct-course 2026-11-30. Radnumren i Dev Notes är lästa i arbetskatalogen 2026-11-29, och de för `server/src/actions/registry.ts`, `server/src/http/view/routes.ts`, P16 och dokumenten är lästa om 2026-11-30. -->

## Story

As a David,
I want avsluta ett uppdrag där jag ser registret och få hela historiken låst men läsbar,
so that uppdraget inte kräver efterarbete och inget kan ändras i efterhand.

**Krav:** FR-8 (regeln på ett ställe, förprövningen och vyn där David ser registret) och NFR-3. Källan är epics.md, Story 8.1 (rad 3246–3295) med stycket «Omfång» direkt efter kriterierna. PRD:ns lydelse står i prd.md: FR-8 rad 510–518 (med `ÖPPET:` om avslut med öppna leverabler), NFR-3 rad 947–951 och Resa 5 rad 393–399. Davids svar 2026-10-07 på FR-8 («Ja, dess a skabhå att stönga, uppdrag ändras med tidens gång», underlag/davids-svar.md rad 13–15) gäller som beslut och byggs i Story 8.2. Frågan David svarade på sa uttryckligen «Till dess spärras sådant avslut», och det är spärren den här berättelsen bygger.

**Omfång (correct-course 2026-11-30, efter bygge #9405).** Berättelsen rymdes inte i ett bygge: #9405 föll på kedjans tidstak (5 400 s), och ingenting är driftsatt. Den är delad i tre i samma epos. Här byggs regeln, förprövningen när förslaget läggs, verkställighetens prövning, undantagsvyns post `avslut` med registret och avslutsblocket på Leveranserna (kriterium 1 och 3). Story 8.3 bygger triggern på `uppdrag_anteckning`, anteckningens spärr i tjänsten och kolumnkommentaren på `avslutat_med_oppna` i en migration (kriterium 4 och 8). Story 8.4 bygger slutkopian i avslutets transaktion, triggerns snäva undantag och svepets arbetslista och kvittens för stängda uppdrag (kriterium 2, 5, 6 och 7). Rubriken och nyckeln står kvar. Bygget börjar från main, och grenen från bygge #9405 är inget underlag.

**Arkitekturens grund** (architecture.md): B-17 (rad 614–624: regeln i `server/src/lib/avslutsregel.ts`, 409 `avslutsregel_obeslutad` tills Story 8.2, ingen avslutsknapp som bara kan ge 409), B-3 (rad 461–503: postslaget `avslut`, ingen knapp som bara kan ge 409, undantagsvyn är platsen där David avgör) och beslutet 2026-10-13 (rad 1432: deklarativa fält i `ActionDef` och en kontroll i `executeAction` före kön, en köpost som inte går att beskriva får inga knappar som bara kan ge fel).

**Läget i dag, i fyra meningar.**
- `avsluta_uppdrag` (sensitive, tvafas) tillåter avslut med öppna leverabler och fryser `contracts.avslutat_med_oppna` med de öppna koderna (`server/src/services/uppdragAvslut.ts` rad 62–132). Det är Claudes gamla förslag, inte en beslutad regel (PRD FR-8 `ÖPPET:`, architecture.md B-17 «Finns»).
- Förslaget köas utan prövning: en `sensitive` åtgärd går till kön utan att handlern körs (`server/src/actions/execute.ts` rad 91 och 123–150).
- Ingen vy har en avslutsknapp; förslaget kan bara läggas genom REST eller MCP.
- Undantagsvyns post `avslut` visar bara de öppna koderna i en textrad (`beskrivAvslut`, `server/src/services/uppdragUndantag.ts` rad 457–468) och har Ja också när verkställigheten inte kan genomföras.

**Vad berättelsen gör.**
1. **Regeln på ett ställe** (Task 1–2): ren funktion `avslutsregel` i `server/src/lib/avslutsregel.ts`, prövad när förslaget läggs (ett nytt deklarativt fält i `ActionDef`, före kön) och igen i verkställigheten. 409 `avslutsregel_obeslutad` tills Story 8.2.
2. **Vyerna** (Task 3): avslutsblocket på Leveranserna, där David ser registret, och registret per leverabel på undantagsvyns post `avslut`.
3. **Dokumentationen** (Task 4).

**Vad berättelsen inte gör:**
- ingen slutkopia vid avslutet, inget undantag i triggern och ingen ändring av svepet, kvittensen eller beslutsradens handling (Story 8.4);
- ingen migration, ingen trigger på `uppdrag_anteckning`, ingen spärr i anteckningstjänsten och ingen kolumnkommentar (Story 8.3);
- inget avslut med öppna leverabler och ingen ifyllnad av `avslutat_med_oppna` med koder (Story 8.2);
- ingen ändring av `set_project_status`, som fortfarande stänger och öppnar ett projekt direkt utan regel och utan slutkopia (fråga till David sist i dokumentet);
- ingen ändring under hermes;
- ingen ny vyrutt (navigationskontraktet rörs inte), ingen ny tabell, inget nytt paket och ingen ny åtgärd;
- ingen spärr mot ett andra väntande avslutsförslag för samma uppdrag (dagens beteende står kvar, Beslutslogg 14);
- ingen ändring av PRD:n eller av arkitekturens beslut.

**Storleken.** Berättelsen är skuren för ett bygge. Den har fyra uppgifter efter ingången, 23 nya fall i en enda ny provfil, två nya filer, sex ändrade källfiler, tolv ändrade provfiler, tre dokument och ingen migration. Den odelade berättelsen hade sju uppgifter, 43 nya fall i två nya provfiler, en migration och 29 filer som skapades eller ändrades, och bygge #9405 föll på tidstaket. En uppgift, ett fall eller en fil utöver dem som står här hör inte till berättelsen; det som flyttats står under «Utanför bygget».

**Bygge och grind.** Byggkedjan bygger berättelsen i en kopia, en gren i redovisningens repo, och driftsätter först efter godkänd code-review. Varje uppgift och varje acceptanskriterium prövas i kopian med vitest-fall som utvecklaren kör där (Dev Notes, «Fallen» och «Ordningskontroll: fall → uppgift»). Kontrollerna i drift gör kedjan själv (Dev Notes, «Kedjan kontrollerar i drift»).

## Förkrav

Blocket räknar upp allt bygget kräver. Varje rad med läget `ändras` eller `läses` finns i arbetskatalogens kopia (kontrollerat med Glob, Grep och Read 2026-11-29 och 2026-11-30), och varje rad med läget `ny` saknas där. Berättelsen har ingen migration. Den högsta migrationen på main 2026-11-30 är `server/migrations/0103_crm_contract_roles.sql` (crm 9.1), och ingången prövar med den att kopian är färsk.

```förkrav
fil: server/src/lib/avslutsregel.ts ny
fil: server/test/uppdragsytan-avslutsregel.test.ts ny
fil: server/src/services/uppdragAvslut.ts ändras
fil: server/src/services/uppdragUndantag.ts ändras
fil: server/src/actions/execute.ts ändras
fil: server/src/actions/registry.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/src/http/view/undantagsvyn.ts ändras
fil: server/test/uppdragsytan-avslut.test.ts ändras
fil: server/test/uppdragsytan-statusbyte.test.ts ändras
fil: server/test/uppdragsytan-mandat.test.ts ändras
fil: server/test/uppdragsytan-beslut.test.ts ändras
fil: server/test/undantagsvynRigg.ts ändras
fil: server/test/undantagsvynHelper.ts ändras
fil: server/test/uppdragsytan-undantag.test.ts ändras
fil: server/test/uppdragsytan-undantagsvyn.test.ts ändras
fil: server/test/uppdragsytan-menyn.test.ts ändras
fil: server/test/uppdragsytan-laget.test.ts ändras
fil: server/test/uppdragsytan-agandegrans-cache.test.ts ändras
fil: server/test/vy-kansliga-knappar.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/ARKITEKTUR.md ändras
fil: docs/STATUS.md ändras
fil: server/src/services/uppdragBeslut.ts läses
fil: server/src/services/uppdragReferens.ts läses
fil: server/src/services/uppdragSvep.t
```

## Utfall
Tester: 239 passed | 1 skipped (240) · Granskning: GODKANT | Båda tidigare HIGH-fynden är åtgärdade; inga kvarstående fel har identifierats inom berättelsens avgränsade omfång. · Byggforsok: 3

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **gpt-6.1-sol** (RESERVVAG - forstahandsvalet hade natt sitt tak)
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade gpt-6.1-sols arbete.

effort: ingen Claude-start i den här körningen
Allt pa Davids abonnemang - inga API-tokens.
