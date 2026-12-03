// Uppdragsytan S10.10 (överlämning #302, beslut #189): DOKUMENTFÖRTECKNINGEN.
//
// Davids ord 28/9: senaste versionen av varje underlag ska vara direkt
// tillgänglig ur projektytan, och all dokumentation som inte är raderad ska gå
// att se — utan att leta i Drive (FR-43).
//
// Fyra meningar bär filen:
//
//   * **Hermes pushar in, appen ringer aldrig ut** (1E ADR-4). Filen har ingen
//     Drive-klient och inget utgående anrop: förteckningen kommer in som
//     validerad indata genom `skriv_dokumentforteckning`, precis som svepets
//     observationer. Schemat bor här och inte i registret (prejudikat
//     `SvepIndataSchema`) — det är samma strikta form som funktionen parsar, och
//     två kopior av den hinner divergera.
//   * **Förteckningen ERSÄTTS, den växer inte.** `uppdrag_dokument` är CACHE
//     (0076): en push är hela projektets sanning, raderna som kom upsertas och
//     projektets övriga rader tas bort i SAMMA transaktion. Det är så "inte
//     raderad" hålls sann — en tabell som bara kunde växa hade visat
//     papperskorgen som om den var Drive. Samma indata två gånger ger samma
//     rader och `borttagna: 0`.
//   * **Grupperingen görs HÄR, aldrig i vyn** (FR-23). `familjenyckel` och
//     `grupperaDokument` är rena funktioner som `las_dokumentforteckning`
//     bygger sitt svar med, så vyn, REST och MCP ser exakt samma familjer i
//     exakt samma ordning. Kunde sidan gruppera på egen hand hade den kunnat
//     visa något åtgärden inte svarar — och då vet ingen vilken av dem som har
//     rätt.
//   * **Allt annat hör till namnet.** Familjeregeln plockar bort led som BARA
//     betyder "vilken version av samma sak" (version, status, kopia,
//     löpnummer) och bara när de står som egna led. Ett datumled är
//     handlingens datum och stannar i nyckeln, utom när det står omedelbart
//     efter ett versionsled: då är det versionens datum och faller med det
//     (FR-43, Story 9.1). Regeln gissar aldrig att två dokument är samma sak
//     för att namnen liknar varandra: `…-FRYST-v3-importform-2026-09-07.md` och
//     `…-FRYST-v3-2026-09-07.md` är TVÅ familjer, för `importform` är ett ord i
//     namnet och inget annat, och `Protokoll-2026-09-03` och
//     `Protokoll-2026-09-17` är två protokoll, inte två versioner av ett.
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { BadRequestError, NotFoundError } from '../lib/errors.js';
import { IsoDateTimeSchema, UuidSchema, safeText } from '../lib/validation.js';

/** Källsystemet raden lästes ur. Sluten uppräkning, som 0076:s CHECK. */
export const DOKUMENTKALLOR = ['drive', 'valv'] as const;
export type Dokumentkalla = (typeof DOKUMENTKALLOR)[number];

/**
 * Mappvägen. Roten är `''` och inte NULL: en mapp är alltid en sträng, och två
 * sätt att säga "roten" hade blivit två grupper i vyn.
 */
const SokvagSchema = z.union([z.literal(''), safeText(1000)]);

const DokumentradSchema = z.object({
  kalla: z.enum(DOKUMENTKALLOR),
  extern_id: safeText(300),
  namn: safeText(500),
  mime: safeText(200).optional(),
  /**
   * Källsystemets ändringstidpunkt. Saknas den sorteras raden SIST inom samma
   * versionsnummer: versionen går före datumet (`nyastForst`), så en högre
   * version utan datum är ändå senaste versionen.
   */
  andrad: IsoDateTimeSchema.optional(),
  lank: safeText(2000),
  sokvag: SokvagSchema.optional(),
  storlek: z.number().int().nonnegative().safe().optional(),
}).strict();

/**
 * Högsta antalet rader i en push — en driftgräns, inget tak i löftet (FR-43).
 * Insamlaren (`dokumentforteckning.py`) använder samma värde, som står i
 * `docs/MCP_ACTIONS.md`; passerar ett projekt gränsen höjer Hermes den på
 * båda sidor i samma bygge.
 */
