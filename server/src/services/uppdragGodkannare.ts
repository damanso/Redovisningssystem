// Story 9.2, FR-42 och arkitekturens A-6 (uppdragshalvan): avtalets godkännare
// och leverablernas mottagare pekar på verkliga personer i crm.people, så att
// frågan «vem godkänner leverabel X» besvaras ur systemet och inte ur en text
// som ingen person står bakom.
//
// Tre regler som filen bär:
//
//   * **Rollregeln prövas här, före varje skrivning.** Godkännaren är en person
//     med rollen approver i uppdraget eller styrgruppen som helhet, och då
//     måste minst en person ha rollen steering_group. Eskaleringsgodkännaren,
//     den med sista ordet, har approver eller steering_group. Rollerna läses ur
//     crm.contract_roles (9.1). Ett brott fälls med 400 `rollregeln`, och
//     ingenting skrivs.
//   * **Avtalets tre pekarkolumner skrivs bara här,** genom en enda
//     tillåtelselista. `kopplaGodkannare` sätter dem och `nollstallGodkannarpekare`
//     nollar dem när importen ändrar godkännartexten. En gammal pekare får aldrig
//     stå bredvid en ny text.
//   * **Händelsens pekare härleds bara här** (`mottagarpekare`), ur avtalets
//     pekare, när händelsen skrivs.
//
// Svaret på «vem godkänner leverabeln» (`las_leverabelregister`) räknas också
// här, ur pekarna och rollerna, aldrig ur textfältet.
//
// Varje beslut fattas på rader som är låsta när beslutet fattas, och låsen tas
// i samma ordning som en radering av en person tar dem: personen först, avtalet
// sedan (nyckelns ON DELETE SET NULL). Ett id ur indata används bara för
// uppslaget; det som jämförs, skrivs, auditloggas och svaras med är databasens
// form av id:t.
import type { PoolClient } from 'pg';
import { BadRequestError, ConflictError, NotFoundError } from '../lib/errors.js';
import { buildAllowlistedUpdate } from '../lib/updateBuilder.js';
import { writeAudit } from './auditService.js';
import { lasLeverabelregister, type LasLeverabelregisterInput, type Registerrad } from './uppdragRegister.js';

/** Kolumnerna avtalets pekare skrivs genom. Aldrig ett kolumnnamn ur indata. */
const GODKANNARPEKARE_UPDATE: Readonly<Record<string, string>> = Object.freeze({
  godkannare_person_id: 'godkannare_person_id',
  godkannare_eskalering_person_id: 'godkannare_eskalering_person_id',
  godkannare_ar_styrgruppen: 'godkannare_ar_styrgruppen',
});

/** Rollregelns tre brott, i den ordning de prövas. */
export const ROLLREGLER = Object.freeze(['godkannare_saknar_roll', 'styrgruppen_saknas', 'eskalering_saknar_roll'] as const);
export type Rollregel = (typeof ROLLREGLER)[number];

/** Texten David läser när rollregeln fäller ett anrop. Den säger vad som saknas och att inget sparades. */
const ROLLREGELTEXT: Readonly<Record<Rollregel, string>> = Object.freeze({
  godkannare_saknar_roll: 'Personen har inte rollen godkännare i uppdraget. Koppla rollen under Roller i uppdrag först. Inget sparades.',
  styrgruppen_saknas: 'Ingen person har rollen styrgrupp i uppdraget. Koppla styrgruppens personer under Roller i uppdrag först. Inget sparades.',
  eskalering_saknar_roll: 'Eskaleringsgodkännaren har varken rollen godkännare eller styrgrupp i uppdraget. Koppla rollen först. Inget sparades.',
});

export interface KopplaGodkannareInput {
  contract_id: string;
  godkannare_person_id?: string;
  godkannare_ar_styrgruppen?: true;
  godkannare_eskalering_person_id?: string;
}

interface Pekare {
  godkannare_person_id: string | null;
  godkannare_eskalering_person_id: string | null;
  godkannare_ar_styrgruppen: boolean;
}

const TOMMA_PEKARE: Readonly<Pekare> = Object.freeze({
  godkannare_person_id: null, godkannare_eskalering_person_id: null, godkannare_ar_styrgruppen: false,
});

/**
 * Den enda satsen som skriver avtalets pekare. Anroparen håller avtalets rad
 * låst, och projektets status läses därför efter låset: ett avslut skriver varje
 * avtal i uppdraget innan projektet stängs (`avslutaUppdrag`), så ett avslut som
 * pågår har antingen checkats in före läsningen eller väntar på den här
 * transaktionen. Ett avslutat uppdrag tar inte emot någon skrivning härifrån,
 * inte heller en nollning. Databasens undantag för nollningen (0104) finns för
 * personraderingens ON DELETE SET NULL och nås aldrig genom tjänsten.
 */
