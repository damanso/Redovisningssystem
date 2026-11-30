// Story 7.6 (FR-25): menyn i generatorns form.
//
// Risken: kopian av navigationskontraktet står före synken i bygget, så
// menyposten *Affärer* går inte att se på den verkliga kopian förrän generatorn
// i Davids valv körts och spridningen gjorts. Utan ett bevis i förväg vet ingen
// att menyn visar och markerar posten rätt när den väl kommer.
//
// Lagren: sidan genom hela stacken mot Postgres, där bara läsningen av kopian
// byts. Kontraktsmodulen läser kopian på ett enda ställe, och menyn räknas bara
// ur den. M0 prövar sömmen själv, så att en läsning som inte byts syns direkt och
// inte som ett falskt grönt menyprov. Ingen produktionsfil ändras, och kopian
// skrivs aldrig.
import supertest from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { helaKontraktet } from '../src/http/view/kontrakt.js';
import {
  AFFARSMALL,
  affarsbrister,
  huvudmenyn,
  kopiansLage,
  menybrister,
  type Kontraktet,
} from './affarsmenyRigg.js';
import { app, createCompany, registerUser } from './helpers.js';

// Sömmen: kontraktsmodulen läser kopian med `readFileSync` ur `node:fs`, och
// det är den enda läsning som byts. När sökvägen slutar på kontraktets filnamn
// i katalogen kontrakt ger läsningen generatorns form, byggd i minnet ur
// kopians eget innehåll; allt annat går till originalet. `vi.mock` lyfts före
// importerna, så fabriken läser inga variabler från toppnivån och importerar
// riggen själv. Varje provfil har egna modulinstanser, så kontraktsmodulens
// cache är ny här och grannfilerna läser den riktiga kopian.
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>();
  const { generatorsForm } = await import('./affarsmenyRigg.js');
  const lasOriginalet = original.readFileSync as (...argument: unknown[]) => string | Buffer;
  const readFileSync = ((sokvag: unknown, ...resten: unknown[]) => {
    const innehall = lasOriginalet(sokvag, ...resten);
    if (!String(sokvag).endsWith('/kontrakt/navigation.v1.json')) return innehall;
    const form = JSON.stringify(generatorsForm(JSON.parse(String(innehall))));
    return typeof innehall === 'string' ? form : Buffer.from(form);
  }) as typeof original.readFileSync;
  return { ...original, default: { ...original, readFileSync }, readFileSync };
});

const LOSENORD = 'mycket-hemligt-losen-123';

/**
 * Kontraktet som kontraktsmodulen läst. Modulens typ bär bara de fält den själv
 * läser, men värdet är hela JSON:en, så riggens typ gäller för det.
 */
const modulensKontrakt = (): Kontraktet => helaKontraktet() as unknown as Kontraktet;

/** Affärspostens id i modulens kontrakt — genom mallen, aldrig genom id:t. */
function postensId(): string {
  const post = modulensKontrakt().destinations.find((d) => d.canonical_url.template === AFFARSMALL);
  expect(post, `ingen destination har mallen ${AFFARSMALL} i kontraktet som menyn läser`).toBeDefined();
  return post!.id;
}

type Webbagent = ReturnType<typeof supertest.agent>;

/** En webbläsaragent inloggad i vyn, som crm-deals gör. */
async function inloggad(epost: string): Promise<Webbagent> {
  const ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: epost, password: LOSENORD });
  expect(login.status, login.text.slice(0, 500)).toBe(302);
  return ua;
}

/** Sidans text, med status 200 och sidans början i meddelandet. */
async function hamta(ua: Webbagent, vag: string): Promise<string> {
  const svar = await ua.get(vag);
  expect(svar.status, svar.text.slice(0, 500)).toBe(200);
  return svar.text;
}

