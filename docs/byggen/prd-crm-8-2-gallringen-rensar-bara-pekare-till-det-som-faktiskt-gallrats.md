# PRD-bygget crm 8-2-gallringen-rensar-bara-pekare-till-det-som-faktiskt-gallrats — PRD crm 8-2-gallringen-rensar-bara-pekare-till-det-som-faktiskt-gallrats: # Story 8.2: Gallringen re

Datum: 2026-11-30 02:53 · Branch: cto/prd-crm-8-2-gallringen-rensar-bara-pekare-till-det-som-fakti-9399 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 8-2-gallringen-rensar-bara-pekare-till-det-som-faktiskt-gallrats: # Story 8.2: Gallringen rensar bara pekare till det som faktiskt gallrats Status: ready-for-dev <!-- Note: Validation is

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 8.2: Gallringen rensar bara pekare till det som faktiskt gallrats

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

## Story

Som David,
vill jag att gallringen bara tar bort källpekare till händelser som faktiskt raderats, och jämför källor på både system och nyckel,
så att ingen pekare överlever sin gallring och ingen pekare till en kvarvarande källa försvinner.

Kodbas: redovisning (kedjan cto) · Täcker: FR-34 (källidentiteten är källsystem plus källnyckel; klassificeringen står kvar) · Beror på: 8.1 (done; provfilen och gallringens väg genom vyn och Att göra finns) · Arkitektur: A-3 «Gallringens bindning och källidentitet», andra punkten: raderingarna görs med `DELETE … RETURNING source_system, source_ref`, och pekarna i `crm.field_provenance` nollställs bara för par `(source_system, source_ref)` som faktiskt gallrats och som ingen kvarvarande kontaktpunkt eller löfte bär; jämförelsen på enbart `source_ref` ersätts, och klassificeringen står kvar. Arkitekturens anti-mönster: «`i.source_ref = fp.source_ref` utan `source_system` (FR-34)». Kodgranskningen (FR-34, DELVIS): «Jämför provenienskällor på både `source_system` och `source_ref`. Begränsa också nollställningen till faktiskt gallrade källor; dagens fråga omfattar alla pekare utan motsvarande kvarvarande händelse.»

## Förkrav

Bygget ändrar en enda funktion i produktionskoden, `purgeCrmData` i CRM-tjänsten (två DELETE-satser får `RETURNING`, och pekarrensningens UPDATE byter villkor), lägger en ny provgrupp i 8.1:s provfil, ett avsnitt i `docs/MCP_ACTIONS.md` och en sessionsrad i `docs/STATUS.md`. Ingen migration, ingen ny åtgärd, inget ändrat schema, inget ändrat svar (fältet `source_refs_cleared` finns redan i svaret och i auditraden), ingen ändring i vyn eller i Att göra-kortet. Bygget kräver ingen förmåga utöver kedjans: inget kommando, inget nät, inget nytt beroende och ingen ny tjänst. Sökvägarna är relativa kedjans bas (repots katalog /opt/redovisning).

```förkrav
fil: server/src/services/crmRelations.ts ändras
fil: server/test/crm-retention-binding.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/src/services/crmIngest.ts läses
fil: server/src/services/crmProvenance.ts läses
fil: server/src/services/approvalSummary.ts läses
fil: server/src/http/view/routes.ts läses
fil: server/src/services/timeProposals.ts läses
fil: server/src/actions/registry.ts läses
fil: server/src/actions/execute.ts läses
fil: server/src/db/tx.ts läses
fil: server/migrations/0052_crm_schema.sql läses
fil: server/migrations/0057_crm_provenance.sql läses
fil: server/migrations/0090_crm_event_provenance.sql läses
fil: server/test/crm-review-fixes.test.ts läses
fil: server/test/crm-retention-ui.test.ts läses
fil: server/test/crm-schema.test.ts läses
fil: server/test/tidsforslag.test.ts läses
fil: server/test/crm-sandvag.test.ts läses
fil: server/test/vy-kansliga-knappar.test.ts läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/vitest.config.ts läses
fil: server/tsconfig.test.json läses
fil: docs/crm/API_KONTRAKT.md läses
fil: docs/project-context.md läses
fil: CLAUDE.md läses
tjanst: 127.0.0.1:5433 vitest kör provfilerna mot den stående testdatabasen
```

