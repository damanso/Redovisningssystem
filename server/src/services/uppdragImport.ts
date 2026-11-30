// Uppdragsytan S1.2 (story S1.2 ur 1F, PRD FR-1/FR-9/FR-27): uppdraget skapas,
// och det frysta leveranskontraktet sås som baseline.
//
// Två grepp, båda engångs:
//
//   1. `skapaUppdrag` föder bara avtalet. Rotdelen (`UPPDRAG`) föds med
//      baseline version 1 efter godkännandet. Uppsättningens utkast är
//      köposten (B-7), och ett nej lämnar inga avtalsdelar.
//   2. `importeraLeveranskontrakt` förhandsvisar texten och köar `satt_baseline`
//      när den är fryst. `sattBaseline` skriver först efter godkännandet.
//
// Tre regler som filen inte får bryta:
//
//   * **Ingen egen skrivväg till avtalsdelarna.** Varje del skrivs genom
//     `skrivBaselineversion` (services/contracts.ts) — bara INSERT, samma
//     audit och den sista spärren i 0079. Två vägar in till samma tabell betyder två
//     uppsättningar regler, och då är minst en fel utan att någon vet vilken.
//   * **Importen läser aldrig en fil.** Texten kommer som indata (ADR-4/NFR-1);
//     tolkningen sker i den rena parsern `lib/leveranskontrakt.ts`.
//   * **Importen bekräftar aldrig ett tak.** `cap_confirmed` sätts av David
//     (kryssrutan/`upsert_contract_part`), och kräver ett FRYST kontrakt via
//     0068:s `vagrar_baseline_i_utkast`. Ett tak som en maskin bekräftat åt en
//     människa är exakt det oläst tak som aldrig varnar.
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { Actor } from '../http/middleware/authenticate.js';
import { BadRequestError, ConflictError, NotFoundError } from '../lib/errors.js';
import { buildAllowlistedUpdate } from '../lib/updateBuilder.js';
import { safeText } from '../lib/validation.js';
import { kanonisktReferensId, referensFormFel } from '../lib/referens.js';
import { KONTRAKTSDOKUMENT_NYCKEL } from '../lib/kontraktsdokument.js';
import {
  lasUtkastfragor, parseLeveranskontrakt, ROTKOD, STYRNINGSKOD,
  type Datumprecision, type Leveranskontrakt,
} from '../lib/leveranskontrakt.js';
import { kontraktsluckor, kontraktsparter, manifestankare, olastaFormer, OLASTA, type Kontraktsmanifest } from '../lib/kontraktsluckor.js';
import { forslagsunderlag } from '../lib/forslagsunderlag.js';
import { writeAudit } from './auditService.js';
import { createApproval } from './approvals.js';
import { createContract, getContractUsage, skrivBaselineversion } from './contracts.js';
import { nollstallGodkannarpekare } from './uppdragGodkannare.js';
import { koaRegisterkopia, skapaReferens } from './uppdragReferens.js';
// Importcykeln uppdragImport → uppdragSvep → uppdragUndantag → approvalSummary →
// uppdragImport är ofarlig i ESM så länge inget importerat namn läses på modulnivå.
import { UTKASTFRAGENYCKEL, upsertSvepvarden } from './uppdragSvep.js';

// Importens orsak bor i lib (Story 2.2), så att läsvägen når den utan en
// importcykel. Namnet exporteras vidare härifrån för befintliga anropare.
import { IMPORTORSAK } from '../lib/avtalsdelsfalt.js';
export { IMPORTORSAK } from '../lib/avtalsdelsfalt.js';

/**
 * Orsaken som importen skrev före Story 2.1. Rader lagrade med den är
 * oföränderliga (B-7, 0079), så `lika()` godtar den när allt annat är lika — en
 * oförändrad del ska lämnas, inte ge 409 `version_finns` för ett bytt ord.
 */
export const TIDIGARE_IMPORTORSAK = 'import ur leveranskontraktet v1';

interface Avtalsrad {
  id: string;
  name: string;
  signed_date: string | null;
  kontrakt_tillstand: string;
  godkannare: string | null;
  godkannare_eskalering: string | null;
  godkannandeform: string | null;
  godkannare_kalla: string | null;
  bedomning_ankare: string | null;
  bedomning_ankare_kalla: string | null;
  /** Avtalshandlingen — samma pekare som kontraktsytan visar under `dokument`. */
  source_file_id: string | null;
  /** Rytmen ur del 4 som den står lagrad (Story 2.3). Ankaret läses som text; manifestets förslag gäller först efter Davids ja. */
  rytm_text: string | null;
  bedomning_intervall_dagar: number | null;
  bedomning_veckodag: number | null;
  rapport_mottagarkrets: string | null;
}

/**
 * Kolumnerna importen får skriva för rytmen (Story 2.3). Aldrig ett kolumnnamn
 * ur indata, och aldrig ankaret: det sätts av David med sin källa.
 */
const RYTM_UPDATE: Readonly<Record<string, string>> = {
  rytm_text: 'rytm_text',
  bedomning_intervall_dagar: 'bedomning_intervall_dagar',
  bedomning_veckodag: 'bedomning_veckodag',
  rapport_mottagarkrets: 'rapport_mottagarkrets',
};

