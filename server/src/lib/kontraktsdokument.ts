// Story 6.4 (FR-38, FR-36): kontraktsdokumentets regel, ren.
//
// Kontraktsytan ska bära avtalets livscykel utan att bli en kopia av avtalet.
// Tre frågor avgörs här, utan databas, klocka eller nät:
//
//   * **Vilka referenser är kontraktsversioner, och vilken gäller?** En version
//     är en Drive-referens i nyckelrymden `kontraktsdokument` med fryst
//     revision (B-15). Den som gäller är den senast länkade, aldrig den som
//     läget pekar ut: en regel som läste läget hade bytt version när svepet
//     såg att filen ändrats eller flyttats ut ur spärrmappen, och en fryst
//     version får aldrig bytas tyst. Urvalet läser därför bara det som aldrig
//     ändras (slaget, nyckelrymden, revisionen och länkningens tid).
//   * **Vad får ytan veta om utkastet?** Bara frågornas rubriker och
//     dokumentets id ur cachen. Texten och dess kontrollsumma förs aldrig
//     vidare (FR-38, NFR-12).
//   * **Vart leder en klausul?** En väg per leverabel till den gällande
//     versionens dokument i Drive. Vägen räknas här och bara här, så att
//     Kontraktet, Leveranserna och Läget aldrig ger olika länkar.
//
// Läget styr bara om en fil får öppnas härifrån, och det avgör en enda regel
// (`dokumentlank`) med en tillåtelselista, för versionerna och för utkastets
// dokument ur cachen. Spärren gäller filen och inte raden, som svepets
// spärrdom: en annan referens till samma id utanför spärren stänger länken.
import { kanonisktReferensId, oppningsvag } from './referens.js';

/** Nyckelrymden för en referens till avtalets handling i Drive. */
export const KONTRAKTSDOKUMENT_NYCKEL = 'kontraktsdokument';

/**
 * Cachens nyckel för utkastets frågor. Samma värde som `UTKASTFRAGENYCKEL` i
 * svepets tjänst, som kontraktets tjänst inte får importera: svepets tjänst når
 * e-postkön (sändvägen). Provet vaktar att de två är lika.
 */
export const UTKASTFRAGOR_NYCKEL = 'kontrakt_utkastfragor';

/** En referensrad i läsvägens form, före urvalet. */
export interface Versionsrad {
  id: string;
  sort: string;
  extern_id: string;
  extern_nyckel: string | null;
  extern_kalla: string | null;
  titel_vid_lankning: string | null;
  revision: number | null;
  status: string;
  senast_verifierad: string | null;
  handelse_datum: string | null;
  created_at: string;
}

/** En kontraktsversion: dokumentets egen revision i Drive, med sin länk. */
export interface Kontraktsversion {
  id: string;
  extern_id: string;
  extern_kalla: string | null;
  titel_vid_lankning: string | null;
  revision: number;
  status: string;
  senast_verifierad: string | null;
  handelse_datum: string | null;
  created_at: string;
  /** Den senast länkade versionen; läget avgör det aldrig. */
  gallande: boolean;
  /** Null när filen har ett hinder eller id:t inte har ett Drive-ids form. */
  lank: string | null;
  /** Svepets utfall för filen som hindrar att den öppnas härifrån (`dokumentlank`), eller null. */
  hinder: string | null;
}

/**
 * Lägen där en fil får öppnas härifrån. Tillåtelselista: `trasig`,
 * `utanfor_sparr` och varje läge som inte står här, också ett nytt, ger ingen
 * länk. En fil som ändrats (`drift`) öppnas, eftersom den frysta versionen
 * läses i filens versionshistorik.
 */
export const OPPNINGSBARA_LAGEN: readonly string[] = ['overifierad', 'levande', 'drift'];

/** En referensrad i den form filens hinder läses ur. */
type Filrad = Pick<Versionsrad, 'sort' | 'extern_id' | 'status'>;

/**
 * Den enda vägen till en Drive-länk i kontraktsdokumentet. Alla avtalets
 * Drive-referenser till samma id läses, eftersom spärren gäller filen (svepets
 * spärrdom skrivs på filen), och ett spärrutfall går före varje annat hinder
 * oavsett läsordning. Utan hinder är länken adressen härledd ur id:t.
 */
function dokumentlank(
  rader: readonly Filrad[], externId: string, externKalla: string | null, handelseDatum: string | null,
): { lank: string | null; hinder: string | null } {
  const id = kanonisktReferensId('drive', externId);
  const lagen = rader.filter((r) => r.sort === 'drive' && kanonisktReferensId('drive', r.extern_id) === id)
    .map((r) => r.status);
  const hinder = lagen.includes('utanfor_sparr') ? 'utanfor_sparr'
    : lagen.find((l) => !OPPNINGSBARA_LAGEN.includes(l)) ?? null;
  return {
    lank: hinder === null
      ? oppningsvag({ sort: 'drive', extern_id: externId, extern_kalla: externKalla, handelse_datum: handelseDatum })
      : null,
    hinder,
  };
}

type Fryst = Versionsrad & { revision: number };

