// Provet för uppstarten (3 december 2026): MCP-servern ska vänta ut ett nät som
// inte är uppe än i stället för att avslutas och ge Claude ett falskt startfel,
// men ett riktigt fel (kärnan svarar och nekar) ska fortfarande avsluta
// processen direkt. Lagren: regeln i hamtaVidStart med låtsad tid (U), och
// MCP-servern som barnprocess över stdio mot en kärna som kommer upp först
// efter att servern har startat, och mot en kärna som nekar (S).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { KarnanNasInte } from '../src/mcp/karnanrop.js';
import { ManifestFel, START_BUDGET_MS, arTillfalligt, hamtaVidStart } from '../src/mcp/uppstart.js';

// Filbaserad sökväg, inte cwd, som i mcp-felomslag.
const SERVERFIL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'mcp', 'server.ts');

/** Låtsad tid: väntan flyttar klockan i stället för att ta riktig tid. */
function lataddTid(): { klocka: () => number; vanta: (ms: number) => Promise<void>; pauser: number[] } {
  let nu = 0;
  const pauser: number[] = [];
  return {
    klocka: () => nu,
    vanta: async (ms) => { pauser.push(ms); nu += ms; },
    pauser,
  };
}

/** Felet som Macen gav 3 december 2026, innan DNS:en var uppe. */
function natfel(): KarnanNasInte {
  return new KarnanNasInte(
    'https://david-brain.example:8444/api/companies/x/actions',
    'ENOTFOUND (getaddrinfo ENOTFOUND david-brain.example)',
  );
}

const tyst = (): void => {};

describe('uppstarten väntar ut nätet (hamtaVidStart)', () => {
  it('U1 lyckas efter två nätfel, med pauserna 1 s och 2 s och en loggrad per försök', async () => {
    const tid = lataddTid();
    const rader: string[] = [];
    let anrop = 0;
    const svar = await hamtaVidStart(async () => {
      anrop += 1;
      if (anrop <= 2) throw natfel();
      return ['manifestet'];
    }, { ...tid, logga: (rad) => { rader.push(rad); } });
    expect(svar).toEqual(['manifestet']);
    expect(anrop).toBe(3);
    expect(tid.pauser).toEqual([1_000, 2_000]);
    expect(rader).toHaveLength(3);
    expect(rader[0]).toContain('kärnan nås inte än (försök 1)');
    expect(rader[0]).toContain('ENOTFOUND');
    expect(rader[1]).toContain('(försök 2)');
    expect(rader[2]).toBe('[mcp] kärnan nådd vid försök 3');
  });

  it('U2 ett 5xx väntas ut som ett nätfel', async () => {
    const tid = lataddTid();
    let anrop = 0;
    const svar = await hamtaVidStart(async () => {
      anrop += 1;
      if (anrop === 1) throw new ManifestFel(502, 'Bad Gateway');
      return 'ok';
    }, { ...tid, logga: tyst });
    expect(svar).toBe('ok');
    expect(tid.pauser).toEqual([1_000]);
  });

  it('U3 ett 4xx (kärnan nekar) kastas direkt, utan väntan', async () => {
    const tid = lataddTid();
    const fel = new ManifestFel(401, { error: 'invalid_token' });
    let anrop = 0;
    await expect(hamtaVidStart(async () => { anrop += 1; throw fel; }, { ...tid, logga: tyst })).rejects.toBe(fel);
    expect(anrop).toBe(1);
    expect(tid.pauser).toEqual([]);
  });

  it('U4 ett programfel kastas direkt, utan väntan', async () => {
    const tid = lataddTid();
    const fel = new TypeError('x is not a function');
    let anrop = 0;
    await expect(hamtaVidStart(async () => { anrop += 1; throw fel; }, { ...tid, logga: tyst })).rejects.toBe(fel);
    expect(anrop).toBe(1);
    expect(tid.pauser).toEqual([]);
  });

  it('U5 när budgeten är slut kastas det sista nätfelet oförändrat, och väntan ryms exakt i budgeten', async () => {
    const tid = lataddTid();
    const fel = natfel();
    let anrop = 0;
    await expect(hamtaVidStart(async () => { anrop += 1; throw fel; }, { ...tid, logga: tyst })).rejects.toBe(fel);
    expect(tid.pauser).toEqual([1_000, 2_000, 4_000, 8_000, 8_000, 7_000]);
    expect(tid.pauser.reduce((summa, ms) => summa + ms, 0)).toBe(START_BUDGET_MS);
    expect(anrop).toBe(tid.pauser.length + 1);
  });

  it('U6 klassningen: nätfel och 5xx är tillfälliga, 4xx och allt annat är det inte', () => {
    expect(arTillfalligt(natfel())).toBe(true);
    expect(arTillfalligt(new ManifestFel(503, null))).toBe(true);
    expect(arTillfalligt(new ManifestFel(401, null))).toBe(false);
    expect(arTillfalligt(new ManifestFel(200, {}))).toBe(false);
    expect(arTillfalligt(new Error('kunde inte hämta'))).toBe(false);
    expect(arTillfalligt('ENOTFOUND')).toBe(false);
  });

  it('U7 ManifestFel har samma text som serverns fel hade förut', () => {
    expect(new ManifestFel(401, { error: 'invalid_token' }).message)
      .toBe('kunde inte hämta action-manifestet (HTTP 401): {"error":"invalid_token"}');
  });
});

interface Barn { process: ChildProcessWithoutNullStreams; stderr: () => string }

