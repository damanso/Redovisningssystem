// Story 7.1 (FR-7, Davids svar 2026-09-03): tända signaler samlas till veckan och
// tas upp på torsdagsmötet. Filen är ren: den räknar på datumsträngar ÅÅÅÅ-MM-DD
// med UTC-aritmetik på datumet, utan klocka och utan serverns tidszon, så att ett
// kalenderdatum aldrig tolkas om (project-context.md, datum som text).

const DAG_MS = 86_400_000;

/** Dagnummer sedan epoken för ett kalenderdatum. Kastar för allt annat än ÅÅÅÅ-MM-DD. */
function dagnummer(datum: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datum);
  if (!m) throw new Error(`inte ett kalenderdatum: ${datum}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAG_MS;
}

const datumtext = (dag: number): string => new Date(dag * DAG_MS).toISOString().slice(0, 10);

/** ISO-veckodagen: 1 för måndag till 7 för söndag. */
const veckodag = (dag: number): number => ((new Date(dag * DAG_MS).getUTCDay() + 6) % 7) + 1;

/** Första torsdagen som är `idag` eller senare: nästa tillfälle att ta upp signalerna. */
export function nastaTorsdag(idag: string): string {
  const dag = dagnummer(idag);
  return datumtext(dag + ((4 - veckodag(dag) + 7) % 7));
}

/** En ISO 8601-vecka: året och numret, och dess måndag och söndag. */
export interface Isovecka { ar: number; vecka: number; mandag: string; sondag: string }

/**
 * Veckan enligt ISO 8601: den börjar på måndag, och vecka 1 är den som
 * innehåller årets första torsdag. Året är torsdagens år, så 2027-01-03 hör till
 * 2026 vecka 53.
 */
export function isoVecka(datum: string): Isovecka {
  const dag = dagnummer(datum);
  const mandag = dag - (veckodag(dag) - 1);
  const torsdag = mandag + 3;
  const ar = new Date(torsdag * DAG_MS).getUTCFullYear();
  const vecka = Math.floor((torsdag - Date.UTC(ar, 0, 1) / DAG_MS) / 7) + 1;
  return { ar, vecka, mandag: datumtext(mandag), sondag: datumtext(mandag + 6) };
}

export interface Signalveckor<T> {
  /** Torsdagsmötet där veckans signaler tas upp. */
  nasta_tillfalle: string;
  /** Nyaste veckan först; inom veckan signalerna i inmatningens ordning. */
  veckor: (Isovecka & { signaler: T[] })[];
}

/**
 * Grupperar signalerna på ISO-veckan för datumdelen av `tand_nar`, samma datum
 * som sidorna visar. En tom lista ger inga veckor.
 */
export function signalveckor<T extends { tand_nar: string }>(signaler: readonly T[], idag: string): Signalveckor<T> {
  const perVecka = new Map<string, Isovecka & { signaler: T[] }>();
  for (const s of signaler) {
    const v = isoVecka(s.tand_nar.slice(0, 10));
    const nyckel = v.mandag;
    const vecka = perVecka.get(nyckel) ?? { ...v, signaler: [] };
    vecka.signaler.push(s);
    perVecka.set(nyckel, vecka);
  }
  const veckor = [...perVecka.values()].sort((a, b) => b.mandag.localeCompare(a.mandag));
  return { nasta_tillfalle: nastaTorsdag(idag), veckor };
}
