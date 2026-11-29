// Uppdragsytan S10.1, våg 6 (PRD FR-18/FR-22/FR-35, 1E Del 4/5): LÄGET läses.
//
// Kontrollytetestet är hela storyn: *kan David se läget utan att fråga?* Talen
// fanns redan — förbrukningen i `contracts`, registret i `uppdrag_leverabel`,
// bedömningen i `uppdrag_bedomning`, signalerna i `uppdrag_scopesignal`, kön i
// `action_approvals` — men de fanns var för sig, i fem läsvägar som ingen kan
// ställa på en gång. Den här filen är den EN läsväg som sätter ihop dem, och
// ytans enda: vyn och MCP läser samma svar, så de kan aldrig svara olika.
//
// Fem meningar bär filen:
//
//   * **Ingenting räknas om (FR-25).** Förbrukningen mot ram kommer ur
//     `getContractUsage`, alltså ur husets ENDA takberäkning — samma tal som
//     takvarningen och faktureringsspärren läser. Tidsunderlaget kommer ur
//     `listTimeEntries` med husets egna predikat, aldrig ur en egen SUM().
//     Registret, bedömningen och signalerna kommer ur sina egna tjänster.
//     Ett andra svar på "hur mycket är förbrukat?" vore ett fel, inte en nyans.
//   * **Nästa leverans härleds vid läsning (Story 4.3, FR-45).** Registret,
//     baselinens intervall genom `byggPlan` (samma regel som Planen och
//     tröskeln) och avtalets mottagarpart ger beskedet genom regeln i
//     `server/src/lib/nastaLeverans.ts`. Ingenting lagras.
//   * **Tröskeln HÄMTAS, den härleds inte här.** S6.2 la larmet i svepets cache
//     (`troskellarm`). Att räkna om det här hade varit en andra utvärderare av
//     FR-3:s dubbelvillkor — och två svar på "larmar det?" är ett fel. Larmet är
//     alltså ett SVEPT värde, och bär därför svepets `kalla`/`last_nar`.
//     Prognosens plats (Story 5.4) byggs på samma sätt ur cacheraden `prognos`
//     med platsens regel i lib, samma anrop som Pengarna gör, och bär inget datum.
//   * **Färskhet per källa, aldrig en sidstämpel (FR-35).** Varje del bär
//     varifrån den lästes och när. De fyra direktlästa delarna bär
//     redovisningens lästidpunkt; tröskeln bär svepets. Har svepet aldrig kört
//     är tröskelns färskhet `null` — och då säger ytan DET, i stället för att
//     visa ett gammalt värde som färskt.
//   * **Utan avtal finns inget uppdrag att läsa.** Ett okänt eller främmande
//     `project_id`, och ett projekt utan ett enda avtal, ger 404 — aldrig en tom
//     yta, som hade sett ut som "uppdraget är tomt" i stället för "det här är
//     inget uppdrag". Samma mönster som `kravAvtal` i `uppdragRegister.ts`.
//
// Inga externa anrop (ADR-4/NFR-6): filen läser bara redan lagrad data.
import type { PoolClient } from 'pg';
import { NotFoundError } from '../lib/errors.js';
import { listContracts, getContractUsage, type Delforbrukning, type Kontrakttillstand } from './contracts.js';
import { arIgnorerad, listTimeEntries, type TimeEntryStatus } from './projects.js';
import { lasLeverabelregister, lasRegistertomhet } from './uppdragRegister.js';
import type { Registertomhet } from '../lib/registertomhet.js';
import { lasKontraktsdokument, lasKontraktsparter } from './uppdragKontrakt.js';
import { klausulvagar, type Klausulvag } from '../lib/kontraktsdokument.js';
import { nastaLeverans, type Nastaleverans } from '../lib/nastaLeverans.js';
import { byggPlan, type Plandel } from '../lib/uppdragsplan.js';
import {
  lasBedomningsrytm, lasScopelinjer, listaBedomningar, listaObesvaradeBegaranden,
  type Avtalsrytm, type Bedomningsrad, type Begaransrad, type Scopelinje,
} from './uppdragBedomning.js';
import { listaSignaler, type Signalrad } from './uppdragSignal.js';
import { listApprovals, listaMottagnaBeslut, type Approval } from './approvals.js';
import {
  LARMREGELNS_KALLA, mattlasare, ROTKOD, scopelinjelage, type Scopelinjelage, type Uppfoljningsmatt,
} from '../lib/leveranskontrakt.js';
import { cachevarde, last, olast, saknas, type Lasvarde } from '../lib/lasvarde.js';
import { PROGNOSREGEL, prognosplats, type Prognosplats } from '../lib/prognosplats.js';
import { uppdragsnivansTimlage, type Troskelutfall, type Uppdragstimlage } from '../lib/troskel.js';
import type { Nejutkast } from '../lib/utkast.js';
import { MANDATATGARDER } from './uppdragBeslut.js';
import { lasUndantag, uppdragetsMandat, type Uppdragsmandat } from './uppdragUndantag.js';
import type { Actor } from '../http/middleware/authenticate.js';

export interface LasUppdragslageInput {
  project_id: string;
}

