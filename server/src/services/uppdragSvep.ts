// Uppdragsytan (1E ADR-2, ADR-4): uppdrag_svepvarde är CACHE — varje värde går
// att räkna om ur svepets indata, och tabellen får tömmas utan att något
// förloras utom fart. Det påståendet är bara sant om skrivningen är
// deterministisk och idempotent: samma indata → samma rader, hur många gånger
// som helst. Den här hjälparen är den enda vägen in i tabellen, och
// agandegrans-cache-provet fryser ett indata, tömmer, skriver om och jämför.
//
// Mottagna beslut verkställs först genom kärnans injicerade återförsökssteg.
// Svepet självt (kor_uppdragssvep, S7.3) ligger längst ned i filen och anropar
// upsertSvepvarden med sina härledda värden. Skrivningen här uppe är den enda
// vägen in i tabellen — ingen härledning, inga externa anrop (ADR-4:
// redovisningen ringer aldrig ut).
// Täckningssteget (B-3, Story 1.6) läser bara egna tabeller och går därför
// över alla öppna avtal, även dem Hermes inte lämnat observationer för.
// Story 1.19 (B-5) lägger nej-utkasten i arbetslistan (`oppna_utkast`), lästa ur
// de frysta beslutsraderna med en fråga, utan att något skrivs, byggs om eller skickas.
import type { PoolClient } from 'pg';
import { KALLA_REDOVISNING } from '../lib/lasvarde.js';
import { beraknaTackning, MANDATKALLOR, TACKNINGSNYCKEL, type Mandatkalla } from './uppdragUndantag.js';
import { z } from 'zod';
import type { Actor } from '../http/middleware/authenticate.js';
import { NotFoundError } from '../lib/errors.js';
import { byggKostnadsunderlag } from '../lib/beslutsunderlag.js';
import { valjBindningsmal, forifyllBindning, bindningsniva, type Bindningsniva } from '../lib/bindningsmal.js';
import { ROTKOD } from '../lib/leveranskontrakt.js';
import { INGEN_BOKAD_FRAMTID, UNDERLAGET_KUNDE_INTE_LASAS } from '../lib/prognosplats.js';
import { harledTroskellarm, type Plandel, type Trosklar } from '../lib/troskel.js';
import { IsoDateSchema, UuidSchema, safeText } from '../lib/validation.js';
import { forbrukningForAvtal, gallandeTaxa, type Delforbrukning } from './contracts.js';
import { timeEntryAmountOre } from './projects.js';
import {
  bindSvepetsForslag, tomtBindningsutfall,
  type Bindningsdel, type Bindningsutfall, type Kostnadsforslag,
} from './uppdragKostnad.js';
import { lasLeverabelregister } from './uppdragRegister.js';
import {
  OvrigtForslagSchema, koaOvrigtForslag, listaOvrigtKandidater, tomtOvrigtutfall,
  type Ovrigtkandidat, type Ovrigtutfall,
} from './uppdragOvrigt.js';
import {
  DriveRapportSchema, REFERENSSORTER, ReferenslageSchema, hamtaDriveKo, rapporteraDriveKopia,
  tillhorSparrmapp, verifieraReferens, SENASTE_KOPIEPOST, frysOversattaKoposter,
  type Kopost, type Referenssort, type Verifieringsutfall,
} from './uppdragReferens.js';

export interface Svepvarde {
  /** Nyckeln per uppdrag, t.ex. 'prognos', 'statusforslag:L3', 'sparrmapp'. */
  nyckel: string;
  /** Det härledda värdet. Vad som helst som är JSON. */
  varde: unknown;
  /** Varifrån värdet kom (kalender/drive/mejl/redovisning) — .farskhet läser den. */
  kalla?: string | null;
}

/**
 * Utkastets frågerubriker (Story 2.1, B-14). Skrivs bara av importens
 * utkastläge, i ett eget omfång — annars hade nästa svep raderat nyckeln,
 * eftersom standardomfånget tar bort varje nyckel som saknas i dess indata.
 */
export const UTKASTFRAGENYCKEL = 'kontrakt_utkastfragor';

/**
 * Skriver svepets värden för ett uppdrag med upsert på
 * (company_id, contract_id, nyckel) — 0068:s uppdrag_svepvarde_uk. Två
 * körningar på samma indata ger exakt samma rader (last_nar undantaget:
 * den säger NÄR värdet lästes, inte VAD det är). Nycklar som inte längre
 * finns i indata tas bort inom samma omfång.
 *
 * Två nycklar är reserverade och har var sitt omfång: `tackning`
 * (täckningssteget) och `kontrakt_utkastfragor` (importens utkastläge). Ett
 * reserverat omfång skriver bara sin egen nyckel och raderar bara den.
 * Standardomfånget 'svep' varken skriver eller raderar någon reserverad nyckel;
 * ett indata med en sådan kastar. Stegen kan därför inte radera varandras
 * cache. Tom lista tömmer bara eget omfång. Sorteras på nyckel så
 * skrivordningen är deterministisk.
 */
export async function upsertSvepvarden(
  client: PoolClient, companyId: string, contractId: string, varden: Svepvarde[],
  omfang: 'svep' | 'tackning' | 'kontrakt_utkastfragor' = 'svep',
): Promise<{ skrivna: number; borttagna: number }> {
  const sorterade = [...varden].sort((a, b) => a.nyckel.localeCompare(b.nyckel, 'sv'));
  const nycklar = sorterade.map((v) => v.nyckel);
  if (new Set(nycklar).size !== nycklar.length) {
    throw new Error('upsertSvepvarden: samma nyckel två gånger i ett svep');
  }
  // Läses här och inte på modulnivå: importcykeln via uppdragUndantag (ESM).
  const reserverade: string[] = [TACKNINGSNYCKEL, UTKASTFRAGENYCKEL];
  const egen = omfang === 'tackning' ? TACKNINGSNYCKEL : omfang === 'kontrakt_utkastfragor' ? UTKASTFRAGENYCKEL : null;
  for (const v of sorterade) {
    if (egen === null ? reserverade.includes(v.nyckel) : v.nyckel !== egen) {
      throw new Error(`upsertSvepvarden: nyckeln ${v.nyckel} hör inte till omfånget ${omfang}`);
    }
  }
  for (const v of sorterade) {
    await client.query(
      `INSERT INTO uppdrag_svepvarde (company_id, contract_id, nyckel, varde, kalla, last_nar)
       VALUES ($1, $2, $3, $4::jsonb, $5, now())
       ON CONFLICT ON CONSTRAINT uppdrag_svepvarde_uk
       DO UPDATE SET varde = EXCLUDED.varde, kalla = EXCLUDED.kalla, last_nar = now()`,
      [companyId, contractId, v.nyckel, JSON.stringify(v.varde ?? null), v.kalla ?? null],
    );
  }
  // Standardomfånget raderar allt utom de reserverade; ett reserverat bara sitt eget.
  const borttagna = await client.query(
    `DELETE FROM uppdrag_svepvarde
      WHERE company_id = $1 AND contract_id = $2 AND NOT (nyckel = ANY($3::text[]))
        AND (nyckel = ANY($4::text[])) = $5`,
    [companyId, contractId, nycklar, egen === null ? reserverade : [egen], egen !== null],
  );
  return { skrivna: sorterade.length, borttagna: borttagna.rowCount ?? 0 };
}

