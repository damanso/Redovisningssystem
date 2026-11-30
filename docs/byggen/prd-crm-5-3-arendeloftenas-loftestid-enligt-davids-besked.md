# PRD-bygget crm 5-3-arendeloftenas-loftestid-enligt-davids-besked — PRD crm 5-3-arendeloftenas-loftestid-enligt-davids-besked: # Story 5.3: Ärendelöftenas löftestid enl

Datum: 2026-11-30 07:29 · Branch: cto/prd-crm-5-3-arendeloftenas-loftestid-enligt-davids-besked-9402 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 5-3-arendeloftenas-loftestid-enligt-davids-besked: # Story 5.3: Ärendelöftenas löftestid enligt Davids besked Status: ready-for-dev <!-- Note: Validation is optional. Run 

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 5.3: Ärendelöftenas löftestid enligt Davids besked

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

Kodbas: redovisning (kedjan cto) · Täcker: FR-2 (löftestiden för ärendelöften) · Beror på: 5.2 (done; dess kod finns i kopian: `LOFTETS_TIDER`, `lovatVarde`, åtagandevyns kolumn *Lovat* och trådens rad *Lovat* i `server/src/http/view/routes.ts`) · Besked: David svarade *Ja* 2026-10-16 13.22 på frågan om ärendets skapad-datum godtas som löftestid, märkt «ärendet skapat» (davids-svar.md i planeringens underlag; epics.md, Story 5.3, raden «Besvarad»).

## Story

Som David,
vill jag att ärendelöftenas löftestid visas så som jag bestämt,
så att ingen tidpunkt påstås som jag inte godtagit.

## Förkrav

Bygget ändrar en rad på Idag och två kommentarer i webbvyn, en ankarrad i ett befintligt prov, en ny regel i API-kontraktet, ett stycke i åtgärdsdokumentet och sessionsloggen, och lägger till en ny provfil. Ingen migration, ingen ny åtgärd, inget ändrat schema, ingen ny rutt och ingen ny läsning mot databasen. Sökvägarna i blocket är relativa kedjans bas (redovisningens repo).

```förkrav
fil: server/src/http/view/routes.ts ändras
fil: server/test/crm-issue-commitment-time.test.ts ny
fil: server/test/crm-views.test.ts ändras
fil: docs/crm/API_KONTRAKT.md ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/src/services/crmRelations.ts läses
fil: server/src/services/crmDerivations.ts läses
fil: server/src/services/crmIngest.ts läses
fil: server/src/actions/registry.ts läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/vitest.config.ts läses
fil: server/tsconfig.json läses
fil: server/tsconfig.test.json läses
fil: server/test/crm-commitment-times.test.ts läses
fil: server/test/crm-calendar-capture.test.ts läses
fil: server/test/crm-calendar-capture-mock.test.ts läses
fil: server/test/crm-today.test.ts läses
fil: server/test/crm-design-parity.test.ts läses
fil: server/test/crm-ai-commitments.test.ts läses
fil: server/test/crm-ai-commitments-mock.test.ts läses
fil: server/test/crm-ai-capture.test.ts läses
fil: server/test/crm-capture-paths.test.ts läses
fil: server/test/crm-capture-paths-mock.test.ts läses
fil: server/test/crm-cadence-merge-search.test.ts läses
fil: server/test/crm-finish.test.ts läses
fil: server/test/crm-sfar-3.test.ts läses
fil: server/test/crm-sandvag.test.ts läses
fil: server/test/entity-links.test.ts läses
fil: server/test/crm-thread-paging.test.ts läses
fil: server/test/crm-deals.test.ts läses
fil: server/test/crm-commitment-lifecycle.test.ts läses
fil: server/test/crm-gdpr-replay.test.ts läses
fil: server/test/crm-org-name-norm.test.ts läses
fil: server/test/crm-event-provenance.test.ts läses
fil: server/test/crm-person-provenance.test.ts läses
fil: server/test/crm-status-link.test.ts läses
fil: server/test/steering-liquidity.test.ts läses
fil: server/test/crm-affarer-menyn.test.ts läses
fil: server/test/uppdragsytan-ytorna.test.ts läses
fil: server/test/uppdragsytan-eskalering.test.ts läses
fil: server/test/uppdragsytan-kontraktslivscykel.test.ts läses
fil: server/migrations/0052_crm_schema.sql läses
fil: server/migrations/0057_crm_provenance.sql läses
fil: docs/project-context.md läses
fil: docs/ARKITEKTUR.md läses
fil: CLAUDE.md läses
prov: crm-issue-commitment-time nytt GRÖN
prov: crm-views ändras GRÖN
prov: crm-commitment-times berörs GRÖN
prov: crm-calendar-capture berörs GRÖN
prov: crm-calendar-capture-mock berörs GRÖN
prov: crm-today berörs GRÖN
prov: crm-design-parity berörs GRÖN
prov: crm-ai-commitments berörs GRÖN
prov: crm-ai-commitments-mock berörs GRÖN
prov: crm-ai-capture berörs GRÖN
prov: crm-capture-paths berörs GRÖN
prov: crm-capture-paths-mock berörs GRÖN
prov: crm-cadence-merge-search berörs GRÖN
prov: crm-finish berörs GRÖN
prov: crm-sfar-3 berörs GRÖN
prov: crm-sandvag berörs GRÖN
prov: entity-links berörs GRÖN
prov: crm-thread-paging berörs GRÖN
prov: crm-deals berörs GRÖN
prov: crm-commitment-lifecycle berörs GRÖN
prov: crm-gdpr-replay berörs GRÖN
prov: crm-org-name-norm berörs GRÖN
prov: crm-event-provenance berörs GRÖN
prov: crm-person-provenance berörs GRÖN
prov: crm-status-link berörs GRÖN
prov: steering-liquidity berörs GRÖN
prov: crm-affarer-menyn berörs GRÖN
prov: uppdragsytan-ytorna berörs GRÖN
prov: uppdragsytan-eskalering berörs GRÖN
prov: uppdragsytan-kontraktslivscykel berörs GRÖN
tjanst: 127.0.0.1:5433 vitest återskapar testdatabasen ur mallen före varje provfil och kör intaget, vyn och dokumentläsningen mot riktig Postgres
```

