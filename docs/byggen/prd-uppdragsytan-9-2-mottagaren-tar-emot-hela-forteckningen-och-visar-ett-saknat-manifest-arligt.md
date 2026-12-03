# PRD-bygget uppdragsytan 9-2-mottagaren-tar-emot-hela-forteckningen-och-visar-ett-saknat-manifest-arligt — PRD uppdragsytan 9-2-mottagaren-tar-emot-hela-forteckningen-och-visar-ett-saknat-manifest-arligt: # 

Datum: 2026-12-03 14:08 · Branch: cto/prd-uppdragsytan-9-2-mottagaren-tar-emot-hela-forteckningen--9421 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 9-2-mottagaren-tar-emot-hela-forteckningen-och-visar-ett-saknat-manifest-arligt: # Story 9.2: Mottagaren tar emot hela förteckningen och visar ett saknat manifest ärligt Status: ready-for-dev <!-- Kodb

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 9.2: Mottagaren tar emot hela förteckningen och visar ett saknat manifest ärligt

Status: ready-for-dev

<!-- Kodbas: redovisning (kedjan cto). Epic 9, andra berättelsen. Krav: FR-43 (mottagarens gräns, tömning och saknat manifest), NFR-12, FR-22, FR-35. Beror på: Story 9.1 (done). Story key: 9-2-mottagaren-tar-emot-hela-forteckningen-och-visar-ett-saknat-manifest-arligt · Story ID: 9.2 · Skapad 2026-12-03 med BMAD create-story i autonomt läge (YOLO). Radnumren är lästa i arbetskatalogens kopia 2026-12-03. Omskriven vid correct-course 2026-12-03: Förkrav fick de fyra provfiler som körningarna kör, och Baslinjen fick de Hermes-prov som läser de ändrade filerna genom glob eller i drift. -->

## Story

As a David,
I want att ett stort projekt visas helt och att ett uppdrag utan manifest säger varför det saknar dokument,
so that jag aldrig tror att jag ser alla dokument när jag inte gör det.

**Läget i dag (mätt 2026-12-03):** `DokumentforteckningSchema` har taket `.max(5000)` som ett tal i koden (`server/src/services/uppdragDokument.ts` rad 68–77). Den globala JSON-parsern tar högst 1 MB (`server/src/http/app.ts` rad 55–66), så en verklig push på 5 001 rader (omkring 390 byte per rad) fälls med 413 innan schemat ens läser den. Bara `attach_document` har en egen kroppsgräns (`server/src/http/routes/actions.ts` rad 18–49). Ett saknat manifest går inte att uttrycka: `uppdrag_dokumentrot` har `namn` och `lank` NOT NULL och ingen kolumn för en orsak (`server/migrations/0076_uppdrag_dokument.sql` rad 73–85). Tömda tabeller visas redan som tomläget `dokumenten_aldrig_last` med «Källa: Drive · senast läst aldrig». **Vad berättelsen gör:** gränsen blir ett namngivet värde och en schemafabrik (Task 1), åtgärden får en egen kroppsgräns efter samma mönster som `attach_document` (Task 2), pushen får formen «manifest saknas» som sparas i cachens rotrad (Task 3), sidan visar orsaken som ett eget tomläge (Task 4) och dokumentationen följer (Task 5). **Vad den inte gör:** rör inte Hermes insamlare (Story 9.3) eller något under hermes, ändrar inte familjeregeln eller ordningen (Story 9.1), lägger inte till någon åtgärd, rutt eller tabell, och ändrar inte PRD:n.

## Förkrav

Alla `ändras`- och `läses`-rader finns i kopian (Glob 2026-12-03). Migrationen får nästa lediga nummer i kopian när den skrivs (0105 om den högsta fortfarande är `server/migrations/0104_avslut.sql`). Prov-raderna är Hermes prov i byggslingans urval som var GRÖNA (eller KUNDE_INTE med grunden GRON) i provvaktens körning 2026-12-03 06.30; urvalet, de icke-GRÖNA och proven som läser filerna genom glob står i Dev Notes, «Baslinjen». Varje provfil som en Körning eller Dev Notes kör har en `fil:`-rad. Inga `beroende:`-, `kommando:`-, `kontrakt:`-, `kraver:`- eller `namner:`-rader: inget paket tillkommer (K5 fäller varje beroende-rad i kedjan cto), kedjan saknar förmågan `kommando`, inget GRÖNT Hermes-prov läser den nya formen, och bygget skriver bara i kopian och testdatabasen.

```förkrav
fil: server/src/services/uppdragDokument.ts ändras
fil: server/src/http/routes/actions.ts ändras
fil: server/src/http/app.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/src/http/view/uppdragTomhet.ts ändras
fil: server/migrations/<NNNN>_dokumentrot_orsak.sql ny
fil: server/test/uppdragsytan-dokumenten.test.ts ändras
fil: server/test/uppdragsytan-tomlagesgrammatik.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/migrations/0076_uppdrag_dokument.sql läses
fil: server/migrations/0104_avslut.sql läses
fil: server/src/actions/registry.ts läses
fil: server/src/services/documents.ts läses
fil: server/src/db/tx.ts läses
fil: server/test/documents.test.ts läses
fil: server/test/uppdragsytan-agandegrans-cache.test.ts läses
fil: server/test/uppdragsytan-lasvarde.test.ts läses
fil: server/test/uppdragsytan-avslutslaset.test.ts läses
fil: server/test/uppdragsytan-registerkopia.test.ts läses
fil: server/test/uppdragsytan-ytorna-mobil.test.ts läses
fil: server/test/uppdragsytan-menyn.test.ts läses
fil: server/test/helpers.ts läses
prov: overlamningsregister_fr6 berörs GRÖN
prov: rollpassen_fr41 berörs GRÖN
prov: rollpassen_fr43 berörs GRÖN
prov: crmintag berörs GRÖN
prov: redovisning_fortroende_prov berörs GRÖN
tjanst: 127.0.0.1:5433 vitest kör proven mot testdatabasen i Postgres
```

