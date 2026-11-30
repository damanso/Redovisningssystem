// FR-2 (story 5.3, Davids besked 2026-10-16): ett ärendelöftes löftesdag är
// ärendets skapad-datum, och David har godtagit den som löftestid, märkt
// «ärendet skapat». Risken provet täcker är tvåfaldig: en löftesdag som visas
// som tidpunkten då löftet gavs utan att David godtagit den (märket saknas på en
// av ytorna), och ett märke som påstår att Davids egen dag, AI:ts dag eller ett
// annat källsystems dag är ärendets. Fixturerna går genom REST → executeAction →
// Postgres; de tre ytorna (åtagandevyn, tråden och Idags löfteskort) läses i den
// inloggade webbvyn; kontraktet och åtgärdsdokumentet läses som text. Facit är
// literaler, eller förfallodatum räknade ur provets egen klocka, och aldrig
// hämtade ur koden som prövas.
import { readFile } from 'node:fs/promises';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, app, createCompany, registerUser, withAdmin, type TestUser } from './helpers.js';

const PASSWORD = 'mycket-hemligt-losen-123';
const KUND_B = 'Ärendetidens kund AB';
const KUND_C = 'Ärendetidens andra kund AB';

let user: TestUser;
let bolagB: string;
let bolagC: string;
let relationB: string;
let relationC: string;
let agent: ReturnType<typeof supertest.agent>;
let agentnyckel: string;

/** En åtgärd genom REST; statusen asserteras med kroppen i meddelandet. */
async function atgard(bolagId: string, token: string, namn: string, indata: Record<string, unknown>, status = 200) {
  const r = await api.post(`/api/companies/${bolagId}/actions/${namn}`)
    .set('Authorization', `Bearer ${token}`).send(indata);
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
}

/**
 * UTC-datumet n dagar från provets ögonblick. Klockan läses en gång för hela
 * filen, så fixturen och facit räknar varje datum ur samma ögonblick, också när
 * körningen korsar UTC-midnatt mellan beforeAll och ett fall.
 */
const NU = Date.now();
const dag = (n: number): string => new Date(NU + n * 86_400_000).toISOString().slice(0, 10);

// Förfallodatumen räknas en gång här, och fixturen och facit läser samma konstant.
// Alla ligger inom Idags sju dagar, och inget har förfallit.
const SENAST_E1 = dag(1);
const SENAST_E2 = dag(2);
const SENAST_E3 = dag(3);
const SENAST_E4 = dag(4);
const SENAST_E5 = dag(5);
const SENAST_E6 = dag(1);
const SENAST_E7 = dag(2);

/** Märket efter löftesdagen, skrivet som facit och inte hämtat ur koden. */
const MARKET = ' <span class="muted">ärendet skapat</span>';

/** En sida i vyn med den inloggade agenten. */
async function las(sokvag: string): Promise<string> {
  const r = await agent.get(sokvag);
  expect(r.status, r.text).toBe(200);
  return r.text;
}

type Riktning = 'we_owe' | 'they_owe';

/** Ett löfte i intaget, i relationen med namnet `organisation`. */
function loftet(
  organisation: string, sourceSystem: string, sourceRef: string, riktning: Riktning, body: string,
  occurredAt: string, dueDate: string,
): Record<string, unknown> {
  return {
    kind: 'commitment', organization: { name: organisation }, occurred_at: occurredAt,
    source_system: sourceSystem, source_ref: sourceRef, commitment_direction: riktning, body, due_date: dueDate,
  };
}

async function intag(bolagId: string, token: string, events: Record<string, unknown>[]): Promise<void> {
  const r = await atgard(bolagId, token, 'ingest_crm_events', { events });
  expect(r.result.skipped).toEqual([]);
}

/** Löftets id ur källnyckeln i bolaget, läst som ägare. */
async function loftesId(bolagId: string, sourceSystem: string, sourceRef: string): Promise<string> {
  const id = await withAdmin(async (db) => (await db.query<{ id: string }>(
    `SELECT id FROM crm.commitments WHERE company_id = $1 AND source_system = $2 AND source_ref = $3`,
    [bolagId, sourceSystem, sourceRef])).rows[0]?.id);
  expect(id, `löftet ${sourceSystem} ${sourceRef}`).toBeDefined();
  return id!;
}

/** Ursprunget för ett av löftets fält, eller null när ursprungsraden saknas. */
async function ursprunget(bolagId: string, id: string, falt: string): Promise<string | null> {
  return withAdmin(async (db) => (await db.query<{ source: string }>(
    `SELECT source FROM crm.field_provenance WHERE company_id = $1 AND commitment_id = $2 AND field = $3`,
    [bolagId, id, falt])).rows[0]?.source ?? null);
}