export const DOKUMENTGRANS = 10_000;

/**
 * Kroppsgränsen i byte för åtgärdsrutten `skriv_dokumentforteckning`: 1 KiB
 * per rad i snitt plus samma kuvertmarginal som attach_document
 * (`DOCUMENT_JSON_ENVELOPE_MARGIN_BYTES`). En verklig rad ur Drive är omkring
 * 390 byte, så en push vid gränsen ryms inte i den globala gränsen på 1 MB och
 * hade fällts med 413 innan schemat läst den. Parsern i
 * http/routes/actions.ts importerar värdet (AD-10).
 */
export const DOKUMENTFORTECKNING_KROPP_BYTES = DOKUMENTGRANS * 1024 + 16 * 1024;

/**
 * Varför ett projekt saknar förteckning, när Hermes vet det. Sluten
 * uppräkning, som CHECK `uppdrag_dokumentrot_orsak_ck` i 0105.
 */
export const DOKUMENTORSAKER = ['manifest_saknas'] as const;
export type Dokumentorsak = (typeof DOKUMENTORSAKER)[number];

/**
 * Schemat med gränsen `grans`. Fabriken finns så att gränsen går att pröva vid
 * ett annat värde än driftens; registret och skrivvägen använder
 * `DOKUMENTGRANS`.
 *
 * Två former, exakt en av dem: `rot` och `dokument` utan `orsak` (en vanlig
 * push), eller `orsak` utan `rot` och `dokument` (uppdraget saknar manifest i
 * valvet, Story 9.2). Ett objekt med `superRefine` och inte en `z.union`: MCP
 * kräver `type: "object"` överst (prejudikat `confirm_crm_value`).
 */
export function forteckningsschema(grans: number) {
  return z.object({
    project_id: UuidSchema,
    rot: z.object({ namn: safeText(300), lank: safeText(2000) }).strict().optional(),
    dokument: z.array(DokumentradSchema).max(grans).optional(),
    orsak: z.enum(DOKUMENTORSAKER).optional(),
  }).strict().superRefine((v, ctx) => {
    const fel = (falt: 'rot' | 'dokument', message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [falt], message });
    if (v.orsak === undefined) {
      if (v.rot === undefined) fel('rot', 'rot krävs utan orsak');
      if (v.dokument === undefined) fel('dokument', 'dokument krävs utan orsak');
    } else {
      if (v.rot !== undefined) fel('rot', 'orsak och rot går inte att skicka tillsammans');
      if (v.dokument !== undefined) fel('dokument', 'orsak och dokument går inte att skicka tillsammans');
    }
  });
}

/**
 * Hela projektets förteckning i ett anrop. Taket är en driftgräns
 * (`DOKUMENTGRANS`) som höjs på båda sidor, och det är ändligt: en push är
 * HELA sanningen, så ett tak som klipper hade tystat bort dokument i stället
 * för att fälla anropet. Zods `.max` fäller, den klipper aldrig.
 */
export const DokumentforteckningSchema = forteckningsschema(DOKUMENTGRANS);

export type DokumentforteckningIndata = z.input<typeof DokumentforteckningSchema>;

// ---------------------------------------------------------------------------
// Familjeregeln — rena funktioner, enhetsprovade (storyns punkt 4)
// ---------------------------------------------------------------------------

/**
 * Ett led avgränsas av mellanslag, `-`, `_`, `.` eller parentes. Gränsen står i
 * mönstret och inte i en tokenisering: datumet `2026-09-07` innehåller själv två
 * bindestreck, och en uppdelning på avgränsare hade gjort det till tre led som
 * ingen regel känner igen.
 */
const GRANS_FORE = '(^|[\\s\\-_.()])';
const GRANS_EFTER = '(?=$|[\\s\\-_.()])';

/** Versionsledets former. Samma lista som versionsnumret läses ur. */
const VERSIONSLED = '(?:v|ver\\.?\\s*|version\\s+|rev\\.?\\s*)';

