// Uppdragsytan (PRD FR-8, B-17): avslutet låser historiken.
//
// 0068:s `vagrar_skrivning_pa_avslutat()` stänger all skrivning mot uppdraget i
// samma ögonblick projektet blir `closed`, och det som inte skrevs ner före den
// stängningen går därefter inte att skriva ner alls.
//
// Fyra meningar bär filen:
//
//   * **Regeln ligger i `lib/avslutsregel.ts`** (Story 8.1). Uppdraget avslutas
//     först när varje leverabel är godkänd; avslut med öppna leverabler väntar
//     på Story 8.2, som bygger Davids svar 2026-10-07. Regeln läses bara genom
//     `lasAvslutsunderlag` och prövas två gånger: när förslaget läggs
//     (`provaAvslutsforslag`, före kön) och igen i verkställigheten, eftersom en
//     leverabel kan bli öppen medan förslaget väntar.
//   * **Listan och slutkopian fryses FÖRE stängningen, i samma transaktion.**
//     Ordningen är inte kosmetik: `avsluta_uppdrag` är `sensitive` och körs
//     därför inuti verkställighetens transaktion efter mottagandet
//     (execute.ts), och triggern får aldrig hinna se ett stängt uppdrag före
//     kolumnifyllnaden och slutkopian. Slutkopian är en vanlig registerversion
//     genom `koaRegisterkopia` (FR-11, B-17), köad för Hermes; svepet
//     färdigställer den efter avslutet ur den frysta texten. Faller något
//     rullas hela avslutet tillbaka.
//   * **Listan är fryst historik (1E §3.1) och skrivs aldrig om.** Ett redan
//     avslutat uppdrag fälls med `ConflictError` innan en enda rad rörs. Ett andra
//     avslut hade skrivit över det som stod öppet vid det FÖRSTA — och en historik
//     som går att skriva om är ingen historik.
//
// Stängningen delegeras till `setProjectStatus` (samma tjänstefunktion som
// `set_project_status`), aldrig till ett andra `executeAction`-anrop: åtgärden
// `set_project_status` bär `kravManniska` och den spärren rörs inte. Samma regel
// som `andra_baseline` följer mot `upsertContractPart`.
import type { PoolClient } from 'pg';
import { ConflictError, NotFoundError } from '../lib/errors.js';
import { writeAudit } from './auditService.js';
import { setProjectStatus } from './projects.js';
import { koaRegisterkopia } from './uppdragReferens.js';
import { AVSLUTSREGEL_FELKOD, avslutsregel, type Avslutsregelutfall } from '../lib/avslutsregel.js';
import { LEVERABELORD } from '../lib/bedomningsbegaran.js';

const REDAN_AVSLUTAT =
  'uppdraget är redan avslutat — listan över det som stod öppet är fryst historik och skrivs aldrig om';

/** En leverabel på uppdraget som avslutet läser den. */
export interface Avslutsleverabel {
  contract_id: string;
  contract_name: string;
  kod: string;
  /** Avtalsdelens namn med samma kod, med registrets regel; NULL utan avtalsdel. */
  namn: string | null;
  status: string;
}

/** Allt avslutet prövas mot: projektets status, varje leverabel och regelns utfall. */
export interface Avslutsunderlag {
  project_id: string;
  projektstatus: string;
  leverabler: Avslutsleverabel[];
  regel: Avslutsregelutfall<Avslutsleverabel>;
}

/**
 * Avslutets enda läsning. Förprövningen, verkställigheten, Leveranserna och
 * undantagsvyns post läser regeln härifrån, så det som visas och det som
 * verkställs kan inte glida isär. Skriver ingenting.
 */