// Manifestets parter och ankare skrivs bara i godkännandet, med fasta kolumner.
const PARTER_UPDATE: Readonly<Record<string, string>> = {
  godkannare: 'godkannare', godkannare_eskalering: 'godkannare_eskalering',
  godkannandeform: 'godkannandeform', godkannare_kalla: 'godkannare_kalla',
};
const ANKARE_UPDATE: Readonly<Record<string, string>> = {
  bedomning_ankare: 'bedomning_ankare', bedomning_ankare_kalla: 'bedomning_ankare_kalla',
};

async function hamtaAvtal(
  client: PoolClient, companyId: string, contractId: string,
): Promise<Avtalsrad> {
  const res = await client.query<Avtalsrad>(
    `SELECT id, name, signed_date::text, kontrakt_tillstand, godkannare, godkannare_eskalering, source_file_id,
            rytm_text, bedomning_intervall_dagar, bedomning_veckodag, rapport_mottagarkrets,
            godkannandeform, godkannare_kalla, bedomning_ankare::text AS bedomning_ankare, bedomning_ankare_kalla
       FROM contracts WHERE id = $1 AND company_id = $2`,
    [contractId, companyId],
  );
  const rad = res.rows[0];
  if (!rad) throw new NotFoundError('contract');
  return rad;
}

// ---------------------------------------------------------------------------
// skapa_uppdrag
// ---------------------------------------------------------------------------

export interface SkapaUppdragInput {
  project_id: string;
  name: string;
  signed_date?: string;
}

/**
 * Skapar bara avtalet på ett befintligt uppdrag. Uppsättningens utkast är
 * köposten: rotdelen föds med baseline version 1 först efter godkännandet.
 * Ett startdatum krävs före första skrivningen; datum gissas aldrig (B-7).
 */
export async function skapaUppdrag(
  client: PoolClient, companyId: string, userId: string, input: SkapaUppdragInput,
): Promise<Record<string, unknown>> {
  if (!input.signed_date) throw new BadRequestError('valid_from_required',
    'avtalet saknar undertecknandedatum — baselinen kan inte tidsättas');
  const avtal = await createContract(client, companyId, userId, {
    project_id: input.project_id,
    name: input.name,
    signed_date: input.signed_date,
  });
  const contractId = avtal.id as string;

  const rad = await hamtaAvtal(client, companyId, contractId);
  return {
    contract_id: contractId,
    kontrakt_tillstand: rad.kontrakt_tillstand,
    avtal: await getContractUsage(client, companyId, contractId),
  };
}

// ---------------------------------------------------------------------------
// importera_leveranskontrakt
// ---------------------------------------------------------------------------

/**
 * Avtalets handling i Drive (Story 6.4, FR-38, FR-36): ett file-id, aldrig en
 * adress. Id:t görs kanoniskt och prövas som `SkapaReferensSchema` gör, så att
 * en url eller en sökväg fälls med 400 innan något läses, och uppslaget, cachen
 * och referensen får samma id. Revisionen bär ett fryst kontrakt och aldrig ett
 * utkast; det prövas mot texten i importen.
 */
export const KontraktsdokumentindataSchema = z.object({
  extern_id: safeText(200),
  extern_kalla: safeText(200),
  revision: z.number().int().nonnegative().safe().optional(),
  titel: safeText(500).optional(),
}).strict().superRefine((v, ctx) => {
  const fel = referensFormFel('drive', kanonisktReferensId('drive', v.extern_id));
  if (fel) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['extern_id'], message: fel });
}).transform((v) => ({ ...v, extern_id: kanonisktReferensId('drive', v.extern_id) }));

export interface ImporteraLeveranskontraktInput {
  contract_id: string;
  kontraktstext: string;
  manifest?: Kontraktsmanifest;
  dokument?: z.infer<typeof KontraktsdokumentindataSchema>;
}

/** En avtalsdel som importen VILL se — jämförs mot raden som redan finns. */
interface Onskad {
  code: string;
  name: string;
  parent_part_id: string | null;
  cap_hours: number | null;
  cap_amount_ore: number | null;
  start_date: string | null;
  end_date: string | null;
  date_precision: Datumprecision | null;
  sort_order: number;
}

interface Delrad {
  id: string;
  code: string;
  name: string;
  parent_part_id: string | null;
  cap_hours: number | null;
  cap_amount_ore: number | null;
  start_date: string | null;
  end_date: string | null;
  date_precision: Datumprecision | null;
  sort_order: number;
  change_reason: string | null;
  valid_from: string;
}

interface BaselineDel extends Omit<Onskad, 'parent_part_id'> {
  parent_code: string | null;
}

/** Samma delar och NULL-regler för skrivningen och godkännandets före/efter. */
function planeraDelar(k: Leveranskontrakt, avtalsnamn: string): BaselineDel[] {
  return [
    { code: ROTKOD, name: avtalsnamn, parent_code: null, ...k.ram, sort_order: 0 },
    ...k.strommar.map((s, i) => ({
      code: s.kod, name: s.namn ?? s.kod, parent_code: ROTKOD,
      cap_hours: null, cap_amount_ore: null, start_date: s.start_date,
      end_date: s.end_date, date_precision: s.date_precision, sort_order: i + 1,
    })),
    ...k.leverabler.map((l, i) => ({
      code: l.kod, name: l.namn ?? l.kod, parent_code: l.strom_kod ?? ROTKOD,
      cap_hours: l.cap_hours, cap_amount_ore: null, start_date: null,
      end_date: null, date_precision: null, sort_order: i + 1,
    })),
    ...(k.styrning ? [{
      code: k.styrning.kod, name: k.styrning.namn ?? k.styrning.kod, parent_code: ROTKOD,
      cap_hours: k.styrning.cap_hours, cap_amount_ore: null, start_date: null,
      end_date: null, date_precision: null, sort_order: 99,
    }] : []),
  ];
}

