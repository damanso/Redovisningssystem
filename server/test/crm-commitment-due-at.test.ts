// Story 10.8: åtgärderna för åtaganden tar emot och visar klockslaget. Tjänsten
// sparar redan ett klockslag och sätter datumet ur det (story 10.7); här prövas
// att Hermes och David når det genom samma väg som resten av åtagandet, REST →
// executeAction → det strikta schemat → tjänsten → Postgres, och att fältet bara
// finns i de två åtgärdernas scheman. Facit är literaler, aldrig hämtade ur koden
// som prövas. KA1.3 och KA1.4 kom ur granskningen: schemat godtog en tidpunkt som
// inte finns (2026-02-30T09:00:00+01:00), och tjänsten flyttade den till 2 mars.
//
// Story 10.6: snabbrutan på Min sida tar ett klockslag. Vyn räknar aldrig själv:
// väggtiden i Stockholm blir en tidpunkt i tjänstens dueAtFromLocal (KS1.2), och
// rutten skickar den som due_at till record_crm_commitment (KS1.1).
import { readFile } from 'node:fs/promises';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { IsoDateTimeSchema } from '../src/lib/validation.js';
import { dueAtFromLocal } from '../src/services/crmRelations.js';
import { api, app, createCompany, registerUser, type TestUser } from './helpers.js';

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

  // Felklassen ur granskningen: en sträng som inte är exakt den tidpunkt den skriver. Date.parse rullar ett
  // datum eller en tid som inte finns till en annan dag, läser format som inte är ISO 8601 och tar zoner som
  // Postgres avvisar, så schemat måste fälla allt sådant innan tjänsten normaliserar det.
  const OGILTIGA = [
    '2026-02-30T09:00:00+01:00', // granskarens fall: februari har ingen 30:e
    '2026-04-31T09:00:00Z', // april har 30 dagar
    '2025-02-29T09:00:00+01:00', // 2025 är inget skottår
    '2026-13-01T09:00:00Z', // månad 13
    '2026-00-10T09:00:00Z', // månad 00
    '2026-12-00T09:00:00Z', // dag 00
    '2026-12-10T24:00:00+01:00', // 24:00 rullar till nästa dag
    '2026-12-10T09:60:00+01:00', // minut 60
    '2026-12-10T09:00:60+01:00', // sekund 60
    '2026-12-10T09:00:00+16:00', // zonen utanför Postgres ±15:59
    '2026-12-10T09:00:00+01:60', // zonens minut 60
    '0000-12-10T09:00:00Z', // år 0 finns inte i Postgres
    '+012026-12-10T09:00:00Z', // utökat år
    '2026-12-10 09:00:00+01:00', // mellanslag i stället för T
    '2026-12-10T9:00:00+01:00', // timmen med en siffra
    'Thu, 10 Dec 2026 09:00:00 +0100', // RFC 2822, som Date.parse läser
  ];

  it('KA1.3 (granskningen) båda åtgärderna fäller en tidpunkt som inte finns och lämnar raderna orörda', async () => {
    // Given record_crm_commitment och update_crm_commitment genom REST med Davids token, E sparad med due_at
    //   2026-12-10T09:00:00+01:00, felklassens strängar och giltiga former vid gränserna
    // When varje ogiltig sträng skickas som due_at i en registrering och i en rättning av E, och varje giltig form
    //   sparas och E till sist rättas med skottdagen 2028-02-29T09:00:00+01:00
    // Then får varje ogiltig sträng 400 validation_error med detaljen due_at i båda åtgärderna, ingen registrering
    //   finns och E är oförändrad; de giltiga formerna sparas med sin tidpunkt i UTC och sitt datum i Stockholm
    // krav: fel(v) == (400, "validation_error", ["due_at"]) för varje ogiltig v i båda åtgärderna and inga
    //   registreringar and tid(E_efter) == tid(E0) and tid(giltig) == facit and tid(E_skottdag) == facit
    const atagande = { organization_id: relation, direction: 'we_owe', source_system: 'manual' };
    const krav = 'en tidpunkt som inte finns togs emot, eller en verklig tidpunkt fälldes';

    const e = (await atgard(bolag, user.token, 'record_crm_commitment', {
      ...atagande, body: 'Orörd E.', occurred_at: '2026-10-05T09:00:00Z', due_at: '2026-12-10T09:00:00+01:00',
    })).result.id as string;
    const E0 = await tid(e);

    const felRegistrering: Record<string, unknown> = {};
    const felRattelse: Record<string, unknown> = {};
    for (const [n, v] of OGILTIGA.entries()) {
      felRegistrering[v] = await fel(user.token, 'record_crm_commitment', {
        ...atagande, body: `Ogiltigt klockslag ${n}.`, occurred_at: '2026-10-05T09:00:00Z', due_at: v,
      });
      felRattelse[v] = await fel(user.token, 'update_crm_commitment', { commitment_id: e, due_at: v });
    }
    const registrerade = (await rader()).filter((r) => String(r.body).startsWith('Ogiltigt klockslag')).length;
    const eEfterFel = await tid(e);

    const GILTIGA: [string, [string, string]][] = [
      ['2028-02-29T09:00:00+01:00', ['2028-02-29T08:00:00.000Z', '2028-02-29']], // skottdagen
      ['2026-04-30T23:59:59Z', ['2026-04-30T23:59:59.000Z', '2026-05-01']], // sista sekunden; i Stockholm redan maj
      ['2026-12-10T09:00+01:00', ['2026-12-10T08:00:00.000Z', '2026-12-10']], // utan sekunder
      ['2026-12-10T09:00:00.123456+01:00', ['2026-12-10T08:00:00.123Z', '2026-12-10']], // mikrosekunder
      ['2026-12-10T09:00:00+0100', ['2026-12-10T08:00:00.000Z', '2026-12-10']], // zonen utan kolon
      ['2026-12-10T09:00:00+15:59', ['2026-12-09T17:01:00.000Z', '2026-12-09']], // Postgres yttersta zon
      ['2026-12-10T09:00:00-15:59', ['2026-12-11T00:59:00.000Z', '2026-12-11']],
    ];
    const sparade: Record<string, unknown> = {};
    for (const [v] of GILTIGA) {
      const id = (await atgard(bolag, user.token, 'record_crm_commitment', {
        ...atagande, body: `Giltigt klockslag ${v}.`, occurred_at: '2026-10-05T09:00:00Z', due_at: v,
      })).result.id as string;
      sparade[v] = await tid(id);
    }
    await atgard(bolag, user.token, 'update_crm_commitment', { commitment_id: e, due_at: '2028-02-29T09:00:00+01:00' });
    const eSkottdag = await tid(e);

    const valideringsfel = Object.fromEntries(OGILTIGA.map((v) => [v, [400, 'validation_error', ['due_at']]]));
    expect({ felRegistrering, felRattelse, registrerade, E0, eEfterFel, sparade, eSkottdag }, krav).toEqual({
      felRegistrering: valideringsfel,
      felRattelse: valideringsfel,
      registrerade: 0,
      E0: ['2026-12-10T08:00:00.000Z', '2026-12-10'],
      eEfterFel: ['2026-12-10T08:00:00.000Z', '2026-12-10'],
      sparade: Object.fromEntries(GILTIGA),
      eSkottdag: ['2028-02-29T08:00:00.000Z', '2028-02-29'],
    });
  });

  it('KA1.4 (granskningen) den gemensamma tidpunkten godtar varje verklig dag och fäller dagen efter', () => {
    // Given IsoDateTimeSchema, primitiven i lib/validation.ts som båda åtgärdernas due_at bygger på
    // When varje månads sista dag och dagen efter prövas för ett vanligt år, ett skottår, ett sekelår och ett
    //   400-år, och timme, minut, sekund och zon prövas vid sina gränser
    // Then godtas varje verklig tidpunkt och fälls varje sträng utanför; månadens längd räknas ur Date.UTC,
    //   aldrig ur koden som prövas
    // krav: avvikelser == []
    const avvikelser: string[] = [];
    const prova = (v: string, giltig: boolean) => {
      if (IsoDateTimeSchema.safeParse(v).success !== giltig) avvikelser.push(`${v} ${giltig ? 'fälldes' : 'godtogs'}`);
    };
    for (const ar of [2026, 2028, 2100, 2000]) {
      for (let manad = 1; manad <= 12; manad += 1) {
        const sista = new Date(Date.UTC(ar, manad, 0)).getUTCDate();
        const mm = String(manad).padStart(2, '0');
        prova(`${ar}-${mm}-${sista}T12:00:00+01:00`, true);
        prova(`${ar}-${mm}-${sista + 1}T12:00:00+01:00`, false);
      }
    }
    for (let timme = 0; timme <= 23; timme += 1) prova(`2026-12-10T${String(timme).padStart(2, '0')}:00:00Z`, true);
    for (const v of ['2026-12-10T09:59:00Z', '2026-12-10T09:00:59Z', '2026-12-10T09:00:00+15:59',
      '2026-12-10T09:00:00-15:59', '2026-12-10T09:00:00+00:00']) prova(v, true);
    for (const v of ['2026-12-10T24:00:00Z', '2026-12-10T09:60:00Z', '2026-12-10T09:00:60Z',
      '2026-12-10T09:00:00+16:00', '2026-12-10T09:00:00-16:00', '2026-12-10T09:00:00+01:60',
      '2026-12-10', '2026-12-10T09:00:00', ...OGILTIGA]) prova(v, false);
    expect(avvikelser, 'den gemensamma tidpunkten godtar en tidpunkt som inte finns').toEqual([]);
  });
});