/**
 * Varifrån ett värde kom och när det lästes (FR-35).
 *
 * `kalla` är svepets egen källbeteckning för svepta värden (`redovisning`,
 * `kalender`, `drive`, `mejl`) och `redovisning` för det som lästes direkt ur
 * den här databasen. `last_nar` är lästidpunkten — aldrig renderingstidpunkten
 * för sidan som helhet: en global "uppdaterad 09:15" är precis det motmedel
 * FR-35 avvisar.
 */
export interface Farskhet {
  kalla: string;
  last_nar: string;
}

/** Exakt CHECK-villkorets fem värden i 0068, i den ordning läget läses. */
export const LEVERABELLAGEN = ['ej_paborjad', 'pagar', 'levererad', 'godkand', 'avvisad'] as const;
export type Leverabellage = (typeof LEVERABELLAGEN)[number];

/** Ett läge och antalet leverabler i det. Uppräknat tillstånd, aldrig procent (NFR-11). */
export interface Leverabelrakning {
  lage: Leverabellage;
  antal: number;
}

/**
 * Förbrukningen mot ramen: två tal per enhet, aldrig en kvot.
 *
 * `minuter`/`belopp_ore` är rotdelens UPPRULLADE förbrukning ur
 * `getContractUsage` — barnens tid ligger redan i föräldern. `tak_status`
 * avgör om ramen får läsas som en ram alls: ett oläst tak varnar aldrig och
 * spärrar aldrig, och det ska synas i stället för att gissas.
 */
export interface Forbrukning {
  minuter: number;
  belopp_ore: number;
  /** Taket i hela minuter (`cap_hours` × 60, avrundat) — husets heltalsregel. */
  tak_minuter: number | null;
  tak_ore: number | null;
  tak_status: 'bekraftat' | 'vet_ej';
  /** Tidsunderlaget bakom talen: poster och registrerade minuter (FR-25). */
  tidposter: number;
  registrerade_minuter: number;
}

/**
 * Tiden mot ramen: två tal, aldrig en kvot (NFR-11), och takets status ur
 * samma förbrukning. Fälten är förbrukningens egna, så att måttet aldrig visar
 * ett tak som en ram utan att säga om taket är bekräftat.
 */
export type Tidmotram = Pick<Forbrukning, 'minuter' | 'tak_minuter' | 'tak_status'>;

/**
 * Ett uppföljningsmått ur del 3 med sitt värde (Story 2.3, FR-19, FR-35).
 * `varde` är `null` när utfallet inte härleds; annars bär det källa och
 * lästid, också när källan inte kunde läsas.
 */
export interface Mattrad extends Uppfoljningsmatt {
  ordning: number;
  varde: Lasvarde<Tidmotram> | null;
  /** Davids beslut när larmregeln härleds (Story 5.8), annars null. */
  larmregel_kalla: string | null;
  /** Uppdragsnivåns timläge ur svepet; null när larmregeln inte härleds. */
  larm: Lasvarde<Uppdragstimlage> | null;
}

/** Uppdragets senaste bedömning, med den första meningen ur kommentaren. */
export interface Senastebedomning extends Bedomningsrad {
  /** Kommentarens första mening — hela kommentaren står på Bedömning-sidan. */
  forsta_meningen: string | null;
}

/** En köpost som väntar på ett människosvar och rör det här uppdraget. */
export interface Kopostrad {
  id: string;
  action: string;
  requested_actor: Actor;
  created_at: string;
}

/** Ett av uppdragets avtal, med de fyra delar som hör till avtalet. */
export interface Avtalslage {
  contract_id: string;
  contract_name: string;
  forbrukning: Forbrukning;
  /** S6.2:s redan härledda larm ur svepets cache. null = svepet har inte kört. */
  troskellarm: Troskelutfall | null;
  /** Alltid alla fem lägen, i skalans ordning — även de som står på noll. */
  leverabler: Leverabelrakning[];
  leverabler_totalt: number;
  /**
   * Nästa leverans ur registret, baselinens intervall och avtalets mottagarpart
   * (Story 4.3, FR-45). Härledd vid läsning, aldrig lagrad; avtalets ordning,
   * ingen prioritering.
   */
  nasta_leverans: Lasvarde<Nastaleverans>;
  /**
   * Prognosens plats (Story 5.4) ur svepets cacherad, med svepets källa och
   * lästid. Läget saknas när svepet inte har kört för avtalet.
   */
  prognos: Prognosplats;
  bedomning: Senastebedomning | null;
  /** Avtalets obesvarade begäran om ny bedömning (Story 1.10), eller null. */
  oppen_begaran: Begaransrad | null;
  /** Öppna signaler, och de avgjorda både som historik och som ett antal. */
  oppna_signaler: Signalrad[];
  /**
   * De avgjorda signalerna med alla sina avgöranden, i tjänstens ordning
   * (Story 1.9). Tidigare avgöranden ska gå att läsa (FR-7, FR-8).
   */
  signalhistorik: Signalrad[];
  avgjorda_signaler: number;
  /** Avtalets scopelinje ur del 5, i `ordning` — samma rader som kontraktsytan (Story 2.6). */
  scopelinje: Scopelinje[];
  /** Utkast eller gällande, och det som saknas — ur `scopelinjelage`, aldrig ur vyn. */
  scopelinje_lage: Scopelinjelage;
  /** Uppföljningsmåtten ur del 3, i `ordning`, med sina värden (Story 2.3). */
  matt: Mattrad[];
  /** Rytmen ur del 4 och dess läge för läsvägens dag — ur rytmregeln, aldrig ur vyn. */
  rytm: Avtalsrytm;
  /**
   * Story 6.3: null betyder att registret har rader; annars orsaken till att det
   * är tomt, ur regeln i `lib/registertomhet` — samma värde som Leveranserna läser.
   */
  registertomhet: Registertomhet | null;
  /**
   * Story 6.4: en väg per leverabel, i registrets ordning, till klausulen i den
   * gällande kontraktsversionens dokument — samma vägar som kontraktsytan.
   */
  klausuler: Klausulvag[];
}

