// Uppstarten av MCP-servern: action-manifestet hämtas även när nätet inte är
// uppe än. Claude Desktop startar MCP-servern i samma stund som appen öppnas,
// ofta innan Tailscale och DNS har kommit upp på Macen. Den 3 december 2026
// föll den första hämtningen på `getaddrinfo ENOTFOUND`, processen avslutades
// och Claude visade ett felmeddelande vid varje start, fast samma server
// startade felfritt när Claude försökte igen sekunder senare. Felet var falskt.
//
// Regeln: när kärnan inte går att nå (KarnanNasInte) eller svarar 5xx väntar
// uppstarten och försöker igen, högst START_BUDGET_MS. När kärnan svarar och
// nekar (4xx, till exempel ett utgånget token) är felet riktigt och kastas
// direkt, så att det syns som förut. Budgeten ligger under MCP-klientens
// tidsgräns för initialize, som servern inte besvarar förrän manifestet finns.
//
// Modulen gör ingenting vid import. Väntan, klockan och loggen går att skicka
// in, så att regeln kan prövas utan nät och utan att provet tar riktig tid.

import { KarnanNasInte } from './karnanrop.js';

/** Längsta tid uppstarten väntar ut ett nät som inte är uppe. */
export const START_BUDGET_MS = 30_000;

/** Pausen före första omförsöket. Den fördubblas efter varje försök, upp till taket. */
export const FORSTA_PAUS_MS = 1_000;
export const MAX_PAUS_MS = 8_000;

/**
 * Kärnan svarade, men inte med manifestet. Statusen bärs för sig, så att
 * uppstarten kan skilja ett 502 medan tjänsten startar om från ett 401.
 * Texten är densamma som serverns fel hade före 3 december 2026.
 */
export class ManifestFel extends Error {
  readonly status: number;

  constructor(status: number, kropp: unknown) {
    super(`kunde inte hämta action-manifestet (HTTP ${String(status)}): ${JSON.stringify(kropp)}`);
    this.name = 'ManifestFel';
    this.status = status;
  }
}

/** Ett fel som är värt att vänta ut: kärnan nåddes inte, eller svarade 5xx. */
export function arTillfalligt(fel: unknown): boolean {
  if (fel instanceof KarnanNasInte) return true;
  if (fel instanceof ManifestFel) return fel.status >= 500;
  return false;
}

export interface Startval {
  budgetMs?: number;
  forstaPausMs?: number;
  maxPausMs?: number;
  vanta?: (ms: number) => Promise<void>;
  klocka?: () => number;
  logga?: (rad: string) => void;
}

function vantaPaRiktigt(ms: number): Promise<void> {
  return new Promise((klar) => {
    setTimeout(klar, ms);
  });
}

/**
 * Kör `hamta` tills den lyckas, ett riktigt fel kommer eller budgeten är slut.
 * Det sista felet kastas oförändrat, så att meddelandet blir detsamma som när
 * servern föll på första försöket. Varje omförsök loggas på stderr.
 */
export async function hamtaVidStart<T>(hamta: () => Promise<T>, val: Startval = {}): Promise<T> {
  const vanta = val.vanta ?? vantaPaRiktigt;
  const klocka = val.klocka ?? Date.now;
  const logga = val.logga ?? ((rad: string) => { console.error(rad); });
  const slut = klocka() + (val.budgetMs ?? START_BUDGET_MS);
  const tak = val.maxPausMs ?? MAX_PAUS_MS;
  let paus = val.forstaPausMs ?? FORSTA_PAUS_MS;
  // Räknaren heter omgang: Q7 i uppdragsytan-registerkopia tillåter Drive-köns
  // namn på försöksräknaren i en enda fil under src, Drive-köns egen.
  for (let omgang = 1; ; omgang += 1) {
    try {
      const svar = await hamta();
      if (omgang > 1) logga(`[mcp] kärnan nådd vid försök ${String(omgang)}`);
      return svar;
    } catch (fel) {
      const kvar = slut - klocka();
      if (!arTillfalligt(fel) || kvar <= 0) throw fel;
      const nu = Math.min(paus, kvar);
      const orsak = fel instanceof Error ? fel.message : String(fel);
      logga(`[mcp] kärnan nås inte än (försök ${String(omgang)}): ${orsak} — nytt försök om ${(nu / 1000).toFixed(1)} s`);
      await vanta(nu);
      paus = Math.min(paus * 2, tak);
    }
  }
}