/**
 * Versionsledets siffror — aldrig början på ett datumled (`\d{4}-\d{2}-\d{2}`
 * eller `\d{8}`) följt av ledgränsen. `rev`, `ver` och `version` tar blanksteg
 * före siffrorna, och utan undantaget hade "Rapport rev 2026-09-07" tappat
 * "rev 2026" ur nyckeln och fått versionsnumret 2026 (Story 9.1). Samma
 * konstant läser nyckeln och versionsnumret, så de kan aldrig se olika
 * versionsled i samma namn.
 */
const VERSIONSSIFFROR = '(?!(?:\\d{4}-\\d{2}-\\d{2}|\\d{8})(?:$|[\\s\\-_.()]))\\d+';

/**
 * Versionsledet med ett datumled OMEDELBART efter, bara avgränsare emellan:
 * versionens datum, som faller med versionsledet (FR-43). Ett statusord eller
 * ett löpnummer emellan gör att datumet är handlingens och stannar.
 */
const VERSIONSLED_MED_DATUM = new RegExp(
  `${GRANS_FORE}${VERSIONSLED}${VERSIONSSIFFROR}[\\s\\-_.()]+(?:\\d{4}-\\d{2}-\\d{2}|\\d{8})${GRANS_EFTER}`,
  'g',
);

/**
 * Löpnummer i parentes — men aldrig exakt åtta siffror, för "(20260907)" är ett
 * datum och stannar i nyckeln (Story 9.1).
 */
const LOPNUMMER = /\((?!\s*\d{8}\s*\))\s*\d+\s*\)/g;

/**
 * Leden som BARA säger vilken version av samma sak raden är. Varje mönster körs
 * i ett svep. Inget datum står här: ett datumled faller bara med sitt
 * versionsled (`VERSIONSLED_MED_DATUM`).
 */
const LED_BORT: readonly RegExp[] = [
  `${VERSIONSLED}${VERSIONSSIFFROR}`,
  '(?:utkast|draft|final|slutlig|fryst|signerat|signerad|signed)',
].map((m) => new RegExp(GRANS_FORE + m + GRANS_EFTER, 'g'));

/**
 * Filändelsen: en punkt och högst åtta tecken sist i namnet — men aldrig en
 * punkt följd av exakt åtta siffror, för "Protokoll.20260903" utan ändelse
 * (Googles egna dokument i Drive) slutar på ett datum (Story 9.1).
 */
const ANDELSE = /\.(?!\d{8}$)[a-z0-9]{1,8}$/;

/** Allt som skiljer led blir ETT mellanslag, sist av allt. */
const SKILJETECKEN = /[\s\-_.()]+/g;

/**
 * Familjens nyckel ur ett filnamn.
 *
 * Gemener, ändelsen bort, och sedan bort med kopie-, löpnummer-, versions- och
 * statusleden — men BARA när de står som egna led. Ett datumled är handlingens
 * datum och stannar: `Protokoll-2026-09-03` och `Protokoll-2026-09-17` är två
 * protokoll. Bara ett datumled omedelbart efter ett versionsled faller, för då
 * är det versionens datum (FR-43). Varje led prövas EN gång, på namnet som det
 * står: en borttagning ger aldrig ett annat led en ny granne att prövas mot.
 * Allt annat hör till namnet: en regel som plockade bort `v3` var som helst i
 * strängen hade slagit samman `arkivering` och `arkiering` lika glatt som två
 * versioner av samma underlag.
 *
 * Skulle regeln äta upp hela namnet (`v2.pdf`) faller den tillbaka på namnet
 * utan ändelse. En tom nyckel hade samlat varje sådant dokument i EN familj —
 * och en familj som inte finns är värre än ingen gruppering alls.
 */