async function skrivPekare(client: PoolClient, companyId: string, contractId: string, nya: Pekare): Promise<void> {
  const projekt = await client.query<{ status: string }>(
    `SELECT p.status FROM contracts c
       JOIN projects p ON p.id = c.project_id AND p.company_id = c.company_id
      WHERE c.company_id = $1 AND c.id = $2`,
    [companyId, contractId],
  );
  if (projekt.rows[0]?.status === 'closed') {
    throw new ConflictError('rule_violation', 'uppdraget är avslutat — avtalets godkännarpekare går inte att skriva');
  }
  const update = buildAllowlistedUpdate(GODKANNARPEKARE_UPDATE, { ...nya })!;
  await client.query(
    `UPDATE contracts SET ${update.setSql}
      WHERE id = $${update.values.length + 1} AND company_id = $${update.values.length + 2}`,
    [...update.values, contractId, companyId],
  );
}

/**
 * Kopplar avtalets godkännare till personer med en roll i uppdraget.
 *
 * Varje anrop sätter avtalets hela läge: en utelämnad eskalering nollar den
 * gamla, så att en gammal eskalering aldrig står kvar bredvid en ny godkännare
 * utan att någon sett det. Ett avslutat uppdrag ger 409 `rule_violation`, också
 * när anropet bara hade nollat en pekare, och ingenting skrivs.
 */
export async function kopplaGodkannare(
  client: PoolClient, companyId: string, userId: string, input: KopplaGodkannareInput,
): Promise<{ contract_id: string } & Pekare> {
  // (1) Personerna i bolaget, låsta FOR SHARE och före avtalet: en radering av
  // en person låser personen och sedan avtalet, och samma ordning här gör att
  // den ena väntar på den andra, aldrig ett dödläge. Ett samtidigt sfärbyte
  // körs före eller efter, aldrig mitt i. Uppslaget ger personens id i
  // databasens form; indatats id kan ha versaler (UuidSchema godtar dem).
  const lasPerson = async (personId: string | undefined): Promise<string | null> => {
    if (personId === undefined) return null;
    const person = (await client.query<{ id: string }>(
      'SELECT id FROM crm.people WHERE company_id = $1 AND id = $2 FOR SHARE',
      [companyId, personId],
    )).rows[0];
    if (!person) throw new NotFoundError('person');
    return person.id;
  };
  const godkannarId = await lasPerson(input.godkannare_person_id);
  const eskaleringsId = await lasPerson(input.godkannare_eskalering_person_id);

  // (2) Avtalet, låst för raden: två samtidiga kopplingar körs efter varandra.
  const fore = (await client.query<Pekare & { id: string }>(
    `SELECT id, godkannare_person_id, godkannare_eskalering_person_id, godkannare_ar_styrgruppen
       FROM contracts WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, input.contract_id],
  )).rows[0];
  if (!fore) throw new NotFoundError('contract');
  const avtalsId = fore.id;

  // (3) Rollerna i uppdraget. En roll som tas bort samtidigt räknas som borttagen
  // efter kopplingen: pekaren står kvar och svaret visar `roll: null` (R4).
  const rollrader = await client.query<{ person_id: string; role: string }>(
    'SELECT person_id, role FROM crm.contract_roles WHERE company_id = $1 AND contract_id = $2',
    [companyId, avtalsId],
  );
  const harRoll = (personId: string, roller: readonly string[]): boolean =>
    rollrader.rows.some((r) => r.person_id === personId && roller.includes(r.role));

  // (4) Rollregeln, före varje skrivning. Den första som fälls avgör.
  let regel: Rollregel | null = null;
  if (godkannarId !== null && !harRoll(godkannarId, ['approver'])) {
    regel = 'godkannare_saknar_roll';
  } else if (input.godkannare_ar_styrgruppen === true && !rollrader.rows.some((r) => r.role === 'steering_group')) {
    regel = 'styrgruppen_saknas';
  } else if (eskaleringsId !== null && !harRoll(eskaleringsId, ['approver', 'steering_group'])) {
    regel = 'eskalering_saknar_roll';
  }
  if (regel !== null) throw new BadRequestError('rollregeln', ROLLREGELTEXT[regel], { regel });

  // (5) Avtalets hela läge, genom den enda skrivvägen.
  const nya: Pekare = {
    godkannare_person_id: godkannarId,
    godkannare_eskalering_person_id: eskaleringsId,
    godkannare_ar_styrgruppen: input.godkannare_ar_styrgruppen === true,
  };
  await skrivPekare(client, companyId, avtalsId, nya);

  // (6) Auditraden i samma transaktion. Den bär bara id och sanningsvärden,
  // aldrig namn: en pekare dör med personen, och raden överlever den.
  await writeAudit(client, {
    companyId, userId, action: 'uppdrag.godkannare_kopplad',
    entityType: 'contract', entityId: avtalsId,
    details: {
      ...nya,
      fore: {
        godkannare_person_id: fore.godkannare_person_id,
        godkannare_eskalering_person_id: fore.godkannare_eskalering_person_id,
        godkannare_ar_styrgruppen: fore.godkannare_ar_styrgruppen,
      },
    },
  });

  return { contract_id: avtalsId, ...nya };
}

/**
 * Nollar avtalets pekare och styrgruppsmarkering. Anropas av importens
 * godkännande (`sattBaseline` steg g) när godkännar- eller eskaleringstexten
 * ändras, i samma transaktion, så att en gammal pekare aldrig står bredvid en
 * ny text. Ger `true` när något nollades; bara då skrivs en auditrad, så ett
 * avtal utan pekare får ingen ny rad.
 */
export async function nollstallGodkannarpekare(
  client: PoolClient, companyId: string, userId: string, contractId: string,
): Promise<boolean> {
  // De gamla värdena läses i samma transaktion, under radlåset, före nollningen.
  const fore = (await client.query<Pekare>(
    `SELECT godkannare_person_id, godkannare_eskalering_person_id, godkannare_ar_styrgruppen
       FROM contracts WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, contractId],
  )).rows[0];
  if (!fore) throw new NotFoundError('contract');
  if (fore.godkannare_person_id === null && fore.godkannare_eskalering_person_id === null && !fore.godkannare_ar_styrgruppen) {
    return false;
  }

  await skrivPekare(client, companyId, contractId, TOMMA_PEKARE);
  await writeAudit(client, {
    companyId, userId, action: 'uppdrag.godkannare_nollstalld',
    entityType: 'contract', entityId: contractId,
    details: { fore },
  });
  return true;
}