beforeAll(async () => {
  user = await registerUser('arendeloftestid');
  bolagB = await createCompany(user.token, 'Ärendeloftestid AB');

  // Intag 1 i B: tre ärendelöften och ett mailöfte, med förfallodatum dag 1–4.
  await intag(bolagB, user.token, [
    loftet(KUND_B, 'linear', 'linear:LOC-5301', 'they_owe', 'Ärendelöftet E1.', '2026-09-10T09:00:00Z', SENAST_E1),
    loftet(KUND_B, 'linear', 'linear:LOC-5302', 'they_owe', 'Rättad löftesdag E2.', '2026-09-10T09:00:00Z', SENAST_E2),
    loftet(KUND_B, 'linear', 'linear:LOC-5303', 'they_owe', 'Löftesdag utan ursprung E3.', '2026-09-11T09:00:00Z', SENAST_E3),
    loftet(KUND_B, 'gmail', 'gmail:5301a1', 'we_owe', 'Mailöftet E4.', '2026-09-12T09:00:00Z', SENAST_E4),
  ]);

  const relationensId = async (bolagId: string, namn: string): Promise<string> => {
    const id = await withAdmin(async (db) => (await db.query<{ id: string }>(
      'SELECT id FROM crm.organizations WHERE company_id = $1 AND name = $2', [bolagId, namn])).rows[0]?.id);
    expect(id, `relationen ${namn}`).toBeDefined();
    return id!;
  };
  relationB = await relationensId(bolagB, KUND_B);

  // E5 för hand, med användarens nyckel.
  await atgard(bolagB, user.token, 'record_crm_commitment', {
    organization_id: relationB, direction: 'we_owe', body: 'Handlöftet E5.',
    occurred_at: '2026-09-13T09:00:00Z', due_date: SENAST_E5, source_system: 'manual',
  });

  agent = supertest.agent(app);
  const inloggning = await agent.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect(inloggning.status, inloggning.text).toBe(302);

  // E2: David rättar Lovades i formuläret Rätta, och synken skickar sedan
  // ärendets dag igen utan att få skriva över den (samma steg som R1 i 5.2).
  const e2 = await loftesId(bolagB, 'linear', 'linear:LOC-5302');
  const rattelse = await agent.post(`/app/c/${bolagB}/relations/${relationB}/edit`).type('form').send({
    commitment_id: e2, back: `/app/c/${bolagB}/relations/${relationB}`,
    occurred_at: '2026-09-01', fore_occurred_at: '2026-09-10',
  });
  expect(rattelse.status, rattelse.text).toBe(302);
  expect(rattelse.headers.location ?? '', 'rättelsen ska inte ge ett fel').not.toContain('fel=');
  await intag(bolagB, user.token, [
    loftet(KUND_B, 'linear', 'linear:LOC-5302', 'they_owe', 'Rättad löftesdag E2.', '2026-09-10T09:00:00Z', SENAST_E2),
  ]);

  // E3: löftesdagen utan ursprungsrad, som ett löfte från innan ursprunget
  // sparades (samma steg som R4 i 5.2). Exakt en rad tas bort, så att en rad
  // som aldrig fanns inte ger ett tomt grönt.
  const e3 = await loftesId(bolagB, 'linear', 'linear:LOC-5303');
  const borttagen = await withAdmin((db) => db.query(
    `DELETE FROM crm.field_provenance WHERE company_id = $1 AND commitment_id = $2 AND field = 'occurred_at'`,
    [bolagB, e3]));
  expect(borttagen.rowCount, 'E3:s ursprungsrad för löftesdagen').toBe(1);

  // C: AI:ts löftesdag och kalenderlöftet i ett eget bolag, eftersom Idag visar
  // högst fem löften och B redan har fem.
  bolagC = await createCompany(user.token, 'Ärendeloftestid C AB');
  await intag(bolagC, user.token, [
    loftet(KUND_C, 'linear', 'linear:LOC-5306', 'they_owe', 'AI:ts löftesdag E6.', '2026-09-14T09:00:00Z', SENAST_E6),
    loftet(KUND_C, 'calendar', 'calendar:ARENDETID5307', 'we_owe', 'Kalenderlöftet E7.', '2026-09-15T09:00:00Z', SENAST_E7),
  ]);
  relationC = await relationensId(bolagC, KUND_C);

  const nyckel = await api.post(`/api/companies/${bolagC}/agent-tokens`)
    .set('Authorization', `Bearer ${user.token}`).send({ name: 'Tidsagenten 5.3' });
  expect(nyckel.status, JSON.stringify(nyckel.body)).toBe(201);
  agentnyckel = nyckel.body.token as string;

  // E6: AI:t skriver bara löftesdagen (samma steg som R2 i 5.2). Textens
  // ursprung är fortfarande synkens, så löftet är inget obekräftat AI-löfte.
  await atgard(bolagC, agentnyckel, 'update_crm_commitment', {
    commitment_id: await loftesId(bolagC, 'linear', 'linear:LOC-5306'), occurred_at: '2026-09-02T09:00:00Z',
  });
});