export async function lasAvslutsunderlag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Avslutsunderlag> {
  const p = await client.query<{ status: string }>(
    'SELECT status FROM projects WHERE id = $1 AND company_id = $2',
    [projectId, companyId],
  );
  const projekt = p.rows[0];
  if (!projekt) throw new NotFoundError('project');
  // Namnet med registrets regel (`lasLeverabelregister`), och samma ordning som
  // undantagsvyns avslutsgren alltid haft.
  const res = await client.query<Avslutsleverabel>(
    `SELECT l.contract_id, c.name AS contract_name, l.kod,
            NULLIF((SELECT p.name FROM contract_parts p
              WHERE p.company_id = l.company_id AND p.contract_id = l.contract_id AND p.code = l.kod
              ORDER BY p.valid_from LIMIT 1), l.kod) AS namn,
            l.status
       FROM uppdrag_leverabel l
       JOIN contracts c ON c.company_id = l.company_id AND c.id = l.contract_id
      WHERE l.company_id = $1 AND c.project_id = $2
      ORDER BY c.created_at, c.id, l.kod, l.id`,
    [companyId, projectId],
  );
  return {
    project_id: projectId,
    projektstatus: projekt.status,
    leverabler: res.rows,
    regel: avslutsregel(res.rows),
  };
}

/** Läget i ord; ett okänt värde blir `okänt läge`, aldrig råvärdet (lärdom 9). */
const lageIOrd = (status: string): string =>
  (Object.hasOwn(LEVERABELORD, status) ? LEVERABELORD[status]! : 'okänt läge');

/** Meddelandet när regeln fäller avslutet. Vyn visar det som notis. */
function avslutsmeddelande(oppna: readonly Avslutsleverabel[]): string {
  const flera = new Set(oppna.map((l) => l.contract_id)).size > 1;
  const lista = oppna
    .map((l) => `${flera ? `${l.contract_name} ` : ''}${l.kod} (${lageIOrd(l.status)})`)
    .join(', ');
  return 'Avslut med öppna leverabler är inte infört än, så uppdraget avslutas först när '
    + `varje leverabel är godkänd. Öppna nu: ${lista}.`;
}

/**
 * Förprövningen när förslaget läggs (`provaForslag` på `avsluta_uppdrag`). Ett
 * förslag som regeln fäller köas aldrig: annars blev det ett mottaget ja som
 * aldrig kan verkställas (B-2, NFR-3). Skriver ingenting.
 */
export async function provaAvslutsforslag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<void> {
  const underlag = await lasAvslutsunderlag(client, companyId, projectId);
  if (underlag.projektstatus === 'closed') throw new ConflictError('uppdrag_redan_avslutat', REDAN_AVSLUTAT);
  if (!underlag.regel.tillatet) throw new ConflictError(AVSLUTSREGEL_FELKOD, avslutsmeddelande(underlag.regel.oppna));
}

/** Ett avtal på uppdraget med sin frysta lista. Tom array = inget stod öppet. */
export interface Avslutatavtal {
  contract_id: string;
  namn: string;
  oppna: string[];
}

/** Avtalets slutkopia: den version avslutet frös och köade, med sin hash. */
export interface Slutkopia {
  registerkopia_id: string;
  registerversion: number;
  registerhash: string;
}

export interface Avslutsutfall {
  project_id: string;
  status: string;
  avtal: Array<Avslutatavtal & { slutkopia: Slutkopia }>;
}

/**
 * Avslutar uppdraget: prövar regeln, fryser listan över det som stod öppet och
 * slutkopian per avtal, och stänger sedan projektet.
 *
 * `userId` kommer ur åtgärdskontexten (vid godkännandet: godkännaren), aldrig ur
 * indatat — samma regel som `bekraftat_av` i `bekraftaStatusbyte`.
 */
