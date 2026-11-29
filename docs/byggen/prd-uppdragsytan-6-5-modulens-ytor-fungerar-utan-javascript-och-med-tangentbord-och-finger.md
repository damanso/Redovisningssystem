# PRD-bygget uppdragsytan 6-5-modulens-ytor-fungerar-utan-javascript-och-med-tangentbord-och-finger — PRD uppdragsytan 6-5-modulens-ytor-fungerar-utan-javascript-och-med-tangentbord-och-finger: # Story 

Datum: 2026-11-29 05:46 · Branch: cto/prd-uppdragsytan-6-5-modulens-ytor-fungerar-utan-javascript--9388 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 6-5-modulens-ytor-fungerar-utan-javascript-och-med-tangentbord-och-finger: # Story 6.5: Modulens ytor fungerar utan JavaScript och med tangentbord och finger Status: ready-for-dev <!-- Validering

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 6.5: Modulens ytor fungerar utan JavaScript och med tangentbord och finger

Status: ready-for-dev

<!-- Validering är frivillig. Kör validate-create-story för kvalitetskontroll före dev-story. -->

## Story

Som David
vill jag kunna använda varje uppdragsyta på telefonen, med tangentbord och utan JavaScript,
så att ytan fungerar där jag är, också när jag visar den för en styrgrupp.

Kodbas: redovisning (kedjan cto). Krav: NFR-2, NFR-8 (markeringen hålls på ytorna som byggts efter Epic 1; kanonändringen ligger i Story 1.11), FR-21 (markeringen enligt NFR-8), FR-23 (mobilen), FR-39, och NFR-9 genom kriteriet om modulrutterna utan inloggning. Beror på: Story 1.11 (undantagsvyn, `data-traffyta` och markeringsvalet, done), Story 6.2 (Lägets fem delar, done), Story 6.3 (tomlägena, done) och Story 6.4 (kontraktsytans livscykel, done).

Modulen är redan serverrenderad och JS-fri: CSP:n förbjuder skript helt, och varje formulär postar och svarar med en redirect. Story 1.11 gav undantagsvyn och uppdragslistan träffytan 44 px och prövade dem i en riktig webbläsare på 390 px. Fyra saker saknas för att resten av modulen ska hålla samma nivå:

- **Uppdragets egna sidor har inte träffytan 44 px.** Läget, Planen, Leveranserna, Pengarna, Rapporterna, Kontraktet, Dokumenten, Bedömning och Signaler bär inte `data-traffyta`. Undermenyns länkar och knapparna i formen `btn--sm` är lägre än 44 px.
- **Bedömningens läge har fel form.** Bedömning, Rapporterna, Läget och uppdragslistan ritar lägena med ✓, ! och ! i stället för ● ▲ ■, och saknad bedömning står som «Saknad» med utropstecken eller som «Ingen bedömning». Bara undantagsvyns knappar har rätt symboler.
- **Ingen webbläsare har gått igenom sidorna** för JavaScript avstängt, fokusringen, ikonerna, de breda tabellerna och formulärens POST och redirect. Det gäller också inloggningsspärren för varje modulrutt.
- **Markeringsprovet från 1.11 känner bara de elva sidorna** som de såg ut då. Tabelläget, panelerna som tillkommit och sidor med poster och rytm är inte prövade.

Berättelsen ger bedömningens status en enda ritare med färg, form och ord. Den lägger träffytan på varje sida som markerar menyn med `page`, genom samma val som markeringen och utan att ändra kanon. Den bygger webbläsarprovet över modulens tio vyer och utökar markeringsprovet. Den låser inloggningsspärren över en sluten lista av modulrutter.

## Förkrav

Blocket räknar upp allt bygget kräver. Varje rad med läget `ändras` eller `läses` finns i arbetskatalogens kopia (kontrollerat med Glob, Grep och Read 2026-11-29). Berättelsen skapar tre nya filer: ritaren för bedömningens status, supertestprovet och webbläsarprovet. Ingen migration, ingen ny åtgärd, ingen ny rutt och inget nytt paket tillkommer.