/** Cachen som den ser ut nu, utan tidsstämplar: det som ska vara omräkningsbart. */
export async function lasSvepvarden(
  client: PoolClient, companyId: string, contractId: string,
): Promise<Array<{ nyckel: string; varde: unknown; kalla: string | null }>> {
  const r = await client.query<{ nyckel: string; varde: unknown; kalla: string | null }>(
    `SELECT nyckel, varde, kalla FROM uppdrag_svepvarde
      WHERE company_id = $1 AND contract_id = $2 ORDER BY nyckel`,
    [companyId, contractId],
  );
  return r.rows;
}

// ---------------------------------------------------------------------------
// Svepet (S7.3, våg 3 — FR-5/FR-10/FR-35/FR-36/NFR-6)
// ---------------------------------------------------------------------------
//
// Vyerna får aldrig ringa ett grannsystem under rendering (NFR-6). Alltså måste
// någon ha läst källsystemen INNAN sidan öppnas, och lagt resultatet där vyn kan
// hämta det på en SELECT. Det är svepet: en vanlig `write`-åtgärd som körs
// utifrån, härleder och cachar.
//
// Fyra meningar bär funktionen:
//
//   * **Anropet går åt två håll, och repot ringer aldrig ut** (ADR-4). Indatat
//     ÄR förra arbetslistans resultat — vad Hermes såg när den läste Drive,
//     kalendern och mejlen — och svaret är NÄSTA arbetslista. Svepet har därför
//     ingen egen läsåtgärd mot något grannsystem, och behöver ingen: allt det
//     inte kan räkna ut ur den egna databasen kommer in som validerad indata.
//   * **Låset är transaktionsbundet.** `pg_try_advisory_xact_lock` släpper sig
//     själv vid commit ELLER rollback, så ett kraschat svep kan aldrig lämna ett
//     lås kvar på en poolad anslutning — till skillnad från migratorns
//     sessionslås (`db/migrate.ts`), som körs på en egen anslutning och släpps
//     med `client.end()`. Är det upptaget svarar svepet `svep_avstod` och
//     ingenting annat: en tyst tom retur hade sett ut som ett svep utan fynd.
//   * **Stängda uppdrag hoppas, före varje skrivning.** 0068:s
//     `vagrar_skrivning_pa_avslutat()` fäller varje rad mot ett avslutat uppdrag
//     (FR-8). Ett svep som lät triggern smälla hade fällt hela körningen — för
//     alla uppdrag — för att ETT uppdrag avslutats i går. Det gäller BÅDA
//     skrivvägarna: uppdragen i indatat och Drive-rapporterna, vars köposter
//     delades ut medan uppdraget ännu var öppet.
//   * **Förslagen är cache, inget annat.** `statusforslag:`/`kostnadsforslag:`
//     skrivs i `uppdrag_svepvarde` och rör aldrig `uppdrag_leverabel` eller
//     `receipts`. Ett förslag är inte ett beslut: S3.2 bekräftar statusbytet,
//     och bindningssteget (S6.1, Story 1.8) köar varje kostnadsbindning, till
//     leverabel, ström eller rotdel, för en människas godkännande.

/**
 * Vad anroparen SÅG om en referens. `lage` går rakt in i `verifieraReferens`
 * (S7.1), som äger jämförelsen mot baslinjen.
 *
 * `leverabel_kod` är kopplingen mellan handlingen och leverabeln. Den finns inte
 * i schemat — en referens hänger på AVTALET — och gissas därför aldrig här: den
 * som läste filen vet vilken kod den bär.
 *
 * `revision` skickas bara när källsystemet rapporterar en NY revision sedan
 * förra arbetslistan. Repot kan inte avgöra det själv (det ser inte Drive), och
 * ett svep som gissade "ny" ur sin egen cache hade inte längre varit
 * omräkningsbart: samma indata två gånger måste ge samma rader.
 * För en referens med fryst revision (arbetslistans revision är satt) skickas
 * revisionen i varje observation; utan den bedöms referensen inte (ej_bedomda).
 */
const ReferensobservationSchema = z.object({
  referens_id: UuidSchema,
  lage: ReferenslageSchema,
  leverabel_kod: safeText(50).optional(),
  revision: z.number().int().nonnegative().safe().optional(),
  handelse_datum: IsoDateSchema.optional(),
  /** Drive-id:n, filens egen förälder först. Prövas av `tillhorSparrmapp`. */
  foralderkedja: z.array(safeText(200)).max(50).optional(),
}).strict();

/**
 * En bokad post ur kalendern. MINUTER som heltal, aldrig timmar som flyttal —
 * samma regel som tidposternas `billable_minutes`: en prognos som summerar
 * 0,1-timmar driver isär från den registrerade tiden utan att någon ser var.
 */
const KalenderhandelseSchema = z.object({
  datum: IsoDateSchema,
  minuter: z.number().int().min(0).max(1440),
}).strict();

// Listorna är `optional()` och inte `default([])`: `ActionDef.inputSchema` är
// typad `z.ZodType<I>`, alltså samma typ in som ut, och ett zod-default gör
// indatatypen till en annan typ än utdatatypen. Utelämnat läses som tomt där
// det används.
const UppdragsobservationSchema = z.object({
  contract_id: UuidSchema,
  referenser: z.array(ReferensobservationSchema).max(500).optional(),
  kalenderhandelser: z.array(KalenderhandelseSchema).max(1000).optional(),
  /** Kundens spärrmapp i Drive. Utelämnad = ingen spärrmappskontroll i svepet. */
  sparrmapp_id: safeText(200).optional(),
}).strict();

/**
 * Svepets indata.
 *
 * Ett uppdrag som INTE står i listan rörs inte: cachen speglar det senaste
 * svepet av det uppdraget, och `upsertSvepvarden` tömmer allt som inte kommer
 * med. Ett tomt anrop är därför giltigt och nyttigt — det första svepet har
 * ingen förra arbetslista att rapportera, bara en nästa att hämta.
 */
export const SvepIndataSchema = z.object({
  uppdrag: z.array(UppdragsobservationSchema).max(200).optional(),
  /**
   * Utfallet av förra arbetslistans Drive-kö. Rapporteras genom S7.2:s
   * `rapporteraDriveKopia` — samma enda skrivväg som åtgärden
   * `rapportera_drive_kopia` använder, aldrig en andra. Utan den här halvan
   * hade svaret nedan lämnat tillbaka en kö som redan var tömd.
   */
  drive_kopior: z.array(DriveRapportSchema).max(200).optional(),
  /**
   * Hermes formulering per Övrigt-kandidat (B-4 punkt 2, Story 1.14). Servern
   * prövar varje förslag mot egna tabeller och räknar själv beloppet; ett
   * avvisat förslag redovisas i svaret och fäller aldrig svepet.
   */
  ovrigt_forslag: z.array(OvrigtForslagSchema).max(200).optional(),
}).strict();

export type SvepIndata = z.input<typeof SvepIndataSchema>;
type Uppdragsobservation = z.output<typeof UppdragsobservationSchema>;

interface Uppdragsrad {
  contract_id: string;
  project_id: string;
  projektstatus: string;
  projekt_namn: string;
  avtal_namn: string;
  /** Taxekällorna prognosen får använda (`gallandeTaxa` utan post-/delled). */
  avtal_taxa: number | null;
  projekt_taxa: number | null;
  /**
   * Avtalets egna trösklar (S6.2, FR-3). numeric kommer ur pg som sträng —
   * samma hållning som takberäkningens `cap_hours::text`; bigint parsas redan
   * till tal av pool-registreringen.
   */
  troskel_procent: string;
  troskel_golv_ore: number;
  troskel_golv_timmar: string;
  troskel_dagar: number;
}