/** Texten som den syns: varje tagg blir ett blanksteg, blanktecken slås ihop. */
function synlig(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Första tabellraden som innehåller texten (samma uttryck som v12TableRow i crm-views). */
function radenMed(sida: string, text: string): string {
  const rad = sida.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)?.find((del) => del.includes(text));
  expect(rad, `raden ${text}`).toBeDefined();
  return rad!;
}

/** Innehållet i cellen som staplingen gett etiketten. */
function cellen(rad: string, etikett: string): string {
  const m = new RegExp(`<td\\b[^>]*\\bdata-etikett="${etikett}"[^>]*>([\\s\\S]*?)<\\/td>`).exec(rad);
  expect(m, `cellen ${etikett}`).not.toBeNull();
  return m![1]!;
}

/** Första händelsen i tråden som innehåller texten (samma uttryck som v12Event i crm-views). */
function handelsen(sida: string, text: string): string {
  const fragment = (sida.match(/<li class="thread__ev">[\s\S]*?<\/li>/g) ?? []).find((del) => del.includes(text));
  expect(fragment, `händelsen ${text}`).toBeDefined();
  return fragment!;
}

/** Idags löftesavsnitt: efter rubriken fram till nästa rubrik eller sidans slut. */
function loftesavsnittet(sida: string): string {
  const rubrik = 'Löften som förfaller</h2>';
  const start = sida.indexOf(rubrik);
  expect(start, 'rubriken Löften som förfaller').toBeGreaterThan(-1);
  const efter = sida.slice(start + rubrik.length);
  const slut = efter.indexOf('<h2');
  return slut === -1 ? efter : efter.slice(0, slut);
}

/** Varje kort i avsnittet. */
const korten = (avsnitt: string): string[] => avsnitt.match(/<article class="today__card">[\s\S]*?<\/article>/g) ?? [];

/** Första löfteskortet som innehåller texten; avsnittet avgränsar, så ett relationskort tas aldrig. */
function loftesKortet(sida: string, text: string): string {
  const kort = korten(loftesavsnittet(sida)).find((del) => del.includes(text));
  expect(kort, `löfteskortet ${text}`).toBeDefined();
  return kort!;
}

/** Fragmentet mellan «Lovat» och «via» på ett löfteskort, eller null. Fäller aldrig själv. */
function idagsLovat(kort: string): string | null {
  return /<span class="muted"> · Lovat ([\s\S]*?) via /.exec(kort)?.[1] ?? null;
}

/**
 * Provets egen kontroll: sant bara när kortets Lovat är exakt dagen, följd av
 * märket när `markt` är sant och av ingenting annars. Fäller aldrig själv.
 */
function visarDagen(kort: string, dagen: string, markt: boolean): boolean {
  return idagsLovat(kort) === (markt ? `${dagen}${MARKET}` : dagen);
}

const idagsSida = (bolagId: string): Promise<string> => las(`/app/c/${bolagId}/idag`);

/**
 * Lovat för samma löfte på de tre ytorna: dagen, och märket efter den bara när
 * `markt` är sant. Varje yta prövas varje gång och namnges i meddelandet.
 */
async function paTreYtor(bolagId: string, relationId: string, text: string, dagen: string, markt: boolean): Promise<void> {
  const cell = cellen(radenMed(await las(`/app/c/${bolagId}/commitments?status=open`), text), 'Lovat');
  expect(synlig(cell).startsWith(markt ? `${dagen} ärendet skapat` : dagen), `åtagandevyn: ${text}: ${synlig(cell)}`)
    .toBe(true);
  expect(cell.includes('ärendet skapat'), `åtagandevyn, märket: ${text}`).toBe(markt);

  const handelse = handelsen(await las(`/app/c/${bolagId}/relations/${relationId}`), text);
  expect(handelse, `tråden: ${text}`).toContain(`Lovat ${dagen}${markt ? MARKET : ''}</p>`);
  expect(handelse.includes('ärendet skapat'), `tråden, märket: ${text}`).toBe(markt);

  const kort = loftesKortet(await idagsSida(bolagId), text);
  expect(visarDagen(kort, dagen, markt), `Idag: ${text}: ${idagsLovat(kort)}`).toBe(true);
}

