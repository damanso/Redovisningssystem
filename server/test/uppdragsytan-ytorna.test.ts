// Story 6.5: modulens ytor fungerar utan JavaScript och med tangentbord och
// finger (NFR-2, NFR-8, NFR-9, FR-21, FR-23, FR-39).
//
// RISKERNA som filen finns för:
//
//   * **Ett läge som bara bärs av färg.** En grön och en röd pill går inte att
//     skilja åt i svartvitt eller för den som inte ser färg (WCAG 1.4.1). Varje
//     bedömningsläge bär färg, form och ord ur en enda tabell (BM a–d), på
//     varje plats där läget ritas (ST a–f).
//   * **En saknad bedömning som ser ut som ett fel eller som grön.** «Saknad»
//     med utropstecken säger att något gått sönder, och en tom ruta kan läsas
//     som att allt är bra. Saknad bedömning är ett eget, dämpat statusvärde med
//     orden «Ingen bedömning satt» (BM b, ST a, ST c–f, ST h).
//   * **Två ritare som glider isär.** Bedömning, Läget, listan, Rapporterna och
//     undantagsvyn ritade läget med två olika tabeller. Nu finns en ritare, och
//     källtextregeln fäller orden och de gamla anropen i varje annan vyfil
//     (KT a, ST g).
//   * **En sida som kräver skript eller saknar träffyta.** Varje sida som
//     markerar menyn med `page` bär kanons regel för 44 px genom samma val som
//     markeringen (KT b). Webbläsarprovet mäter resten i en egen fil.
//   * **En modulrutt som syns utan inloggning.** Rutterna är en sluten lista
//     läst ur källtexten, `viewAuth` står före varje rutt, och varje adress
//     svarar med inloggningen utan att visa uppdraget eller skriva något
//     (IN a–e).
//
// Lagren: den rena ritaren (BM), de renderade sidorna genom hela stacken (ST),
// källtexten och dokumenten (KT) och inloggningen genom HTTP och databasen (IN).
import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { BEDOMNINGSMARKE, bedomningsmarke } from '../src/http/view/bedomningsmarke.js';
import { BEDOMNINGSVAL } from '../src/http/view/undantagsvyn.js';
import { INGEN_BEDOMNING_SATT } from '../src/lib/bedomningsrytm.js';
import { BEDOMNINGSLAGEN } from '../src/services/uppdragBedomning.js';
import { api, withAdmin } from './helpers.js';
import { artikel, frisktUppdrag, nyttBolag, ok, sida, svep, vy, type Bolag, type Uppdrag } from './undantagsvynRigg.js';

/** De fyra chippen, exakt som `chip` i html.ts ritar dem. */
const PA_SPAR = '<span class="chip chip--ok"><span class="chip__i" aria-hidden="true">●</span>På spår</span>';
const RISK = '<span class="chip chip--warn"><span class="chip__i" aria-hidden="true">▲</span>Risk</span>';
const UR_SPAR = '<span class="chip chip--neg"><span class="chip__i" aria-hidden="true">■</span>Ur spår</span>';
const SAKNAD = '<span class="chip chip--muted"><span class="chip__i" aria-hidden="true">○</span>Ingen bedömning satt</span>';

// ---------------------------------------------------------------------------
// BM — ritaren, ren. Ingen databas.
// ---------------------------------------------------------------------------

