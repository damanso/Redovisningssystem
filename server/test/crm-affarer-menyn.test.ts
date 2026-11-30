// Story 7.6 (FR-25): *Affärer* i menyn under CRM.
//
// Risken: menyposten kommer ur navigationskontraktet, och kopian i
// `server/kontrakt/` är generatorns utdata. En halv handredigering (en post utan
// rutt-rad, en rutt-rad utan post, en befintlig CRM-post flyttad) ger en meny
// som ser rätt ut här medan adresskontraktet i Hermes står rött, eller tvärtom.
// Och en post som står rätt i kopian är värdelös om menyn inte markerar den på
// affärsvyn.
//
// Lagren: kontraktets kopia rent (N), menymätaren rent på literal HTML (R),
// sidan genom hela stacken mot Postgres i kopians eget läge (P) och
// sessionsposten i docs/STATUS.md (D).
//
// Varför två lägen: kopian blir genererad först när generatorn i Davids valv
// körts och spridningen gjorts, utanför bygget. Fram till dess står den FÖRE
// SYNKEN. Båda lägena är tillåtna, och ett tredje — en halv handredigering —
// fälls. Läget avgörs av en enda fråga (`kopiansLage`), och varje körning prövar
// den gren kopian står i. Den andra grenen prövas av generatorns form, som byggs
// i minnet och aldrig skrivs till fil: N1–N8 här och M-fallen i mockfilen.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  AFFARSMALL,
  AFFARSRUTT,
  affarsbrister,
  generatorsForm,
  huvudmenyn,
  kopiansLage,
  menybrister,
  type Kontraktet,
} from './affarsmenyRigg.js';
import { app, createCompany, registerUser } from './helpers.js';

const LOSENORD = 'mycket-hemligt-losen-123';

/** Kopian som den står i repot. Läses en gång och skrivs aldrig. */
const KOPIAN = JSON.parse(
  readFileSync(new URL('../kontrakt/navigation.v1.json', import.meta.url), 'utf8'),
) as Kontraktet;
const LAGET = kopiansLage(KOPIAN);

/** Affärsposten i ett kontrakt — genom mallen, aldrig genom id:t. */
const posten = (k: Kontraktet): Kontraktet['destinations'][number] =>
  k.destinations.find((d) => d.canonical_url.template === AFFARSMALL)!;

/** Kontraktets rad för affärsvyns rutt i redovisningen. */
const arAffarsrutten = (r: Kontraktet['routes'][number]): boolean =>
  r.service === 'redovisning' && r.method === 'GET' && r.router_pattern === AFFARSRUTT;

