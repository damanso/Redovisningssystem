# PRD-bygget uppdragsytan 9-1-senaste-versionen-ar-hogsta-versionen-och-familjerna-halls-isar-ratt — PRD uppdragsytan 9-1-senaste-versionen-ar-hogsta-versionen-och-familjerna-halls-isar-ratt: # Story 9

Datum: 2026-12-01 19:49 · Branch: cto/prd-uppdragsytan-9-1-senaste-versionen-ar-hogsta-versionen-o-9412 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 9-1-senaste-versionen-ar-hogsta-versionen-och-familjerna-halls-isar-ratt: # Story 9.1: Senaste versionen är högsta versionen, och familjerna hålls isär rätt Status: ready-for-dev <!-- Kodbas: re

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 9.1: Senaste versionen är högsta versionen, och familjerna hålls isär rätt

Status: ready-for-dev

<!-- Kodbas: redovisning (kedjan cto). Epic 9 (Projektets dokument, senaste versionen först), första berättelsen. Krav: FR-43 (familjeregeln, sorteringen och ytan), FR-22, FR-23, FR-35. Beror på: Story 6.1 (done). Story key: 9-1-senaste-versionen-ar-hogsta-versionen-och-familjerna-halls-isar-ratt · Story ID: 9.1 · Skapad 2026-12-01 med BMAD create-story i autonomt läge (YOLO). Radnumren i Dev Notes är lästa i arbetskatalogens kopia 2026-12-01. -->

## Story

As a David,
I want att varje dokument visas med sin senaste version överst och tidigare versioner under den, och att olika handlingar aldrig slås ihop,
so that jag öppnar rätt version med ett klick.

**Krav:** FR-43 (prd.md rad 911–915), FR-22 (rad 720: tomma lägen enligt `.tomt`-grammatiken), FR-23 (rad 728: en definition i `ACTIONS` ger REST, vy och MCP) och FR-35 (rad 736: varje läst värde bär källa och lästidpunkt vid värdet). Källan är epics.md, Story 9.1 (rad 3406–3454). PRD:n säger själv att funktionerna `familjenyckel` och `nyastForst` i `server/src/services/uppdragDokument.ts` och provet `server/test/uppdragsytan-dokumenten.test.ts` mäter en äldre regel och ska byggas om (prd.md rad 913, sista delen av stycket om familjeregeln). Kodgranskningen säger detsamma (underlag/kodgranskning.md rad 60, FR-43 DELVIS: «Behåll handlingsdatum i familjenyckeln utom direkt efter versionsled; sortera högsta version före ändringsdatum»). Familjeregeln är Hermes precisering av Davids ord 2026-09-28, inte Davids beslut (prd.md rad 913, sista meningen).

**Läget i dag, i fem punkter (mätt i arbetskopian 2026-12-01):**
- `familjenyckel` (`server/src/services/uppdragDokument.ts` rad 119–142) tar bort varje datumled ovillkorligt. `LED_BORT` (rad 93–98) har `\d{4}-\d{2}-\d{2}` och `\d{8}` bredvid versionsledet och statusorden. Därför blir «Protokoll-2026-09-03» och «Protokoll-2026-09-17» samma familj, fast de är två protokoll. Två andra steg tar också ett datum i formen med åtta siffror: `ANDELSE` (rad 101) tar «.20260903» sist i ett namn utan filändelse som en ändelse, och löpnumret i parentes (rad 129) tar «(20260907)». De två hålen står kvar även när datummönstren tas ur `LED_BORT` (correct-course 2026-12-01, Beslutslogg 12). Ett tredje hål sitter i versionsledet självt: `rev`, `ver` och `version` tar valfritt blanksteg före siffrorna, och `\d+` får börja ett datum. «Rapport rev 2026-09-07» tappar därför «rev 2026», «Rapport v20260907» tappar hela datumet, och `versionsnummer` (rad 145–151) läser 2026 eller 20260907 som versionsnummer (Beslutslogg 14).
- `nyastForst` (rad 195–207) ordnar på ändringsdatum först och versionsnummer sedan. En v1 som redigerats efter v3 står därför som senaste versionen.
- Provet (`server/test/uppdragsytan-dokumenten.test.ts`) mäter den äldre regeln: fallet på rad 259–285 heter «senaste = störst datum, sedan högst version; utan datum sorteras raden sist» och väntar sig att v1 är senast när v2 saknar datum (rad 279–284). Läsfallet på rad 356–360 väntar sig samma sak för protokollet i riggen, och rad 245 väntar sig att «Rapport 20260907» och «Rapport 2026-09-07» är samma familj.
- Ytan finns redan och är riktig: sidan Dokumenten (`dokumentsida`, `server/src/http/view/routes.ts` rad 5950–5994) ritar mapparna i tjänstens ordning, senaste versionen som länk och tidigare versioner i ett `<details>` med «N tidigare versioner», med tomhetens två lägen och en `.farskhet`-rad. Vyn, REST och MCP läser samma funktion, `lasDokumentforteckning` (rad 431–475). Tjänsten har ingen nätklient.
- Färskhetsraden säger «läst ur Drive» (routes.ts rad 5989), också för raderna i avsnittet «I valvet», som är lästa ur valvet. Avsnittet har ingen egen rad. Story 6.1 lämnade Dokumenten utanför med flit och hänvisade till Epic 9 (6.1:s Beslutslogg 14).

