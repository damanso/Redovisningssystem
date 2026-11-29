# PRD-bygget crm 6-3-likviditeten-de-kommande-tre-manaderna-i-styrvyn — PRD crm 6-3-likviditeten-de-kommande-tre-manaderna-i-styrvyn: # Story 6.3: Likviditeten de kommande 

Datum: 2026-11-29 19:14 · Branch: cto/prd-crm-6-3-likviditeten-de-kommande-tre-manaderna-i-styrvyn-9393 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 6-3-likviditeten-de-kommande-tre-manaderna-i-styrvyn: # Story 6.3: Likviditeten de kommande tre månaderna i styrvyn Status: ready-for-dev <!-- Skapad av create-story (BMAD v6

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 6.3: Likviditeten de kommande tre månaderna i styrvyn

Status: ready-for-dev

<!-- Skapad av create-story (BMAD v6.0.1) i autonomt läge 2026-11-29. Kodbas: redovisning. Täcker: FR-44 (visningen i styrvyn). Beror på: 6.1, 6.2, 6.5 (alla done, koden finns i arbetskopian). Validering är frivillig: kör validate-create-story före dev-story för en kvalitetskontroll. -->

## Story

Som David,
vill jag se i styrvyn den första månad saldot går under noll och hur mycket som behövs — eller att det inte kan avgöras och varför,
så att jag vet om ekonomin är flytande utan att fråga någon.

Kodbas: redovisning (projektroten, `server/` och `docs/`). Berättelsen gör två saker. En ny ren vymodul ritar likviditeten per kalendermånad (UX K11) ur svaret från `liquidityByMonth`, som 6.2 och 6.5 byggt och som läsåtgärden `liquidity_by_month` (6.6) redan returnerar. Styrvyns rutt anropar `liquidityByMonth` för samma dag som `steeringOverview` och ritar avsnittet direkt efter kostnadstäckningen (6.1). Ingen beräkning ändras, och ingen migration, åtgärd, tabell, CSS-klass eller nytt beroende tillkommer.

## Förkrav

Blocket nedan är berättelsens hela yta. Formen följer 6.1, 6.5 och 6.6, som passerat förkontrollen:

- **Inga beroenderader.** Berättelsen lägger inte till något paket. vitest, supertest och pg finns redan i serverns manifest.
- **Inga kontraktsrader.** Ett funktionskontrakt för en annan kodbas än hermes ger KUNDE_INTE. Fallen L1–L9 och S1–S3 håller löftena i stället.
- **Inga kommandon och inga förmågor.** Kedjans förmågor i underlaget säger kommando nej, så ingen uppgift och inget kriterium kräver en körning. Kedjan kör typkontrollen (båda tsconfig), bygget och hela vitest-sviten efter utvecklarens sista ändring. Kan byggaren köra kommandon i sin sandlåda (6.1:s byggare kunde) skrivs utfallet som kört; annars som läst. Byggarens verktygslista (underlaget, kedjan cto) tillåter bara `npm run typecheck` och `npm test` med argument. Byggaren får bara köra de tre körningarna i Dev Notes, «Körningarna», i just den formen, och aldrig hela sviten.
- **Proven.** Varje `prov:`-rad är ett vitest-prov och GRÖN. Kedjan cto lämnar aldrig ett prov ogrönt, och förkontrollens K4 fäller där varje rad som inte är GRÖN. Berörsraderna är de befintliga proven som läser en fil som ändras eller skapas här: styrvyns sida (HTTP), routes-modulen som källtext och källtextproven som läser varje fil under `server/src` (Dev Notes, «Regressionsytan»). Hermes egna prov körs inte av den här kedjan; se Dev Notes, «Baslinjen».

```förkrav
fil: server/src/http/view/likviditet.ts ny
fil: server/src/http/view/routes.ts ändras
fil: server/test/steering-liquidity.test.ts ändras
fil: docs/STATUS.md ändras
fil: server/src/http/view/html.ts läses
fil: server/src/http/view/kostnadstackning.ts läses
fil: server/src/services/reports.ts läses
fil: server/src/services/steering.ts läses
fil: server/src/services/taxes.ts läses
fil: server/src/domain/liquidity.ts läses
fil: server/src/domain/money.ts läses
fil: server/src/actions/registry.ts läses
fil: docs/MCP_ACTIONS.md läses
fil: server/test/helpers.ts läses
fil: server/test/crm-views.test.ts läses
fil: server/test/sandvagHelper.ts läses
fil: server/test/utskickHelper.ts läses
fil: server/test/stromnivaHelper.ts läses
fil: docs/project-context.md läses
fil: CLAUDE.md läses
prov: steering-liquidity ändras GRÖN
prov: crm-views berörs GRÖN
prov: crm-derivations berörs GRÖN
prov: entity-links berörs GRÖN
prov: crm-contractor-role berörs GRÖN
prov: radlangd berörs GRÖN
prov: vy-kansliga-knappar berörs GRÖN
prov: uppdragsytan-utskick berörs GRÖN
prov: crm-sandvag berörs GRÖN
prov: crm-deals berörs GRÖN
prov: crm-sfar-3 berörs GRÖN
prov: crm-calendar-capture berörs GRÖN
prov: kvittobilagor-lagring berörs GRÖN
prov: vat-declaration berörs GRÖN
prov: uppdragsytan-stromniva berörs GRÖN
prov: uppdragsytan-troskel berörs GRÖN
prov: uppdragsytan-troskelmandat berörs GRÖN
prov: uppdragsytan-prognosplats berörs GRÖN
prov: uppdragsytan-baselineorsak berörs GRÖN
prov: uppdragsytan-beslut berörs GRÖN
prov: uppdragsytan-eskalering berörs GRÖN
prov: uppdragsytan-faktureringsunderlag berörs GRÖN
prov: uppdragsytan-godkannandevag berörs GRÖN
prov: uppdragsytan-kontraktslivscykel berörs GRÖN
prov: uppdragsytan-registerkopia berörs GRÖN
prov: uppdragsytan-rutinforslag berörs GRÖN
prov: uppdragsytan-signalunderlag berörs GRÖN
prov: uppdragsytan-tomlagesgrammatik berörs GRÖN
prov: uppdragsytan-undantag berörs GRÖN
prov: uppdragsytan-ytorna berörs GRÖN
prov: uppdragsytan-lagets-delar berörs GRÖN
prov: uppdragsytan-lasvarde berörs GRÖN
prov: uppdragsytan-overlamning berörs GRÖN
tjanst: 127.0.0.1:5433 vitest-sviten återskapar testdatabasen ur mallen före varje fil och kör tjänsten och styrvyns sida mot riktig Postgres
```

