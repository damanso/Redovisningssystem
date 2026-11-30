# PRD-bygget crm 9-1-en-person-kopplas-till-ett-uppdrag-med-en-roll — PRD crm 9-1-en-person-kopplas-till-ett-uppdrag-med-en-roll: # Story 9.1: En person kopplas till ett 

Datum: 2026-11-30 05:54 · Branch: cto/prd-crm-9-1-en-person-kopplas-till-ett-uppdrag-med-en-roll-9401 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 9-1-en-person-kopplas-till-ett-uppdrag-med-en-roll: # Story 9.1: En person kopplas till ett uppdrag med en roll Status: ready-for-dev <!-- Note: Validation is optional. Run

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 9.1: En person kopplas till ett uppdrag med en roll

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

Kodbas: redovisning · Täcker: FR-42 (en person i `crm.people` kan kopplas till ett uppdrag med en roll ur den slutna listan) · Beror på: 4.3 (personhuvudet), `done` och byggd i kopian (Uppgift 0 prövar det). Spärren i CLAUDE.md gäller 9.2, inte den här berättelsen (epics.md, Epik 9, «Uppdragsytans villkor»).

## Story

Som David
vill jag kunna koppla en person i en relation till ett uppdrag som godkännare, styrgrupp, leverantörsmotpart, referens eller intern,
så att systemet känner människorna kring varje uppdrag och inte bara deras namn som text.

## Förkrav

Blocket nedan är berättelsens hela yta. Sökvägarna är relativa kedjans bas (redovisningens repo). Sex saker om formen:

- **Inga rader för planeringens filer.** Kedjan bygger i ett arbetsträd från main, där `_bmad-output` saknas, och förkontrollens K3 gör en fil-rad för planeringens filer RÖD. PRD:n, epics, arkitekturen, UX-specifikationen, underlaget och berättelse 4.3 nämns därför bara i References, utan kodformat, och det bygget behöver ur dem står avskrivet i Dev Notes.

- **Inga beroenderader.** Förkontrollens K5 läser för redovisningen bara manifestet i repots översta katalog, där inga paket står, så varje beroende-rad blir RÖD. Berättelsen lägger inget paket till: zod, pg, vitest och supertest finns redan i serverns manifest.
- **Inga kontraktsrader.** Den nya tabellens främmande nyckel pekar på `contracts (id, company_id)`. Arkitekturen räknar `contracts` till uppdragsytan, men nyckeln `contracts_id_company_uk` finns sedan migration 0064, och berättelsen ändrar varken tabellen, dess rättigheter eller någon av uppdragsytans åtgärder. Den läser bara `contracts.id`, `contracts.name` och projektets namn. Förkontrollens kontraktsformer (`schema` för statefiler i JSON, `funktion` för Hermes kod) passar inte en databasnyckel i redovisningen. Därför står ingen kontraktsrad här. Nyckeln vaktas av uppdragsytans eget prov, som står som berört och grönt (Dev Notes, «Regressionsytan»). Samma nyckel är relationsdatans andra väg in i bokföringen. Strukturprovet B8 i `server/test/crm-sfar.test.ts` tillåter i dag bara kundkopplingen och fäller en ny nyckel «tills bokföringsgränsen täcker den också». Berättelsen låter därför gränsen täcka nyckeln och ändrar B8 i samma uppgift (Dev Notes, «Bokföringsgränsen»). Därför står `server/test/crm-sfar.test.ts` som `ändras` och provet som `ändras GRÖN`.
- **Inga kommandon.** Byggaren har bara Read, Glob, Grep, Write, Edit och TodoWrite (underlaget om kedjans förmågor: kedjan cto kan inte köra kommandon). Kedjan kör typkontrollen, bygget och hela vitest-sviten efter utvecklarens sista ändring, och ett rött prov kommer tillbaka som fixrunda.
- **Proven.** Raderna `prov:` är vitest-filer i `server/test/`. Det nya provet ska bli GRÖNT. De berörda är de prov vars läsning når något berättelsen ändrar: en ändrad fil, varje åtgärd i registret (svep över `ACTIONS` eller manifestet), varje tabell i katalogen, källtext som de nya namnen hamnar i, eller en väg som går genom `mergePeople` (Dev Notes, «Regressionsytan»). Prov som sveper `server/src` efter namn berättelsen inte inför står inte här. Inga rader för Hermes prov (Dev Notes, «Baslinjen»).
- **Tjänsten** är testdatabasen som kedjan cto kör sviten mot. Proven får nå just den adressen.

