// Story 10.8: åtgärderna för åtaganden tar emot och visar klockslaget. Tjänsten
// sparar redan ett klockslag och sätter datumet ur det (story 10.7); här prövas
// att Hermes och David når det genom samma väg som resten av åtagandet, REST →
// executeAction → det strikta schemat → tjänsten → Postgres, och att fältet bara
// finns i de två åtgärdernas scheman. Facit är literaler, aldrig hämtade ur koden
// som prövas.
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, createCompany, registerUser, type TestUser } from './helpers.js';

const KUND = 'Klockslagets kund AB';

let user: TestUser;
let granne: TestUser;
let bolag: string;
let grannbolag: string;
let relation: string;
let agentnyckel: string;

/** En åtgärd genom REST; statusen asserteras med kroppen i meddelandet. */
async function atgard(bolagId: string, token: string, namn: string, indata: Record<string, unknown>, status = 200) {
  const r = await api.post(`/api/companies/${bolagId}/actions/${namn}`)
    .set('Authorization', `Bearer ${token}`).send(indata);
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
}

/** Ett anrop som ska fällas: statusen, felkoden och detaljernas sökvägar. */
async function fel(token: string, namn: string, indata: Record<string, unknown>): Promise<[number, unknown, string[]]> {
  const r = await api.post(`/api/companies/${bolag}/actions/${namn}`)
    .set('Authorization', `Bearer ${token}`).send(indata);
  const details = (r.body.details ?? []) as { path: string }[];
  return [r.status, r.body.error, details.map((d) => d.path)];
}

type Rad = Record<string, unknown>;

/** Bolagets åtaganden ur listan, också obekräftade AI-löften. */
async function rader(): Promise<Rad[]> {
  return (await atgard(bolag, user.token, 'list_crm_commitments', { include_unconfirmed_ai: true })).result as Rad[];
}

/** Klockslaget och datumet på en rad, läst ur list_crm_commitments per id. */
async function tid(id: string): Promise<[unknown, unknown]> {
  const rad = (await rader()).find((r) => r.id === id);
  expect(rad, `raden ${id}`).toBeDefined();
  return [rad!.due_at, rad!.due_date];
}

/** Egenskaperna i ett JSON-schema, sökta rekursivt. */
function schemanycklar(v: unknown): string[] {
  if (!v || typeof v !== 'object') return [];
  return Object.entries(v).flatMap(([k, value]) => [
    ...(k === 'properties' && value && typeof value === 'object' ? Object.keys(value) : []),
    ...schemanycklar(value),
  ]);
}

beforeAll(async () => {
  user = await registerUser('klockslaget');
  granne = await registerUser('klockslaget-granne');
  bolag = await createCompany(user.token, 'Klockslaget AB');
  grannbolag = await createCompany(granne.token, 'Grannbolaget Klockslag AB');

  const org = await atgard(bolag, user.token, 'upsert_crm_organization', { name: KUND });
  expect(org.result.id, `relationen ${KUND}`).toBeDefined();
  relation = org.result.id as string;

  // Hermes skriver med en agentnyckel: fälten får ursprunget ai.
  const nyckel = await api.post(`/api/companies/${bolag}/agent-tokens`)
    .set('Authorization', `Bearer ${user.token}`).send({ name: 'Hermes klockslag' });
  expect(nyckel.status, JSON.stringify(nyckel.body)).toBe(201);
  agentnyckel = nyckel.body.token as string;
});