- **Inga rader för planeringens filer.** Kedjan bygger i ett arbetsträd från main, där planeringens katalog saknas, och förkontrollens K3 gör en fil-rad för den RÖD. PRD:n, epics.md, arkitekturen, UX-specifikationen, underlaget, berättelse 5.2 och lärdomsfilen nämns därför bara i löptext och under References, utan kodformat. Det bygget behöver ur dem står avskrivet i Dev Notes.
- **Inga beroenderader.** Provfilen använder vitest och supertest, som serverns manifest redan har. Bygget lägger inget paket till.
- **Inga kontraktsrader.** API-kontraktet med Hermes får en antecknad regel, men inget i gränssnittet ändras: samma anrop, samma fält, samma svar. Avsändaren (Hermes intag) läser inget som bygget ändrar. Berättelsen läser ingen annan dels rutt, fil eller funktion.
- **Inga kommandorader.** Kedjan cto har ingen kommandoförmåga som krav (underlaget om kedjans förmågor). Kedjan kör `npm ci`, typkontrollen, bygget och hela vitest-sviten efter utvecklarens sista ändring.
- **Proven.** Raderna `prov:` är vitest-filer i `server/test/`. Det nya provet ska bli GRÖNT. `crm-views` ändras (en ankarrad) och ska stå GRÖNT. De berörda är de prov vars läsning når något bygget ändrar: Idags sida (varje provfil som läser `/idag`), API-kontraktet (varje provfil som läser `docs/crm/API_KONTRAKT.md`), avsnittet om löftets tre tider i `docs/MCP_ACTIONS.md` och sessionsloggen i `docs/STATUS.md` (varje provfil som läser loggen: steering-liquidity, crm-deals, crm-affarer-menyn och de tre uppdragsytan-proven, Grep på `STATUS.md` i `server/test` 2026-11-30). Migrationerna 0052 och 0057 läses för CHECK-villkoren som H1 och fallistan vilar på. Läget GRÖN är ett krav (bygget gör inget av dem rött), ingen avläsning. Inga rader för Hermes prov (Dev Notes, «Baslinjen»).
- **Tjänsten** är testdatabasen som kedjan cto kör sviten mot; proven får nå just den adressen. Utvecklarens sandlåda når den ofta inte, och det är aldrig ett HALT-skäl.

## Acceptance Criteria

Lydelsen är epics.md:s (Story 5.3), ordagrant och numrerad. Under varje kriterium står raden *Mätbart*: mekanismen som gör kriteriet sant genom konstruktion och den ändliga listan av fall som visar det. Alla nya fall ligger i `server/test/crm-issue-commitment-time.test.ts`, med fallets namn först i titeln (I1, Y1, N1, D1 …). Facit står som literaler i fallen, eller som förfallodatum räknade ur provets egen klocka, och hämtas aldrig ur koden som prövas. Dev Notes, «Fixturerna» och «Fallen», beskriver varje fixtur och fall.

1. **Given** beskedet att skapad-datumet godtas som löftestid
   **When** ett ärendelöfte visas i åtagandevyn, tråden och på Idag
   **Then** *Lovat* visar skapad-datumet med märket *ärendet skapat* på alla tre ytorna (förslaget i PRD fråga 9: godtas och märks så)
   **And** beslutet antecknas i `docs/crm/API_KONTRAKT.md`
   - *Mätbart (Then):* Mekanismen är **en enda väg in för märket**. `lovatVarde(occurredAt, sourceSystem, p)` i `server/src/http/view/routes.ts` är den enda koden som skriver märkets markup `<span class="muted">ärendet skapat</span>` (Grep: en träff i `server/src`, i funktionens return-rad), och den märker bara när källsystemet är exakt `linear` och löftesdagens eget ursprung är synkens eller saknar ursprungsrad (5.2:s tillåtelselista om två lägen). Åtagandevyns cell och trådens rad anropar den redan. Bygget låter Idags löfteskort anropa samma funktion, med löftesdagens ursp
```

## Utfall
Tester: 238 passed | 1 skipped (239) · Granskning: GODKANT | Alla tillämpliga acceptanskriterier och kryssade uppgifter är uppfyllda; inga fynd. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
