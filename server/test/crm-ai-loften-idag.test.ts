// FR-39 (story 5.6): Davids besked 2026-10-16 är att ett löfte som AI:n fångat
// syns direkt i Idag, märkt ✦ och med Stämmer på kortet. Utan märket ser
// gissningen på Idag ut som Davids eget beslut, och utan Stämmer måste han gå
// till tråden för att bekräfta den. Provet låser att Idags kort bär märket och
// Stämmer mot löftets egen adress exakt när textens ursprung är `ai`, att
// listan märker samma rad med `unconfirmed_ai`, och att kapet på fem löften
// gäller AI-löftet som alla andra. Provet går genom REST (agent-token,
// `executeAction`), den inloggade vyn och Postgres. Facit är literaler, aldrig
// hämtade ur koden som prövas.
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, app, createCompany, registerUser, type TestUser } from './helpers.js';

const PASSWORD = 'mycket-hemligt-losen-123';

/**
 * UTC-datumet n dagar från provets ögonblick. Klockan läses en gång för hela
 * filen. Inget löfte här får ha passerat sitt förfallodatum: relationskortet på
 * Idag citerar då löftets text som skäl.
 */
const NU = Date.now();
const dag = (n: number): string => new Date(NU + n * 86_400_000).toISOString().slice(0, 10);

type Rad = Record<string, unknown>;

let user: TestUser;
let bolag: string;
let relation: string;
let agentnyckel: string;
let ua: ReturnType<typeof supertest.agent>;
let aia: string;

/** En åtgärd genom REST; statusen asserteras med kroppen i meddelandet. */
async function atgard(bolagId: string, token: string, namn: string, indata: Record<string, unknown>, status = 200) {
  const r = await api.post(`/api/companies/${bolagId}/actions/${namn}`)
    .set('Authorization', `Bearer ${token}`).send(indata);
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
}

/** Chattagentens anrop i bolaget B. */
async function agenten(namn: string, indata: Record<string, unknown>, status = 200) {
  return atgard(bolag, agentnyckel, namn, indata, status);
}

/** En sida i vyn med den inloggade användaren. */
async function las(sokvag: string): Promise<string> {
  const r = await ua.get(sokvag);
  expect(r.status, r.text).toBe(200);
  return r.text;
}

/** Första kortet på Idag som innehåller texten. */
function kortet(sida: string, text: string): string {
  const kort = sida.match(/<article class="today__card">[\s\S]*?<\/article>/g)?.find((d) => d.includes(text));
  expect(kort, `kortet ${text}`).toBeDefined();
  return kort!;
}

/** Bär kortet ✦ (som bild med sitt namn) och en Stämmer-knapp? */
function harMarke(kort: string): boolean {
  return kort.includes('role="img"') && kort.includes('aria-label="Inte bekräftad av dig"') && kort.includes('>Stämmer<');
}

/** Målen för kortets formulär som bekräftar texten. */
function stammerMal(kort: string): string[] {
  return (kort.match(/<form\b[\s\S]*?<\/form>/g) ?? [])
    .filter((form) => form.includes('name="field" value="body"'))
    .map((form) => form.match(/action="([^"]+)"/)?.[1])
    .filter((mal): mal is string => mal !== undefined);
}

/** Stämmer-adressen för ett löfte i bolaget B. */
const mal = (id: string): string => `/app/c/${bolag}/commitments/${id}/confirm`;

/** Antalet löfteskort på sidan: varje kort har exakt en Klar-knapp. */
function antalDone(sida: string): number {
  return (sida.match(/\/commitments\/[0-9a-f-]+\/done"/g) ?? []).length;
}

beforeAll(async () => {
  // Användaren, bolaget, relationen, agentnyckeln och den inloggade vyn.
  user = await registerUser('ailoftenidag');
  bolag = await createCompany(user.token, 'AI-löften Idag AB');
  relation = (await atgard(bolag, user.token, 'upsert_crm_organization', { name: 'Idagens AI-kund AB' })).result.id as string;
  const tok = await api.post(`/api/companies/${bolag}/agent-tokens`)
    .set('Authorization', `Bearer ${user.token}`).send({ name: 'Idagagenten' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentnyckel = tok.body.token as string;
  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect(login.status, JSON.stringify(login.body)).toBe(302);

  // Löftena på relationen: två ur agenten och fyra ur människan, sex inom horisonten.
  const lofte = (body: string, due: string) => ({
    organization_id: relation, direction: 'we_owe', body, due_date: due,
    occurred_at: '2026-11-22T09:00:00Z', source_system: 'manual',
  });
  aia = (await agenten('record_crm_commitment', lofte('Obekräftat Idag A.', dag(1)))).result.id as string;
  // AIB bekräftas på Idag i 5.19.
  await agenten('record_crm_commitment', lofte('Bekräftas på Idag B.', dag(2)));
  await atgard(bolag, user.token, 'record_crm_commitment', lofte('Människans Idag 1.', dag(3)));
  await atgard(bolag, user.token, 'record_crm_commitment', lofte('Människans Idag 2.', dag(4)));
  await atgard(bolag, user.token, 'record_crm_commitment', lofte('Människans Idag 3.', dag(5)));
  await atgard(bolag, user.token, 'record_crm_commitment', lofte('Sjätte löftet H6.', dag(6)));
});

describe('Idag med Davids besked (direkt)', () => {
  it('IA1.1 Idags kort för det obekräftade AI-löftet bär ✦ och Stämmer, och listan märker raden', async () => {
    // Given agentens löfte AIA «Obekräftat Idag A.» med textens ursprung ai, förfaller dag(1)
    // When Idag och list_crm_commitments med { status: 'open' } utan val läses
    const sida = await las(`/app/c/${bolag}/idag`);
    const rader = (await atgard(bolag, user.token, 'list_crm_commitments', { status: 'open' })).result as Rad[];
    // Then AIA:s kort bär role="img", aria-label="Inte bekräftad av dig" och ett Stämmer-formulär
    // mot /app/c/{B}/commitments/{AIA}/confirm med field body, och raden har unconfirmed_ai true
    const kortA = kortet(sida, 'Obekräftat Idag A.');
    expect(harMarke(kortA), 'Idags kort saknar ✦ eller Stämmer').toBe(true);
    expect(stammerMal(kortA), 'Idags kort saknar ✦ eller Stämmer').toEqual([mal(aia)]);
    expect(rader.find((r) => r.id === aia)?.unconfirmed_ai, 'Idags kort saknar ✦ eller Stämmer').toBe(true);
    // Negativ kontroll: människans kort på samma sida har varken märke eller Stämmer.
    const kortH = kortet(sida, 'Människans Idag 1.');
    expect(harMarke(kortH)).toBe(false);
    expect(kortH).not.toContain('role="img"');
    expect(stammerMal(kortH)).toEqual([]);
  });

  it('IA1.2 kapet på fem löften gäller AI-löftet som andra löften', async () => {
    // Given sex öppna löften inom horisonten, AIA bland de fem tidigaste och «Sjätte löftet H6.» sist
    // When Idag renderas
    const sida = await las(`/app/c/${bolag}/idag`);
    // Then exakt fem löfteskort, AIA:s är ett av dem och H6 saknas
    expect(antalDone(sida), 'kapet gäller inte AI-löftet som andra löften').toBe(5);
    expect(sida, 'kapet gäller inte AI-löftet som andra löften').toContain('Obekräftat Idag A.');
    expect(sida, 'kapet gäller inte AI-löftet som andra löften').not.toContain('Sjätte löftet H6.');
  });
});