## Acceptance Criteria

Kriterierna är epics.md:s (rad 3469–3493), ordagrant utom att sökvägen står hel. Under varje står **Mätbart**: mekanismen och den ändliga fallistan (Dev Notes, «Fallen»).

1. **Given** `DokumentforteckningSchema` **When** gränsen höjs **Then** är gränsen ett namngivet värde, dokumenterat i `docs/MCP_ACTIONS.md`, så att insamlaren kan använda exakt samma värde **And** ett anrop över gränsen fälls fortsatt i stället för att klippas.
   - **Mätbart:** en konstant, `DOKUMENTGRANS`, och en fabrik, `forteckningsschema(grans)`, som bygger schemat med `.max(grans)`. `DokumentforteckningSchema` är fabriken med konstanten, och inget annat ställe har ett tal för taket. Zods `.max` klipper aldrig, den fäller. Fall: GR a, DOK c.
2. **Given** ett prov där gränsen är 5 000 **When** en push med 5 001 rader kommer **Then** fälls den, och förteckningen är orörd.
   - **Mätbart:** `skrivDokumentforteckning` tar en valfri fjärde parameter `grans` (förval `DOKUMENTGRANS`) och parsar före första SQL-satsen, så ett fällt anrop skriver ingenting. Fall: GR b.
3. **Given** den höjda gränsen **When** en push med 5 001 rader kommer **Then** tas den emot utan valideringsfel och visas hel i ytan.
   - **Mätbart:** schemat med `DOKUMENTGRANS` och kroppsgränsen `DOKUMENTFORTECKNING_KROPP_BYTES`, som bara gäller den här åtgärden genom en tillåtelselista med två åtgärder (Task 2). Fall: GR c (en kropp över 1 MB, 5 001 länkar på sidan) och GR d (listan och ordningen mot authenticate).
4. **Given** `skriv_dokumentforteckning` **When** en push kommer **Then** ersätter den projektets hela förteckning, och tabellerna `uppdrag_dokument` och `uppdrag_dokumentrot` förblir kategori CACHE.
   - **Mätbart:** skrivvägen ersätter redan (befintliga fallen i «(c) förteckningen ersätts»). Migrationen lägger en kolumn på `uppdrag_dokumentrot` och rör inte tabellkommentarerna. Fall: KAT a, med `server/test/uppdragsytan-agandegrans-cache.test.ts` rad 237–239 som oförändrad vakt.
5. **Given** att tabellerna tömts **When** ytan renderas före nästa push **Then** visas ett tomt läge enligt FR-22, märkt med färskhet enligt FR-35, och nästa push återskapar förteckningen utan annan förlust än fart.
   - **Mätbart:** utan rotrad och rader ritar `dokumentsida` tomläget `dokumenten_aldrig_last` med källraden «Källa: Drive · senast läst aldrig» (oförändrat). Nästa push ger samma svar utom rad-id och `last_nar`. Fall: TOM a.
6. **Given** att Hermes rapporterar ett uppdrag i redovisningen utan manifest i valvet **When** pushen tas emot **Then** visas ett tomt läge med orsaken ”manifest saknas — förteckningen räknas inte om” och färskhet, också när tabellerna redan tömts **And** inga rader för det uppdraget behandlas som beständiga, och ingen ny tabell eller rad med beständig kategori införs.
   - **Mätbart:** en enda väg in, samma åtgärd: indata `{ project_id, orsak: 'manifest_saknas' }`, där `orsak` är en sluten uppräkning (`DOKUMENTORSAKER`). Den pushen tar bort projektets rader och skriver orsaken i rotraden (CACHE) i samma transaktion. En vanlig push skriver orsaken som NULL. Ingen ny tabell; CHECK i migrationen binder orsak och rotens namn och länk. Fall: MS a–MS d och KAT a.

## Tasks / Subtasks

Rött först: varje uppgift skriver sina fall, visar dem röda och lämnas först när dess fall, de tidigare uppgifternas fall och de namngivna regressionsproven är gröna (dev-story steg 5 och 8). Varje nytt fall har sitt id först i titeln. En vakt som är grön när den skrivs sägs i Debug Log med skälet. **Körning N** är körsteg utan ruta. Byggarens kommandon är `npm run typecheck` och `npm test` (också `npm test -w server -- <filter>`). Nek
```

## Utfall
Tester: 242 passed | 1 skipped (243) · Granskning: GODKANT | Alla sex acceptanskriterier är implementerade och de fyra tidigare fynden är åtgärdade; inga nya fynd. · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **gpt-6.1-sol** (RESERVVAG - forstahandsvalet hade natt sitt tak)
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5 och gpt-6.1-sols arbete.

effort (Davids beslut 20/10): bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
