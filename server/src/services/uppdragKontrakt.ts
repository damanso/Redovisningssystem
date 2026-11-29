// Uppdragsytan S10.6, våg 5 (PRD FR-6/FR-38, 1E Del 4/5): kontraktsytan LÄSES.
//
// Avtalets livscykel låg utspridd i fyra frågor som ingen kunde ställa på en
// gång: var ligger dokumentet, vad gäller nu, vilka tillägg har gjorts och
// varför, och vad ingår egentligen? Delarna fanns — `contracts`,
// `contract_parts` med sina versioner, `uppdrag_referens`, `uppdrag_scopelinje`
// — men ingen läsväg satte ihop dem, och därför fanns avtalet som helhet bara i
// den DOCX ingen läser förrän det är för sent.
//
// Tre meningar bär filen:
//
//   * **Ytan är VÄGEN till dokumentet och REGISTRET över läget — aldrig en
//     kopia av innehållet** (FR-38, NFR-12). Svaret bär `source_file_id` och
//     Drive-referensernas `extern_id`, och ingenting mer om handlingen. Behöver
//     anroparen själva texten finns `get_document` sedan K-serien; den vägen
//     byggs inte om här, och `includeContent` anropas aldrig härifrån. En
//     fjärde datamängd uppstår alltså inte: varje fält nedan står redan i en
//     tabell som någon annan story äger.
//   * **Ingenting räknas om.** Avtalet och dess delar kommer ur `listContracts`
//     — samma takberäkning som varningen, spärren och Planen läser. Den
//     GÄLLANDE versionen är `Delforbrukning.part_id` och ingen egen regel:
//     två svar på "vilken version gäller?" i samma hus är ett fel, inte en nyans.
//   * **Ett tillägg är en version utöver den första.** Delen är koden, raderna
//     är dess versioner (`contracts.ts` huvud). Den tidigaste `valid_from` är
//     avtalet som det skrevs; varje rad efter den är ett tillägg, och den bär
//     sitt eget `change_reason` — skälet 0068:s trigger kräver. Utan orsaken
//     vore tilläggslistan en lista över att något ändrades, aldrig varför.
//
// Inga externa anrop (ADR-4/NFR-6): filen läser bara redan lagrad data.
import type { PoolClient } from 'pg';
import { listContracts, type Delforbrukning, type Kontrakttillstand, type Takversion } from './contracts.js';
import { NotFoundError } from '../lib/errors.js';
import { listaReferenser, type Referensstatus } from './uppdragReferens.js';
import { scopelinjelage, type Scopelinjelage, type Scopelinjesort } from '../lib/leveranskontrakt.js';
import { kontraktsluckor, mottagarpartlage, type Kontraktsparter, type Lucka, type Mottagarpartlage } from '../lib/kontraktsluckor.js';
import { lasLeverabelregister, lasRegistertomhet, type Leverabelrad } from './uppdragRegister.js';
import { KALLA_REDOVISNING, cachevarde, last, olast, type Lasvarde } from '../lib/lasvarde.js';
import { lasBedomningsrytm, type Avtalsrytm } from './uppdragBedomning.js';
import type { Registertomhet } from '../lib/registertomhet.js';
import {
  UTKASTFRAGOR_NYCKEL, klausulvagar, kontraktsversioner, tolkaUtkastfragor,
  type Klausulvag, type Kontraktsversion, type Utkastfragor, type Versionsrad,
} from '../lib/kontraktsdokument.js';

export interface LastaKontraktsparter extends Kontraktsparter {
  lage: Mottagarpartlage['lage'];
}

/** Enda läsningen som avgör om kontraktets parter är inlästa (FR-27). */
export async function lasKontraktsparter(
  client: PoolClient, companyId: string, contractId: string,
): Promise<LastaKontraktsparter> {
  const res = await client.query<Kontraktsparter & { inlast: boolean }>(
    `SELECT c.godkannare, c.godkannare_eskalering, c.godkannandeform, c.godkannare_kalla AS kalla,
            EXISTS (SELECT 1 FROM uppdrag_leverabel l
              WHERE l.contract_id = c.id AND l.company_id = c.company_id) AS inlast
       FROM contracts c WHERE c.id = $1 AND c.company_id = $2`,
    [contractId, companyId],
  );
  const rad = res.rows[0];
  if (!rad) throw new NotFoundError('contract');
  const { inlast, ...parter } = rad;
  return { ...parter, lage: mottagarpartlage(parter, inlast).lage };
}

