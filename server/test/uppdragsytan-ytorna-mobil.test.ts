// Story 6.5 (NFR-2, NFR-8, FR-21, FR-23, FR-39): modulens vyer i en RIKTIG
// webbläsare, med JavaScript avstängt, på telefonens och datorns bredd.
//
// Supertestprovet läser strängar i ett svar. En sida kan bära rätt sträng och
// ändå kräva ett skript, ha en knapp för liten för tummen, en fokusring som inte
// syns, en ikon som läses upp som skräp eller en tabell som drar hela sidan i
// sidled. RISKERNA, över undantagsvyn, listan och uppdragets sidor (V1–V10) och
// Signaler och Bedömning (V11–V12):
//
//  * **En sida som kräver skript** (JS): CSP:n förbjuder skript, ingen sida bär
//    `<script`, `<noscript` eller händelseattribut, allt innehåll syns, och
//    varje formulär postar till en rutt i tillåtelselistan och har en knapp.
//  * **Ett formulär som bara fungerar med skript** (FO): fem formulär skickas
//    utan JavaScript och möts av POST, 302 och en sida med 200, och utfallet
//    läses ur databasen.
//  * **En träffyta under 44 px eller en fokusring som inte syns** (TR).
//  * **En ikon som bär betydelsen ensam, eller en emoji** (IK).
//  * **En meny med noll eller två markeringar** (MK).
//  * **En sida som rullar i sidled på telefonen** (MB): breda tabeller rullar i
//    egen behållare, underlaget i undantagsvyn och på Signaler ryms, och David
//    avgör scope och sätter en bedömning på 390 px.
//
// Varje kontroll är en fristående funktion som returnerar en lista med brister,
// en rad per brist med vyn och elementet. Varje läsgrupp börjar med att plantera
// felet och se samma kontroll fälla det. Läsfallen står före skrivfallen, så att
// läsningen ser riggen orörd. Formen följer `uppdragsytan-undantagsvyn-mobil.test.ts`.
//
// Funktionerna som körs i sidan har inga inre namngivna funktioner: de skickas
// som text till webbläsaren och får bara använda sina argument och DOM:en.
//
// Skärmens bredd är layoutens visningsyta, `document.documentElement.clientWidth`,
// inte `window.innerWidth`. I telefonens kontext (`isMobile`) zoomar Chromium ut
// när innehållet är bredare än skärmen, och då växer `innerWidth` med innehållet
// (916 px med ett block på 900 px), så ett mått mot den kan aldrig fälla.
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { chromium, type Browser, type BrowserContext, type Locator, type Page, type Response } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app, withAdmin } from './helpers.js';
import { PASSWORD, femSlag, frisktUppdrag, nyttBolag, ok, svep, type Bolag, type FemSlag, type Uppdrag } from './undantagsvynRigg.js';

const MOBIL = { viewport: { width: 390, height: 844 }, javaScriptEnabled: false, hasTouch: true, isMobile: true };
const DATOR = { viewport: { width: 1280, height: 900 }, javaScriptEnabled: false };
type Kontextslag = typeof MOBIL | typeof DATOR;

let server: Server;
let bas: string;
let webblasare: Browser;
let Y: Bolag;
let fem: FemSlag;
/** S: friskt, med en tänd signal och avtalets parter, för skrivfallen. */
let S: Uppdrag;
let signalS: string;

interface Vy { namn: string; vag: string }
/** V1–V10: kriterium 1:s vyer. */
let VYER: Vy[];
/** V11 Signaler och V12 Bedömning för S: där scope avgörs och en bedömning sätts inne i uppdraget. */
let V11: Vy;
let V12: Vy;

const uppdragsbas = (u: Uppdrag): string => `/app/c/${Y.id}/projects/${u.projektId}`;

beforeAll(async () => {
  server = app.listen(0);
  await new Promise<void>((klar) => server.once('listening', () => klar()));
  bas = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  Y = await nyttBolag('Ytorna mobil');
  fem = await femSlag(Y);
  S = await frisktUppdrag(Y, 'Uppdrag S');
  signalS = (await ok(Y, 'tand_scopesignal', { contract_id: S.contractId, fras: 'en sak till' })).id as string;
  // Samma parter som `falltStatusbyte`, så att överlämningens mottagare är förifylld.
  await withAdmin((c) => c.query('UPDATE contracts SET godkannare=$1, godkannare_eskalering=$2 WHERE id=$3 AND company_id=$4',
    ['Styrgruppen', 'Eva Larsson (VD)', S.contractId, Y.id]));
  await svep(Y);

  const a = uppdragsbas(fem.a);
  VYER = [
    { namn: 'V1 undantagsvyn', vag: `/app/c/${Y.id}/uppdrag` },
    { namn: 'V2 uppdragslistan', vag: `/app/c/${Y.id}/uppdrag/lista` },
    { namn: 'V3 Läget', vag: `${a}/laget` },
    { namn: 'V4 Planen', vag: `${a}/planen` },
    { namn: 'V5 Leveranserna', vag: `${a}/leveranserna` },
    { namn: 'V6 Leveranserna (tabell)', vag: `${a}/leveranserna?lage=tabell` },
    { namn: 'V7 Pengarna', vag: `${a}/pengarna` },
    { namn: 'V8 Rapporterna', vag: `${a}/rapporterna` },
    { namn: 'V9 Kontraktet', vag: `${a}/kontraktet` },
    { namn: 'V10 Dokumenten', vag: `${a}/dokumenten` },
  ];
  V11 = { namn: 'V11 Signaler', vag: `${uppdragsbas(S)}/signaler` };
  V12 = { namn: 'V12 Bedömning', vag: `${uppdragsbas(S)}/bedomning` };

  webblasare = await chromium.launch();
}, 180_000);