function bevaraSaknadeFalt<T extends Pick<Onskad, 'cap_hours' | 'cap_amount_ore' | 'start_date' | 'end_date' | 'date_precision'>>(
  onskad: T, befintlig: Delrad | undefined,
): T {
  return {
    ...onskad,
    cap_hours: onskad.cap_hours ?? befintlig?.cap_hours ?? null,
    cap_amount_ore: onskad.cap_amount_ore ?? befintlig?.cap_amount_ore ?? null,
    start_date: onskad.start_date ?? befintlig?.start_date ?? null,
    end_date: onskad.end_date ?? befintlig?.end_date ?? null,
    date_precision: onskad.date_precision ?? befintlig?.date_precision ?? null,
  };
}

/** Identisk import skriver ingenting; en avvikande lagrad rad fryses av B-7. */
function lika(befintlig: Delrad, onskad: Onskad): boolean {
  return befintlig.name === onskad.name
    && befintlig.parent_part_id === onskad.parent_part_id
    && befintlig.cap_hours === onskad.cap_hours
    && befintlig.cap_amount_ore === onskad.cap_amount_ore
    && befintlig.start_date === onskad.start_date
    && befintlig.end_date === onskad.end_date
    && befintlig.date_precision === onskad.date_precision
    && befintlig.sort_order === onskad.sort_order
    && (befintlig.change_reason === IMPORTORSAK || befintlig.change_reason === TIDIGARE_IMPORTORSAK);
}

/** `lika` under ett exporterat namn, för funktionsprovet (Story 2.1, I9). */
export const likaSomImport = lika;

async function hamtaDelrader(
  client: PoolClient, companyId: string, contractId: string, validFrom: string | null,
): Promise<Delrad[]> {
  const res = await client.query<Delrad>(
    `SELECT id, code, name, parent_part_id, cap_hours::float8 AS cap_hours, cap_amount_ore,
            start_date::text, end_date::text, date_precision, sort_order, change_reason, valid_from::text
       FROM contract_parts
      WHERE company_id = $1 AND contract_id = $2 AND ($3::date IS NULL OR valid_from = $3)
      ORDER BY valid_from, sort_order, code`,
    [companyId, contractId, validFrom],
  );
  return res.rows;
}

async function delarVid(
  client: PoolClient, companyId: string, contractId: string, validFrom: string,
): Promise<Map<string, Delrad>> {
  return new Map((await hamtaDelrader(client, companyId, contractId, validFrom)).map((r) => [r.code, r]));
}

/** Läser exakt den version importen skriver, även efter tidigare människobeslut. */
export async function lasBaselineandring(
  client: PoolClient, companyId: string, contractId: string, kontrakt: Leveranskontrakt,
): Promise<{
  fore: BaselineDel[]; efter: BaselineDel[]; finnsBaseline: boolean; valid_from: string | null;
  andraVersioner: Array<BaselineDel & { valid_from: string }>;
}> {
  const avtal = await hamtaAvtal(client, companyId, contractId);
  const alla = await hamtaDelrader(client, companyId, contractId, null);
  const befintliga = new Map(alla.filter((r) => r.valid_from === avtal.signed_date).map((r) => [r.code, r]));
  const koder = new Map(alla.map((r) => [r.id, r.code]));
  const tillDel = (r: Delrad): BaselineDel => ({
    code: r.code, name: r.name, parent_code: r.parent_part_id ? koder.get(r.parent_part_id) ?? r.parent_part_id : null,
    cap_hours: r.cap_hours, cap_amount_ore: r.cap_amount_ore, start_date: r.start_date,
    end_date: r.end_date, date_precision: r.date_precision, sort_order: r.sort_order,
  });
  const fore = [...befintliga.values()].map(tillDel);
  const andraVersioner = alla.filter((r) => r.valid_from !== avtal.signed_date)
    .map((r) => ({ ...tillDel(r), valid_from: r.valid_from }));
  const efter = new Map(fore.map((r) => [r.code, r]));
  for (const del of planeraDelar(kontrakt, avtal.name)) {
    efter.set(del.code, {
      ...bevaraSaknadeFalt(del, befintliga.get(del.code)),
      parent_code: del.parent_code ?? efter.get(del.code)?.parent_code ?? null,
    });
  }
  const finnsBaseline = alla.some((r) => r.code !== ROTKOD
    || r.change_reason !== null || r.start_date !== null || r.end_date !== null
    || r.cap_hours !== null || r.cap_amount_ore !== null);
  return { fore, efter: [...efter.values()], finnsBaseline, valid_from: avtal.signed_date, andraVersioner };
}

async function delId(
  client: PoolClient, companyId: string, contractId: string, code: string, validFrom: string,
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `SELECT id FROM contract_parts
      WHERE company_id = $1 AND contract_id = $2 AND code = $3 AND valid_from = $4`,
    [companyId, contractId, code, validFrom],
  );
  const rad = res.rows[0];
  if (!rad) throw new NotFoundError('contract_part');
  return rad.id;
}

