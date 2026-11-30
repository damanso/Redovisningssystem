// Uppdragsytan (PRD FR-8, architecture.md B-17): avslutet.
//
// 0068:s `vagrar_skrivning_pa_avslutat()` stänger all skrivning mot uppdraget i
// samma ögonblick projektet blir `closed`, och det som inte skrevs ner före den
// stängningen går därefter inte att skriva ner alls.
//
// Fem meningar bär filen:
//
//   * **Regeln ligger i `lib/avslutsregel.ts` och läses bara genom
//     `lasAvslutsunderlag`.** Förprövningen när förslaget läggs, verkställigheten,
//     Leveranserna och undantagsvyns post läser samma utfall, så ingen yta kan
//     visa ett avslut som en annan fäller. Avslut med öppna leverabler väntar på
//     Story 8.2 (Davids svar 2026-10-07); till dess avslutas ett uppdrag först
//     när varje leverabel är godkänd.
//   * **Listan fryses FÖRE stängningen, i samma transaktion.** Ordningen är inte
//     kosmetik: `avsluta_uppdrag` är `sensitive` och körs därför inuti
//     verkställighetens transaktion efter mottagandet (execute.ts), och triggern får aldrig
//     hinna se ett stängt uppdrag före kolumnifyllnaden. Faller något rullas
//     hela avslutet tillbaka — ett stängt uppdrag utan lista vore precis det
//     tysta avslut FR-8 finns för att hindra.
//   * **Slutkopian fryses och köas före stängningen, i samma transaktion**
//     (FR-11, B-17): varje avtal får en ny registerversion genom
//     `koaRegisterkopia`, och beslutsradens handling pekar på den. Svepet delar
//     ut köposten också efter stängningen, så att kopian skrivs utan handpåläggning.
//   * **Regeln prövas igen VID GODKÄNNANDET.** Förprövningen fäller ett förslag
//     som inte går att verkställa innan det köas, men en leverabel kan bli öppen
//     medan förslaget ligger i kön. Verkställigheten läser därför underlaget på
//     nytt efter projektlåset och fäller avslutet före varje skrivning.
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

/** En leverabel på uppdraget som avslutet läser den. `namn` följer registrets regel. */
export interface Avslutsleverabel {
  contract_id: string;
  contract_name: string;
  kod: string;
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
 * Läser avslutets underlag: projektets status och varje leverabel i varje avtal
 * på projektet, i ordningen avtal och kod. Den enda läsningen som förprövningen,
 * verkställigheten och vyerna prövar regeln mot. Skriver ingenting.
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
  // Namnet ur avtalsdelen med samma kod, ordagrant som `lasLeverabelregister`:
  // leverabeln har ingen namnkolumn.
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

/** Läget i ord; ett okänt värde blir «okänt läge», aldrig råvärdet (lärdom 9). */
function lageIOrd(status: string): string {
  return Object.hasOwn(LEVERABELORD, status) ? LEVERABELORD[status]! : 'okänt läge';
}

/** Varför avslutet fälls, på svenska, med varje öppen leverabel och dess läge. */
function avslutsmeddelande(u: Avslutsunderlag): string {
  const flerAvtal = new Set(u.leverabler.map((l) => l.contract_id)).size > 1;
  const oppna = u.regel.oppna
    .map((l) => `${flerAvtal ? `${l.contract_name}: ` : ''}${l.kod} (${lageIOrd(l.status)})`)
    .join(', ');
  return 'Avslut med öppna leverabler är inte infört än, så uppdraget avslutas först när varje '
    + `leverabel är godkänd. Öppna nu: ${oppna}`;
}

/**
 * Förprövningen när förslaget läggs (`provaForslag` på `avsluta_uppdrag`): ett
 * förslag som verkställigheten skulle fälla köas aldrig. Skriver ingenting.
 */
export async function provaAvslutsforslag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<void> {
  const u = await lasAvslutsunderlag(client, companyId, projectId);
  if (u.projektstatus === 'closed') throw new ConflictError('uppdrag_redan_avslutat', REDAN_AVSLUTAT);
  if (!u.regel.tillatet) throw new ConflictError(AVSLUTSREGEL_FELKOD, avslutsmeddelande(u));
}

/** Ett avtal på uppdraget med sin frysta lista. Tom array = inget stod öppet. */
export interface Avslutatavtal {
  contract_id: string;
  namn: string;
  oppna: string[];
}

/** Avtalets slutkopia: den sista frysta registerversionen, köad före stängningen. */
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
 * Avslutar uppdraget: prövar regeln, fryser per avtal listan över det som stod
 * öppet och köar slutkopian, och stänger sedan projektet.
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
  // blivit öppen medan förslaget låg i kön.
  const underlag = await lasAvslutsunderlag(client, companyId, projectId);
  if (!underlag.regel.tillatet) throw new ConflictError(AVSLUTSREGEL_FELKOD, avslutsmeddelande(underlag));

  // (3) Listan per avtal, FÖRE stängningen. Ett uppdrag kan ha flera avtal
  // (tilläggsavtal), och kolumnen bor på avtalet: varje avtal bär sin egen
  // lista, aldrig en hopslagen.
  const avtal = await client.query<{ id: string; name: string }>(
    'SELECT id, name FROM contracts WHERE company_id = $1 AND project_id = $2 ORDER BY name, id',
    [companyId, projectId],
  );

  const utfall: Avslutsutfall['avtal'] = [];
  for (const a of avtal.rows) {
    // Ur regelns `oppna`, aldrig ur en egen jämförelse: med regeln i dag alltid
    // tom, och Story 8.2 fyller den utan att röra den här loopen.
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

    // Slutkopian (FR-11, B-17): registret fryses som en ny version och köas
    // genom registerkopians enda skrivväg, före stängningen. Efter stängningen
    // fäller triggern varje ny version, så kopian skrivs aldrig om ur en ny
    // rendering; Hermes skriver den ur den frysta texten i nästa svep.
    const kopia = await koaRegisterkopia(client, companyId, a.id);
    // Köposten har just frusits med version och hash, så fälten är satta.
    const slutkopia: Slutkopia = {
      registerkopia_id: kopia.registerkopia_id!,
      registerversion: kopia.registerversion!,
      registerhash: kopia.registerhash!,
    };

    utfall.push({ contract_id: a.id, namn: a.name, oppna, slutkopia });
  }

  // (4) Stängningen sist, genom tjänstefunktionen. Efter den här satsen fäller
  // 0068:s trigger varje skrivning mot uppdraget — listan och slutkopian står
  // redan där.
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