/** En referens att verifiera i nästa arbetslista (FR-10/FR-36). */
export interface Arbetsreferens {
  referens_id: string;
  contract_id: string;
  sort: Referenssort;
  extern_id: string;
  extern_nyckel: string | null;
  extern_kalla: string | null;
  hash_vid_lankning: string | null;
  status: string;
  senast_verifierad: string | null;
  revision: number | null;
}

export interface Uppdragsutfall {
  contract_id: string;
  project_id: string;
  referenser_verifierade: number;
  utanfor_sparr: string[];
  ej_bedomda: Array<{ referens_id: string; orsak: 'revision_saknas' }>;
  nycklar: string[];
  skrivna: number;
  borttagna: number;
  /** Koder i indatat som inte finns i leverabelregistret. Saknat syns som saknat. */
  okanda_leverabelkoder: string[];
  /** Vad bindningssteget gjorde med körningens kostnadsförslag (S6.1). */
  bindningar: Bindningsutfall;
}

/** Ett uppdrag svepet lät stå: det är inte längre öppet (FR-8). */
export interface Hoppat {
  contract_id: string;
  project_id: string;
  projektstatus: string;
}

/**
 * Svarets form byggs uttryckligen ur raden. Ett spread av hela `Uppdragsrad`
 * hade tagit med taxekolumnerna — avtalets prissättning hör inte hemma i ett
 * meddelande om att ett uppdrag är stängt.
 */
function hoppat(rad: Uppdragsrad): Hoppat {
  return { contract_id: rad.contract_id, project_id: rad.project_id, projektstatus: rad.projektstatus };
}

/**
 * Utkastens typer: en sluten lista, som B-5 namnger. Story 7.1 (eskalering) och
 * 12.5 (rapport) lägger till sina källor i `listaOppnaUtkast`; ett nytt värde
 * kräver en ändring här och ingen annanstans.
 */
export const UTKAST_TYPER = ['beslut', 'eskalering', 'rapport'] as const;
export type Utkasttyp = (typeof UTKAST_TYPER)[number];

/**
 * Ett öppet utkast i arbetslistan. Formen är arbetslistans kontrakt med Hermes
 * (Story 1.20), och värdena är den frysta radens: inget byggs om här.
 */
export interface Oppetutkast {
  utkast_typ: Utkasttyp;
  /** Beslutsradens id: utkastets identitet i redovisningen. */
  utkast_id: string;
  /** null när kundkortet saknade en giltig adress när nejet registrerades. */
  mottagare: string | null;
  amne: string;
  text: string;
  /** Korrelationsmarkören i ämnet (0084): identiteten i Gmail. */
  markor: string;
  /** När beslutsraden och utkastet skrevs, i UTC med mikrosekunder. */
  byggd_nar: string;
}

/** Ett värde ur frågan blir en utkasttyp bara om det står i den slutna listan. */
function utkasttyp(varde: string): Utkasttyp {
  const typ = UTKAST_TYPER.find((t) => t === varde);
  if (typ === undefined) throw new Error(`okänd utkasttyp: ${varde}`);
  return typ;
}

/**
 * Bolagets öppna utkast, lästa ur de frysta raderna med en fråga: nej-utkasten
 * ur beslutsraderna och, sedan Story 7.1, eskaleringsutkasten ur
 * `uppdrag_eskaleringsutkast`. Skriver ingenting. Varje fält kopieras ur raden;
 * ämnet och texten byggs aldrig om, och kundkortet eller kontraktet läses inte,
 * så en mottagare som saknades när utkastet frystes står kvar som null. Listan
 * gäller hela bolaget, också stängda uppdrag, och kapas aldrig.
 */
export async function listaOppnaUtkast(client: PoolClient, companyId: string): Promise<Oppetutkast[]> {
  const r = await client.query<{
    utkast_typ: string; utkast_id: string; mottagare: string | null; amne: string; text: string; markor: string; byggd_nar: string;
  }>(
    `SELECT u.utkast_typ, u.utkast_id, u.mottagare, u.amne, u.text, u.markor,
            to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS byggd_nar
       FROM (
         SELECT 'beslut' AS utkast_typ, b.id::text AS utkast_id, b.utkast->>'mottagare' AS mottagare,
                b.utkast->>'amne' AS amne, b.utkast->>'text' AS text, b.utkast_markor AS markor, b.created_at
           FROM uppdrag_beslut b
          WHERE b.company_id = $1 AND b.utfall = 'nej' AND b.utkast IS NOT NULL
         UNION ALL
         SELECT 'eskalering', e.id::text, e.utkast->>'mottagare', e.utkast->>'amne', e.utkast->>'text',
                e.markor, e.created_at
           FROM uppdrag_eskaleringsutkast e
          WHERE e.company_id = $1
       ) u
      ORDER BY u.created_at, u.utkast_id`,
    [companyId],
  );
  // Fält för fält och utan spread, som `hoppat`: posten bär exakt kontraktets sju fält.
  return r.rows.map((rad): Oppetutkast => ({
    utkast_typ: utkasttyp(rad.utkast_typ),
    utkast_id: rad.utkast_id,
    mottagare: rad.mottagare,
    amne: rad.amne,
    text: rad.text,
    markor: rad.markor,
    byggd_nar: rad.byggd_nar,
  }));
}

export interface SvepTackning {
  contract_id: string; kalla: Mandatkalla; lage: 'last' | 'fel'; saknas: string[];
}

/** Kärnans återförsök för mottagna beslut, som åtgärden skickar in (B-2). */
export type MottagnaBeslutssteg = (client: PoolClient) => Promise<{ verkstallda: string[]; kvar: string[] }>;

export type Svepsvar =
  | { lage: 'svep_avstod' }
  | {
    lage: 'svep_kort';
    mottagna_beslut: { verkstallda: number; kvar: number };
    uppdrag: Uppdragsutfall[];
    hoppade: Hoppat[];
    /** Drive-rapporter mot ett uppdrag som stängts sedan kön delades ut. */
    hoppade_kopior: Array<Hoppat & { referens_id: string }>;
    tackning: SvepTackning[];
    /** Övrigt-förslagen i den här körningen; alltid med, med tomma listor utan förslag. */
    ovrigt: Ovrigtutfall;
    arbetslista: {
      referenser: Arbetsreferens[]; drive_ko: Kopost[]; ovrigt_kandidater: Ovrigtkandidat[];
      /** Bolagets nej-utkast, ordagrant ur beslutsraderna (Story 1.19). */
      oppna_utkast: Oppetutkast[];
    };
  };

/** Observationen och vad verifieringen gav — parat, så härledningen slipper slå upp. */
interface Verifierad {
  obs: z.output<typeof ReferensobservationSchema>;
  utfall: Verifieringsutfall;
}

interface Kvittorad {
  receipt_id: string;
  receipt_date: string;
  total_ore: string;
  leverantor: string | null;
  supplier_id: string | null;
  voucher_id: string | null;
  description: string;
  voucher_description: string | null;
}

/** Formen delas med bindningssteget (S6.1) — två kopior hinner divergera. */
type Delrad = Bindningsdel & { niva: Bindningsniva };