afterAll(async () => {
  await webblasare?.close();
  server?.close();
});

const vy = (nummer: number): Vy => VYER[nummer - 1]!;

// --- Webbläsaren --------------------------------------------------------------

async function loggaIn(page: Page): Promise<void> {
  await page.goto(`${bas}/app/login`);
  await page.fill('input[name=email]', Y.user.email);
  await page.fill('input[name=password]', PASSWORD);
  await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
}

/** En inloggad sida i en egen kontext, som stängs efteråt. */
async function medSida<T>(slag: Kontextslag, gora: (page: Page, kontext: BrowserContext) => Promise<T>): Promise<T> {
  const kontext = await webblasare.newContext(slag);
  try {
    const page = await kontext.newPage();
    await loggaIn(page);
    return await gora(page, kontext);
  } finally {
    await kontext.close();
  }
}

/** Varje `main details` öppen, så att innehållet bakom en summary mäts (details fungerar utan skript). */
async function oppnaDetaljer(page: Page): Promise<void> {
  await page.$$eval('main details', (d) => {
    for (const x of d) x.setAttribute('open', '');
  });
}

/** Vyn öppnad: 200, och detaljerna öppna. */
async function oppna(page: Page, v: Vy): Promise<Response> {
  const svar = await page.goto(`${bas}${v.vag}`);
  expect(svar, v.namn).not.toBeNull();
  expect(svar!.status(), `${v.namn} gav ${svar!.status()}`).toBe(200);
  await oppnaDetaljer(page);
  return svar!;
}

/** Sidan rullar inte i sidled (mobilprovets B (1)). */
async function ingenSidledsrullning(page: Page, namn: string): Promise<void> {
  const bredd = await page.evaluate(() => ({
    dok: document.documentElement.scrollWidth,
    fonster: document.documentElement.clientWidth,
  }));
  expect(bredd.dok, `${namn} rullar i sidled vid ${bredd.fonster} px`).toBeLessThanOrEqual(bredd.fonster + 1);
}

/** Ett elements träffyta är minst 44 × 44 px (mobilprovets B (2)). */
async function minst44(element: Locator, namn: string): Promise<void> {
  const ruta = await element.boundingBox();
  expect(ruta, `${namn} syns inte`).not.toBeNull();
  expect(ruta!.width, `${namn} är ${ruta!.width} px bred`).toBeGreaterThanOrEqual(44);
  expect(ruta!.height, `${namn} är ${ruta!.height} px hög`).toBeGreaterThanOrEqual(44);
}

interface Skickat { metod: string; status: number; sista: number; adress: string }

/** Klicket skickar formuläret: begäran före redirecten, dess status och sidan som landade. */
async function skicka(page: Page, knapp: Locator): Promise<Skickat> {
  const [svar] = await Promise.all([page.waitForNavigation(), knapp.click()]);
  expect(svar, 'klicket ledde ingenstans').not.toBeNull();
  const fore = svar!.request().redirectedFrom();
  expect(fore, 'sidan kom utan redirect').not.toBeNull();
  return {
    metod: fore!.method(),
    status: (await fore!.response())?.status() ?? 0,
    sista: svar!.status(),
    adress: new URL(svar!.url()).pathname,
  };
}

// --- Kontrollerna -------------------------------------------------------------

/** JS a: inget skript, ingen noscript och inga händelseattribut i `<main>`. Läser svarets HTML. */
function skriptbrister(namn: string, html: string): string[] {
  const brister: string[] = [];
  if (/<script/i.test(html)) brister.push(`${namn}: <script`);
  if (/<noscript/i.test(html)) brister.push(`${namn}: <noscript`);
  const i = html.indexOf('<main');
  const j = html.indexOf('</main>', i);
  const main = i === -1 ? '' : html.slice(i, j === -1 ? undefined : j);
  for (const m of main.matchAll(/<[a-z][^>]*\s(on[a-z]+)\s*=/gi)) brister.push(`${namn}: ${m[1]!.toLowerCase()}=`);
  return brister;
}

interface Formular { method: string; action: string; knappar: number }

/** JS c: formulären i `<main>`, som webbläsaren ser dem. */
async function formular(page: Page): Promise<Formular[]> {
  return page.$$eval('main form', (f) => f.map((x) => ({
    method: (x.getAttribute('method') ?? 'get').toLowerCase(),
    action: x.getAttribute('action') ?? '',
    knappar: Array.from(x.querySelectorAll('button')).filter((k) => {
      const typ = k.getAttribute('type');
      return typ === null || typ === 'submit';
    }).length,
  })));
}