export function familjenyckel(namn: string): string {
  const gemener = namn.trim().toLowerCase();
  let s = gemener.replace(ANDELSE, '');
  // Kopieprefixen, också staplade ("Kopia av Kopia av …").
  for (let fore = ''; s !== fore;) {
    fore = s;
    s = s.replace(/^(?:kopia av|copy of)\s+/, '');
  }
  // Härifrån är varje steg ETT svep. `g` och lookaheaden i ledgränsen tar redan
  // led som står i rad, så ett varv till hade bara kunnat pröva ett led mot en
  // granne som en borttagning gav det: «v1 v2 2026-09-03 2026-09-17» hade tappat
  // 2026-09-17, som aldrig stod direkt efter ett versionsled.
  //
  // Versionsledet med sitt datum FÖRE alla andra borttagningar: annars har
  // versionsledet redan fallit när datumet prövas, och då syns det inte att
  // datumet stod direkt efter det.
  s = s.replace(VERSIONSLED_MED_DATUM, '$1');
  // Löpnummer i parentes. Parentesen ÄR avgränsningen, så ledgränsen behövs inte
  // — och utan det här steget hade "X (1)" fått en naken 1 kvar i nyckeln.
  s = s.replace(LOPNUMMER, ' ');
  // Ersättningen behåller ledgränsen ($1).
  for (const regel of LED_BORT) s = s.replace(regel, '$1');
  const nyckel = s.replace(SKILJETECKEN, ' ').trim();
  if (nyckel !== '') return nyckel;
  const utanAndelse = gemener.replace(ANDELSE, '').replace(SKILJETECKEN, ' ').trim();
  return utanAndelse !== '' ? utanAndelse : gemener;
}

/** Versionsnumret ur namnet — det HÖGSTA, eller 0 när namnet inte bär något. */
function versionsnummer(namn: string): number {
  const regel = new RegExp(`${GRANS_FORE}${VERSIONSLED}(${VERSIONSSIFFROR})${GRANS_EFTER}`, 'g');
  let hogst = 0;
  // Grupp 1 är ledgränsen, grupp 2 är siffrorna.
  for (const m of namn.toLowerCase().matchAll(regel)) hogst = Math.max(hogst, Number(m[2] ?? 0));
  return hogst;
}

export interface Dokumentrad {
  id: string;
  kalla: Dokumentkalla;
  extern_id: string;
  namn: string;
  mime: string | null;
  /** ISO 8601, eller null när källan inte angav någon ändringstidpunkt. */
  andrad: string | null;
  lank: string;
  sokvag: string;
  storlek: number | null;
}

export interface Dokumentfamilj {
  nyckel: string;
  senaste: Dokumentrad;
  tidigare: Dokumentrad[];
}

export interface Dokumentmapp {
  sokvag: string;
  familjer: Dokumentfamilj[];
}

export interface Dokumentgruppering {
  mappar: Dokumentmapp[];
  valv: Dokumentfamilj[];
}

/**
 * `andrad` som tal, eller null. I datumjämförelsen sorteras NULL sist — aldrig
 * som nyast. Inom en familj går versionsnumret före datumet (`nyastForst`).
 */
const tidtal = (r: Dokumentrad): number | null => {
  if (r.andrad === null) return null;
  const t = Date.parse(r.andrad);
  return Number.isNaN(t) ? null : t;
};

/**
 * Senaste först inom en familj: högst versionsnummer, sedan störst `andrad`
 * (saknad sist), sedan namnet. Senaste versionen betyder högsta versionsledet,
 * inte senast ändrade filen (FR-43): en v1 som någon redigerat efter v3 är
 * fortfarande v1. En rad utan versionsled har numret 0 och står därför under
 * varje rad med versionsled; sinsemellan ordnas sådana rader på datumet. Sista
 * steget är inte kosmetik — utan det kan två rader byta plats mellan två
 * omladdningar utan att något ändrats, och då står "senaste versionen" och
 * pekar på olika filer beroende på dagen.
 */
function nyastForst(a: Dokumentrad, b: Dokumentrad): number {
  const va = versionsnummer(a.namn);
  const vb = versionsnummer(b.namn);
  if (va !== vb) return vb - va;
  const ta = tidtal(a);
  const tb = tidtal(b);
  if (ta !== tb) {
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  }
  return a.namn.localeCompare(b.namn, 'sv');
}

/** Familjerna inom en mapp: nyast först, med nyckeln som stabil sista utslag. */
function familjeordning(a: Dokumentfamilj, b: Dokumentfamilj): number {
  const ta = tidtal(a.senaste);
  const tb = tidtal(b.senaste);
  if (ta !== tb) {
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  }
  return a.nyckel.localeCompare(b.nyckel, 'sv');
}

