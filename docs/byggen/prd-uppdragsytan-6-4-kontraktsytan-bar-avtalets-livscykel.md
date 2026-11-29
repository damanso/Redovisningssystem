# PRD-bygget uppdragsytan 6-4-kontraktsytan-bar-avtalets-livscykel — PRD uppdragsytan 6-4-kontraktsytan-bar-avtalets-livscykel: # Story 6.4: Kontraktsytan bär avtalets l

Datum: 2026-11-29 03:50 · Branch: cto/prd-uppdragsytan-6-4-kontraktsytan-bar-avtalets-livscykel-9387 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 6-4-kontraktsytan-bar-avtalets-livscykel: # Story 6.4: Kontraktsytan bär avtalets livscykel Status: ready-for-dev <!-- Validering är frivillig. Kör validate-creat

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 6.4: Kontraktsytan bär avtalets livscykel

Status: ready-for-dev

<!-- Validering är frivillig. Kör validate-create-story för kvalitetskontroll före dev-story. -->

## Story

Som David
vill jag skriva avtalet, veta var det är, se vad som gäller och vad som ändrats och snabbt kunna hänvisa till en klausul, på en plats i uppdraget,
så att jag aldrig letar efter avtalet eller undrar vilken version som gäller.

Kodbas: redovisning (kedjan cto). Krav: FR-38, FR-36 (version som file-id och revision), FR-6, FR-14 (rytmen visas), FR-19, NFR-6, NFR-12. Beror på: Story 2.3 (rytmen och måtten, done), Story 2.6 (scopelinjen med åtgärd, done), Story 3.1 (referensens frysta revision, done) och Story 6.1 (läsvärdet `Lasvarde`, done). Berättelsen står bredvid kod ur Story 2.1 (utkastfrågornas cache), 4.1 (registrets fält), 4.3 (nästa leverans) och 6.3 (tomlägenas ritare), alla done.

Kontraktet finns redan som egen sida i uppdragets undermeny, med fem paneler: Vägen till dokumentet, Det som gäller nu, Tilläggen, Parterna och Vad som ingår. Fyra saker saknas för att sidan ska bära avtalets livscykel:

- **Utkastets frågor visas inte.** Importen cachar rubrikerna sedan Story 2.1, men ingen läser cachen, och förhandlingsutkastet har ingen väg till redigering i Drive.
- **Leveranskartan och rytmen står inte på sidan.** Klausul, acceptanskriterium, uppföljningsmått, läsväg, rytm och mottagarkrets finns i databasen men visas bara på Läget, Bedömning och Leveranserna.
- **Ingen kontraktsversion har en referens.** Kolumnen `revision` på referenserna finns sedan Story 3.1, men ingenting skapar en kontraktsversion, och ingen yta visar en.
- **Klausulen går inte att klicka.** Den står som text i registret och saknas helt på Kontraktet och i Lägets nästa leverans.

Berättelsen ger kontraktsdokumentet en nyckelrymd bland referenserna, en skrivväg i importen, en läsväg som alla tre ytorna delar, en enda ritare för klausullänken och fyra nya paneler på Kontraktet.

## Förkrav

Blocket räknar upp allt bygget kräver. Varje rad med läget `ändras` eller `läses` finns i arbetskatalogens kopia (kontrollerat med Glob, Grep och Read 2026-11-29). Berättelsen skapar tre nya filer: lib-regeln för kontraktsdokumentet, vyfilen för Kontraktets nya paneler och provfilen. Ingen migration, ingen ny åtgärd, ingen ny rutt och inget beroende tillkommer.