/**
 * Händelsens pekare, härledd ur avtalets pekare när händelsen skrivs. Varje
 * INSERT i uppdrag_leverabel_handelse går genom den.
 *
 * Pekaren kopieras bara när händelsens mottagartext är avtalets godkännartext.
 * Anger anroparen en annan mottagare är avtalets godkännare inte mottagaren, och
 * då hade pekaren påstått något falskt: den blir tom. Funktionen kastar aldrig,
 * inte heller när avtalet saknas, så en överlämning stoppas aldrig av en saknad
 * pekare; satsen efter fäller på sin egen främmande nyckel som förut.
 *
 * Personen låses FOR KEY SHARE, samma lås som händelsens främmande nyckel tar,
 * så att den inte kan raderas innan händelsen är incheckad. SKIP LOCKED gör att
 * funktionen aldrig väntar på personen: bekräftelsen och rutinvägen håller
 * redan avtalets rad här, och en radering håller personen och väntar på
 * avtalets rad (nyckelns ON DELETE SET NULL), så en väntan vore ett dödläge. En
 * person som en annan transaktion håller för radering eller ändring (FOR UPDATE)
 * ger därför tom pekare, och överlämningen går igenom med texten.
 */
export async function mottagarpekare(
  client: PoolClient, companyId: string, contractId: string, mottagare: string | null,
): Promise<{ mottagare_person_id: string | null; mottagare_ar_styrgruppen: boolean }> {
  const tom = { mottagare_person_id: null, mottagare_ar_styrgruppen: false };
  if (mottagare === null) return tom;
  const avtal = (await client.query<{
    godkannare: string | null; godkannare_person_id: string | null; godkannare_ar_styrgruppen: boolean;
  }>(
    `SELECT godkannare, godkannare_person_id, godkannare_ar_styrgruppen
       FROM contracts WHERE company_id = $1 AND id = $2`,
    [companyId, contractId],
  )).rows[0];
  if (!avtal || mottagare.trim() !== avtal.godkannare?.trim()) return tom;
  if (avtal.godkannare_person_id === null) {
    return { mottagare_person_id: null, mottagare_ar_styrgruppen: avtal.godkannare_ar_styrgruppen };
  }
  const person = (await client.query<{ id: string }>(
    'SELECT id FROM crm.people WHERE company_id = $1 AND id = $2 FOR KEY SHARE SKIP LOCKED',
    [companyId, avtal.godkannare_person_id],
  )).rows[0];
  return person ? { mottagare_person_id: person.id, mottagare_ar_styrgruppen: false } : tom;
}

/** En person bakom godkännandet, med sin roll i uppdraget. `roll: null` = rollen är borttagen efter kopplingen. */
export interface Godkannarperson {
  person_id: string;
  namn: string;
  roll: 'approver' | 'steering_group' | null;
  epost: string | null;
}

