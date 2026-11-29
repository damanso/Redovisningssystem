// Uppdragsytan S8.1, våg 4 (PRD FR-8) och Story 8.1 (B-17): avslutet.
//
// Avslutet får inte TYSTA det öppna: 0068:s `vagrar_skrivning_pa_avslutat()`
// stänger all skrivning mot uppdraget i samma ögonblick projektet blir
// `closed`, och det som inte skrevs ner före den stängningen går därefter inte
// att skriva ner alls.
//
// Fyra meningar bär filen:
//
//   * **Regeln ligger i `lib/avslutsregel.ts`, och bara där.** `lasAvslutsunderlag`
//     läser varje leverabel och regelns utfall; förprövningen när förslaget läggs,
//     verkställigheten, Leveranserna och undantagsvyns post läser samma utfall.
//     Avslut med öppna leverabler väntar på Story 8.2 (Davids svar 2026-10-07),
//     och till dess fälls förslaget med regelns felkod (`AVSLUTSREGEL_FELKOD`).
//   * **Regeln prövas igen VID GODKÄNNANDET, under låsen.** `avsluta_uppdrag` är
//     `sensitive` och körs i verkställighetens transaktion efter mottagandet
//     (execute.ts). Avtalen och projektraden låses före regeln, så en
//     registerändring som pågår väntas ut och ingen ny hinner in före commit. En
//     leverabel som hunnit bli öppen fäller verkställigheten, före varje skrivning.
//   * **Listan och slutkopian fryses FÖRE stängningen, i samma transaktion.**
//     Triggern får aldrig hinna se ett stängt uppdrag före kolumnifyllnaden och
//     slutkopians version. Faller något rullas hela avslutet tillbaka.
//   * **Listan är fryst historik (1E §3.1) och skrivs aldrig om.** Ett redan
//     avslutat uppdrag fälls med `ConflictError` innan en enda rad rörs.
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
import { AVSLUTSREGEL_FELKOD, avslutsregel, type Avslutsutfallregel } from '../lib/avslutsregel.js';
import { LEVERABELORD } from '../lib/bedomningsbegaran.js';

/** Ett avtal på uppdraget med sin frysta lista. Tom array = inget stod öppet. */
export interface Avslutatavtal {
  contract_id: string;
  namn: string;
  oppna: string[];
}

/** Slutkopian: avtalets sista registerversion, fryst och köad i avslutets transaktion. */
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

/** En leverabel i avslutets läsning. `namn` är registrets: avtalsdelens namn, eller null. */
export interface Avslutsleverabel {
  contract_id: string;
  contract_name: string;
  kod: string;
  namn: string | null;
  status: string;
}

/** Det avslutet prövas mot: projektets status, varje leverabel och regelns utfall. */
export interface Avslutsunderlag {
  project_id: string;
  projektstatus: string;
  leverabler: Avslutsleverabel[];
  regel: Avslutsutfallregel<Avslutsleverabel>;
}

const REDAN_AVSLUTAT =
  'uppdraget är redan avslutat — listan över det som stod öppet är fryst historik och skrivs aldrig om';

/**
 * Läser projektets status och varje leverabel i varje avtal på projektet, och
 * regelns utfall. Skriver ingenting. Ordningen är avtalets ålder och koden,
 * samma som undantagsvyns post alltid haft, så postens text inte ändras.
 */
export async function lasAvslutsunderlag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Avslutsunderlag> {
  const p = await client.query<{ status: string }>(
    'SELECT status FROM projects WHERE id = $1 AND company_id = $2',
    [projectId, companyId],
  );
  if (!p.rows[0]) throw new NotFoundError('project');
  const leverabler = (await client.query<Avslutsleverabel>(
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
  )).rows;
  return { project_id: projectId, projektstatus: p.rows[0].status, leverabler, regel: avslutsregel(leverabler) };
}

/**
 * Meddelandet när regeln spärrar. Avtalets namn står före koden när leverablerna
 * hör till fler än ett avtal, så att två lika koder går att skilja åt. Läget i
 * ord ur `LEVERABELORD`; ett okänt värde blir «okänt läge», aldrig råvärdet.
 */
function avslutsmeddelande(alla: readonly Avslutsleverabel[], oppna: readonly Avslutsleverabel[]): string {
  const flera = new Set(alla.map((l) => l.contract_id)).size > 1;
  const ord = (s: string): string => (Object.hasOwn(LEVERABELORD, s) ? LEVERABELORD[s]! : 'okänt läge');
  return 'Avslut med öppna leverabler är inte infört än, så uppdraget avslutas först när varje leverabel är godkänd. '
    + `Öppna nu: ${oppna.map((l) => `${flera ? `${l.contract_name}: ` : ''}${l.kod} (${ord(l.status)})`).join(', ')}.`;
}