describe('kontraktet — Affärer i två tillåtna lägen (7.6 N)', () => {
  const GENERATORNS = generatorsForm(KOPIAN);

  it('N1 generatorns form godtas', () => {
    expect(kopiansLage(GENERATORNS)).toBe('genererat');
    expect(affarsbrister(GENERATORNS)).toEqual([]);
  });

  /** En planterad halvredigering i en klon av generatorns form. Skrivs aldrig till fil. */
  const planterat = (fel: (k: Kontraktet) => void): string[] => {
    const k = structuredClone(GENERATORNS);
    fel(k);
    return affarsbrister(k);
  };

  // Titeln bär fallets namn och regelns märke. Falltexten hålls under vitests
  // gräns på 40 tecken, annars kapas den med … mitt i beskrivningen.
  it.each([
    { fall: 'N2 rutt-raden borttagen', regel: '(a4)', fel: (k: Kontraktet) => {
      k.routes = k.routes.filter((r) => !arAffarsrutten(r));
    } },
    { fall: 'N3 etiketten Affärerna', regel: '(a1)', fel: (k: Kontraktet) => {
      posten(k).label = 'Affärerna';
    } },
    { fall: 'N4 gruppen projects', regel: '(a1)', fel: (k: Kontraktet) => {
      posten(k).group_id = 'projects';
    } },
    { fall: 'N5 relations på ordningstal 25', regel: '(a5)', fel: (k: Kontraktet) => {
      k.destinations.find((d) => d.id === 'relations')!.order = 25;
    } },
    { fall: 'N6 mallen även hos customers', regel: '(a3)', fel: (k: Kontraktet) => {
      k.destinations.find((d) => d.id === 'customers')!.active_match
        .push({ pathname: AFFARSMALL, mode: 'exact', query: null });
    } },
    { fall: 'N7 rutt-radens ägare relations', regel: '(a4)', fel: (k: Kontraktet) => {
      k.routes.find(arAffarsrutten)!.owner_id = 'relations';
    } },
    { fall: 'N8 postens active_match tömd', regel: '(a2)', fel: (k: Kontraktet) => {
      posten(k).active_match = [];
    } },
  ])('$fall fälls av $regel', ({ regel, fel }) => {
    const brister = planterat(fel);
    expect(brister.length).toBeGreaterThan(0);
    expect(brister.some((b) => b.startsWith(regel)), brister.join(' | ')).toBe(true);
  });

  it(`N9 kopian står i ett tillåtet läge (${LAGET})`, () => {
    const brister = affarsbrister(KOPIAN);
    expect(brister, LAGET === 'genererat'
      ? `kopian står i läget genererat men bryter mot (a1)–(a6): ${brister.join(' | ')}. Rätta generatorns indata — aldrig filen.`
      : `kopian står i läget före synken men är inte dagens kontrakt: ${brister.join(' | ')}. Rätta generatorns indata — aldrig filen.`,
    ).toEqual([]);
  });

  it.skipIf(LAGET !== 'före synken')(
    LAGET === 'före synken'
      ? 'N10 kopian före synken godtas, och en klon med bara rutt-raden tillagd fälls av (f2)'
      : 'N10 hoppas över — kopian är genererad, och N9 prövar den mot (a1)–(a6)',
    () => {
      expect(affarsbrister(KOPIAN)).toEqual([]);
      // Generatorns egen rutt-rad, utan posten: läget står kvar före synken.
      const k = structuredClone(KOPIAN);
      k.routes.push(structuredClone(GENERATORNS.routes.find(arAffarsrutten)!));
      expect(kopiansLage(k)).toBe('före synken');
      const brister = affarsbrister(k);
      expect(brister.some((b) => b.startsWith('(f2)')), brister.join(' | ')).toBe(true);
    },
  );
});

// --- Mätaren, prövad åt båda hållen på literal HTML --------------------------
//
// Sidorna nedan är skrivna för hand i husets form (layout i html.ts): en
// huvudmeny med panel, CRM-grupp och snabbrad, och smulan. De hämtas aldrig ur
// renderaren, så mätaren prövas mot ett facit och inte mot sig själv.

const R = '0f0f0f0f-1111-4222-8333-444444444444';

/** Länkarna i husets form, med och utan markering. */
const L = {
  panelRel: `<a class="navmenu__link" href="/app/c/${R}/relations" data-destination-id="relations">Relationer</a>`,
  panelRelPa: `<a class="navmenu__link is-active" href="/app/c/${R}/relations" aria-current="page" data-destination-id="relations">Relationer</a>`,
  panelAff: `<a class="navmenu__link" href="/app/c/${R}/affarer" data-destination-id="deals">Affärer</a>`,
  panelAffPa: `<a class="navmenu__link is-active" href="/app/c/${R}/affarer" aria-current="page" data-destination-id="deals">Affärer</a>`,
  snabbRel: `<a class="" href="/app/c/${R}/relations" data-destination-id="relations">Relationer</a>`,
  snabbRelPa: `<a class="active" href="/app/c/${R}/relations" aria-current="page" data-destination-id="relations">Relationer</a>`,
  snabbAff: `<a class="" href="/app/c/${R}/affarer" data-destination-id="deals">Affärer</a>`,
  snabbAffPa: `<a class="active" href="/app/c/${R}/affarer" aria-current="page" data-destination-id="deals">Affärer</a>`,
};