/**
 * Identisk import lämnas orörd. En avvikande lagrad rad ger version_finns
 * genom skrivBaselineversion; hela godkännandet rullas tillbaka (B-7).
 * Parserns saknade fält suddar aldrig ett värde ur planen.
 */
async function skrivDel(
  client: PoolClient, companyId: string, userId: string,
  contractId: string, validFrom: string, onskad: Onskad, befintlig: Delrad | undefined,
): Promise<{ id: string; skriven: boolean }> {
  if (befintlig && lika(befintlig, bevaraSaknadeFalt(onskad, befintlig))) return { id: befintlig.id, skriven: false };
  await skrivBaselineversion(client, companyId, userId, {
    contract_id: contractId,
    code: onskad.code,
    name: onskad.name,
    parent_part_id: onskad.parent_part_id ?? undefined,
    cap_hours: onskad.cap_hours ?? undefined,
    cap_amount_ore: onskad.cap_amount_ore ?? undefined,
    start_date: onskad.start_date ?? undefined,
    end_date: onskad.end_date ?? undefined,
    date_precision: onskad.date_precision ?? undefined,
    sort_order: onskad.sort_order,
    valid_from: validFrom,
    change_reason: IMPORTORSAK,
  });
  return {
    id: await delId(client, companyId, contractId, onskad.code, validFrom),
    skriven: true,
  };
}

/** De kontraktsburna fält som texten INTE gav. Saknat ska synas som saknat. */
function saknadeFalt(k: Leveranskontrakt): string[] {
  const saknas: string[] = [];
  const kolla = (namn: string, varde: unknown): void => {
    if (varde === null || varde === undefined) saknas.push(namn);
  };
  kolla('ram.cap_hours', k.ram.cap_hours);
  kolla('ram.cap_amount_ore', k.ram.cap_amount_ore);
  kolla('ram.start_date', k.ram.start_date);
  kolla('ram.end_date', k.ram.end_date);
  kolla('ram.date_precision', k.ram.date_precision);
  for (const s of k.strommar) {
    kolla(`${s.kod}.start_date`, s.start_date);
    kolla(`${s.kod}.end_date`, s.end_date);
    kolla(`${s.kod}.date_precision`, s.date_precision);
  }
  for (const l of k.leverabler) {
    kolla(`${l.kod}.strom_kod`, l.strom_kod);
    kolla(`${l.kod}.cap_hours`, l.cap_hours);
    kolla(`${l.kod}.klausul`, l.klausul);
    kolla(`${l.kod}.acceptanskriterium`, l.acceptanskriterium);
    kolla(`${l.kod}.uppfoljningsmatt`, l.uppfoljningsmatt);
    kolla(`${l.kod}.matt_lasvag`, l.matt_lasvag);
  }
  if (k.styrning) kolla(`${STYRNINGSKOD}.cap_hours`, k.styrning.cap_hours);
  // Story 2.3: ett mått utan läsväg lagras med läsvägen saknad, och det syns här.
  for (const m of k.matt) kolla(`uppfoljning.${m.namn}.lasvag`, m.lasvag);
  kolla('godkannare', k.godkannare);
  kolla('godkannare_eskalering', k.godkannare_eskalering);
  return saknas;
}

/** Läser förslagets underlag mot avtalets aktuella värden, utan att skriva. */
export async function lasForslagsunderlag(
  client: PoolClient, companyId: string, contractId: string, kontrakt: Leveranskontrakt, manifest: Kontraktsmanifest | null,
) {
  const avtal = await hamtaAvtal(client, companyId, contractId);
  return {
    ...forslagsunderlag(kontrakt, manifest, avtal),
    befintligt: { ankare: avtal.bedomning_ankare, kalla: avtal.bedomning_ankare_kalla },
  };
}

/** Utfallet av länkningen, i importens svar: aldrig ett tyst påstående om en version. */
interface Dokumentlankning {
  referens_id: string;
  /** Skapades referensen nu, eller fanns den redan? */
  ny: boolean;
  /** Är referensen en kontraktsversion (nyckelrymden och en fryst revision)? */
  version: boolean;
  /** Den lagrade revisionen, som aldrig skrivs om (0093). */
  revision: number | null;
}

/**
 * Spärrgrinden före varje skrivning med ett dokument (Story 6.4, FR-38): ett
 * file-id som svepet sett utanför uppdragets spärrmapp skrivs aldrig, varken
 * som kontraktsversion eller som utkastets dokument i cachen. Det är importens
 * enda spärrkontroll, och båda grenarna går igenom den innan något skrivs.
 *
 * Spärren gäller filen och inte raden, så alla avtalets Drive-referenser till
 * samma id läses, registerkopians också (samma fråga som kvittensen). Avtalslåset
 * tas först, i husets låsordning, så att en samtidig spärrdom och importen ser
 * varandras skrivning.
 */
async function kravInnanforSparr(
  client: PoolClient, companyId: string, contractId: string, externId: string,
): Promise<void> {
  await client.query('SELECT id FROM contracts WHERE id = $1 AND company_id = $2 FOR UPDATE', [contractId, companyId]);
  const utanfor = await client.query(
    `SELECT 1 FROM uppdrag_referens
      WHERE company_id = $1 AND contract_id = $2 AND sort = 'drive' AND extern_id = $3
        AND status = 'utanfor_sparr'`,
    [companyId, contractId, externId],
  );
  if (utanfor.rows.length > 0) {
    throw new ConflictError('utanfor_sparr', 'filen ligger enligt svepet utanför uppdragets spärrmapp och kan inte länkas');
  }
}

