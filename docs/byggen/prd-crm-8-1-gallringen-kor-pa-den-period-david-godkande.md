# PRD-bygget crm 8-1-gallringen-kor-pa-den-period-david-godkande — PRD crm 8-1-gallringen-kor-pa-den-period-david-godkande: # Story 8.1: Gallringen kör på den period D

Datum: 2026-11-30 01:57 · Branch: cto/prd-crm-8-1-gallringen-kor-pa-den-period-david-godkande-9398 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 8-1-gallringen-kor-pa-den-period-david-godkande: # Story 8.1: Gallringen kör på den period David godkände Status: ready-for-dev <!-- Note: Validation is optional. Run va

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 8.1: Gallringen kör på den period David godkände

Status: ready-for-dev

<!-- Note: Validation is optional. Run validate-create-story for quality check before dev-story. -->

## Story

Som David,
vill jag att ett gallringsförslag bär den period jag såg när jag tryckte, och att godkännandet aldrig raderar enligt en annan period,
så att en ändrad period mellan förslag och godkännande aldrig raderar mer än jag godkänt.

Kodbas: redovisning (kedjan cto) · Täcker: FR-34 (perioden i månader, tomt stänger av, aldrig på gissad period, raderingen känslig i Att göra, godkännandet binder den synliga perioden, omfattningen enligt kontraktet), NFR-5 (gallring aldrig på gissad period; reasoning-fält överlever inte sin gallring) och NFR-3 (`purge_crm_data` är `sensitive`) · Beror på: — · Arkitektur: A-3 «Gallringens bindning och källidentitet», bindning genom frysning (vyn köar `purge_crm_data` med bolagets period vid POST:en, utan policy ingen kö; kortet visar *Perioden har ändrats*; *Godkänn* står kvar) · UX: K13 (gallringskortet) och Resa 11 · Davids svar 2026-10-16 på PRD fråga 10: «Ja» — godkännandet som binder den period han ser räcker, och `set_crm_retention` förblir `write`. Källidentiteten (paret källsystem + källnyckel i pekarrensningen) är berättelse 8.2 och byggs inte här.

## Förkrav

Bygget ändrar en POST-rutt och Att göra-kortets rendering i vyn, gallringsgrenen i godkännandekortets tjänst och två rena hjälpare i CRM-reglerna (en ny felkonstant och periodtexten, som flyttas dit ur vyn). Det skriver en ny provfil, ändrar förutsättningen i ett befintligt prov och utökar maskprovets textlista i ett annat, lägger ett avsnitt i `docs/MCP_ACTIONS.md` och en sessionsrad i `docs/STATUS.md`. Ingen migration, ingen ny åtgärd, inget ändrat schema (`purge_crm_data` har redan det valfria fältet `older_than_months`), ingen ny CSS-klass och ingen ändring i `purgeCrmData`. Bygget kräver ingen förmåga utöver kedjans: inget kommando, inget nät, inget nytt beroende och ingen ny tjänst. Sökvägarna är relativa kedjans bas (repots katalog /opt/redovisning).

```förkrav
fil: server/src/http/view/routes.ts ändras
fil: server/src/services/approvalSummary.ts ändras
fil: server/src/lib/crmRules.ts ändras
fil: server/test/crm-retention-binding.test.ts ny
fil: server/test/vy-kansliga-knappar.test.ts ändras
fil: server/test/forslagskort-klartext.test.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: docs/STATUS.md ändras
fil: server/src/services/crmRelations.ts läses
fil: server/src/services/timeProposals.ts läses
fil: server/src/actions/registry.ts läses
fil: server/src/actions/execute.ts läses
fil: server/src/http/routes/actions.ts läses
fil: server/src/http/routes/companies.ts läses
fil: server/src/http/view/html.ts läses
fil: server/src/db/tx.ts läses
fil: server/test/helpers.ts läses
fil: server/test/env.ts läses
fil: server/test/setup.ts läses
fil: server/vitest.config.ts läses
fil: server/tsconfig.test.json läses
fil: server/test/crm-retention-ui.test.ts läses
fil: server/test/crm-schema.test.ts läses
fil: server/test/crm-review-fixes.test.ts läses
fil: server/test/tidsforslag.test.ts läses
fil: docs/crm/API_KONTRAKT.md läses
fil: docs/project-context.md läses
fil: CLAUDE.md läses
tjanst: 127.0.0.1:5433 vitest kör provfilerna mot den stående testdatabasen
```

