// Uppdragsytan S8.1, våg 4 och Story 8.1 (PRD FR-8, B-17): avslutet.
//
// Avslutet går inte att ångra: 0068:s `vagrar_skrivning_pa_avslutat()` stänger
// all skrivning mot uppdraget i samma ögonblick projektet blir `closed`, och det
// som inte skrevs ner före den stängningen går därefter inte att skriva ner alls.
//
// Fyra meningar bär filen:
//
//   * **Regeln ligger i `server/src/lib/avslutsregel.ts`, och bara där.** Den
//     läses genom `lasAvslutsunderlag` av förprövningen när förslaget läggs
//     (`provaForslag` i registret), av verkställigheten, av Leveranserna och av
//     undantagsvyns post. Avslut med öppna leverabler väntar på Story 8.2 (Davids
//     svar 2026-10-07); till dess fälls avslutet med regelns felkod.
//   * **Listan och slutkopian fryses FÖRE stängningen, i samma transaktion.**
//     Ordningen är inte kosmetik: `avsluta_uppdrag` är `sensitive` och körs därför inuti
//     verkställighetens transaktion efter mottagandet (execute.ts), och triggern får aldrig
//     hinna se ett stängt uppdrag före kolumnifyllnaden eller före slutkopians
//     version och köpost (`koaRegisterkopia`, FR-11). Faller något rullas
//     hela avslutet tillbaka — ett stängt uppdrag utan lista eller kopia vore
//     precis det tysta avslut FR-8 finns för att hindra.
//   * **Regeln prövas igen VID GODKÄNNANDET.** En leverabel som blir öppen
//     mellan förslag och godkännande fäller verkställigheten före varje skrivning.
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
import { KALLA_REDOVISNING } from '../lib/lasvarde.js';

/** En leverabel som avslutet prövar, med avtalet den hör till. */
export interface Avslutsleverabel {
  contract_id: string;
  contract_name: string;
  kod: string;
  /** Namnet ur avtalsdelen med samma kod, med registrets regel; null utan avtalsdel. */
  namn: string | null;
  status: string;
}

/** Det avslutet prövas mot: projektets status, varje leverabel och regelns utfall. */
export interface Avslutsunderlag {
  project_id: string;
  projektstatus: string;
  leverabler: Avslutsleverabel[];
  regel: Avslutsregelutfall<Avslutsleverabel>;
  /** Källa och lästid för läsningen (FR-35, B-12): en vy som visar värdena visar dem med dessa. */
  farskhet: { kalla: string; last_nar: string };
}

/**
 * Avslutets enda läsning (Story 8.1): projektets status och varje leverabel i
 * varje avtal på projektet, med regelns utfall. Förprövningen, verkställigheten,
 * Leveranserna och undantagsvyns post läser den, så att det som visas och det
 * som prövas aldrig kan glida isär. Skriver ingenting.
 *
 * Ordningen är avtalets ålder, avtalet, koden och raden, densamma som
 * undantagsvyns avslutspost läste med före Story 8.1.
 *
 * Lästiden tas en gång per anrop, före frågorna, som i `lasLeverabelregister`
 * (Story 6.1): varje läst värde bär källa och lästid vid värdet (FR-35).
 */
export async function lasAvslutsunderlag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Avslutsunderlag> {
  const lastNar = new Date().toISOString();
  const p = await client.query<{ status: string }>(
    'SELECT status FROM projects WHERE id = $1 AND company_id = $2',
    [projectId, companyId],
  );
  const projekt = p.rows[0];
  if (!projekt) throw new NotFoundError('project');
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
  return {
    project_id: projectId, projektstatus: projekt.status, leverabler, regel: avslutsregel(leverabler),
    farskhet: { kalla: KALLA_REDOVISNING, last_nar: lastNar },
  };
}

/** Läget i ord; ett okänt värde blir `okänt läge`, aldrig råvärdet (lärdom 9). */
const lageIOrd = (status: string): string =>
  (Object.hasOwn(LEVERABELORD, status) ? LEVERABELORD[status]! : 'okänt läge');

/** Varför avslutet fälls, med de öppna leverablerna. Nämner aldrig en berättelse eller ett id. */
function avslutsmeddelande(u: Avslutsunderlag): string {
  const flerAvtal = new Set(u.leverabler.map((l) => l.contract_id)).size > 1;
  const oppna = u.regel.oppna
    .map((l) => `${flerAvtal ? `${l.contract_name} ` : ''}${l.kod} (${lageIOrd(l.status)})`)
    .join(', ');
  return 'Avslut med öppna leverabler är inte infört än, så uppdraget avslutas först när '
    + `varje leverabel är godkänd. Öppna nu: ${oppna}.`;
}

const REDAN_AVSLUTAT = 'uppdraget är redan avslutat — listan över det som stod öppet är fryst historik och skrivs aldrig om';

/**
 * Förprövningen när förslaget läggs (`provaForslag` på `avsluta_uppdrag`). Körs i
 * köningens transaktion före köposten, så ett fel lämnar ingen köpost och ingen
 * auditrad. Skriver ingenting.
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

export interface Avslutsutfall {
  project_id: string;
  status: string;
  avtal: Array<Avslutatavtal & { slutkopia: Slutkopia }>;
}

/** Avtalets slutkopia: versionen som avslutet frös och köade. */
export interface Slutkopia {
  registerkopia_id: string;
  registerversion: number;
  registerhash: string;
}

/**
 * Avslutar uppdraget: prövar regeln, fryser listan och slutkopian per avtal, och
 * stänger sedan projektet.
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

  // (2) Regeln, efter låset och före varje skrivning. Förprövningen släppte
  // förslaget, men en leverabel kan ha blivit öppen sedan dess.
  const underlag = await lasAvslutsunderlag(client, companyId, projectId);
  if (!underlag.regel.tillatet) throw new ConflictError(AVSLUTSREGEL_FELKOD, avslutsmeddelande(underlag));

  // (3) Listan per avtal, FÖRE stängningen. Ett uppdrag kan ha flera avtal
  // (tilläggsavtal), och kolumnen bor på avtalet: varje avtal bär sin egen
  // lista, aldrig en hopslagen. Listan läses ur regelns `oppna`, som är den
  // enda jämförelsen; med regeln här är den alltid tom (Story 8.2 fyller den).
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

    // Slutkopian (FR-11, B-17): registret som det står vid avslutet fryses som
    // en ny version och köas, i samma transaktion och före stängningen. Efter
    // stängningen fäller triggern varje ny version, så en kopia som inte köats
    // här kan aldrig köas. Svepet skriver den ur den frysta texten.
    const kopia = await koaRegisterkopia(client, companyId, a.id);

    utfall.push({
      contract_id: a.id, namn: a.name, oppna,
      slutkopia: {
        registerkopia_id: kopia.registerkopia_id!,
        registerversion: kopia.registerversion!,
        registerhash: kopia.registerhash!,
      },
    });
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