/** JS c: varje formulär postar, till en rutt i tillåtelselistan, och har en knapp. */
function formularbrister(namn: string, lista: readonly Formular[], tillatna: ReadonlySet<string>): string[] {
  const brister: string[] = [];
  for (const f of lista) {
    const vag = new URL(f.action, 'http://127.0.0.1').pathname;
    if (f.method !== 'post') brister.push(`${namn}: ${vag} med ${f.method}`);
    if (!tillatna.has(vag)) brister.push(`${namn}: ${vag} utanför tillåtelselistan`);
    if (f.knappar === 0) brister.push(`${namn}: ${vag} utan knapp`);
  }
  return brister;
}

/** Kriterium 1:s tillåtelselista: de fem POST-rutterna, med bolagets och uppdragens id. */
function tillatelselistan(): ReadonlySet<string> {
  const uppdrag = [fem.a, fem.b, S].map(uppdragsbas);
  return new Set([`/app/c/${Y.id}/uppdrag`, ...uppdrag.flatMap((u) =>
    [`${u}/laget`, `${u}/statusforslag`, `${u}/leverabel/paborja`, `${u}/leverabel/godkann`])]);
}

/** JS b (i sidan): exakt en synlig h1 i `<main>`, och varje h2 och h3 syns eller står under aria-hidden. */
function rubrikbrister(namn: string): string[] {
  const brister: string[] = [];
  const main = document.querySelector('main');
  if (main === null) return [`${namn}: <main> saknas`];
  const h1 = Array.from(main.querySelectorAll('h1'));
  if (h1.length !== 1) brister.push(`${namn}: ${h1.length} h1`);
  for (const h of [...h1, ...Array.from(main.querySelectorAll('h2, h3'))]) {
    const r = h.getBoundingClientRect();
    const syns = r.width > 0 && r.height > 0 && getComputedStyle(h).visibility !== 'hidden';
    if (!syns && h.closest('[aria-hidden="true"]') === null) {
      brister.push(`${namn}: ${h.tagName.toLowerCase()} «${(h.textContent ?? '').trim()}» syns inte`);
    }
  }
  return brister;
}

/** TR a–b (i sidan): varje synlig länk och knapp i `<main>` är minst 44 × 44, och en osynlig står under aria-hidden. */
function traffytebrister(namn: string): string[] {
  const brister: string[] = [];
  for (const e of Array.from(document.querySelectorAll('main a, main button'))) {
    const r = e.getBoundingClientRect();
    const text = ((e.textContent ?? '').replace(/\s+/g, ' ').trim() || e.getAttribute('aria-label') || e.tagName).slice(0, 60);
    if (r.width === 0 || r.height === 0 || getComputedStyle(e).visibility === 'hidden') {
      if (e.closest('[aria-hidden="true"]') === null) brister.push(`${namn}: «${text}» syns inte`);
    } else if (r.width < 44 || r.height < 44) {
      brister.push(`${namn}: «${text}» ${+r.width.toFixed(1)}×${+r.height.toFixed(1)}`);
    }
  }
  return brister;
}

/** TR c–d: Tab till första `a` eller `button` i `<main>`; fokusringen är solid, minst 2 px och i `var(--focus)`. */
async function fokusbrister(page: Page, namn: string, tagg: 'A' | 'BUTTON'): Promise<string[]> {
  let iMain = false;
  for (let i = 0; i < 200 && !iMain; i++) {
    await page.keyboard.press('Tab');
    iMain = await page.evaluate((t) => {
      const e = document.activeElement;
      return e !== null && e.tagName === t && e.closest('main') !== null;
    }, tagg);
  }
  if (!iMain) return [`${namn}: Tab når aldrig ${tagg.toLowerCase()} i <main>`];
  const s = await page.evaluate(() => {
    const e = document.activeElement as HTMLElement;
    const stil = getComputedStyle(e);
    const prov = document.createElement('span');
    prov.style.color = 'var(--focus)';
    document.body.appendChild(prov);
    const focus = getComputedStyle(prov).color;
    prov.remove();
    return { stil: stil.outlineStyle, bredd: parseFloat(stil.outlineWidth), farg: stil.outlineColor, focus };
  });
  const fel: string[] = [];
  if (s.stil !== 'solid') fel.push(`kontur ${s.stil}`);
  if (!(s.bredd >= 2)) fel.push(`bredd ${s.bredd} px`);
  if (s.farg !== s.focus) fel.push(`färg ${s.farg}, inte ${s.focus}`);
  return fel.length === 0 ? [] : [`${namn}: ${tagg.toLowerCase()} i <main>: ${fel.join(', ')}`];
}

/** IK a (i sidan): svg i krom är dold; svg i `<main>` är dold eller en namngiven bild. */
function svgbrister(namn: string): string[] {
  const brister: string[] = [];
  for (const s of Array.from(document.querySelectorAll('header svg'))) {
    if (s.getAttribute('aria-hidden') !== 'true') brister.push(`${namn}: svg i <header> utan aria-hidden`);
  }
  for (const s of Array.from(document.querySelectorAll('main svg'))) {
    const dold = s.getAttribute('aria-hidden') === 'true';
    const bild = s.getAttribute('role') === 'img' && (s.getAttribute('aria-label') ?? '').trim() !== '';
    if (!dold && !bild) brister.push(`${namn}: svg i <main> utan aria-hidden eller namn`);
  }
  return brister;
}

