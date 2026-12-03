# PRD-bygget uppdragsytan 10-6-ett-markt-tidsforslag-avgors-med-ett-klick — PRD uppdragsytan 10-6-ett-markt-tidsforslag-avgors-med-ett-klick: # Story 10.6: Ett märkt tidsförsla

Datum: 2026-12-03 16:01 · Branch: cto/prd-uppdragsytan-10-6-ett-markt-tidsforslag-avgors-med-ett-k-9422 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 10-6-ett-markt-tidsforslag-avgors-med-ett-klick: # Story 10.6: Ett märkt tidsförslag avgörs med ett klick Status: ready-for-dev <!-- Kodbas: redovisning (kedjan cto). Ep

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 10.6: Ett märkt tidsförslag avgörs med ett klick

Status: ready-for-dev

<!-- Kodbas: redovisning (kedjan cto). Epic 10, sjätte berättelsen. Krav: FR-44, NFR-4. Beror på: Story 10.3 (done). Story key: 10-6-ett-markt-tidsforslag-avgors-med-ett-klick · Story ID: 10.6 · Skapad 2026-12-03 med BMAD create-story i autonomt läge (YOLO); omskriven samma dag med correct-course (fallen i köns block, Beslutslogg 7). Radnumren är lästa i arbetskatalogens kopia 2026-12-03; epics.md mätte samma ställen 2026-10-21 på andra rader. -->

## Story

As a David,
I want ignorera ett tidsförslag som Hermes märkt som möjlig dubblett eller möjlig felroutning med ett enda klick, utan att skriva en orsak,
so that markeringen kostar mig ett klick per fall och aldrig blir en sortering.

**Krav:** FR-44 («Markeringen kostar David ett klick per fall», «en dubblett ignoreras med ett klick», «en felroutad post rättas där han ändå godkänner förslaget, genom att byta uppdrag eller ignorera») och NFR-4. Källan är epics.md, Story 10.6.

**Läget i dag.** Faktureras ej i förslagskön kräver en skriven orsak för varje förslag. POST-vägen skickar `adjustment_reason` bara när fältet är ifyllt (routes.ts rad 6673 och 6697–6706), och `updateTimeEntry` kastar `adjustment_reason_required` för `ignorerad` utan orsak (projects.ts rad 548–553). Hermes märker förslag med `uncertainty = 'hog'` och en text i `reasoning` som börjar med «Möjlig dubblett:» eller «Möjlig felroutning:» (projektregistrering.py rad 940–957, tid_forslag.py rad 695–712).

**Vad berättelsen gör:** en ny ren modul `server/src/lib/forslagsmarkering.ts` avgör om ett förslag är märkt. Vyns POST-väg fyller i en fast orsak för ett märkt förslag som ignoreras utan orsak. Orsaksfältets hjälptext säger att orsaken inte krävs för Faktureras ej på ett märkt förslag.

**Vad den inte gör:** ingen ändring i `updateTimeEntry`, `approveTimeEntries`, något schema i registret, någon migration, Hermes markeringstext (Story 10.3) eller docs/MCP_ACTIONS.md (ingen åtgärd ändras). Ingen ny knapp, rutt eller CSS-klass.

**Storleken.** Två uppgifter, sju nya fall (EK1–EK7) sist i köns befintliga `describe`-block i provfilen, en ny källfil, en ändrad källfil och en post i sessionsloggen.

**Bygge och grind.** Kedjan bygger i en kopia och driftsätter först efter godkänd code-review. Varje uppgift och varje kriterium prövas i kopian med vitest-fallen nedan.

## Förkrav

Raderna med `ändras` och `läses` finns i kopian (Glob och Read 2026-12-03). Den nya filen finns inte. Inget prov under hermes/prov nämner forslagsmarkering. Urvalet och baslinjen står i Dev Notes, «Baslinjen».

```förkrav
fil: server/src/lib/forslagsmarkering.ts ny
fil: server/src/http/view/routes.ts ändras
fil: server/test/tidsforslag.test.ts ändras
fil: docs/STATUS.md ändras
fil: server/src/services/projects.ts läses
fil: server/src/services/timeProposals.ts läses
fil: server/src/actions/registry.ts läses
fil: server/src/actions/execute.ts läses
fil: server/src/db/tx.ts läses
fil: server/src/lib/validation.ts läses
fil: server/src/lib/errors.ts läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: docs/project-context.md läses
fil: CLAUDE.md läses
prov: kontrollytan berörs GRÖN
prov: designsvep berörs GRÖN
prov: designparitet berörs GRÖN
prov: redovisning_fortroende_prov berörs GRÖN
prov: r5_soktjansten_fr6 berörs GRÖN
prov: hushallet_fr36 berörs GRÖN
prov: rollpassen_fr41 berörs GRÖN
prov: rollpassen_fr43 berörs GRÖN
prov: overlamningsregister_fr6 berörs GRÖN
prov: avkortad_overlamning berörs GRÖN
prov: sex_falt berörs GRÖN
prov: bakvag berörs GRÖN
kontrakt: uppdragsytan fil server/src/http/view/routes.ts prov designsvep
tjanst: 127.0.0.1:5433 vitest kör proven mot testdatabasen i Postgres
```