/**
 * Färskheten per innehållsdel — en post per faktakort, aldrig en per sida.
 *
 * `troskel` är `null` när svepet aldrig kört för uppdraget. Det är inte samma
 * sak som "inga larm": det är "vi vet inte", och ytan säger det rakt ut.
 */
export interface Lagesfarskhet {
  forbrukning: Farskhet;
  troskel: Farskhet | null;
  leverabler: Farskhet;
  nasta_leverans: Farskhet;
  bedomning: Farskhet;
  signaler: Farskhet;
  koposter: Farskhet;
  beslut: Farskhet;
  scopelinje: Farskhet;
  matt: Farskhet;
  rytm: Farskhet;
}

export interface Beslutsrad {
  id: string; approval_id: string; contract_id: string | null; atgard: string;
  utfall: 'ja' | 'nej'; alternativ: string | null; skal: string | null;
  kalla: { typ: string; id: string };
  underlag: Record<string, unknown>; handling: Record<string, unknown> | null;
  referenser: Array<{ referens_id: string; sort: 'drive' | 'kalender' | 'mejl'; extern_id: string; extern_kalla: string | null; titel: string | null;
    status: string; senast_verifierad: string | null; handelse_datum: string | null }>;
  beslutad_av: string; beslutad_av_namn: string; beslutad_nar: string; forslag_hash: string;
  /** Story 1.16: nej-utkastet och dess markör, fryst i beslutsraden. Null utom på ett nej på en kundförfrågan ur Övrigt. */
  utkast: Nejutkast | null; utkast_markor: string | null;
}
export interface Mottagetbeslut { approval_id: string; atgard: string; utfall: 'ja' | 'nej'; beslutad_nar: string }
export interface Beslutslage { registrerade: Beslutsrad[]; mottagna: Mottagetbeslut[] }

/**
 * Story 6.1, FR-35: varje värde i ett avtal som `Lasvarde`, en sluten lista.
 * `contract_id` är nyckeln och inget läst värde. Tröskeln bär sin egen
 * cacherads lästid; de direkta värdena bär redovisningens.
 */
export interface Avtalsvarden {
  contract_id: string;
  forbrukning: Lasvarde<Forbrukning>;
  troskel: Lasvarde<Troskelutfall>;
  leverabler: Lasvarde<{ rakning: Leverabelrakning[]; totalt: number }>;
  nasta_leverans: Lasvarde<Nastaleverans>;
  prognos: Prognosplats;
  bedomning: Lasvarde<Senastebedomning>;
  oppen_begaran: Lasvarde<Begaransrad>;
  signaler: Lasvarde<{ oppna: Signalrad[]; historik: Signalrad[]; avgjorda: number }>;
  scopelinje: Lasvarde<{ rader: Scopelinje[]; lage: Scopelinjelage }>;
  matt: Lasvarde<Mattrad[]>;
  rytm: Lasvarde<Avtalsrytm>;
  registertomhet: Lasvarde<Registertomhet>;
  klausuler: Lasvarde<Klausulvag[]>;
}

/** Uppdragets värden som `Lasvarde`; `avtal` i samma ordning som `Uppdragslage.avtal`. */
export interface Uppdragsvarden {
  avtal: Avtalsvarden[];
  koposter: Lasvarde<Kopostrad[]>;
  beslut: Lasvarde<Beslutslage>;
  /**
   * Story 6.2 (FR-18, FR-40): frågorna som kräver Davids mandat, exakt
   * undantagsvyns poster för uppdraget, med undantagets egen lästid.
   */
  mandatfragor: Lasvarde<Uppdragsmandat>;
}

export interface Uppdragslage {
  uppdrag: {
    project_id: string;
    number: number;
    name: string;
    status: string;
    customer_id: string | null;
    customer_name: string | null;
  };
  avtal: Avtalslage[];
  koposter: Kopostrad[];
  beslut: Beslutslage;
  farskhet: Lagesfarskhet;
  /**
   * Story 6.1: samma värden som `Lasvarde`, additivt. De råa fälten och
   * `farskhet` står kvar för Hermes läsare; ett svar tappar aldrig ett fält.
   */
  varden: Uppdragsvarden;
}

const KALLA_REDOVISNING = 'redovisning';

interface Uppdragsrad {
  id: string;
  number: number;
  name: string;
  status: string;
  customer_id: string | null;
  customer_name: string | null;
}

/**
 * Uppdraget måste finnas i BOLAGET. RLS fäller ett grannbolags projekt ändå,
 * men en tom yta hade sett ut som "uppdraget är tomt" i stället för "inte ditt
 * uppdrag". Samma uppslag som `uppdragRegister.kravAvtal`.
 */