/**
 * Länkar det frysta kontraktets handling som en kontraktsversion (Story 6.4,
 * FR-36), under avtalslåset som importen redan tagit och efter spärrgrinden.
 * Uppslaget är överlämningens (`overlamningsreferens`): kopieposter är aldrig
 * handlingar.
 *
 * Referensens unikhet tillåter en rad per fil och avtal i alla nyckelrymder.
 * Finns filen redan skrivs därför ingenting: en fil som är länkad som till
 * exempel en överlämnad handling blir ingen version, och en fryst version
 * behåller sin revision. Svaret säger vilket det blev.
 */
async function lankaKontraktsdokument(
  client: PoolClient, companyId: string, contractId: string,
  dokument: NonNullable<ImporteraLeveranskontraktInput['dokument']>, revision: number,
): Promise<Dokumentlankning> {
  const fanns = (await client.query<{ id: string; extern_nyckel: string | null; revision: number | null }>(
    `SELECT id, extern_nyckel, revision FROM uppdrag_referens
      WHERE company_id = $1 AND contract_id = $2 AND sort = 'drive' AND extern_id = $3
        AND extern_nyckel IS DISTINCT FROM 'registerkopia'`,
    [companyId, contractId, dokument.extern_id],
  )).rows[0];
  if (fanns) {
    return {
      referens_id: fanns.id, ny: false,
      version: fanns.extern_nyckel === KONTRAKTSDOKUMENT_NYCKEL && fanns.revision !== null,
      revision: fanns.revision,
    };
  }
  const skapad = await skapaReferens(client, companyId, {
    contract_id: contractId, sort: 'drive', extern_id: dokument.extern_id,
    extern_nyckel: KONTRAKTSDOKUMENT_NYCKEL, extern_kalla: dokument.extern_kalla,
    titel_vid_lankning: dokument.titel, revision,
  });
  return { referens_id: skapad.id, ny: true, version: true, revision };
}

export async function importeraLeveranskontrakt(
  client: PoolClient, companyId: string, userId: string, actor: Actor, input: ImporteraLeveranskontraktInput,
): Promise<Record<string, unknown>> {
  const kontrakt = parseLeveranskontrakt(input.kontraktstext);
  const avtal = await hamtaAvtal(client, companyId, input.contract_id);
  const olast = olastaFormer(kontrakt);
  if (olast.length > 0) {
    throw new BadRequestError('kontrakt_olasbart', `${olast.map((f) => OLASTA[f]).join('; ')}. Ingenting skrevs.`, { olast });
  }
  // Story 6.4, FR-36: en kontraktsversion bär sin revision, och ett levande
  // utkast har ingen. Båda felen är anropets och fälls innan något skrivs.
  if (input.dokument?.revision !== undefined && kontrakt.kontrakt_tillstand === 'utkast') {
    throw new BadRequestError('dokument_revision_i_utkast',
      'ett utkast har ingen fryst version — revisionen skickas när kontraktet är fryst');
  }
  if (input.dokument && input.dokument.revision === undefined && kontrakt.kontrakt_tillstand === 'fryst') {
    throw new BadRequestError('dokument_revision_saknas', 'en fryst kontraktsversion bär sin revision i Drive (FR-36)');
  }
  // Story 6.4: spärren prövas här, före båda grenarnas skrivning, så att
  // utkastets cache aldrig får ett dokument som svepet sett utanför spärren.
  if (input.dokument) await kravInnanforSparr(client, companyId, avtal.id, input.dokument.extern_id);
  const underlag = forslagsunderlag(kontrakt, input.manifest ?? null, avtal);
  const forslag = {
    parter: underlag.parter, ankare: underlag.ankare, luckor: underlag.luckor,
    uppdrag: { code: ROTKOD, ...kontrakt.ram },
    strommar: kontrakt.strommar,
    leverabler: kontrakt.leverabler,
    styrning: kontrakt.styrning,
    saknade_falt: saknadeFalt(kontrakt),
  };
  const svar = { contract_id: input.contract_id, kontrakt_tillstand: kontrakt.kontrakt_tillstand, forslag };
  if (kontrakt.kontrakt_tillstand === 'utkast') {
    // Utkastläget skriver bara en sak (B-14): frågornas rubriker och dokumentets
    // referens, i ett eget omfång som svepet varken skriver eller raderar.
    // Ingen kopia av texten — dess identitet räcker (NFR-12, CACHE).
    const utkastfragor = lasUtkastfragor(input.kontraktstext);
    await upsertSvepvarden(client, companyId, avtal.id, [{
      nyckel: UTKASTFRAGENYCKEL,
      varde: {
        fragor: utkastfragor.map((rubrik) => ({ rubrik })),
        source_file_id: avtal.source_file_id,
        kontraktstext_sha256: createHash('sha256').update(input.kontraktstext, 'utf8').digest('hex'),
        // Story 6.4: förhandlingsutkastets dokument i Drive står i cachen och
        // aldrig som referens. Ett utkast har ingen fryst revision, och en
        // referens hade hindrat samma fil från att bli en version när den fryses.
        ...(input.dokument ? {
          dokument: { extern_id: input.dokument.extern_id, extern_kalla: input.dokument.extern_kalla, titel: input.dokument.titel ?? null },
        } : {}),
      },
      kalla: 'importera_leveranskontrakt',
    }], 'kontrakt_utkastfragor');
    return { ...svar, utkastfragor };
  }
  if (kontrakt.kontrakt_tillstand !== 'fryst') return svar;
  if (!avtal.signed_date) {
    throw new BadRequestError('valid_from_required', 'avtalet saknar undertecknandedatum — baselinen kan inte tidsättas');
  }
  // En köpost per källa (B-8): källan är trippeln (avtal, text, manifest), och finns en
  // `satt_baseline` för trippeln i någon status köas ingen ny — inte heller efter
  // Davids nej. Radlåset på avtalet serialiserar två samtidiga importer, och
  // uppslaget sker före INSERT i stället för att en krock fångas (lärdom 2).
  await client.query('SELECT id FROM contracts WHERE id = $1 AND company_id = $2 FOR UPDATE', [input.contract_id, companyId]);
  // Story 6.4: versionen länkas före uppslaget av köposten, så att en ny fil
  // till samma text också länkas när baselinen redan är köad.
  const dokument = input.dokument?.revision !== undefined
    ? { dokument: await lankaKontraktsdokument(client, companyId, input.contract_id, input.dokument, input.dokument.revision) }
    : {};
  const befintlig = (await client.query<{ id: string; status: string }>(
    `SELECT id, status FROM action_approvals
      WHERE company_id = $1 AND action = 'satt_baseline'
        AND lower(input->>'contract_id') = lower($2) AND input->>'kontraktstext' = $3
        AND (input->'manifest') IS NOT DISTINCT FROM $4::jsonb
      ORDER BY created_at, id LIMIT 1`,
    [companyId, input.contract_id, input.kontraktstext, input.manifest === undefined ? null : JSON.stringify(input.manifest)],
  )).rows[0];
  if (befintlig) return { ...svar, approval_id: befintlig.id, redan_koad: true, kostatus: befintlig.status, ...dokument };

  // Köpostens indata är källan och inget mer: `satt_baseline`s strikta schema
  // fäller annars köposten vid godkännandet, och dokumentet är redan länkat.
  const koindata: Record<string, unknown> = {
    contract_id: input.contract_id, kontraktstext: input.kontraktstext,
    ...(input.manifest !== undefined ? { manifest: input.manifest } : {}),
  };
  const koad = await createApproval(client, companyId, userId, actor, 'satt_baseline', koindata);
  await writeAudit(client, {
    companyId, userId, action: 'action.approval_requested',
    entityType: 'approval', entityId: koad.id,
    details: { action: 'satt_baseline', actor },
  });
  return { ...svar, approval_id: koad.id, redan_koad: false, ...dokument };
}