/**
 * Avgränsaren i gruppnyckeln. Ett kontrolltecken som `safeText` aldrig släpper
 * igenom, alltså ett tecken som inte kan stå i en sökväg eller ett filnamn.
 */
const AVGRANSARE = String.fromCharCode(31);

/**
 * Gruppnyckeln: källa + mapp + familjenyckel. Alla tre bär identiteten.
 *
 * Utan avgränsaren hade mappen `a` med nyckeln `bc` och mappen `ab` med nyckeln
 * `c` blivit samma familj.
 */
const gruppnyckel = (r: Dokumentrad): string =>
  [r.kalla, r.sokvag, familjenyckel(r.namn)].join(AVGRANSARE);

/**
 * Raderna som familjer per mapp (Drive) och som en egen lista (valvet).
 *
 * Samma `kalla` + samma `sokvag` + samma nyckel = en familj. Sökvägen är med i
 * identiteten med flit: samma filnamn i två mappar är två dokument, inte två
 * versioner av ett — mappen är källsystemets egen indelning, och att slå ihop
 * över den hade dolt att underlaget finns på två ställen.
 *
 * Mapparna står i `sv`-bokstavsordning med roten först. Valvet får ingen
 * mappindelning: dess dokument visas i ett eget avsnitt, och sökvägen ingår
 * ändå i familjens identitet.
 */
export function grupperaDokument(rader: readonly Dokumentrad[]): Dokumentgruppering {
  const grupper = new Map<string, Dokumentrad[]>();
  for (const r of rader) {
    const nyckel = gruppnyckel(r);
    const fanns = grupper.get(nyckel);
    if (fanns) fanns.push(r);
    else grupper.set(nyckel, [r]);
  }

  const familjer: { kalla: Dokumentkalla; sokvag: string; familj: Dokumentfamilj }[] = [];
  for (const rad of grupper.values()) {
    const sorterade = [...rad].sort(nyastForst);
    const senaste = sorterade[0]!;
    familjer.push({
      kalla: senaste.kalla,
      sokvag: senaste.sokvag,
      familj: { nyckel: familjenyckel(senaste.namn), senaste, tidigare: sorterade.slice(1) },
    });
  }

  const drive = familjer.filter((f) => f.kalla === 'drive');
  const sokvagar = [...new Set(drive.map((f) => f.sokvag))].sort((a, b) =>
    // Roten först — det är mappen man står i, inte en mapp bland andra.
    a === '' ? -1 : b === '' ? 1 : a.localeCompare(b, 'sv'));
  const mappar = sokvagar.map((sokvag) => ({
    sokvag,
    familjer: drive.filter((f) => f.sokvag === sokvag).map((f) => f.familj).sort(familjeordning),
  }));
  const valv = familjer.filter((f) => f.kalla === 'valv').map((f) => f.familj).sort(familjeordning);
  return { mappar, valv };
}

// ---------------------------------------------------------------------------
// Skrivvägen (KRAV-2/KRAV-3)
// ---------------------------------------------------------------------------

/**
 * Projektet måste finnas i BOLAGET. Ett projekt i ett annat bolag har inga rader
 * här (RLS + den sammansatta FK:n) och ska svara "finns inte" — aldrig ett
 * databasfel, och aldrig en tyst tom förteckning. Samma uppslag som `kravAvtal`
 * i `uppdragAnteckning.ts`.
 */
async function kravProjekt(client: PoolClient, companyId: string, projectId: string): Promise<void> {
  const res = await client.query(
    'SELECT 1 FROM projects WHERE id = $1 AND company_id = $2',
    [projectId, companyId],
  );
  if (res.rows.length === 0) throw new NotFoundError('project');
}

/**
 * https:// och inget annat — samma kontroll som `attachTimeEntryLink` (0065).
 * Länken renderas som en `<a href>` i vyn, så en `javascript:`- eller
 * `data:`-adress hade gjort förteckningen till en angreppsyta och en
 * http-adress hade gjort underlaget avlyssningsbart. Kontrollen står här OCH
 * som CHECK i 0076: den ena gäller för tjänstelagret, den andra för allt annat.
 */
function kravLank(lank: string): void {
  if (!lank.startsWith('https://')) {
    throw new BadRequestError('invalid_link_url', 'länken måste börja med https://');
  }
}