export interface LasKontraktsytaInput {
  contract_id: string;
}

/**
 * En pekare ut till handlingen i sitt källsystem — id:t, aldrig innehållet och
 * aldrig en url (S7.1:s regel: ett id överlever att filen döps om, en länk gör
 * det inte). `titel_vid_lankning` är titeln SOM DEN VAR när länken skapades, så
 * att en ände som bytts ut under fötterna på oss syns som `drift`.
 */
export interface Dokumentpekare {
  id: string;
  extern_id: string;
  extern_nyckel: string | null;
  extern_kalla: string | null;
  titel_vid_lankning: string | null;
  status: Referensstatus;
  senast_verifierad: string | null;
  handelse_datum: string | null;
}

/** Den version av en delkod som gäller — samma regel som taket använder. */
export interface Gallandedel {
  part_id: string;
  code: string;
  name: string;
  parent_code: string | null;
  valid_from: string | null;
  change_reason: string | null;
  cap_hours: number | null;
  cap_amount_ore: number | null;
  /** 'bekraftat' = taket får varna och spärra. 'vet_ej' = NULL eller oläst. */
  cap_status: 'bekraftat' | 'vet_ej';
  cap_derived: boolean;
  active: boolean;
}

/** En version utöver den första av samma kod: ett tillägg, med sitt skäl. */
export interface Tillaggsversion {
  version_id: string;
  code: string;
  /** Delens namn i den GÄLLANDE versionen: koden är identiteten, namnet är dagens. */
  name: string;
  valid_from: string;
  change_reason: string | null;
  cap_hours: number | null;
  cap_amount_ore: number | null;
  cap_confirmed: boolean;
  /** Är det den version som gäller i dag? Ett framtida tillägg är skrivet men gäller inte än. */
  gallande: boolean;
}

/** Avtalets egna ord om vad som ingår. Aldrig påhittade här (0068:190). */
export interface Scopelinjerad {
  sort: Scopelinjesort;
  text: string;
  klausul: string | null;
  ordning: number;
}

export interface Kontraktsyta {
  parter: LastaKontraktsparter;
  luckor: Lucka[];
  contract: {
    id: string;
    name: string;
    project_id: string;
    project_name: string;
    customer_id: string | null;
    customer_name: string | null;
    kontrakt_tillstand: Kontrakttillstand;
    signed_date: string | null;
  };
  /**
   * Vägen till handlingen. `source_file_id` är husets egen fil (om avtalet bär
   * en), `referenser` är Drive-pekarna. Inget fält bär dokumentets innehåll.
   */
  dokument: {
    source_file_id: string | null;
    referenser: Dokumentpekare[];
    utanfor_sparr: string[];
  };
  gallande: Gallandedel[];
  tillagg: Tillaggsversion[];
  scopelinje: Scopelinjerad[];
  /** Utkast eller gällande, och det som saknas — ur `scopelinjelage`, aldrig ur vyn (Story 2.6). */
  scopelinje_lage: Scopelinjelage;
  /** Story 6.3: varför registret är tomt, eller null när det har rader. Samma läsning som Läget. */
  registertomhet: Registertomhet | null;
  /** Story 6.4: leveranskartan, registrets rader utan läsvärdets fyra fält (FR-38, FR-6). */
  leveranskarta: Leverabelrad[];
  /** En väg per leverabel, i registrets ordning, till klausulen i den gällande versionens dokument. */
  klausuler: Klausulvag[];
  /** Rytmen och mottagarkretsen ur kontraktets del 4, med läget för läsdagen (FR-14). */
  rytm: Avtalsrytm;
  /** Utkastets frågerubriker och dokument ur cachen; null när cachen saknas eller inte bär. */
  utkast: Utkastfragor | null;
  /** Kontraktsversionerna, äldst först. Den senast länkade gäller, aldrig efter läget (FR-36). */
  versioner: Kontraktsversion[];
  /**
   * Story 6.1: samma värden som `Lasvarde`, additivt. De befintliga nycklarna
   * står kvar för Hermes läsare; ett svar tappar aldrig ett fält.
   */
  varden: Kontraktsvarden;
}

