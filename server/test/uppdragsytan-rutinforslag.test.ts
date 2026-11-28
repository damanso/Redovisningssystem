// Story 14.4 (FR-13, FR-40, FR-41, NFR-4): ett fällt rutinbyte når David som
// beslutsförslag, och hans ja eller nej registreras med källan kvar. Risken: ett
// fällt byte försvinner tyst, en maskin avgör det, eller samma källhändelse blir
// två frågor; ett nej förbigås av att rutinvägen senare medger källhändelsen.
// Regeln prövas ren; förslaget, verkställigheten, husets ja och nej, posten i
// undantagsvyn och rutinvägens fällda gren prövas mot Postgres genom hela stacken.
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import supertest from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  FORSLAGSBARA_SKAL, RUTINSKAL, RUTINSKALTEXT, arForslagsbart, provaRutinhandelse, type Rutinindata, type Rutinskal,
} from '../src/lib/rutinregel.js';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import { createApproval } from '../src/services/approvals.js';
import { getAction } from '../src/actions/registry.js';
import { MANDATATGARDER, beskrivHandling } from '../src/services/uppdragBeslut.js';
import {
  BESLUTSRADEN, KOBURNA_SLAG, POSTSLAG, beskrivFalltStatusbyte, type Undantag, type Undantagspost,
} from '../src/services/uppdragUndantag.js';
import { forslagHash } from '../src/lib/beslutsunderlag.js';
import { LEVERABELORD } from '../src/lib/bedomningsbegaran.js';
import { importeraOchGodkann } from './uppdragImportHelper.js';
import { LEVERANSKONTRAKT_NVR001 } from './fixtures/leveranskontrakt-nvr-001.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { upsertSvepvarden } from '../src/services/uppdragSvep.js';
import {
  RUTINFORSLAGSHINDER, RUTINSTATUSUTFALLTEXT, RutinforslagSchema, kallhandelseUrForslag, provaRutinforslag, verkstallRutinforslag,
  type Kallhandelse, type Rutinforslag, type Rutinforslagshinder, type Rutinforslagslage,
} from '../src/services/uppdragStatus.js';

// ---------------------------------------------------------------------------
// Riggen: egna kopior av 14.1-provets hjälpare, aldrig importerade ur en annan provfil.
// ---------------------------------------------------------------------------

const PARTER = { godkannare: 'Styrgruppen', godkannare_eskalering: 'Eva Larsson (VD)',
  godkannandeform: 'Telefon eller mejl från Eva Larsson räcker och loggas med datum och kanal', kalla: 'leveranskontraktet' };
type Avtal = { projectId: string; contractId: string };
let user: TestUser;
let companyId: string;
const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = () => `/api/companies/${companyId}`;
async function act(namn: string, kropp: Record<string, unknown>, headers = auth()) {
  return api.post(`${co()}/actions/${namn}`).set(headers).send(kropp);
}
async function ok<T = Record<string, unknown>>(namn: string, kropp: Record<string, unknown>): Promise<T> {
  const res = await act(namn, kropp);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result as T;
}
async function nyttAvtal(namn: string, parter: typeof PARTER | null = PARTER): Promise<Avtal> {
  const projectId = (await ok('create_project', { name: namn })).id as string;
  const contractId = (await ok('skapa_uppdrag', { project_id: projectId, name: namn, signed_date: '2026-09-03' })).contract_id as string;
  await importeraOchGodkann(companyId, auth(), { contract_id: contractId, kontraktstext: LEVERANSKONTRAKT_NVR001 });
  await withAdmin((c) => c.query(`UPDATE contracts SET godkannare=$1, godkannare_eskalering=$2,
    godkannandeform=$3, godkannare_kalla=$4 WHERE id=$5 AND company_id=$6`,
  [parter?.godkannare ?? null, parter?.godkannare_eskalering ?? null, parter?.godkannandeform ?? null,
    parter?.kalla ?? null, contractId, companyId]));
  return { projectId, contractId };
}
const indata = (a: Avtal, kod: string) => ({ contract_id: a.contractId, leverabel_kod: kod });
const paborja = (a: Avtal, kod: string) => ok('paborja_leverabel', indata(a, kod));
async function handelser(a: Avtal) {
  return withAdmin(async (c) => (await c.query(`SELECT h.*, l.kod,
    to_char(h.bekraftat_nar, 'YYYY-MM-DD') AS dag FROM uppdrag_leverabel_handelse h
    JOIN uppdrag_leverabel l ON l.id=h.leverabel_id AND l.company_id=h.company_id
    WHERE h.company_id=$1 AND h.contract_id=$2 ORDER BY h.created_at, h.id`, [companyId, a.contractId])).rows);
}
async function statusar(a: Avtal) {
  return withAdmin(async (c) => (await c.query('SELECT kod, status FROM uppdrag_leverabel WHERE company_id=$1 AND contract_id=$2 ORDER BY kod', [companyId, a.contractId])).rows);
}
async function referenser(a: Avtal) {
  return withAdmin(async (c) => (await c.query('SELECT * FROM uppdrag_referens WHERE company_id=$1 AND contract_id=$2 ORDER BY id', [companyId, a.contractId])).rows);
}
const TROSKLAR = { procent: 5, golv_ore: 0, golv_timmar: 0, dagar: 5 };
async function skrivIndikator(a: Avtal, larm: unknown[]) {
  await withTenantTransaction(user.userId, companyId, (c) => upsertSvepvarden(c, companyId, a.contractId,
    [{ nyckel: 'troskellarm', kalla: 'redovisning', varde: { trosklar: TROSKLAR, larm, utan_egen_ram: [] } }]));
}
const friskIndikator = (a: Avtal) => skrivIndikator(a, []);
async function rutinavtal(namn: string, parter: typeof PARTER | null = PARTER): Promise<Avtal> {
  const a = await nyttAvtal(namn, parter);
  await friskIndikator(a);
  return a;
}
const TRANSMITTAL = (kod: string): Kallhandelse => ({ typ: 'transmittal',
  handling: { sort: 'mejl', extern_id: `<overlamning-${kod}@nvr.se>`, extern_kalla: 'gmail:locollabs' }, handelse_datum: '2026-09-12' });
const GODKANNANDE = (kod: string, godkand_av: string, kanal: 'telefon' | 'mejl' | 'mote' | 'protokoll' = 'mejl'): Kallhandelse => ({
  typ: 'godkannande', handling: { sort: 'mejl', extern_id: `<godkant-${kod}@nvr.se>`, extern_kalla: 'gmail:locollabs' },
  handelse_datum: '2026-09-15', godkand_av, kanal });
const overlamna = (a: Avtal, kod: string) =>
  ok('bekrafta_statusbyte', { ...indata(a, kod), utfall: 'bekraftad', handling: TRANSMITTAL(kod).handling });
// Köpostens indata ur källhändelsen, prövat med schemat: fältnamnen är förslagets, nyckeln räknas här för hand.
function forslagUr(a: Pick<Avtal, 'contractId'>, kod: string, k: Kallhandelse, rutinskal: Rutinskal[]): Rutinforslag {
  const kanoniskt = k.handling.sort === 'mejl' ? k.handling.extern_id.replace(/^<(.*)>$/, '$1') : k.handling.extern_id;
  return RutinforslagSchema.parse({
    contract_id: a.contractId, leverabel_kod: kod, kallhandelse_typ: k.typ, handling_sort: k.handling.sort,
    handling_identitet: k.handling.extern_id, handling_kalla: k.handling.extern_kalla, handelse_datum: k.handelse_datum,
    ...(k.typ === 'godkannande' ? { godkand_av: k.godkand_av, godkannandekanal: k.kanal } : {}),
    kallhandelse_ref: `${k.handling.sort}:${kanoniskt}`, rutinskal,
  });
}
const verkstall = (f: Rutinforslag) =>
  withTenantTransaction(user.userId, companyId, (c) => verkstallRutinforslag(c, companyId, user.userId, f));