/** En hel sida med CRM-gruppens länkar, snabbraden och smulans sista led. */
const rSida = (crm: string, snabb: string, sist: string): string => `<!doctype html><html lang="sv"><head><title>Hermes</title></head>
<body><header class="topbar"><div class="appbar">
<nav class="nav nav--konto" aria-label="Konto och bolag"><a class="btn btn--ghost btn--sm" href="/app/" data-destination-id="companies">Bolag</a></nav></div>
<nav class="nav" aria-label="Huvudmeny">
<details class="navmenu"><summary><span>Meny</span></summary><div class="navmenu__panel"><div class="navmenu__grid">
<div class="navmenu__grp"><a class="eyebrow navmenu__grpl" href="/app/g/projekt" data-destination-id="projects_entry">Projekt</a><span class="navmenu__hint">Uppdrag och tid</span><a class="navmenu__link" href="/app/c/${R}/projects" data-destination-id="projects_list">Projekt</a></div>
<div class="navmenu__grp"><a class="eyebrow navmenu__grpl" href="/app/g/crm" data-destination-id="crm_entry">CRM</a><span class="navmenu__hint">Relationer, personer och åtaganden</span>${crm}</div>
</div></div></details>
<span class="nav__sep"></span><a class="nav__omrade" href="/app/g/crm" data-destination-id="crm_entry">CRM</a>
<div class="nav__quick">${snabb}</div>
<form class="nav__sok" method="get" action="/app/c/${R}/sok" role="search"><input type="search" name="q" aria-label="Sök"></form>
</nav></header>
<nav class="smula" aria-label="Var du är"><a href="/app/g/crm">CRM</a><span class="smula__sep">/</span><b>${sist}</b></nav>
<main><h1>Sidan</h1></main></body></html>`;

/** Affärsvyn i generatorns form, och relationssidan bredvid den. */
const R_PA = rSida(L.panelRel + L.panelAffPa, L.snabbRel + L.snabbAffPa, 'Affärer');
const R_BREDVID = rSida(L.panelRelPa + L.panelAff, L.snabbRelPa + L.snabbAff, 'Relationer');

describe('menybrister — mätaren prövas åt båda hållen (7.6 R)', () => {
  it('R1 en korrekt literal godtas, både på affärsvyn och bredvid den', () => {
    expect(menybrister(R_PA, R, 'deals', 'pa')).toEqual([]);
    expect(menybrister(R_BREDVID, R, 'deals', 'bredvid')).toEqual([]);
  });

  it.each([
    { fall: 'R2 utan panellänken', regel: '(m1)', sida: R_PA.replace(L.panelAffPa, '') },
    { fall: 'R2 href till /affarerna', regel: '(m1)',
      sida: R_PA.replace(L.panelAffPa, L.panelAffPa.replace('/affarer"', '/affarerna"')) },
    { fall: 'R2 utan snabbrad och här-märke', regel: '(m2)', sida: R_PA.replace(L.snabbAffPa, '') },
    { fall: 'R2 markeringen hos Relationer', regel: '(m3)',
      sida: rSida(L.panelRelPa + L.panelAff, L.snabbRelPa + L.snabbAff, 'Affärer') },
    { fall: 'R2 smulan slutar med Relationer', regel: '(m4)',
      sida: rSida(L.panelRel + L.panelAffPa, L.snabbRel + L.snabbAffPa, 'Relationer') },
  ])('$fall fälls av $regel', ({ regel, sida }) => {
    // Varianten måste vara en annan sida än den korrekta, annars mäter fallet ingenting.
    expect(sida).not.toBe(R_PA);
    const brister = menybrister(sida, R, 'deals', 'pa');
    expect(brister.length).toBeGreaterThan(0);
    expect(brister.some((b) => b.startsWith(regel)), brister.join(' | ')).toBe(true);
  });
});

// --- Sidan i kopians eget läge, genom hela stacken mot Postgres --------------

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

