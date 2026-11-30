// Story 7.6 (FR-25): riggen för *Affärer* i menyn. Rena hjälpare som båda
// provfilerna läser, crm-affarer-menyn och crm-affarer-menyn-mock.
//
// Riggen är ren med flit. Den läser ingen fil och importerar ingenting ur
// node:fs, eftersom mockfilen byter läsningen i node:fs och importerar riggen
// inne i mockens fabrik. Facit står här som literaler (mallen, rutten,
// etiketten och dagens CRM-poster) och importeras aldrig ur koden som prövas.
// Formen med två tillåtna lägen är lånad ur uppdragsytan-menyn (Story 1.11).

/** Affärsvyns publika mall (berättelse 7.3). Det enda som avgör kopians läge. */
export const AFFARSMALL = '/app/c/:companyId/affarer';

/** Affärsvyns mönster i redovisningens vyrouter. */
export const AFFARSRUTT = '/c/:companyId/affarer';

/**
 * CRM-gruppens destinationer i dag, som par av id och ordningstal i
 * ordningstalens följd. «Befintliga platser oflyttade» mäts mot listan.
 */
export const DAGENS_CRM: readonly (readonly [string, number])[] = [
  ['crm_entry', 10],
  ['relations', 20],
  ['people', 30],
  ['commitments', 40],
  ['customers', 50],
  ['crm_today', 60],
  ['ilt', 70],
];

/**
 * De fält i navigationskontraktet som proven läser och generatorns form
 * skriver. Övriga fält i kopian följer med i varje klon utan att typas här.
 */
export type Kontraktet = {
  decision_157: string;
  groups: { id: string; label: string; order: number; entry_id: string | null }[];
  destinations: {
    id: string;
    label: string;
    group_id: string;
    order: number;
    hint: string;
    canonical_url: { kind: string; template?: string; value?: string; resolver?: string };
    legacy_urls: unknown[];
    active_match: { pathname: string; mode: string; query: unknown }[];
  }[];
  surfaces: Record<string, string[]>;
  routes: {
    service: string;
    method: string;
    router_pattern: string;
    public_pattern: string;
    category: string;
    owner_id: string;
    verification: string;
  }[];
};

type Destination = Kontraktet['destinations'][number];

const harMallen = (d: Destination): boolean =>
  d.canonical_url.kind === 'company' && d.canonical_url.template === AFFARSMALL;

const matcharMallen = (d: Destination): boolean =>
  d.active_match.some((m) => m.pathname === AFFARSMALL);

/** Kontraktets rader för redovisningens GET på affärsvyns mönster. */
const affarsrutter = (k: Kontraktet): Kontraktet['routes'] =>
  k.routes.filter((r) => r.service === 'redovisning' && r.method === 'GET' && r.router_pattern === AFFARSRUTT);

/**
 * Kopians läge. Den enda frågan som avgör det: har någon destination
 * affärsvyns mall som bolagsadress?
 */
export function kopiansLage(k: Kontraktet): 'före synken' | 'genererat' {
  return k.destinations.some(harMallen) ? 'genererat' : 'före synken';
}

/**
 * Bristerna i kontraktet mot lägets slutna regellista, en rad per brist som
 * börjar med regelns märke. Före synken gäller (f1)–(f3), i läget genererat
 * (a1)–(a6). En tom lista betyder att kopian står i ett tillåtet läge, och en
 * halv handredigering ger minst en rad.
 */