describe('BM bedömningens märke (ren)', () => {
  it('BM a tabellen har exakt fyra rader i skalans ordning, och saknad bär tomlägets ord', () => {
    expect(Object.keys(BEDOMNINGSMARKE)).toEqual(['pa_spar', 'risk', 'ur_spar', 'saknad']);
    expect(Object.keys(BEDOMNINGSMARKE).slice(0, 3)).toEqual([...BEDOMNINGSLAGEN]);
    expect(BEDOMNINGSMARKE).toEqual({
      pa_spar: { symbol: '●', ord: 'På spår', kind: 'ok' },
      risk: { symbol: '▲', ord: 'Risk', kind: 'warn' },
      ur_spar: { symbol: '■', ord: 'Ur spår', kind: 'neg' },
      saknad: { symbol: '○', ord: 'Ingen bedömning satt', kind: 'muted' },
    });
    expect(BEDOMNINGSMARKE.saknad.ord).toBe(INGEN_BEDOMNING_SATT);
  });

  it('BM b de tre lägena och saknad bedömning ger exakt sina chip', () => {
    expect(bedomningsmarke('pa_spar').value).toBe(PA_SPAR);
    expect(bedomningsmarke('risk').value).toBe(RISK);
    expect(bedomningsmarke('ur_spar').value).toBe(UR_SPAR);
    expect(bedomningsmarke(null).value).toBe(SAKNAD);
  });

  it('BM c ett okänt läge ritas som det står, dämpat och utan symbol — aldrig grönt och aldrig som saknat', () => {
    const okant = bedomningsmarke('okant').value;
    expect(okant).toBe('<span class="chip chip--muted">okant</span>');
    expect(okant.includes('chip__i')).toBe(false);
    expect(okant.includes('chip--ok')).toBe(false);
    expect(okant.includes('Ingen bedömning satt')).toBe(false);
  });

  it('BM d symbolerna, orden och slagen är var för sig fyra olika värden', () => {
    const rader = Object.values(BEDOMNINGSMARKE);
    expect(new Set(rader.map((r) => r.symbol)).size).toBe(4);
    expect(new Set(rader.map((r) => r.ord)).size).toBe(4);
    expect(new Set(rader.map((r) => r.kind)).size).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Riggen, bolaget Z: ett uppdrag per statusvärde. N saknar bedömning och har en
// begäran, R har Risk och en ny begäran efter den, P är På spår och U Ur spår.
// Allt genom produktens egna åtgärder, och svepet sist.
// ---------------------------------------------------------------------------

const PERIOD = { period_start: '2026-10-01', period_slut: '2026-10-31' };

let Z: Bolag;
let N: Uppdrag;
let R: Uppdrag;
let P: Uppdrag;
let U: Uppdrag;
/** Begärans id för N och R, som undantagsvyns poster bär. */
let begaranN: string;
let begaranR: string;

beforeAll(async () => {
  Z = await nyttBolag('Ytorna status');
  N = await frisktUppdrag(Z, 'Uppdrag N');
  begaranN = (await ok(Z, 'begar_ny_bedomning', { contract_id: N.contractId })).id as string;
  R = await frisktUppdrag(Z, 'Uppdrag R');
  await ok(Z, 'satt_bedomning', {
    contract_id: R.contractId, ...PERIOD, lage: 'risk', kommentar: 'Leveransen ligger nära kanten.',
  });
  begaranR = (await ok(Z, 'begar_ny_bedomning', { contract_id: R.contractId })).id as string;
  P = await frisktUppdrag(Z, 'Uppdrag P');
  await ok(Z, 'satt_bedomning', { contract_id: P.contractId, ...PERIOD, lage: 'pa_spar' });
  U = await frisktUppdrag(Z, 'Uppdrag U');
  await ok(Z, 'satt_bedomning', { contract_id: U.contractId, ...PERIOD, lage: 'ur_spar' });
  await svep(Z);
}, 180_000);

const bas = (u: Uppdrag): string => `/app/c/${Z.id}/projects/${u.projektId}`;

/** Texten från `fran` till och med första `till` efter den; tom om `fran` saknas. */
function utdrag(text: string, fran: string, till: string): string {
  const i = text.indexOf(fran);
  if (i === -1) return '';
  const j = text.indexOf(till, i + fran.length);
  return j === -1 ? text.slice(i) : text.slice(i, j + till.length);
}

/** Lägets kort «Senaste bedömning», från sin rubrikkoppling till sektionens slut. */
const kortet = (html: string): string => utdrag(html, 'aria-labelledby="kort-bedomning"', '</section>');

/** Sidhuvudets handlingsrad efter sidans `h1`. */
const sidhuvudet = (html: string, h1: string): string =>
  utdrag(html.slice(Math.max(0, html.indexOf(`<h1>${h1}</h1>`))), '<div class="actions">', '</div>');

/** Antalet förekomster av `nal` i `text`. */
const antal = (text: string, nal: string): number => text.split(nal).length - 1;

/** De gamla formerna för läget, som inte får finnas på någon sida (ST h). */
const GAMLA = ['✓</span>På spår', '!</span>Risk', '!</span>Ur spår', '>Saknad<', '○</span>Ingen bedömning<'];

// ---------------------------------------------------------------------------
// ST — statusvärdena på sidorna, genom hela stacken.
// ---------------------------------------------------------------------------

describe('ST statusvärdena på ytorna', () => {
  it('ST a Läget utan bedömning: kortet bär saknad exakt en gång, aldrig «Saknad» och aldrig grönt', async () => {
    const k = kortet(await sida(Z, `${bas(N)}/laget`));
    expect(k.length, 'kortet ska finnas').toBeGreaterThan(0);
    expect(antal(k, SAKNAD)).toBe(1);
    expect(k.includes('>Saknad<'), '>Saknad< i kortet').toBe(false);
    expect(k.includes('chip--ok'), 'chip--ok i kortet').toBe(false);
  });

  it('ST b Läget med Risk: kortet bär Risk med form och ord', async () => {
    const k = kortet(await sida(Z, `${bas(R)}/laget`));
    expect(k.includes(RISK), 'RISK i kortet').toBe(true);
  });

  it('ST c uppdragslistan: varje rad bär sitt läge, och saknad står som saknad', async () => {
    const html = await sida(Z, `/app/c/${Z.id}/uppdrag/lista`);
    const rad = (namn: string): string => html.split('<tr').find((r) => r.includes(`>${namn}<`)) ?? '';
    expect(rad('Uppdrag N').includes(SAKNAD), 'SAKNAD på N:s rad').toBe(true);
    expect(rad('Uppdrag P').includes(PA_SPAR), 'PA_SPAR på P:s rad').toBe(true);
    expect(rad('Uppdrag U').includes(UR_SPAR), 'UR_SPAR på U:s rad').toBe(true);
    expect(html.includes('>Saknad<'), '>Saknad< på listan').toBe(false);
  });

  it('ST d Bedömning: huvudet, historiken och formulärets tre val ritas av samma märke', async () => {
    const n = await sida(Z, `${bas(N)}/bedomning`);
    expect(sidhuvudet(n, 'Bedömning').includes(SAKNAD), 'SAKNAD i N:s sidhuvud').toBe(true);
    const u = await sida(Z, `${bas(U)}/bedomning`);
    expect(sidhuvudet(u, 'Bedömning').includes(UR_SPAR), 'UR_SPAR i U:s sidhuvud').toBe(true);
    // Historiken från sin rubrik till tabellens slut; kanons stapling skriver om `<th`.
    expect(utdrag(u, '>Historik</h2>', '</table>').includes(UR_SPAR), 'UR_SPAR i U:s historik').toBe(true);
    const val = (n.match(/<label[^>]*>[\s\S]*?<\/label>/g) ?? []).filter((l) => l.includes('name="lage"'));
    expect(val).toHaveLength(3);
    expect(val[0]!.includes(PA_SPAR), 'första valet').toBe(true);
    expect(val[1]!.includes(RISK), 'andra valet').toBe(true);
    expect(val[2]!.includes(UR_SPAR), 'tredje valet').toBe(true);
  });

  it('ST e Rapporterna: huvudet och periodens post bär läget, och saknad står i huvudet', async () => {
    const r = await sida(Z, `${bas(R)}/rapporterna`);
    expect(sidhuvudet(r, 'Rapporterna').includes(RISK), 'RISK i R:s sidhuvud').toBe(true);
    expect(utdrag(r, '2026-10-01<br>– 2026-10-31', 'Satt <span class="code">').includes(RISK), 'RISK i periodens post').toBe(true);
    const n = await sida(Z, `${bas(N)}/rapporterna`);
    expect(sidhuvudet(n, 'Rapporterna').includes(SAKNAD), 'SAKNAD i N:s sidhuvud').toBe(true);
  });

  it('ST f undantagsvyn: fältet «Senaste» bär chippet, saknad som saknad och Risk före perioden', async () => {
    const html = await sida(Z, vy(Z));
    const senaste = (id: string): string => utdrag(artikel(html, id) ?? '', 'data-falt="senaste"', '</dd>');
    expect(senaste(begaranN).includes(SAKNAD), 'SAKNAD i N:s post').toBe(true);
    expect(senaste(begaranR).includes(`${RISK} för 2026-10-01 – 2026-10-31`), 'RISK och perioden i R:s post').toBe(true);
  });

  it('ST g undantagsvyns val är tabellens projektion för de tre lägena', () => {
    const projektion = Object.fromEntries(BEDOMNINGSLAGEN.map((l) => [l, {
      symbol: BEDOMNINGSMARKE[l].symbol, ord: BEDOMNINGSMARKE[l].ord,
    }]));
    expect(BEDOMNINGSVAL).toEqual(projektion);
  });

  it('ST h de gamla formerna finns inte på någon av sidorna', async () => {
    const sidor: Array<[string, string]> = [
      ['Läget N', `${bas(N)}/laget`], ['Läget R', `${bas(R)}/laget`], ['listan', `/app/c/${Z.id}/uppdrag/lista`],
      ['Bedömning N', `${bas(N)}/bedomning`], ['Bedömning U', `${bas(U)}/bedomning`],
      ['Rapporterna R', `${bas(R)}/rapporterna`], ['Rapporterna N', `${bas(N)}/rapporterna`], ['undantagsvyn', vy(Z)],
    ];
    for (const [namn, adress] of sidor) {
      const html = await sida(Z, adress);
      for (const gammal of GAMLA) expect(html.includes(gammal), `${namn}: ${gammal}`).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// KT — källtexten och dokumenten.
// ---------------------------------------------------------------------------

const VYKATALOG = new URL('../src/http/view/', import.meta.url);

/** Vykatalogens ts-filer, namn till text (formen ur 6.3:s `kallfiler`). */
function vyfiler(): Map<string, string> {
  const namn = readdirSync(VYKATALOG).filter((n) => n.endsWith('.ts')).sort();
  return new Map(namn.map((n) => [n, readFileSync(new URL(n, VYKATALOG), 'utf8')]));
}

/** Bara ritaren får skriva lägets ord, och ingen vyfil ritar saknad som ett eget chip. */
function statusbrister(filer: Map<string, string>): string[] {
  const brister: string[] = [];
  for (const [namn, text] of filer) {
    if (namn === 'bedomningsmarke.ts') continue;
    if (text.includes('På spår') || text.includes('Ur spår')) brister.push(`${namn}: lägets ord`);
    if (text.includes("chip('Saknad'") || text.includes("chip('Ingen bedömning'")) brister.push(`${namn}: eget chip för saknad`);
  }
  return brister;
}

/**
 * Träffytan följer markeringens val: varje `layout`-rad som sprider
 * `uppdragsmarkering(x)` slår in kroppen med `traffytan(x, body)`, och `pageFor`
 * slår in den med samma val som markeringen.
 */
function traffytebrister(kalla: string): string[] {
  const brister: string[] = [];
  for (const rad of kalla.split('\n').filter((r) => r.includes('...uppdragsmarkering('))) {
    const arg = /\.\.\.uppdragsmarkering\(([^)]*)\)/.exec(rad)?.[1] ?? '';
    if (!rad.includes(`body: traffytan(${arg}, body)`)) brister.push(`layout: ${rad.trim()}`);
  }
  const i = kalla.indexOf('function pageFor(');
  const slut = kalla.slice(i + 1).search(/\n(?:async )?function /);
  const pageFor = i === -1 ? '' : kalla.slice(i, slut === -1 ? undefined : i + 1 + slut);
  if (!pageFor.includes("traffytan(sidan.markering === 'page'")) brister.push('pageFor');
  return brister;
}

describe('KT källtexten', () => {
  it('KT b träffytan följer markeringens val i de nio layout-anropen och i pageFor', () => {
    const kalla = readFileSync(new URL('routes.ts', VYKATALOG), 'utf8');
    const spridda = kalla.split('\n').filter((r) => r.includes('...uppdragsmarkering('));
    expect(spridda).toHaveLength(9);
    // De fyra pageFor-anropen med `uppdragsmarkering(true)` sprids inte och räknas inte.
    expect(kalla.split('\n').filter((r) => /[^.]uppdragsmarkering\(true\)\)\);/.test(r))).toHaveLength(4);
    expect(traffytebrister(kalla)).toEqual([]);
    // Negativ kontroll: en planterad layout-rad utan träffyta fälls.
    expect(traffytebrister(`${kalla}\n    ...uppdragsmarkering(true), body,\n`)).toEqual(['layout: ...uppdragsmarkering(true), body,']);
  });

  it('KT a bara bedomningsmarke.ts har lägets ord, och ingen vyfil ritar saknad som eget chip', () => {
    const filer = vyfiler();
    expect(filer.has('bedomningsmarke.ts')).toBe(true);
    expect(filer.has('routes.ts') && filer.has('undantagsvyn.ts')).toBe(true);
    expect(statusbrister(filer)).toEqual([]);
    // Negativ kontroll: en planterad vyfil med båda felen fälls två gånger.
    const plant = new Map(filer).set('planterad.ts', "const x = chip('Saknad', 'warn', '!'); // På spår");
    expect(statusbrister(plant)).toEqual(['planterad.ts: lägets ord', 'planterad.ts: eget chip för saknad']);
  });

  it('KT c ARKITEKTUR.md har stycket om ytorna i telefonen, med mekanismerna och utan diakritiska tecken', () => {
    const ark = readFileSync(new URL('../../docs/ARKITEKTUR.md', import.meta.url), 'utf8');
    const s = stycket(ark, '**Uppdragsytans ytor i telefonen (NFR-2, NFR-8, NFR-9, Story 6.5).**');
    expect(s.length, 'stycket saknas').toBeGreaterThan(0);
    expect(styckesbrister(s)).toEqual([]);
    // Negativ kontroll: ett planterat «ä» fälls.
    expect(styckesbrister(`${s} ä`)).toEqual(['diakritiskt tecken: ä']);
  });

  it('KT d STATUS.md har berättelsens rad i sessionsloggen', () => {
    const status = readFileSync(new URL('../../docs/STATUS.md', import.meta.url), 'utf8');
    expect(status.includes('6-5-modulens-ytor-fungerar-utan-javascript-och-med-tangentbord-och-finger')).toBe(true);
  });
});

/** Stycket som börjar med `borjan`, läst till första tomraden; tomt när det saknas. */
function stycket(text: string, borjan: string): string {
  const i = text.indexOf(borjan);
  if (i === -1) return '';
  const j = text.indexOf('\n\n', i);
  return j === -1 ? text.slice(i) : text.slice(i, j);
}

/** Stycket namnger mekanismerna och följer filens form utan diakritiska tecken. */
function styckesbrister(s: string): string[] {
  const brister: string[] = [];
  for (const ord of ['bedomningsmarke', 'traffytan', 'data-traffyta', 'script-src', 'viewAuth']) {
    if (!s.includes(ord)) brister.push(`saknar ${ord}`);
  }
  for (const tecken of new Set(s.match(/[åäöÅÄÖ]/g) ?? [])) brister.push(`diakritiskt tecken: ${tecken}`);
  return brister;
}

// ---------------------------------------------------------------------------
// IN — inloggningen: varje modulrutt bakom `viewAuth` (NFR-9).
// ---------------------------------------------------------------------------

/** Modulrutterna, läst ur routes.ts 2026-11-29: metod och sökväg efter `/c/:companyId`. */
const MODULRUTTER: readonly string[] = [
  'GET /projects/:projectId', 'GET /projects/:projectId/avtal', 'GET /projects/:projectId/bedomning',
  'GET /projects/:projectId/signaler', 'GET /projects/:projectId/planen', 'GET /projects/:projectId/kontraktet',
  'GET /projects/:projectId/laget', 'GET /projects/:projectId/leveranserna', 'GET /projects/:projectId/pengarna',
  'GET /projects/:projectId/rapporterna', 'GET /projects/:projectId/dokumenten', 'GET /uppdrag', 'GET /uppdrag/lista',
  'POST /projects/:projectId/statusforslag', 'POST /projects/:projectId/avtal/las-in', 'POST /projects/:projectId/avtal/skapa',
  'POST /projects/:projectId/bedomning', 'POST /projects/:projectId/bedomning/ankare', 'POST /projects/:projectId/signaler',
  'POST /projects/:projectId/laget', 'POST /uppdrag', 'POST /projects/:projectId/leverabel/paborja',
  'POST /projects/:projectId/leverabel/godkann',
];

/** De åtta tabellerna en modulrutt skriver i, direkt eller genom kön. */
const SKRIVTABELLER = [
  'action_approvals', 'uppdrag_anteckning', 'uppdrag_bedomningsbegaran', 'uppdrag_bedomning', 'uppdrag_scopesignal',
  'uppdrag_scopeavgorande', 'uppdrag_leverabel_handelse', 'uppdrag_beslut',
] as const;

/** Varje `viewRouter.get(` och `viewRouter.post(` under uppdraget eller ingången, med sitt läge i texten. */
function modulrutter(kalla: string): Array<{ rutt: string; index: number }> {
  return [...kalla.matchAll(/viewRouter\.(get|post)\('\/c\/:companyId(\/(?:projects\/:projectId|uppdrag)(?:\/[^']*)?)'/g)]
    .map((m) => ({ rutt: `${m[1]!.toUpperCase()} ${m[2]!}`, index: m.index }));
}

/** `viewAuth` står en gång och före varje modulrutt. */
function sparrbrister(kalla: string): string[] {
  const auth = [...kalla.matchAll(/viewRouter\.use\(viewAuth\)/g)];
  const brister = auth.length === 1 ? [] : [`viewRouter.use(viewAuth) står ${auth.length} gånger`];
  const i = auth[0]?.index ?? -1;
  for (const r of modulrutter(kalla)) if (r.index < i) brister.push(`${r.rutt} står före viewAuth`);
  return brister;
}

/** Antalet rader för bolaget i varje skrivtabell. */
async function radantal(bolagId: string): Promise<Record<string, number>> {
  return withAdmin(async (c) => {
    const ut: Record<string, number> = {};
    for (const t of SKRIVTABELLER) {
      ut[t] = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE company_id=$1`, [bolagId])).rows[0]!.n;
    }
    return ut;
  });
}

/** En modulrutts adress för uppdraget N. */
const adress = (rutt: string): string => `/app/c/${Z.id}${rutt.split(' ')[1]!.replace(':projectId', N.projektId)}`;

describe('IN inloggningen', () => {
  const ROUTES = new URL('routes.ts', VYKATALOG);

  it('IN a modulrutterna i källtexten är exakt den slutna listan', () => {
    const kalla = readFileSync(ROUTES, 'utf8');
    expect(modulrutter(kalla).map((r) => r.rutt).sort()).toEqual([...MODULRUTTER].sort());
    // Negativ kontroll: en planterad rutt är en för mycket.
    const plant = `${kalla}\nviewRouter.get('/c/:companyId/projects/:projectId/extra', page(async () => {}));\n`;
    expect(modulrutter(plant)).toHaveLength(MODULRUTTER.length + 1);
  });

  it('IN b viewRouter.use(viewAuth) står en gång och före varje modulrutt', () => {
    const kalla = readFileSync(ROUTES, 'utf8');
    expect(sparrbrister(kalla)).toEqual([]);
    // Negativ kontroll: en modulrutt planterad före spärren fälls.
    const plant = `viewRouter.get('/c/:companyId/uppdrag/tidig', page(async () => {}));\n${kalla}`;
    expect(sparrbrister(plant)).toEqual(['GET /uppdrag/tidig står före viewAuth']);
  });

  it('IN c varje GET-adress utan inloggning leds till inloggningen och visar inte uppdraget', async () => {
    const adresser = [...MODULRUTTER.filter((r) => r.startsWith('GET ')).map(adress),
      `${adress('GET /projects/:projectId/leveranserna')}?lage=tabell`];
    expect(adresser).toHaveLength(14);
    for (const a of adresser) {
      const res = await api.get(a);
      expect(res.status, a).toBe(302);
      expect(res.headers.location ?? '', a).toMatch(/^\/app\/login/);
      expect(res.text.includes('Uppdrag N'), `${a}: uppdragets namn`).toBe(false);
      expect(res.text.includes('Avtal Uppdrag N'), `${a}: avtalets namn`).toBe(false);
    }
  });

  it('IN d varje POST-adress utan inloggning leds till inloggningen och skriver ingenting', async () => {
    const fore = await radantal(Z.id);
    const adresser = MODULRUTTER.filter((r) => r.startsWith('POST ')).map(adress);
    expect(adresser).toHaveLength(10);
    for (const a of adresser) {
      const res = await api.post(a).type('form').send({
        contract_id: N.contractId, handling: 'begar_bedomning', text: 'Utan inloggning', leverabel_kod: 'L1',
        lage: 'risk', signal_id: N.contractId,
      });
      expect(res.status, a).toBe(302);
      expect(res.headers.location ?? '', a).toMatch(/^\/app\/login/);
    }
    expect(await radantal(Z.id)).toEqual(fore);
  });

  it('IN e en människas token på en GET och agentens token på en POST är ingen webbsession', async () => {
    const laget = adress('GET /projects/:projectId/laget');
    const get = await api.get(laget).set(Z.auth);
    expect(get.status).toBe(302);
    expect(get.headers.location ?? '').toMatch(/^\/app\/login/);
    const fore = await radantal(Z.id);
    const post = await api.post(laget).set(Z.agent).type('form').send({ contract_id: N.contractId, text: 'Från agenten' });
    expect(post.status).toBe(302);
    expect(post.headers.location ?? '').toMatch(/^\/app\/login/);
    expect((await radantal(Z.id)).uppdrag_anteckning).toBe(fore.uppdrag_anteckning);
  });
});