```förkrav
fil: server/migrations/0103_crm_contract_roles.sql ny
fil: server/src/services/crmContractRoles.ts ny
fil: server/test/crm-contract-roles.test.ts ny
fil: server/src/actions/registry.ts ändras
fil: server/src/services/crmMerge.ts ändras
fil: server/src/http/view/routes.ts ändras
fil: server/src/http/view/html.ts ändras
fil: server/src/lib/crmRules.ts ändras
fil: server/src/services/crmSfar.ts ändras
fil: server/src/services/crmSfarByte.ts ändras
fil: server/test/crm-sfar.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/src/actions/execute.ts läses
fil: server/src/http/middleware/errorHandler.ts läses
fil: server/migrations/0088_crm_privat_via_personen.sql läses
fil: server/migrations/0089_crm_privat_person_utanfor_kunden.sql läses
fil: server/src/services/crmRelations.ts läses
fil: server/src/services/gdpr.ts läses
fil: server/src/services/contracts.ts läses
fil: server/src/lib/errors.ts läses
fil: server/src/lib/validation.ts läses
fil: server/src/db/migrate.ts läses
fil: server/src/db/tx.ts läses
fil: server/src/db/pool.ts läses
fil: server/migrations/0052_crm_schema.sql läses
fil: server/migrations/0061_crm_person_distinctions.sql läses
fil: server/migrations/0064_avtal_och_avtalsdelar.sql läses
fil: server/migrations/0087_crm_sfar_och_roll.sql läses
fil: server/migrations/0096_crm_deal_snapshots.sql läses
fil: server/kontrakt/navigation.v1.json läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/test/globalSetup.ts läses
fil: server/vitest.config.ts läses
fil: server/test/crm-deals.test.ts läses
fil: server/test/crm-thread-paging.test.ts läses
fil: server/test/statusetiketter.test.ts läses
fil: server/test/rls-katalog.test.ts läses
fil: server/test/sandvagHelper.ts läses
fil: server/test/crm-sandvag.test.ts läses
fil: server/test/crm-views.test.ts läses
fil: server/test/crm-rules.test.ts läses
fil: server/test/crm-cadence-merge-search.test.ts läses
fil: server/test/crm-status-link.test.ts läses
fil: server/test/crm-sfar-3.test.ts läses
fil: server/test/gdpr.test.ts läses
fil: server/test/crm-gdpr-replay.test.ts läses
fil: server/test/vy-kansliga-knappar.test.ts läses
fil: server/test/crm-read-scope.test.ts läses
fil: server/test/manniskosparr.test.ts läses
fil: server/test/uppdragsytan-schema.test.ts läses
fil: server/test/uppdragsytan-tomlagesgrammatik.test.ts läses
fil: server/test/crm-design-parity.test.ts läses
fil: server/test/actions.test.ts läses
fil: server/test/forslagskort-klartext.test.ts läses
fil: server/test/migrate.test.ts läses
fil: server/test/crm-event-provenance.test.ts läses
fil: server/test/steering-liquidity.test.ts läses
fil: server/test/draft-delete.test.ts läses
fil: server/test/fakturanummer-samtidighet.test.ts läses
fil: server/test/payroll-tax-dublett.test.ts läses
fil: server/test/uppdragsytan-ytorna.test.ts läses
fil: server/test/uppdragsytan-beslut.test.ts läses
fil: server/src/services/crmPrivat.ts läses
fil: server/src/services/crmStadning.ts läses
fil: server/test/crm-stadning.test.ts läses
fil: server/test/party-update.test.ts läses
fil: server/test/uppdragsytan-mandat.test.ts läses
fil: server/test/bakvag.test.ts läses
fil: server/test/forslagskort-beslut.test.ts läses
fil: server/test/crm-schema.test.ts läses
fil: server/test/uppdragsytan-registerkopia.test.ts läses
fil: server/test/uppdragsytan-komplettering.test.ts läses
fil: server/test/arende-projektkoppling.test.ts läses
fil: docs/project-context.md läses
fil: docs/ARKITEKTUR.md läses
fil: CLAUDE.md läses
prov: crm-contract-roles nytt GRÖN
prov: statusetiketter berörs GRÖN
prov: rls-katalog berörs GRÖN
prov: crm-sandvag berörs GRÖN
prov: crm-thread-paging berörs GRÖN
prov: crm-views berörs GRÖN
prov: crm-rules berörs GRÖN
prov: crm-cadence-merge-search berörs GRÖN
prov: crm-status-link berörs GRÖN
prov: crm-sfar ändras GRÖN
prov: crm-sfar-3 berörs GRÖN
prov: gdpr berörs GRÖN
prov: crm-gdpr-replay berörs GRÖN
prov: vy-kansliga-knappar berörs GRÖN
prov: crm-read-scope berörs GRÖN
prov: manniskosparr berörs GRÖN
prov: actions berörs GRÖN
prov: forslagskort-klartext berörs GRÖN
prov: migrate berörs GRÖN
prov: crm-deals berörs GRÖN
prov: crm-event-provenance berörs GRÖN
prov: crm-design-parity berörs GRÖN
prov: steering-liquidity berörs GRÖN
prov: draft-delete berörs GRÖN
prov: fakturanummer-samtidighet berörs GRÖN
prov: payroll-tax-dublett berörs GRÖN
prov: uppdragsytan-schema berörs GRÖN
prov: uppdragsytan-tomlagesgrammatik berörs GRÖN
prov: uppdragsytan
```

## Utfall
Tester: 237 passed | 1 skipped (238) · Granskning: GODKANT | Alla fem acceptanskriterier är implementerade; granskningen identifierade inga belagda fel i ändringen. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