/** Story 6.1, FR-35: kontraktsytans värden som `Lasvarde`, en sluten lista. */
export interface Kontraktsvarden {
  kontrakt: Lasvarde<Kontraktsyta['contract']>;
  parter: Lasvarde<LastaKontraktsparter>;
  luckor: Lasvarde<Lucka[]>;
  dokument: Lasvarde<{ source_file_id: string | null; utanfor_sparr: string[] }>;
  /** En per pekare i `dokument.referenser`, i samma ordning. */
  dokumentpekare: Lasvarde<Dokumentpekare>[];
  gallande: Lasvarde<Gallandedel[]>;
  tillagg: Lasvarde<Tillaggsversion[]>;
  scopelinje: Lasvarde<{ rader: Scopelinjerad[]; lage: Scopelinjelage }>;
  /** Story 6.4: leveranskartan med klausulvägarna och registrets tomhet. */
  leveranskarta: Lasvarde<{ rader: Leverabelrad[]; klausuler: Klausulvag[]; tomhet: Registertomhet | null }>;
  rytm: Lasvarde<Avtalsrytm>;
  /** Cachens eget värde med cacheradens lästid, aldrig sidans. */
  utkast: Lasvarde<Utkastfragor>;
  /** Varje versions egen verifiering står i raden, som för dokumentpekarna. */
  versioner: Lasvarde<Kontraktsversion[]>;
}

/** Story 6.4: kontraktsdokumentets versioner och utkastets frågor för ett avtal. */
export interface Kontraktsdokument {
  versioner: Kontraktsversion[];
  utkast: Lasvarde<Utkastfragor>;
}

/**
 * Kontraktsdokumentet för flera avtal i två frågor (FR-38, FR-36). Kontraktet,
 * Leveranserna och Läget läser klausulvägen härifrån, så att de tre ytorna
 * aldrig ger olika länkar (FR-23).
 *
 * Versionerna väljs av den rena `kontraktsversioner`, och utkastets frågor
 * tolkas av den rena `tolkaUtkastfragor` med cacheradens egen lästid. Källan
 * heter leveranskontraktet, eftersom rubrikerna lästes ur det. Kartan har en
 * nyckel per id i `contractIds`: ett avtal utan rader, eller i ett annat bolag,
 * får inga versioner och ett oläst utkast, aldrig ett annat bolags rader.
 *
 * Avtalets alla Drive-referenser läses, inte bara nyckelrymden: spärren gäller
 * filen, så en spärrdom på en annan referens till samma id stänger både
 * versionens och utkastets länk. Urvalet av versioner gör den rena regeln.
 */
export async function lasKontraktsdokument(
  client: PoolClient, companyId: string, contractIds: readonly string[],
): Promise<Map<string, Kontraktsdokument>> {
  const karta = new Map<string, Kontraktsdokument>();
  if (contractIds.length === 0) return karta;
  const referenser = await client.query<Versionsrad & { contract_id: string }>(
    `SELECT id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, titel_vid_lankning, revision, status,
            senast_verifierad::text, handelse_datum::text, created_at::text
       FROM uppdrag_referens
      WHERE company_id = $1 AND contract_id = ANY($2::uuid[]) AND sort = 'drive'`,
    [companyId, contractIds],
  );
  const cache = await client.query<{ contract_id: string; varde: unknown; kalla: string | null; last_nar: Date }>(
    `SELECT contract_id, varde, kalla, last_nar FROM uppdrag_svepvarde
      WHERE company_id = $1 AND contract_id = ANY($2::uuid[]) AND nyckel = $3`,
    [companyId, contractIds, UTKASTFRAGOR_NYCKEL],
  );
  for (const id of contractIds) {
    // Databasen ger uuid med gemener; indatat normaliseras inte (som `lasRegistertomhet`).
    const avtal = id.toLowerCase();
    const rad = cache.rows.find((r) => r.contract_id === avtal);
    const egna = referenser.rows.filter((r) => r.contract_id === avtal);
    karta.set(id, {
      versioner: kontraktsversioner(egna),
      utkast: cachevarde(rad && { ...rad, kalla: 'leveranskontraktet' }, (v) => tolkaUtkastfragor(v, egna),
        'leveranskontraktet'),
    });
  }
  return karta;
}