/**
 * En push i taget per projekt. Under READ COMMITTED ser varje sats bara det
 * som redan committats, så två samtidiga pushar ser inte varandras rader: två
 * vanliga pushar hade lämnat unionen av sina dokument under en av rötterna, och
 * en manifestpush vars DELETE gått före en vanlig pushs commit hade lämnat
 * orsaken ihop med den pushens dokument, som sidan visar. Med låset väntar den
 * andra in den första och ersätter dess förteckning helt, så att det som står
 * kvar alltid är EN pushs sanning. Transaktionslåset släpps vid COMMIT eller
 * ROLLBACK; prefixet håller nyckeln skild från andra lås (samma form som
 * `setVatBoxAccounts`).
 *
 * Nyckeln byggs av databasens text för de två id:na, aldrig av anroparens:
 * Postgres läser `ABC…` och `abc…` som samma uuid, men som text är de två
 * nycklar, och två pushar till samma projekt hade då inte väntat in varandra.
 * `uuid::text` är alltid den kanoniska formen med gemener, så varje stavning
 * som satserna nedan läser som samma projekt tar samma lås.
 */
async function enPushITaget(client: PoolClient, companyId: string, projectId: string): Promise<void> {
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended(
       'uppdrag_dokumentforteckning:' || $1::uuid::text || ':' || $2::uuid::text, 0))`,
    [companyId, projectId],
  );
}

export interface Forteckningskvitto {
  project_id: string;
  antal: number;
  borttagna: number;
  last_nar: string;
}

/**
 * Ersätter projektets HELA dokumentförteckning i en transaktion.
 *
 * Raderna som kom upsertas på (company_id, project_id, kalla, extern_id) —
 * 0076:s `uppdrag_dokument_uk` — projektets övriga rader tas bort, och roten
 * upsertas. Ordningen är deterministisk (källa, sedan externt id) så att
 * skrivningen inte beror på anroparens ordning; `last_nar` är den enda kolumn
 * som ändras av en oförändrad push, och den säger NÄR förteckningen lästes, inte
 * vad den innehåller.
 *
 * `grans` är förvald till `DOKUMENTGRANS`; registret anropar utan den. Indatat
 * parsas före första SQL-satsen, så ett fällt anrop skriver ingenting.
 *
 * Funktionen är den enda skrivvägen till förteckningen, och den tar projektets
 * lås före första mutationen, för BÅDA grenarna (`enPushITaget`).
 */
export async function skrivDokumentforteckning(
  client: PoolClient, companyId: string, indata: unknown, grans = DOKUMENTGRANS,
): Promise<Forteckningskvitto> {
  const data = forteckningsschema(grans).parse(indata);
  await kravProjekt(client, companyId, data.project_id);
  await enPushITaget(client, companyId, data.project_id);
  if (data.orsak !== undefined) return skrivOrsak(client, companyId, data.project_id, data.orsak);

  // Schemats superRefine kräver rot och dokument när orsak saknas.
  const rot = data.rot!;
  kravLank(rot.lank);
  const rader = [...data.dokument!].sort((a, b) =>
    a.kalla === b.kalla ? a.extern_id.localeCompare(b.extern_id, 'sv') : a.kalla.localeCompare(b.kalla));
  const nycklar = new Set<string>();
  for (const r of rader) {
    kravLank(r.lank);
    const nyckel = [r.kalla, r.extern_id].join(AVGRANSARE);
    if (nycklar.has(nyckel)) {
      // Samma dokument två gånger i EN push: upserten hade tagit det sista och
      // svarat med ett `antal` som inte stämmer med raderna. En förteckning som
      // räknar fel om sig själv är värre än ett avvisat anrop.
      throw new BadRequestError(
        'dubblerat_dokument',
        `samma dokument två gånger i förteckningen (${r.kalla}: ${r.extern_id})`,
      );
    }
    nycklar.add(nyckel);
  }

  for (const r of rader) {
    await client.query(
      `INSERT INTO uppdrag_dokument
         (company_id, project_id, kalla, extern_id, namn, mime, andrad, lank, sokvag, storlek, last_nar)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
       ON CONFLICT ON CONSTRAINT uppdrag_dokument_uk
       DO UPDATE SET namn = EXCLUDED.namn, mime = EXCLUDED.mime, andrad = EXCLUDED.andrad,
                     lank = EXCLUDED.lank, sokvag = EXCLUDED.sokvag, storlek = EXCLUDED.storlek,
                     last_nar = now()`,
      [companyId, data.project_id, r.kalla, r.extern_id, r.namn, r.mime ?? null,
        r.andrad ?? null, r.lank, r.sokvag ?? '', r.storlek ?? null],
    );
  }

  // Det som INTE kom faller ur. Tom lista tömmer projektets förteckning — det är
  // det svaret källsystemet gav, och en tom mapp ska visas som tom.
  const borttagna = await client.query(
    `DELETE FROM uppdrag_dokument
      WHERE company_id = $1 AND project_id = $2
        AND (kalla, extern_id) NOT IN (SELECT * FROM unnest($3::text[], $4::text[]))`,
    [companyId, data.project_id, rader.map((r) => r.kalla), rader.map((r) => r.extern_id)],
  );

  // En vanlig push räknar om rotraden helt, också en orsak som stod där.
  const rotrad = await client.query<{ last_nar: Date }>(
    `INSERT INTO uppdrag_dokumentrot (company_id, project_id, namn, lank, orsak, last_nar)
     VALUES ($1, $2, $3, $4, NULL, now())
     ON CONFLICT (company_id, project_id)
     DO UPDATE SET namn = EXCLUDED.namn, lank = EXCLUDED.lank, orsak = NULL, last_nar = now()
     RETURNING last_nar`,
    [companyId, data.project_id, rot.namn, rot.lank],
  );

  return {
    project_id: data.project_id,
    antal: rader.length,
    borttagna: borttagna.rowCount ?? 0,
    last_nar: rotrad.rows[0]!.last_nar.toISOString(),
  };
}

/**
 * Manifestpushen: Hermes rapporterar att uppdraget saknar manifest i valvet
 * (Story 9.2, FR-43). Utan manifest finns ingen koppling till mappen, så
 * förteckningen ersätts med ingenting — ingen rad blir kvar som beständig — och
 * orsaken sparas i rotraden, som är CACHE och räknas om av nästa vanliga push.
 * Rotraden bär lästiden, så ytan visar orsaken med färskhet också när
 * tabellerna tömts före pushen.
 */
async function skrivOrsak(
  client: PoolClient, companyId: string, projectId: string, orsak: Dokumentorsak,
): Promise<Forteckningskvitto> {
  const borttagna = await client.query(
    'DELETE FROM uppdrag_dokument WHERE company_id = $1 AND project_id = $2',
    [companyId, projectId],
  );
  const rotrad = await client.query<{ last_nar: Date }>(
    `INSERT INTO uppdrag_dokumentrot (company_id, project_id, namn, lank, orsak, last_nar)
     VALUES ($1, $2, NULL, NULL, $3, now())
     ON CONFLICT (company_id, project_id)
     DO UPDATE SET namn = NULL, lank = NULL, orsak = EXCLUDED.orsak, last_nar = now()
     RETURNING last_nar`,
    [companyId, projectId, orsak],
  );
  return {
    project_id: projectId,
    antal: 0,
    borttagna: borttagna.rowCount ?? 0,
    last_nar: rotrad.rows[0]!.last_nar.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Läsvägen (KRAV-4)
// ---------------------------------------------------------------------------

export interface Dokumentrot {
  namn: string;
  lank: string;
}

export interface Dokumentforteckning extends Dokumentgruppering {
  rot: Dokumentrot | null;
  /**
   * Varför förteckningen saknas, när Hermes rapporterat det (Story 9.2):
   * `manifest_saknas` betyder att uppdraget saknar manifest i valvet och att
   * förteckningen inte räknas om. null efter en vanlig push och när rotraden
   * saknas.
   */
  orsak: Dokumentorsak | null;
  /** När förteckningen lästes ur källan (FR-35). null = aldrig läst. */
  last_nar: string | null;
  antal: number;
}

interface Databasrad {
  id: string;
  kalla: Dokumentkalla;
  extern_id: string;
  namn: string;
  mime: string | null;
  andrad: Date | null;
  lank: string;
  sokvag: string;
  storlek: number | null;
  last_nar: Date;
}

/** Rotradens kolumner, som läsningens sats bär på varje rad. NULL när rotraden saknas. */
interface Rotkolumner {
  rot_namn: string | null;
  rot_lank: string | null;
  rot_orsak: Dokumentorsak | null;
  rot_last_nar: Date | null;
}

/** En rad ur läsningens sats: roten och ett dokument, eller bara roten (`id` NULL) när projektet saknar dokument. */
type Lasrad = Rotkolumner & (Databasrad | { id: null });

/**
 * Projektets förteckning, grupperad och sorterad — exakt det svar vyn ritar
 * (FR-23).
 *
 * `rot === null` OCH `antal === 0` betyder att förteckningen aldrig lästs; en rot
 * utan rader betyder att mappen var tom när den lästes. Skillnaden är hela
 * tomhetens grammatik i vyn (FR-22): "vi vet inte" och "det finns inget" är två
 * olika besked, och en gemensam nolla hade sagt det senare om det första. Ett
 * tredje besked är `orsak`: förteckningen räknas inte om, och `last_nar` säger
 * när Hermes rapporterade det (Story 9.2).
 */
export async function lasDokumentforteckning(
  client: PoolClient, companyId: string, input: { project_id: string },
): Promise<Dokumentforteckning> {
  // EN sats, alltså EN ögonblicksbild. Under READ COMMITTED får varje sats sin
  // egen, och en push som committade mellan två frågor hade gett roten före
  // pushen och raderna efter den: manifestets orsak ihop med en vanlig pushs
  // dokument, eller en vanlig rot ihop med manifestpushens tomma lista, som
  // sidan hade kallat en tom mapp. Projektet är ankaret: utan rad finns det
  // inte i bolaget (samma svar som `kravProjekt`), roten — eller NULL — står på
  // varje rad, och ett projekt utan dokument ger en rad med `id` NULL.
  const res = await client.query<Lasrad>(
    `SELECT r.namn AS rot_namn, r.lank AS rot_lank, r.orsak AS rot_orsak, r.last_nar AS rot_last_nar,
            d.id, d.kalla, d.extern_id, d.namn, d.mime, d.andrad, d.lank, d.sokvag, d.storlek, d.last_nar
       FROM projects p
       LEFT JOIN uppdrag_dokumentrot r ON r.company_id = p.company_id AND r.project_id = p.id
       LEFT JOIN uppdrag_dokument d ON d.company_id = p.company_id AND d.project_id = p.id
      WHERE p.id = $2 AND p.company_id = $1
      ORDER BY d.kalla, d.sokvag, d.namn`,
    [companyId, input.project_id],
  );
  const rot = res.rows[0];
  if (rot === undefined) throw new NotFoundError('project');
  const dokumentrader = res.rows.filter((r): r is Rotkolumner & Databasrad => r.id !== null);

  const rader: Dokumentrad[] = dokumentrader.map((r) => ({
    id: r.id,
    kalla: r.kalla,
    extern_id: r.extern_id,
    namn: r.namn,
    mime: r.mime,
    andrad: r.andrad === null ? null : r.andrad.toISOString(),
    lank: r.lank,
    sokvag: r.sokvag,
    storlek: r.storlek,
  }));
  // Lästidpunkten kommer ur roten när den finns. Faller tillbaka på radernas
  // senaste läsning, så att en förteckning vars rot saknas ändå daterar sina tal
  // i stället för att påstå att ingenting lästs.
  const radtider = dokumentrader.map((r) => r.last_nar.getTime());
  const last_nar = rot.rot_last_nar !== null
    ? rot.rot_last_nar.toISOString()
    : radtider.length > 0 ? new Date(Math.max(...radtider)).toISOString() : null;

  return {
    // En rotrad utan namn bär bara orsaken: det finns ingen mapp att öppna.
    rot: rot.rot_namn !== null && rot.rot_lank !== null ? { namn: rot.rot_namn, lank: rot.rot_lank } : null,
    orsak: rot.rot_orsak,
    last_nar,
    antal: rader.length,
    ...grupperaDokument(rader),
  };
}