/** MCP-servern ur källan via tsx, som i mcp-felomslag, mot kärnan på `bas`. */
function startaServer(bas: string, bolag: string): Barn {
  const barn = spawn(process.execPath, ['--import', 'tsx', SERVERFIL], {
    cwd: process.cwd(),
    env: { ...process.env, REDOVISNING_API_URL: bas, REDOVISNING_AGENT_TOKEN: 'a.b.c', REDOVISNING_COMPANY_ID: bolag },
    stdio: ['pipe', 'pipe', 'pipe'],
  }) as ChildProcessWithoutNullStreams;
  const fel: string[] = [];
  barn.stderr.setEncoding('utf8');
  barn.stderr.on('data', (bit: string) => { fel.push(bit); });
  barn.stdout.setEncoding('utf8');
  return { process: barn, stderr: () => fel.join('') };
}

/** Ett JSON-RPC-anrop över stdio, nyradsavgränsat; svaret med samma id, inom `inomMs`. */
function anropa(barn: ChildProcessWithoutNullStreams, id: number, metod: string, params: unknown, inomMs: number): Promise<Record<string, unknown>> {
  return new Promise((klar, fel) => {
    let buffert = '';
    const las = (bit: string): void => {
      buffert += bit;
      let nl: number;
      while ((nl = buffert.indexOf('\n')) !== -1) {
        const rad = buffert.slice(0, nl).trim();
        buffert = buffert.slice(nl + 1);
        if (!rad) continue;
        const svar = JSON.parse(rad) as Record<string, unknown>;
        if (svar.id === id) {
          clearTimeout(timer);
          barn.stdout.off('data', las);
          klar(svar);
          return;
        }
      }
    };
    const timer = setTimeout(() => {
      barn.stdout.off('data', las);
      fel(new Error(`inget svar på ${metod} inom ${String(inomMs)} ms`));
    }, inomMs);
    barn.stdout.on('data', las);
    barn.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: metod, params })}\n`);
  });
}

/** Väntar tills villkoret håller; ett villkor som aldrig håller fäller fallet med `vad`. */
async function vantaPa(villkor: () => boolean, inomMs: number, vad: string): Promise<void> {
  const slut = Date.now() + inomMs;
  while (!villkor()) {
    if (Date.now() > slut) throw new Error(`väntade ${String(inomMs)} ms på ${vad}`);
    await new Promise((klar) => { setTimeout(klar, 50); });
  }
}

async function stang(karna: Server): Promise<void> {
  karna.closeAllConnections();
  await new Promise<void>((klar) => { karna.close(() => { klar(); }); });
}

describe('uppstarten genom MCP-servern', () => {
  const bolag = randomUUID();
  const MANIFEST = {
    actions: [{ name: 'create_receipt', title: 'Skapa kvitto', sensitivity: 'write', requires_approval: false, input_schema: { type: 'object' } }],
  };
  let barn: Barn | undefined;
  let karna: Server | undefined;

  afterEach(async () => {
    barn?.process.kill();
    barn = undefined;
    if (karna?.listening) await stang(karna);
    karna = undefined;
  });

  it('S1 en kärna som kommer upp först efter starten: servern väntar, startar och listar verktygen', async () => {
    // En ledig port som ingen lyssnar på än, så att första försöket vägras.
    const ledig = createServer();
    ledig.listen(0, '127.0.0.1');
    await once(ledig, 'listening');
    const { port } = ledig.address() as AddressInfo;
    await stang(ledig);

    const igang = startaServer(`http://127.0.0.1:${String(port)}`, bolag);
    barn = igang;
    // En server som avslutas i stället för att vänta fäller fallet direkt, med sitt eget fel.
    await vantaPa(
      () => igang.stderr().includes('(försök 1)') || igang.process.exitCode !== null,
      15_000,
      'första vägrade försöket',
    );
    expect(igang.process.exitCode, igang.stderr()).toBeNull();

    const uppe = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        const manifestet = req.method === 'GET' && req.url === `/api/companies/${bolag}/actions`;
        res.writeHead(manifestet ? 200 : 404, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify(manifestet ? MANIFEST : { error: 'not_found' }));
      });
    });
    karna = uppe;
    uppe.listen(port, '127.0.0.1');
    await once(uppe, 'listening');

    const init = await anropa(igang.process, 1, 'initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' },
    }, 20_000);
    expect(init.result, JSON.stringify(init)).toBeDefined();
    igang.process.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const lista = await anropa(igang.process, 2, 'tools/list', {}, 10_000);
    const namn = (lista.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(namn, JSON.stringify(lista)).toContain('create_receipt');
    expect(igang.stderr()).toContain('ECONNREFUSED');
    expect(igang.stderr()).toMatch(/kärnan nådd vid försök \d+/);
    expect(igang.stderr()).not.toContain('fatalt fel');
    expect(igang.process.exitCode).toBeNull();
  });

  it('S2 en kärna som nekar (401): servern avslutas direkt med felet, utan att vänta', async () => {
    const nekar = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(401, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify({ error: 'invalid_token' }));
      });
    });
    karna = nekar;
    nekar.listen(0, '127.0.0.1');
    await once(nekar, 'listening');
    const { port } = nekar.address() as AddressInfo;

    const start = performance.now();
    const igang = startaServer(`http://127.0.0.1:${String(port)}`, bolag);
    barn = igang;
    // close, inte exit: då har stderr hunnit tömmas.
    const [kod] = (await once(igang.process, 'close')) as [number | null];
    expect(kod, igang.stderr()).toBe(1);
    expect(igang.stderr()).toContain('fatalt fel');
    expect(igang.stderr()).toContain('HTTP 401');
    expect(igang.stderr()).not.toContain('nås inte än');
    // Långt under budgeten: ingen väntan alls.
    expect(performance.now() - start, igang.stderr()).toBeLessThan(START_BUDGET_MS / 2);
  });
});