```förkrav
fil: server/src/lib/kontraktsdokument.ts ny
fil: server/src/http/view/uppdragKontraktet.ts ny
fil: server/test/uppdragsytan-kontraktslivscykel.test.ts ny
fil: server/src/services/uppdragKontrakt.ts ändras
fil: server/src/services/uppdragImport.ts ändras
fil: server/src/actions/registry.ts ändras
fil: server/src/services/uppdragLage.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/src/http/view/uppdragTomhet.ts ändras
fil: server/test/uppdragsytan-lasvarde.test.ts ändras
fil: server/test/uppdragsytan-tomlagesgrammatik.test.ts ändras
fil: docs/ARKITEKTUR.md ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/src/http/view/html.ts läses
fil: server/src/http/view/uppdragForbrukning.ts läses
fil: server/src/http/view/uppdragUppfoljning.ts läses
fil: server/src/lib/lasvarde.ts läses
fil: server/src/lib/referens.ts läses
fil: server/src/lib/leverabelfalt.ts läses
fil: server/src/lib/bedomningsrytm.ts läses
fil: server/src/lib/registertomhet.ts läses
fil: server/src/lib/nastaLeverans.ts läses
fil: server/src/lib/kontraktsluckor.ts läses
fil: server/src/lib/leveranskontrakt.ts läses
fil: server/src/services/uppdragRegister.ts läses
fil: server/src/services/uppdragReferens.ts läses
fil: server/src/services/uppdragBedomning.ts läses
fil: server/src/services/uppdragSvep.ts läses
fil: server/src/services/uppdragStatus.ts läses
fil: server/src/services/uppdragSignal.ts läses
fil: server/src/services/contracts.ts läses
fil: server/src/db/tx.ts läses
fil: server/src/db/pool.ts läses
fil: server/migrations/0068_uppdragsytan.sql läses
fil: server/migrations/0093_referens.sql läses
fil: server/migrations/0095_matt_och_rytm.sql läses
fil: server/migrations/0098_registerkopia.sql läses
fil: server/migrations/0101_rutinstatus.sql läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/test/undantagsvynRigg.ts läses
fil: server/test/uppdragImportHelper.ts läses
fil: server/test/utskickHelper.ts läses
fil: server/test/sandvagHelper.ts läses
fil: server/test/fixtures/leveranskontrakt-nvr-001.ts läses
fil: server/test/fixtures/leveranskontrakt-nvr-001-v3.ts läses
fil: server/test/fixtures/leveranskontrakt-syntetisk-v3form.ts läses
fil: server/test/uppdragsytan-kontraktsyta.test.ts läses
fil: server/test/uppdragsytan-import-v3.test.ts läses
fil: server/test/uppdragsytan-import.test.ts läses
fil: server/test/uppdragsytan-referens.test.ts läses
fil: server/test/uppdragsytan-registerkopia.test.ts läses
fil: server/test/uppdragsytan-scopelinje.test.ts läses
fil: server/test/uppdragsytan-kontraktsluckor.test.ts läses
fil: server/test/uppdragsytan-matt-rytm.test.ts läses
fil: server/test/uppdragsytan-nasta-leverans.test.ts läses
fil: server/test/uppdragsytan-leveranserna.test.ts läses
fil: server/test/uppdragsytan-register.test.ts läses
fil: server/test/uppdragsytan-laget.test.ts läses
fil: server/test/uppdragsytan-lagets-delar.test.ts läses
fil: server/test/uppdragsytan-overlamning.test.ts läses
fil: server/test/uppdragsytan-markering.test.ts läses
fil: server/test/uppdragsytan-menyn.test.ts läses
fil: server/test/uppdragsytan-plan.test.ts läses
fil: server/test/uppdragsytan-utskick.test.ts läses
fil: server/test/uppdragsytan-faktureringsunderlag.test.ts läses
fil: server/test/uppdragsytan-v3-fixtur.test.ts läses
fil: server/test/crm-sandvag.test.ts läses
fil: server/test/crm-read-scope.test.ts läses
fil: server/test/steering-liquidity.test.ts läses
fil: server/vitest.config.ts läses
fil: server/tsconfig.json läses
fil: server/tsconfig.test.json läses
fil: server/package.json läses
fil: package.json läses
fil: docs/byggen/prd-uppdragsytan-2-1-importen-laser-det-frysta-v3-kontraktet-utan-omformatering.md läses
fil: docs/byggen/prd-uppdragsytan-2-3-matten-och-rytmen-ur-kontraktets-del-3-och-del-4.md läses
fil: docs/byggen/prd-uppdragsytan-2-6-scopelinjen-med-atgard-ur-kontraktets-del-5.md läses
fil: docs/byggen/prd-uppdragsytan-3-1-en-referens-ar-overifierad-tills-svepet-sagt-annat-och-bar-handelsedatum-och-fryst-revision.md läses
fil: docs/byggen/prd-uppdragsytan-4-1-bradan-och-tabellen-visar-samma-falt.md läses
fil: docs/byggen/prd-uppdragsytan-4-3-uppdragsvyn-visar-nasta-leverans.md läses
fil: docs/byggen/prd-uppdragsytan-6-1-varje-varde-i-ytorna-bar-sin-kalla-och-lastid.md läses
fil: docs/byggen/prd-uppdragsytan-6-3-modulens-tomlagen-sager-vad-tomheten-betyder.md läses
fil: CLAUDE.md läses
prov: adresskontraktet berörs GRÖN
prov: avkortad_overlamning berörs GRÖN
prov: bakvag berörs GRÖN
prov: crmintag berörs GRÖN
prov: cto_fr20 berörs GRÖN
prov: cto_fr57 berörs GRÖN
prov: designparitet berörs GRÖN
prov: designsvep berörs GRÖN
prov: flerbolag berörs GRÖN
prov: handgrepp berörs GRÖN
prov: hushallet_fr36 berörs GRÖN
prov: kontrollytan berörs GRÖN
prov: manniskosparr berörs GRÖN
prov: ovrigtforslag berörs GRÖN
prov: procentforbud berörs GRÖN
prov: r5_soktjansten_fr6 berörs GRÖN
prov: redovisning_fortroende_prov berörs GRÖN
prov: registreringsurval berörs GRÖN
prov: rollpassen_fr41 berörs GRÖN
prov: rollpassen_fr43 berörs GRÖN
prov: sex_falt berörs GRÖN
prov: svepet berörs GRÖN
prov: svepets_import berörs GRÖN
tjanst: 127.0.0.1:5433 vitest kör proven mot testdatabasen i Postgres 16
```

Berättelsens egna prov är vitest-filer i `server/test` och står som `fil:`-rader. Den nya provfilen har läget `ny`. De två provfiler vars påståenden berättelsen skriver om har läget `ändras` (Dev Notes, «Befintliga prov som ändras»). Regressionsfilerna i körningarna och de provfiler och hjälpare som Dev Notes läser har läget `läses`. Beroendenas 
```

## Utfall
Tester: 229 passed (229) · Granskning: GODKANT | Tidigare fynd är åtgärdade, samtliga acceptanskriterier är implementerade och inga kvarvarande HIGH eller MEDIUM har belagts. · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade gpt-6.1-sol och claude-opus-5-5s arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