```förkrav
fil: server/src/http/view/bedomningsmarke.ts ny
fil: server/test/uppdragsytan-ytorna.test.ts ny
fil: server/test/uppdragsytan-ytorna-mobil.test.ts ny
fil: server/src/http/view/routes.ts ändras
fil: server/src/http/view/undantagsvyn.ts ändras
fil: server/test/uppdragsytan-markering.test.ts ändras
fil: server/test/uppdragsytan-rapporterna.test.ts ändras
fil: server/test/uppdragsytan-laget.test.ts ändras
fil: server/test/uppdragsytan-lagets-delar.test.ts ändras
fil: server/test/undantagsvynHelper.ts ändras
fil: docs/ARKITEKTUR.md ändras
fil: docs/STATUS.md ändras
fil: server/src/http/view/html.ts läses
fil: server/src/http/app.ts läses
fil: server/src/http/view/auth.ts läses
fil: server/src/http/view/uppdragUppfoljning.ts läses
fil: server/src/http/view/uppdragForbrukning.ts läses
fil: server/src/http/view/uppdragKontraktet.ts läses
fil: server/src/http/view/uppdragTomhet.ts läses
fil: server/src/lib/bedomningsrytm.ts läses
fil: server/src/services/uppdragBedomning.ts läses
fil: server/src/services/uppdragStatus.ts läses
fil: server/src/services/uppdragUndantag.ts läses
fil: server/src/actions/registry.ts läses
fil: server/migrations/0068_uppdragsytan.sql läses
fil: server/migrations/0101_rutinstatus.sql läses
fil: server/src/db/tx.ts läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/test/undantagsvynRigg.ts läses
fil: server/test/uppdragImportHelper.ts läses
fil: server/test/fixtures/leveranskontrakt-nvr-001.ts läses
fil: server/test/fixtures/leveranskontrakt-nvr-001-v3.ts läses
fil: server/test/uppdragsytan-undantagsvyn-mobil.test.ts läses
fil: server/test/uppdragsytan-undantagsvyn.test.ts läses
fil: server/test/webbmeny.test.ts läses
fil: server/test/view.test.ts läses
fil: server/test/uppdragsytan-scopelinje.test.ts läses
fil: server/test/uppdragsytan-bedomning.test.ts läses
fil: server/test/uppdragsytan-bedomningsbegaran.test.ts läses
fil: server/test/bedomningsbegaranHelper.ts läses
fil: server/test/uppdragsytan-pengarna.test.ts läses
fil: server/test/uppdragsytan-leveranserna.test.ts läses
fil: server/test/uppdragsytan-overlamning.test.ts läses
fil: server/test/uppdragsytan-tomlagesgrammatik.test.ts läses
fil: server/test/uppdragsytan-menyn.test.ts läses
fil: server/test/menyn-fonsterstorlekar.test.ts läses
fil: server/vitest.config.ts läses
fil: server/tsconfig.json läses
fil: server/tsconfig.test.json läses
fil: server/package.json läses
fil: package.json läses
fil: docs/byggen/prd-uppdragsytan-1-11-undantagsvyn-ar-modulens-ingang-pa-dator-och-mobil.md läses
fil: docs/byggen/prd-uppdragsytan-6-2-uppdragsvyn-visar-de-fem-delarna-och-bara-verkliga-mandatfragor.md läses
fil: docs/byggen/prd-uppdragsytan-6-3-modulens-tomlagen-sager-vad-tomheten-betyder.md läses
fil: docs/byggen/prd-uppdragsytan-6-4-kontraktsytan-bar-avtalets-livscykel.md läses
fil: CLAUDE.md läses
prov: adresskontraktet berörs GRÖN
prov: avkortad_overlamning berörs GRÖN
prov: bakvag berörs GRÖN
prov: cto_fr20 berörs GRÖN
prov: cto_fr57 berörs GRÖN
prov: designparitet berörs GRÖN
prov: designsvep berörs GRÖN
prov: hushallet_fr36 berörs GRÖN
prov: kontrollytan berörs GRÖN
prov: procentforbud berörs GRÖN
prov: r5_soktjansten_fr6 berörs GRÖN
prov: redovisning_fortroende_prov berörs GRÖN
prov: resonemangsunderlag berörs GRÖN
prov: rollpassen_fr41 berörs GRÖN
prov: rollpassen_fr43 berörs GRÖN
prov: sex_falt berörs GRÖN
prov: svepet berörs GRÖN
prov: uppdragstackning berörs GRÖN
kontrakt: uppdragsytan fil server/src/http/view/routes.ts prov designparitet
kontrakt: uppdragsytan fil server/src/http/view/routes.ts prov designsvep
kontrakt: uppdragsytan fil server/src/http/view/undantagsvyn.ts prov kontrollytan
tjanst: 127.0.0.1:5433 vitest kör proven mot testdatabasen i Postgres 16
```

Berättelsens egna prov är vitest-filer i `server/test` och står som `fil:`-rader. De två nya provfilerna har läget `ny`. De fem provfiler vars påståenden berättelsen skriver om eller utökar har läget `ändras` (Dev Notes, «Befintliga prov som ändras»). Regressionsfilerna och hjälparna som Dev Notes läser har läget `läses`. Det gäller också migrationerna som Task 0.1 och ritarens reserv läser (0101 och 0068) och de grannprov som Körning 2 kör eller tabellen «Befintliga prov som läser det som ändras» nämner. Beroendenas byggjournaler under docs/byggen står som `läses`, eftersom ingången prövar dem (Task 0.2). `prov:`-raderna är Hermes prov i hermes/prov. De körs av byggslingan och provvakten, inte av kedjans `npm test` (Dev Notes, «Kedjan kontrollerar i drift»).

- **Baslinjen** är provvaktens tillståndsfil under ~/.hermes/state, senaste bokförda körningen 2026-11-28 kl. 06.30. Filen gick att läsa 2026-11-29 (fältet `lage` per prov).
- **Urvalet** gjordes med Grep i hermes/prov 2026-11-29, bara på filer direkt under katalogen och på hela ord:
  - routes ger adresskontraktet, designsvep, hushallet_fr36, r5_soktjansten_fr6, redovisning_fortroende_prov, rollpassen_fr41, rollpassen_fr43 och bmadglidning;
  - undantagsvyn ger designparitet, kontrollytan, resonemangsunderlag och uppdragstackning;
  - ARKITEKTUR ger cto_fr20, cto_fr57 och scope_grind;
  - STATUS.md ger bakvag, avkortad_overlamning, sex_falt, 
```

## Utfall
Tester: 231 passed (231) · Granskning: GODKANT | Samtliga acceptanskriterier är implementerade; inga konkreta fel hittades och kedjans typkontroll och testsvit är gröna. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