## Acceptance Criteria

Kriterierna är ordagranna ur epics.md (Story 10.6). Raderna *Mätbart* säger hur kriteriet prövas här, utan nya krav.

1. **Given** den rena, exporterade funktionen `arMarktForslag` i `server/src/lib/forslagsmarkering.ts` (ny) **When** den prövar en tidpost **Then** är posten märkt bara när den står i `forslag`, har `uncertainty = 'hog'` och dess `reasoning` innehåller någon av markeringarna i den slutna listan `Möjlig dubblett:` och `Möjlig felroutning:`, som Hermes skriver (projektregistrering.py: `dubblettext`, `analystext` och `felroutningstext`, Story 10.3; tid_forslag.py: `_dubblettext` för kalenderförslaget mot en härledd post) **And** ett förslag med `uncertainty = 'hog'` utan markeringstext, till exempel ett förslag på 0 minuter, är inte märkt.
   - *Mätbart:* EK7. *Mekanism:* en tillåtelselista, konstanten `FORSLAGSMARKERINGAR` med exakt två prefix, prövad med skiftlägeskänslig delsträngssökning.
2. **Given** förslagskön `/tid/forslag` och ett märkt förslag **When** David väljer Faktureras ej utan att skriva något i orsaksfältet **Then** läser POST-vägen `/c/:companyId/tid/forslag/rad` posten ur bolagets egna tabeller, och när `arMarktForslag` säger ja skickas den fasta orsaken ”Märkt möjlig dubblett eller felroutning — ignorerad med ett klick i förslagskön” till `approve_time_entries` **And** posten blir `ignorerad` i ett POST, med samma auditrad och samma kvittens som i dag **And** en orsak som David ändå skriver sparas i stället för den fasta **And** orsaksfältets hjälptext säger för ett märkt förslag att orsak inte krävs för Faktureras ej.
   - *Mätbart:* EK1, EK2 och EK4. Hjälptexten prövas i EK1 (märkt) och EK3 (omärkt).
3. **Given** ett omärkt förslag **When** David väljer Faktureras ej utan orsak **Then** blir utfallet som i dag: `adjustment_reason_required` och felraden på sidan, och ingenting skrivs.
   - *Mätbart:* EK3 och det befintliga fallet «ignorera ur kön kräver orsak» (tidsforslag.test.ts rad 818–831), oförändrat.
4. **Given** ett märkt förslag **When** David byter uppdrag i uppdragsvalet och väljer Godkänn **Then** flyttas och godkänns posten i samma POST utan skriven orsak, som i dag (`approve_time_entries` med `project_id`). Det provas som regression.
   - *Mätbart:* EK5.
5. **Given** `approve_time_entries` genom REST eller MCP, också med agenttoken **When** ett märkt förslag ignoreras utan `adjustment_reason` **Then** blir svaret 400 `adjustment_reason_required` som i dag. Den fasta orsaken fylls bara i av vyns POST-väg, där en inloggad människa har tryckt.
   - *Mätbart:* EK6. *Rättelse mot koden (Beslutslogg 2):* sedan Davids beslut 26/11 bär åtgärden `kravManniska` (registry.ts rad 1599–1606). Med agenttoken är svaret därför 403 `human_required` före varje prövning, och det är ”som i dag”. Med en människas token via REST är svaret 400 `adjustment_reason_required`. I båda fallen står posten kvar som `forslag` utan orsak.
   - *Mekanism:* en enda väg in. `MARKERAD_ORSAK` används i `server/src` bara i POST-handlern för `/tid/forslag/rad`. REST och MCP går genom `executeAction` och schemat, som inte ändras.
6. **Given** serverns regler för orsak **When** berättelsen är klar **Then** är `updateTimeEntry` och `approveTimeEntries` oförändrade, och den fasta orsaken är en vanlig skriven orsak som syns på posten i efterhand.
   - *Mätbart:* diffen rör inte projects.ts, timeProposals.ts eller registry.ts. EK1 och EK2 läser `adjustment_reason` på posten och `details.skal` på auditraden `time_entry.updated`.

## Tasks / Subtasks

Rött först: fallen skrivs och visas röda innan koden i samma uppgift. En uppgift lämnas först när dess fall och alla befintliga fall i filen är gröna. EK5 och EK6 är regressionsfall som är gröna redan före koden; de skrivs i Task 1 och ska stå gröna genom båda uppgifterna.

- [ ] **Task 1: Den rena modulen och regressionsfallen (AC: 1, 4, 5)**
  - [ ] 1.1 Rött: lägg EK7, EK5 och EK6 som nya `it` sist i köns block `describe('/tid/forslag — kön', …)` i `server/test/tidsforslag.test.ts`, efter fallet «kön grindar aldrig fakturan» (rad 874–893) och före blockets `});` (rad 894). Lägg importen from '../src/lib/forslagsmarkering.js' bland filens importer överst. Kör `npx
```

## Utfall
Tester: 242 passed | 1 skipped (243) · Granskning: GODKANT | Alla sex acceptanskriterier är implementerade och inga konkreta fel har identifierats i ändringen. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