- **Tjänsten** är testdatabasen som kedjan cto kör hela sviten mot. Underlaget om kedjans förmågor säger att proven får nå just den adressen. Når utvecklarens sandlåda den inte är det aldrig ett HALT-skäl (Tasks, «Körningarna»).
- **Inga kommandon.** Kedjan cto ger byggaren verktygen Read, Glob, Grep, Write, Edit och TodoWrite, i den ena konfigurationen också `npm run typecheck` och `npm test`. Kedjan kör själv `npm ci`, typkontrollen (båda tsconfig-filerna), bygget och hela testsviten efter din sista ändring.
- **Inga beroenderader.** Provgruppen använder vitest, supertest och pg, som server-arbetsytan redan har. Förkontrollens K5 läser rotmanifestet, som bara har `workspaces`, så en beroenderad hade blivit RÖD utan att skydda något. Bygget lägger inget paket.
- **Inga prov-rader, och baslinjen.** Provvaktens statefil (provvakt.json i Hermes state-katalog) gick att läsa; senaste bokförda körningen är 2026-11-29 (körningen c3759329764f, 06.30–06.43). Byggslingans urval är proven direkt under prov/ vars källtext nämner en ändrad modul som helt ord. `crmRelations` och `MCP_ACTIONS` nämns av crmintag, ovrigtforslag och handgrepp, alla tre GRÖNA; `crm-retention-binding` nämns av inget prov. `STATUS` nämns av många prov, och av dem är två inte GRÖNA: overlamningsregister_fr6 (RÖD) och continuityvakt (KUNDE_INTE). Uppdraget säger att de ska stå som `prov: <namn> berörs <läge>`, men förkontrollens K4 fäller i kedjan cto varje prov-rad som inte är GRÖN, och K9 gäller inte där (kedjan prövar baslinjen i själva bygget). Raderna står därför inte i blocket, med samma skäl som i 8.1, 5.1, 5.5, 5.7 och 5.9; de står här och i Dev Notes («Baslinjen»). Ingen av de två beror på den här berättelsen: continuityvakt läser bara talen i huvudet ovanför «Sessionslogg» i `docs/STATUS.md`, som bygget inte rör, och sessionsraden skrivs under rubriken.
- **Planeringsfilerna står inte i blocket.** Berättelsen läser epics.md, prd.md, architecture.md, underlagen kodgranskning.md, davids-svar.md och kedjans-formagor.md och berättelsen 8.1, alla under _bmad-output/ (någon lärdomsfil för 8.2 finns inte där). Den katalogen finns inte i kedjans bas, så en läses-rad för den blir RÖD i förkontrollens K3. De står därför utan kodformat under References.
- **Inget kontrakt.** Berättelsen läser ingen annan dels rutt, fil eller funktion. Intagets kontrakt (`docs/crm/API_KONTRAKT.md`, avsnittet «Gallring») säger redan att pekarna rensas «när källan de pekar på gallrats bort», och regel 2 säger att identiteten är källsystem plus källnyckel; bygget gör koden lik kontraktet och ändrar inte texten.

## Acceptance Criteria

Lydelsen är epics.md:s (Story 8.2), ordagrant och numrerad; enda skillnaden är att provfilen i kriterium 3 står med full sökväg. Under varje kriterium står raden *Mätbart*: mekanismen som gör kriteriet sant genom konstruktion och den ändliga listan av fall i provgruppen «pekarrensningen jämför paret (8.2)» i `server/test/crm-retention-binding.test.ts`. Varje fall har sitt namn först i titeln (R1 … R6, RN, RV, RT). Facit står som literaler ur fixturerna (källsystem, källnycklar, organisationernas id:n och fixturens tillstånd före gallringen), aldrig räknat ur koden som prövas.

1. **Given** PRD:ns motprov: en gallrad Gmail-kontaktpunkt med nyckeln *x*, en kvarvarande kalenderkontaktpunkt med samma nyckel *x*, och en ursprungsrad som pekar på Gmail-händelsen
   **When** gallringen körs
   **Then** ursprungsradens `source_system` och `source_ref` nollställs, och dess klassificering (`human`, `sync` eller `ai`) står kvar
   **And** en jämförelse på enbart nyckeln — som lämnar pekaren kvar — fäller provet
   - *Mätbart (Then):* Mekanismen är **en enda väg in för vad som får rensas**: pekarrensningen i `purgeCrmData` tar sina par bara ur raderingarnas egna `RETURNING source_system, source_ref` i samma körning, och jämför ursprungsradens par `(source_system, source_ref)` med dem som par; UPDATE-satsen skriver bara `source_system` och `source_ref` och aldrig `source`. Fall: **R1** (Mailbolagets ursprungsrader, som före gallringen pekade på `gmail`/`g82-x`, har `source_system` och `source_ref` `null` efteråt och `source` fortfarande `sync`; kalenderhändelsen `calendar`/`g82-x` finns kvar i `crm.interactions`).
   - *Mätbart (And):* «En jämförelse på enbart nyckeln fäller provet» är **en positiv och en negativ kontroll i samma jämförelse**: hjälparen `bristerIPekare(efter, facit)` jämför bolagets hela `crm.field_provenance` rad för rad med en facitmängd och ger en tom lista bara när mängderna och varje rads `source`, `source_system` och `source_ref` är lika. Fall: **R6** (positiv: tom lista efter den riktiga gallringen)
```

## Utfall
Tester: 236 passed (236) · Granskning: GODKANT | Alla acceptanskriterier och kryssade uppgifter är implementerade; inga konkreta fel hittades och kedjans verifierade testutfall är 236 godkända tester. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