/** Gemensam normalisering för leverantörsjämförelsen. Aldrig för id:n. */
function normalisera(v: string): string {
  return v.trim().toLocaleLowerCase('sv');
}

/**
 * Uppdragets bindningsmål enligt FR-33: STRÖMMARNA (avtalsdelarna direkt under
 * rotdelen) och rotdelen själv. Leverablerna ligger ett steg längre ned och är
 * med flit inte med — ett kvitto binds till en ström eller till `UPPDRAG`,
 * aldrig till ett löv.
 *
 * `DISTINCT ON (code)` med `valid_from DESC` tar den SENASTE versionen av varje
 * kod: ett tilläggsavtal är en ny rad (0064), och ett förslag ska peka på det
 * som gäller nu.
 *
 * `alla` är samma läsning ofiltrerad — bindningssteget (S6.1) slår upp
 * leverabelns lövdel där, och får då exakt samma versionsregel utan en andra
 * fråga som kan hinna svara något annat.
 * B-7: välj version FÖRE active-filtret, annars återkommer den gamla aktiva
 * raden när en ny version stänger av delen. Förälderns kod läses genom den
 * lagrade länken: barnen står kvar även när roten får en ny version.
 */
async function bindningsmal(
  client: PoolClient, companyId: string, contractId: string,
): Promise<{ rot: Delrad | null; strommar: Delrad[]; alla: Delrad[] }> {
  const res = await client.query<Delrad & { sort_order: number; active: boolean; parent_code: string | null; foralder_parent_id: string | null }>(
    `SELECT DISTINCT ON (cp.code)
            cp.id AS part_id, cp.code, cp.parent_part_id, cp.start_date::text,
            cp.end_date::text, cp.sort_order, cp.active, parent.code AS parent_code, parent.parent_part_id AS foralder_parent_id
       FROM contract_parts cp
       LEFT JOIN contract_parts parent
         ON parent.id = cp.parent_part_id AND parent.company_id = cp.company_id
        AND parent.contract_id = cp.contract_id
      WHERE cp.company_id = $1 AND cp.contract_id = $2
      ORDER BY cp.code, cp.valid_from DESC, cp.created_at DESC, cp.id DESC`,
    [companyId, contractId],
  );
  const aktiva = res.rows.filter((r) => r.active).map((r) => ({ ...r, niva: bindningsniva(r, r.parent_part_id === null ? null : { parent_part_id: r.foralder_parent_id }) }));
  const rot = aktiva.find((r) => r.code === ROTKOD && r.parent_part_id === null) ?? null;
  const strommar = rot === null ? [] : aktiva
    .filter((r) => r.parent_code === rot.code)
    // Ordningen är avtalets egen (sort_order), inte databasens — två strömmar
    // vars intervall överlappar ska ge samma förslag vid varje körning.
    .sort((a, b) => a.sort_order - b.sort_order || a.code.localeCompare(b.code, 'sv'));
  return { rot, strommar, alla: aktiva };
}

/** Bokförda kvitton UTAN avtalsdel. Ett bundet kvitto flyttas aldrig av ett svep. */
async function obundnaKvitton(client: PoolClient, companyId: string): Promise<Kvittorad[]> {
  const res = await client.query<Kvittorad>(
    `SELECT r.id AS receipt_id, r.receipt_date::text, r.total_ore::text, s.name AS leverantor, r.supplier_id, r.voucher_id, r.description, v.description AS voucher_description
       FROM receipts r
       LEFT JOIN suppliers s ON s.id = r.supplier_id AND s.company_id = r.company_id
       LEFT JOIN vouchers v ON v.id = r.voucher_id AND v.company_id = r.company_id
      WHERE r.company_id = $1 AND r.status = 'booked' AND r.contract_part_id IS NULL
      ORDER BY r.receipt_number, r.id`,
    [companyId],
  );
  return res.rows;
}

/** Senaste bundna kvittot per leverantör i avtalet, över alla delversioner. */
async function tidigareBindningar(client: PoolClient, companyId: string, contractId: string) {
  const res = await client.query<{ supplier_id: string; receipt_id: string; kod: string }>(
    `SELECT DISTINCT ON (r.supplier_id) r.supplier_id, r.id AS receipt_id, cp.code AS kod
       FROM receipts r JOIN contract_parts cp ON cp.id = r.contract_part_id AND cp.company_id = r.company_id
      WHERE r.company_id = $1 AND cp.contract_id = $2 AND r.supplier_id IS NOT NULL
      ORDER BY r.supplier_id, r.receipt_date DESC, r.receipt_number DESC, r.id DESC`,
    [companyId, contractId],
  );
  return new Map(res.rows.map((r) => [r.supplier_id, { receipt_id: r.receipt_id, kod: r.kod }]));
}

// ---------------------------------------------------------------------------
// Prognosen (S7.4, våg 4 — FR-5)
// ---------------------------------------------------------------------------
//
// FR-5 vill veta NÄR uppdragets ram nås: ett datum för timramen och ett för
// kronramen, härledda ur den registrerade tiden t.o.m. i dag plus den bokade
// tiden framåt. Kravet bär också sin egen spärr — systemet ska hellre säga
// varför frågan inte går att svara på än leverera ett tal som ser ut som ett
// svar. Därför är varje ram ANTINGEN ett datum ELLER ett namngivet villkor,
// aldrig båda och aldrig ett tal när underlaget saknas.
//
// Funktionen nedan är REN: `idag` är ett argument (samma hållning som
// `byggForbrukning` i contracts.ts), taket och den registrerade tiden kommer ur
// husets enda takberäkning (`forbrukningForAvtal`) och taxan ur husets enda
// taxeordning (`gallandeTaxa`). Ingen databas, ingen klocka, inga anrop — samma
// indata ger alltid samma utdata, vilket är hela ADR-2:s omräkningsbarhet.
//
// Story 5.4 (FR-5): ramdatumet förlängs aldrig bortom den sista bokningen.
// Bokningar som inte når ramen ger villkoret `ingen bokad framtid`, enligt
// Davids svar 2026-10-23, och ett svep utan kalenderlista är en oläst
// kalender. Ramdatumen står kvar i cachen som regelns mekanik, men ingen
// läsväg för dem vidare: platsen på Pengarna och Läget läser bara cachens
// `kalender` och `framtida_handelser` genom platsens regel i lib.

/** Villkorsnamnen. Konstanter, så att provet och koden inte kan stava olika. */
export const INGET_BEKRAFTAT_TAK = 'inget bekräftat tak';
export const INGEN_TAXA = 'ingen taxa';
/** Platsens regel äger texten; svepet exporterar samma bindning vidare. */
export { INGEN_BOKAD_FRAMTID };

/**
 * En ram: datumet då den nås, eller varför det inte går att säga. ETT av dem,
 * aldrig båda — det är formen som gör "vägrar gissa" läsbar i cachen.
 */
export type Ramutfall = { datum: string } | { villkor: string };

export interface Prognosindata {
  /** Dagens datum. Argument och aldrig en klocka — annars vore funktionen oren. */
  idag: string;
  /** Registrerad, förbrukande tid t.o.m. i dag (rotdelens `billable_minutes`). */
  registrerade_minuter: number;
  /** Samma tid i ören (rotdelens `amount_ore`). */
  registrerade_oren: number;
  cap_hours: number | null;
  cap_amount_ore: number | null;
  cap_status: Delforbrukning['cap_status'];
  /** Avtalets taxa, annars uppdragets (`gallandeTaxa`). null = ingen taxa. */
  taxa_ore: number | null;
  /** Bokad kalendertid. Bara det som ligger EFTER `idag` räknas som framtid. */
  handelser: Array<{ datum: string; minuter: number }>;
}