export function affarsbrister(k: Kontraktet): string[] {
  const brister: string[] = [];
  const crm = k.destinations.filter((d) => d.group_id === 'crm').sort((a, b) => a.order - b.order);

  if (kopiansLage(k) === 'före synken') {
    // (f1) Ingen matchning på en mall som ingen destination har.
    for (const d of k.destinations.filter(matcharMallen)) {
      brister.push(`(f1) ${d.id} matchar ${AFFARSMALL}, men ingen destination har mallen`);
    }
    // (f2) Ingen rutt-rad utan post: ägaren vore en destination som inte finns i menyn.
    const rader = affarsrutter(k);
    if (rader.length > 0) {
      brister.push(`(f2) routes har ${rader.length} rad(er) för redovisning GET ${AFFARSRUTT} (ägare ${
        rader.map((r) => r.owner_id).join(', ')}), men ingen destination har mallen`);
    }
    // (f3) CRM-gruppen är exakt dagens, i id och ordningstal.
    const faktisk = crm.map((d) => `${d.id} ${d.order}`).join(', ');
    const dagens = DAGENS_CRM.map(([id, order]) => `${id} ${order}`).join(', ');
    if (faktisk !== dagens) brister.push(`(f3) CRM-gruppen är ${faktisk}, inte dagens ${dagens}`);
    return brister;
  }

  // (a1) Exakt en post med mallen, och den är Affärer under CRM med bolagsupplösningen.
  const poster = k.destinations.filter(harMallen);
  if (poster.length !== 1) brister.push(`(a1) ${poster.length} destinationer har mallen ${AFFARSMALL}, inte exakt en`);
  const post = poster[0]!;
  if (post.label !== 'Affärer') brister.push(`(a1) postens etikett är "${post.label}", inte "Affärer"`);
  if (post.group_id !== 'crm') brister.push(`(a1) posten står i gruppen ${post.group_id}, inte crm`);
  if (post.canonical_url.resolver !== 'company_destination') {
    brister.push(`(a1) postens resolver är ${String(post.canonical_url.resolver)}, inte company_destination`);
  }

  // (a2) Postens matchning täcker mallen, annars markeras den aldrig.
  if (!matcharMallen(post)) brister.push(`(a2) ${post.id}:s active_match täcker inte ${AFFARSMALL}`);

  // (a3) Ingen annan destination matchar mallen.
  for (const d of k.destinations.filter((x) => x !== post && matcharMallen(x))) {
    brister.push(`(a3) ${d.id} matchar också ${AFFARSMALL}`);
  }

  // (a4) Exakt en rutt-rad, med den publika mallen, kategorin a och posten som ägare.
  const rader = affarsrutter(k);
  if (rader.length !== 1) {
    brister.push(`(a4) routes har ${rader.length} rader för redovisning GET ${AFFARSRUTT}, inte exakt en`);
  }
  for (const r of rader) {
    if (r.public_pattern !== AFFARSMALL) brister.push(`(a4) rutt-radens publika mönster är ${r.public_pattern}, inte ${AFFARSMALL}`);
    if (r.category !== 'a') brister.push(`(a4) rutt-radens kategori är ${r.category}, inte a`);
    if (r.owner_id !== post.id) brister.push(`(a4) rutt-radens ägare är ${r.owner_id}, inte posten ${post.id}`);
  }

  // (a5) Befintliga platser oflyttade, och postens ordningstal unikt i gruppen.
  for (const [id, order] of DAGENS_CRM) {
    const d = k.destinations.find((x) => x.id === id);
    if (!d || d.group_id !== 'crm' || d.order !== order) {
      brister.push(`(a5) ${id} står inte kvar i crm med ordningstal ${order} (${d ? `${d.group_id} ${d.order}` : 'saknas'})`);
    }
  }
  if (crm.some((d) => d !== post && d.order === post.order)) {
    brister.push(`(a5) postens ordningstal ${post.order} är inte unikt i CRM-gruppen`);
  }

  // (a6) Bland de sex första synliga CRM-posterna, så att snabbraden bär
  // markeringen. Samma urval som modell() gör för gruppens items: utan
  // gruppens ingång och utan de poster beslut #157 döljer.
  const ingang = k.groups.find((g) => g.id === 'crm')?.entry_id ?? null;
  const dolda = k.decision_157 === 'yes' ? ['crm_today', 'approvals'] : [];
  const synliga = crm.filter((d) => d.id !== ingang && !dolda.includes(d.id)).slice(0, 6).map((d) => d.id);
  if (!synliga.includes(post.id)) {
    brister.push(`(a6) ${post.id} står inte bland de sex första synliga CRM-posterna vid beslut #157 ${
      k.decision_157}: ${synliga.join(', ')}`);
  }
  return brister;
}

/**
 * Generatorns form: kopian med posten *Affärer* under CRM och affärsvyns
 * rutt-rad, byggd i minnet och aldrig skriven till fil. Står kopian redan i
 * läget genererat returneras en oförändrad klon. Id, ordningstal och ledtext
 * är berättelsens rekommendation till generatorn; proven hittar posten genom
 * mallen och aldrig genom id:t.
 */
export function generatorsForm(k: Kontraktet): Kontraktet {
  const g = structuredClone(k);
  if (kopiansLage(k) === 'genererat') return g;
  g.destinations.push({
    id: 'deals',
    label: 'Affärer',
    group_id: 'crm',
    order: 80,
    hint: 'Öppna affärer ur ärendeplattformen',
    canonical_url: { kind: 'company', template: AFFARSMALL, resolver: 'company_destination' },
    legacy_urls: [],
    active_match: [{ pathname: AFFARSMALL, mode: 'exact', query: null }],
  });
  g.routes.push({
    service: 'redovisning',
    method: 'GET',
    router_pattern: AFFARSRUTT,
    public_pattern: AFFARSMALL,
    category: 'a',
    owner_id: 'deals',
    verification: 'source',
  });
  return g;
}

/**
 * Sidans huvudmeny, från `<nav class="nav" aria-label="Huvudmeny"` till första
 * `</nav>` efter den, som navMarkup i navigation-provet. Markeringen gäller
 * per meny och aldrig per sida, och en länk i sidinnehållet får inte maskera
 * en menypost som saknas. En sida utan huvudmeny fälls med ett fel.
 */
export function huvudmenyn(sida: string): string {
  const start = sida.indexOf('<nav class="nav" aria-label="Huvudmeny"');
  if (start === -1) throw new Error('sidan har ingen huvudmeny');
  const slut = sida.indexOf('</nav>', start);
  if (slut === -1) throw new Error('huvudmenyn saknar sitt slut');
  return sida.slice(start, slut);
}