describe('klockslaget i snabbrutan på Min sida (crm 10.6)', () => {
  it('KS1.1 snabbrutan sparar datum och klockslag genom record_crm_commitment och vägrar ett klockslag utan datum', async () => {
    // Given snabbrutan på Min sida med en relation i bolaget och Davids inloggade session
    // When David postar F med datum 2026-12-10 och klockslag 00:30, G med bara datum 2026-12-10, H utan datum och I
    //   med klockslag 09:00 utan datum
    // Then svarar alla fyra 302, list_crm_commitments ger F (2026-12-09T23:30:00.000Z, 2026-12-10), G (null,
    //   2026-12-10) och H (null, null) med source_ref min-sida:, och I sparas inte
    // krav: svar == [302, 302, 302, 302] and tid(F) == ("2026-12-09T23:30:00.000Z", "2026-12-10") and tid(G) ==
    //   (None, "2026-12-10") and tid(H) == (None, None) and ref(F).startswith("min-sida:") and
    //   ref(G).startswith("min-sida:") and not finns(I)
    const ua = supertest.agent(app);
    await ua.post('/app/login').type('form').send({ email: user.email, password: 'mycket-hemligt-losen-123' });
    const back = `/app/c/${bolag}/min-sida`;

    // Formuläret skickar tomma fält som tomma strängar, precis som webbläsaren.
    const svar: number[] = [];
    for (const [text, datum, klockslag] of [
      ['Snabbrutan F.', '2026-12-10', '00:30'],
      ['Snabbrutan G.', '2026-12-10', ''],
      ['Snabbrutan H.', '', ''],
      ['Snabbrutan I.', '', '09:00'],
    ]) {
      const r = await ua.post(`/app/c/${bolag}/min-sida/ny`).type('form')
        .send({ text, datum, klockslag, org: relation, back });
      svar.push(r.status);
    }

    const lista = await rader();
    /** Klockslaget, datumet och om källan är snabbrutan, per rubrik; en rad som saknas står som «saknas». */
    const rad = (body: string) => {
      const r = lista.find((x) => x.body === body);
      return r ? [r.due_at, r.due_date, String(r.source_ref).startsWith('min-sida:')] : 'saknas';
    };

    expect({
      svar, F: rad('Snabbrutan F.'), G: rad('Snabbrutan G.'), H: rad('Snabbrutan H.'), I: rad('Snabbrutan I.'),
    }, 'snabbrutan sparade inte klockslaget rätt').toEqual({
      svar: [302, 302, 302, 302],
      F: ['2026-12-09T23:30:00.000Z', '2026-12-10', true],
      G: [null, '2026-12-10', true],
      H: [null, null, true],
      I: 'saknas',
    });
  });

  it('KS1.2 väggtiden i Stockholm blir en tidpunkt, och en tid som inte finns eller fel form ger undefined', () => {
    // Given dueAtFromLocal exporterad ur tjänsten
    // When den anropas med (2026-12-10, 00:30), (2027-06-10, 09:00), (2027-03-28, 02:30) och (2026-12-10, 9:00)
    // Then blir svaren 2026-12-09T23:30:00.000Z, 2027-06-10T07:00:00.000Z, undefined och undefined
    // krav: svaren == ["2026-12-09T23:30:00.000Z", "2027-06-10T07:00:00.000Z", None, None]
    const svaren = [
      ['2026-12-10', '00:30'], // vintertid, strax efter midnatt: UTC-dagen är en annan
      ['2027-06-10', '09:00'], // sommartid
      ['2027-03-28', '02:30'], // sommartidens hopp: 02:30 finns inte i Stockholm
      ['2026-12-10', '9:00'], // timmen med en siffra
    ].map(([datum, klockslag]) => dueAtFromLocal(datum!, klockslag!));
    expect(svaren, 'väggtiden i Stockholm räknades om fel').toEqual([
      '2026-12-09T23:30:00.000Z', '2027-06-10T07:00:00.000Z', undefined, undefined,
    ]);
  });
});