**Vad berättelsen gör:**
1. **Familjenyckeln** (Task 1). Ett datumled som står omedelbart efter ett versionsled tas bort tillsammans med versionsledet. Alla andra datumled stannar i nyckeln och skiljer familjer, och varken filändelsen, löpnumret eller versionsledets eget nummer får ta ett datum (datumskyddet).
2. **Ordningen inom familjen** (Task 2). `nyastForst` ordnar på högst versionsnummer, sedan störst ändringsdatum (saknat datum sist), sedan namnet. `versionsnummer` läser aldrig ett datumled som versionsnummer.
3. **Ytan** (Task 3). Avsnittet «I valvet» får en egen färskhetsrad med sin källa. Resten av ytan är oförändrad och får vakter: sidans ordning är tjänstens, åtgärden står i manifestet, och ingen läsning eller skrivning gör ett nätanrop.
4. **Dokumentationen** (Task 4): den nya regeln i `docs/MCP_ACTIONS.md` och en rad i sessionsloggen i `docs/STATUS.md`.

**Vad berättelsen inte gör:**
- rör inte mottagarens gräns `.max(5000)` i `DokumentforteckningSchema`, tömningen eller manifestfallet (Story 9.2);
- rör inte Hermes insamlare (Story 9.3) eller något under hermes;
- ändrar inte svarets form från `las_dokumentforteckning` och `skriv_dokumentforteckning`, och ingen åtgärd, rutt, migration eller tabell tillkommer;
- ändrar inte PRD:n eller arkitekturen.

**Storleken.** Fyra uppgifter efter ingången, 24 nya fall i den befintliga provfilen (25 `it`, eftersom YTA d har två), en ändrad tjänstfil, två ändrade funktioner i routes.ts och två dokument. Fem befintliga förväntningar i provfilen skrivs om (tre i Task 1 och två i Task 2), eftersom PRD:n kräver det.

**Bygge och grind.** Byggkedjan bygger berättelsen i en kopia, en gren i redovisningens repo, och driftsätter först efter godkänd code-review. Varje uppgift och varje kriterium prövas i kopian med vitest-fall som utvecklaren kan köra där (Dev Notes, «Fallen» och «Ordningskontroll: fall → uppgift»). Kontrollerna i drift gör kedjan själv (Dev Notes, «Kedjan kontrollerar i drift»).

## Förkrav

Blocket räknar upp allt bygget kräver. Varje rad med läget `ändras` eller `läses` finns i arbetskatalogens kopia, kontrollerat med Glob, Grep och Read 2026-12-01. Ingen fil är ny. Den högsta migrationen på main 2026-12-01 är `server/migrations/0103_crm_contract_roles.sql`, och berättelsen lägger inte till någon.

```förkrav
fil: server/src/services/uppdragDokument.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/test/uppdragsytan-dokumenten.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/src/http/view/html.ts läses
fil: server/src/actions/registry.ts läses
fil: server/src/mcp/server.ts läses
fil: server/src/lib/validation.ts läses
fil: server/src/lib/errors.ts läses
fil: server/src/lib/lasvarde.ts läses
fil: server/migrations/0076_uppdrag_dokument.sql läses
fil: server/migrations/0103_crm_contract_roles.sql läses
fil: docs/ARKITEKTUR.md läses
fil: docs/byggen/prd-uppdragsytan-6-1-varje-varde-i-ytorna-bar-sin-kalla-och-lastid.md läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/test/uppdragsytan-lasvarde.test.ts läses
fil: server/test/uppdragsytan-utskick.test.ts läses
fil: server/test/uppdragsytan-agandegrans-cache.test.ts läses
fil: server/test/uppdragsytan-tomlagesgrammatik.test.ts läses
fil: server/test/uppdragsytan-referens.test.ts läses
fil: server/test/uppdragsytan-ytorna-mobil.test.ts läses
fil: server/test/uppdragsytan-menyn.test.ts läses
fil: server/vitest.config.ts läses
fil: server/package.json läses
fil: package.json läses
fil: CLAUDE.md läses
prov: overlamningsregister_fr6 berörs GRÖN
tjanst: 127.0.0.1:5433 vitest kör proven mot testdatabasen i Postgres
```

Berättelsens egna prov är vitest-fall i `server/test/uppdragsytan-dokumenten.test.ts`, och provfilerna står som `fil:`-rader. `prov:`-raderna är Hermes prov i hermes/prov. De läser releasen och körs av byggslingan och provvakten, inte av kedjans `npm test` (Dev Notes, «Kedjan kontrollerar i drift»).

- **Baslinjen** är provvaktens tillståndsfil under ~/.hermes/state. Den gick att läsa 2
```

## Utfall
Tester: 239 passed | 1 skipped (240) · Granskning: GODKANT | Alla fyra fynd från förra varvet är åtgärdade i koden (ett enda svep i `familjenyckel` med NYC e, och den begränsade `andrad`-meningen i MCP_ACTIONS och schemakommentaren med DOK b), varje A · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: **claude-opus-5-5**
* utveckling: **claude-opus-5-5**
* granskning: **claude-opus-5-5 (Codex spärrat — Davids regel 12/10; Codex granskar i efterhand)**

> OBS: claude-opus-5-5 byggde, och en ny session av samma modell granskade (claude-opus-5-5 (Codex spärrat — Davids regel 12/10; Codex granskar i efterhand)). Det ar Codex-luckans undantag (Davids beslut 12/10), ingen oberoende granskning; Codex granskar i efterhand.

effort (Davids beslut 20/10): validering high · bygg xhigh · granskning xhigh — riskdel uppdragsytan
Allt pa Davids abonnemang - inga API-tokens.