describe('Idags löfteskort enligt beskedet (5.3 I)', () => {
  it('I1 ärendelöftet med synkens löftesdag: dagen och märket ärendet skapat', async () => {
    expect(await ursprunget(bolagB, await loftesId(bolagB, 'linear', 'linear:LOC-5301'), 'occurred_at')).toBe('sync');
    const kort = loftesKortet(await idagsSida(bolagB), 'Ärendelöftet E1.');
    expect(idagsLovat(kort)).toBe('2026-09-10 <span class="muted">ärendet skapat</span>');
    expect(kort).toContain(`>Senast ${SENAST_E1}</span>`);
  });

  it('I2 ärendelöftet med Davids rättade löftesdag: hans dag utan märket', async () => {
    expect(await ursprunget(bolagB, await loftesId(bolagB, 'linear', 'linear:LOC-5302'), 'occurred_at')).toBe('human');
    const kort = loftesKortet(await idagsSida(bolagB), 'Rättad löftesdag E2.');
    expect(idagsLovat(kort)).toBe('2026-09-01');
    expect(kort).toContain(' · rättad av dig</span></p>');
  });

  it('I3 ärendelöftet utan ursprungsrad för löftesdagen: dagen och märket', async () => {
    expect(await ursprunget(bolagB, await loftesId(bolagB, 'linear', 'linear:LOC-5303'), 'occurred_at')).toBeNull();
    const kort = loftesKortet(await idagsSida(bolagB), 'Löftesdag utan ursprung E3.');
    expect(idagsLovat(kort)).toBe('2026-09-11 <span class="muted">ärendet skapat</span>');
  });

  it('I4 mailöftet: dagen utan märket', async () => {
    expect(idagsLovat(loftesKortet(await idagsSida(bolagB), 'Mailöftet E4.'))).toBe('2026-09-12');
  });

  it('I5 handlöftet: dagen utan märket', async () => {
    expect(idagsLovat(loftesKortet(await idagsSida(bolagB), 'Handlöftet E5.'))).toBe('2026-09-13');
  });

  it('I6 löftesavsnittet: fem kort, märket två gånger, varken sades eller Lovat okänd', async () => {
    const sida = await idagsSida(bolagB);
    const avsnitt = loftesavsnittet(sida);
    expect(korten(avsnitt)).toHaveLength(5);
    expect(avsnitt.split('ärendet skapat').length - 1).toBe(2);
    expect(sida).not.toContain(' · sades ');
    expect(sida).not.toContain('Lovat okänd');
  });

  it('I7 AI:ts löftesdag på ett ärendelöfte och kalenderlöftet: båda utan märket', async () => {
    expect(await ursprunget(bolagC, await loftesId(bolagC, 'linear', 'linear:LOC-5306'), 'occurred_at')).toBe('ai');
    const sida = await idagsSida(bolagC);
    const avsnitt = loftesavsnittet(sida);
    expect(korten(avsnitt)).toHaveLength(2);
    expect(idagsLovat(loftesKortet(sida, 'AI:ts löftesdag E6.'))).toBe('2026-09-02');
    expect(idagsLovat(loftesKortet(sida, 'Kalenderlöftet E7.'))).toBe('2026-09-15');
    expect(avsnitt).not.toContain('ärendet skapat');
  });
});

describe('samma utfall på de tre ytorna (5.3 Y)', () => {
  it('Y1 ärendets dag: märket i åtagandevyn, i tråden och på Idag', async () => {
    await paTreYtor(bolagB, relationB, 'Ärendelöftet E1.', '2026-09-10', true);
    await paTreYtor(bolagB, relationB, 'Löftesdag utan ursprung E3.', '2026-09-11', true);
  });

  it('Y2 Davids rättade dag, mailet och handvägen: inget märke på någon av ytorna', async () => {
    for (const [text, dagen] of [
      ['Rättad löftesdag E2.', '2026-09-01'],
      ['Mailöftet E4.', '2026-09-12'],
      ['Handlöftet E5.', '2026-09-13'],
    ] as const) await paTreYtor(bolagB, relationB, text, dagen, false);
  });

  it('Y3 AI:ts dag och kalendern: inget märke på någon av ytorna', async () => {
    for (const [text, dagen] of [
      ['AI:ts löftesdag E6.', '2026-09-02'],
      ['Kalenderlöftet E7.', '2026-09-15'],
    ] as const) await paTreYtor(bolagC, relationC, text, dagen, false);
  });

  it('H1 CHECK-villkoret ger exakt fyra källsystem, och fixturerna täcker vart och ett', async () => {
    const villkor = await withAdmin(async (db) => (await db.query<{ d: string }>(
      `SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint
       WHERE conrelid = 'crm.commitments'::regclass AND contype = 'c'
         AND pg_get_constraintdef(oid) LIKE '%source_system%'`)).rows);
    expect(villkor).toHaveLength(1);
    const kallsystem = [...villkor[0]!.d.matchAll(/'([a-z]+)'::text/g)].map((m) => m[1]!).sort();
    expect(kallsystem).toEqual(['calendar', 'gmail', 'linear', 'manual']);
    const fixturerna = await withAdmin(async (db) => (await db.query<{ source_system: string }>(
      'SELECT source_system FROM crm.commitments WHERE company_id = ANY($1::uuid[])', [[bolagB, bolagC]])).rows);
    expect(fixturerna).toHaveLength(7);
    expect([...new Set(fixturerna.map((r) => r.source_system))].sort()).toEqual(kallsystem);
  });
});