- **Tjänsten** är testdatabasen som kedjan cto kör hela sviten mot. Underlaget om kedjans förmågor säger att proven får nå just den adressen. Utvecklarens sandlåda når den ofta inte, och det är aldrig ett HALT-skäl (Tasks, «Utan kommandon»).
- **Inga kommandon.** Kedjan cto ger byggaren verktygen Read, Glob, Grep, Write, Edit och TodoWrite och ingen kommandoförmåga. Kedjan kör själv `npm ci`, typkontrollen (båda tsconfig-filerna), bygget och hela testsviten efter din sista ändring.
- **Inga beroenderader.** Provfilen använder vitest, supertest och pg, som server-arbetsytan redan har. Förkontrollens K5 läser rotmanifestet, som bara har `workspaces`, så en beroenderad hade blivit RÖD utan att skydda något. Bygget lägger inget paket.
- **Inga prov-rader, och baslinjen.** Provvaktens statefil (provvakt.json i Hermes state-katalog) gick att läsa; senaste bokförda körningen är 2026-11-29 06.30. Byggslingans urval är proven direkt under prov/ vars källtext nämner en ändrad eller ny modul som helt ord. Av de ändrade modulerna nämns `routes` av bmadglidning (RÖD sedan 2026-10-13) och `STATUS` av overlamningsregister_fr6 (RÖD) och continuityvakt (KUNDE_INTE); `approvalSummary`, `crmRules`, `MCP_ACTIONS`, `crm-retention-binding`, `vy-kansliga-knappar` och `forslagskort-klartext` nämns av inget prov. Raderna står inte i blocket, med samma skäl som i 5.1, 5.5, 5.7 och 5.9: förkontrollens K4 fäller i varje kedja utom hermes varje prov-rad som inte är GRÖN, och K9 gäller inte i kedjan cto, som prövar baslinjen i själva bygget. Ingen av de tre provens röda läge beror på den här berättelsen: bmadglidning nämner routes-filen bara som exempel på en omätbar sökväg, och continuityvakt läser bara talen i huvudet ovanför «Sessionslogg» i `docs/STATUS.md`, som bygget inte rör (Dev Notes, «Baslinjen»).
- **Planeringsfilerna står inte i blocket.** Berättelsen läser epics.md, prd.md, architecture.md, ux-design-specification.md, underlagen kodgranskning.md, davids-svar.md och kedjans-formagor.md och berättelserna 8.3 och 5.9, alla under _bmad-output/. Någon lärdomsfil för 8.1 finns inte i arbetsytan. Den katalogen finns inte i kedjans bas, så en läses-rad för den blir RÖD i förkontrollens K3. De står därför utan kodformat under References.
- **Inget kontrakt.** Berättelsen läser ingen annan dels rutt, fil eller funktion. Intagets kontrakt (`docs/crm/API_KONTRAKT.md`, avsnittet «Gallring») är oförändrat: `purge_crm_data` har samma schema, och vyn skickar bara ett fält som schemat redan tar.

## Acceptance Criteria

Lydelsen är epics.md:s (Story 8.1), ordagrant och numrerad; enda skillnaden är att provfilen i kriterium 5 står med full sökväg. Under varje kriterium står raden *Mätbart*: mekanismen som gör kriteriet sant genom konstruktion och den ändliga listan av fall i `server/test/crm-retention-binding.test.ts` som visar det. Varje fall har sitt namn först i titeln (F1, P1, B1, K1, O1 …). Facit står i fallen som literaler ur fixturerna, aldrig hämtat ur koden som prövas; texterna på kortet och felnotisen skrivs in som literaler i provfilen och importeras inte ur `server/src`.

1. **Given** formuläret för gallringsperiod på Relationer
   **When** David sparar ett tomt fält, ett giltigt antal månader, respektive ett ogiltigt värde (0, negativt, text)
   **Then** tomt ger perioden `null` (gallring av), ett giltigt antal sparas, och ett ogiltigt värde ger ett synligt fel utan att perioden ändras
   - *Mätbart:* Mekanismen finns och ändras inte: **en enda väg in** (POST `/relations/retention` → `runViewAction` → `set_crm_retention`, vars schema är `z.number().int().min(1).max(240).nullable()`). Vyn gör tomt till `null` och skickar allt annat som `Number(raw)`, så att schemat avvisar 0, negativa tal, decimaler och text (`NaN`) och `runViewAction` lägger formulärtexten i `?fel=`. Fall: **F1** (tomt → `null`, sidan säger *Ingen period satt*), **F2** (`84` → 84, sidan säger *84 månader (7 år)*), **F3** (de fyra ogiltiga värdena `0`, `-3`, `abc` och `12.5`, vart och ett: redirect med `fel=`, notisen på sidan, perioden fortfarande 84 och ingen ny auditrad `crm.retention_set`).

2. **Given** att ingen period är satt
   **When** Relationer renderas och någon ändå postar *Gallra nu…*
   **Then** knappen är avstängd, och POST:en köar inget förslag utan visar ett synligt fel — gallring körs aldrig på en gissad period
   - *Mätbart:* Mekanismen är **två spärrar på de två vägarna in**. Vyns väg: POST `/relations/purge` läser bolagets policy med `getRetention` innan något köas, och utan period leder den tillbaka till Relationer med felnotisen, utan att anropa `runViewAction` (ingen köpost, ingen auditrad). Åtgärdens väg (AI och API): `purgeCrmData` kastar 
```

## Utfall
Tester: 236 passed (236) · Granskning: GODKANT | Alla fem acceptanskriterier och kryssade uppgifter är implementerade; inga konkreta fel identifierades inom ändringens omfattning. · Byggforsok: 1

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): create-story high · validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