/**
 * Drive-pekarens värde (Story 6.1, FR-35, FR-36). REN funktion.
 *
 * Pekaren är läst ur Drive först när svepet verifierat den. En pekare som
 * aldrig verifierats, eller som väntar på verifiering, är oläst — aldrig
 * nyverifierad (kriterium 6) — och bär den senaste verifieringens tid när
 * en sådan finns.
 */
export function pekarvarde(p: Dokumentpekare): Lasvarde<Dokumentpekare> {
  if (p.senast_verifierad === null) return olast('drive', null);
  const lastNar = new Date(p.senast_verifierad).toISOString();
  return p.status === 'overifierad' ? olast('drive', lastNar) : last(p, 'drive', lastNar);
}

/** Versionerna i tidsordning. Den första raden ÄR avtalet som det skrevs. */
function versionerITid(del: Delforbrukning): Takversion[] {
  return [...del.versions].sort((a, b) => a.valid_from.localeCompare(b.valid_from));
}

/**
 * Kontraktsytan för ETT avtal: var dokumentet är, vad som gäller, vilka tillägg
 * som gjorts och varför, och vad som ingår.
 *
 * Ett avtal som inte finns — eller tillhör ett grannbolag — ger 404 och inte en
 * tom yta: `listContracts` filtrerar på `company_id`, och en tom lista här
 * betyder alltså "inte ditt avtal", inte "avtalet är tomt". Samma mönster som
 * `getContractUsage`.
 */
