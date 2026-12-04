# PRD-bygget uppdragsytan 8-4-slutkopian-fryses-fore-stangningen-och-fardigstalls-efter-avslutet — PRD uppdragsytan 8-4-slutkopian-fryses-fore-stangningen-och-fardigstalls-efter-avslutet: # Story 8.4

Datum: 2026-12-04 11:27 · Branch: cto/prd-uppdragsytan-8-4-slutkopian-fryses-fore-stangningen-och--9424 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 8-4-slutkopian-fryses-fore-stangningen-och-fardigstalls-efter-avslutet: # Story 8.4: Slutkopian fryses före stängningen och färdigställs efter avslutet Status: ready-for-dev <!-- Kodbas: redov

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 8.4: Slutkopian fryses före stängningen och färdigställs efter avslutet

Status: ready-for-dev

<!-- Kodbas: redovisning (kedjan cto). Epic 8, fjärde berättelsen. Story key: 8-4-slutkopian-fryses-fore-stangningen-och-fardigstalls-efter-avslutet · Story ID: 8.4 · Skapad 2026-12-03 med BMAD create-story i autonomt läge (YOLO). Radnumren är lästa i arbetskatalogens kopia 2026-12-03, efter att 8.1, 8.2 och 8.3 mergats. -->

## Story

As a David,
I want att avslutet fryser och köar registrets slutkopia och att den skrivs efteråt utan att jag gör något,
so that det avslutade uppdraget har sin slutliga registerkopia i spärrmappen utan efterarbete.

**Krav:** FR-8 (den redan köade slutkopian får färdigställas), FR-11 (slutkopian med fryst innehåll) och NFR-3. **Beror på:** Story 3.3, 3.4, 3.6, 8.1 och 8.3, som alla är done. Kriterierna flyttades hit ur 8.1 vid correct-course 2026-11-30 med oförändrad lydelse. Underlaget är bilaga B i 8.1:s sprint-change-proposal, här omläst mot koden. **Storleken:** fyra uppgifter efter ingången (slutkopian i avslutet, triggerns undantag, kvittensen med svepet och dokumentationen). Bygget ger 17 nya fall i en ny provfil, en migration, fyra ändrade tjänstfiler och sex uppräknade ändringar i fem befintliga provfiler. **Bygget** sker i en kopia och driftsätts först efter godkänd code-review. Varje uppgift och varje kriterium visas där med vitest-fall.

## Förkrav

Raderna `ändras` och `läses` finns i kopian (Glob 2026-12-03), och de två raderna `ny` finns inte. Migrationens nummer är platshållaren `<NNNN>` först i filnamnet, och Task 0.3 räknar ut det. Den högsta migrationen i dag är 0105. Blocket deklarerar bara prov som är GRÖNA, eftersom förkontrollens K4 fäller varje annat läge i kedjan cto. Urvalet och baslinjen står i Dev Notes, «Urval, baslinje och drift».

```förkrav
fil: server/migrations/<NNNN>_slutkopians_undantag.sql ny
fil: server/test/uppdragsytan-slutkopian.test.ts ny
fil: server/src/services/uppdragAvslut.ts ändras
fil: server/src/services/uppdragBeslut.ts ändras
fil: server/src/services/uppdragReferens.ts ändras
fil: server/src/services/uppdragSvep.ts ändras
fil: server/test/uppdragsytan-mandat.test.ts ändras
fil: server/test/uppdragsytan-undantag.test.ts ändras
fil: server/test/uppdragsytan-avslutsregel.test.ts ändras
fil: server/test/uppdragsytan-avslutslaset.test.ts ändras
fil: server/test/uppdragsytan-svep.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/ARKITEKTUR.md ändras
fil: docs/STATUS.md ändras
fil: server/migrations/0068_uppdragsytan.sql läses
fil: server/migrations/0098_registerkopia.sql läses
fil: server/migrations/0104_avslut.sql läses
fil: server/src/services/uppdragRegister.ts läses
fil: server/src/services/uppdragKontrakt.ts läses
fil: server/src/actions/registry.ts läses
fil: server/src/db/tx.ts läses
fil: server/src/db/migrate.ts läses
fil: server/test/helpers.ts läses
fil: server/test/uppdragsytan-avslut.test.ts läses
fil: server/test/uppdragsytan-registerkopia.test.ts läses
fil: server/test/uppdragsytan-drive-ko.test.ts läses
fil: server/test/uppdragsytan-referens.test.ts läses
fil: server/test/uppdragsytan-statusbyte.test.ts läses
fil: server/test/uppdragsytan-beslut.test.ts läses
fil: server/test/uppdragsytan-sparrar.test.ts läses
fil: server/test/uppdragsytan-signalunderlag.test.ts läses
fil: docs/byggen/prd-uppdragsytan-8-1-avslutet-laser-historiken-och-slutkopian-fardigstalls-anda.md läses
fil: docs/byggen/prd-uppdragsytan-8-3-avslutet-laser-hela-historiken-ocksa-anteckningarna.md läses
fil: docs/project-context.md läses
prov: svepet berörs GRÖN
prov: beslutsverkstallning berörs GRÖN
prov: ovrigtforslag berörs GRÖN
prov: flerbolag berörs GRÖN
kontrakt: uppdragsytan fil server/src/services/uppdragSvep.ts prov svepet
tjanst: 127.0.0.1:5433 vitest kör proven mot testdatabasen i Postgres
```