/** Tidsordningen läses som text: samma zon ger samma ordning som tiden. */
function stigande(a: Fryst, b: Fryst): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/**
 * Avtalets kontraktsversioner, äldst först, och den som gäller.
 *
 * Bara Drive-referenser i nyckelrymden med en fryst revision är versioner. En
 * referens utan revision, som `tand_scopesignal` kan skapa i samma nyckelrymd,
 * är det aldrig. Den gällande är den senast länkade (`created_at`, sedan `id`).
 * Läget läses aldrig i urvalet eller valet, bara för länken: en version i
 * `drift` står kvar som den gällande med länk, och en i `trasig` eller utanför
 * spärren behåller sin plats utan länk, så att ingen äldre version tar över.
 * `rader` får bära avtalets övriga Drive-referenser, som läses för spärren.
 * Indatat muteras inte.
 */
export function kontraktsversioner(rader: readonly Versionsrad[]): Kontraktsversion[] {
  const valda = rader
    .filter((r): r is Fryst => r.sort === 'drive' && r.extern_nyckel === KONTRAKTSDOKUMENT_NYCKEL
      && r.revision !== null)
    .sort(stigande);
  return valda.map((r, i) => ({
    id: r.id,
    extern_id: r.extern_id,
    extern_kalla: r.extern_kalla,
    titel_vid_lankning: r.titel_vid_lankning,
    revision: r.revision,
    status: r.status,
    senast_verifierad: r.senast_verifierad,
    handelse_datum: r.handelse_datum,
    created_at: r.created_at,
    gallande: i === valda.length - 1,
    ...dokumentlank(rader, r.extern_id, r.extern_kalla, r.handelse_datum),
  }));
}

/** Förhandlingsutkastets dokument i Drive, ur cachen. */
export interface Utkastdokument {
  extern_id: string;
  titel: string | null;
  lank: string | null;
  /** Svepets utfall för samma fil bland avtalets referenser som hindrar länken, eller null. */
  hinder: string | null;
}

/** Det ytan får veta om utkastet: rubrikerna och dokumentet, aldrig texten. */
export interface Utkastfragor {
  fragor: string[];
  dokument: Utkastdokument | null;
}

const arObjekt = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function utkastdokument(v: unknown, referenser: readonly Filrad[]): Utkastdokument | null {
  if (!arObjekt(v) || typeof v.extern_id !== 'string') return null;
  return {
    extern_id: v.extern_id,
    titel: typeof v.titel === 'string' ? v.titel : null,
    ...dokumentlank(referenser, v.extern_id, null, null),
  };
}

/**
 * Cachevärdet `kontrakt_utkastfragor` som ytan får läsa (B-14). Formen är den
 * Story 2.1 skriver, med importens fjärde fält `dokument`. Allt som inte bär
 * ger null, så att läsvägen kan säga oläst i stället för att visa ett tomt
 * utkast. Resultatet är ett nytt objekt med exakt två nycklar: kontrollsumman,
 * husets fil-id och varje annan nyckel förs aldrig vidare.
 *
 * Utkastet har ingen egen referens, så dess länk prövas mot avtalets
 * Drive-referenser till samma fil (`referenser`): en spärrdom eller en borttagen
 * fil som svepet sett efter cacheskrivningen stänger länken.
 */
export function tolkaUtkastfragor(v: unknown, referenser: readonly Filrad[] = []): Utkastfragor | null {
  if (!arObjekt(v) || !Array.isArray(v.fragor)) return null;
  const fragor: string[] = [];
  for (const f of v.fragor) {
    if (!arObjekt(f) || typeof f.rubrik !== 'string' || f.rubrik.trim() === '') return null;
    fragor.push(f.rubrik);
  }
  return { fragor, dokument: utkastdokument(v.dokument, referenser) };
}

/** En leverabels väg till sin klausul i kontraktsdokumentet. */
export interface Klausulvag {
  kod: string;
  /** Klausulen ordagrant, eller null när kontraktet inte anger någon. */
  klausul: string | null;
  /** Den gällande versionens dokument i Drive, eller null utan länkad version eller när den inte kan öppnas. */
  lank: string | null;
  /** Den gällande versionens revision; null bara när ingen version gäller eller klausulen saknas. */
  revision: number | null;
}

/**
 * En väg per rad, i radernas ordning, till den gällande versionen och ingen
 * annan. Länken finns när leverabeln har en klausul och den gällande versionen
 * har en länk. Kan den inte öppnas står revisionen kvar utan länk, så att ytan
 * säger att versionen finns men är stängd, i stället för att en äldre version
 * tar över eller att dokumentet sägs vara olänkat. Ett ankare till själva
 * stycket finns inte i underlaget, så vägen leder till dokumentet och klausulen
 * står i länktexten.
 */
export function klausulvagar(
  rader: readonly { kod: string; klausul: string | null }[],
  versioner: readonly Kontraktsversion[],
): Klausulvag[] {
  const gallande = versioner.find((v) => v.gallande);
  return rader.map((r) => {
    const klausul = r.klausul !== null && r.klausul.trim() !== '' ? r.klausul : null;
    const vag = klausul === null ? undefined : gallande;
    return { kod: r.kod, klausul, lank: vag?.lank ?? null, revision: vag?.revision ?? null };
  });
}
