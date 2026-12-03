# PRD-bygget uppdragsytan 8-3-avslutet-laser-hela-historiken-ocksa-anteckningarna — PRD uppdragsytan 8-3-avslutet-laser-hela-historiken-ocksa-anteckningarna: # Story 8.3: Avslutet låse

Datum: 2026-12-03 07:19 · Branch: cto/prd-uppdragsytan-8-3-avslutet-laser-hela-historiken-ocksa-an-9419 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 8-3-avslutet-laser-hela-historiken-ocksa-anteckningarna: # Story 8.3: Avslutet låser hela historiken, också anteckningarna Status: ready-for-dev <!-- Kodbas: redovisning (kedjan

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 8.3: Avslutet låser hela historiken, också anteckningarna

Status: ready-for-dev

<!-- Kodbas: redovisning (kedjan cto). Epic 8 (Avslutet — historiken låses och slutkopian skrivs), tredje berättelsen. Krav: FR-8 (skrivskyddet efter avslutet), FR-17 (bedömningarna i det skrivskyddade materialet), NFR-3. Beror på: Story 8.1 (done), och bygger på 8.2:s kod (done, prövas i Task 0.2). Story key: 8-3-avslutet-laser-hela-historiken-ocksa-anteckningarna · Story ID: 8.3 · Skapad 2026-12-01 med BMAD create-story i autonomt läge (YOLO). Radnumren i Dev Notes är lästa i arbetskatalogens kopia 2026-12-01, efter att 8.1 och 8.2 mergats, och omlästa vid valideringen 2026-12-03 (MCP_ACTIONS hade flyttat sig, och ett radnummer i uppdragTomhet.ts var rättat). Omskriven vid correct-course 2026-12-03 (fjärde varvet): kolumnens frysning är en trigger, inte en källskanning, och körregeln följer husreglerna. -->

## Story

As a David,
I want att ett avslutat uppdrag inte tar emot någon skrivning, inte heller en anteckning,
so that inget kan ändras i efterhand och hela historiken ändå går att läsa.

**Krav:** FR-8 (prd.md rad 510: «Vid avslut blir hela historiken — baselineversioner, bedömningar, signaler och leverabler — läsbar men skrivskyddad»), FR-17 (prd.md rad 650: en satt bedömning ändras aldrig i efterhand) och NFR-3 (prd.md rad 947: tekniska fel blir aldrig frågor till David). Källan är epics.md, Story 8.3 (rad 3328–3357). Berättelsen lades till vid correct-course 2026-11-30, när Story 8.1 delades efter bygge #9405. Kriterierna om triggern och kolumnen flyttades då hit ur 8.1 med oförändrad lydelse. Underlaget är bilaga A i sprint-change-proposal-8-1-avslutet-laser-historiken-och-slutkopian-fardigstalls-anda.md (rad 269–336), här omläst mot koden på main 2026-12-01. Arkitekturen säger samma sak: architecture.md rad 390 («Triggern gäller även `uppdrag_anteckning`, som i dag saknar den (mätt 2026-10-06), så att en anteckning inte kan skrivas på ett avslutat uppdrag (FR-8)») och B-1 «Avslutstriggern» (rad 309), som undantar `uppdrag_beslut`.

**Läget i dag, i fem punkter:**
- Den gemensamma triggerfunktionen `vagrar_skrivning_pa_avslutat()` finns sedan 0068. Den sitter på `contract_parts`, `receipts`, `time_entries` och tolv av modulens sexton `uppdrag_*`-tabeller.
- För tabellerna med `contract_id` läser funktionen vid UPDATE bara den nya raden (0068 rad 360 och 374). En UPDATE som flyttar en rad från ett avslutat uppdrag till ett öppet, till exempel `UPDATE uppdrag_leverabel SET contract_id = <öppet avtal>`, går därför igenom och tar bort raden ur den frysta historiken. Rollen `app` har UPDATE på `uppdrag_leverabel`, `uppdrag_scopelinje`, `uppdrag_scopesignal`, `uppdrag_referens` och `uppdrag_svepvarde` (0068 rad 484–486). För `receipts` och `time_entries` prövar funktionen redan både den gamla och den nya kopplingen, med skälet i 0068 rad 348–352. Granskaren fann luckan i bygget 2026-12-01 (Dev Notes, «Correct-course 2026-12-01, andra varvet»).
- `uppdrag_anteckning` (migration 0073) har ingen sådan trigger. En anteckning går i dag att skriva på ett avslutat uppdrag, både genom åtgärden `skriv_uppdragsanteckning` och direkt i tabellen. Utöver `uppdrag_beslut`, som också bär `contract_id` (0080 rad 26, nullbar) men saknar triggern med flit enligt B-1, är den den enda `uppdrag_*`-tabellen med `contract_id` utan triggern. Ompekningen i punkten ovan är den andra luckan, och den gäller varje tabell som kör funktionen.
- `skrivUppdragsanteckning` i `server/src/services/uppdragAnteckning.ts` prövar inte projektets status. Lägets anteckningsformulär (`ovrigtpanelen` i `server/src/http/view/routes.ts`) ritas också för ett stängt uppdrag. Efter triggern hade dess knapp bara kunnat ge 409, och det förbjuder project-context rad 75.
- `contracts.avslutat_med_oppna` (`text[]`, nullbar) saknar kolumnkommentar. Story 8.2 fyller den sedan 2026-12-01 med de öppna leverablerna. Ingen trigger skyddar kolumnen. Rollen `app` har UPDATE på `contracts` (0064 rad 157), så `UPDATE contracts SET avslutat_med_oppna = …` går igenom också på ett avslutat uppdrag. Avtalets rytm och parter har var sin trigger för just det (0095 och 0097), men listan saknar en.