/**
 * Svaret på «vem godkänner leverabeln». Ett kopplat svar bär personerna ur
 * pekarna och aldrig avtalets texter; ett avtal utan pekare visar texterna
 * märkta *ej kopplad till personer*, så att en tom pekare aldrig ser ut som ett svar.
 */
export type Godkannarsvar =
  | {
    kopplad: true;
    form: 'person' | 'styrgruppen';
    personer: Godkannarperson[];
    eskalering: (Godkannarperson & { markering: 'sista ordet' }) | null;
  }
  | { kopplad: false; text: string | null; eskalering_text: string | null; markering: 'ej kopplad till personer' };

export type LeverabelregisterradMedGodkannare = Registerrad & { godkannare: Godkannarsvar };

/** Avtalets godkännare ur pekarna och rollerna i uppdraget, en gång per avtal. */
export async function godkannarsvar(client: PoolClient, companyId: string, contractId: string): Promise<Godkannarsvar> {
  const avtal = (await client.query<Pekare & { godkannare: string | null; godkannare_eskalering: string | null }>(
    `SELECT godkannare, godkannare_eskalering, godkannare_person_id, godkannare_eskalering_person_id, godkannare_ar_styrgruppen
       FROM contracts WHERE company_id = $1 AND id = $2`,
    [companyId, contractId],
  )).rows[0];
  if (!avtal) throw new NotFoundError('contract');

  // En eskaleringspekare utan godkännarpekare visas inte: utan godkännare finns
  // ingen att ha sista ordet över.
  if (avtal.godkannare_person_id === null && !avtal.godkannare_ar_styrgruppen) {
    return {
      kopplad: false, text: avtal.godkannare, eskalering_text: avtal.godkannare_eskalering,
      markering: 'ej kopplad till personer',
    };
  }

  // Personerna bakom pekarna, var och en med sina roller i uppdraget.
  const utpekade = [avtal.godkannare_person_id, avtal.godkannare_eskalering_person_id].filter((id): id is string => id !== null);
  const rader = (await client.query<{ person_id: string; namn: string; epost: string | null; roller: string[] }>(
    `SELECT p.id AS person_id, p.name AS namn, p.email AS epost,
            ARRAY(SELECT r.role FROM crm.contract_roles r
                   WHERE r.company_id = p.company_id AND r.contract_id = $2 AND r.person_id = p.id) AS roller
       FROM crm.people p
      WHERE p.company_id = $1 AND p.id = ANY($3::uuid[])`,
    [companyId, contractId, utpekade],
  )).rows;
  const person = (id: string | null, roller: readonly ('approver' | 'steering_group')[]): Godkannarperson | null => {
    const rad = rader.find((r) => r.person_id === id);
    if (!rad) return null;
    return { person_id: rad.person_id, namn: rad.namn, roll: roller.find((roll) => rad.roller.includes(roll)) ?? null, epost: rad.epost };
  };

  let personer: Godkannarperson[];
  if (avtal.godkannare_ar_styrgruppen) {
    personer = (await client.query<{ person_id: string; namn: string; epost: string | null }>(
      `SELECT p.id AS person_id, p.name AS namn, p.email AS epost
         FROM crm.contract_roles r
         JOIN crm.people p ON p.id = r.person_id AND p.company_id = r.company_id
        WHERE r.company_id = $1 AND r.contract_id = $2 AND r.role = 'steering_group'
        ORDER BY p.name, p.id`,
      [companyId, contractId],
    )).rows.map((r) => ({ ...r, roll: 'steering_group' as const }));
  } else {
    const godkannare = person(avtal.godkannare_person_id, ['approver']);
    personer = godkannare ? [godkannare] : [];
  }
  const eskalering = person(avtal.godkannare_eskalering_person_id, ['approver', 'steering_group']);
  return {
    kopplad: true,
    form: avtal.godkannare_ar_styrgruppen ? 'styrgruppen' : 'person',
    personer,
    eskalering: eskalering ? { ...eskalering, markering: 'sista ordet' } : null,
  };
}

/**
 * Leverabelregistret med svaret på «vem godkänner» på varje rad, för åtgärden
 * `las_leverabelregister`. Radens egna fält och `varde` är tjänstens; vyn och
 * registerkopian läser fortfarande `lasLeverabelregister` och ser ingen skillnad.
 */
export async function lasLeverabelregisterMedGodkannare(
  client: PoolClient, companyId: string, input: LasLeverabelregisterInput,
): Promise<LeverabelregisterradMedGodkannare[]> {
  const rader = await lasLeverabelregister(client, companyId, input);
  if (rader.length === 0) return [];
  const godkannare = await godkannarsvar(client, companyId, input.contract_id);
  return rader.map((rad) => ({ ...rad, godkannare }));
}
