// Uppdragsytan Story 8.1–8.2 (FR-8, B-17): avslutets gemensamma läsning.
// Regeln i lib/avslutsregel.ts släpper avslutet också med öppna leverabler,
// enligt Davids beslut 2026-10-07. Förslaget prövas före kön bara mot okänt
// och redan avslutat uppdrag. Verkställigheten läser registret efter
// projektets och avtalens radlås och fryser avtalets öppna koder före
// stängningen, i samma transaktion och med audit.
// Ett redan stängt uppdrag får aldrig sin frysta historik omskriven.
// Stängningen går genom setProjectStatus, utan ett andra åtgärdsanrop.
import type { PoolClient } from 'pg';
import { ConflictError, NotFoundError } from '../lib/errors.js';
import { writeAudit } from './auditService.js';
import { setProjectStatus } from './projects.js';
import { avslutsregel } from '../lib/avslutsregel.js';
import { koaRegisterkopia } from './uppdragReferens.js';

export interface Avslutsleverabel {
  contract_id: string;
  contract_name: string;
  kod: string;
  namn: string | null;
  status: string;
}

export interface Avslutsunderlag {
  project_id: string;
  projektstatus: string;
  leverabler: Avslutsleverabel[];
  regel: ReturnType<typeof avslutsregel<Avslutsleverabel>>;
}

/** En enda läsning för förprövning, verkställighet och båda vyerna. Skriver inget. */
export async function lasAvslutsunderlag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Avslutsunderlag> {
  const p = await client.query<{ status: string }>(
    'SELECT status FROM projects WHERE id = $1 AND company_id = $2', [projectId, companyId],
  );
  const projekt = p.rows[0];
  if (!projekt) throw new NotFoundError('project');
  const res = await client.query<Avslutsleverabel>(
    `SELECT l.contract_id, c.name AS contract_name, l.kod,
       NULLIF((SELECT p.name FROM contract_parts p WHERE p.company_id = l.company_id AND p.contract_id = l.contract_id AND p.code = l.kod ORDER BY p.valid_from LIMIT 1), l.kod) AS namn,
       l.status FROM uppdrag_leverabel l
       JOIN contracts c ON c.company_id = l.company_id AND c.id = l.contract_id
       WHERE l.company_id = $1 AND c.project_id = $2
       ORDER BY c.created_at, c.id, l.kod, l.id`,
    [companyId, projectId],
  );
  return { project_id: projectId, projektstatus: projekt.status, leverabler: res.rows, regel: avslutsregel(res.rows) };
}

/**
 * Prövar förslaget i köningens transaktion, före köposten: okänt uppdrag och
 * redan avslutat uppdrag fälls. Regeln släpper avslutet också med öppna
 * leverabler (Story 8.2).
 */
export async function provaAvslutsforslag(client: PoolClient, companyId: string, projectId: string): Promise<void> {
  const u = await lasAvslutsunderlag(client, companyId, projectId);
  if (u.projektstatus === 'closed') {
    throw new ConflictError('uppdrag_redan_avslutat',
      'uppdraget är redan avslutat — listan över det som stod öppet är fryst historik och skrivs aldrig om');
  }
}

/** Ett avtal på uppdraget med sin frysta lista. Tom array = inget stod öppet. */
export interface Avslutatavtal {
  contract_id: string;
  namn: string;
  oppna: string[];
}

/** Slutkopians frysta identitet, även på beslutsradens handling (Story 8.4). */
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
 * Avslutar uppdraget: fryser listan över det som stod öppet, och stänger sedan
 * projektet.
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
  if (projekt.status === 'closed') {
    throw new ConflictError(
      'uppdrag_redan_avslutat',
      'uppdraget är redan avslutat — listan över det som stod öppet är fryst historik och skrivs aldrig om',
    );
  }

  // (2) Alla avtal låses FÖRE registerläsningen. Registerskrivningarna tar
  // samma lås genom koaRegisterkopia, i samma transaktion som ändringen.
  // En skrivare som redan håller låset måste hinna commit/rollback före vår
  // separata läsning; dess nya leverabler och statusar ingår då i prövningen.
  // Vinner avslutet i stället fälls skrivarens efterföljande kopieskrivning
  // av avslutstriggern och hela registerändringen rullas tillbaka.
  // NO KEY UPDATE är förenligt med händelsernas FK-lås. Vi låser inte
  // leverabelrader: statusvägarnas ordning leverabel → avtal står kvar.
  const avtal = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM contracts WHERE company_id = $1 AND project_id = $2
      ORDER BY name, id FOR NO KEY UPDATE`,
    [companyId, projectId],
  );

  // (3) En ny sats efter eventuell låsväntan ser skrivarens incheckade läge:
  // det incheckade registret, aldrig förslagets. Listan som fryses är regelns
  // `oppna` vid godkännandet.
  const underlag = await lasAvslutsunderlag(client, companyId, projectId);

  // (4) Listan per avtal, FÖRE stängningen. Ett uppdrag kan ha flera avtal
  // (tilläggsavtal), och kolumnen bor på avtalet: varje avtal bär sin egen
  // lista, aldrig en hopslagen.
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

    // Fryst innehåll och kö i samma transaktion, medan uppdraget är öppet.
    const kopia = await koaRegisterkopia(client, companyId, a.id);
    const slutkopia: Slutkopia = {
      registerkopia_id: kopia.registerkopia_id!,
      registerversion: kopia.registerversion!,
      registerhash: kopia.registerhash!,
    };
    utfall.push({ contract_id: a.id, namn: a.name, oppna, slutkopia });
  }

  // (5) Stängningen sist, genom tjänstefunktionen. Efter den här satsen fäller
  // avslutstriggern nya versioner — listan och slutkopian står redan där.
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