describe('negativ kontroll (5.3 N)', () => {
  it('N1 kontrollen godtar de verkliga korten och fäller märket som saknas, grenen okänd och märket på fel löfte', async () => {
    const sida = await idagsSida(bolagB);
    const e1 = loftesKortet(sida, 'Ärendelöftet E1.');
    expect(visarDagen(e1, '2026-09-10', true)).toBe(true);

    // (a) Idag före bygget: märket saknas.
    const utanMarket = e1.replace(MARKET, '');
    expect(utanMarket).not.toBe(e1);
    expect(visarDagen(utanMarket, '2026-09-10', true)).toBe(false);

    // (b) Grenen David inte valde: Lovat okänd, med skapad-datumet som upplysning.
    const okand = e1.replace(
      ' · Lovat 2026-09-10 <span class="muted">ärendet skapat</span> via ',
      ' · Lovat okänd <span class="muted">ärendet skapat 2026-09-10</span> via ',
    );
    expect(okand).not.toBe(e1);
    expect(visarDagen(okand, '2026-09-10', true)).toBe(false);

    // (c) Märket på ett löfte som inte är ett ärendes.
    const e4 = loftesKortet(sida, 'Mailöftet E4.');
    expect(visarDagen(e4, '2026-09-12', false)).toBe(true);
    const e4MedMarket = e4.replace(' · Lovat 2026-09-12 via ', ` · Lovat 2026-09-12${MARKET} via `);
    expect(e4MedMarket).not.toBe(e4);
    expect(visarDagen(e4MedMarket, '2026-09-12', false)).toBe(false);
  });
});

describe('beslutet i dokumenten (5.3 D)', () => {
  it('D1 regel 10 i API-kontraktet: Davids besked om löftestiden, efter regel 9 och inom reglerna', async () => {
    const doc = await readFile(new URL('../../docs/crm/API_KONTRAKT.md', import.meta.url), 'utf8');
    const rubrik = '**10. Ett ärendelöftes löftestid är ärendets skapad-datum.**';
    const regel9 = '**9. Ett löfte följer ärendets livscykel.**';
    expect(doc.split(rubrik)).toHaveLength(2);
    expect(doc.indexOf(regel9)).toBeGreaterThan(-1);
    expect(doc.indexOf(rubrik)).toBeGreaterThan(doc.indexOf(regel9));
    const delar = doc.split('## De fyra reglerna\n');
    expect(delar).toHaveLength(2);
    const reglerna = delar[1]!.split('\n## ')[0]!;
    expect(reglerna).toContain(rubrik);
    const regeln = reglerna.slice(reglerna.indexOf(rubrik)).replace(/\s+/g, ' ');
    for (const ord of [
      '`occurred_at`', '`linear`', '`created_at`', '09:00 UTC', '2026-10-16', 'FR-2', 'fråga 9', '«ärendet skapat»',
      'åtagandevyn', 'tråden', 'på Idag',
    ]) expect(regeln, ord).toContain(ord);
    expect(regeln).not.toContain('okänd');
  });

  it('D2 åtgärdsdokumentets stycke om märket nämner Idag och beskedets datum', async () => {
    const doc = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    const delar = doc.split('## Löftets tre tider (crm 5.2)');
    expect(delar).toHaveLength(2);
    const avsnitt = delar[1]!.split('\n## ')[0]!.replace(/\s+/g, ' ');
    expect(avsnitt).toContain('Märket «ärendet skapat» står efter Lovat i åtagandevyn, tråden och på Idag');
    expect(avsnitt).toContain('2026-10-16');
    expect(avsnitt).not.toContain('i åtagandevyn och tråden när');
  });
});