// Uppgift 3: köposten planteras som rutinvägen köar den, med actor agent och prövat indata.
let agentToken: string;
const agentAuth = () => ({ Authorization: `Bearer ${agentToken}` });
const vy = supertest.agent(app);
async function plantera(a: Avtal, kod: string, k: Kallhandelse, rutinskal: Rutinskal[]): Promise<string> {
  return withTenantTransaction(user.userId, companyId, async (c) =>
    (await createApproval(c, companyId, user.userId, 'agent', 'registrera_fallt_rutinbyte', forslagUr(a, kod, k, rutinskal))).id);
}
const godkann = (id: string, headers = auth()) => api.post(`${co()}/approvals/${id}/approve`).set(headers).send({});
const avboj = (id: string, skal: string, headers = auth()) => act('avboj_beslutsforslag', { approval_id: id, skal }, headers);
async function beslutsrader(a: Avtal) {
  return withAdmin(async (c) => (await c.query('SELECT * FROM uppdrag_beslut WHERE company_id=$1 AND contract_id=$2 ORDER BY created_at, id',
    [companyId, a.contractId])).rows);
}
async function kopost(id: string) {
  return withAdmin(async (c) => (await c.query('SELECT * FROM action_approvals WHERE company_id=$1 AND id=$2', [companyId, id])).rows[0]);
}
async function undantag(headers = auth()): Promise<Undantag> {
  const res = await act('las_undantag', {}, headers);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result as Undantag;
}
async function lage(a: Avtal) {
  return ok<{ beslut: { registrerade: Array<{ approval_id: string; handling: unknown }>; mottagna: Array<{ approval_id: string }> } }>(
    'las_uppdragslage', { project_id: a.projectId });
}
async function register(a: Avtal) {
  return ok<Array<{ kod: string; status: string; revision: number | null }>>('las_leverabelregister', { contract_id: a.contractId });
}
// Sakläget kring avtalet: det ett nej eller ett inaktuellt ja aldrig får ändra.
async function sakFor(a: Avtal) {
  return { statusar: await statusar(a), handelser: await handelser(a), referenser: await referenser(a) };
}
const vyn = () => `/app/c/${companyId}/uppdrag`;
async function artikel(id: string): Promise<string> {
  const res = await vy.get(vyn());
  expect(res.status, res.text).toBe(200);
  const i = res.text.search(new RegExp(`<article[^>]*\\bid="post-${id}"`));
  expect(i, `artikeln post-${id}`).toBeGreaterThan(-1);
  return res.text.slice(i, res.text.indexOf('</article>', i) + '</article>'.length);
}
const formularen = (a: string) => [...a.matchAll(/<form\b[\s\S]*?<\/form>/g)].map((m) => m[0]);
// Läsvärdenas lästid skiljer två läsningar åt; allt annat ska vara lika.
function utanLastid(p: Undantagspost): Undantagspost {
  const kopia = structuredClone(p);
  for (const v of [kopia.uppdrag, kopia.forslag, kopia.skal, kopia.kallor]) v.last_nar = 'X';
  return kopia;
}

// Uppgift 4: rutinvägen som Hermes anropar den, och sakläget kring avtalet.
const rutin = (a: Pick<Avtal, 'contractId'>, kod: string, kallhandelse: Kallhandelse) =>
  act('registrera_rutinstatus', { contract_id: a.contractId, leverabel_kod: kod, kallhandelse }, agentAuth());
async function koposter(bolag = companyId) {
  return withAdmin(async (c) => Number((await c.query('SELECT count(*) AS n FROM action_approvals WHERE company_id=$1', [bolag])).rows[0].n));
}
async function svepcache(a: Avtal) {
  return withAdmin(async (c) => (await c.query('SELECT nyckel, varde FROM uppdrag_svepvarde WHERE company_id=$1 AND contract_id=$2 ORDER BY nyckel',
    [companyId, a.contractId])).rows);
}
const tandIndikator = (a: Avtal, kod: string) => skrivIndikator(a, [{ ram: 'dagar', kod, slutdatum: '2026-09-13', precision: null,
  arvt_fran: null, forsening_dagar: 10, troskel_dagar: 5 }]);
// Det ett fällt anrop aldrig får ändra: statusar, händelser, referenser och svepcachen.
async function saklage(a: Avtal) {
  return { ...await sakFor(a), svepcache: await svepcache(a) };
}
// Som `saklage`, och dessutom köposterna och undantagsvyns poster.
async function ofort(a: Avtal) {
  return { ...await saklage(a), koposter: await koposter(), undantag: (await undantag()).poster.map((p) => p.id) };
}
const tandSignal = (a: Avtal) => ok<{ id: string }>('tand_scopesignal', { contract_id: a.contractId, fras: 'kan ni även ta' });
const NYCKLAR_FORESLAGEN = ['approval_id', 'leverabel_kod', 'skal', 'status', 'utfall'];