/** Den tidigare importskrivningen, körd av `approveAction` i samma tenanttransaktion. */
export async function sattBaseline(
  client: PoolClient, companyId: string, userId: string, input: ImporteraLeveranskontraktInput,
): Promise<Record<string, unknown>> {
  const kontrakt = parseLeveranskontrakt(input.kontraktstext);
  if (kontrakt.kontrakt_tillstand !== 'fryst') {
    throw new BadRequestError('kontrakt_not_frozen', 'baseline kräver kontrakt_tillstand: fryst i kontraktstexten');
  }
  const avtal = await hamtaAvtal(client, companyId, input.contract_id);
  const validFrom = avtal.signed_date;
  if (!validFrom) {
    throw new BadRequestError(
      'valid_from_required',
      'avtalet saknar undertecknandedatum — baselinen kan inte tidsättas',
    );
  }

  const befintliga = await delarVid(client, companyId, input.contract_id, validFrom);
  const skriv = (onskad: Onskad): Promise<{ id: string; skriven: boolean }> =>
    skrivDel(client, companyId, userId, input.contract_id, validFrom, onskad, befintliga.get(onskad.code));

  let skrivnaDelar = 0;
  const rakna = (utfall: { id: string; skriven: boolean }): string => {
    if (utfall.skriven) skrivnaDelar += 1;
    return utfall.id;
  };

  // (a)–(d): samma plan som godkännandekortet, i föräldraordning.
  // Leverabler får inga egna datum; NULL lämnar tidigare beslutade datum kvar.
  const delIds = new Map<string, string>();
  const stromkoder = new Set(kontrakt.strommar.map((s) => s.kod));
  for (const del of planeraDelar(kontrakt, avtal.name)) {
    const leverabel = kontrakt.leverabler.find((l) => l.kod === del.code);
    if (leverabel?.strom_kod !== null && leverabel?.strom_kod !== undefined
      && !stromkoder.has(leverabel.strom_kod)) {
      throw new BadRequestError(
        'unknown_parent_code',
        `leverabeln ${del.code} pekar på strömmen ${del.parent_code} som inte finns i kontraktstexten`,
      );
    }
    const { parent_code, ...onskad } = del;
    delIds.set(del.code, rakna(await skriv({
      ...onskad, parent_part_id: parent_code === null ? null : delIds.get(parent_code)!,
    })));
  }

  // (e) Leverabelregistret. UNIQUE (contract_id, kod) bär idempotensen: en rad
  // som redan finns rörs inte, för dess `status` är modulens egen sanning och
  // en import ska aldrig nollställa någons framsteg.
  let nyaLeverabelrader = 0;
  for (const leverabel of kontrakt.leverabler) {
    const res = await client.query(
      `INSERT INTO uppdrag_leverabel
         (company_id, contract_id, kod, klausul, acceptanskriterium, uppfoljningsmatt, matt_lasvag)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT ON CONSTRAINT uppdrag_leverabel_kod_uk DO NOTHING`,
      [companyId, input.contract_id, leverabel.kod, leverabel.klausul, leverabel.acceptanskriterium,
        leverabel.uppfoljningsmatt, leverabel.matt_lasvag],
    );
    nyaLeverabelrader += res.rowCount ?? 0;
  }

  // (e2) Registret har ändrats — alltså ska den frysta kopian skrivas om. Kön
  // sätts i SAMMA transaktion som registerraderna: rullas importen tillbaka
  // finns ingen köpost som pekar på ett register som aldrig skrevs, och går
  // importen igenom kan kopian aldrig glömmas bort. Repot skriver inte kopian
  // och ringer inte Drive (ADR-4) — Hermes tömmer kön (S7.5).
  //
  // Anropet är ovillkorligt, också när importen inte ändrade en rad. En kopia
  // som skrivs om identiskt kostar ingenting hos Hermes; en registerändring som
  // INTE köades är en tyst avvikelse mellan registret och kundens mapp, och den
  // syns först när någon läser fel fil.
  await koaRegisterkopia(client, companyId, input.contract_id);

  // (f) Scopelinjerna. Tabellen har ingen unik nyckel och `app` har ingen
  // DELETE-rätt på den (0068), så dubbletterna hindras genom att raden läses
  // innan den skrivs — inte genom att tabellen töms.
  const fanns = await client.query<{ sort: string; text: string }>(
    'SELECT sort, text FROM uppdrag_scopelinje WHERE company_id = $1 AND contract_id = $2',
    [companyId, input.contract_id],
  );
  const nycklar = new Set(fanns.rows.map((r) => `${r.sort}|${r.text}`));
  let nyaScopelinjer = 0;
  for (const [i, linje] of kontrakt.scopelinjer.entries()) {
    if (nycklar.has(`${linje.sort}|${linje.text}`)) continue;
    await client.query(
      `INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text, klausul, ordning)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [companyId, input.contract_id, linje.sort, linje.text, linje.klausul, i],
    );
    nycklar.add(`${linje.sort}|${linje.text}`);
    nyaScopelinjer += 1;
  }

  // (g) En källa för samtliga parter (B3). Utelämnad eskalering/form i
  // manifestet betyder NULL, aldrig en blandning med kontraktets värden.
  const parter = kontraktsparter(kontrakt, input.manifest ?? null);
  const partsfalt = {
    godkannare: parter.godkannare, godkannare_eskalering: parter.godkannare_eskalering,
    godkannandeform: parter.godkannandeform, godkannare_kalla: parter.kalla,
  };
  // Story 9.2 (FR-42): jämförelsen görs mot avtalets lagrade parter, lästa under
  // radlåset som steg (j). `avtal` lästes före låset, och en import eller en
  // koppling som checkats in sedan dess hade annars jämförts mot en text som
  // inte längre står i avtalet, med en gammal pekare kvar bredvid den nya texten.
  const lagrade = (await client.query<Pick<Avtalsrad, keyof typeof partsfalt>>(
    `SELECT godkannare, godkannare_eskalering, godkannandeform, godkannare_kalla
       FROM contracts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
    [input.contract_id, companyId],
  )).rows[0];
  if (!lagrade) throw new NotFoundError('contract');
  const parterAndrade = parter.godkannare !== null
    && Object.entries(partsfalt).some(([falt, varde]) => lagrade[falt as keyof typeof partsfalt] !== varde);
  if (parterAndrade) {
    const update = buildAllowlistedUpdate(PARTER_UPDATE, partsfalt)!;
    await client.query(
      `UPDATE contracts SET ${update.setSql}
        WHERE id = $${update.values.length + 1} AND company_id = $${update.values.length + 2}`,
      [...update.values, input.contract_id, companyId],
    );
    // Story 9.2 (FR-42): en ny godkännar- eller eskaleringstext nollar
    // avtalets pekare i samma transaktion, så att en gammal pekare aldrig står
    // bredvid en ny text. Det här är textens enda skrivväg.
    if (lagrade.godkannare !== partsfalt.godkannare || lagrade.godkannare_eskalering !== partsfalt.godkannare_eskalering) {
      await nollstallGodkannarpekare(client, companyId, userId, avtal.id);
    }
  }

  // (h) Uppföljningsmåtten ur del 3 (Story 2.3, FR-19), i textens ordning.
  // UNIQUE (contract_id, namn) bär idempotensen, som för leverabelregistret:
  // en rad som redan finns rörs inte, och `app` har ingen UPDATE på tabellen.
  let mattSkapade = 0;
  for (const [ordning, m] of kontrakt.matt.entries()) {
    const res = await client.query(
      `INSERT INTO uppdrag_matt
         (company_id, contract_id, namn, hur_ofta, kallreferenser, lasvag, larmregel, larmregel_lage, utfall_lage, ordning)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT ON CONSTRAINT uppdrag_matt_namn_uk DO NOTHING`,
      [companyId, input.contract_id, m.namn, m.hur_ofta, m.kallreferenser, m.lasvag, m.larmregel,
        m.larmregel_lage, m.utfall_lage, ordning],
    );
    mattSkapade += res.rowCount ?? 0;
  }

  // (i) Rytmen ur del 4 (Story 2.3, FR-14). Bara när texten gav en rytm och den
  // skiljer sig från raden: hittade texten ingen rytm har den inte sagt att
  // rytmen är tom, och en oförändrad rad får ingen UPDATE (då står `updated_at`
  // kvar). Ankaret skrivs separat i steg (j), genom samma mänskliga ja.
  const rytm = kontrakt.rytm;
  const rytmAndrad = rytm !== null && (rytm.rytm_text !== avtal.rytm_text
    || rytm.bedomning_intervall_dagar !== avtal.bedomning_intervall_dagar
    || rytm.bedomning_veckodag !== avtal.bedomning_veckodag
    || rytm.rapport_mottagarkrets !== avtal.rapport_mottagarkrets);
  if (rytmAndrad) {
    const update = buildAllowlistedUpdate(RYTM_UPDATE, { ...rytm });
    if (update) {
      await client.query(
        `UPDATE contracts SET ${update.setSql}
          WHERE id = $${update.values.length + 1} AND company_id = $${update.values.length + 2}`,
        [...update.values, input.contract_id, companyId],
      );
    }
  }

  // (j) Ankaret avgörs mot rytmen EFTER steg (i). Radlåset serialiserar
  // ett samtidigt ankarbeslut; även UPDATE jämför det nyss lästa datumet.
  const ankarunderlag = (await client.query<Pick<Avtalsrad,
    'bedomning_intervall_dagar' | 'bedomning_veckodag' | 'bedomning_ankare' | 'bedomning_ankare_kalla'>>(
    `SELECT bedomning_intervall_dagar, bedomning_veckodag, bedomning_ankare::text AS bedomning_ankare,
            bedomning_ankare_kalla FROM contracts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
    [input.contract_id, companyId],
  )).rows[0];
  if (!ankarunderlag) throw new NotFoundError('contract');
  const ankare = manifestankare(input.manifest ?? null, {
    intervall_dagar: ankarunderlag.bedomning_intervall_dagar, veckodag: ankarunderlag.bedomning_veckodag,
  }, { ankare: ankarunderlag.bedomning_ankare, kalla: ankarunderlag.bedomning_ankare_kalla });
  const ankareAndrat = ankare.lage === 'lagras' || ankare.lage === 'andras';
  if (ankareAndrat) {
    const update = buildAllowlistedUpdate(ANKARE_UPDATE, { bedomning_ankare: ankare.ankare, bedomning_ankare_kalla: ankare.kalla })!;
    await client.query(
      `UPDATE contracts SET ${update.setSql}
        WHERE id = $${update.values.length + 1} AND company_id = $${update.values.length + 2}
          AND bedomning_ankare IS NOT DISTINCT FROM $${update.values.length + 3}::date`,
      [...update.values, input.contract_id, companyId, ankarunderlag.bedomning_ankare],
    );
  }

  const oforandrad = skrivnaDelar === 0 && nyaLeverabelrader === 0
    && nyaScopelinjer === 0 && !parterAndrade && mattSkapade === 0 && !rytmAndrad && !ankareAndrat;

  // Auditraden skrivs ALLTID: den är spåret av att importen kördes, inte av en
  // ändring — samma hållning som `action.approval_requested`. Att en andra
  // körning inte ändrade något står i raden, det är inte dolt genom tystnad.
  await writeAudit(client, {
    companyId, userId, action: 'uppdrag.leveranskontrakt_importerat',
    entityType: 'contract', entityId: input.contract_id,
    details: {
      oforandrad,
      avtalsdelar_skrivna: skrivnaDelar,
      leverabelrader_skapade: nyaLeverabelrader,
      scopelinjer_skapade: nyaScopelinjer,
      matt_skapade: mattSkapade,
      rytm_andrad: rytmAndrad,
      parter_andrade: parterAndrade,
      ankare: ankare.lage,
      saknade_falt: saknadeFalt(kontrakt),
    },
  });

  const efterAvtal = await hamtaAvtal(client, companyId, input.contract_id);
  return {
    contract_id: input.contract_id,
    oforandrad,
    uppdrag: {
      code: ROTKOD,
      ...kontrakt.ram,
    },
    strommar: kontrakt.strommar.length,
    leverabler: kontrakt.leverabler.length,
    styrning: kontrakt.styrning !== null,
    avtalsdelar_skrivna: skrivnaDelar,
    leverabelrader_skapade: nyaLeverabelrader,
    scopelinjer_skapade: nyaScopelinjer,
    matt_skapade: mattSkapade,
    rytm_andrad: rytmAndrad,
    parter: {
      godkannare: efterAvtal.godkannare, godkannare_eskalering: efterAvtal.godkannare_eskalering,
      godkannandeform: efterAvtal.godkannandeform, kalla: efterAvtal.godkannare_kalla,
    },
    parter_skillnader: parter.skillnader,
    ankare,
    luckor: kontraktsluckor({ leverabler: kontrakt.leverabler, mottagarpart: efterAvtal.godkannare }),
    godkannare: efterAvtal.godkannare,
    godkannare_eskalering: efterAvtal.godkannare_eskalering,
    saknade_falt: saknadeFalt(kontrakt),
    avtal: await getContractUsage(client, companyId, input.contract_id),
  };
}