export async function lasKontraktsyta(
  client: PoolClient, companyId: string, input: LasKontraktsytaInput,
): Promise<Kontraktsyta> {
  const rader = (await listContracts(client, companyId, { contract_id: input.contract_id })) as unknown as {
    id: string; name: string; project_id: string; project_name: string;
    customer_id: string | null; customer_name: string | null;
    kontrakt_tillstand: Kontrakttillstand; signed_date: string | null;
    source_file_id: string | null; parts: Delforbrukning[];
  }[];
  const avtal = rader[0];
  if (!avtal) throw new NotFoundError('contract');

  // Bara `drive`-referenserna: kalenderposter och mejl pekar på underlag för
  // signaler (S5.1), inte på avtalshandlingen. En yta som blandar ihop dem
  // svarar på en annan fråga än den som ställdes.
  const drive = (await listaReferenser(client, companyId, input.contract_id)).filter((r) => r.sort === 'drive');
  const referenser = drive.filter((r) => r.status !== 'utanfor_sparr')
    .map((r): Dokumentpekare => ({
      id: r.id,
      extern_id: r.extern_id,
      extern_nyckel: r.extern_nyckel,
      extern_kalla: r.extern_kalla,
      titel_vid_lankning: r.titel_vid_lankning,
      status: r.status,
      senast_verifierad: r.senast_verifierad,
      handelse_datum: r.handelse_datum,
    }));

  const gallande: Gallandedel[] = [];
  const tillagg: Tillaggsversion[] = [];
  for (const del of avtal.parts) {
    const versioner = versionerITid(del);
    const nu = versioner.find((v) => v.id === del.part_id);
    gallande.push({
      part_id: del.part_id,
      code: del.code,
      name: del.name,
      parent_code: del.parent_code,
      valid_from: nu?.valid_from ?? null,
      change_reason: nu?.change_reason ?? null,
      cap_hours: del.cap_hours,
      cap_amount_ore: del.cap_amount_ore,
      cap_status: del.cap_status,
      cap_derived: del.cap_derived,
      active: del.active,
    });
    // Version 1 är avtalet som det skrevs — den ändrar ingenting och är inget
    // tillägg. Allt efter den är det, inklusive en version med senare
    // `valid_from` än i dag: den är SKRIVEN men gäller inte än, och det säger
    // `gallande: false` i stället för att raden tigs ihjäl.
    for (const v of versioner.slice(1)) {
      tillagg.push({
        version_id: v.id,
        code: del.code,
        name: del.name,
        valid_from: v.valid_from,
        change_reason: v.change_reason,
        cap_hours: v.cap_hours,
        cap_amount_ore: v.cap_amount_ore,
        cap_confirmed: v.cap_confirmed,
        gallande: v.id === del.part_id,
      });
    }
  }
  tillagg.sort((a, b) => a.valid_from.localeCompare(b.valid_from) || a.code.localeCompare(b.code));

  const linjer = await client.query<Scopelinjerad>(
    `SELECT sort, text, klausul, ordning FROM uppdrag_scopelinje
      WHERE company_id = $1 AND contract_id = $2
      ORDER BY ordning, text`,
    [companyId, input.contract_id],
  );

  // Story 6.1: en lästid per anrop för det som lästes ur redovisningen; Drive-
  // pekarna bär svepets verifiering, aldrig sidans tid. Rytmens läsdag är
  // samma tids UTC-dag (Story 6.4).
  const lastNar = new Date().toISOString();
  const parter = await lasKontraktsparter(client, companyId, input.contract_id);
  const register = await lasLeverabelregister(client, companyId, input);
  const luckor = register.length === 0 ? [] : kontraktsluckor({ leverabler: register, mottagarpart: parter.godkannare });
  // Story 6.4: leveranskartan, rytmen, utkastet och versionerna, genom samma
  // läsvägar som Läget, Bedömning och Leveranserna. Ingen egen regel här.
  const registertomhet = (await lasRegistertomhet(client, companyId, [avtal.id])).get(avtal.id) ?? null;
  const leveranskarta: Leverabelrad[] = register.map(({ varde: _v, kalla: _k, last_nar: _l, lage: _g, ...rad }) => rad);
  const rytm = await lasBedomningsrytm(client, companyId, avtal.id, lastNar.slice(0, 10));
  const kontraktsdokument = (await lasKontraktsdokument(client, companyId, [avtal.id])).get(avtal.id)!;
  const versioner = kontraktsdokument.versioner;
  const klausuler = klausulvagar(register, versioner);
  const contract: Kontraktsyta['contract'] = {
    id: avtal.id,
    name: avtal.name,
    project_id: avtal.project_id,
    project_name: avtal.project_name,
    customer_id: avtal.customer_id,
    customer_name: avtal.customer_name,
    kontrakt_tillstand: avtal.kontrakt_tillstand,
    signed_date: avtal.signed_date,
  };
  const utanforSparr = drive.filter((r) => r.status === 'utanfor_sparr').map((r) => r.id);
  const scopelinjeLage = scopelinjelage(avtal.kontrakt_tillstand, linjer.rows);
  return {
    parter,
    luckor,
    contract,
    dokument: { source_file_id: avtal.source_file_id, referenser, utanfor_sparr: utanforSparr },
    gallande,
    tillagg,
    scopelinje: linjer.rows,
    scopelinje_lage: scopelinjeLage,
    registertomhet,
    leveranskarta,
    klausuler,
    rytm,
    utkast: kontraktsdokument.utkast.varde,
    versioner,
    varden: {
      kontrakt: last(contract, KALLA_REDOVISNING, lastNar),
      parter: last(parter, KALLA_REDOVISNING, lastNar),
      luckor: last(luckor, KALLA_REDOVISNING, lastNar),
      dokument: last({ source_file_id: avtal.source_file_id, utanfor_sparr: utanforSparr }, KALLA_REDOVISNING, lastNar),
      dokumentpekare: referenser.map(pekarvarde),
      gallande: last(gallande, KALLA_REDOVISNING, lastNar),
      tillagg: last(tillagg, KALLA_REDOVISNING, lastNar),
      scopelinje: last({ rader: linjer.rows, lage: scopelinjeLage }, KALLA_REDOVISNING, lastNar),
      leveranskarta: last({ rader: leveranskarta, klausuler, tomhet: registertomhet }, KALLA_REDOVISNING, lastNar),
      rytm: last(rytm, KALLA_REDOVISNING, lastNar),
      utkast: kontraktsdokument.utkast,
      versioner: last(versioner, KALLA_REDOVISNING, lastNar),
    },
  };
}