/** IK b (i sidan): varje glyf är dold för skärmläsaren, och ordet bredvid bär betydelsen. */
function glyfbrister(namn: string): string[] {
  const brister: string[] = [];
  for (const g of Array.from(document.querySelectorAll('.chip__i, .ai-markning__i, [data-ikon]'))) {
    const glyf = (g.textContent ?? '').trim();
    if (g.getAttribute('aria-hidden') !== 'true') brister.push(`${namn}: glyfen «${glyf}» utan aria-hidden`);
    const ord = (g.parentElement?.textContent ?? '').replace(g.textContent ?? '', '').trim();
    if (ord === '') brister.push(`${namn}: glyfen «${glyf}» utan ord`);
  }
  return brister;
}

/** IK c: emoji är en ändlig mängd (Beslutslogg 9); husets textglyfer ligger utanför. */
function emojibrister(namn: string, html: string): string[] {
  return /[\u{1F000}-\u{1FAFF}\u{FE0F}]/u.test(html) ? [`${namn}: emoji`] : [];
}

/** MK a (i sidan): markeringen läst ur DOM:en, med samma regler som markeringsprovet. */
function markeringsbrister(namn: string): string[] {
  const brister: string[] = [];
  if (document.querySelectorAll('[aria-current="location"]').length > 0) brister.push(`${namn}: aria-current="location"`);
  const hel = document.querySelectorAll('details.navmenu [aria-current="page"]').length;
  if (hel !== 1) brister.push(`${namn}: helmenyn har ${hel} page`);
  const snabb = document.querySelectorAll('div.nav__quick [aria-current="page"]').length;
  if (snabb !== 1) brister.push(`${namn}: snabbraden har ${snabb} page`);
  for (const sub of Array.from(document.querySelectorAll('nav.subnav'))) {
    const n = sub.querySelectorAll('[aria-current="page"]').length;
    if (n !== 1) brister.push(`${namn}: en .subnav har ${n} page`);
  }
  if (document.querySelectorAll('.nav--konto [aria-current]').length > 0) brister.push(`${namn}: kontoraden bär aria-current`);
  if (document.querySelectorAll('.smula [aria-current]').length > 0) brister.push(`${namn}: brödsmulan bär aria-current`);
  const smulor = Array.from(document.querySelectorAll('.smula'));
  if (smulor.length !== 1) brister.push(`${namn}: ${smulor.length} brödsmulor`);
  for (const s of smulor) {
    if (s.lastElementChild?.tagName !== 'B') brister.push(`${namn}: brödsmulans sista led är ${s.lastElementChild?.tagName ?? 'tomt'}`);
  }
  return brister;
}

/** MB a (i sidan): sidan rullar inte i sidled, och en bred tabell rullar i en egen behållare inne i `<main>`. */
function breddbrister(namn: string): string[] {
  const brister: string[] = [];
  const fonster = document.documentElement.clientWidth;
  const dok = document.documentElement.scrollWidth;
  if (dok > fonster + 1) brister.push(`${namn}: sidan rullar i sidled (${dok} px)`);
  const main = document.querySelector('main');
  for (const t of Array.from(document.querySelectorAll('main table'))) {
    const bredd = t.getBoundingClientRect().width;
    if (t.parentElement === null || bredd <= t.parentElement.clientWidth + 1) continue;
    let rullar = false;
    for (let f: HTMLElement | null = t.parentElement; f !== null && f !== main && !rullar; f = f.parentElement) {
      const x = getComputedStyle(f).overflowX;
      rullar = (x === 'auto' || x === 'scroll') && f.scrollWidth > f.clientWidth && f.getBoundingClientRect().right <= fonster + 1;
    }
    if (!rullar) {
      const rubrik = (t.querySelector('th')?.textContent ?? '').trim();
      brister.push(`${namn}: en tabell på ${Math.round(bredd)} px rullar inte i egen behållare${rubrik ? ` («${rubrik}»)` : ''}`);
    }
  }
  return brister;
}

/** MB b (i sidan): varje post i undantagsvyn slutar innanför skärmen, och inget fält i den är avklippt. */
function postbrister(namn: string): string[] {
  const brister: string[] = [];
  const fonster = document.documentElement.clientWidth;
  const poster = Array.from(document.querySelectorAll('article[id^="post-"]'));
  if (poster.length === 0) brister.push(`${namn}: inga poster`);
  for (const p of poster) {
    if (p.getBoundingClientRect().right > fonster + 1) brister.push(`${namn}: ${p.id} slutar utanför skärmen`);
    for (const dd of Array.from(p.querySelectorAll('dd[data-falt]'))) {
      if (dd.scrollWidth > dd.clientWidth + 1) brister.push(`${namn}: ${p.id} fältet ${dd.getAttribute('data-falt')} är avklippt`);
    }
  }
  return brister;
}

