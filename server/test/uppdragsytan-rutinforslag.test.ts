// Story 14.4 (FR-13, FR-40, FR-41, NFR-4): ett fällt rutinbyte når David som
// beslutsförslag, och hans ja eller nej registreras med källan kvar. Risken: ett
// fällt byte försvinner tyst, en maskin avgör det, eller samma källhändelse blir
// två frågor; ett nej förbigås av att rutinvägen senare medger samma källhändelse.
// Regelns lista prövas ren; tjänsten, husets mottagande och verkställighet,
// undantagsvyns post och rutinvägens fällda gren prövas mot Postgres genom hela
// stacken, med före och efter.
import { readdir, readFile } from 'node:fs/promises';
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
  BESLUTSRADEN, KOBURNA_SLAG, POSTSLAG, beskrivFalltStatusbyte, type Undantag,
} from '../src/services/uppdragUndantag.js';
import { forslagHash } from '../src/lib/beslutsunderlag.js';
import { LEVERABELORD } from '../src/lib/bedomningsbegaran.js';
import { importeraOchGodkann } from './uppdragImportHelper.js';
import { LEVERANSKONTRAKT_NVR001 } from './fixtures/leveranskontrakt-nvr-001.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { upsertSvepvarden } from '../src/services/uppdragSvep.js';
import {
  JAHINDER, RutinforslagSchema, jaHinder, kallhandelseUrForslag, lasJalage, overlamningsreferens, verkstallRutinforslag,
  type Jahinder, type Jalage, type Kallhandelse, type Rutinforslag,
} from '../src/services/uppdragStatus.js';
import { skapaReferens, verifieraReferens } from '../src/services/uppdragReferens.js';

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
async function act(namn: string, kropp: Record<string, unknown>, headers: Record<string, string> = auth()) {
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
// `h.*` bär också registrerad_av, bekraftat_av och de tre källhändelsekolumnerna.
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
async function rutinavtal(namn: string): Promise<Avtal> {
  const a = await nyttAvtal(namn);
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
// Källhändelsens nyckel räknad i provet: mejlets id utan vinkelparenteser.
const nyckel = (k: Kallhandelse) => `${k.handling.sort}:${k.handling.extern_id.replace(/^<(.*)>$/, '$1')}`;
/** Köpostens platta indata ur en källhändelse, prövat av schemat. */
function forslagUr(a: Avtal, kod: string, k: Kallhandelse, rutinskal: Rutinskal[]): Rutinforslag {
  return RutinforslagSchema.parse({
    contract_id: a.contractId, leverabel_kod: kod, kallhandelse_typ: k.typ,
    handling_sort: k.handling.sort, handling_identitet: k.handling.extern_id, handling_kalla: k.handling.extern_kalla,
    handelse_datum: k.handelse_datum,
    ...(k.typ === 'godkannande' ? { godkand_av: k.godkand_av, godkannandekanal: k.kanal } : {}),
    kallhandelse_ref: nyckel(k), rutinskal,
  });
}
const verkstall = (f: Rutinforslag) =>
  withTenantTransaction(user.userId, companyId, (c) => verkstallRutinforslag(c, companyId, user.userId, f));
let agentToken: string;
const agentAuth = () => ({ Authorization: `Bearer ${agentToken}` });
const vy = supertest.agent(app);
/** Köposten planterad som rutinvägen köar den: actor agent och indata prövat av schemat. */
async function plantera(a: Avtal, kod: string, k: Kallhandelse, rutinskal: Rutinskal[]): Promise<string> {
  const f = forslagUr(a, kod, k, rutinskal);
  return withTenantTransaction(user.userId, companyId, async (c) =>
    (await createApproval(c, companyId, user.userId, 'agent', 'registrera_fallt_rutinbyte', f)).id);
}
const godkann = (id: string, headers: Record<string, string> = auth()) =>
  api.post(`${co()}/approvals/${id}/approve`).set(headers).send({});
const avboj = (id: string, skal: string, headers: Record<string, string> = auth()) =>
  act('avboj_beslutsforslag', { approval_id: id, skal }, headers);
async function beslutsrader(a: Avtal) {
  return withAdmin(async (c) => (await c.query('SELECT * FROM uppdrag_beslut WHERE company_id=$1 AND contract_id=$2 ORDER BY created_at, id',
    [companyId, a.contractId])).rows);
}
async function kopost(id: string) {
  return withAdmin(async (c) => (await c.query('SELECT * FROM action_approvals WHERE company_id=$1 AND id=$2', [companyId, id])).rows[0]);
}
async function koposter() {
  return withAdmin(async (c) => Number((await c.query('SELECT count(*) AS n FROM action_approvals WHERE company_id=$1', [companyId])).rows[0].n));
}
const undantag = () => ok<Undantag>('las_undantag', {});
const lage = (a: Avtal) => ok<{ beslut: { registrerade: Array<{ approval_id: string; utfall: string }>;
  mottagna: Array<{ approval_id: string }> } }>('las_uppdragslage', { project_id: a.projectId });
async function register(a: Avtal) {
  return ok<Array<{ kod: string; status: string; revision: number | null }>>('las_leverabelregister', { contract_id: a.contractId });
}
/** Rutinvägen som Hermes anropar den: agentens token. */
const rutin = (a: Avtal, kod: string, kallhandelse: Kallhandelse) =>
  act('registrera_rutinstatus', { contract_id: a.contractId, leverabel_kod: kod, kallhandelse }, agentAuth());
async function svepcache(a: Avtal) {
  return withAdmin(async (c) => (await c.query('SELECT nyckel, varde FROM uppdrag_svepvarde WHERE company_id=$1 AND contract_id=$2 ORDER BY nyckel',
    [companyId, a.contractId])).rows);
}
// Sakläget kring avtalet: det rutinvägens fällda gren aldrig får ändra.
const saklage = async (a: Avtal) => ({ statusar: await statusar(a), handelser: await handelser(a), referenser: await referenser(a),
  svepcache: await svepcache(a) });
// Sakläget och kön: det ett fällt anrop utan förslag aldrig får ändra.
const ofort = async (a: Avtal) => ({ ...await saklage(a), koposter: await koposter(), undantag: (await undantag()).poster.map((p) => p.id) });
// Undantagsvyns sida som inloggad människa, en posts artikel och dess formulär.
const artikel = (sida: string, id: string) => {
  const i = sida.search(new RegExp(`<article[^>]*\\bid="post-${id}"`));
  expect(i, `artikeln post-${id}`).toBeGreaterThan(-1);
  return sida.slice(i, sida.indexOf('</article>', i) + '</article>'.length);
};
const formular = (a: string) => [...a.matchAll(/<form\b[\s\S]*?<\/form>/g)].map((m) => m[0]);
const sidan = async () => {
  const res = await vy.get(`/app/c/${companyId}/uppdrag`);
  expect(res.status).toBe(200);
  return res.text;
};
/** Ett friskt läge för ett ja på en transmittal: inget hinder. */
const FRISKT: Jalage = { status: 'pagar', godkannare: 'Styrgruppen', projektstatus: 'active', handlingsstatus: null, kopiestatus: [] };

beforeAll(async () => {
  user = await registerUser('rutinforslag');
  companyId = await createCompany(user.token, 'Rutinförslag AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  const tok = await api.post(`${co()}/agent-tokens`).set(auth()).send({ name: 'Rutinförslagsprov' });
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
// Kopian fryses, så att `KEDJA` och `NVR` som de andra fallen delar inte rörs.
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
    const iRegeln = RUTINSKAL.filter((s) => (FORSLAGSBARA_SKAL as readonly string[]).includes(s));
    expect(iRegeln).toEqual([...FORSLAGSBARA_SKAL]);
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
    for (const skal of sanna) expect(arForslagsbart(skal), skal.join(',')).toBe(true);
    for (const skal of falska) expect(arForslagsbart(skal), skal.join(',') || 'tom').toBe(false);
    const fryst = Object.freeze(['signal_tand'] as Rutinskal[]);
    expect(arForslagsbart(fryst)).toBe(true);
  });

  it('14.4-R3: varje kombination av regelns indata blir ett förslag precis när varje skäl är förslagsbart', () => {
    const indikatorer = { frisk: [] as string[], tand: ['L1'], olast: null } as const;
    let forslag = 0;
    let ejForslag = 0;
    for (const typ of ['transmittal', 'godkannande'] as const) {
      for (const signal of [false, true]) {
        for (const indikator of Object.keys(indikatorer) as Array<keyof typeof indikatorer>) {
          for (const obehorig of typ === 'godkannande' ? [false, true] : [false]) {
            for (const fel of [false, true]) {
              for (const saknad of [false, true]) {
                const fran = typ === 'transmittal' ? 'pagar' : 'levererad';
                const x: Rutinindata = {
                  typ,
                  status: fel ? 'ej_paborjad' : fran,
                  oppna_signaler: signal ? 1 : 0,
                  larmkoder: indikatorer[indikator],
                  leverabelkedja: KEDJA,
                  parter: saknad ? { godkannare: null, godkannare_eskalering: NVR.godkannare_eskalering } : NVR,
                  ...(typ === 'godkannande' ? { godkand_av: obehorig ? 'Hermes' : 'Eva Larsson (VD)' } : {}),
                };
                const fryst = djupfrys(x);
                const utfall = provaRutinhandelse(fryst);
                const skal = utfall.medges ? [] : utfall.skal;
                // Väntat ur faktorerna, inte ur skälen: ett hinder som ett ja inte kan
                // undanröja, eller ett oläst underlag, blir aldrig en fråga.
                const vantat = (signal || indikator === 'tand' || obehorig) && !fel && !saknad && indikator !== 'olast';
                const namn = JSON.stringify({ typ, signal, indikator, obehorig, fel, saknad, skal });
                expect(arForslagsbart(skal), namn).toBe(vantat);
                expect(provaRutinhandelse(fryst), namn).toEqual(utfall);
                if (vantat) forslag += 1; else ejForslag += 1;
              }
            }
          }
        }
      }
    }
    // Negativ kontroll: båda utfallen förekommer, så likheten ovan säger något.
    expect(forslag).toBeGreaterThan(0);
    expect(ejForslag).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// S: förslaget och verkställigheten i tjänsten
// ---------------------------------------------------------------------------

describe('Story 14.4: förslaget och verkställigheten i tjänsten', () => {
  const ETT_AVTAL: Avtal = { projectId: '00000000-0000-4000-8000-000000000001', contractId: '00000000-0000-4000-8000-000000000002' };

  it('14.4-S1: schemat godtar de två formerna och fäller nio fel', () => {
    const t = forslagUr(ETT_AVTAL, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const g = forslagUr(ETT_AVTAL, 'L2', GODKANNANDE('L2', 'Eva Larsson'), ['obehorig_godkannare']);
    expect(RutinforslagSchema.safeParse(t).success).toBe(true);
    expect(RutinforslagSchema.safeParse(g).success).toBe(true);
    const { godkannandekanal: _kanal, ...utanKanal } = g;
    const felen: Record<string, unknown> = {
      'extra fält': { ...t, status: 'levererad' },
      'godkand_av på en transmittal': { ...t, godkand_av: 'Eva Larsson' },
      'godkännande utan kanal': utanKanal,
      'en adress': { ...t, handling_identitet: 'https://mail.google.com/x', kallhandelse_ref: 'mejl:https://mail.google.com/x' },
      'fel nyckel': { ...t, kallhandelse_ref: 'mejl:annat@nvr.se' },
      'inga skäl': { ...t, rutinskal: [] },
      'skäl som inte är förslagsbart': { ...t, rutinskal: ['fel_utgangslage'] },
      'fel ordning': { ...t, rutinskal: ['indikator_tand', 'signal_tand'] },
      'tomt': {},
    };
    for (const [namn, x] of Object.entries(felen)) expect(RutinforslagSchema.safeParse(x).success, namn).toBe(false);
    // Negativ kontroll: dubbletter fälls också, och rätt ordning med två skäl godtas.
    expect(RutinforslagSchema.safeParse({ ...t, rutinskal: ['signal_tand', 'signal_tand'] }).success).toBe(false);
    expect(RutinforslagSchema.safeParse({ ...t, rutinskal: ['signal_tand', 'indikator_tand'] }).success).toBe(true);
  });

  it('14.4-S2: källhändelsen ur förslaget är källhändelsen förslaget byggdes ur', () => {
    for (const k of [TRANSMITTAL('L1'), GODKANNANDE('L2', 'Eva Larsson', 'telefon')]) {
      expect(kallhandelseUrForslag(forslagUr(ETT_AVTAL, 'L1', k, ['signal_tand']))).toEqual(k);
    }
  });

  it('14.4-S3: jaet skrivs genom rutinvägens skrivfunktion som människa med Davids id', async () => {
    const a = await nyttAvtal('14.4 S3'); await paborja(a, 'L1');
    const r = await verkstall(forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']));
    expect(r).toMatchObject({ utfall: 'registrerad', status: 'levererad', revision: 1, mottagare: 'Styrgruppen',
      registrerad_av: 'manniska', kallhandelse_ref: 'mejl:overlamning-L1@nvr.se' });
    const rad = (await handelser(a)).find((h) => h.id === r.handelse_id);
    expect(rad).toMatchObject({ kod: 'L1', fran: 'pagar', till: 'levererad', registrerad_av: 'manniska', bekraftat_av: user.userId,
      kallhandelse_typ: 'transmittal', kallhandelse_ref: 'mejl:overlamning-L1@nvr.se', referens_id: r.referens_id,
      kallhandelse_aktor: null, dag: '2026-09-12' });
    expect(rad!.referens_id).toEqual(expect.any(String));
    expect(await referenser(a)).toContainEqual(expect.objectContaining({ extern_nyckel: 'registerkopia', ko_status: 'koad' }));

    await paborja(a, 'L2'); await overlamna(a, 'L2');
    const g = await verkstall(forslagUr(a, 'L2', GODKANNANDE('L2', 'Eva Larsson'), ['obehorig_godkannare']));
    expect(g).toMatchObject({ utfall: 'registrerad', status: 'godkand', revision: null, mottagare: 'Styrgruppen',
      registrerad_av: 'manniska', kallhandelse_aktor: 'Eva Larsson' });
    expect((await handelser(a)).find((h) => h.id === g.handelse_id)).toMatchObject({ till: 'godkand', registrerad_av: 'manniska',
      bekraftat_av: user.userId, kallhandelse_aktor: 'Eva Larsson', kanal: 'mejl', mottagare: 'Styrgruppen', dag: '2026-09-15' });

    // Negativ kontroll: 14.1:s rutinväg skriver fortfarande som systemet utan signatur.
    const b = await rutinavtal('14.4 S3 rutin'); await paborja(b, 'L1');
    const res = await act('registrera_rutinstatus', { ...indata(b, 'L1'), kallhandelse: TRANSMITTAL('L1') });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toMatchObject({ utfall: 'registrerad', registrerad_av: 'system' });
    expect((await handelser(b)).find((h) => h.id === res.body.result.handelse_id))
      .toMatchObject({ registrerad_av: 'system', bekraftat_av: null });
  });

  it('14.4-S4: en leverabel som bytt läge sedan förslaget fäller jaet före varje skrivning', async () => {
    const a = await nyttAvtal('14.4 S4'); await paborja(a, 'L1'); await overlamna(a, 'L1');
    const fore = { handelser: await handelser(a), statusar: await statusar(a), referenser: await referenser(a) };
    await expect(verkstall(forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand'])))
      .rejects.toMatchObject({ status: 409, code: 'forslaget_inaktuellt' });
    expect({ handelser: await handelser(a), statusar: await statusar(a), referenser: await referenser(a) }).toEqual(fore);
  });

  it('14.4-S5: utan mottagare 409, med okänd leverabel 404, och ingenting skrivs', async () => {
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
  const sakläge = async (a: Avtal) => ({ statusar: await statusar(a), handelser: await handelser(a), referenser: await referenser(a) });

  it('14.4-K1: en sensitive åtgärd med tvåfas i mandatlistan, köad bara av rutinvägen', () => {
    const atgard = getAction('registrera_fallt_rutinbyte');
    expect(atgard).toBeDefined();
    expect(atgard!.sensitivity).toBe('sensitive');
    expect(atgard!.tvafas).toBe(true);
    expect(atgard!.vidAvslag).toBeTypeOf('function');
    expect(atgard!.kravManniska).toBeFalsy();
    expect(atgard!.koasForAgent).toBeFalsy();
    expect(atgard!.koasAvSvepet?.(forslagUr({ projectId: 'p', contractId: '00000000-0000-4000-8000-000000000002' }, 'L1',
      TRANSMITTAL('L1'), ['signal_tand']) as never)).toBe(true);
    expect(MANDATATGARDER).toContain('registrera_fallt_rutinbyte');
    expect(KOBURNA_SLAG.fallt_statusbyte).toEqual(['registrera_fallt_rutinbyte']);
    expect(POSTSLAG.at(-1)).toBe('fallt_statusbyte');
  });

  it('14.4-K2: ett direkt anrop fälls före kön, från människa och agent', async () => {
    const a = await nyttAvtal('14.4 K2'); await paborja(a, 'L1');
    const input = forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const fore = await koposter();
    for (const headers of [auth(), agentAuth()]) {
      const res = await act('registrera_fallt_rutinbyte', input, headers);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.error).toBe('koas_av_svepet');
    }
    expect(await koposter()).toBe(fore);
  });

  it('14.4-K3: Davids ja registrerar bytet som människa och binder förslaget till handlingen', async () => {
    const a = await nyttAvtal('14.4 K3'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const q = await kopost(id);
    const res = await godkann(id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.approval.status).toBe('executed');
    const h = (await handelser(a)).find((x) => x.kallhandelse_ref === 'mejl:overlamning-L1@nvr.se');
    expect(h).toMatchObject({ kod: 'L1', fran: 'pagar', till: 'levererad', registrerad_av: 'manniska', bekraftat_av: user.userId,
      kallhandelse_typ: 'transmittal', referens_id: expect.any(String), dag: '2026-09-12' });
    expect((await statusar(a)).find((s) => s.kod === 'L1')!.status).toBe('levererad');
    const rader = (await beslutsrader(a)).filter((b) => b.approval_id === id);
    expect(rader).toHaveLength(1);
    const b = rader[0]!;
    expect(b).toMatchObject({ utfall: 'ja', kalla_typ: 'koforslag', kalla_id: id, beslutad_av: user.userId });
    expect(b.handling).toEqual({ typ: 'statusbyte_registrerat', leverabel_kod: 'L1', fran: 'pagar', till: 'levererad',
      handelse_id: h!.id, referens_id: h!.referens_id, kallhandelse_typ: 'transmittal', kallhandelse_ref: 'mejl:overlamning-L1@nvr.se' });
    expect(b.underlag.indata).toEqual(q.input);
    for (const falt of ['skal', 'ja_registrerar']) expect(String(b.underlag[falt] ?? '').length, falt).toBeGreaterThan(0);
    expect(b.forslag_hash).toBe(forslagHash(b.underlag));
    expect((await lage(a)).beslut.registrerade.find((r) => r.approval_id === id)).toMatchObject({ utfall: 'ja' });
    const text = beskrivHandling(b.handling);
    expect(text).toContain('L1');
    expect(text).toContain('levererad');
  });

  it('14.4-K4: ja på ett godkännande från en obehörig avsändare registrerar godkänd med källans aktör', async () => {
    const a = await nyttAvtal('14.4 K4'); await paborja(a, 'L2'); await overlamna(a, 'L2');
    const id = await plantera(a, 'L2', GODKANNANDE('L2', 'Eva Larsson'), ['obehorig_godkannare']);
    const res = await godkann(id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.approval.status).toBe('executed');
    const h = (await handelser(a)).find((x) => x.kallhandelse_ref === 'mejl:godkant-L2@nvr.se');
    expect(h).toMatchObject({ till: 'godkand', registrerad_av: 'manniska', bekraftat_av: user.userId, kallhandelse_aktor: 'Eva Larsson',
      kanal: 'mejl', mottagare: 'Styrgruppen', revision: null });
    const b = (await beslutsrader(a)).find((x) => x.approval_id === id);
    expect(b.handling).toMatchObject({ typ: 'statusbyte_registrerat', fran: 'levererad', till: 'godkand', handelse_id: h!.id });
    expect((await register(a)).find((x) => x.kod === 'L2')).toMatchObject({ status: 'godkand', revision: 1 });
  });

  it('14.4-K5: Davids nej med skäl sparas med förslaget och ändrar inget läge', async () => {
    const a = await nyttAvtal('14.4 K5'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const fore = await sakläge(a);
    const res = await avboj(id, 'Inte levererat än');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toEqual({ approval_id: id, status: 'rejected', verkstalld: true });
    const rader = (await beslutsrader(a)).filter((b) => b.approval_id === id);
    expect(rader).toHaveLength(1);
    expect(rader[0]).toMatchObject({ utfall: 'nej', skal: 'Inte levererat än', handling: null, utkast: null, kalla_typ: 'koforslag', kalla_id: id });
    expect(await sakläge(a)).toEqual(fore);
    expect((await kopost(id)).result).toEqual({ vid_avslag: { beslut_id: rader[0]!.id } });
  });

  it('14.4-K6: ett ja som inte längre går att utföra står kvar som mottaget och visas aldrig som genomfört', async () => {
    const a = await nyttAvtal('14.4 K6'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    await overlamna(a, 'L1');
    const res = await godkann(id);
    // Mottaget men inte verkställt: rutten svarar 202, aldrig som en genomförd handling (B-2).
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.approval.status).toBe('approved');
    expect((await beslutsrader(a)).filter((b) => b.approval_id === id)).toEqual([]);
    const efter = await handelser(a);
    expect(efter.filter((h) => h.kallhandelse_ref === 'mejl:overlamning-L1@nvr.se')).toEqual([]);
    const overlamningar = efter.filter((h) => h.kod === 'L1' && h.till === 'levererad');
    expect(overlamningar).toHaveLength(1);
    expect(overlamningar[0]).toMatchObject({ registrerad_av: 'manniska', kallhandelse_ref: null });
    expect((await statusar(a)).find((s) => s.kod === 'L1')!.status).toBe('levererad');
    const l = await lage(a);
    expect(l.beslut.mottagna.map((m) => m.approval_id)).toContain(id);
    expect(l.beslut.registrerade.map((r) => r.approval_id)).not.toContain(id);
    expect((await undantag()).poster.map((p) => p.id)).not.toContain(id);

    // Svepets återförsök tar om den utan nytt ja och lämnar den mottagen.
    const mottagna = await withAdmin(async (c) => (await c.query(`SELECT id FROM action_approvals WHERE company_id=$1
      AND status='approved' AND result IS NULL AND decided_by IS NOT NULL`, [companyId])).rows.map((r) => r.id as string));
    expect(mottagna.length).toBeGreaterThanOrEqual(1);
    expect(mottagna).toContain(id);
    const svep = await ok<{ mottagna_beslut: unknown }>('kor_uppdragssvep', {});
    expect(svep.mottagna_beslut).toEqual({ verkstallda: 0, kvar: mottagna.length });
    expect(await kopost(id)).toMatchObject({ status: 'approved', result: null });
    expect((await beslutsrader(a)).filter((b) => b.approval_id === id)).toEqual([]);
  });

  it('14.4-K7: en agent och ett grannbolag avgör aldrig förslaget', async () => {
    const a = await nyttAvtal('14.4 K7'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const fore = { handelser: await handelser(a), beslut: await beslutsrader(a) };
    const ja = await godkann(id, agentAuth());
    expect(ja.status, JSON.stringify(ja.body)).toBe(403);
    expect(ja.body.error).toBe('human_approval_required');
    const nej = await avboj(id, 'Agentens nej', agentAuth());
    expect(nej.status, JSON.stringify(nej.body)).toBe(403);
    expect(nej.body.error).toBe('human_required');
    const granne = await registerUser('rutinforslag-granne');
    const annan = await avboj(id, 'Grannens nej', { Authorization: `Bearer ${granne.token}` });
    expect(annan.status, JSON.stringify(annan.body)).toBe(404);
    expect((await kopost(id)).status).toBe('pending');
    expect({ handelser: await handelser(a), beslut: await beslutsrader(a) }).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// U: posten i undantagsvyn
// ---------------------------------------------------------------------------

describe('Story 14.4: posten i undantagsvyn', () => {
  const TID = '2026-11-28T08:00:00.000Z';
  const ETT = { projectId: '00000000-0000-4000-8000-0000000000a1', contractId: '00000000-0000-4000-8000-0000000000a2' };
  const uppdrag = { project_id: ETT.projectId, number: 1, name: 'Uppdraget', contract_id: ETT.contractId, contract_name: 'Avtalet' };
  const beskriv = (f: Rutinforslag, nuvarande: string) => beskrivFalltStatusbyte({
    kopost: { id: 'q', action: 'registrera_fallt_rutinbyte', input: f, requested_actor: 'agent', created_at: new Date(TID) },
    uppdrag, forslag: f, lage: { ...FRISKT, status: nuvarande } }, '/app/c/bolag', TID);
  const texter = (p: ReturnType<typeof beskriv>) => [p.val.text, p.varfor_mandat, p.forslag.varde?.fran ?? '', p.forslag.varde?.till ?? '',
    p.skal.varde ?? '', p.ja_registrerar];

  it('14.4-U1: posten säger valet, varför mandatet krävs, källan och vad ett ja registrerar (ren)', () => {
    const t = forslagUr(ETT, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const p = beskriv(t, 'pagar');
    expect(p).toMatchObject({ slag: 'fallt_statusbyte', identitet: 'kopost', atgard: 'registrera_fallt_rutinbyte', id: 'q' });
    expect(p.val.kod).toBe('ja_nej');
    expect(p.val.text).toContain('L1'); expect(p.val.text).toContain(LEVERABELORD.levererad);
    expect(p.varfor_mandat).toContain(RUTINSKALTEXT.signal_tand);
    expect(p.forslag.lage).toBe('last');
    expect(p.forslag.varde!.fran).toContain('L1'); expect(p.forslag.varde!.fran).toContain(LEVERABELORD.pagar);
    expect(p.forslag.varde).toMatchObject({ till: LEVERABELORD.levererad, belopp_ore: null });
    expect(p.skal.lage).toBe('last');
    expect(p.skal.varde).toContain(t.handling_identitet); expect(p.skal.varde).toContain('2026-09-12');
    expect(p.skal.varde!.startsWith('Läget har ändrats')).toBe(false);
    expect(p.ja_registrerar.endsWith(BESLUTSRADEN)).toBe(true);
    expect(p.statusbyte).toEqual({ genomforbart: true });
    expect(p.kallor.varde).toEqual([{ typ: 'yta', etikett: 'Läget', sokvag: `/app/c/bolag/projects/${ETT.projectId}/laget` }]);

    const inaktuell = beskriv(t, 'levererad');
    expect(inaktuell.statusbyte).toEqual({ genomforbart: false });
    expect(inaktuell.skal.varde!.startsWith('Läget har ändrats sedan förslaget')).toBe(true);
    expect(inaktuell.skal.varde).toContain(LEVERABELORD.levererad);
    expect(inaktuell.ja_registrerar).toContain('kan inte verkställas');
    expect(inaktuell.ja_registrerar.endsWith(BESLUTSRADEN)).toBe(true);

    const g = forslagUr(ETT, 'L2', GODKANNANDE('L2', 'Eva Larsson', 'telefon'), ['obehorig_godkannare']);
    const gp = beskriv(g, 'levererad');
    for (const del of ['Eva Larsson', 'telefon', '2026-09-15']) expect(gp.skal.varde).toContain(del);
    expect(gp.varfor_mandat).toContain(RUTINSKALTEXT.obehorig_godkannare);
    expect(gp.statusbyte).toEqual({ genomforbart: true });
    for (const post of [p, inaktuell, gp]) {
      for (const text of texter(post)) {
        expect(text).not.toContain('%');
        expect(text).not.toContain('kan vara levererad');
        for (const nyckel of Object.keys(g)) expect(text, nyckel).not.toContain(nyckel);
      }
    }
  });

  it('14.4-U2: köposten blir en post i undantagsvyn, samma för människa och agent', async () => {
    const a = await nyttAvtal('14.4 U2'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const svar = await undantag();
    const poster = svar.poster.filter((p) => p.id === id);
    expect(poster).toHaveLength(1);
    const p = poster[0]!;
    expect(p.slag).toBe('fallt_statusbyte');
    expect(p.uppdrag).toMatchObject({ lage: 'last', varde: { name: '14.4 U2', contract_id: a.contractId } });
    expect(p.kallor.lage).toBe('last');
    expect(p.kallor.varde).toContainEqual({ typ: 'yta', etikett: 'Läget', sokvag: `/app/c/${companyId}/projects/${a.projectId}/laget` });
    const agentens = await act('las_undantag', {}, agentAuth());
    expect(agentens.status, JSON.stringify(agentens.body)).toBe(200);
    const ap = (agentens.body.result as Undantag).poster.find((x) => x.id === id)!;
    const karna = (x: typeof p) => ({ slag: x.slag, val: x.val, varfor_mandat: x.varfor_mandat, forslag: x.forslag.varde, skal: x.skal.varde,
      kallor: x.kallor.varde, uppdrag: x.uppdrag.varde, ja_registrerar: x.ja_registrerar, statusbyte: x.statusbyte });
    expect(karna(ap)).toEqual(karna(p));
  });

  it('14.4-U3: undantagsvyn visar ja och nej med skäl, och vyns ja registrerar', async () => {
    const a = await nyttAvtal('14.4 U3'); await paborja(a, 'L1');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const art = artikel(await sidan(), id);
    expect(art).toContain('data-postslag="fallt_statusbyte"');
    const f = formular(art);
    expect(f).toHaveLength(2);
    for (const form of f) expect(form).toContain(`method="post" action="/app/c/${companyId}/uppdrag"`);
    const [ja, nej] = f as [string, string];
    expect(ja).toContain('name="handling" value="ja"'); expect(ja).toContain(`name="approval_id" value="${id}"`);
    expect(nej).toContain('name="handling" value="nej"'); expect(nej).toContain(`name="approval_id" value="${id}"`);
    const falt = nej.indexOf('<textarea name="skal" rows="2" maxlength="300" required>');
    expect(falt).toBeGreaterThan(-1);
    expect(falt).toBeLessThan(nej.indexOf('>Nej</button>'));
    expect(art).not.toContain('<details');
    expect(art).not.toContain('Inte nu');

    const res = await vy.post(`/app/c/${companyId}/uppdrag`).type('form').send({ handling: 'ja', approval_id: id });
    expect(res.status, res.text.slice(0, 200)).toBe(302);
    expect(res.headers.location).toBe(`/app/c/${companyId}/projects/${a.projectId}/laget#beslut-${id}`);
    expect((await kopost(id)).status).toBe('executed');
    expect((await handelser(a)).find((h) => h.kallhandelse_ref === 'mejl:overlamning-L1@nvr.se'))
      .toMatchObject({ registrerad_av: 'manniska', bekraftat_av: user.userId });
    expect((await beslutsrader(a)).filter((b) => b.approval_id === id).map((b) => b.utfall)).toEqual(['ja']);
  });

  it('14.4-U4: en leverabel som bytt läge sedan förslaget ger en post med bara nej', async () => {
    const a = await nyttAvtal('14.4 U4'); await paborja(a, 'L1'); await paborja(a, 'L2');
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    // Negativ kontroll: samma post med L1 kvar i pågår har båda formulären.
    const kontroll = await plantera(a, 'L2', TRANSMITTAL('L2'), ['signal_tand']);
    await overlamna(a, 'L1');
    const p = (await undantag()).poster.find((x) => x.id === id)!;
    expect(p).toBeDefined();
    expect(p.skal.varde!.startsWith('Läget har ändrats sedan förslaget')).toBe(true);
    expect(p.skal.varde).toContain(LEVERABELORD.levererad);
    expect(p.ja_registrerar).toContain('kan inte verkställas');
    expect(p.statusbyte).toEqual({ genomforbart: false });
    const sida = await sidan();
    const art = artikel(sida, id);
    const f = formular(art);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('name="handling" value="nej"'); expect(f[0]).toContain(`name="approval_id" value="${id}"`);
    const falt = f[0]!.indexOf('<textarea name="skal" rows="2" maxlength="300" required>');
    expect(falt).toBeGreaterThan(-1);
    expect(falt).toBeLessThan(f[0]!.indexOf('>Nej</button>'));
    expect(art).not.toContain('name="handling" value="ja"');
    expect(art).not.toContain('>Ja</button>');
    expect(formular(artikel(sida, kontroll))).toHaveLength(2);
  });

  it('14.4-U5: en köpost som schemat fäller blir ingen post utan hoppas över med orsaken', async () => {
    const a = await nyttAvtal('14.4 U5'); await paborja(a, 'L1');
    const giltig = forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    const ogiltig = await withTenantTransaction(user.userId, companyId, async (c) => (await createApproval(c, companyId, user.userId, 'agent',
      'registrera_fallt_rutinbyte', { ...giltig, rutinskal: ['fel_utgangslage'] })).id);
    const svar = await undantag();
    expect(svar.poster.map((p) => p.id)).not.toContain(ogiltig);
    expect(svar.hoppade).toContainEqual({ id: ogiltig, identitet: 'kopost', atgard: 'registrera_fallt_rutinbyte', orsak: 'underlag_ogiltigt' });
    // Negativ kontroll: samma köpost med giltigt indata blir en post.
    const id = await plantera(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']);
    expect((await undantag()).poster.map((p) => p.id)).toContain(id);
  });
});

// ---------------------------------------------------------------------------
// F: den fällda grenen köar
// ---------------------------------------------------------------------------

const NYCKLAR_FORESLAGEN = ['approval_id', 'leverabel_kod', 'skal', 'status', 'utfall'];
const FYRA_FILER = ['actions/registry.ts', 'services/uppdragBeslut.ts', 'services/uppdragStatus.ts', 'services/uppdragUndantag.ts'];

describe('Story 14.4: den fällda grenen köar', () => {
  const tandSignal = (a: Avtal) => ok<{ id: string }>('tand_scopesignal', { contract_id: a.contractId, fras: 'kan ni även ta' });
  async function auditrader() {
    const res = await api.get(`${co()}/audit`).set(auth());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.entries as Array<{ action: string; entity_id: string; details: Record<string, unknown> }>;
  }

  it('14.4-F1: en fälld källhändelse med förslagsbara skäl köas som förslag, och sakläget ändras inte', async () => {
    const a = await rutinavtal('14.4 F1'); await paborja(a, 'L1'); await tandSignal(a);
    const fore = { sak: await saklage(a), koposter: await koposter() };
    const res = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const r = res.body.result;
    expect(r).toEqual({ utfall: 'foreslagen', leverabel_kod: 'L1', status: 'pagar', skal: ['signal_tand'], approval_id: expect.any(String) });
    expect(Object.keys(r).sort()).toEqual(NYCKLAR_FORESLAGEN);
    const q = await kopost(r.approval_id);
    expect(q).toMatchObject({ action: 'registrera_fallt_rutinbyte', status: 'pending', requested_actor: 'agent' });
    expect(q.input).toEqual(forslagUr(a, 'L1', TRANSMITTAL('L1'), ['signal_tand']));
    expect((await auditrader()).find((x) => x.action === 'action.approval_requested' && x.entity_id === r.approval_id))
      .toMatchObject({ details: { action: 'registrera_fallt_rutinbyte', actor: 'agent', contract_id: a.contractId } });
    expect(await saklage(a)).toEqual(fore.sak);
    expect(await koposter()).toBe(fore.koposter + 1);
    expect((await undantag()).poster.map((p) => p.id)).toContain(r.approval_id);
  });

  it('14.4-F2: samma källhändelse köas aldrig igen medan förslaget väntar, inte heller när signalen avgjorts', async () => {
    const a = await rutinavtal('14.4 F2'); await paborja(a, 'L1');
    const signal = await tandSignal(a);
    const forsta = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(forsta.body.result.utfall, JSON.stringify(forsta.body)).toBe('foreslagen');
    const antal = await koposter();
    const andra = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(andra.status, JSON.stringify(andra.body)).toBe(200);
    expect(andra.body.result).toEqual({ utfall: 'redan_foreslagen', leverabel_kod: 'L1', status: 'pagar', approval_id: forsta.body.result.approval_id });
    expect(await koposter()).toBe(antal);
    await ok('avgor_scopesignal', { signal_id: signal.id, avgjord: 'innanfor' });
    const tredje = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(tredje.body.result).toEqual({ utfall: 'redan_foreslagen', leverabel_kod: 'L1', status: 'pagar', approval_id: forsta.body.result.approval_id });
    expect(await koposter()).toBe(antal);
    expect((await handelser(a)).filter((h) => h.kallhandelse_ref !== null)).toEqual([]);
  });

  it('14.4-F3: efter Davids ja är källhändelsen registrerad, och efter hans nej förbigås den aldrig', async () => {
    const ja = await rutinavtal('14.4 F3 ja'); await paborja(ja, 'L1'); await tandSignal(ja);
    const jaId = (await rutin(ja, 'L1', TRANSMITTAL('L1'))).body.result.approval_id as string;
    expect((await godkann(jaId)).status).toBe(200);
    const handelsen = (await handelser(ja)).find((h) => h.kallhandelse_ref === 'mejl:overlamning-L1@nvr.se');
    expect(handelsen).toMatchObject({ registrerad_av: 'manniska', bekraftat_av: user.userId });
    const efterJa = await rutin(ja, 'L1', TRANSMITTAL('L1'));
    expect(efterJa.body.result).toEqual({ utfall: 'redan_registrerad', handelse_id: handelsen!.id, leverabel_kod: 'L1', status: 'levererad' });

    const nej = await rutinavtal('14.4 F3 nej'); await paborja(nej, 'L1'); await tandSignal(nej);
    const nejId = (await rutin(nej, 'L1', TRANSMITTAL('L1'))).body.result.approval_id as string;
    expect((await avboj(nejId, 'Inte levererat än')).status).toBe(200);
    const antal = await koposter();
    const efterNej = await rutin(nej, 'L1', TRANSMITTAL('L1'));
    expect(efterNej.body.result).toEqual({ utfall: 'redan_foreslagen', leverabel_kod: 'L1', status: 'pagar', approval_id: nejId });
    expect(await koposter()).toBe(antal);
    expect((await handelser(nej)).filter((h) => h.kallhandelse_ref !== null)).toEqual([]);
  });

  it('14.4-F4: ett skäl som ett ja inte kan undanröja, eller ett oläst underlag, blir aldrig en fråga', async () => {
    const olast = await nyttAvtal('14.4 F4 oläst'); await paborja(olast, 'L1');
    const felLage = await rutinavtal('14.4 F4 fel läge');
    const utanMottagare = await nyttAvtal('14.4 F4 utan mottagare', null); await friskIndikator(utanMottagare); await paborja(utanMottagare, 'L1');
    const obehorig = await nyttAvtal('14.4 F4 obehörig'); await paborja(obehorig, 'L1'); await overlamna(obehorig, 'L1');
    for (const [a, kod, k, skal] of [
      [olast, 'L1', TRANSMITTAL('L1'), ['indikator_olast']],
      [felLage, 'L3', TRANSMITTAL('L3'), ['fel_utgangslage']],
      [utanMottagare, 'L1', TRANSMITTAL('L1'), ['saknad_mottagare']],
      [obehorig, 'L1', GODKANNANDE('L1', 'Hermes'), ['obehorig_godkannare', 'indikator_olast']],
    ] as const) {
      const fore = await ofort(a);
      const res = await rutin(a, kod, k);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.result, JSON.stringify(skal)).toMatchObject({ utfall: 'falld', leverabel_kod: kod, skal });
      expect(await ofort(a)).toEqual(fore);
    }
    // Positiv kontroll: samma godkännande med en frisk indikator blir ett förslag.
    const frisk = await rutinavtal('14.4 F4 frisk'); await paborja(frisk, 'L1'); await overlamna(frisk, 'L1');
    const res = await rutin(frisk, 'L1', GODKANNANDE('L1', 'Hermes'));
    expect(res.body.result, JSON.stringify(res.body)).toMatchObject({ utfall: 'foreslagen', skal: ['obehorig_godkannare'] });
  });

  it('14.4-F5: ett rutinbyte ger ingen post; bara ett köat förslag gör det (FR-40)', async () => {
    const a = await rutinavtal('14.4 F5'); await paborja(a, 'L1');
    const fore = { koposter: await koposter(), undantag: (await undantag()).poster.map((p) => p.id) };
    const res = await rutin(a, 'L1', TRANSMITTAL('L1'));
    expect(res.body.result, JSON.stringify(res.body)).toMatchObject({ utfall: 'registrerad' });
    expect({ koposter: await koposter(), undantag: (await undantag()).poster.map((p) => p.id) }).toEqual(fore);
    // Positiv kontroll: en fälld källhändelse med signal i ett annat avtal ger exakt en ny post, av det nya slaget.
    const b = await rutinavtal('14.4 F5 signal'); await paborja(b, 'L1'); await tandSignal(b);
    const poster = (await undantag()).poster;
    expect((await rutin(b, 'L1', TRANSMITTAL('L1'))).body.result.utfall).toBe('foreslagen');
    const nya = (await undantag()).poster.filter((p) => !poster.some((x) => x.id === p.id));
    expect(nya.map((p) => p.slag)).toEqual(['fallt_statusbyte']);
  });

  it('14.4-F6: ett tekniskt fel i indatat är aldrig ett förslag (regression)', async () => {
    const a = await rutinavtal('14.4 F6'); await paborja(a, 'L1'); await tandSignal(a);
    const antal = await koposter();
    const res = await rutin(a, 'L1', { ...TRANSMITTAL('L1'), handelse_datum: '2099-01-01' });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('framtida_datum');
    expect(await koposter()).toBe(antal);
  });

  it('14.4-F7: grannbolagets avtal ger 404 och ingen köpost i något bolag (regression)', async () => {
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
    const grannensKo = () => withAdmin(async (c) => Number((await c.query('SELECT count(*) AS n FROM action_approvals WHERE company_id=$1',
      [grannbolag])).rows[0].n));
    const fore = { egen: await koposter(), granne: await grannensKo() };
    const res = await rutin({ projectId, contractId }, 'L1', TRANSMITTAL('L1'));
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error).toBe('not_found');
    expect({ egen: await koposter(), granne: await grannensKo() }).toEqual(fore);
  });

  // Källtexten: åtgärdens namn står i exakt fyra filer, och statustjänsten köar på ett ställe.
  async function kallkarta(): Promise<Map<string, string>> {
    const karta = new Map<string, string>();
    for (const fil of await readdir(new URL('../src/', import.meta.url), { recursive: true })) {
      if (fil.endsWith('.ts')) karta.set(fil.split('\\').join('/'), await readFile(new URL(`../src/${fil}`, import.meta.url), 'utf8'));
    }
    return karta;
  }
  function kallbrister(karta: Map<string, string>): string[] {
    const brister: string[] = [];
    const namner = [...karta].filter(([, text]) => text.includes('registrera_fallt_rutinbyte')).map(([fil]) => fil).sort();
    if (JSON.stringify(namner) !== JSON.stringify(FYRA_FILER)) brister.push(`åtgärden nämns i ${namner.join(', ')}`);
    const anrop = (karta.get('services/uppdragStatus.ts') ?? '').split('createApproval(').length - 1;
    if (anrop !== 1) brister.push(`statustjänsten anropar createApproval ${anrop} gånger`);
    return brister;
  }

  it('14.4-F8: bara rutinvägen köar förslaget, och namnet står i exakt fyra källfiler (ren)', async () => {
    const karta = await kallkarta();
    expect(kallbrister(karta)).toEqual([]);
    // Negativa kontroller i minnet: en femte fil som nämner namnet, och ett andra köande.
    const femte = new Map(karta).set('http/view/planterad.ts', "const x = 'registrera_fallt_rutinbyte';");
    expect(kallbrister(femte)).toHaveLength(1);
    const andra = new Map(karta).set('services/uppdragStatus.ts', `${karta.get('services/uppdragStatus.ts')!}\ncreateApproval(x);`);
    expect(kallbrister(andra)).toEqual(['statustjänsten anropar createApproval 2 gånger']);
  });
});

// ---------------------------------------------------------------------------
// H: hindren för ett ja (granskningens uppföljning). Ett ja som verkställigheten
// fäller får aldrig köas och aldrig visas som genomförbart. En regel (`jaHinder`)
// och en läsning (`lasJalage`) avgör det i rutinvägen, i undantagsvyn och i
// verkställigheten. Fallen prövar varje hinder före och efter köningen, och
// regeln mot verkställighetens kvarvarande referensspärr.
// ---------------------------------------------------------------------------

/** Varje hinder som ändringar av det friska läget, för ett steg med utgångsläget `fran`. */
const HINDERLAGE: Record<Jahinder, Array<(fran: string) => Partial<Jalage>>> = {
  uppdrag_avslutat: [() => ({ projektstatus: 'closed' })],
  forslaget_inaktuellt: [(fran) => ({ status: fran === 'pagar' ? 'levererad' : 'godkand' }), () => ({ status: 'ej_paborjad' })],
  saknad_mottagare: [() => ({ godkannare: null }), () => ({ godkannare: '   ' })],
  utanfor_sparr: [() => ({ handlingsstatus: 'utanfor_sparr' }), () => ({ kopiestatus: ['overifierad', 'utanfor_sparr'] })],
  referens_finns_redan: [() => ({ kopiestatus: ['overifierad'] }), () => ({ kopiestatus: ['levande', 'drift'] })],
};
/** En Drive-handling: bara filer har en spärrmapp. */
const DOK = (kod: string): Kallhandelse => ({ typ: 'transmittal',
  handling: { sort: 'drive', extern_id: `1AbCdok${kod}`, extern_kalla: 'drive:locollabs' }, handelse_datum: '2026-09-12' });

describe('Story 14.4: hindren för ett ja', () => {
  const tandSignal = (a: Avtal) => ok<{ id: string }>('tand_scopesignal', { contract_id: a.contractId, fras: 'kan ni även ta' });
  const sakläge = async (a: Avtal) => ({ statusar: await statusar(a), handelser: await handelser(a), referenser: await referenser(a) });
  /** Handlingen länkad som referens, och, om sagt, bedömd av svepet mot spärrmappen. */
  async function lanka(a: Avtal, k: Kallhandelse, sparr?: 'innanfor' | 'utanfor'): Promise<string> {
    return withTenantTransaction(user.userId, companyId, async (c) => {
      const r = await skapaReferens(c, companyId, { contract_id: a.contractId, ...k.handling,
        extern_nyckel: k.handling.sort === 'drive' ? 'drive#file' : 'rfc822#message-id' });
      if (sparr) await verifieraReferens(c, companyId, r.id, { finns: true }, { sparr });
      return r.id;
    });
  }
  const sparra = (refId: string, sparr: 'innanfor' | 'utanfor') => withTenantTransaction(user.userId, companyId,
    (c) => verifieraReferens(c, companyId, refId, { finns: true }, { sparr }));
  /**
   * En skriven kopiepost för en fryst registerversion med handlingens fil-id: en
   * kopiepost är aldrig en handling. Versionen gör att den kan stå bredvid en länkad handling.
   */
  const kopiepost = (a: Avtal, k: Kallhandelse, status = 'overifierad') => withAdmin(async (c) => {
    const v = (await c.query<{ id: string; registerhash: string }>(`INSERT INTO uppdrag_registerkopia
        (company_id, contract_id, registerversion, innehall, rader, registerhash)
      SELECT $1, $2, COALESCE(MAX(registerversion), 0) + 1, 'kopian', '[]'::jsonb, repeat('a', 64)
        FROM uppdrag_registerkopia WHERE company_id = $1 AND contract_id = $2 RETURNING id, registerhash`,
    [companyId, a.contractId])).rows[0]!;
    await c.query(`INSERT INTO uppdrag_referens
      (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status, status, registerkopia_id, registerhash)
      VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'skriven', $4, $5, $6)`,
    [companyId, a.contractId, k.handling.extern_id, status, v.id, v.registerhash]);
  });
  const avsluta = (a: Avtal) => withAdmin((c) => c.query("UPDATE projects SET status='closed' WHERE id=$1 AND company_id=$2",
    [a.projectId, companyId]));
  const utanMottagare = (a: Avtal) => withAdmin((c) => c.query('UPDATE contracts SET godkannare=NULL WHERE id=$1 AND company_id=$2',
    [a.contractId, companyId]));
  const post = async (id: string) => (await undantag()).poster.find((p) => p.id === id);

  it('14.4-H1: regeln känner varje hinder, i en ordning, och fäller ingenting annat (ren)', () => {
    expect(Object.keys(HINDERLAGE).sort()).toEqual([...JAHINDER].sort());
    const a = { projectId: 'p', contractId: '00000000-0000-4000-8000-0000000000b2' };
    for (const f of [forslagUr(a, 'L1', DOK('L1'), ['signal_tand']), forslagUr(a, 'L2', GODKANNANDE('L2', 'Eva Larsson'), ['obehorig_godkannare'])]) {
      const fran = f.kallhandelse_typ === 'transmittal' ? 'pagar' : 'levererad';
      const frisk: Jalage = { ...FRISKT, status: fran };
      expect(jaHinder(f, Object.freeze(frisk))).toBeNull();
      // En länkad handling som inte är spärrad återanvänds, och kopieposter rör den inte.
      for (const handlingsstatus of ['overifierad', 'levande', 'drift', 'trasig']) {
        for (const kopiestatus of [[], ['overifierad'], ['utanfor_sparr']]) {
          expect(jaHinder(f, { ...frisk, handlingsstatus, kopiestatus }), `${handlingsstatus} ${kopiestatus.join(',')}`).toBeNull();
        }
      }
      for (const [hinder, varianter] of Object.entries(HINDERLAGE)) {
        for (const v of varianter) expect(jaHinder(f, Object.freeze({ ...frisk, ...v(fran) })), `${f.kallhandelse_typ} ${hinder}`).toBe(hinder);
      }
      // Ordningen: två hinder samtidigt ger det som står först i listan.
      JAHINDER.forEach((forst, i) => {
        for (const sedan of JAHINDER.slice(i + 1)) {
          expect(jaHinder(f, { ...frisk, ...HINDERLAGE[sedan][0]!(fran), ...HINDERLAGE[forst][0]!(fran) }), `${forst} före ${sedan}`).toBe(forst);
        }
      });
    }
  });

  it('14.4-H2: posten för varje hinder har bara nej och säger varför, utan råa koder (ren)', () => {
    const TID = '2026-11-28T08:00:00.000Z';
    const a = { projectId: '00000000-0000-4000-8000-0000000000b1', contractId: '00000000-0000-4000-8000-0000000000b2' };
    const uppdrag = { project_id: a.projectId, number: 1, name: 'Uppdraget', contract_id: a.contractId, contract_name: 'Avtalet' };
    const f = forslagUr(a, 'L1', DOK('L1'), ['signal_tand']);
    const beskriv = (lage: Jalage) => beskrivFalltStatusbyte({
      kopost: { id: 'q', action: 'registrera_fallt_rutinbyte', input: f, requested_actor: 'agent', created_at: new Date(TID) },
      uppdrag, forslag: f, lage }, '/app/c/bolag', TID);
    // Positiv kontroll: det friska läget går att verkställa.
    expect(beskriv(FRISKT).statusbyte).toEqual({ genomforbart: true });
    for (const [hinder, varianter] of Object.entries(HINDERLAGE)) {
      for (const v of varianter) {
        const p = beskriv({ ...FRISKT, ...v('pagar') });
        expect(p.statusbyte, hinder).toEqual({ genomforbart: false });
        expect(p.skal.varde!.startsWith('Läget har ändrats sedan förslaget: '), hinder).toBe(true);
        expect(p.ja_registrerar.startsWith('Ett ja kan inte verkställas'), hinder).toBe(true);
        expect(p.ja_registrerar.endsWith(BESLUTSRADEN), hinder).toBe(true);
        for (const text of [p.val.text, p.varfor_mandat, p.forslag.varde?.fran ?? '', p.skal.varde ?? '', p.ja_registrerar]) {
          for (const kod of JAHINDER) expect(text, `${hinder}: ${kod}`).not.toContain(kod);
          for (const nyckel of Object.keys(f)) expect(text, `${hinder}: ${nyckel}`).not.toContain(nyckel);
          expect(text).not.toContain('%');
        }
      }
    }
  });

  it('14.4-H3: ett känt hinder före köningen ger 409 med hindret och ingen fråga, som rutinvägens medgivna gren', async () => {
    const fall: Array<[string, Jahinder, (a: Avtal) => Promise<unknown>]> = [
      ['handlingen spärrad', 'utanfor_sparr', (a) => lanka(a, DOK('L1'), 'utanfor')],
      ['handlingen är en kopiepost', 'referens_finns_redan', (a) => kopiepost(a, DOK('L1'))],
      ['kopieposten spärrad', 'utanfor_sparr', (a) => kopiepost(a, DOK('L1'), 'utanfor_sparr')],
      ['uppdraget avslutat', 'uppdrag_avslutat', avsluta],
    ];
    for (const [namn, hinder, gor] of fall) {
      const a = await rutinavtal(`14.4 H3 ${namn}`); await paborja(a, 'L1'); await tandSignal(a);
      await gor(a);
      const fore = await ofort(a);
      const res = await rutin(a, 'L1', DOK('L1'));
      expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(409);
      expect(res.body.error, namn).toBe(hinder);
      expect(await ofort(a), namn).toEqual(fore);
    }
    // Positiva kontroller: en länkad handling innanför spärren återanvänds och blir ett förslag,
    // och samma spärrade handling ger samma 409 i den medgivna grenen (14.1).
    const lankad = await rutinavtal('14.4 H3 länkad'); await paborja(lankad, 'L1'); await tandSignal(lankad);
    await lanka(lankad, DOK('L1'), 'innanfor');
    const res = await rutin(lankad, 'L1', DOK('L1'));
    expect(res.body.result, JSON.stringify(res.body)).toMatchObject({ utfall: 'foreslagen', skal: ['signal_tand'] });
    const medgiven = await rutinavtal('14.4 H3 medgiven'); await paborja(medgiven, 'L1'); await lanka(medgiven, DOK('L1'), 'utanfor');
    const m = await rutin(medgiven, 'L1', DOK('L1'));
    expect(m.status, JSON.stringify(m.body)).toBe(409);
    expect(m.body.error).toBe('utanfor_sparr');
  });

  it('14.4-H4: ett hinder som uppstår efter köningen ger bara nej, och ett ja står kvar som mottaget utan att verkställas', async () => {
    const fall: Array<[string, Jahinder, (a: Avtal, ref: string | null) => Promise<unknown>, boolean]> = [
      ['handlingen spärras', 'utanfor_sparr', (_a, ref) => sparra(ref!, 'utanfor'), true],
      ['handlingen blir en kopiepost', 'referens_finns_redan', (a) => kopiepost(a, DOK('L1')), false],
      ['en spärrad kopiepost', 'utanfor_sparr', (a) => kopiepost(a, DOK('L1'), 'utanfor_sparr'), false],
      ['mottagaren tas bort', 'saknad_mottagare', utanMottagare, false],
      ['leverabeln byter läge', 'forslaget_inaktuellt', (a) => overlamna(a, 'L1'), false],
    ];
    for (const [namn, hinder, gor, lankadFore] of fall) {
      const a = await nyttAvtal(`14.4 H4 ${namn}`); await paborja(a, 'L1');
      const ref = lankadFore ? await lanka(a, DOK('L1'), 'innanfor') : null;
      const id = await plantera(a, 'L1', DOK('L1'), ['signal_tand']);
      expect((await post(id))?.statusbyte, `${namn}: före hindret`).toEqual({ genomforbart: true });
      await gor(a, ref);
      const p = await post(id);
      expect(p, namn).toBeDefined();
      expect(p!.statusbyte, namn).toEqual({ genomforbart: false });
      expect(p!.skal.varde!.startsWith('Läget har ändrats sedan förslaget'), namn).toBe(true);
      expect(p!.ja_registrerar, namn).toContain('kan inte verkställas');
      const art = artikel(await sidan(), id);
      const f = formular(art);
      expect(f, namn).toHaveLength(1);
      expect(f[0], namn).toContain('name="handling" value="nej"');
      expect(art, namn).not.toContain('name="handling" value="ja"');
      const fore = await sakläge(a);
      await expect(verkstall(forslagUr(a, 'L1', DOK('L1'), ['signal_tand'])), namn).rejects.toMatchObject({ status: 409, code: hinder });
      const ja = await godkann(id);
      expect(ja.status, `${namn}: ${JSON.stringify(ja.body)}`).toBe(202);
      expect(ja.body.approval.status, namn).toBe('approved');
      expect(await sakläge(a), namn).toEqual(fore);
      expect((await beslutsrader(a)).filter((b) => b.approval_id === id), namn).toEqual([]);
    }
    // Ett avslutat uppdrag: posten hoppas över, och verkställigheten fäller jaet med hindret.
    const stangt = await nyttAvtal('14.4 H4 avslutat'); await paborja(stangt, 'L1');
    const stangd = await plantera(stangt, 'L1', DOK('L1'), ['signal_tand']);
    await avsluta(stangt);
    const svar = await undantag();
    expect(svar.poster.map((p) => p.id)).not.toContain(stangd);
    expect(svar.hoppade).toContainEqual({ id: stangd, identitet: 'kopost', atgard: 'registrera_fallt_rutinbyte', orsak: 'uppdrag_avslutat' });
    await expect(verkstall(forslagUr(stangt, 'L1', DOK('L1'), ['signal_tand']))).rejects.toMatchObject({ status: 409, code: 'uppdrag_avslutat' });

    // Positiv kontroll: när svepet häver spärren går jaet att verkställa igen, med den länkade referensen.
    const havd = await nyttAvtal('14.4 H4 hävd spärr'); await paborja(havd, 'L1');
    const ref = await lanka(havd, DOK('L1'), 'innanfor');
    const id = await plantera(havd, 'L1', DOK('L1'), ['signal_tand']);
    await sparra(ref, 'utanfor');
    expect((await post(id))?.statusbyte).toEqual({ genomforbart: false });
    await sparra(ref, 'innanfor');
    expect((await post(id))?.statusbyte).toEqual({ genomforbart: true });
    expect(formular(artikel(await sidan(), id))).toHaveLength(2);
    const ja = await godkann(id);
    expect(ja.status, JSON.stringify(ja.body)).toBe(200);
    expect(ja.body.approval.status).toBe('executed');
    expect((await handelser(havd)).find((h) => h.kallhandelse_ref === 'drive:1AbCdokL1')).toMatchObject({ referens_id: ref, registrerad_av: 'manniska' });
  });

  it('14.4-H5: regeln och verkställighetens referensspärr säger samma sak om varje handling', async () => {
    const ROLLBACK = new Error('rulla tillbaka');
    // Spärren som verkställigheten behåller, i en transaktion som alltid rullas tillbaka.
    async function sparrensSvar(a: Avtal, k: Kallhandelse): Promise<string | null> {
      try {
        await withTenantTransaction(user.userId, companyId, async (c) => {
          await overlamningsreferens(c, companyId, a.contractId, k.handling);
          throw ROLLBACK;
        });
      } catch (e) {
        if (e === ROLLBACK) return null;
        return (e as { code?: string }).code ?? String(e);
      }
      return 'ingen återställning';
    }
    const mejlSparrad = async (a: Avtal) => {
      const ref = await lanka(a, TRANSMITTAL('L1'));
      await withAdmin((c) => c.query("UPDATE uppdrag_referens SET status='utanfor_sparr' WHERE id=$1 AND company_id=$2", [ref, companyId]));
    };
    const lagen: Array<[string, Kallhandelse, (a: Avtal) => Promise<unknown>]> = [
      ['olänkad', DOK('L1'), async () => undefined],
      ['länkad, ej bedömd', DOK('L1'), (a) => lanka(a, DOK('L1'))],
      ['länkad, innanför', DOK('L1'), (a) => lanka(a, DOK('L1'), 'innanfor')],
      ['länkad, utanför', DOK('L1'), (a) => lanka(a, DOK('L1'), 'utanfor')],
      ['kopiepost', DOK('L1'), (a) => kopiepost(a, DOK('L1'))],
      ['kopiepost utanför', DOK('L1'), (a) => kopiepost(a, DOK('L1'), 'utanfor_sparr')],
      ['länkad och kopiepost', DOK('L1'), async (a) => { await lanka(a, DOK('L1'), 'innanfor'); await kopiepost(a, DOK('L1')); }],
      ['mejl länkat', TRANSMITTAL('L1'), (a) => lanka(a, TRANSMITTAL('L1'))],
      ['mejl länkat och spärrat', TRANSMITTAL('L1'), mejlSparrad],
    ];
    const utfall = new Set<string | null>();
    for (const [namn, k, gor] of lagen) {
      const a = await nyttAvtal(`14.4 H5 ${namn}`); await paborja(a, 'L1');
      await gor(a);
      const f = forslagUr(a, 'L1', k, ['signal_tand']);
      const regeln = await withTenantTransaction(user.userId, companyId, async (c) => jaHinder(f, (await lasJalage(c, companyId, f))!));
      expect(regeln, namn).toBe(await sparrensSvar(a, k));
      utfall.add(regeln);
    }
    // Både ja och de två referenshindren förekommer, så likheten ovan säger något.
    expect(utfall).toEqual(new Set([null, 'utanfor_sparr', 'referens_finns_redan']));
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
  const STYCKET = '**Det fallda rutinbytet (FR-13, FR-40, FR-41, Story 14.4).**';
  const FRASEN = 'markta `kravManniska`';

  function arkitekturbrister(text: string): string[] {
    const brister: string[] = [];
    const rader = text.split('\n');
    const stycke = rader.find((r) => r.startsWith(STYCKET));
    if (!stycke) brister.push('stycket om det fallda rutinbytet saknas');
    else {
      const norm = normalisera(stycke);
      for (const ord of ['registrera_fallt_rutinbyte', 'MANDATATGARDER', 'koforslag', "registrerad_av = 'manniska'", 'avboj_beslutsforslag']) {
        if (!norm.includes(ord)) brister.push(`stycket saknar ${ord}`);
      }
    }
    if (!rader.some((r) => r.startsWith('| `fallt_statusbyte`'))) brister.push('tabellen saknar raden fallt_statusbyte');
    const lasvag = rader.find((r) => r.startsWith('**Undantagsvyns lasvag (B-3, Story 1.6).**'));
    if (!lasvag?.includes('sju postslag')) brister.push('lasvagen sager inte sju postslag');
    const rad = rader.find((r) => r.includes(FRASEN));
    if (!rad) return [...brister, 'raden med kravManniska saknas'];
    const fran = rad.indexOf(FRASEN);
    if (!rad.slice(0, fran).includes('registrera_fallt_rutinbyte')) brister.push('atgarden saknas bland registrets atgarder');
    if (rad.slice(fran).includes('registrera_fallt_rutinbyte')) brister.push('atgarden raknas som manniskosparrad');
    return brister;
  }

  it('14.4-D1: arkitekturen beskriver det fällda rutinbytet, det sjunde postslaget och räknar inte åtgärden som spärrad', async () => {
    const text = avsnitt(await readFile(new URL('../../docs/ARKITEKTUR.md', import.meta.url), 'utf8'), '## Uppdragsytan (modul)');
    expect(arkitekturbrister(text)).toEqual([]);
    // Negativ kontroll: åtgärden inskjuten bland de spärrade.
    const rad = text.split('\n').find((r) => r.includes(FRASEN))!;
    const fran = rad.indexOf(FRASEN);
    const inskjuten = text.replace(rad, rad.slice(0, fran)
      + rad.slice(fran).replace('`godkann_leverabel`, ', '`godkann_leverabel`, `registrera_fallt_rutinbyte`, '));
    expect(inskjuten).not.toBe(text);
    expect(arkitekturbrister(inskjuten)).toContain('atgarden raknas som manniskosparrad');
  });

  // Handgrepp-provets mönster: ett ensamt kodspann av gemener med understreck.
  const ensammaSpann = (text: string) => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!)
    .filter((s) => /^[a-z_]+$/.test(s) && s.includes('_'));

  it('14.4-D2: åtgärdsdokumentet har det fällda rutinbytet inne i Uppdragsytan, utan ensamma kodspann', async () => {
    const doc = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    const rubrik = '### Det fällda rutinbytet (Story 14.4)';
    const modulStart = doc.search(/^## Uppdragsytan$/m);
    const modulSlut = modulStart + 1 + doc.slice(modulStart + 1).search(/^## /m);
    const start = doc.indexOf(rubrik);
    expect(modulStart).toBeGreaterThanOrEqual(0);
    expect(start).toBeGreaterThan(modulStart);
    expect(start).toBeLessThan(modulSlut);
    const modul = doc.slice(modulStart, modulSlut);

    const text = avsnitt(doc, rubrik);
    const norm = normalisera(text);
    for (const ord of ['registrera_fallt_rutinbyte', 'koforslag', 'forslaget_inaktuellt', 'redan_foreslagen']) expect(norm, ord).toContain(ord);
    expect(ensammaSpann(text)).toEqual([]);
    for (const namn of ['fallt_statusbyte', 'registrera_fallt_rutinbyte']) expect(ensammaSpann(modul), namn).not.toContain(namn);
    const lista = normalisera(modul).split(/ - /).find((r) => r.startsWith('Den stängda listan har'));
    expect(lista, 'listan över postslag').toBeDefined();
    expect(lista).toContain('sju postslag');
    expect(lista).toContain('fallt_statusbyte');
    // Negativa kontroller och en positiv.
    expect(ensammaSpann(`${text}\n- \`redan_foreslagen\``)).toEqual(['redan_foreslagen']);
    expect(ensammaSpann(`${text}\n- \`registrerad_av = 'manniska'\``)).toEqual([]);
  });
});
