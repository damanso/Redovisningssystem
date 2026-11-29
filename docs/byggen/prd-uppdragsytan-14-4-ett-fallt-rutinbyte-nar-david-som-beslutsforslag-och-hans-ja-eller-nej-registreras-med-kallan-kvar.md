# PRD-bygget uppdragsytan 14-4-ett-fallt-rutinbyte-nar-david-som-beslutsforslag-och-hans-ja-eller-nej-registreras-med-kallan-kvar — PRD uppdragsytan 14-4-ett-fallt-rutinbyte-nar-david-som-beslutsforslag-och-hans-ja-eller-nej-registr

Datum: 2026-11-29 01:03 · Branch: cto/prd-uppdragsytan-14-4-ett-fallt-rutinbyte-nar-david-som-besl-9386 · Kalla: 02-Områden/hermes/uppdragsytan-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD uppdragsytan 14-4-ett-fallt-rutinbyte-nar-david-som-beslutsforslag-och-hans-ja-eller-nej-registreras-med-kallan-kvar: # Story 14.4: Ett fällt rutinbyte når David som beslutsförslag, och hans ja eller nej registreras med källan kvar Status

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 14.4: Ett fällt rutinbyte når David som beslutsförslag, och hans ja eller nej registreras med källan kvar

Status: ready-for-dev

<!-- Kodbas: redovisning (kedjan cto). Krav: FR-13 (sista meningen), FR-40, FR-41, NFR-4. Regression: FR-40 (tystnadsregeln) och FR-12 (de tre människospärrade åtgärderna). Beror på: Story 14.1 (done; regeln, migration 0101, `registreraRutinstatus` och `skrivKallhandelse` finns i arbetskatalogens kopia). Story key: 14-4-ett-fallt-rutinbyte-nar-david-som-beslutsforslag-och-hans-ja-eller-nej-registreras-med-kallan-kvar. Skapad av create-story 2026-11-28 i #yolo-läge mot koden i arbetskatalogens kopia av redovisningen. -->

## Story

Som David,
vill jag att ett statusbyte som rutinregeln håller tillbaka når mig som ett färdigt beslutsförslag där jag avgör det som kräver mitt mandat,
så att jag kan säga ja eller nej utan att själv leta upp handlingen och utan att källan tappas.

## Förkrav

Blocket räknar upp allt bygget kräver. Varje rad med läget `ändras` eller `läses` finns i arbetskatalogens kopia (kontrollerat med Glob och ls 2026-11-28). Berättelsen skapar en ny fil, provfilen. Ingen migration behövs: `uppdrag_beslut` tillåter redan källtypen `koforslag` (0080), och händelsetabellens villkor tillåter redan formen människa med källhändelse och referens (0101, Story 14.1 B21).

```förkrav
fil: server/src/lib/rutinregel.ts ändras
fil: server/src/services/uppdragStatus.ts ändras
fil: server/src/services/uppdragBeslut.ts ändras
fil: server/src/services/uppdragUndantag.ts ändras
fil: server/src/services/approvalSummary.ts ändras
fil: server/src/http/view/undantagsvyn.ts ändras
fil: server/src/actions/registry.ts ändras
fil: server/test/uppdragsytan-rutinforslag.test.ts ny
fil: server/test/uppdragsytan-rutinstatus.test.ts ändras
fil: server/test/uppdragsytan-mandat.test.ts ändras
fil: server/test/forslagskort-klartext.test.ts ändras
fil: server/test/uppdragsytan-undantag.test.ts ändras
fil: server/test/uppdragsytan-ovrigt.test.ts ändras
fil: server/test/uppdragsytan-overlamning.test.ts ändras
fil: server/test/undantagsvynHelper.ts ändras
fil: server/test/undantagsvynRigg.ts ändras
fil: server/test/uppdragsytan-undantagsvyn.test.ts ändras
fil: server/test/uppdragsytan-undantagsvyn-mobil.test.ts ändras
fil: docs/ARKITEKTUR.md ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/src/actions/execute.ts läses
fil: server/src/services/approvals.ts läses
fil: server/src/services/auditService.ts läses
fil: server/src/services/uppdragSignal.ts läses
fil: server/src/services/uppdragOvrigt.ts läses
fil: server/src/services/uppdragReferens.ts läses
fil: server/src/services/uppdragLage.ts läses
fil: server/src/services/uppdragSvep.ts läses
fil: server/src/config.ts läses
fil: server/tsconfig.json läses
fil: server/kontrakt/navigation.v1.json läses
fil: server/src/http/view/routes.ts läses
fil: server/src/http/middleware/authenticate.ts läses
fil: server/src/lib/beslutsunderlag.ts läses
fil: server/src/lib/bedomningsbegaran.ts läses
fil: server/src/lib/referens.ts läses
fil: server/src/lib/lasvarde.ts läses
fil: server/src/lib/validation.ts läses
fil: server/src/lib/errors.ts läses
fil: server/src/db/tx.ts läses
fil: server/migrations/0080_uppdrag_beslut.sql läses
fil: server/migrations/0101_rutinstatus.sql läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/uppdragImportHelper.ts läses
fil: server/test/fixtures/leveranskontrakt-nvr-001.ts läses
fil: server/test/beslutsunderlagHelper.ts läses
fil: server/test/ovrigtHelper.ts läses
fil: server/test/uppdragsytan-beslut.test.ts läses
fil: server/test/uppdragsytan-lagets-delar.test.ts läses
fil: server/test/uppdragsytan-komplettering.test.ts läses
fil: server/test/uppdragsytan-statusbyte.test.ts läses
fil: server/test/uppdragsytan-faktureringsunderlag.test.ts läses
fil: server/test/uppdragsytan-troskelmandat.test.ts läses
fil: server/test/uppdragsytan-tillagg.test.ts läses
fil: server/test/uppdragsytan-registerkopia.test.ts läses
fil: server/test/uppdragsytan-utskick.test.ts läses
fil: server/test/utskickHelper.ts läses
fil: server/test/sandvagHelper.ts läses
fil: server/test/crm-sandvag.test.ts läses
fil: server/test/steering-liquidity.test.ts läses
fil: server/test/vy-kansliga-knappar.test.ts läses
fil: server/test/mcp.test.ts läses
fil: server/test/party-update.test.ts läses
fil: server/vitest.config.ts läses
fil: server/package.json läses
fil: docs/project-context.md läses
fil: CLAUDE.md läses
prov: beslutsverkstallning berörs GRÖN
prov: designparitet berörs GRÖN
prov: flerbolag berörs GRÖN
prov: handgrepp berörs GRÖN
prov: kontrollytan berörs GRÖN
prov: manniskosparr berörs GRÖN
prov: svepet berörs GRÖN
prov: uppdragstackning berörs GRÖN
tjanst: 127.0.0.1:5433 vitest kör proven mot testdatabasen i Postgres 16
```

