# PRD-bygget crm 10-8-atgarderna-for-ataganden-tar-emot-och-visar-klockslaget — PRD crm 10-8-atgarderna-for-ataganden-tar-emot-och-visar-klockslaget: # Story 10.8: Åtgärderna för å

Datum: 2026-12-06 18:34 · Branch: cto/prd-crm-10-8-atgarderna-for-ataganden-tar-emot-och-visar-klo-9427 · Kalla: 02-Områden/hermes/prd/crm-1c-prd.md (fryst 29/9, Davids beslut #194)

## Mal
PRD crm 10-8-atgarderna-for-ataganden-tar-emot-och-visar-klockslaget: # Story 10.8: Åtgärderna för åtaganden tar emot och visar klockslaget Status: ready-for-dev ## Story Som David vill jag 

## PRD-kravet (ordagrant ur den frysta PRD:n) och astras kodgranskning
```
# Story 10.8: Åtgärderna för åtaganden tar emot och visar klockslaget
Status: ready-for-dev
## Story
Som David vill jag att Hermes och snabbrutan kan sätta och ta bort ett klockslag genom åtgärderna, så att klockslaget skrivs genom samma väg som resten av åtagandet. · Kodbas: redovisning (kedjan cto) · Täcker: produktägarens tillägg 2026-11-30 (prd-tillagg/crm.md rad 90), Ö85 · Beror på: 10.7
Tillagd 2026-12-06 i correct-course av 10.6, som förberedande berättelse efter 10.7: fältet i åtgärdernas strikta scheman och beskrivningen i `docs/MCP_ACTIONS.md`.
## Förkrav
```förkrav
fil: server/src/actions/registry.ts ändras
fil: docs/MCP_ACTIONS.md ändras
fil: server/test/crm-commitment-due-at.test.ts ny
fil: server/src/lib/validation.ts läses
fil: server/src/services/crmRelations.ts läses
fil: server/test/crm-commitment-times.test.ts läses
fil: server/test/uppdragsytan-luckunderlag.test.ts läses
tjanst: 127.0.0.1:5433 vitest kör provfilen mot testdatabasen
```
## Acceptance Criteria
**Given** åtgärderna `record_crm_commitment` och `update_crm_commitment`
**When** de anropas med `due_at` (ISO 8601 med tidszon), eller rättelsen med `due_at` null
**Then** sparas eller tas klockslaget bort, och `list_crm_commitments` svarar med det i fältet `due_at`
**And** ett `due_at` utan tidszon fälls med 400 av det strikta schemat, och fältet står i `docs/MCP_ACTIONS.md`
*Mätbart:* fältet finns bara i de två strikta schemana. Fallen är ett åtagande med klockslag, ett utan, en rättning med `due_at` null och ett värde utan tidszon.
**Mekanism och fallista:** `ACTIONS` i registret är den enda vägen in (REST, MCP och vyn går genom `executeAction`, R-2), och manifestet räknar upp varje åtgärds schema. Fältet läggs bara i de två `z.object({...}).strict()` och når tjänsten genom de befintliga handlarna. «Bara» prövas på manifestets ändliga lista: åtgärderna vars schema har egenskapen `due_at`, sökt rekursivt, är exakt de två. Tidszonen krävs av `IsoDateTimeSchema` (Z eller ±TT:MM). Fallen: A (Hermes, med klockslag), A rättad av Hermes med ett nytt klockslag, B (David, utan), B rättad av David med ett klockslag, C (David, med klockslag), A rättad med `due_at` null, C rättad med bara ett nytt datum, D och B:s rättning utan tidszon (en per åtgärd), grannbolagets rättning och manifestet.
## Provskelett
```provskelett
kriterium 1 | server/test/crm-commitment-due-at.test.ts | KA1.1
# Given åtgärderna record_crm_commitment och update_crm_commitment genom REST, en relation i bolaget, Davids token, en agentnyckel (Hermes) och grannbolagets token
# When i tur och ordning: Hermes sparar A med due_at 2026-12-10T00:30:00+01:00 och rättar A med due_at 2026-12-11T08:15:00+01:00, David sparar B med bara due_date 2026-12-10 och C med due_at 2027-06-10T09:00:00+02:00, David rättar A med due_at null och C med bara due_date 2027-06-12, grannbolaget rättar B med ett giltigt due_at, D sparas och B rättas med due_at 2026-12-10T09:00:00 utan tidszon, David rättar B med due_at 2026-12-11T14:00:00+01:00, och manifestet läses
# Then ger list_crm_commitments A efter varje steg (2026-12-09T23:30:00.000Z, 2026-12-10), (2026-12-11T07:15:00.000Z, 2026-12-11) och (null, 2026-12-11), Hermes rättning ger kept_human_fields [], B först (null, 2026-12-10) och efter Davids rättning (2026-12-11T13:00:00.000Z, 2026-12-11), C först (2027-06-10T07:00:00.000Z, 2027-06-10) och sedan (null, 2027-06-12); grannbolaget får 404; D och B:s rättning utan tidszon får 400 validation_error med detaljen due_at, D finns inte och B är oförändrad; och åtgärderna med egenskapen due_at är exakt de två
krav(tid(A1) == ("2026-12-09T23:30:00.000Z", "2026-12-10") and tid(A2) == ("2026-12-11T07:15:00.000Z", "2026-12-11") and behallna(A_hermes) == [] and tid(A3) == (None, "2026-12-11") and tid(B1) == (None, "2026-12-10") and tid(C1) == ("2027-06-10T07:00:00.000Z", "2027-06-10") and tid(C2) == (None, "2027-06-12") and granne == 404 and fel(D) == fel(B_fel) == (400, "validation_error", "due_at") and not finns(D) and tid(B_efter_fel) == tid(B1) and tid(B2) == ("2026-12-11T13:00:00.000Z", "2026-12-11") and sorted(med_due_at(manifest)) == ["record_crm_commitment", "update_crm_commitment"], "åtgärderna tog inte emot klockslaget rätt")
kriterium 1 | server/test/crm-commitment-due-at.test.ts | KA1.2
# Given MCP-förteckningen docs/MCP_ACTIONS.md läst ur repot
# When avsnittet «## Klockslaget på ett åtagande (crm 10.8)» tas ut till nästa rubrik på nivå två
# Then står rubriken en gång, och avsnittet nämner due_at, record_crm_commitment, update_crm_commitment, tidszon och Europe/Stockholm
krav(antal(rubrik) == 1 and all(ord in avsnitt for ord in ["due_at", "record_crm_commitment", "update_crm_commitment", "tidszon", "Europe/Stockholm"]), "fältet står inte i MCP-förteckningen")
```
## Tasks / Subtasks
- [ ] **Uppgift 1 — Fältet i de två strikta schemana** (AC: 1)
  - [ ] 1.1 Skapa `server/test/crm-commitment-due-at.test.ts` med KA1.1 enligt Dev Notes och visa det rött.
  - [ ] 1.2 `due_at` i de två schemana i `server/src/actions/registry.ts` enligt Dev Notes. KA1.1 grön.
- [ ] **Uppgift 2 — Avsnittet i MCP-förteckningen** (AC: 1)
  - [ ] 2.1 Lägg KA1.2 i provfilen och visa det rött.
  - [ ] 2.2 Avsnittet sist i `docs/MCP_ACTIONS.md` enligt Dev Notes. KA1.2 grön.
## Dev Notes
- **Det 10.7 har byggt (Beror på: 10.7):** kolumnen `due_at`, `dueFields` i `server/src/services/crmRelations.ts` (klockslaget vinner och sätter `due_date` till sitt datum i Europe/Stockholm; `due_at` null eller ett nytt datum utan klockslag tar bort det; ogiltig tid ger 400 `invalid_due_at` vid direktanrop; genom åtgärderna fäller `IsoDateTimeSchema` den först), `due_at` i `RecordCommitmentInput` och i `updateCommitment`s indata, och `c.due_at` i `listCommitments` (pg ger ett Date, JSON ger ISO 8601 med Z). Saknas något av det i kopian: HALT, bygg det inte här. Handlarna (registret rad 3101–3108 och 3134) för redan varje schemafält till tjänsten, så ingen handlare ändras. **Schemana:** `record_crm_commitment` får `due_at: IsoDateTimeSchema.optional()` efter `due_date` (rad 3080), och `update_crm_commitment` får `due_at: IsoDateTimeSchema.nullable().optional()` efter `due_date` (rad 3131), var och en med en kort kommentar: klockslaget, tjänsten sätter datumet ur det (story 10.8). Titlar och `description` ändras inte (M4 i MCP-provet låser beskrivningen ordagrant), och ingen annan åtgärd får fältet (`confirm_crm_value` och `set_crm_commitment_status` rörs inte).
- **Provfilen:** ny, med en inledande kommentar som grannfilerna och en egen `beforeAll`: två användare och bolag med `registerUser` och `createCompany`, relationen genom `upsert_crm_organization`, agentnyckeln genom `POST /api/companies/:id/agent-tokens` och REST-hjälparen `atgard()` som i `server/test/crm-commitment-times.test.ts` (rad 30–36 och 148–151). Stegen körs i skelettets ordning, och raderna läses ur `list_crm_commitments` per id efter varje steg; facit är literaler. Hermes rättar sin egen rad A, vars fält har ursprunget `ai` (agentnyckelns aktör), så vakten i `updateCommitment` släpper igenom klockslaget; Davids rättning av B kommer efter fel- och grannfallen, så att «B oförändrad» prövas mot B1. Felet ur schemat är 400 `{ error: 'validation_error', details: [{ path, message }] }`. Manifestet läses med `GET /api/companies/:id/actions` (`body.actions[].input_schema`), och egenskaperna söks rekursivt som `schemanycklar` i `server/test/uppdragsytan-luckunderlag.test.ts` (rad 34–40), fast över alla åtgärder. Förteckningen läses med `readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8')`. Databasen mockas aldrig (R-11).
- **Förteckningen:** ett nytt avsnitt sist, «## Klockslaget på ett åtagande (crm 10.8)», i husets prosa. Båda åtgärderna tar `due_at`, ISO 8601 med tidszon; utan tidszon eller med en ogiltig tidpunkt blir det 400 `validation_error` ur schemat. Rättelsen tar också `due_at: null`. När klockslaget finns är `due_date` dess datum i Europe/Stockholm, och ett skickat datum ignoreras; `due_at:
```

## Utfall
Tester: 245 passed | 1 skipped (246) · Granskning: GODKANT | Acceptanskriteriet och de kryssade uppgifterna är uppfyllda; förra varvets valideringsfel är åtgärdat och inga nya fynd har identifierats. · Byggforsok: 2

## Modellkedja (Davids krav 17/8, reservvag 7/9)

* krav: kordes inte
* utveckling: **claude-opus-5-5**
* granskning: **gpt-6-astra**

Granskaren ar inte forfattaren: gpt-6-astra granskade claude-opus-5-5s arbete.

effort (Davids beslut 20/10): validering high · bygg xhigh — delen okänd
Allt pa Davids abonnemang - inga API-tokens.