**Vad berättelsen gör:**
1. **Migrationen** (Task 1). En ny migration med nästa lediga nummer, `server/migrations/<NNNN>_avslut.sql`, ersätter `vagrar_skrivning_pa_avslutat()` med 0068:s kropp och en ändring: för tabellerna med `contract_id` prövas vid UPDATE både den gamla och den nya kopplingen, som för `receipts` och `time_entries` redan i dag. Den lägger triggern `uppdrag_anteckning_vagrar_avslutat` på `uppdrag_anteckning` och ger `contracts.avslutat_med_oppna` en kolumnkommentar som börjar med «FRYST HISTORIK.». Den lägger också triggern `contracts_avslutslista_vagrar_avslutat` på kolumnen, i samma form som rytmens och parternas triggrar, så att listan inte kan skrivas om på ett avslutat uppdrag. Därefter har varje `uppdrag_*`-tabell triggern utom exakt tre: `uppdrag_beslut`, som bär `contract_id` men undantas med flit enligt B-1, och `uppdrag_dokument` och `uppdrag_dokumentrot`, som saknar `contract_id`. En rad kan varken skrivas, raderas, föras in i eller flyttas ut ur ett avslutat uppdrag.
2. **Anteckningens spärr i tjänsten och på Läget** (Task 2). `skrivUppdragsanteckning` prövar projektets status före INSERT och svarar 409 `uppdrag_avslutat` med ett begripligt besked. Triggern är spärren bakom, för varje väg in. Panelen Övrigt på Läget ritar inget anteckningsformulär på ett uppdrag som inte är aktivt, utan beskedet i dess ställe. Det är samma regel som eskaleringsknappen på Läget redan följer (project-context rad 75: ingen knapp som bara kan ge 409).
3. **Dokumentationen** (Task 3).

**Vad berättelsen inte gör:**
- lägger inget undantag i triggerfunktionen `vagrar_skrivning_pa_avslutat()` (Story 8.4). Funktionen ändras bara i grenen för tabellerna med `contract_id`, så att UPDATE prövar den gamla kopplingen också. Felmeddelandet, grenen för `receipts` och `time_entries` och allt annat i kroppen står kvar ordagrant;
- ingen slutkopia i avslutet och ingen ändring av svepet eller av registerkopians kö (Story 8.4);
- ingen ändring av regeln, av `avslutaUppdrag` eller av förprövningen, och i vyerna inget utöver panelen Övrigt på Läget (Story 8.1–8.2);
- ingen ny tabell, kolumn, policy eller rättighet och ingen ny åtgärd eller vyrutt. Tabellkommentaren på `uppdrag_anteckning` står kvar ordagrant. De enda nya triggrarna är de två ovan, och den enda nya funktionen är kolumntriggerns;
- ingen ändring av `set_project_status` (frågan från Story 8.1 står öppen, se «Frågor till David»);
- ingen ändring under hermes och ingen ändring av PRD:n eller av arkitekturens beslut.

**Storleken.** Tre uppgifter efter ingången och åtta nya fall (TR a, TR b, TR c, TR d, TR e, TR h, TR i och DK a) i en ny provfil, `server/test/uppdragsytan-avslutslaset.test.ts`. En ny migration, två ändrade källfiler (tjänsten och en funktion i routes.ts) och tre dokument. I ett befintligt prov byter två rader plats (Task 1.3), och inget annat befintligt prov ändras.

**Bygge och grind.** Byggkedjan bygger berättelsen i en kopia, en gren i redovisningens repo, och driftsätter först efter godkänd code-review. Varje uppgift och varje acceptanskriterium prövas i kopian med vitest-fall som utvecklaren kör där (Dev Notes, «Fallen» och «Ordningskontroll: fall → uppgift»). Kontrollerna i drift gör kedjan själv (Dev Notes, «Kedjan kontrollerar i drift»).

## Förkrav

Blocket räknar upp allt bygget kräver. Varje rad med läget `ändras` eller `läses` finns i arbetskatalogens kopia, kontrollerat med Glob, Grep och Read 2026-12-01 (raden för `server/test/uppdragsytan-avslut.test.ts` blev `ändras` vid correct-course 2026-12-03, Task 1.3; filen finns, och inget prov under hermes/prov nämner den, Grep 2026-12-03; raden för 0069 lades till vid valideringen 2026-12-03, eftersom «Läget i dag» nu räknar upp avtalets alla triggrar, och filen finns). De två raderna med läget `ny` fi
```

## Utfall
Tester: 241 passed | 1 skipped (242) · Granskning: GODKANT | Båda acceptanskriterierna och de kryssade uppgifterna är implementerade inom berättelsens avgränsning; inga konkreta fynd kvarstår. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **gpt-6.1-sol** (RESERVVAG - forstahandsvalet hade natt sitt tak)
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5 och gpt-6.1-sols arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