/** MB b (i sidan): signalens fras och raden med underlaget slutar innanför skärmen. Ett par, eftersom sidan tar ett argument. */
function frasbrister([namn, fras]: [string, string]): string[] {
  const fonster = document.documentElement.clientWidth;
  const p = Array.from(document.querySelectorAll('main p')).find((x) => (x.textContent ?? '').includes(fras));
  if (p === undefined) return [`${namn}: frasen ${fras} saknas`];
  const brister: string[] = [];
  for (const e of [p, p.nextElementSibling, p.parentElement]) {
    if (e !== null && e.getBoundingClientRect().right > fonster + 1) {
      brister.push(`${namn}: «${(e.textContent ?? '').trim().slice(0, 40)}» slutar utanför skärmen`);
    }
  }
  return brister;
}

/** Läs varje vy i en kontext och samla kontrollens brister. */
async function overVyerna(slag: Kontextslag, vyer: readonly Vy[], kontroll: (page: Page, v: Vy) => Promise<string[]>): Promise<string[]> {
  return medSida(slag, async (page) => {
    const brister: string[] = [];
    for (const v of vyer) {
      await oppna(page, v);
      brister.push(...await kontroll(page, v));
    }
    return brister;
  });
}

// ---------------------------------------------------------------------------
// JS — utan JavaScript (DATOR)
// ---------------------------------------------------------------------------