/** Öppningstaggarna i ett stycke markup, i den ordning de står. */
const taggar = (markup: string): string[] => markup.match(/<[a-z][^>]*>/g) ?? [];

/**
 * Bristerna i sidans meny mot reglerna (m1)–(m4), en rad per brist som börjar
 * med regelns märke. `lage` är `'pa'` på affärsvyn och `'bredvid'` på en
 * annan sida. Menyn delas i panelen (`navmenu__grid` till `</details>`) och
 * resten, där snabbraden och här-märket står. CRM-gruppen är det
 * `navmenu__grp`-block som bär gruppens ingång `crm_entry`. Smulan läses ur
 * hela sidan, eftersom den står utanför huvudmenyn.
 */
export function menybrister(sida: string, bolag: string, id: string, lage: 'pa' | 'bredvid'): string[] {
  const brister: string[] = [];
  const meny = huvudmenyn(sida);
  const harId = (markup: string): boolean => markup.includes(`data-destination-id="${id}"`);
  const adress = `/app/c/${bolag}/affarer`;

  const panelStart = meny.indexOf('navmenu__grid');
  const panelSlut = panelStart === -1 ? -1 : meny.indexOf('</details>', panelStart);
  if (panelSlut === -1) return ['(m1) huvudmenyn saknar panelen'];
  const panelen = meny.slice(panelStart, panelSlut);
  const utanfor = meny.slice(0, panelStart) + meny.slice(panelSlut);

  // (m1) Exakt en länk till affärsvyn i panelens CRM-grupp, och ingen annanstans i panelen.
  const grupper = panelen.split('<div class="navmenu__grp').slice(1);
  const crm = grupper.filter((g) => g.includes('data-destination-id="crm_entry"'));
  if (crm.length !== 1) brister.push(`(m1) panelen har ${crm.length} CRM-grupper, inte exakt en`);
  const lankar = (crm[0] ?? '').match(/<a\b[^>]*>[\s\S]*?<\/a>/g) ?? [];
  const postens = lankar.filter(harId);
  if (postens.length !== 1) {
    brister.push(`(m1) CRM-gruppen har ${postens.length} länkar med data-destination-id="${id}", inte exakt en`);
  }
  for (const lank of postens) {
    const href = /href="([^"]*)"/.exec(lank)?.[1];
    if (href !== adress) brister.push(`(m1) ${id} pekar på ${String(href)}, inte ${adress}`);
    const text = lank.replace(/<[^>]*>/g, '').trim();
    if (text !== 'Affärer') brister.push(`(m1) ${id}:s text är "${text}", inte "Affärer"`);
  }
  for (const g of grupper.filter((x) => !crm.includes(x))) {
    if (harId(g) || g.includes(`href="${adress}"`)) brister.push(`(m1) en annan grupp än CRM i panelen bär ${id}`);
  }

  const markerade = taggar(meny).filter((t) => /\saria-current=/.test(t));
  if (lage === 'bredvid') {
    // (m3) Posten står omarkerad när sidan är en annan.
    for (const t of markerade.filter(harId)) brister.push(`(m3) ${id} bär aria-current på en annan sida: ${t}`);
    return brister;
  }

  // (m2) Utanför panelen: exakt en markering av posten, i snabbraden eller i här-märket.
  const snabbStart = utanfor.indexOf('<div class="nav__quick">');
  const snabbraden = snabbStart === -1 ? '' : utanfor.slice(snabbStart, utanfor.indexOf('</div>', snabbStart));
  const utanforPa = taggar(utanfor).filter((t) => t.includes('aria-current="page"') && harId(t));
  if (utanforPa.length !== 1) {
    brister.push(`(m2) utanför panelen bär ${utanforPa.length} element aria-current="page" och ${id}, inte exakt ett`);
  } else if (!snabbraden.includes(utanforPa[0]!) && !utanforPa[0]!.includes('class="nav__here"')) {
    brister.push(`(m2) markeringen av ${id} utanför panelen står varken i snabbraden eller i här-märket`);
  }

  // (m3) Varje markering i huvudmenyn är posten med page, och de är exakt två.
  for (const t of markerade) {
    if (!t.includes('aria-current="page"') || !harId(t)) brister.push(`(m3) markeringen står inte på ${id}: ${t}`);
  }
  if (markerade.length !== 2) brister.push(`(m3) huvudmenyn har ${markerade.length} aria-current, inte exakt två`);

  // (m4) Smulan slutar med Affärer, och ledet före nämner CRM.
  const smula = /<nav class="smula" aria-label="Var du är">([\s\S]*?)<\/nav>/.exec(sida)?.[1];
  const sist = '<b>Affärer</b>';
  if (smula === undefined) {
    brister.push('(m4) sidan saknar smulan');
  } else if (!smula.trimEnd().endsWith(sist)) {
    brister.push(`(m4) smulan slutar inte med ${sist}: ${smula}`);
  } else if (!smula.slice(0, smula.lastIndexOf(sist)).replace(/<[^>]*>/g, '').includes('CRM')) {
    brister.push(`(m4) smulan nämner inte CRM före Affärer: ${smula}`);
  }
  return brister;
}