/** Menypanelen: från `navmenu__grid` till `</details>`. */
function panelen(meny: string): string {
  const start = meny.indexOf('navmenu__grid');
  const slut = meny.indexOf('</details>', start);
  expect(start, 'huvudmenyn saknar panelen').toBeGreaterThan(-1);
  expect(slut).toBeGreaterThan(start);
  return meny.slice(start, slut);
}

/** Bolags-id:t i varje bolagsadress som en meny länkar till. */
const bolagsadresser = (meny: string): string[] =>
  [...meny.matchAll(/href="\/app\/c\/([^/"?#]+)/g)].map((m) => m[1]!);

describe('menyn i generatorns form (7.6 M)', () => {
  let vart: string;
  let granne: string;
  let uaVart: Webbagent;
  let uaGranne: Webbagent;

  beforeAll(async () => {
    const du = await registerUser('affarsmeny-m');
    const hen = await registerUser('affarsmeny-m-granne');
    vart = await createCompany(du.token, 'Affärsmenyn AB');
    granne = await createCompany(hen.token, 'Grannbolaget AB');
    uaVart = await inloggad(du.email);
    uaGranne = await inloggad(hen.email);
  });

  it('M0 sömmen håller: kontraktet som menyn läser bär posten och godtas', () => {
    const k = modulensKontrakt();
    expect(kopiansLage(k)).toBe('genererat');
    expect(affarsbrister(k)).toEqual([]);
  });

  it('M1 affärsvyn har Affärer under CRM, markerad som sidan i panelen, snabbraden och smulan', async () => {
    const sida = await hamta(uaVart, `/app/c/${vart}/affarer`);
    expect(sida).toContain('<h1>Öppna affärer</h1>');
    expect(menybrister(sida, vart, postensId(), 'pa')).toEqual([]);
  });

  it('M2 relationssidan har Affärer omarkerad, och Relationer bär markeringen', async () => {
    const sida = await hamta(uaVart, `/app/c/${vart}/relations`);
    expect(menybrister(sida, vart, postensId(), 'bredvid')).toEqual([]);
    const relationer = (panelen(huvudmenyn(sida)).match(/<a\b[^>]*>/g) ?? [])
      .filter((t) => t.includes('data-destination-id="relations"'));
    expect(relationer, 'Relationer i panelen').toHaveLength(1);
    expect(relationer[0]).toContain('aria-current="page"');
  });

  it('M3 menypanelens länk Affärer leder till affärsvyn', async () => {
    const id = postensId();
    const meny = huvudmenyn(await hamta(uaVart, `/app/c/${vart}/relations`));
    const lank = (panelen(meny).match(/<a\b[^>]*>/g) ?? [])
      .find((t) => t.includes(`data-destination-id="${id}"`));
    const href = lank ? /href="([^"]+)"/.exec(lank)?.[1] : undefined;
    expect(href, `panelens länk för ${id}`).toBeDefined();
    const sida = await hamta(uaVart, href!);
    expect(sida).toContain('<h1>Öppna affärer</h1>');
  });

  it('M4 grannen får 404 mot vår affärsvy, och grannens meny pekar bara på grannens bolag', async () => {
    const intrang = await uaGranne.get(`/app/c/${vart}/affarer`);
    expect(intrang.status, intrang.text.slice(0, 500)).toBe(404);
    const grannensMeny = huvudmenyn(await hamta(uaGranne, `/app/c/${granne}/affarer`));
    // Menyposten själv bär grannens bolag, inte bara de befintliga posterna.
    expect(grannensMeny).toContain(`href="/app/c/${granne}/affarer"`);
    const grannens = bolagsadresser(grannensMeny);
    expect(grannens.filter((b) => b !== granne), 'adresser i grannens meny som inte är grannens').toEqual([]);
    // Positiv kontroll: vår egen meny bär vårt id, så mätningen ser id:t.
    const vara = bolagsadresser(huvudmenyn(await hamta(uaVart, `/app/c/${vart}/affarer`)));
    expect(vara).toContain(vart);
  });
});