describe('JS sidorna utan JavaScript', () => {
  it('JS 0 kontrollerna fäller ett planterat skript, en onclick och tre felaktiga formulär', () => {
    const sida = '<html><body><main><script>x()</script><button onclick="x()">k</button></main></body></html>';
    expect(skriptbrister('plant', sida)).toEqual(['plant: <script', 'plant: onclick=']);
    const tillatna = new Set(['/app/c/y/uppdrag']);
    expect(formularbrister('plant', [
      { method: 'get', action: '/app/c/y/uppdrag', knappar: 1 },
      { method: 'post', action: '/app/annat', knappar: 1 },
      { method: 'post', action: '/app/c/y/uppdrag', knappar: 0 },
    ], tillatna)).toEqual(['plant: /app/c/y/uppdrag med get', 'plant: /app/annat utanför tillåtelselistan', 'plant: /app/c/y/uppdrag utan knapp']);
  });

  it('JS a V1–V10: CSP:n förbjuder skript, och ingen sida bär skript, noscript eller händelseattribut', async () => {
    const brister = await medSida(DATOR, async (page) => {
      const fel: string[] = [];
      for (const v of VYER) {
        const svar = await oppna(page, v);
        const csp = svar.headers()['content-security-policy'] ?? '';
        if (!csp.includes("script-src 'none'")) fel.push(`${v.namn}: CSP utan script-src 'none'`);
        fel.push(...skriptbrister(v.namn, await svar.text()));
      }
      // Vyerna är Lägets egen undermeny: listan och menyn kan inte glida isär.
      await oppna(page, vy(3));
      const undermenyn = await page.$$eval('nav.subnav a', (a) => a.map((x) => x.getAttribute('href') ?? ''));
      const sidor: Array<[string, number]> = [['laget', 3], ['planen', 4], ['leveranserna', 5], ['pengarna', 7],
        ['rapporterna', 8], ['kontraktet', 9], ['dokumenten', 10]];
      for (const [slug, n] of sidor) {
        const lank = undermenyn.filter((h) => h.endsWith(`/${slug}`));
        if (lank.length !== 1 || lank[0] !== vy(n).vag) fel.push(`${vy(n).namn}: inte Lägets länk ${slug} (${lank.join(', ')})`);
      }
      if (vy(6).vag !== `${vy(5).vag}?lage=tabell`) fel.push('V6 är inte Leveransernas tabelläge');
      return fel;
    });
    expect(brister).toEqual([]);
  }, 120_000);

  it('JS b V1–V10 med JavaScript avstängt: exakt en synlig h1, och varje h2 och h3 i <main> syns', async () => {
    // Kanon visar ibland samma sak i två former och döljer den ena med en
    // mediefråga (Planens datumlista under 641 px, tidslinjen över). En sådan
    // rubrik ska synas på telefonens bredd. Ingen rubrik tas ur mätningen: varje
    // rubrik som varken syns på datorn eller på telefonen är en brist, och h1
    // mäts fullt ut på datorn.
    const dator = await overVyerna(DATOR, VYER, async (page, v) => page.evaluate(rubrikbrister, v.namn));
    const telefon = await overVyerna(MOBIL, VYER, async (page, v) => page.evaluate(rubrikbrister, v.namn));
    expect(dator.filter((b) => /: (\d+ h1$|h1 «)/.test(b) || telefon.includes(b))).toEqual([]);
  }, 120_000);

  it('JS c V1–V10: varje formulär postar till en rutt i tillåtelselistan och har en knapp', async () => {
    const tillatna = tillatelselistan();
    const atgarder = new Set<string>();
    const brister = await overVyerna(DATOR, VYER, async (page, v) => {
      const lista = await formular(page);
      for (const f of lista) atgarder.add(new URL(f.action, 'http://127.0.0.1').pathname);
      return formularbrister(v.namn, lista, tillatna);
    });
    expect(brister).toEqual([]);
    const union = [...atgarder];
    expect(union, union.join(' | ')).toContain(`/app/c/${Y.id}/uppdrag`);
    expect(union.some((a) => a.endsWith('/laget')), union.join(' | ')).toBe(true);
    expect(union.some((a) => a.endsWith('/leverabel/paborja')), union.join(' | ')).toBe(true);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// TR — träffytan och fokusringen
// ---------------------------------------------------------------------------

describe('TR träffytan 44 px och fokusringen', () => {
  it('TR 0 kontrollerna fäller en planterad knapp på 20 px och en fokusregel utan kontur', async () => {
    await medSida(MOBIL, async (page) => {
      await oppna(page, vy(3));
      const fore = await page.evaluate(traffytebrister, 'V3');
      await page.evaluate(() => {
        document.querySelector('main')!.insertAdjacentHTML('beforeend',
          '<button style="min-width:0;min-height:0;width:20px;height:20px;padding:0">x</button>');
      });
      expect(await page.evaluate(traffytebrister, 'V3')).toEqual([...fore, 'V3: «x» 20×20']);
    });
    await medSida(DATOR, async (page) => {
      await oppna(page, vy(3));
      await page.evaluate(() => {
        document.head.insertAdjacentHTML('beforeend', '<style>main a:focus-visible{outline:none}</style>');
      });
      const brister = await fokusbrister(page, 'V3', 'A');
      expect(brister, brister.join(' | ')).toHaveLength(1);
    });
  }, 120_000);

  it('TR a V1–V10 på 390 px: varje synlig länk och knapp i <main> är minst 44 × 44', async () => {
    const brister = await overVyerna(MOBIL, VYER, async (page, v) => page.evaluate(traffytebrister, v.namn));
    expect(brister).toEqual([]);
  }, 120_000);

  it('TR b V1–V10 på 1280 px: varje synlig länk och knapp i <main> är minst 44 × 44', async () => {
    const brister = await overVyerna(DATOR, VYER, async (page, v) => page.evaluate(traffytebrister, v.namn));
    expect(brister).toEqual([]);
  }, 120_000);

  it('TR c V1–V10: Tab till första länken i <main> ger en solid kontur på minst 2 px i var(--focus)', async () => {
    const brister = await overVyerna(DATOR, VYER, async (page, v) => fokusbrister(page, v.namn, 'A'));
    expect(brister).toEqual([]);
  }, 120_000);

  it('TR d V1, V3 och V5: samma för första knappen i <main>', async () => {
    const brister = await overVyerna(DATOR, [vy(1), vy(3), vy(5)], async (page, v) => fokusbrister(page, v.namn, 'BUTTON'));
    expect(brister).toEqual([]);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// IK — ikonerna (MOBIL)
// ---------------------------------------------------------------------------

describe('IK ikonerna', () => {
  it('IK 0 kontrollerna fäller en svg utan aria-hidden, en glyf utan aria-hidden, en glyf utan ord och en emoji', async () => {
    await medSida(MOBIL, async (page) => {
      await oppna(page, vy(3));
      const svg = await page.evaluate(svgbrister, 'V3');
      const glyf = await page.evaluate(glyfbrister, 'V3');
      expect(emojibrister('V3', await page.content())).toEqual([]);
      await page.evaluate(([emoji]) => {
        document.querySelector('header')!.insertAdjacentHTML('beforeend', '<svg width="8" height="8"></svg>');
        document.querySelector('main')!.insertAdjacentHTML('beforeend',
          '<span class="chip"><span class="chip__i">★</span>ord</span>'
          + '<span class="chip"><span class="chip__i" aria-hidden="true">★</span></span>'
          + `<p>${emoji}</p>`);
      }, ['\u{1F389}']);
      expect(await page.evaluate(svgbrister, 'V3')).toEqual([...svg, 'V3: svg i <header> utan aria-hidden']);
      expect(await page.evaluate(glyfbrister, 'V3')).toEqual([...glyf, 'V3: glyfen «★» utan aria-hidden', 'V3: glyfen «★» utan ord']);
      expect(emojibrister('V3', await page.content())).toEqual(['V3: emoji']);
    });
  }, 120_000);

  it('IK a V1–V10: svg i krom är dold, och svg i <main> är dold eller en namngiven bild', async () => {
    const brister = await overVyerna(MOBIL, VYER, async (page, v) => page.evaluate(svgbrister, v.namn));
    expect(brister).toEqual([]);
  }, 120_000);

  it('IK b V1–V10: varje glyf är dold för skärmläsaren, och ordet bredvid bär betydelsen', async () => {
    const brister = await overVyerna(MOBIL, VYER, async (page, v) => page.evaluate(glyfbrister, v.namn));
    expect(brister).toEqual([]);
  }, 120_000);

  it('IK c V1–V10: ingen emoji i sidans HTML', async () => {
    const brister = await overVyerna(MOBIL, VYER, async (page, v) => emojibrister(v.namn, await page.content()));
    expect(brister).toEqual([]);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// MK — markeringen i DOM:en (DATOR)
// ---------------------------------------------------------------------------

describe('MK markeringen', () => {
  it('MK a V1–V10: en page per meny, ingen location, och brödsmulans sista led är ingen länk', async () => {
    const brister = await overVyerna(DATOR, VYER, async (page, v) => page.evaluate(markeringsbrister, v.namn));
    expect(brister).toEqual([]);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// MB — 390 px, läsningen (MOBIL)
// ---------------------------------------------------------------------------

describe('MB telefonen, läsningen', () => {
  it('MB 0 kontrollen fäller en bred tabell direkt i <main> och godtar samma tabell i .table-wrap', async () => {
    const tabell = '<table style="width:900px"><tbody><tr><td>x</td></tr></tbody></table>';
    await medSida(MOBIL, async (page) => {
      await oppna(page, vy(3));
      expect(await page.evaluate(breddbrister, 'V3')).toEqual([]);
      await page.evaluate((t) => document.querySelector('main')!.insertAdjacentHTML('beforeend', t), tabell);
      expect(await page.evaluate(breddbrister, 'V3')).toEqual([
        expect.stringMatching(/^V3: sidan rullar i sidled/),
        'V3: en tabell på 900 px rullar inte i egen behållare',
      ]);
      await oppna(page, vy(3));
      await page.evaluate((t) => document.querySelector('main')!.insertAdjacentHTML('beforeend',
        `<div class="table-wrap">${t}</div>`), tabell);
      expect(await page.evaluate(breddbrister, 'V3')).toEqual([]);
    });
  }, 120_000);

  it('MB a V1–V12: ingen sidledsrullning, och varje bred tabell rullar i egen behållare', async () => {
    const brister = await overVyerna(MOBIL, [...VYER, V11, V12], async (page, v) => page.evaluate(breddbrister, v.namn));
    expect(brister).toEqual([]);
  }, 120_000);

  it('MB b underlaget: varje post och fält i undantagsvyn, och signalens rad på Signaler, ryms på 390 px', async () => {
    const brister = await medSida(MOBIL, async (page) => {
      await oppna(page, vy(1));
      const fel = await page.evaluate(postbrister, 'V1');
      await oppna(page, V11);
      fel.push(...await page.evaluate(frasbrister, [V11.namn, '”en sak till”'] as [string, string]));
      return fel;
    });
    expect(brister).toEqual([]);
  }, 120_000);

  it('MB e Lägets länk «Avgör i undantagsvyn» är minst 44 px och landar på postens ankare innanför skärmen', async () => {
    await medSida(MOBIL, async (page) => {
      await oppna(page, vy(3));
      const lank = page.locator(`main a[href$="#post-${fem.baselineandring}"]`, { hasText: 'Avgör i undantagsvyn' });
      await minst44(lank, '«Avgör i undantagsvyn»');
      await Promise.all([page.waitForNavigation(), lank.click()]);
      const adress = new URL(page.url());
      expect(`${adress.pathname}${adress.hash}`).toBe(`/app/c/${Y.id}/uppdrag#post-${fem.baselineandring}`);
      const kant = await page.evaluate((id) => ({
        hoger: document.getElementById(id)?.getBoundingClientRect().right ?? Infinity,
        fonster: document.documentElement.clientWidth,
      }), `post-${fem.baselineandring}`);
      expect(kant.hoger, 'posten slutar utanför skärmen').toBeLessThanOrEqual(kant.fonster + 1);
    });
  }, 120_000);
});

// ---------------------------------------------------------------------------
// FO — formulären i webbläsaren, utan JavaScript (MOBIL, uppdraget S)
// ---------------------------------------------------------------------------

/** L1:s läge i registret för S. */
async function l1Status(): Promise<string | undefined> {
  return withAdmin(async (c) => (await c.query<{ status: string }>(
    "SELECT status FROM uppdrag_leverabel WHERE contract_id=$1 AND company_id=$2 AND kod='L1'", [S.contractId, Y.id],
  )).rows[0]?.status);
}

describe('FO formulären skickas utan JavaScript', () => {
  it('FO a Läget: «Begär ny bedömning» ger POST, 302, Läget med 200 och en begäran', async () => {
    await medSida(MOBIL, async (page) => {
      await page.goto(`${bas}${uppdragsbas(S)}/laget`);
      const r = await skicka(page, page.locator('main button', { hasText: 'Begär ny bedömning' }));
      expect(r).toEqual({ metod: 'POST', status: 302, sista: 200, adress: `${uppdragsbas(S)}/laget` });
    });
    const n = await withAdmin(async (c) => (await c.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM uppdrag_bedomningsbegaran WHERE contract_id=$1 AND company_id=$2', [S.contractId, Y.id],
    )).rows[0]!.n);
    expect(n).toBe(1);
  }, 120_000);

  it('FO b Läget: anteckningen ger POST, 302, Läget med 200 och raden med texten', async () => {
    await medSida(MOBIL, async (page) => {
      await page.goto(`${bas}${uppdragsbas(S)}/laget`);
      await page.fill('#anteckning-text', 'Anteckning från telefonen');
      const r = await skicka(page, page.locator('main button', { hasText: 'Lägg till' }));
      expect(r).toEqual({ metod: 'POST', status: 302, sista: 200, adress: `${uppdragsbas(S)}/laget` });
    });
    const rader = await withAdmin(async (c) => (await c.query<{ text: string }>(
      'SELECT "text" FROM uppdrag_anteckning WHERE contract_id=$1 AND company_id=$2', [S.contractId, Y.id],
    )).rows);
    expect(rader).toEqual([{ text: 'Anteckning från telefonen' }]);
  }, 120_000);

  it('FO c Leveranserna: «Påbörja leverabel L1» ger POST, 302, uppdraget med 200 och L1 pågår', async () => {
    await medSida(MOBIL, async (page) => {
      await page.goto(`${bas}${uppdragsbas(S)}/leveranserna`);
      const r = await skicka(page, page.locator('main button[aria-label="Påbörja leverabel L1"]'));
      expect(r).toEqual({ metod: 'POST', status: 302, sista: 200, adress: uppdragsbas(S) });
    });
    expect(await l1Status()).toBe('pagar');
  }, 120_000);

  it('FO d Leveranserna: överlämningen av L1 ger POST, 302, uppdraget med 200 och L1 levererad med en händelse', async () => {
    await medSida(MOBIL, async (page) => {
      await page.goto(`${bas}${uppdragsbas(S)}/leveranserna`);
      await oppnaDetaljer(page);
      const knapp = 'button[aria-label="Registrera överlämning av leverabel L1"]';
      const form = page.locator('main form', { has: page.locator(knapp) });
      await form.locator('select[name="handling_sort"]').selectOption('mejl');
      await form.locator('input[name="handling_id"]').fill('<ytorna-L1@nvr.se>');
      await form.locator('input[name="handling_kalla"]').fill('gmail:locollabs');
      const r = await skicka(page, form.locator(knapp));
      expect(r).toEqual({ metod: 'POST', status: 302, sista: 200, adress: uppdragsbas(S) });
    });
    expect(await l1Status()).toBe('levererad');
    const n = await withAdmin(async (c) => (await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM uppdrag_leverabel_handelse h JOIN uppdrag_leverabel l ON l.id = h.leverabel_id
        WHERE h.company_id=$1 AND l.contract_id=$2 AND l.kod='L1' AND h.till='levererad'`, [Y.id, S.contractId],
    )).rows[0]!.n);
    expect(n).toBe(1);
  }, 120_000);

  it('FO e Leveranserna: «Godkänn leverabel L1» med kanalen mejl ger POST, 302, uppdraget med 200 och L1 godkänd', async () => {
    await medSida(MOBIL, async (page) => {
      await page.goto(`${bas}${uppdragsbas(S)}/leveranserna`);
      const knapp = 'button[aria-label="Godkänn leverabel L1"]';
      const form = page.locator('main form', { has: page.locator(knapp) });
      await form.locator('select[name="kanal"]').selectOption('mejl');
      const r = await skicka(page, form.locator(knapp));
      expect(r).toEqual({ metod: 'POST', status: 302, sista: 200, adress: uppdragsbas(S) });
    });
    expect(await l1Status()).toBe('godkand');
  }, 120_000);
});

// ---------------------------------------------------------------------------
// MB — 390 px, scope och bedömning (MOBIL, uppdraget S)
// ---------------------------------------------------------------------------

describe('MB telefonen, scope och bedömning', () => {
  it('MB c Signaler: Innanför är minst 44 px och ger POST, 302, 200 och ett avgörande, utan sidledsrullning', async () => {
    await medSida(MOBIL, async (page) => {
      await oppna(page, V11);
      await ingenSidledsrullning(page, `${V11.namn} före`);
      // Story 7.1: Innanför är en knapp med värde i avgörandets gemensamma formulär.
      const knapp = page.locator(
        `main form:has(input[name="signal_id"][value="${signalS}"]) button[name="avgjord"][value="innanfor"]`);
      await minst44(knapp, 'Innanför');
      const r = await skicka(page, knapp);
      expect(r).toEqual({ metod: 'POST', status: 302, sista: 200, adress: V11.vag });
      await ingenSidledsrullning(page, `${V11.namn} efter`);
    });
    const rader = await withAdmin(async (c) => (await c.query<{ avgorande: string }>(
      'SELECT avgorande FROM uppdrag_scopeavgorande WHERE signal_id=$1 AND company_id=$2', [signalS, Y.id],
    )).rows);
    expect(rader).toEqual([{ avgorande: 'innanfor' }]);
  }, 120_000);

  it('MB d Bedömning: Risk med «Sätt bedömningen» (minst 44 px) ger POST, 302, 200 och en mänsklig rad, utan sidledsrullning', async () => {
    await medSida(MOBIL, async (page) => {
      await oppna(page, V12);
      await ingenSidledsrullning(page, `${V12.namn} före`);
      await page.fill('input[name="period_start"]', '2026-10-01');
      await page.fill('input[name="period_slut"]', '2026-10-31');
      await page.locator('main label:has(input[name="lage"][value="risk"])').click();
      const knapp = page.locator('main button', { hasText: 'Sätt bedömningen' });
      await minst44(knapp, '«Sätt bedömningen»');
      const r = await skicka(page, knapp);
      expect(r).toEqual({ metod: 'POST', status: 302, sista: 200, adress: V12.vag });
      await ingenSidledsrullning(page, `${V12.namn} efter`);
    });
    const rader = await withAdmin(async (c) => (await c.query<{ lage: string; satt_av_manniska: boolean }>(
      'SELECT lage, satt_av_manniska FROM uppdrag_bedomning WHERE contract_id=$1 AND company_id=$2', [S.contractId, Y.id],
    )).rows);
    expect(rader).toEqual([{ lage: 'risk', satt_av_manniska: true }]);
  }, 120_000);
});