describe('klockslaget genom åtgärderna (crm 10.8)', () => {
  it('KA1.1 åtgärderna sparar, rättar och tar bort klockslaget, fäller det utan tidszon och är de enda med fältet', async () => {
    // Given åtgärderna record_crm_commitment och update_crm_commitment genom REST, en relation i bolaget, Davids
    //   token, en agentnyckel (Hermes) och grannbolagets token
    // When i tur och ordning: Hermes sparar A med due_at 2026-12-10T00:30:00+01:00 och rättar A med due_at
    //   2026-12-11T08:15:00+01:00, David sparar B med bara due_date 2026-12-10 och C med due_at
    //   2027-06-10T09:00:00+02:00, David rättar A med due_at null och C med bara due_date 2027-06-12, grannbolaget
    //   rättar B med ett giltigt due_at, D sparas och B rättas med due_at 2026-12-10T09:00:00 utan tidszon, David
    //   rättar B med due_at 2026-12-11T14:00:00+01:00, och manifestet läses
    // Then ger list_crm_commitments A efter varje steg (2026-12-09T23:30:00.000Z, 2026-12-10),
    //   (2026-12-11T07:15:00.000Z, 2026-12-11) och (null, 2026-12-11), Hermes rättning ger kept_human_fields [],
    //   B först (null, 2026-12-10) och efter Davids rättning (2026-12-11T13:00:00.000Z, 2026-12-11), C först
    //   (2027-06-10T07:00:00.000Z, 2027-06-10) och sedan (null, 2027-06-12); grannbolaget får 404; D och B:s
    //   rättning utan tidszon får 400 validation_error med detaljen due_at, D finns inte och B är oförändrad; och
    //   åtgärderna med egenskapen due_at är exakt de två
    // krav: tid(A1) == ("2026-12-09T23:30:00.000Z", "2026-12-10") and tid(A2) == ("2026-12-11T07:15:00.000Z",
    //   "2026-12-11") and behallna(A_hermes) == [] and tid(A3) == (None, "2026-12-11") and tid(B1) == (None,
    //   "2026-12-10") and tid(C1) == ("2027-06-10T07:00:00.000Z", "2027-06-10") and tid(C2) == (None, "2027-06-12")
    //   and granne == 404 and fel(D) == fel(B_fel) == (400, "validation_error", "due_at") and not finns(D) and
    //   tid(B_efter_fel) == tid(B1) and tid(B2) == ("2026-12-11T13:00:00.000Z", "2026-12-11") and
    //   sorted(med_due_at(manifest)) == ["record_crm_commitment", "update_crm_commitment"]
    const atagande = { organization_id: relation, direction: 'we_owe', source_system: 'manual' };

    const a = (await atgard(bolag, agentnyckel, 'record_crm_commitment', {
      ...atagande, body: 'Hermes klockslag A.', occurred_at: '2026-10-01T09:00:00Z',
      due_at: '2026-12-10T00:30:00+01:00',
    })).result.id as string;
    const A1 = await tid(a);
    const aHermes = await atgard(bolag, agentnyckel, 'update_crm_commitment', {
      commitment_id: a, due_at: '2026-12-11T08:15:00+01:00',
    });
    const A2 = await tid(a);

    const b = (await atgard(bolag, user.token, 'record_crm_commitment', {
      ...atagande, body: 'Davids datum B.', occurred_at: '2026-10-02T09:00:00Z', due_date: '2026-12-10',
    })).result.id as string;
    const B1 = await tid(b);
    const c = (await atgard(bolag, user.token, 'record_crm_commitment', {
      ...atagande, body: 'Davids klockslag C.', occurred_at: '2026-10-03T09:00:00Z',
      due_at: '2027-06-10T09:00:00+02:00',
    })).result.id as string;
    const C1 = await tid(c);

    await atgard(bolag, user.token, 'update_crm_commitment', { commitment_id: a, due_at: null });
    const A3 = await tid(a);
    await atgard(bolag, user.token, 'update_crm_commitment', { commitment_id: c, due_date: '2027-06-12' });
    const C2 = await tid(c);

    const grannen = await api.post(`/api/companies/${grannbolag}/actions/update_crm_commitment`)
      .set('Authorization', `Bearer ${granne.token}`).send({ commitment_id: b, due_at: '2026-12-11T14:00:00+01:00' });

    const felD = await fel(user.token, 'record_crm_commitment', {
      ...atagande, body: 'Utan tidszon D.', occurred_at: '2026-10-04T09:00:00Z', due_at: '2026-12-10T09:00:00',
    });
    const felB = await fel(user.token, 'update_crm_commitment', { commitment_id: b, due_at: '2026-12-10T09:00:00' });
    const finnsD = (await rader()).some((r) => r.body === 'Utan tidszon D.');
    const bEfterFel = await tid(b);

    await atgard(bolag, user.token, 'update_crm_commitment', { commitment_id: b, due_at: '2026-12-11T14:00:00+01:00' });
    const B2 = await tid(b);

    const manifest = await api.get(`/api/companies/${bolag}/actions`).set('Authorization', `Bearer ${user.token}`);
    expect(manifest.status, JSON.stringify(manifest.body)).toBe(200);
    const medDueAt = (manifest.body.actions as { name: string; input_schema: unknown }[])
      .filter((m) => schemanycklar(m.input_schema).includes('due_at')).map((m) => m.name).sort();

    expect({
      A1, A2, behallna: aHermes.result.kept_human_fields, A3, B1, C1, C2, granne: grannen.status,
      felD, felB, finnsD, bEfterFel, B2, medDueAt,
    }, 'åtgärderna tog inte emot klockslaget rätt').toEqual({
      A1: ['2026-12-09T23:30:00.000Z', '2026-12-10'],
      A2: ['2026-12-11T07:15:00.000Z', '2026-12-11'],
      behallna: [],
      A3: [null, '2026-12-11'],
      B1: [null, '2026-12-10'],
      C1: ['2027-06-10T07:00:00.000Z', '2027-06-10'],
      C2: [null, '2027-06-12'],
      granne: 404,
      felD: [400, 'validation_error', ['due_at']],
      felB: [400, 'validation_error', ['due_at']],
      finnsD: false,
      bEfterFel: [null, '2026-12-10'],
      B2: ['2026-12-11T13:00:00.000Z', '2026-12-11'],
      medDueAt: ['record_crm_commitment', 'update_crm_commitment'],
    });
  });

  it('KA1.2 MCP-förteckningen beskriver klockslaget i ett eget avsnitt', async () => {
    // Given MCP-förteckningen docs/MCP_ACTIONS.md läst ur repot
    // When avsnittet «## Klockslaget på ett åtagande (crm 10.8)» tas ut till nästa rubrik på nivå två
    // Then står rubriken en gång, och avsnittet nämner due_at, record_crm_commitment, update_crm_commitment,
    //   tidszon och Europe/Stockholm
    // krav: antal(rubrik) == 1 and all(ord in avsnitt for ord in ["due_at", "record_crm_commitment",
    //   "update_crm_commitment", "tidszon", "Europe/Stockholm"])
    const doc = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    const rubrik = '## Klockslaget på ett åtagande (crm 10.8)';
    const delar = doc.split(rubrik);
    const avsnitt = (delar[1] ?? '').split(/\n## /)[0]!;
    const ORD = ['due_at', 'record_crm_commitment', 'update_crm_commitment', 'tidszon', 'Europe/Stockholm'];
    expect({ antal: delar.length - 1, saknas: ORD.filter((ord) => !avsnitt.includes(ord)) },
      'fältet står inte i MCP-förteckningen').toEqual({ antal: 1, saknas: [] });
  });
});