async function kravUppdrag(client: PoolClient, companyId: string, projectId: string): Promise<Uppdragsrad> {
  const res = await client.query<Uppdragsrad>(
    `SELECT p.id, p.number, p.name, p.status, p.customer_id, cu.name AS customer_name
       FROM projects p
       LEFT JOIN customers cu ON cu.id = p.customer_id AND cu.company_id = p.company_id
      WHERE p.id = $1 AND p.company_id = $2`,
    [projectId, companyId],
  );
  const rad = res.rows[0];
  if (!rad) throw new NotFoundError('project');
  return rad;
}

interface Svepvarderad {
  nyckel: string;
  varde: unknown;
  kalla: string | null;
  /** pg ger timestamptz som Date; svaret bär den som ISO och aldrig som lokaltext. */
  last_nar: Date;
}

/**
 * Svepets cache MED tidsstämpeln.
 *
 * `lasSvepvarden` utelämnar `last_nar` med flit — den läsvägen finns för att
 * cachen ska gå att räkna om till samma rader i morgon, och en tidsstämpel som
 * ändras varje körning hör inte hemma i den jämförelsen. Färskheten är den
 * motsatta frågan: NÄR lästes det? Därför en egen SELECT här, i stället för en
 * ändrad signatur på en tjänst fyra andra läsare delar.
 */
async function svepcache(
  client: PoolClient, companyId: string, contractId: string,
): Promise<Svepvarderad[]> {
  const res = await client.query<Svepvarderad>(
    `SELECT nyckel, varde, kalla, last_nar
       FROM uppdrag_svepvarde
      WHERE company_id = $1 AND contract_id = $2
      ORDER BY nyckel`,
    [companyId, contractId],
  );
  return res.rows;
}

/**
 * Uppdragets senaste svepavläsning över ALLA sina avtal — listvyns
 * färskhetskolumn (FR-35). `null` betyder att svepet aldrig kört: det är inte
 * ett gammalt värde, det är inget värde, och listan skriver ut skillnaden.
 */
export async function lasSvepfarskhet(
  client: PoolClient, companyId: string, contractIds: string[],
): Promise<Farskhet | null> {
  if (contractIds.length === 0) return null;
  const res = await client.query<{ kalla: string | null; last_nar: Date }>(
    `SELECT kalla, last_nar
       FROM uppdrag_svepvarde
      WHERE company_id = $1 AND contract_id = ANY($2::uuid[])
      ORDER BY last_nar DESC
      LIMIT 1`,
    [companyId, contractIds],
  );
  const rad = res.rows[0];
  return rad ? { kalla: rad.kalla ?? KALLA_REDOVISNING, last_nar: rad.last_nar.toISOString() } : null;
}

/**
 * Larmet ur cachen, om det ser ut som ett larmutfall.
 *
 * `varde` är fri JSON och lovar ingen form (samma försiktighet som
 * `forslagsfalt` i vyn). En cache som bär något annat under nyckeln behandlas
 * som "inget larm läst" — aldrig som ett tomt larm, för de två betyder olika
 * saker för den som läser.
 */
function troskelutfall(varde: unknown): Troskelutfall | null {
  if (typeof varde !== 'object' || varde === null) return null;
  const v = varde as { larm?: unknown };
  return Array.isArray(v.larm) ? (varde as Troskelutfall) : null;
}

/**
 * Kommentarens första mening (1D §4.1: "läge + datum + vem + första meningen").
 *
 * Hela kommentaren står på Bedömning-sidan; kortet bär ingressen. Saknas en
 * kommentar är svaret `null` och aldrig en tom sträng — ett tomt fält ser ut
 * som en mening som inte gick att läsa.
 */
function forstaMeningen(kommentar: string | null): string | null {
  if (kommentar === null) return null;
  const text = kommentar.trim();
  if (text === '') return null;
  const slut = text.search(/[.!?](\s|$)/);
  return slut === -1 ? text : text.slice(0, slut + 1);
}

/** Taket i hela minuter. `cap_hours` är numeric(8,2) — omräkningen sker EN gång. */
function takminuter(capHours: number | null): number | null {
  return capHours === null ? null : Math.round(capHours * 60);
}

/**
 * Rotdelens nod: `UPPDRAG` utan förälder. Barnens tid är redan upprullad där
 * (`byggForbrukning` i contracts.ts), så uppdragets förbrukning är EN rad och
 * aldrig en summa som modulen gör själv.
 */
function rotdel(delar: Delforbrukning[]): Delforbrukning | null {
  return delar.find((d) => d.code === ROTKOD && d.parent_code === null) ?? null;
}

/** Alla versioners perioder: byggPlan väljer samma intervall som Planen och tröskeln. */
async function avtalsdelar(client: PoolClient, companyId: string, contractId: string): Promise<Plandel[]> {
  const res = await client.query<Plandel>(
    `SELECT id, contract_id, parent_part_id, code, name,
            valid_from::text, start_date::text, end_date::text,
            date_precision, sort_order, active
       FROM contract_parts
      WHERE company_id = $1 AND contract_id = $2
      ORDER BY sort_order, code, valid_from`,
    [companyId, contractId],
  );
  return res.rows;
}

/**
 * Planens avtalsdelar för hela uppdraget (Story 6.1, FR-23): ALLA versioner,
 * så att `byggPlan` väljer den gällande med samma regel som takberäkningen.
 * Frågan stod förut i vyn; nu läser vyn bara den här läsvägen, och värdet bär
 * redovisningens källa och lästid.
 */