/** Fäller ett avslut som regeln inte släpper, eller ett redan stängt uppdrag. */
function provaUnderlag(u: Avslutsunderlag): void {
  if (u.projektstatus === 'closed') throw new ConflictError('uppdrag_redan_avslutat', REDAN_AVSLUTAT);
  if (!u.regel.tillatet) throw new ConflictError(AVSLUTSREGEL_FELKOD, avslutsmeddelande(u.leverabler, u.regel.oppna));
}

/**
 * Förprövningen när förslaget läggs (`provaForslag` på `avsluta_uppdrag`): samma
 * läsning och regel som verkställigheten, så att ett förslag som inte kan
 * verkställas aldrig blir en köpost. Skriver ingenting.
 */
export async function provaAvslutsforslag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<void> {
  provaUnderlag(await lasAvslutsunderlag(client, companyId, projectId));
}

/**
 * Avslutar uppdraget: prövar regeln, fryser listan över det som stod öppet, och
 * stänger sedan projektet.
 *
 * `userId` kommer ur åtgärdskontexten (vid godkännandet: godkännaren), aldrig ur
 * indatat — samma regel som `bekraftat_av` i `bekraftaStatusbyte`.
 */
export async function avslutaUppdrag(
  client: PoolClient, companyId: string, userId: string, projectId: string,
): Promise<Avslutsutfall> {
  // (1) Avtalen och projektraden, låsta i den ordningen och FÖRE regeln. Låsen
  // står till commit.
  //
  // Avtalslåset (`FOR NO KEY UPDATE`, i id-ordning) krockar med avtalslåset
  // som registrets skrivvägar tar före sina skrivningar (importen, lägesbytet,
  // köningen). Avslutet väntar alltså ut en registerändring som redan pågår,
  // i samma ordning som den tar sina lås (avtalet före historiken), i stället
  // för att möta den i ett dödläge längre ned.
  //
  // Projektraden (`FOR UPDATE`) är stängningens lås. Varje skrivning mot
  // historiken läser statusen genom triggern med `FOR SHARE` på samma rad
  // (0103), så en skrivning som pågår väntas ut här, och en skrivning som
  // kommer efter väntar tills avslutet är committat och läser då `closed`.
  // Utan låset kan två samtidiga avslut båda läsa `active` och båda skriva sin
  // lista. Samma grepp som `bekraftaStatusbyte` och `lockPendingApproval`.
  await client.query(
    'SELECT id FROM contracts WHERE company_id = $1 AND project_id = $2 ORDER BY id FOR NO KEY UPDATE',
    [companyId, projectId],
  );
  const p = await client.query<{ status: string }>(
    'SELECT status FROM projects WHERE id = $1 AND company_id = $2 FOR UPDATE',
    [projectId, companyId],
  );
  const projekt = p.rows[0];
  if (!projekt) throw new NotFoundError('project');
  if (projekt.status === 'closed') throw new ConflictError('uppdrag_redan_avslutat', REDAN_AVSLUTAT);

  // (2) Regeln igen, efter låsen och före varje skrivning. Förslaget prövades
  // när det lades, men en leverabel kan ha blivit öppen sedan dess. Satsen får
  // en ny ögonblicksbild efter låsväntan, så den läser det committade registret.
  const underlag = await lasAvslutsunderlag(client, companyId, projectId);
  provaUnderlag(underlag);

  // (3) Listan per avtal, FÖRE stängningen. Ett uppdrag kan ha flera avtal
  // (tilläggsavtal), och kolumnen bor på avtalet: varje avtal bär sin egen
  // lista, aldrig en hopslagen.
  const avtal = await client.query<{ id: string; name: string }>(
    'SELECT id, name FROM contracts WHERE company_id = $1 AND project_id = $2 ORDER BY name, id',
    [companyId, projectId],
  );

  const utfall: Avslutsutfall['avtal'] = [];
  for (const a of avtal.rows) {
    // Ur regelns utfall, aldrig ur en egen jämförelse. Med regeln i dag är
    // listan alltid tom; Story 8.2 fyller den genom att ändra bara regeln.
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
    // genom den enda skrivvägen för versioner, före stängningen. Efter den
    // fäller triggern varje ny version, så kopian skrivs alltid ur det som
    // fanns vid avslutet; Hermes färdigställer den i nästa svep.
    const kopia = await koaRegisterkopia(client, companyId, a.id);

    utfall.push({ contract_id: a.id, namn: a.name, oppna, slutkopia: {
      registerkopia_id: kopia.registerkopia_id!, registerversion: kopia.registerversion!, registerhash: kopia.registerhash!,
    } });
  }

  // (4) Stängningen sist, genom tjänstefunktionen. Efter den här satsen fäller
  // 0068:s trigger varje skrivning mot uppdraget — och listan står redan där.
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