export async function avslutaUppdrag(
  client: PoolClient, companyId: string, userId: string, projectId: string,
): Promise<Avslutsutfall> {
  // (1) Projektraden, låst. Utan `FOR UPDATE` kan två samtidiga avslut båda läsa
  // `active`, båda räkna sin lista och båda skriva — och den andra skrivningen
  // hade skrivit över den första listan utan att någon sett det. Samma grepp som
  // `bekraftaStatusbyte` och `lockPendingApproval`.
  const p = await client.query<{ status: string }>(
    'SELECT status FROM projects WHERE id = $1 AND company_id = $2 FOR UPDATE',
    [projectId, companyId],
  );
  const projekt = p.rows[0];
  if (!projekt) throw new NotFoundError('project');
  if (projekt.status === 'closed') throw new ConflictError('uppdrag_redan_avslutat', REDAN_AVSLUTAT);

  // (2) Regeln igen, efter låset och före varje skrivning: en leverabel kan ha
  // blivit öppen medan förslaget väntade på Davids ja.
  const underlag = await lasAvslutsunderlag(client, companyId, projectId);
  if (!underlag.regel.tillatet) {
    throw new ConflictError(AVSLUTSREGEL_FELKOD, avslutsmeddelande(underlag.regel.oppna));
  }

  // (3) Listan per avtal, FÖRE stängningen. Ett uppdrag kan ha flera avtal
  // (tilläggsavtal), och kolumnen bor på avtalet: varje avtal bär sin egen
  // lista, aldrig en hopslagen. Listan läses ur regelns `oppna`, så regeln är
  // den enda jämförelsen; med regeln i dag är den alltid tom.
  const avtal = await client.query<{ id: string; name: string }>(
    'SELECT id, name FROM contracts WHERE company_id = $1 AND project_id = $2 ORDER BY name, id',
    [companyId, projectId],
  );

  const utfall: Avslutsutfall['avtal'] = [];
  for (const a of avtal.rows) {
    const oppna = underlag.regel.oppna.filter((l) => l.contract_id === a.id).map((l) => l.kod);

    // Tom array när inget står öppet — aldrig NULL. Skillnaden är hela
    // läsbarheten: NULL betyder "aldrig avslutad via åtgärden", `{}` betyder
    // "avslutad, och ingenting stod öppet". Ett fält som betyder två saker är
    // ett fält man inte kan lita på.
    await client.query(
      'UPDATE contracts SET avslutat_med_oppna = $3 WHERE id = $1 AND company_id = $2',
      [a.id, companyId, oppna],
    );

    // Husets invariant: skrivoperationen auditloggas i SAMMA transaktion som
    // mutationen, med listan i klartext. `project.set_status`-raden skrivs redan
    // av `setProjectStatus` nedan — den här raden är listans egen.
    await writeAudit(client, {
      companyId,
      userId,
      action: 'uppdrag.avslutat_med_oppna',
      entityType: 'contract',
      entityId: a.id,
      details: { project_id: projectId, oppna },
    });

    // Slutkopian: registret som det står vid avslutet, fryst som en ny version
    // med sin hash och köad för Hermes. Triggern fäller varje ny version efter
    // stängningen, så kopian måste skrivas här.
    const kopia = await koaRegisterkopia(client, companyId, a.id);
    const slutkopia: Slutkopia = {
      registerkopia_id: kopia.registerkopia_id!,
      registerversion: kopia.registerversion!,
      registerhash: kopia.registerhash!,
    };

    utfall.push({ contract_id: a.id, namn: a.name, oppna, slutkopia });
  }

  // (4) Stängningen sist, genom tjänstefunktionen. Efter den här satsen fäller
  // 0068:s trigger varje skrivning mot uppdraget — och listan och slutkopian
  // står redan där.
  const projektEfter = await setProjectStatus(client, companyId, userId, projectId, 'closed');

  return {
    project_id: projectId,
    status: String(projektEfter.status ?? 'closed'),
    avtal: utfall,
  };
}

/**
 * Avslutslistan som vyn läser (KRAV-4). Bara avtal där kolumnen faktiskt är satt
 * kommer med: ett uppdrag som stängts på annat sätt har ingen fryst lista, och
 * en tom panel som påstår att ingenting stod öppet vore ett påstående systemet
 * inte har täckning för.
 */
export async function lasAvslutslista(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Avslutatavtal[]> {
  const res = await client.query<{ id: string; name: string; avslutat_med_oppna: string[] | null }>(
    `SELECT id, name, avslutat_med_oppna FROM contracts
      WHERE company_id = $1 AND project_id = $2 AND avslutat_med_oppna IS NOT NULL
      ORDER BY name, id`,
    [companyId, projectId],
  );
  return res.rows.map((r) => ({
    contract_id: r.id,
    namn: r.name,
    oppna: r.avslutat_med_oppna ?? [],
  }));
}