## Acceptance Criteria

Kriterierna är ordagranna ur epics.md (rad 3374–3392). Under varje kriterium står mekanismen och den ändliga fallistan. Fallen beskrivs i Dev Notes, «Fallen». Inget prov letar efter «varje form».

1. **Given** att alla leverabler står i `godkand`
   **When** `avsluta_uppdrag` (`sensitive`) godkänns i undantagsvyn
   **Then** fryser verkställigheten slutkopians innehåll som en ny version i `uppdrag_registerkopia` med sin hash och köar slutkopian i samma transaktion, före stängningen, och skriver `uppdrag_beslut`.
   - **Mätbart:** mekanismen är en enda väg in i en fast ordning. `avslutaUppdrag` låser i verkställighetens transaktion projektraden och avtalen och prövar regeln. För varje avtal skriver den listan och auditraden och anropar `koaRegisterkopia(client, companyId, a.id)`. Sist stänger den med `setProjectStatus`. `koaRegisterkopia` är den enda koden som skriver i `uppdrag_registerkopia`. Triggern fäller en INSERT efter stängningen, så en version som finns skrevs före den. Beslutsradens `handling` bär per avtal `slutkopia: { registerkopia_id, registerversion, registerhash }`. Fallen är SK a–d.
2. **Given** triggerns snäva undantag
   **When** svepet kvitterar slutkopian på ett stängt uppdrag
   **Then** får bara köpostens `ko_status`, `ko_fel`, `forsok` och `extern_id` uppdateras, och bara för registerkopian
   **And** den frysta historiken ändras inte.
   - **Mätbart:** mekanismen är en tillåtelselista med fyra kolumner i `vagrar_skrivning_pa_avslutat()`. På ett stängt uppdrag släpps en rad igenom bara när fyra villkor gäller: tabellen är `uppdrag_referens`, operationen är UPDATE, den gamla raden har `registerkopia_id`, och raden är lika före och efter när de fyra kolumnerna tagits bort. Allt annat fälls som förut. Kvittensen på ett stängt uppdrag skriver bara de fyra kolumnerna, aldrig `status`. Fallen är UN a–d (UN b är en sluten lista med åtta former), SV b, SV d och SV e.
3. **Given** arbetslistan
   **When** svepet körs efter avslutet
   **Then** tar den med köade kopior för stängda uppdrag men inga referenser att verifiera, och slutkopian skrivs utan handpåläggning
   **And** kön syns bara på driftytan.
   - **Mätbart:** `drive_ko` blir `hamtaDriveKo(client, companyId)` utan filtret på öppna avtal. Referenserna att verifiera står kvar filtrerade på öppna avtal. En rapport mot ett stängt uppdrag går till kvittensen när köposten har version, och annars hoppas den som i dag. «Kön» är köpostens läge och fel, `ko_status` och `ko_fel` (FR-11). Mekanismen är att ingen vy läser dem, och det ändras inte: vyfilerna nämner inte namnen (registerkopiaprovets V1-vakt, oförändrad), och Kontraktet visar köposten bara som dokumentpekare. Typen `Dokumentpekare` (uppdragKontrakt.ts rad 76–85) saknar köfälten. Pekaren med platshållaren och sitt `status` är Story 3.3:s dokumentväg, inte kön, och står kvar. Provet öppnar en sluten lista med fem sidor och letar efter tre bestämda strängar, med Kontraktets pekare som positiv kontroll. Fallen är SV a, SV f, SV g och SV h.
4. **Given** en köad slutkopia på ett stängt uppdrag
   **When** Drive-skrivningen misslyckas, servern och Hermes startas om och nästa svep körs
   **Then** skrivs slutkopian ur sitt frysta innehåll och sin hash, aldrig ur en ny rendering
   **And** den frysta historiken ändras inte, och ingen handpåläggning eller fråga till David behövs
   **And** går svaret förlorat efter en lyckad skrivning kvitteras slutkopian ur filens versionsmärkning utan en andra kopia (Story 3.4).
   - **Mätbart:** arbetslistan bär versionens text och hash ur `uppdrag_registerkopia`, och `hamtaDriveKo` ändras inte. Svepet renderar på två vägar, `frysOversattaKoposter(client, companyId, oppna)` för öppna avtal och de mottagna mandat som `verkstallMottagnaBeslut` verkställer (efter Task 1 också avslutet). Mekanismen är triggern: en ny version på ett stängt uppdrag fälls och rullas tillbaka, oavsett väg. Servern håller inget kötillstånd i minnet, så omstarten prövas som nya transaktioner mot samma databas. En upprepad kvittens `skriven` med samma fil-id ändrar ingenting. Hermes märkning av filen hör till Story 3.4 och prövas i drif
```

## Utfall
Tester: 244 passed | 1 skipped (245) · Granskning: GODKANT | Alla acceptanskriterier är implementerade, föregående varvs SQL-fel är åtgärdat och inga kvarstående fynd har identifierats. · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **gpt-6.1-sol** (RESERVVAG - forstahandsvalet hade natt sitt tak)
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5 och gpt-6.1-sols arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