export interface Prognosramar {
  ram_timmar: Ramutfall;
  ram_kronor: Ramutfall;
}

/**
 * Datumet då `kvar` är förbrukat, givet de framtida posternas värden i
 * datumordning.
 *
 * Tre utfall, i den ordning verkligheten ger dem:
 *
 *   1. `kvar <= 0` — ramen är redan nådd. Datumet är `idag`, och det är FAKTA:
 *      att svara med ett villkor här hade dolt det enda som är säkert känt.
 *   2. Ackumuleringen når ramen inom bokningarna → den händelsedagen.
 *   3. Bokningarna räcker inte → villkoret `ingen bokad framtid`. Story 5.4
 *      tog bort förlängningen med den bokade takten: ett datum efter sista
 *      bokningen bärs av ingen regel (FR-5), och Davids svar 2026-10-23 säger
 *      att bokad framtid som aldrig förbrukar ramen visar villkoret.
 */
function ramdatum(
  kvar: number, idag: string, poster: Array<{ datum: string; varde: number }>,
): Ramutfall {
  if (kvar <= 0) return { datum: idag };
  // Poster utan värde flyttar ingenting: ett 0-minuters möte är ingen bokad
  // framtid, och för kronramen gäller detsamma om taxan gör posten värdelös.
  // Med `kvar > 0` kan summan bara nå ramen på en post som bidrar.
  let summa = 0;
  for (const post of poster) {
    summa += post.varde;
    if (summa >= kvar) return { datum: post.datum };
  }
  return { villkor: INGEN_BOKAD_FRAMTID };
}

/**
 * FR-5:s två ramdatum. Villkoren prövas i kravets ordning — tak, taxa, bokad
 * framtid — men efter det som är fakta: en ram som redan är nådd svarar `idag`,
 * inte "ingen bokad framtid". Bokningar som inte når ramen ger villkoret och
 * aldrig ett förlängt datum (Story 5.4).
 */
export function harledPrognosramar(indata: Prognosindata): Prognosramar {
  // KRAV-3: registrerad tid bär det förflutna t.o.m. i dag, kalendern bär
  // framtiden. En bokning på `idag` eller tidigare räknas alltså inte igen.
  const framtida = indata.handelser
    .filter((h) => h.datum > indata.idag && h.minuter > 0)
    .sort((a, b) => a.datum.localeCompare(b.datum));
  const bekraftat = indata.cap_status === 'bekraftat';

  // Taket i HELA MINUTER: `cap_hours` är numeric(8,2) i databasen, så det enda
  // stället där ett decimaltal blir heltal är här — en gång, aldrig i
  // ackumuleringen.
  const ram_timmar: Ramutfall = !bekraftat || indata.cap_hours === null
    ? { villkor: INGET_BEKRAFTAT_TAK }
    : ramdatum(
      Math.round(indata.cap_hours * 60) - indata.registrerade_minuter,
      indata.idag,
      framtida.map((h) => ({ datum: h.datum, varde: h.minuter })),
    );

  let ram_kronor: Ramutfall;
  if (!bekraftat || indata.cap_amount_ore === null) {
    ram_kronor = { villkor: INGET_BEKRAFTAT_TAK };
  } else if (indata.taxa_ore === null) {
    // Utan taxa går bokade minuter inte att räkna om till kronor. Ett datum
    // härlett ur en gissad taxa hade varit ett tal utan underlag.
    ram_kronor = { villkor: INGEN_TAXA };
  } else {
    const taxa = indata.taxa_ore;
    ram_kronor = ramdatum(
      indata.cap_amount_ore - indata.registrerade_oren,
      indata.idag,
      framtida.map((h) => ({ datum: h.datum, varde: timeEntryAmountOre(h.minuter, taxa) })),
    );
  }

  return { ram_timmar, ram_kronor };
}

/** Cachevärdet `prognos` (Story 5.4). Exakt åtta nycklar i varje läge. */
export interface Prognosvarde {
  /** 'olast' när svepet inte fick någon lista: en oläst kalender är aldrig en tom. */
  kalender: 'last' | 'olast';
  handelser: number;
  bokade_minuter: number;
  /** Händelser efter i dag och med minuter — det enda platsen läser utöver `kalender`. */
  framtida_handelser: number;
  forsta: string | null;
  sista: string | null;
  ram_timmar: Ramutfall;
  ram_kronor: Ramutfall;
}

/**
 * Prognosens cachevärde ur svepets kalenderlista och ramunderlaget. Ren.
 *
 * En utelämnad lista är en oläst kalender: Hermes skickar alltid listan när
 * kalendern lästs, också tom, och inget ramutfall härleds ur ett underlag som
 * inte är läst. En tom lista är en läst kalender utan bokningar.
 */
export function prognosvarde(
  kalender: Prognosindata['handelser'] | undefined, ram: Omit<Prognosindata, 'handelser'>,
): Prognosvarde {
  if (kalender === undefined) {
    return {
      kalender: 'olast', handelser: 0, bokade_minuter: 0, framtida_handelser: 0, forsta: null, sista: null,
      ram_timmar: { villkor: UNDERLAGET_KUNDE_INTE_LASAS }, ram_kronor: { villkor: UNDERLAGET_KUNDE_INTE_LASAS },
    };
  }
  const datum = kalender.map((h) => h.datum).sort();
  const ramar = harledPrognosramar({ ...ram, handelser: kalender });
  return {
    kalender: 'last',
    handelser: kalender.length,
    bokade_minuter: kalender.reduce((s, h) => s + h.minuter, 0),
    // Samma predikat som ramdatumen och tröskelsteget: efter i dag och med minuter.
    framtida_handelser: kalender.filter((h) => h.datum > ram.idag && h.minuter > 0).length,
    forsta: datum[0] ?? null,
    sista: datum.at(-1) ?? null,
    ram_timmar: ramar.ram_timmar,
    ram_kronor: ramar.ram_kronor,
  };
}