Berättelsens egna prov är vitest-filer i `server/test` och står som `fil:`-rader: den nya provfilen har läget `ny`, provfilerna och hjälparna där en befintlig assertion följer det nya slaget eller den nya åtgärden har läget `ändras` (Dev Notes, «Befintliga prov som följer förslaget»), och regressionsfilerna har läget `läses`. `prov:`-raderna är Hermes prov. De körs av Hermes provvakt på dess eget schema, inte av kedjans `npm test` (Dev Notes, «Kedjan kontrollerar i drift»).

- **Baslinjen.** Provvaktens senaste bokförda körning (tillståndsfilen i Hermes hemkatalog, körningen 2026-11-28 kl. 06.30) lästes 2026-11-28 med fältet `lage` per prov. Tjugo prov är inte GRÖNA. Källtexten i arbetskatalogens kopia av Hermes prov söktes efter berättelsens moduler som hela ord (uppdragStatus, uppdragBeslut, uppdragUndantag, approvalSummary, undantagsvyn, registry, rutinregel, MCP_ACTIONS, ARKITEKTUR och STATUS). Fyra av de icke-GRÖNA träffar: bmadglidning (RÖD), continuityvakt (KUNDE_INTE), overlamningsregister_fr6 (RÖD) och scope_grind (RÖD), samma fyra som i Story 14.1. Dessutom kör modulprov (KUNDE_INTE) `npm test -- uppdragsytan` och alltså också den nya provfilen.
- **De fem raderna står inte i blocket.** Kodbasen är redovisning, så kedjan cto bygger berättelsen, och förkontrollens K4 fäller varje `prov:`-rad som inte är GRÖN i en annan kedja än hermes (Hermes förkontroll, funktionen `_k4`: `slag == 'nytt' or u['kedja'] != 'hermes'` ger RÖD; underlaget kedjans-formagor, kedjan cto: nytt_prov_ej_gront nej, och K9 gäller inte kedjan cto). Uppdragets regel om sådana rader och K4 går inte att uppfylla samtidigt. Valet följer Story 14.1 och 4.1–4.4: raderna utelämnas och redovisas här. Berättelsen gör inte proven röda och ska inte göra dem gröna: inget av dem prövar rutinvägen eller undantagsvyn.
- **De GRÖNA raderna** är prov som läser det berättelsen ändrar, alla GRÖNA i samma körning: beslutsverkstallning läser `MANDATATGARDER` ur releasens tjänst för beslutsraden med en tolkare som kräver att listan står på en rad; designparitet läser undantagsvyns `data-postslag`; flerbolag kräver `company_id` i varje mallsträng mot en `uppdrag_`-tabell i tjänstfilerna; handgrepp och manniskosparr läser registret (blocket för varje åtgärd, där texten `kravManniska: true` sätter flaggan också i en kommentar); svepet läser registret; kontrollytan och uppdragstackning läser undantagsvyns tjänst (`MANDATKALLOR`, `TACKNING_MAX_ALDER_MIN`), och kontrollytan har dessutom en egen lista över köburna postslag (Dev Notes, «Utanför bygget»).
- **Inga `kontrakt:`-rader.** Den nya åtgärden är ett nytt namn i registret som Hermes inte anropar (bara redovisningens rutinväg köar den), vyns rutter är oförändrade, och förkontrollens K8 fäller kontraktsrader i kedjan cto när kontraktsprovet inte är ett Hermes-prov i basen. Åtgärdens form står i `docs/MCP_ACTIONS.md`, och fallen i den nya provfilen håller den.
- **Inga `beroende:`-, `kommando:`-, `kraver:`- eller `namner:`-rader.** Inget paket tillkommer, kedjan cto ger inte byggaren förmågan att köra kommandon som grind (kedjans förmågor, kommando nej), bygget skriver bara filer i kopian, och ordregelns fyr
```

## Utfall
Tester: 228 passed (228) · Granskning: GODKANT | Alla sex acceptanskriterier är implementerade och föregående varvs tre fynd är åtgärdade; inga kvarstående fynd har identifierats. · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