/** Bolags-id:t i varje bolagsadress som en meny länkar till. */
const bolagsadresser = (meny: string): string[] =>
  [...meny.matchAll(/href="\/app\/c\/([^/"?#]+)/g)].map((m) => m[1]!);

/** Om en länk i menyn bär `aria-current="page"` och destinationens id. */
const markerad = (meny: string, id: string): boolean =>
  (meny.match(/<a\b[^>]*>/g) ?? []).some(
    (t) => t.includes('aria-current="page"') && t.includes(`data-destination-id="${id}"`),
  );

describe('affärsvyn i kopians läge (7.6 P)', () => {
  let vart: string;
  let granne: string;
  let uaVart: Webbagent;
  let uaGranne: Webbagent;

  beforeAll(async () => {
    const du = await registerUser('affarsmeny');
    const hen = await registerUser('affarsmeny-granne');
    vart = await createCompany(du.token, 'Affärsmenyn AB');
    granne = await createCompany(hen.token, 'Grannbolaget AB');
    uaVart = await inloggad(du.email);
    uaGranne = await inloggad(hen.email);
  });

  it(`P1 affärsvyn står i kopians läge (${LAGET})`, async () => {
    const sida = await hamta(uaVart, `/app/c/${vart}/affarer`);
    expect(sida).toContain('<h1>Öppna affärer</h1>');
    if (LAGET === 'före synken') {
      const meny = huvudmenyn(sida);
      expect(meny, 'ingen menypost före synken').not.toContain(`href="/app/c/${vart}/affarer"`);
      expect(meny, 'ingen markering: affärsvyn är ingen destination än').not.toContain('aria-current');
      // Positiv kontroll: mätningen ser menyn.
      expect(meny).toContain('data-destination-id="relations"');
    } else {
      expect(menybrister(sida, vart, posten(KOPIAN).id, 'pa')).toEqual([]);
    }
  });

  it(`P2 relationssidan står i kopians läge (${LAGET})`, async () => {
    const sida = await hamta(uaVart, `/app/c/${vart}/relations`);
    const meny = huvudmenyn(sida);
    if (LAGET === 'före synken') {
      expect(meny, 'ingen menypost före synken').not.toContain(`href="/app/c/${vart}/affarer"`);
    } else {
      expect(menybrister(sida, vart, posten(KOPIAN).id, 'bredvid')).toEqual([]);
    }
    // Positiv kontroll: mätningen ser menyn och markeringen.
    expect(markerad(meny, 'relations'), 'Relationer bär aria-current="page"').toBe(true);
  });

  it('P3 grannen får 404 mot vår affärsvy, och grannens meny pekar bara på grannens bolag', async () => {
    const intrang = await uaGranne.get(`/app/c/${vart}/affarer`);
    expect(intrang.status, intrang.text.slice(0, 500)).toBe(404);
    const grannens = bolagsadresser(huvudmenyn(await hamta(uaGranne, `/app/c/${granne}/affarer`)));
    expect(grannens.length, 'grannens meny har bolagsadresser').toBeGreaterThan(0);
    expect(grannens.filter((b) => b !== granne), 'adresser i grannens meny som inte är grannens').toEqual([]);
    // Positiv kontroll: vår egen meny bär vårt id, så mätningen ser id:t.
    const vara = bolagsadresser(huvudmenyn(await hamta(uaVart, `/app/c/${vart}/affarer`)));
    expect(vara).toContain(vart);
  });
});

// --- Sessionsposten -----------------------------------------------------------

describe('sessionsposten (7.6 D)', () => {
  it(`D7 exakt en post i sessionsloggen gäller Story 7.6 och säger kopians läge (${LAGET})`, async () => {
    const status = await readFile(new URL('../../docs/STATUS.md', import.meta.url), 'utf8');
    const loggen = status.split('## Sessionslogg')[1] ?? '';
    const poster = loggen.split(/\n(?=- \*\*)/).filter((p) => p.startsWith('- **'));
    const vara = poster.filter((p) => p.split('\n')[0]!.includes('Story 7.6 (crm)'));
    expect(vara, `${poster.length} poster`).toHaveLength(1);
    for (const ord of ['generatorn', 'adresskontraktet', 'Affärer', '/affarer', 'crm-affarer-menyn', LAGET]) {
      expect(vara[0], ord).toContain(ord);
    }
  });
});