/** Dagens datum. Samma form som takberäkningens egen i `contracts.ts`. */
function idagsdatum(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Ett uppdrags svep: verifiering → spärrmapp → prognos (KRAV-4:s ordning),
 * därefter tröskellarmen (S6.2) och sist förslagen. Allt hamnar i EN
 * `upsertSvepvarden` — cachen ska aldrig kunna stå halvskriven mellan två steg.
 */
async function svepEttUppdrag(
  client: PoolClient, companyId: string, userId: string,
  rad: Uppdragsrad, obs: Uppdragsobservation,
): Promise<Uppdragsutfall> {
  // (1) Referenserna. `verifieraReferens` äger jämförelsen mot baslinjen och
  // stämpeln `senast_verifierad` — svepet gör ingen egen bedömning av drift.
  const verifierade: Verifierad[] = [];
  const ejBedomda: Uppdragsutfall['ej_bedomda'] = [];
  for (const o of obs.referenser ?? []) {
    const sparr = obs.sparrmapp_id !== undefined && o.foralderkedja !== undefined
      ? (tillhorSparrmapp(o.foralderkedja, obs.sparrmapp_id) ? 'innanfor' : 'utanfor')
      : undefined;
    const utfall = await verifieraReferens(client, companyId, o.referens_id, o.lage, {
      ...(o.revision === undefined ? {} : { revision: o.revision }),
      ...(o.handelse_datum === undefined ? {} : { handelse_datum: o.handelse_datum }),
      ...(sparr === undefined ? {} : { sparr }),
    });
    // En referens under ett ANNAT uppdrag är inte det här uppdragets referens.
    // RLS och bolagsspärren i S7.1 stoppar grannbolaget; det här stoppar en
    // observation som hamnat under fel uppdrag i anroparens indata.
    if (utfall.referens.contract_id !== rad.contract_id) throw new NotFoundError('uppdrag_referens');
    if (!utfall.bedomd) {
      ejBedomda.push({ referens_id: o.referens_id, orsak: 'revision_saknas' });
      continue;
    }
    verifierade.push({ obs: o, utfall });
  }

  const varden: Svepvarde[] = [];
  for (const sort of REFERENSSORTER) {
    const iSort = verifierade.filter((v) => v.utfall.referens.sort === sort);
    if (iSort.length === 0) continue;
    // En rad per källsystem, så att varje värde bär EN sann `kalla` (FR-35).
    varden.push({
      nyckel: `referenser:${sort}`,
      kalla: sort,
      varde: {
        antal: iSort.length,
        levande: iSort.filter((v) => v.utfall.referens.status === 'levande').length,
        drift: iSort.filter((v) => v.utfall.referens.status === 'drift').length,
        trasig: iSort.filter((v) => v.utfall.referens.status === 'trasig').length,
        overifierad: iSort.filter((v) => v.utfall.referens.status === 'overifierad').length,
        utanfor_sparr: iSort.filter((v) => v.utfall.referens.status === 'utanfor_sparr').length,
        avvikande: iSort
          .filter((v) => v.utfall.avvikelser.length > 0)
          .map((v) => ({
            referens_id: v.utfall.referens.id,
            extern_id: v.utfall.referens.extern_id,
            status: v.utfall.referens.status,
            avvikelser: v.utfall.avvikelser,
          })),
      },
    });
  }

  // (2) Spärrmappen. Kedjan kommer med indatat och avgörs på ID-likhet i S7.1:s
  // rena funktion — svepet varken läser Drive eller jämför sökvägar.
  if (obs.sparrmapp_id !== undefined) {
    const provade = verifierade.filter((v) => v.obs.foralderkedja !== undefined);
    const utanfor = provade
      .filter((v) => !tillhorSparrmapp(v.obs.foralderkedja!, obs.sparrmapp_id!))
      .map((v) => v.utfall.referens.id);
    varden.push({
      nyckel: 'sparrmapp',
      kalla: 'drive',
      varde: { ok: utanfor.length === 0, provade: provade.length, utanfor },
    });
  }

  // (3) Prognosen (FR-5). Raden skrivs också när listan är tom: "ingen bokad
  // tid framåt" är ett svar, och en saknad rad hade lästs som att svepet inte
  // tittat.
  //
  // Råsummeringen beskriver INDATAT och står kvar oförändrad; bredvid den
  // ligger de två härledda ramdatumen. Underlaget till dem hämtas ur husets
  // enda takberäkning: rotdelens nod i `forbrukningForAvtal` bär både den
  // registrerade tiden (barnens tid är rullad upp i roten) och det tak som
  // varningen och spärren använder. Saknas roten helt finns inget bekräftat tak
  // — samma svar som ett oläst tak, och "ett oläst tak varnar aldrig".
  //
  // Story 5.4: en utelämnad lista är en oläst kalender och en tom lista en läst
  // kalender utan bokningar. `prognosvarde` skiljer dem i fältet `kalender`, så
  // att ett svep utan kalender aldrig skrivs som «ingen bokad framtid».
  // Tröskelsteget läser listan som förut: utelämnad ger ingen bokad minut.
  const kalender = obs.kalenderhandelser ?? [];
  const idag = idagsdatum();
  const delar = await forbrukningForAvtal(client, companyId, { contractId: rad.contract_id });
  const rot = delar.find((d) => d.code === ROTKOD && d.parent_code === null) ?? null;
  const taxa = gallandeTaxa(null, null, rad.avtal_taxa, rad.projekt_taxa);
  varden.push({
    nyckel: 'prognos',
    kalla: 'kalender',
    varde: prognosvarde(obs.kalenderhandelser, {
      idag,
      registrerade_minuter: rot?.billable_minutes ?? 0,
      registrerade_oren: rot?.amount_ore ?? 0,
      cap_hours: rot?.cap_hours ?? null,
      cap_amount_ore: rot?.cap_amount_ore ?? null,
      cap_status: rot?.cap_status ?? 'vet_ej',
      // Taxeordningen är husets (`gallandeTaxa`): avtalets, annars uppdragets. Ett
      // post- eller delled finns inte att fylla — en bokning i kalendern bär
      // ingen avtalsdel, och att välja en åt den hade varit en gissning.
      taxa_ore: taxa,
    }),
  });

  // (3b) Tröskellarmen (S6.2, FR-3). Samma `delar` som prognosen läste — husets
  // enda takberäkning, ingen egen förbrukning (FR-25) — plus avtalsdelarnas
  // perioder i ALLA versioner, så att `byggPlan` väljer den gällande och ärver
  // intervallet med samma regel som Planen ritar med.
  //
  // Prognosunderlaget är det som redan räknats ovan: kalenderminuterna EFTER i
  // dag, och deras värde i ören genom husets taxeordning. Utan taxa finns ingen
  // kronprognos att pröva, och då säger tröskeln ingenting om kronorna —
  // hellre tyst än ett larm ur ett hittat tal.
  const framtida = kalender.filter((h) => h.datum > idag && h.minuter > 0);
  const perioder = (await client.query<Plandel>(
    `SELECT cp.id, cp.contract_id, cp.parent_part_id, cp.code, cp.name,
            cp.valid_from::text, cp.start_date::text, cp.end_date::text,
            cp.date_precision, cp.sort_order, cp.active
       FROM contract_parts cp
      WHERE cp.company_id = $1 AND cp.contract_id = $2
      ORDER BY cp.sort_order, cp.code, cp.valid_from`,
    [companyId, rad.contract_id],
  )).rows;
  const trosklar: Trosklar = {
    procent: Number(rad.troskel_procent),
    golv_ore: rad.troskel_golv_ore,
    golv_timmar: Number(rad.troskel_golv_timmar),
    dagar: rad.troskel_dagar,
  };
  varden.push({
    nyckel: 'troskellarm',
    kalla: 'redovisning',
    varde: harledTroskellarm({
      idag,
      trosklar,
      delar,
      perioder,
      prognos: {
        framtida_minuter: framtida.reduce((s, h) => s + h.minuter, 0),
        framtida_oren: taxa === null
          ? null
          : framtida.reduce((s, h) => s + timeEntryAmountOre(h.minuter, taxa), 0),
      },
    }),
  });

  // (4) Statusförslaget per leverabel. Koden prövas mot leverabelregistret —
  // en felstavad kod hade annars fött en förslagsnyckel för en leverabel som
  // inte finns, och den hade blivit kvar i cachen som ett fynd.
  const register = await lasLeverabelregister(client, companyId, { contract_id: rad.contract_id });
  const koder = new Set(register.map((r) => r.kod));
  const okanda: string[] = [];
  // Map och inte push: två handlingar under samma leverabel är ETT statusförslag
  // (`uppdrag_svepvarde_uk` har en rad per nyckel), och den högsta revisionen är
  // den senaste. Utan sammanslagningen hade `upsertSvepvarden` fällt hela svepet.
  const statusforslag = new Map<string, { v: Verifierad; revision: number }>();
  for (const v of verifierade) {
    const kod = v.obs.leverabel_kod;
    if (kod === undefined) continue;
    if (!koder.has(kod)) {
      if (!okanda.includes(kod)) okanda.push(kod);
      continue;
    }
    if (v.obs.revision === undefined) continue;
    const fore = statusforslag.get(kod);
    if (fore === undefined || v.obs.revision > fore.revision) {
      statusforslag.set(kod, { v, revision: v.obs.revision });
    }
  }
  for (const [kod, { v, revision }] of [...statusforslag].sort((a, b) => a[0].localeCompare(b[0], 'sv'))) {
    varden.push({
      nyckel: `statusforslag:${kod}`,
      kalla: 'drive',
      varde: {
        leverabel_kod: kod,
        revision,
        referens_id: v.utfall.referens.id,
        extern_id: v.utfall.referens.extern_id,
        referensstatus: v.utfall.referens.status,
        avvikelser: v.utfall.avvikelser,
      },
    });
  }

  // (5) Varje kandidat förifylls ur bokföringsdata; datum ensamt räcker aldrig.
  const medTitel = leverabelhandlingar(verifierade, koder);
  const kostnadsforslag: Kostnadsforslag[] = [];
  const avvisade: Bindningsutfall['avvisade'] = [];
  const { rot: bindningsrot, strommar, alla } = await bindningsmal(client, companyId, rad.contract_id);
  const bindningsdelar = bindningsrot === null ? null : { rot: bindningsrot, strommar, alla };
  if (bindningsdelar !== null) {
    const tidigare = await tidigareBindningar(client, companyId, rad.contract_id);
    const lastNar = new Date().toISOString();
    for (const radKvitto of await obundnaKvitton(client, companyId)) {
      const namn = normalisera(radKvitto.leverantor ?? '');
      const traffar = namn.length < 3 ? [] : medTitel.filter((v) => normalisera(v.utfall.referens.titel_vid_lankning!).includes(namn));
      const kvitto = { receipt_id: radKvitto.receipt_id, datum: radKvitto.receipt_date,
        leverantor_id: radKvitto.supplier_id, voucher_id: radKvitto.voucher_id,
        texter: [radKvitto.description, radKvitto.voucher_description ?? ''] };
      const f = forifyllBindning({ kvitto, delar: bindningsdelar,
        titeltraffar: traffar.map((v) => ({ kod: v.obs.leverabel_kod!, referens_id: v.utfall.referens.id })),
        tidigare: radKvitto.supplier_id === null ? null : tidigare.get(radKvitto.supplier_id) ?? null,
        uppdragsnamn: [rad.projekt_namn, rad.avtal_namn] });
      if (f === null) continue;
      const byggt = byggKostnadsunderlag(f, kvitto, lastNar);
      if (!byggt.ok) { avvisade.push({ receipt_id: kvitto.receipt_id, orsak: 'underlag_ogiltigt' }); continue; }
      // Äldre köposter läser titelträffens kod här. Belopp och namn stannar i källan.
      const mal = valjBindningsmal(bindningsdelar, { datum: kvitto.datum });
      const traff = traffar[0];
      varden.push({ nyckel: `kostnadsforslag:${kvitto.receipt_id}`, kalla: 'redovisning', varde: {
        receipt_id: kvitto.receipt_id, datum: kvitto.datum,
        ...(traff ? { leverabel_kod: traff.obs.leverabel_kod, referens_id: traff.utfall.referens.id } : {}),
        forslag_part_id: mal.part_id, forslag_kod: mal.code,
      } });
      kostnadsforslag.push({ receipt_id: kvitto.receipt_id, datum: kvitto.datum, forslagsunderlag: byggt.underlag });
    }
  }

  const skrivning = await upsertSvepvarden(client, companyId, rad.contract_id, varden);

  // (6) Bindningssteget (S6.1, FR-33, Story 1.8). Efter förslagshärledningen, i
  // SAMMA transaktion: varje förslag köas som `binda_kostnad` med actor
  // 'agent', och inget kvitto skrivs. Faller något rullas hela svepet tillbaka —
  // en köad bindning utan sin cache hade pekat på ett förslag som inte fanns.
  const bindningar = bindningsdelar === null || kostnadsforslag.length === 0
    ? tomtBindningsutfall()
    : await bindSvepetsForslag(client, companyId, userId, kostnadsforslag, bindningsdelar);

  bindningar.avvisade = [...avvisade, ...bindningar.avvisade];

  return {
    contract_id: rad.contract_id,
    project_id: rad.project_id,
    referenser_verifierade: verifierade.length,
    utanfor_sparr: verifierade.filter((v) => v.utfall.referens.status === 'utanfor_sparr').map((v) => v.utfall.referens.id),
    ej_bedomda: ejBedomda,
    // HÄRLEDNINGSORDNINGEN, inte den sorterade skrivordningen: ordningen är ett
    // krav (verifiering → spärrmapp → prognos), och ett krav som inte syns i
    // svaret går bara att pröva genom att läsa koden.
    nycklar: varden.map((v) => v.nyckel),
    skrivna: skrivning.skrivna,
    borttagna: skrivning.borttagna,
    okanda_leverabelkoder: okanda,
    bindningar,
  };
}

/** Leverabelhandlingar med en titel att matcha en leverantör mot. */
function leverabelhandlingar(verifierade: Verifierad[], koder: Set<string>): Verifierad[] {
  return verifierade.filter((v) => v.obs.leverabel_kod !== undefined
    && koder.has(v.obs.leverabel_kod)
    && v.utfall.referens.titel_vid_lankning !== null);
}

/**
 * Kör bolagets uppdragssvep.
 *
 * Mottagna beslut verkställs efter låset, innan något annat läses.
 * Ordningen är låst av KRAV-4 och av verkligheten: verifieringen bestämmer vad
 * referenserna ÄR, spärrmappen prövas på samma kedjor, och prognosen räknas sist
 * ur kalendern och uppdragets rotram (S7.4). Allt lagras i `uppdrag_svepvarde`
 * med `kalla` och `last_nar`;
 * utanför cachen skrivs bara referensernas egna lägen (S7.1), Drive-köns utfall
 * (S7.2) och bindningsstegets köposter (S6.1, Story 1.8) — alla tre genom sina befintliga tjänster.
 * Övrigt-förslagen prövas och köas före kandidaterna, och kandidaterna läses
 * efter uppdragen och före täckningen, över alla öppna avtal och oberoende av
 * indatat (Story 1.14). Ett avstått svep prövar inga förslag.
 * Öppna avtals köposter utan version fryses efter kandidaterna och före täckningen.
 * Sist skrivs täckningen för alla öppna avtal. Den behöver inga observationer
 * från Hermes och ser kostnadsförslagen och bindningarna från samma körning.
 * `actor` är anroparens aktör. Den styr inte svepets förslag: kostnadsbindningarna
 * köas alltid med actor `agent` (architecture.md, Kommunikationsmönster).
 * Sist läses nej-utkasten för arbetslistan, utan att något skrivs (Story 1.19).
 */
export async function korUppdragssvep(
  client: PoolClient, companyId: string, userId: string, actor: Actor, indata: SvepIndata, verkstallMottagna?: MottagnaBeslutssteg,
): Promise<Svepsvar> {
  const data = SvepIndataSchema.parse(indata);

  // Ett svep i taget per bolag. `try`-varianten väntar inte: två svep som köar
  // på varandra skriver samma cache två gånger av samma skäl, och den andra
  // skulle ändå se en värld som hunnit ändras.
  const las = await client.query<{ tog: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1::text, 0)) AS tog',
    [companyId],
  );
  if (las.rows[0]?.tog !== true) return { lage: 'svep_avstod' };

  // B-2: mandatet är redan mottaget. Savepoint per köpost skyddar resten av svepet.
  const mottagna = verkstallMottagna ? await verkstallMottagna(client) : { verkstallda: [], kvar: [] };

  const alla = await client.query<Uppdragsrad>(
    `SELECT c.id AS contract_id, c.project_id, p.status AS projektstatus, p.name AS projekt_namn, c.name AS avtal_namn,
            c.hourly_rate_ore AS avtal_taxa, p.hourly_rate_ore AS projekt_taxa,
            c.troskel_procent::text, c.troskel_golv_ore,
            c.troskel_golv_timmar::text, c.troskel_dagar
       FROM contracts c
       JOIN projects p ON p.id = c.project_id AND p.company_id = c.company_id
      WHERE c.company_id = $1
      ORDER BY c.created_at, c.id`,
    [companyId],
  );
  const per = new Map(alla.rows.map((r) => [r.contract_id, r]));
  const oppna = alla.rows.filter((r) => r.projektstatus === 'active').map((r) => r.contract_id);

  // Förra arbetslistans Drive-kopior stängs FÖRE svepet, så att svaret nedan
  // lämnar tillbaka kön som den ser ut efteråt — och så att en kopia som fått
  // sitt riktiga Drive-id går att verifiera redan i nästa varv.
  //
  // Också här läses projektstatusen FÖRST. Kön delas ut för alla uppdrag, också
  // stängda, eftersom slutkopian ska färdigställas efter avslutet (FR-8, B-17).
  // En rapport mot ett stängt uppdrag tas emot för registerkopians köpost med
  // version: triggerns undantag (0103) släpper köpostens fyra kolumner, och
  // `rapporteraDriveKopia` skriver bara dem. En rapport mot en rad utan version
  // hoppas och redovisas, som förut: `rapporteraDriveKopia` gör en UPDATE på
  // `uppdrag_referens`, och en sådan rad hade annars fällt hela bolagets svep på
  // ett uppdrag som stängdes i går. Köposten står då orörd.
  const rapporter = data.drive_kopior ?? [];
  const hoppadeKopior: Array<Hoppat & { referens_id: string }> = [];
  if (rapporter.length > 0) {
    const rader = await client.query<{ id: string; contract_id: string; registerkopia_id: string | null }>(
      'SELECT id, contract_id, registerkopia_id FROM uppdrag_referens WHERE company_id = $1 AND id = ANY($2::uuid[])',
      [companyId, rapporter.map((r) => r.referens_id)],
    );
    const referensrader = new Map(rader.rows.map((r) => [r.id, r]));
    for (const rapport of rapporter) {
      const ref = referensrader.get(rapport.referens_id);
      const rad = ref === undefined ? undefined : per.get(ref.contract_id);
      if (ref !== undefined && rad !== undefined && rad.projektstatus !== 'active' && ref.registerkopia_id === null) {
        hoppadeKopior.push({ referens_id: rapport.referens_id, ...hoppat(rad) });
        continue;
      }
      // En referens vi inte hittade går vidare till tjänsten och fälls där som
      // 404 — samma svar som förut, och aldrig ett tyst hopp.
      await rapporteraDriveKopia(client, companyId, rapport);
    }
  }

  const uppdrag: Uppdragsutfall[] = [];
  const hoppade: Hoppat[] = [];
  for (const obs of data.uppdrag ?? []) {
    const rad = per.get(obs.contract_id);
    if (rad === undefined) throw new NotFoundError('contract');
    if (rad.projektstatus !== 'active') {
      hoppade.push(hoppat(rad));
      continue;
    }
    uppdrag.push(await svepEttUppdrag(client, companyId, userId, rad, obs));
  }

  // Story 1.14 (B-4): Övrigt-förslagen och därefter kandidaterna, efter
  // referenserna och spärrmappen och före täckningen (architecture.md rad 879).
  // En rad som just fått sin köpost står inte kvar i arbetslistan.
  const ovrigt = (data.ovrigt_forslag ?? []).length === 0
    ? tomtOvrigtutfall()
    : await koaOvrigtForslag(client, companyId, userId, data.ovrigt_forslag!);
  const ovrigtKandidater = await listaOvrigtKandidater(client, companyId, oppna);
  await frysOversattaKoposter(client, companyId, oppna);

  // B-3: alla öppna avtal, inte bara indatats. Reglerna läser enbart egna
  // tabeller, efter att körningens förslag och bindningar har skrivits.
  const tackningar = await beraknaTackning(client, companyId, oppna);
  const tackning: SvepTackning[] = [];
  for (const contractId of oppna) {
    const varde = tackningar.get(contractId)!;
    await upsertSvepvarden(client, companyId, contractId,
      [{ nyckel: TACKNINGSNYCKEL, kalla: KALLA_REDOVISNING, varde }], 'tackning');
    for (const kalla of MANDATKALLOR) tackning.push({ contract_id: contractId, kalla, ...varde[kalla] });
  }

  // Nästa arbetslista. Referenser verifieras bara för öppna uppdrag; kön delas
  // ut för alla, också stängda, så att slutkopian färdigställs efter avslutet
  // (Story 8.1, B-17). Oskrivna kopiors innehåll verifieras inte. Ett ärvt
  // fil-id med spärrdom måste däremot läsas igen så att en återflytt kan häva
  // spärren. Skrivvägen håller versionen overifierad tills den är skriven.
  const attVerifiera = await client.query<Arbetsreferens>(
    `SELECT id AS referens_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla,
            hash_vid_lankning, status, senast_verifierad::text, revision
       FROM uppdrag_referens r
      WHERE r.company_id = $1 AND r.contract_id = ANY($2::uuid[])
        AND (ko_status IS NULL OR ko_status = 'skriven'
          OR (extern_nyckel = 'registerkopia' AND status = 'utanfor_sparr'
            AND extern_id <> 'registerkopia:' || contract_id::text)) AND ${SENASTE_KOPIEPOST}
      ORDER BY contract_id, created_at, id`,
    [companyId, oppna],
  );
  const ko = await hamtaDriveKo(client, companyId);
  // Story 1.19 (B-5): nej-utkasten läses efter att mottagna beslut verkställts, så
  // att ett nej som verkställts i den här körningen redan står med. Listan gäller
  // hela bolaget och inte bara öppna uppdrag: ett nej strax före stängningen ska med.
  const oppnaUtkast = await listaOppnaUtkast(client, companyId);

  return {
    lage: 'svep_kort',
    mottagna_beslut: { verkstallda: mottagna.verkstallda.length, kvar: mottagna.kvar.length },
    uppdrag,
    hoppade,
    hoppade_kopior: hoppadeKopior,
    tackning,
    ovrigt,
    arbetslista: { referenser: attVerifiera.rows, drive_ko: ko, ovrigt_kandidater: ovrigtKandidater, oppna_utkast: oppnaUtkast },
  };
}