## Acceptance Criteria

Kriterierna står som i epics.md (Story 6.3). Formen skiljer sig på två punkter, men innehållet är detsamma: provfilens kortform är utskriven från projektroten, och varje kriterium som lovar *aldrig*, *ingen*, *även när* eller *inget … döljs* bär raden **Mätbart** med mekanismen och den ändliga fallistan. Fallens id (L, S) står i Dev Notes, «Fallen» och «Fall → uppgift».

1. **Given** styrvyn med komplett underlag
   **When** den renderas
   **Then** direkt efter kostnadstäckningen står **Likviditet de kommande tre månaderna** med nyckeltalen *Första underskott* (*{månad}: {belopp}* eller *Inget underskott*) och *Behov under horisonten* (*{belopp}* eller *Inget*), och en tabell med `caption` *"De kommande tre kalendermånaderna från {datum}"* och kolumnerna *Månad* (utskriven, t.ex. *november 2026*), *Ingående medel*, *Belagda inbetalningar*, *Belagda utbetalningar* och *Utgående saldo*
   **And** negativt saldo visas med `−` som text och i den negativa formen, *varav förfallet* syns i första månaden när det finns, och en `.farskhet`-rad säger *"Kassa på 19xx per {datum} · kundfakturor och leverantörsfakturor per förfallodag · skatter per förfallodag"*.
   **Mätbart — mekanism:** *en enda renderare och en enda väg in.* `likviditet(companyId, l)` i den nya modulen `server/src/http/view/likviditet.ts` ritar hela avsnittet ur svaret från `liquidityByMonth` och räknar inget eget: nyckeltalen läser `outcome`, `first_deficit` och `need_ore`, tabellen läser bara `months`. Rutten hämtar svaret med `liquidityByMonth(client, companyId, s.as_of)`, alltså samma funktion som läsåtgärden och samma dag som kostnadstäckningen, och ritar `${likviditet(companyId, l)}` omedelbart efter `${kostnadstackning(s)}`. Saldona ritas med husets `amount(…, { signed: true, unit: false })`, som sätter U+2212 som text och klassen `amount--neg` för negativa tal. **Fallista:** L1 (nyckeltalen vid underskott), L2 (månadstabellen med caption, utskrivna månader, tecken och *varav förfallet*), L3 (färskhetsraden och länken), S1 (sidan visar renderarens fragment för funktionens svar samma dag, och mellan kostnadstäckningens fragment och likviditetens står bara blanktecken).

2. **Given** obelagda poster
   **When** styrvyn renderas
   **Then** de står i en egen tabell *Räknas inte in — saknar belagd tidpunkt* med *Källa*, *Belopp* och *Varför*, med underlagets reservation för momsnettot och restsaldot utskriven
   **And** tabellen visas även när det inte finns något underskott, så att ett lugnt svar inte döljer det som inte räknats.
   **Mätbart — mekanism:** tabellen ritas ovillkorligt, utan gren kring sig, med en rad per element i `l.not_counted` och utan filter, så att antalet rader är svarets antal (i dag alltid elva). Belopp ur `not_counted` når aldrig månadstabellen, eftersom den bara läser `months`. Reservationen skrivs ut när raden bär en (`reservation` skilt från `null`), och nästa förfallodag när `next_due_date` är satt. **Fallista:** L4 (elva rader i svarets ordning, källnamn, belopp, skäl, nästa förfallodag och reservation för `moms_26xx` och `agi_rest_2710_2730`; *9 000,00* och *2 500,00* står inte i månadstabellen; negativ kontroll utan reservation; en kopia med 
```

## Utfall
Tester: 233 passed (233) · Granskning: GODKANT | Alla fem acceptanskriterier och kryssade uppgifter har stöd i implementationen och proven; inga konkreta fynd. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