beforeAll(async () => {
  user = await registerUser('rutinforslag');
  companyId = await createCompany(user.token, 'Rutinforslag AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  const tok = await api.post(`${co()}/agent-tokens`).set(auth()).send({ name: 'Rutinforslagsprov' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentToken = tok.body.token;
  const login = await vy.post('/app/login').type('form').send({ email: user.email, password: 'mycket-hemligt-losen-123' });
  expect(login.status).toBe(302);
});

// ---------------------------------------------------------------------------
// R: förslagsbara skäl, ren
// ---------------------------------------------------------------------------

const NVR = { godkannare: 'Styrgruppen', godkannare_eskalering: 'Eva Larsson (VD)' };
const KEDJA = ['L1', 'STEG1', 'ROT'];
const bas: Omit<Rutinindata, 'typ'> = { status: 'pagar', oppna_signaler: 0, larmkoder: [], leverabelkedja: KEDJA, parter: NVR };
const transmittal = (over: Partial<Rutinindata> = {}): Rutinindata => ({ ...bas, typ: 'transmittal', ...over });
const godkannande = (godkand_av: string, over: Partial<Rutinindata> = {}): Rutinindata =>
  ({ ...bas, status: 'levererad', typ: 'godkannande', godkand_av, ...over });
function djupfrys<T>(v: T): T {
  const fryst = structuredClone(v);
  const frys = (x: unknown) => {
    if (x && typeof x === 'object') {
      for (const y of Object.values(x)) frys(y);
      Object.freeze(x);
    }
  };
  frys(fryst);
  return fryst;
}

describe('Story 14.4: förslagsbara skäl (ren)', () => {
  it('14.4-R1: tre förslagsbara skäl, en delmängd av regelns skäl i samma ordning', () => {
    expect([...FORSLAGSBARA_SKAL]).toEqual(['obehorig_godkannare', 'signal_tand', 'indikator_tand']);
    const iRegeln = FORSLAGSBARA_SKAL.map((s) => RUTINSKAL.indexOf(s));
    for (const i of iRegeln) expect(i).toBeGreaterThanOrEqual(0);
    expect(iRegeln).toEqual([...iRegeln].sort((x, y) => x - y));
  });

  it('14.4-R2: sant precis när listan inte är tom och varje skäl är förslagsbart', () => {
    const sanna: Rutinskal[][] = [
      ['obehorig_godkannare'], ['signal_tand'], ['indikator_tand'], ['signal_tand', 'indikator_tand'],
      ['obehorig_godkannare', 'signal_tand'],
    ];
    const falska: Rutinskal[][] = [
      [], ['fel_utgangslage'], ['saknad_mottagare'], ['indikator_olast'], ['obehorig_godkannare', 'indikator_olast'],
      ['fel_utgangslage', 'signal_tand'], ['saknad_mottagare', 'obehorig_godkannare'],
    ];
    for (const s of sanna) expect(arForslagsbart(s), s.join(',')).toBe(true);
    for (const s of falska) expect(arForslagsbart(s), s.join(',')).toBe(false);
  });

  it('14.4-R3: regelns skäl för varje fällt indata, och frysta indata ger samma svar', () => {
    const fall: Array<[string, Rutinindata]> = [
      ['signal', transmittal({ oppna_signaler: 1 })],
      ['indikator', transmittal({ larmkoder: ['STEG1'] })],
      ['oläst', transmittal({ larmkoder: null })],
      ['obehörig', godkannande('Hermes')],
      ['fel läge', transmittal({ status: 'ej_paborjad' })],
      ['mottagare', transmittal({ parter: { godkannare: null, godkannare_eskalering: null } })],
      ['signal och oläst', transmittal({ oppna_signaler: 1, larmkoder: null })],
      ['obehörig och indikator', godkannande('Eva Larsson', { larmkoder: ['L1'] })],
    ];
    const utfall: Record<string, boolean> = {};
    for (const [namn, x] of fall) {
      const u = provaRutinhandelse(x);
      expect(u.medges, namn).toBe(false);
      const skal = u.medges ? [] : u.skal;
      const forvantat = skal.length > 0 && skal.every((s) => (FORSLAGSBARA_SKAL as readonly string[]).includes(s));
      expect(arForslagsbart(skal), namn).toBe(forvantat);
      utfall[namn] = forvantat;
      const fryst = djupfrys(skal);
      expect(arForslagsbart(fryst), namn).toBe(arForslagsbart(fryst));
      expect(fryst).toEqual(skal);
    }
    // Negativ kontroll: båda utfallen förekommer, så likheten ovan säger något.
    expect(utfall).toEqual({
      signal: true, indikator: true, oläst: false, obehörig: true, 'fel läge': false, mottagare: false,
      'signal och oläst': false, 'obehörig och indikator': true,
    });
  });
});

// ---------------------------------------------------------------------------
// S: förslaget och verkställigheten i tjänsten
// ---------------------------------------------------------------------------

const ETT_AVTAL = { contractId: '00000000-0000-4000-8000-000000000001' };

describe('Story 14.4: förslaget och verkställigheten i tjänsten', () => {
  it('14.4-S1: schemat godtar förslagets två former och fäller nio felaktiga', () => {
    const t = forslagUr(ETT_AVTAL, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const g = forslagUr(ETT_AVTAL, 'L2', GODKANNANDE('L2', 'Eva Larsson'), ['obehorig_godkannare']);
    expect(RutinforslagSchema.safeParse(t).success).toBe(true);
    expect(RutinforslagSchema.safeParse(g).success).toBe(true);
    const utanKanal: Record<string, unknown> = { ...g };
    delete utanKanal.godkannandekanal;
    const fel: Record<string, unknown> = {
      'extra fält': { ...t, status: 'levererad' },
      'avsändare på en transmittal': { ...t, godkand_av: 'Styrgruppen' },
      'godkännande utan kanal': utanKanal,
      'en adress': { ...t, handling_identitet: 'https://mail.google.com/x', kallhandelse_ref: 'mejl:https://mail.google.com/x' },
      'fel nyckel': { ...t, kallhandelse_ref: 'mejl:nagot-annat@nvr.se' },
      'inga skäl': { ...t, rutinskal: [] },
      'skäl utanför listan': { ...t, rutinskal: ['fel_utgangslage'] },
      'fel ordning': { ...t, rutinskal: ['indikator_tand', 'signal_tand'] },
      'tomt objekt': {},
    };
    for (const [namn, x] of Object.entries(fel)) expect(RutinforslagSchema.safeParse(x).success, namn).toBe(false);
    // Negativ kontroll: dubbletten fälls också, och samma skäl i rätt ordning går igenom.
    expect(RutinforslagSchema.safeParse({ ...t, rutinskal: ['signal_tand', 'signal_tand'] }).success).toBe(false);
    expect(RutinforslagSchema.safeParse({ ...t, rutinskal: ['signal_tand', 'indikator_tand'] }).success).toBe(true);
  });

  it('14.4-S2: källhändelsen ur förslaget är den förslaget byggdes ur', () => {
    for (const k of [TRANSMITTAL('L1'), GODKANNANDE('L2', 'Eva Larsson', 'telefon')]) {
      expect(kallhandelseUrForslag(forslagUr(ETT_AVTAL, 'L1', k, ['signal_tand']))).toEqual(k);
    }
  });

  it('14.4-S3: verkställigheten registrerar som människa med Davids id, handlingen och källhändelsens nyckel', async () => {
    const a = await nyttAvtal('14.4 S3'); await paborja(a, 'L1');
    const r = await verkstall(forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']));
    expect(r).toMatchObject({ utfall: 'registrerad', status: 'levererad', revision: 1, mottagare: 'Styrgruppen',
      registrerad_av: 'manniska', kallhandelse_ref: 'mejl:overlamning-L1@nvr.se', referens_id: expect.any(String) });
    expect((await handelser(a)).at(-1)).toMatchObject({ id: r.handelse_id, kod: 'L1', fran: 'pagar', till: 'levererad',
      registrerad_av: 'manniska', bekraftat_av: user.userId, kallhandelse_typ: 'transmittal',
      kallhandelse_ref: 'mejl:overlamning-L1@nvr.se', referens_id: r.referens_id, kallhandelse_aktor: null, dag: '2026-09-12' });
    expect(await referenser(a)).toContainEqual(expect.objectContaining({ extern_nyckel: 'registerkopia', ko_status: 'koad' }));

    await paborja(a, 'L2'); await overlamna(a, 'L2');
    const g = await verkstall(forslagUr(a, 'L2', GODKANNANDE('L2', 'Eva Larsson'), ['obehorig_godkannare']));
    expect(g).toMatchObject({ utfall: 'registrerad', status: 'godkand', revision: null, mottagare: 'Styrgruppen',
      registrerad_av: 'manniska', kallhandelse_aktor: 'Eva Larsson' });
    expect((await handelser(a)).at(-1)).toMatchObject({ id: g.handelse_id, kod: 'L2', till: 'godkand', registrerad_av: 'manniska',
      bekraftat_av: user.userId, kallhandelse_aktor: 'Eva Larsson', kanal: 'mejl', mottagare: 'Styrgruppen', dag: '2026-09-15' });

    // Negativ kontroll: rutinvägen i samma prov registrerar fortfarande som systemet, utan signatur.
    const b = await rutinavtal('14.4 S3 rutin'); await paborja(b, 'L1');
    const rutin = await ok<{ utfall: string; registrerad_av: string; handelse_id: string }>('registrera_rutinstatus',
      { ...indata(b, 'L1'), kallhandelse: TRANSMITTAL('L1') });
    expect(rutin).toMatchObject({ utfall: 'registrerad', registrerad_av: 'system' });
    expect((await handelser(b)).at(-1)).toMatchObject({ id: rutin.handelse_id, registrerad_av: 'system', bekraftat_av: null });
  });

  it('14.4-S4: ett förslag vars leverabel bytt läge fälls före varje skrivning', async () => {
    const a = await nyttAvtal('14.4 S4'); await paborja(a, 'L1'); await overlamna(a, 'L1');
    const fore = { handelser: await handelser(a), statusar: await statusar(a), referenser: await referenser(a) };
    await expect(verkstall(forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand'])))
      .rejects.toMatchObject({ status: 409, code: 'forslaget_inaktuellt' });
    expect({ handelser: await handelser(a), statusar: await statusar(a), referenser: await referenser(a) }).toEqual(fore);
    expect(fore.statusar.find((s) => s.kod === 'L1')!.status).toBe('levererad');
  });

  it('14.4-S5: utan avtalets mottagare 409, en okänd leverabel 404, och ingen skrivning', async () => {
    const a = await nyttAvtal('14.4 S5', null); await paborja(a, 'L1');
    const fore = { handelser: await handelser(a), statusar: await statusar(a), referenser: await referenser(a) };
    await expect(verkstall(forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand'])))
      .rejects.toMatchObject({ status: 409, code: 'saknad_mottagare' });
    await expect(verkstall(forslagUr(a, 'L99', TRANSMITTAL('L99'), ['signal_tand'])))
      .rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect({ handelser: await handelser(a), statusar: await statusar(a), referenser: await referenser(a) }).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// K: ja och nej genom husets mekanism
// ---------------------------------------------------------------------------

describe('Story 14.4: ja och nej genom husets mekanism', () => {
  it('14.4-K1: åtgärden är ett köburet mandat med två faser, och posten står i tillåtelselistan', () => {
    const atgard = getAction('registrera_fallt_rutinbyte');
    expect(atgard).toBeDefined();
    expect(atgard!.sensitivity).toBe('sensitive');
    expect(atgard!.tvafas).toBe(true);
    expect(atgard!.vidAvslag).toBeTypeOf('function');
    expect(atgard!.kravManniska).toBeFalsy();
    expect(atgard!.koasForAgent).toBeFalsy();
    expect(atgard!.description?.trim()).toBeTruthy();
    expect(atgard!.koasAvSvepet?.(forslagUr(ETT_AVTAL, 'L1', TRANSMITTAL('L1'), ['signal_tand']) as never)).toBe(true);
    expect(MANDATATGARDER).toContain('registrera_fallt_rutinbyte');
    expect(KOBURNA_SLAG.fallt_statusbyte).toEqual(['registrera_fallt_rutinbyte']);
    expect(POSTSLAG.at(-1)).toBe('fallt_statusbyte');
  });

  it('14.4-K2: ett direkt anrop från människa eller agent köar ingenting', async () => {
    const a = await nyttAvtal('14.4 K2'); await paborja(a, 'L1');
    const indata = forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const antal = async () => withAdmin(async (c) => Number((await c.query('SELECT count(*) AS n FROM action_approvals WHERE company_id=$1',
      [companyId])).rows[0].n));
    const fore = await antal();
    for (const headers of [auth(), agentAuth()]) {
      const res = await act('registrera_fallt_rutinbyte', indata, headers);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.error).toBe('koas_av_svepet');
    }
    expect(await antal()).toBe(fore);
  });

  it('14.4-K3: Davids ja registrerar bytet som människa och binder förslaget till handlingen', async () => {
    const a = await nyttAvtal('14.4 K3'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const res = await godkann(id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.approval.status).toBe('executed');
    const h = (await handelser(a)).at(-1)!;
    expect(h).toMatchObject({ kod: 'L1', till: 'levererad', registrerad_av: 'manniska', bekraftat_av: user.userId,
      kallhandelse_typ: 'transmittal', kallhandelse_ref: 'mejl:overlamning-L1@nvr.se', referens_id: expect.any(String) });
    expect((await statusar(a)).find((s) => s.kod === 'L1')!.status).toBe('levererad');
    const q = await kopost(id);
    const rader = (await beslutsrader(a)).filter((r) => r.approval_id === id);
    expect(rader).toHaveLength(1);
    const rad = rader[0]!;
    expect(rad).toMatchObject({ utfall: 'ja', kalla_typ: 'koforslag', kalla_id: id, beslutad_av: user.userId });
    expect(rad.handling).toEqual({ typ: 'statusbyte_registrerat', leverabel_kod: 'L1', fran: 'pagar', till: 'levererad',
      handelse_id: h.id, referens_id: h.referens_id, kallhandelse_typ: 'transmittal', kallhandelse_ref: 'mejl:overlamning-L1@nvr.se' });
    expect(rad.underlag.indata).toEqual(q.input);
    expect(typeof rad.underlag.skal === 'string' && rad.underlag.skal.length > 0).toBe(true);
    expect(typeof rad.underlag.ja_registrerar === 'string' && rad.underlag.ja_registrerar.length > 0).toBe(true);
    expect(rad.forslag_hash).toBe(forslagHash(rad.underlag));
    const registrerad = (await lage(a)).beslut.registrerade.find((r) => r.approval_id === id);
    expect(registrerad).toBeDefined();
    const text = beskrivHandling(registrerad!.handling);
    expect(text).toContain('L1');
    expect(text).toContain('levererad');
  });

  it('14.4-K4: ett ja på ett godkännande från en obehörig avsändare bär källans aktör och Davids signatur', async () => {
    const a = await nyttAvtal('14.4 K4'); await paborja(a, 'L2'); await overlamna(a, 'L2');
    const id = await plantera(a, 'L2', GODKANNANDE('L2', 'Eva Larsson'), ['obehorig_godkannare']);
    const res = await godkann(id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toMatchObject({ utfall: 'registrerad', status: 'godkand' });
    expect((await handelser(a)).at(-1)).toMatchObject({ kod: 'L2', till: 'godkand', registrerad_av: 'manniska', bekraftat_av: user.userId,
      kallhandelse_aktor: 'Eva Larsson', kanal: 'mejl', mottagare: 'Styrgruppen', revision: null });
    const rad = (await beslutsrader(a)).find((r) => r.approval_id === id)!;
    expect(rad.handling).toMatchObject({ typ: 'statusbyte_registrerat', leverabel_kod: 'L2', fran: 'levererad', till: 'godkand' });
    expect((await register(a)).find((x) => x.kod === 'L2')).toMatchObject({ status: 'godkand', revision: 1 });
  });

  it('14.4-K5: Davids nej med skäl sparas med förslaget och ändrar inget läge', async () => {
    const a = await nyttAvtal('14.4 K5'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const fore = await sakFor(a);
    const res = await avboj(id, 'Inte levererat än');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toEqual({ approval_id: id, status: 'rejected', verkstalld: true });
    const rader = (await beslutsrader(a)).filter((r) => r.approval_id === id);
    expect(rader).toHaveLength(1);
    expect(rader[0]).toMatchObject({ utfall: 'nej', skal: 'Inte levererat än', handling: null, utkast: null, kalla_typ: 'koforslag', kalla_id: id });
    expect(await sakFor(a)).toEqual(fore);
    expect((await kopost(id)).result).toEqual({ vid_avslag: { beslut_id: rader[0]!.id } });
  });

  it('14.4-K6: ett ja som inte längre går att utföra står kvar som mottaget och visas aldrig som genomfört', async () => {
    const a = await nyttAvtal('14.4 K6'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    await overlamna(a, 'L1');
    const fore = await sakFor(a);
    // Tvåfas: mottaget men inte verkställt svarar 202 i REST (B-2), inte 200.
    const res = await godkann(id);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.approval.status).toBe('approved');
    expect(res.body.result).toBeNull();
    const forKoposten = async () => (await beslutsrader(a)).filter((r) => r.approval_id === id);
    expect(await forKoposten()).toEqual([]);
    expect(await sakFor(a)).toEqual(fore);
    expect(fore.handelser.filter((h) => h.kallhandelse_ref !== null)).toEqual([]);
    expect(fore.handelser.filter((h) => h.kod === 'L1' && h.till === 'levererad')).toHaveLength(1);
    const l = await lage(a);
    expect(l.beslut.mottagna.map((m) => m.approval_id)).toContain(id);
    expect(l.beslut.registrerade.map((r) => r.approval_id)).not.toContain(id);
    expect((await undantag()).poster.map((p) => p.id)).not.toContain(id);

    const mottagna = await withAdmin(async (c) => (await c.query(`SELECT id FROM action_approvals
      WHERE company_id=$1 AND status='approved' AND result IS NULL AND decided_by IS NOT NULL`, [companyId])).rows.map((r) => r.id));
    expect(mottagna).toContain(id);
    const svep = await ok<{ mottagna_beslut: unknown }>('kor_uppdragssvep', {});
    expect(svep.mottagna_beslut).toEqual({ verkstallda: 0, kvar: mottagna.length });
    expect(await kopost(id)).toMatchObject({ status: 'approved', result: null });
    expect(await forKoposten()).toEqual([]);
    expect(await sakFor(a)).toEqual(fore);
  });

  it('14.4-K7: en agent och ett grannbolag avgör aldrig förslaget', async () => {
    const a = await nyttAvtal('14.4 K7'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const fore = { sak: await sakFor(a), beslut: await beslutsrader(a) };
    const ja = await godkann(id, agentAuth());
    expect(ja.status, JSON.stringify(ja.body)).toBe(403);
    expect(ja.body.error).toBe('human_approval_required');
    const nej = await avboj(id, 'Agentens nej', agentAuth());
    expect(nej.status, JSON.stringify(nej.body)).toBe(403);
    expect(nej.body.error).toBe('human_required');
    const granne = await registerUser('rutinforslag-granne');
    await createCompany(granne.token, 'Grannen AB');
    const annan = await avboj(id, 'Grannens nej', { Authorization: `Bearer ${granne.token}` });
    expect(annan.status, JSON.stringify(annan.body)).toBe(404);
    expect((await kopost(id)).status).toBe('pending');
    expect({ sak: await sakFor(a), beslut: await beslutsrader(a) }).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// U: posten i undantagsvyn
// ---------------------------------------------------------------------------

const TID = '2026-11-28T12:00:00.000Z';
const UPPDRAG = { project_id: 'p', number: 14, name: 'NVR-001', contract_id: ETT_AVTAL.contractId, contract_name: 'Leveranskontrakt' };
// Läget utan hinder: avtalets godkännare finns, och handlingen är varken länkad, utanför spärren eller registerkopian.
const LEDIGT: Rutinforslagslage = { leverabel_id: 'l', status: 'pagar', godkannare: 'Styrgruppen',
  handling_lankad: false, handling_utanfor_sparr: false, handling_registerkopia: false };
function rentUnderlag(f: Rutinforslag, status: string, over: Partial<Rutinforslagslage> = {}) {
  return { kopost: { id: 'q', action: 'registrera_fallt_rutinbyte', input: f as unknown as Record<string, unknown>,
    requested_actor: 'agent' as const, created_at: new Date(TID) }, uppdrag: UPPDRAG, forslag: f, lage: { ...LEDIGT, status, ...over } };
}
function texter(p: Undantagspost): string[] {
  return [p.val.text, p.varfor_mandat, p.ja_registrerar, p.forslag.varde?.fran ?? '', p.forslag.varde?.till ?? '', p.skal.varde ?? ''];
}

describe('Story 14.4: posten i undantagsvyn', () => {
  it('14.4-U1: posten säger valet, varför mandatet krävs, källan och vad ett ja registrerar', () => {
    const f = forslagUr(ETT_AVTAL, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const p = beskrivFalltStatusbyte(rentUnderlag(f, 'pagar'), '/app/c/bolag', TID);
    expect(p).toMatchObject({ slag: 'fallt_statusbyte', identitet: 'kopost', atgard: 'registrera_fallt_rutinbyte', statusbyte: { genomforbart: true } });
    expect(p.val.kod).toBe('ja_nej');
    expect(p.val.text).toContain('L1'); expect(p.val.text).toContain(LEVERABELORD.levererad);
    expect(p.varfor_mandat).toContain(RUTINSKALTEXT.signal_tand);
    expect(p.forslag.lage).toBe('last');
    expect(p.forslag.varde!.fran).toContain('L1'); expect(p.forslag.varde!.fran).toContain(LEVERABELORD.pagar);
    expect(p.forslag.varde!.till).toBe(LEVERABELORD.levererad); expect(p.forslag.varde!.belopp_ore).toBeNull();
    expect(p.skal.lage).toBe('last');
    expect(p.skal.varde).toContain('overlamning-L1@nvr.se'); expect(p.skal.varde).toContain('2026-09-12');
    expect(p.ja_registrerar.endsWith(BESLUTSRADEN)).toBe(true);
    expect(p.kallor.varde).toEqual([{ typ: 'yta', etikett: 'Läget', sokvag: '/app/c/bolag/projects/p/laget' }]);

    const inaktuell = beskrivFalltStatusbyte(rentUnderlag(f, 'levererad'), '/app/c/bolag', TID);
    expect(inaktuell.statusbyte).toEqual({ genomforbart: false });
    expect(inaktuell.skal.varde!.startsWith('Läget har ändrats sedan förslaget')).toBe(true);
    expect(inaktuell.skal.varde).toContain(LEVERABELORD.levererad);
    expect(inaktuell.ja_registrerar).toContain('Ett ja kan inte verkställas');
    expect(inaktuell.ja_registrerar.endsWith(BESLUTSRADEN)).toBe(true);

    const g = forslagUr(ETT_AVTAL, 'L2', GODKANNANDE('L2', 'Eva Larsson', 'telefon'), ['obehorig_godkannare']);
    const gp = beskrivFalltStatusbyte(rentUnderlag(g, 'levererad'), '/app/c/bolag', TID);
    for (const del of ['Eva Larsson', 'telefon', '2026-09-15']) expect(gp.skal.varde).toContain(del);
    expect(gp.varfor_mandat).toContain(RUTINSKALTEXT.obehorig_godkannare);
    expect(gp.statusbyte).toEqual({ genomforbart: true });

    const nycklar = Object.keys(f).concat(['godkand_av', 'godkannandekanal']);
    for (const post of [p, inaktuell, gp]) {
      for (const t of texter(post)) {
        expect(t).not.toContain('%');
        for (const k of nycklar) expect(t, k).not.toContain(k);
      }
    }
  });

  it('14.4-U2: läsvägen ger posten med uppdraget och Läget som källa, lika för agenten', async () => {
    const a = await nyttAvtal('14.4 U2'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const poster = (await undantag()).poster.filter((p) => p.id === id);
    expect(poster).toHaveLength(1);
    const p = poster[0]!;
    expect(p.slag).toBe('fallt_statusbyte');
    expect(p.uppdrag).toMatchObject({ lage: 'last', varde: { project_id: a.projectId, name: '14.4 U2', contract_id: a.contractId } });
    expect(p.kallor).toMatchObject({ lage: 'last' });
    expect(p.kallor.varde).toContainEqual({ typ: 'yta', etikett: 'Läget', sokvag: `/app/c/${companyId}/projects/${a.projectId}/laget` });
    const agentens = (await undantag(agentAuth())).poster.find((x) => x.id === id);
    expect(agentens).toBeDefined();
    expect(utanLastid(agentens!)).toEqual(utanLastid(p));
  });

  it('14.4-U3: undantagsvyn visar ja och nej med skäl, och vyns ja registrerar', async () => {
    const a = await nyttAvtal('14.4 U3'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const art = await artikel(id);
    expect(art).toContain('data-postslag="fallt_statusbyte"');
    const f = formularen(art);
    expect(f).toHaveLength(2);
    for (const form of f) expect(form).toContain(`method="post" action="${vyn()}"`);
    const [ja, nej] = f as [string, string];
    expect(ja).toContain('name="handling" value="ja"'); expect(ja).toContain(`name="approval_id" value="${id}"`);
    expect(nej).toContain('name="handling" value="nej"'); expect(nej).toContain(`name="approval_id" value="${id}"`);
    const skal = nej.indexOf('<textarea name="skal" rows="2" maxlength="300" required>');
    expect(skal).toBeGreaterThan(-1);
    expect(skal).toBeLessThan(nej.indexOf('>Nej</button>'));
    expect(art).not.toContain('<details');
    expect(art).not.toContain('Inte nu');

    const post = await vy.post(vyn()).type('form').send({ handling: 'ja', approval_id: id });
    expect(post.status).toBe(302);
    expect(post.headers.location).toBe(`/app/c/${companyId}/projects/${a.projectId}/laget#beslut-${id}`);
    expect((await kopost(id)).status).toBe('executed');
    expect((await handelser(a)).at(-1)).toMatchObject({ kod: 'L1', registrerad_av: 'manniska', bekraftat_av: user.userId,
      kallhandelse_ref: 'mejl:overlamning-L1@nvr.se' });
    expect((await beslutsrader(a)).filter((r) => r.approval_id === id).map((r) => r.utfall)).toEqual(['ja']);
  });

  it('14.4-U4: har leverabeln bytt läge sedan förslaget står posten kvar med bara nej', async () => {
    const a = await nyttAvtal('14.4 U4'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    await overlamna(a, 'L1');
    const p = (await undantag()).poster.find((x) => x.id === id);
    expect(p).toBeDefined();
    expect(p!.skal.varde!.startsWith('Läget har ändrats sedan förslaget')).toBe(true);
    expect(p!.skal.varde).toContain(LEVERABELORD.levererad);
    expect(p!.ja_registrerar).toContain('Ett ja kan inte verkställas');
    expect(p!.statusbyte).toEqual({ genomforbart: false });
    const art = await artikel(id);
    const f = formularen(art);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('name="handling" value="nej"'); expect(f[0]).toContain(`name="approval_id" value="${id}"`);
    const skal = f[0]!.indexOf('<textarea name="skal" rows="2" maxlength="300" required>');
    expect(skal).toBeGreaterThan(-1);
    expect(skal).toBeLessThan(f[0]!.indexOf('>Nej</button>'));
    expect(art).not.toContain('name="handling" value="ja"');
    expect(art).not.toMatch(/>Ja<\/button>/);
    // Negativ kontroll: med leverabeln kvar i utgångsläget har posten båda formulären.
    const b = await nyttAvtal('14.4 U4 b'); await paborja(b, 'L1');
    const kvar = await plantera(b, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    expect(formularen(await artikel(kvar))).toHaveLength(2);
  });

  it('14.4-U5: en köpost som schemat fäller blir ingen post utan står bland de hoppade', async () => {
    const a = await nyttAvtal('14.4 U5'); await paborja(a, 'L1');
    const giltig = forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const ogiltig = await withTenantTransaction(user.userId, companyId, async (c) => (await createApproval(c, companyId, user.userId, 'agent',
      'registrera_fallt_rutinbyte', { ...giltig, rutinskal: ['fel_utgangslage'] })).id);
    const svar = await undantag();
    expect(svar.poster.map((p) => p.id)).not.toContain(ogiltig);
    expect(svar.hoppade).toContainEqual({ id: ogiltig, identitet: 'kopost', atgard: 'registrera_fallt_rutinbyte', orsak: 'underlag_ogiltigt' });
    // Negativ kontroll: samma indata med förslagsbara skäl blir en post.
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    expect((await undantag()).poster.map((p) => p.id)).toContain(id);
  });
});

// ---------------------------------------------------------------------------
// F: den fällda grenen köar
// ---------------------------------------------------------------------------

/** Källfilerna under `server/src/` som nämner åtgärden, och statustjänstens anrop av kön. */
const NAMNFILER = ['actions/registry.ts', 'services/uppdragBeslut.ts', 'services/uppdragStatus.ts', 'services/uppdragUndantag.ts'];
function kallbrister(filer: Map<string, string>): string[] {
  const brister: string[] = [];
  const namner = [...filer].filter(([, text]) => text.includes('registrera_fallt_rutinbyte')).map(([fil]) => fil).sort();
  if (JSON.stringify(namner) !== JSON.stringify(NAMNFILER)) brister.push(`åtgärden nämns i ${namner.join(', ')}`);
  const anrop = (filer.get('services/uppdragStatus.ts') ?? '').split('createApproval(').length - 1;
  if (anrop !== 1) brister.push(`statustjänsten anropar createApproval( ${anrop} gånger`);
  return brister;
}

describe('Story 14.4: den fällda grenen köar', () => {
  it('14.4-F1: en tänd signal köar ett förslag med källhändelsen och ändrar inte sakläget', async () => {
    const a = await rutinavtal('14.4 F1'); await paborja(a, 'L1'); await tandSignal(a);
    const fore = { sak: await saklage(a), koposter: await koposter() };
    const res = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const r = res.body.result;
    expect(r).toEqual({ utfall: 'foreslagen', leverabel_kod: 'L1', status: 'pagar', skal: ['signal_tand'], approval_id: expect.any(String) });
    expect(Object.keys(r).sort()).toEqual(NYCKLAR_FORESLAGEN);
    expect(await kopost(r.approval_id)).toMatchObject({ action: 'registrera_fallt_rutinbyte', status: 'pending', requested_actor: 'agent',
      input: forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']) });
    const audit = await withAdmin(async (c) => (await c.query('SELECT action, details FROM audit_log WHERE company_id=$1 AND entity_id=$2',
      [companyId, r.approval_id])).rows);
    expect(audit).toContainEqual({ action: 'action.approval_requested',
      details: { action: 'registrera_fallt_rutinbyte', actor: 'agent', contract_id: a.contractId } });
    expect(await saklage(a)).toEqual(fore.sak);
    expect(await koposter()).toBe(fore.koposter + 1);
    expect((await undantag()).poster.map((p) => p.id)).toContain(r.approval_id);
  });

  it('14.4-F2: samma källhändelse köas inte igen, inte heller när signalen avgjorts', async () => {
    const a = await rutinavtal('14.4 F2'); await paborja(a, 'L1'); const signal = await tandSignal(a);
    const forsta = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(forsta.body.result.utfall, JSON.stringify(forsta.body)).toBe('foreslagen');
    const antal = await koposter();
    const igen = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(igen.status, JSON.stringify(igen.body)).toBe(200);
    expect(igen.body.result).toEqual({ utfall: 'redan_foreslagen', leverabel_kod: 'L1', status: 'pagar', approval_id: forsta.body.result.approval_id });
    expect(await koposter()).toBe(antal);
    await ok('avgor_scopesignal', { signal_id: signal.id, avgjord: 'innanfor' });
    const efter = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(efter.body.result).toEqual({ utfall: 'redan_foreslagen', leverabel_kod: 'L1', status: 'pagar', approval_id: forsta.body.result.approval_id });
    expect((await handelser(a)).filter((h) => h.kallhandelse_ref !== null)).toEqual([]);
  });

  it('14.4-F3: efter Davids ja är källhändelsen registrerad, och efter hans nej förbigås den aldrig', async () => {
    const ja = await rutinavtal('14.4 F3 ja'); await paborja(ja, 'L1'); await tandSignal(ja);
    const nej = await rutinavtal('14.4 F3 nej'); await paborja(nej, 'L1'); await tandSignal(nej);
    const qJa = (await rutin(ja, 'L1', TRANSMITTAL('L1'))).body.result.approval_id as string;
    const qNej = (await rutin(nej, 'L1', TRANSMITTAL('L1'))).body.result.approval_id as string;

    const godkant = await godkann(qJa);
    expect(godkant.status, JSON.stringify(godkant.body)).toBe(200);
    const manniskans = (await handelser(ja)).at(-1)!;
    expect(manniskans).toMatchObject({ registrerad_av: 'manniska', kallhandelse_ref: 'mejl:overlamning-L1@nvr.se' });
    const efterJa = await rutin(ja, 'L1', TRANSMITTAL('L1'));
    expect(efterJa.body.result).toEqual({ utfall: 'redan_registrerad', handelse_id: manniskans.id, leverabel_kod: 'L1', status: 'levererad' });

    expect((await avboj(qNej, 'Inte levererat än')).status).toBe(200);
    const antal = await koposter();
    const efterNej = await rutin(nej, 'L1', TRANSMITTAL('L1'));
    expect(efterNej.body.result).toEqual({ utfall: 'redan_foreslagen', leverabel_kod: 'L1', status: 'pagar', approval_id: qNej });
    expect(await koposter()).toBe(antal);
    expect((await handelser(nej)).filter((h) => h.kallhandelse_ref !== null)).toEqual([]);
  });

  it('14.4-F4: ett fällt byte med ett skäl utanför listan köar ingenting', async () => {
    const olast = await nyttAvtal('14.4 F4 oläst'); await paborja(olast, 'L1');
    const felLage = await rutinavtal('14.4 F4 fel läge');
    const utanMottagare = await rutinavtal('14.4 F4 mottagare', null); await paborja(utanMottagare, 'L1');
    const hermes = await nyttAvtal('14.4 F4 Hermes'); await paborja(hermes, 'L1'); await overlamna(hermes, 'L1');
    for (const [a, kod, k, skal, status] of [
      [olast, 'L1', TRANSMITTAL('L1'), ['indikator_olast'], 'pagar'],
      [felLage, 'L3', TRANSMITTAL('L3'), ['fel_utgangslage'], 'ej_paborjad'],
      [utanMottagare, 'L1', TRANSMITTAL('L1'), ['saknad_mottagare'], 'pagar'],
      [hermes, 'L1', GODKANNANDE('L1', 'Hermes'), ['obehorig_godkannare', 'indikator_olast'], 'levererad'],
    ] as const) {
      const fore = await ofort(a);
      const res = await rutin(a, kod, k);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.result).toEqual({ utfall: 'falld', leverabel_kod: kod, status, skal });
      expect(await ofort(a)).toEqual(fore);
    }
    // Positiv kontroll: samma godkännande med frisk indikator blir ett förslag.
    const frisk = await rutinavtal('14.4 F4 frisk'); await paborja(frisk, 'L1'); await overlamna(frisk, 'L1');
    const res = await rutin(frisk, 'L1', GODKANNANDE('L1', 'Hermes'));
    expect(res.body.result).toMatchObject({ utfall: 'foreslagen', skal: ['obehorig_godkannare'] });
  });

  it('14.4-F5: ett medgivet byte ger ingen post, och bara ett köat förslag ger en (FR-40)', async () => {
    const a = await rutinavtal('14.4 F5'); await paborja(a, 'L1');
    const fore = { koposter: await koposter(), undantag: (await undantag()).poster.map((p) => p.id) };
    const res = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(res.body.result, JSON.stringify(res.body)).toMatchObject({ utfall: 'registrerad' });
    expect({ koposter: await koposter(), undantag: (await undantag()).poster.map((p) => p.id) }).toEqual(fore);
    // Positiv kontroll: en fälld källhändelse med signal i ett annat avtal ger exakt en ny post.
    const b = await rutinavtal('14.4 F5 b'); await paborja(b, 'L1'); await tandSignal(b);
    const signalposter = (await undantag()).poster.map((p) => p.id);
    expect((await rutin(b, 'L1', TRANSMITTAL('L1'))).body.result.utfall).toBe('foreslagen');
    const nya = (await undantag()).poster.filter((p) => !signalposter.includes(p.id));
    expect(nya.map((p) => p.slag)).toEqual(['fallt_statusbyte']);
  });

  it('14.4-F6: ett framtida datum fälls före regeln och köar ingenting', async () => {
    const a = await rutinavtal('14.4 F6'); await paborja(a, 'L1'); await tandSignal(a);
    const antal = await koposter();
    const res = await rutin(a, 'L1', { ...TRANSMITTAL('L1'), handelse_datum: '2099-01-01' });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('framtida_datum');
    expect(await koposter()).toBe(antal);
  });

  it('14.4-F7: ett grannbolags avtal ger 404 och ingen köpost i något av bolagen', async () => {
    const granne = await registerUser('rutinforslag-f7');
    const grannbolag = await createCompany(granne.token, 'Grannen F7 AB');
    const gauth = { Authorization: `Bearer ${granne.token}` };
    await createFiscalYear(grannbolag, gauth, { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    const gok = async (namn: string, kropp: Record<string, unknown>) => {
      const res = await api.post(`/api/companies/${grannbolag}/actions/${namn}`).set(gauth).send(kropp);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.result;
    };
    const projectId = (await gok('create_project', { name: '14.4 F7 granne' })).id as string;
    const contractId = (await gok('skapa_uppdrag', { project_id: projectId, name: '14.4 F7 granne', signed_date: '2026-09-03' })).contract_id as string;
    await importeraOchGodkann(grannbolag, gauth, { contract_id: contractId, kontraktstext: LEVERANSKONTRAKT_NVR001 });
    await withAdmin((c) => c.query('UPDATE contracts SET godkannare=$1, godkannare_eskalering=$2 WHERE id=$3 AND company_id=$4',
      [PARTER.godkannare, PARTER.godkannare_eskalering, contractId, grannbolag]));
    await gok('paborja_leverabel', { contract_id: contractId, leverabel_kod: 'L1' });
    await gok('tand_scopesignal', { contract_id: contractId, fras: 'kan ni även ta' });
    const fore = { egna: await koposter(), grannens: await koposter(grannbolag) };
    const res = await rutin({ contractId }, 'L1', TRANSMITTAL('L1'));
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error).toBe('not_found');
    expect({ egna: await koposter(), grannens: await koposter(grannbolag) }).toEqual(fore);
  });

  it('14.4-F8: bara fyra källfiler nämner åtgärden, och statustjänsten köar på ett ställe', async () => {
    const dir = fileURLToPath(new URL('../src/', import.meta.url));
    const filer = new Map<string, string>();
    for (const fil of await readdir(dir, { recursive: true })) {
      if (fil.endsWith('.ts')) filer.set(fil.replaceAll('\\', '/'), await readFile(`${dir}/${fil}`, 'utf8'));
    }
    expect(filer.size).toBeGreaterThan(100);
    expect(kallbrister(filer)).toEqual([]);
    // Negativa kontroller i minnet: en femte fil som nämner namnet, och en andra köning i statustjänsten.
    const femte = new Map(filer).set('http/view/undantagsvyn.ts', `${filer.get('http/view/undantagsvyn.ts')}\n// registrera_fallt_rutinbyte`);
    expect(kallbrister(femte)).toHaveLength(1);
    const andra = new Map(filer).set('services/uppdragStatus.ts', `${filer.get('services/uppdragStatus.ts')}\nawait createApproval(c);`);
    expect(kallbrister(andra)).toEqual(['statustjänsten anropar createApproval( 2 gånger']);
  });
});

// ---------------------------------------------------------------------------
// H: kända hinder före ett erbjudet ja (granskningens uppföljning). Felklassen:
// posten erbjöd ja efter en egen prövning medan verkställigheten hade fler, så
// ett ja kunde bara bli mottaget. Proven går över varje hinder i den slutna
// listan, inte bara de två granskaren nämnde.
// ---------------------------------------------------------------------------

// Ett läge per hinder. Typen kräver en rad för varje hinder i listan.
const HINDERLAGE: Record<Rutinforslagshinder, Partial<Rutinforslagslage>> = {
  saknad_mottagare: { godkannare: '   ' },
  forslaget_inaktuellt: { status: 'levererad' },
  utanfor_sparr: { handling_lankad: true, handling_utanfor_sparr: true },
  referens_finns_redan: { handling_registerkopia: true },
};
const DOKUMENT = (kod: string, driveId = `overlamning${kod}Dokument`): Kallhandelse => ({ typ: 'transmittal',
  handling: { sort: 'drive', extern_id: driveId, extern_kalla: 'drive:locollabs' }, handelse_datum: '2026-09-12' });
// Svepet har sett handlingens fil utanför uppdragets spärrmapp.
async function utanforSparr(a: Avtal, driveId: string) {
  await withAdmin((c) => c.query(`INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, status)
    VALUES ($1, $2, 'drive', $3, 'drive#file', 'drive:locollabs', 'utanfor_sparr')`, [companyId, a.contractId, driveId]));
}
// Hermes har kvitterat avtalets registerkopia med samma Drive-id som handlingen.
async function somRegisterkopia(a: Avtal, driveId: string) {
  const n = await withAdmin(async (c) => (await c.query(`UPDATE uppdrag_referens SET extern_id = $3
    WHERE company_id = $1 AND contract_id = $2 AND extern_nyckel = 'registerkopia'`, [companyId, a.contractId, driveId])).rowCount);
  expect(n, 'avtalets registerkopia').toBeGreaterThan(0);
}
const utanMottagare = (a: Avtal) => withAdmin((c) => c.query('UPDATE contracts SET godkannare = NULL WHERE id = $1 AND company_id = $2',
  [a.contractId, companyId]));
// Funktionskroppen ur källtexten: från huvudet till första raden som bara är `}`.
function kropp(kalla: string, huvud: string): string {
  const start = kalla.indexOf(huvud);
  expect(start, huvud).toBeGreaterThanOrEqual(0);
  return kalla.slice(start, kalla.indexOf('\n}\n', start));
}
function provningsbrister(status: string, undantagsvyn: string): string[] {
  const brister: string[] = [];
  const verkstall = kropp(status, 'export async function verkstallRutinforslag(');
  if (!verkstall.includes('provaRutinforslag(')) brister.push('verkställigheten frågar inte prövningen');
  if (/ConflictError\(\s*['"`]/.test(verkstall)) brister.push('verkställigheten har ett eget hinder');
  const rutin = kropp(status, 'export async function registreraRutinstatus(');
  const prov = rutin.indexOf('provaRutinforslag(');
  if (prov === -1 || prov > rutin.indexOf('createApproval(')) brister.push('rutinvägen köar före prövningen');
  const post = kropp(undantagsvyn, 'export function beskrivFalltStatusbyte(');
  if (!post.includes('provaRutinforslag(') || !post.includes('statusbyte: { genomforbart: prov.genomforbart }')) {
    brister.push('posten frågar inte prövningen');
  }
  if (/\bOVERGANGAR\b/.test(post)) brister.push('posten prövar läget själv');
  return brister;
}

describe('Story 14.4: kända hinder före ett erbjudet ja', () => {
  it('14.4-H1: en prövning ger varje känt hinder i listans ordning, och ingen annan', () => {
    const t = forslagUr(ETT_AVTAL, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    expect(provaRutinforslag(t, LEDIGT)).toEqual({ genomforbart: true, hinder: [], steg: { fran: 'pagar', till: 'levererad' }, mottagare: 'Styrgruppen' });
    expect(Object.keys(HINDERLAGE).sort()).toEqual([...RUTINFORSLAGSHINDER].sort());
    for (const h of RUTINFORSLAGSHINDER) {
      expect(provaRutinforslag(t, { ...LEDIGT, ...HINDERLAGE[h] }), h).toMatchObject({ genomforbart: false, hinder: [h] });
    }
    expect(provaRutinforslag(t, { ...LEDIGT, godkannare: null, status: 'ej_paborjad', handling_registerkopia: true }).hinder)
      .toEqual(['saknad_mottagare', 'forslaget_inaktuellt', 'referens_finns_redan']);
    expect(provaRutinforslag(t, { ...LEDIGT, godkannare: null }).hinder).toEqual(['saknad_mottagare']);
    // Negativa kontroller: en länkad handling inom spärren återanvänds också när registerkopian bär samma id,
    // och mottagaren är avtalets godkännare trimmad.
    expect(provaRutinforslag(t, { ...LEDIGT, handling_lankad: true, handling_registerkopia: true }).genomforbart).toBe(true);
    expect(provaRutinforslag(t, { ...LEDIGT, godkannare: '  Styrgruppen ' })).toMatchObject({ genomforbart: true, mottagare: 'Styrgruppen' });
    const g = forslagUr(ETT_AVTAL, 'L2', GODKANNANDE('L2', 'Eva Larsson'), ['obehorig_godkannare']);
    expect(provaRutinforslag(g, { ...LEDIGT, status: 'levererad' })).toMatchObject({ genomforbart: true, steg: { fran: 'levererad', till: 'godkand' } });
    expect(provaRutinforslag(g, LEDIGT).hinder).toEqual(['forslaget_inaktuellt']);
  });

  it('14.4-H2: posten erbjuder ja precis när prövningen saknar hinder, och säger vilket hinder annars', () => {
    const t = forslagUr(ETT_AVTAL, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const fri = beskrivFalltStatusbyte(rentUnderlag(t, 'pagar'), '/app/c/bolag', TID);
    expect(fri.statusbyte).toEqual({ genomforbart: true });
    expect(fri.val.text.startsWith('Registrera L1')).toBe(true);
    const skal = new Set<string>();
    for (const h of RUTINFORSLAGSHINDER) {
      const p = beskrivFalltStatusbyte(rentUnderlag(t, 'pagar', HINDERLAGE[h]), '/app/c/bolag', TID);
      expect(p.statusbyte, h).toEqual({ genomforbart: false });
      expect(p.ja_registrerar.startsWith('Ett ja kan inte verkställas'), h).toBe(true);
      // Valet erbjuder inte heller ett ja i text.
      expect(p.val.text.startsWith('Säg nej med skäl'), h).toBe(true);
      expect(p.ja_registrerar.endsWith(BESLUTSRADEN), h).toBe(true);
      expect(p.skal.lage, h).toBe('last');
      expect(p.skal.varde, h).toContain('overlamning-L1@nvr.se');
      expect(p.skal.varde, h).not.toBe(fri.skal.varde);
      skal.add(p.skal.varde!);
      for (const text of texter(p)) {
        expect(text, h).not.toContain('%');
        for (const kod of RUTINFORSLAGSHINDER) expect(text, `${h}: ${kod}`).not.toContain(kod);
      }
    }
    // Varje hinder säger sitt eget skäl.
    expect(skal.size).toBe(RUTINFORSLAGSHINDER.length);
  });

  it('14.4-H3: varje hinder som uppstår efter köandet ger en post utan ja, och ett ja som ändå når kärnan står kvar som mottaget', async () => {
    const fall: Array<[Rutinforslagshinder | null, Kallhandelse, (a: Avtal) => Promise<unknown>]> = [
      [null, DOKUMENT('L1'), async () => undefined],
      ['saknad_mottagare', TRANSMITTAL('L1'), utanMottagare],
      ['forslaget_inaktuellt', TRANSMITTAL('L1'), (a) => overlamna(a, 'L1')],
      ['utanfor_sparr', DOKUMENT('L1'), (a) => utanforSparr(a, 'overlamningL1Dokument')],
      ['referens_finns_redan', DOKUMENT('L1'), (a) => somRegisterkopia(a, 'overlamningL1Dokument')],
    ];
    expect(fall.map(([h]) => h).filter((h) => h !== null).sort()).toEqual([...RUTINFORSLAGSHINDER].sort());
    for (const [hinder, k, efter] of fall) {
      const namn = hinder ?? 'inget hinder';
      const a = await nyttAvtal(`14.4 H3 ${namn}`); await paborja(a, 'L1');
      const id = await plantera(a, 'L1', k, ['signal_tand']);
      await efter(a);
      const p = (await undantag()).poster.find((x) => x.id === id);
      expect(p, namn).toBeDefined();
      expect(p!.statusbyte, namn).toEqual({ genomforbart: hinder === null });
      const val = formularen(await artikel(id)).map((f) => (f.includes('name="handling" value="ja"') ? 'ja' : 'nej'));
      expect(val, namn).toEqual(hinder === null ? ['ja', 'nej'] : ['nej']);
      const fore = await sakFor(a);
      if (hinder !== null) {
        await expect(verkstall(forslagUr(a, 'L1', k, ['signal_tand'])), namn).rejects.toMatchObject({ status: 409, code: hinder });
        expect(await sakFor(a), namn).toEqual(fore);
      }
      const res = await godkann(id);
      if (hinder === null) {
        // Negativ kontroll: utan hinder verkställs jaet.
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(res.body.approval.status).toBe('executed');
        continue;
      }
      expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(202);
      expect(await kopost(id), namn).toMatchObject({ status: 'approved', result: null });
      expect((await beslutsrader(a)).filter((r) => r.approval_id === id), namn).toEqual([]);
      expect(await sakFor(a), namn).toEqual(fore);
    }
  });

  it('14.4-H4: rutinvägen köar aldrig ett förslag vars ja redan vid köandet inte går att verkställa', async () => {
    const fall = [['utanfor_sparr', utanforSparr], ['referens_finns_redan', somRegisterkopia]] as const;
    for (const [hinder, forbered] of fall) {
      const a = await rutinavtal(`14.4 H4 ${hinder}`); await paborja(a, 'L1'); await tandSignal(a);
      await forbered(a, 'overlamningL1Dokument');
      const fore = { sak: await saklage(a), koposter: await koposter() };
      const res = await rutin(a, 'L1', DOKUMENT('L1'));
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.error).toBe(hinder);
      expect({ sak: await saklage(a), koposter: await koposter() }).toEqual(fore);
      // Samma handling utan signal: den medgivna grenen fäller med samma kod (regression).
      const b = await rutinavtal(`14.4 H4 ${hinder} medgiven`); await paborja(b, 'L1');
      await forbered(b, 'overlamningL1Dokument');
      const medgiven = await rutin(b, 'L1', DOKUMENT('L1'));
      expect(medgiven.status, JSON.stringify(medgiven.body)).toBe(409);
      expect(medgiven.body.error).toBe(hinder);
      // Positiv kontroll: en annan handling i samma avtal blir ett förslag.
      const annan = await rutin(a, 'L1', DOKUMENT('L1', 'annanOverlamningL1'));
      expect(annan.body.result, JSON.stringify(annan.body)).toMatchObject({ utfall: 'foreslagen', skal: ['signal_tand'] });
    }
  });

  it('14.4-H5: verkställigheten, rutinvägens kö och posten frågar samma prövning', async () => {
    const status = await readFile(new URL('../src/services/uppdragStatus.ts', import.meta.url), 'utf8');
    const undantagsvyn = await readFile(new URL('../src/services/uppdragUndantag.ts', import.meta.url), 'utf8');
    expect(provningsbrister(status, undantagsvyn)).toEqual([]);
    // Negativa kontroller i minnet: ett eget hinder i verkställigheten och en egen lägesprövning i posten.
    const egetHinder = status.replace('export async function verkstallRutinforslag(',
      "export async function verkstallRutinforslag(\n  throw new ConflictError('eget', 'x');");
    expect(provningsbrister(egetHinder, undantagsvyn)).toEqual(['verkställigheten har ett eget hinder']);
    const egenProvning = undantagsvyn.replace('statusbyte: { genomforbart: prov.genomforbart }',
      "statusbyte: { genomforbart: u.lage.status === 'pagar' }");
    expect(egenProvning).not.toBe(undantagsvyn);
    expect(provningsbrister(status, egenProvning)).toEqual(['posten frågar inte prövningen']);
    const egetSteg = undantagsvyn.replace('export function beskrivFalltStatusbyte(',
      'export function beskrivFalltStatusbyte(\n  const x = OVERGANGAR[0];');
    expect(provningsbrister(status, egetSteg)).toEqual(['posten prövar läget själv']);
  });
});

// ---------------------------------------------------------------------------
// B: åtgärdernas beskrivningar följer kontraktet (granskningens uppföljning).
// Felklassen: texten som anroparna läser lovade färre utfall än tjänsten svarar
// med. Beskrivningarna läser nu de slutna listorna, och provet går över dem.
// ---------------------------------------------------------------------------

/** Orden i listan som texten inte nämner som hela ord (`redan_registrerad` räknas inte som `registrerad`). */
function onamnda(text: string, ord: readonly string[]): string[] {
  return ord.filter((o) => !new RegExp(`(?<![a-z_])${o}(?![a-z_])`).test(text));
}

describe('Story 14.4: åtgärdernas beskrivningar följer kontraktet', () => {
  it('14.4-B1: beskrivningarna i registret och manifestet nämner varje utfall och varje hinder', async () => {
    expect(Object.keys(RUTINSTATUSUTFALLTEXT).sort()).toEqual(['falld', 'foreslagen', 'redan_foreslagen', 'redan_registrerad', 'registrerad']);
    const rutinen = getAction('registrera_rutinstatus')?.description ?? '';
    expect(onamnda(rutinen, Object.keys(RUTINSTATUSUTFALLTEXT))).toEqual([]);
    for (const text of Object.values(RUTINSTATUSUTFALLTEXT)) expect(rutinen).toContain(text);
    expect(onamnda(rutinen, ['utanfor_sparr', 'referens_finns_redan'])).toEqual([]);
    const forslaget = getAction('registrera_fallt_rutinbyte')?.description ?? '';
    expect(onamnda(forslaget, RUTINFORSLAGSHINDER)).toEqual([]);
    // Manifestet, som Hermes och MCP-verktygen läser, bär samma text.
    const res = await api.get(`${co()}/actions`).set(auth());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const manifest = res.body.actions as Array<{ name: string; description?: string }>;
    expect(manifest.find((x) => x.name === 'registrera_rutinstatus')?.description).toBe(rutinen);
    expect(manifest.find((x) => x.name === 'registrera_fallt_rutinbyte')?.description).toBe(forslaget);
    // Negativ kontroll: 14.1:s beskrivning nämnde bara det fällda och fälls.
    const fore = 'Registrerar bara det rutinregeln medger, svarar falld med skälen annars och tar aldrig emot ett läge.';
    expect(onamnda(fore, Object.keys(RUTINSTATUSUTFALLTEXT))).toEqual(['registrerad', 'redan_registrerad', 'foreslagen', 'redan_foreslagen']);
  });

  it('14.4-B2: åtgärdsdokumentet nämner rutinvägens varje utfall och förslagets varje hinder', async () => {
    const doc = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    const del = (rubrik: string) => {
      const start = doc.indexOf(rubrik);
      expect(start, rubrik).toBeGreaterThanOrEqual(0);
      return doc.slice(start + rubrik.length).split(/\n#{2,3} /)[0]!;
    };
    expect(onamnda(del('### Rutinvägen (Story 14.1)'), [...Object.keys(RUTINSTATUSUTFALLTEXT), 'utanfor_sparr', 'referens_finns_redan'])).toEqual([]);
    expect(onamnda(del('### Det fällda rutinbytet (Story 14.4)'), RUTINFORSLAGSHINDER)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// D: dokumentationen
// ---------------------------------------------------------------------------

describe('Story 14.4: dokumentationen', () => {
  const normalisera = (s: string) => s.replace(/\s+/g, ' ');
  // Kopia av 14.1-D1:s läsare: slutar vid nästa rubrik på nivå två eller tre.
  function avsnitt(text: string, rubrik: string) {
    const start = text.indexOf(rubrik);
    expect(start, rubrik).toBeGreaterThanOrEqual(0);
    return text.slice(start + rubrik.length).split(/\n#{2,3} /)[0]!;
  }
  // Handgrepp-provets mönster: ett ensamt kodspann av gemener med understreck.
  const ensammaSpann = (text: string) => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!)
    .filter((s) => /^[a-z_]+$/.test(s) && s.includes('_'));

  const FRAS = 'markta `kravManniska`';
  function arkitekturbrister(text: string): string[] {
    const brister: string[] = [];
    const stycke = text.split('\n').find((r) => r.startsWith('**Det fallda rutinbytet (FR-13, FR-40, FR-41, Story 14.4).**'));
    if (!stycke) brister.push('stycket Det fallda rutinbytet saknas');
    else {
      const norm = normalisera(stycke);
      for (const ord of ['registrera_fallt_rutinbyte', 'MANDATATGARDER', 'koforslag', "registrerad_av = 'manniska'", 'avboj_beslutsforslag']) {
        if (!norm.includes(ord)) brister.push(`stycket saknar ${ord}`);
      }
    }
    if (!text.split('\n').some((r) => r.startsWith('| `fallt_statusbyte` |'))) brister.push('tabellen saknar fallt_statusbyte');
    if (!normalisera(text).includes('sju postslag')) brister.push('lasvagen sager inte sju postslag');
    const rad = text.split('\n').find((r) => r.includes(FRAS));
    if (!rad) return [...brister, 'raden med kravManniska saknas'];
    const fran = rad.indexOf(FRAS);
    if (!rad.slice(0, fran).includes('registrera_fallt_rutinbyte')) brister.push('atgarden saknas i registrets uppräkning');
    if (rad.slice(fran).includes('registrera_fallt_rutinbyte')) brister.push('atgarden räknas som människospärrad');
    return brister;
  }

  it('14.4-D1: arkitekturen beskriver det fällda rutinbytet, postslaget och åtgärden utanför spärrarna', async () => {
    const text = avsnitt(await readFile(new URL('../../docs/ARKITEKTUR.md', import.meta.url), 'utf8'), '## Uppdragsytan (modul)');
    expect(arkitekturbrister(text)).toEqual([]);
    // Negativ kontroll: åtgärden inskjuten bland de människospärrade fälls.
    const inskjuten = text.replace('`godkann_leverabel`, `avboj_beslutsforslag`', '`godkann_leverabel`, `registrera_fallt_rutinbyte`, `avboj_beslutsforslag`');
    expect(inskjuten).not.toBe(text);
    expect(arkitekturbrister(inskjuten)).toContain('atgarden räknas som människospärrad');
  });

  it('14.4-D2: åtgärdsdokumentet har det fällda rutinbytet inne i Uppdragsytan, utan ensamma kodspann', async () => {
    const doc = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    const rubrik = '### Det fällda rutinbytet (Story 14.4)';
    const modulStart = doc.search(/^## Uppdragsytan$/m);
    const modulSlut = modulStart + 1 + doc.slice(modulStart + 1).search(/^## /m);
    const start = doc.indexOf(rubrik);
    expect(modulStart).toBeGreaterThanOrEqual(0);
    expect(start).toBeGreaterThan(modulStart);
    expect(start).toBeLessThan(modulSlut);
    const text = avsnitt(doc, rubrik);
    const norm = normalisera(text);
    for (const ord of ['registrera_fallt_rutinbyte', 'koforslag', 'forslaget_inaktuellt', 'redan_foreslagen']) expect(norm, ord).toContain(ord);
    expect(ensammaSpann(text)).toEqual([]);
    const modul = doc.slice(modulStart, modulSlut);
    expect(ensammaSpann(modul).filter((s) => ['fallt_statusbyte', 'registrera_fallt_rutinbyte'].includes(s))).toEqual([]);
    const lista = normalisera(modul.slice(modul.indexOf('- Den stängda listan har')).split('\n- ')[0]!);
    expect(lista).toContain('sju postslag');
    expect(lista).toContain('fallt_statusbyte');
    // Negativa kontroller och en positiv.
    expect(ensammaSpann(`${text}\n- \`redan_foreslagen\``)).toEqual(['redan_foreslagen']);
    expect(ensammaSpann(`${text}\n- \`registrerad_av = 'manniska'\``)).toEqual([]);
  });
});