export async function lasPlandelar(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Lasvarde<Plandel[]>> {
  const res = await client.query<Plandel>(
    `SELECT cp.id, cp.contract_id, cp.parent_part_id, cp.code, cp.name,
            cp.valid_from::text, cp.start_date::text, cp.end_date::text,
            cp.date_precision, cp.sort_order, cp.active
       FROM contract_parts cp
       JOIN contracts c ON c.id = cp.contract_id AND c.company_id = cp.company_id
      WHERE cp.company_id = $1 AND c.project_id = $2
      ORDER BY cp.sort_order, cp.code, cp.valid_from`,
    [companyId, projectId],
  );
  return last(res.rows, KALLA_REDOVISNING, new Date().toISOString());
}

/** Avtalets uppföljningsmått ur del 3, i textens ordning (Story 2.3). */
export async function lasUppfoljningsmatt(
  client: PoolClient, companyId: string, contractId: string,
): Promise<Array<Uppfoljningsmatt & { ordning: number }>> {
  const res = await client.query<Uppfoljningsmatt & { ordning: number }>(
    `SELECT namn, hur_ofta, kallreferenser, lasvag, larmregel, larmregel_lage, utfall_lage, ordning
       FROM uppdrag_matt
      WHERE company_id = $1 AND contract_id = $2
      ORDER BY ordning, namn`,
    [companyId, contractId],
  );
  return res.rows;
}

/**
 * Måttets värde ur sin läsväg (FR-19, FR-35). REN funktion.
 *
 * Ett utfall som inte härleds har inget värde. Ett mått med läsaren
 * `tid_mot_ram` får förbrukningens `Lasvarde` oförändrat — samma `lage`,
 * `kalla` och `last_nar` — så att en källa som inte kunde läsas visas som
 * oläst och aldrig som noll. Ett härlett mått utan läsare har inget värde i
 * underlaget, och det sägs som saknat i stället för att fyllas i.
 */
export function mattvarde(
  matt: Pick<Uppfoljningsmatt, 'namn' | 'lasvag' | 'utfall_lage'>, forbrukning: Lasvarde<Tidmotram>,
): Lasvarde<Tidmotram> | null {
  if (matt.utfall_lage === 'harleds_ej') return null;
  if (mattlasare(matt.namn, matt.lasvag) === 'tid_mot_ram') return forbrukning;
  return saknas(KALLA_REDOVISNING, forbrukning.last_nar);
}

/**
 * Måttets larm (Story 5.8, FR-19, FR-35). REN funktion.
 *
 * En härledd larmregel larmar på FR-3:s avvikelsetröskel enligt Davids beslut:
 * larmet väljs ur svepets tröskelvärde för uppdragsnivån och räknas aldrig om
 * här. Det bär cacheradens egen källa och lästid, samma regel som
 * `farskhet.troskel`. Har svepet inte kört är larmet oläst utan lästid — aldrig
 * ”inget larm”, för de två betyder olika saker för den som läser.
 */
export function mattlarm(
  matt: Pick<Uppfoljningsmatt, 'larmregel_lage'>,
  troskelrad: { varde: unknown; kalla: string | null; last_nar: Date } | undefined,
  rot: { code: string; cap_status: 'bekraftat' | 'vet_ej' } | null,
): Pick<Mattrad, 'larmregel_kalla' | 'larm'> {
  if (matt.larmregel_lage === 'harleds_ej') return { larmregel_kalla: null, larm: null };
  if (troskelrad === undefined) return { larmregel_kalla: LARMREGELNS_KALLA, larm: olast(KALLA_REDOVISNING, null) };
  const kalla = troskelrad.kalla ?? KALLA_REDOVISNING;
  const lastNar = troskelrad.last_nar.toISOString();
  const utfall = troskelutfall(troskelrad.varde);
  return {
    larmregel_kalla: LARMREGELNS_KALLA,
    larm: utfall === null ? olast(kalla, lastNar) : last(uppdragsnivansTimlage(utfall, rot), kalla, lastNar),
  };
}

/**
 * Avtalets värden som `Lasvarde` (Story 6.1, FR-35). REN funktion.
 *
 * Den enda byggaren av listan: varje direkt värde är avtalets eget fält med
 * redovisningens källa och läsvägens lästid, och `varde` är samma objekt som
 * fältet. Tröskeln byggs av `cachevarde` ur just det här avtalets cacherad,
 * så att färskheten aldrig slås ihop med ett annat avtals. Nästa leverans och
 * prognosens plats är redan läsvärden och förs vidare som de är.
 */
export function avtalsvarden(
  a: Avtalslage,
  larmrad: { varde: unknown; kalla: string | null; last_nar: Date } | undefined,
  lastNar: string,
): Avtalsvarden {
  return {
    contract_id: a.contract_id,
    forbrukning: last(a.forbrukning, KALLA_REDOVISNING, lastNar),
    troskel: cachevarde(larmrad, troskelutfall, KALLA_REDOVISNING),
    leverabler: last({ rakning: a.leverabler, totalt: a.leverabler_totalt }, KALLA_REDOVISNING, lastNar),
    nasta_leverans: a.nasta_leverans,
    prognos: a.prognos,
    // Ingen bedömning (eller begäran) är läst och tom: `varde` null med läget
    // `last`. Typen bär redan null i `varde`, så formen är densamma.
    bedomning: last(a.bedomning, KALLA_REDOVISNING, lastNar) as Lasvarde<Senastebedomning>,
    oppen_begaran: last(a.oppen_begaran, KALLA_REDOVISNING, lastNar) as Lasvarde<Begaransrad>,
    signaler: last({ oppna: a.oppna_signaler, historik: a.signalhistorik, avgjorda: a.avgjorda_signaler },
      KALLA_REDOVISNING, lastNar),
    scopelinje: last({ rader: a.scopelinje, lage: a.scopelinje_lage }, KALLA_REDOVISNING, lastNar),
    matt: last(a.matt, KALLA_REDOVISNING, lastNar),
    rytm: last(a.rytm, KALLA_REDOVISNING, lastNar),
    // Story 6.3: ett register med rader är läst och har ingen orsak — `varde`
    // null med läget `last`, samma form som `bedomning`.
    registertomhet: last(a.registertomhet, KALLA_REDOVISNING, lastNar) as Lasvarde<Registertomhet>,
    klausuler: last(a.klausuler, KALLA_REDOVISNING, lastNar),
  };
}

/**
 * Läget för ETT uppdrag: FR-18:s fem innehållsdelar, var och en ur den tjänst
 * som redan äger den, och var och en med sin egen färskhet.
 */
export async function lasUppdragslage(
  client: PoolClient, companyId: string, input: LasUppdragslageInput,
): Promise<Uppdragslage> {
  const uppdrag = await kravUppdrag(client, companyId, input.project_id);
  // `listContracts` ger otypade rader; tillståndet typas som i `lasKontraktsyta`.
  const avtalsrader = (await listContracts(client, companyId, { project_id: input.project_id })) as unknown as {
    id: string; kontrakt_tillstand: Kontrakttillstand;
  }[];
  // Ett projekt utan ett enda avtal är inget uppdrag (1E Del 5): utan avtal
  // finns varken ram, register, bedömning eller signaler att läsa, och en tom
  // yta hade sagt att uppdraget saknade dem — inte att uppdraget saknades.
  if (avtalsrader.length === 0) throw new NotFoundError('project');

  // Tidsunderlaget: husets egen läsväg för HELA uppdraget, med husets eget
  // predikat för vad som inte räknas. En SUM() här hade blivit en andra
  // tolkning av vilka poster som är med.
  const poster = await listTimeEntries(client, companyId, { project_id: input.project_id }) as unknown as {
    minutes: number; status: TimeEntryStatus;
  }[];
  let tidposter = 0;
  let registreradeMinuter = 0;
  for (const p of poster) {
    if (arIgnorerad(p.status)) continue;
    tidposter += 1;
    registreradeMinuter += p.minutes;
  }

  const lastNar = new Date().toISOString();
  const direkt: Farskhet = { kalla: KALLA_REDOVISNING, last_nar: lastNar };

  const avtal: Avtalslage[] = [];
  const varden: Avtalsvarden[] = [];
  const partIds = new Set<string>();
  let troskelfarskhet: Farskhet | null = null;
  // Story 1.10: en läsning för alla avtal. Också på ett stängt uppdrag: en
  // begäran som aldrig besvarades är fortfarande obesvarad. Läsvägen säger
  // sanningen, och vyn avgör vad som visas.
  const oppnaBegaranden = await listaObesvaradeBegaranden(client, companyId, avtalsrader.map((r) => r.id as string));
  // Story 6.3: varför ett register är tomt, en läsning för alla avtal och
  // samma funktion som Leveranserna läser.
  const tomheter = await lasRegistertomhet(client, companyId, avtalsrader.map((r) => r.id));
  // Story 6.4: kontraktsdokumentet för klausulvägarna, en läsning för alla avtal
  // och samma funktion som Kontraktet och Leveranserna läser.
  const dokument = await lasKontraktsdokument(client, companyId, avtalsrader.map((r) => r.id));

  for (const rad of avtalsrader) {
    const contractId = rad.id as string;
    const usage = await getContractUsage(client, companyId, contractId) as unknown as {
      name: string; parts: Delforbrukning[];
    };
    for (const d of usage.parts) partIds.add(d.part_id);
    const rot = rotdel(usage.parts);

    const cache = await svepcache(client, companyId, contractId);
    const prognosrad = cache.find((v) => v.nyckel === 'prognos');
    const larmrad = cache.find((v) => v.nyckel === 'troskellarm');
    const larm = larmrad ? troskelutfall(larmrad.varde) : null;
    // Färskheten tas från den rad larmet faktiskt står i — inte från cachens
    // nyaste rad. Ett larm daterat med en grannyckels lästidpunkt vore precis
    // den lögn FR-35 finns för att stänga.
    if (larmrad) {
      const nar = larmrad.last_nar.toISOString();
      if (troskelfarskhet === null || nar > troskelfarskhet.last_nar) {
        troskelfarskhet = { kalla: larmrad.kalla ?? KALLA_REDOVISNING, last_nar: nar };
      }
    }

    const register = await lasLeverabelregister(client, companyId, { contract_id: contractId });
    const parter = await lasKontraktsparter(client, companyId, contractId);
    const delar = await avtalsdelar(client, companyId, contractId);
    const rakning = new Map<string, number>();
    for (const l of register) rakning.set(l.status, (rakning.get(l.status) ?? 0) + 1);

    const bedomningar = await listaBedomningar(client, companyId, contractId);
    // Listan är kronologisk (äldst först) — den senaste är den sista.
    const senaste = bedomningar[bedomningar.length - 1] ?? null;

    const signaler = await listaSignaler(client, companyId, contractId);
    const signalhistorik = signaler.filter((s) => s.avgjord !== null);

    const scopelinje = await lasScopelinjer(client, companyId, contractId);

    const forbrukning: Forbrukning = {
      minuter: rot?.billable_minutes ?? 0,
      belopp_ore: rot?.amount_ore ?? 0,
      tak_minuter: takminuter(rot?.cap_hours ?? null),
      tak_ore: rot?.cap_amount_ore ?? null,
      tak_status: rot?.cap_status ?? 'vet_ej',
      tidposter,
      registrerade_minuter: registreradeMinuter,
    };
    // Story 2.3: måttens värde är förbrukningen ovan, med samma källa och
    // lästid som `farskhet.forbrukning` — inget tal räknas om här (FR-25), och
    // takets status följer med talen.
    const tidMotRam = last<Tidmotram>({
      minuter: forbrukning.minuter, tak_minuter: forbrukning.tak_minuter, tak_status: forbrukning.tak_status,
    }, direkt.kalla, direkt.last_nar);
    // Story 5.8: måttets larm väljs ur samma cacherad och rotdel som redan är lästa.
    const matt = (await lasUppfoljningsmatt(client, companyId, contractId))
      .map((m): Mattrad => ({
        ...m,
        varde: mattvarde(m, tidMotRam),
        ...mattlarm(m, larmrad, rot === null ? null : { code: rot.code, cap_status: rot.cap_status }),
      }));
    // Rytmen räknas på läsvägens egen klocka, samma dag som färskheten säger.
    const rytm = await lasBedomningsrytm(client, companyId, contractId, lastNar.slice(0, 10));

    const avtalslage: Avtalslage = {
      contract_id: contractId,
      contract_name: usage.name,
      forbrukning,
      troskellarm: larm,
      leverabler: LEVERABELLAGEN.map((lage) => ({ lage, antal: rakning.get(lage) ?? 0 })),
      leverabler_totalt: register.length,
      nasta_leverans: last(nastaLeverans({ register, plan: byggPlan(delar, lastNar.slice(0, 10)).rader, parter }),
        KALLA_REDOVISNING, lastNar),
      // Samma anrop med samma rad som Pengarna, så att de två aldrig svarar olika (FR-23).
      prognos: prognosplats(prognosrad === undefined ? null
        : { varde: prognosrad.varde, kalla: prognosrad.kalla, last_nar: prognosrad.last_nar.toISOString() }, PROGNOSREGEL),
      bedomning: senaste === null ? null : { ...senaste, forsta_meningen: forstaMeningen(senaste.kommentar) },
      oppen_begaran: oppnaBegaranden.find((b) => b.contract_id === contractId) ?? null,
      oppna_signaler: signaler.filter((s) => s.avgjord === null),
      signalhistorik,
      avgjorda_signaler: signalhistorik.length,
      scopelinje,
      scopelinje_lage: scopelinjelage(rad.kontrakt_tillstand, scopelinje),
      matt,
      rytm,
      registertomhet: tomheter.get(contractId) ?? null,
      klausuler: klausulvagar(register, dokument.get(contractId)?.versioner ?? []),
    };
    avtal.push(avtalslage);
    // Story 6.1: avtalets värden med sin egen cacherad och samma lästid som
    // `farskhet`, ur de fält som redan är lästa — inget nytt SQL.
    varden.push(avtalsvarden(avtalslage, larmrad, lastNar));
  }

  const horHit = await uppdragsfilter(client, companyId, input.project_id,
    new Set(avtal.map((a) => a.contract_id)), partIds);
  const mottagna = (await listaMottagnaBeslut(client, companyId, MANDATATGARDER)).filter(horHit);
  const beslut: Beslutslage = {
    registrerade: await registreradeBeslut(client, companyId, avtal.map((a) => a.contract_id), input.project_id),
    mottagna: mottagna.map((q) => ({ approval_id: q.id, atgard: q.action,
      utfall: q.status === 'approved' ? 'ja' : 'nej', beslutad_nar: q.decided_at!.toISOString() })),
  };

  const koposter: Kopostrad[] = (await listApprovals(client, companyId, 'pending')).filter(horHit).map((a) => ({
    id: a.id, action: a.action, requested_actor: a.requested_actor, created_at: a.created_at.toISOString(),
  }));
  // Story 6.2: frågorna kommer bara ur undantagsvyns läsväg, utan fönster och
  // med samma stängda lista av postslag, avgränsade till uppdraget. Köposterna
  // ovan står kvar i svaret men är ingen fråga till David.
  const undantag = await lasUndantag(client, companyId);

  return {
    uppdrag: {
      project_id: uppdrag.id,
      number: uppdrag.number,
      name: uppdrag.name,
      status: uppdrag.status,
      customer_id: uppdrag.customer_id,
      customer_name: uppdrag.customer_name,
    },
    avtal,
    koposter,
    beslut,
    farskhet: {
      forbrukning: direkt,
      troskel: troskelfarskhet,
      leverabler: direkt,
      nasta_leverans: direkt,
      bedomning: direkt,
      signaler: direkt,
      koposter: direkt,
      beslut: direkt,
      scopelinje: direkt,
      matt: direkt,
      rytm: direkt,
    },
    varden: {
      avtal: varden,
      koposter: last(koposter, KALLA_REDOVISNING, lastNar),
      beslut: last(beslut, KALLA_REDOVISNING, lastNar),
      mandatfragor: last(uppdragetsMandat(undantag, { project_id: uppdrag.id, status: uppdrag.status }),
        KALLA_REDOVISNING, undantag.last_nar),
    },
  };
}

/**
 * De väntande köposter som rör UPPDRAGET.
 *
 * Kön är hela bolagets, så filtret måste ställas här och inte i vyn: ett band
 * som visar bolagets alla köposter på ett uppdrag svarar på en annan fråga än
 * den som ställdes. En post hör hit när dess indata namnger uppdraget
 * (`project_id`), ett av dess avtal (`contract_id`) eller en av avtalens delar
 * (`contract_part_id`, vägen `binda_kostnad` tar). En post som namnger inget av
 * dem är inte uppdragets — och gissas aldrig hit.
 */
async function uppdragsfilter(
  client: PoolClient, companyId: string, projectId: string,
  contractIds: Set<string>, partIds: Set<string>,
): Promise<(a: Approval) => boolean> {
  // Delarnas ALLA versioner, inte bara de gällande: en köad kostnadsbindning
  // kan peka på den version som gällde när förslaget skrevs. (Listan är aldrig
  // tom här — ett uppdrag utan avtal har redan gett 404 ovanför.)
  const versioner = await client.query<{ id: string }>(
    'SELECT id FROM contract_parts WHERE company_id = $1 AND contract_id = ANY($2::uuid[])',
    [companyId, [...contractIds]],
  );
  const delar = new Set<string>([...partIds, ...versioner.rows.map((r) => r.id)]);

  const falt = (input: Record<string, unknown>, nyckel: string): string | null => {
    if (!Object.hasOwn(input, nyckel)) return null;
    const v = input[nyckel];
    return typeof v === 'string' ? v : null;
  };

  return (a) => {
    const p = falt(a.input, 'project_id');
    const c = falt(a.input, 'contract_id');
    const d = falt(a.input, 'contract_part_id');
    return (p !== null && p === projectId)
      || (c !== null && contractIds.has(c))
      || (d !== null && delar.has(d));
  };
}

/** Fryst historik läses som den står; externa källor slås upp i en enda tenantfråga. */
async function registreradeBeslut(client: PoolClient, companyId: string, contractIds: string[], projectId: string): Promise<Beslutsrad[]> {
  type Lagrad = Omit<Beslutsrad, 'kalla' | 'referenser' | 'beslutad_nar'> & { kalla_typ: string; kalla_id: string; beslutad_nar: Date };
  const r = await client.query<Lagrad>(
    `SELECT b.*, b.underlag->>'atgard' AS atgard, COALESCE(NULLIF(btrim(u.name), ''), u.email) AS beslutad_av_namn
      FROM uppdrag_beslut b JOIN users u ON u.id=b.beslutad_av
      WHERE b.company_id=$1 AND (b.contract_id=ANY($2::uuid[]) OR (b.kalla_typ='avslut' AND b.kalla_id=$3))
      ORDER BY b.beslutad_nar,b.id`, [companyId, contractIds, projectId],
  );
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const refIdn = (b: Lagrad): string[] => Array.isArray(b.underlag.kallor) ? b.underlag.kallor.flatMap((k: unknown) => {
    if (typeof k !== 'object' || k === null) return [];
    const ref = k as { typ?: unknown; id?: unknown };
    return ref.typ === 'referens' && typeof ref.id === 'string' && uuid.test(ref.id) ? [ref.id.toLowerCase()] : [];
  }) : [];
  const idn = [...new Set(r.rows.flatMap(refIdn))];
  const refs = await client.query<Beslutsrad['referenser'][number]>(
    `SELECT id AS referens_id, sort, extern_id, extern_kalla, titel_vid_lankning AS titel,
            status, senast_verifierad::text, handelse_datum::text
      FROM uppdrag_referens WHERE company_id=$1 AND id=ANY($2::uuid[])`, [companyId, idn],
  );
  const perRef = new Map(refs.rows.map((ref) => [ref.referens_id, ref]));
  return r.rows.map((b) => ({ id: b.id, approval_id: b.approval_id, contract_id: b.contract_id,
    atgard: b.atgard, utfall: b.utfall, alternativ: b.alternativ, skal: b.skal,
    kalla: { typ: b.kalla_typ, id: b.kalla_id }, underlag: b.underlag, handling: b.handling,
    referenser: refIdn(b).flatMap((id) => { const ref = perRef.get(id); return ref ? [ref] : []; }),
    beslutad_av: b.beslutad_av, beslutad_av_namn: b.beslutad_av_namn,
    beslutad_nar: b.beslutad_nar.toISOString(), forslag_hash: b.forslag_hash,
    utkast: b.utkast ?? null, utkast_markor: b.utkast_markor ?? null,
  }));
}
