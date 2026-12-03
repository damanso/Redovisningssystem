// Uppdragsytan S10.10 (överlämning #302, beslut #189): DOKUMENTEN (FR-43).
//
// Storyns "Klart när" är en rundtur: David öppnar senaste versionen av varje
// dokument med ett klick och ser tidigare versioner under "N tidigare
// versioner" — utan att lämna ytan. Risken sitter i fyra lager, och provet är
// skrivet mot alla fyra, för varje lager som saknar sitt prov är en konvention
// och inte en spärr:
//
//   (a) **Familjeregeln.** Två rena funktioner (`familjenyckel`,
//       `grupperaDokument`) avgör vad som är "samma dokument". Regeln är
//       provbar utan databas, och det är där den ska provas: en gruppering som
//       slår samman för mycket döljer ett underlag, och en som slår samman för
//       lite visar tre versioner som tre dokument.
//   (b–d) **Skrivsemantiken.** Förteckningen ERSÄTTS: det som inte kom faller ur
//       (det är så "inte raderad" hålls sann), och samma push två gånger ger
//       samma rader och `borttagna: 0`. Utan (c) hade papperskorgen stått kvar på
//       sidan; utan (d) hade cachen inte varit omräkningsbar.
//   (e) **Tenantgränsen.** Ett annat bolags projekt och ett okänt projekt ger
//       samma svar — 404 — och ingenting skrivs. Projektet härleds ur URL:ens
//       bolag, aldrig ur indatat.
//   (f–g) **Ytan.** Sidan, undermenyns elfte post och tomhetens två texter mäts
//       utifrån, på det som faktiskt levereras över HTTP. Menytestets
//       förväntningar uppdaterades i SAMMA bygge (S10.7:s lärdom: aldrig grönt
//       mot en gammal förväntan).
//
// Story 9.1 bygger om familjeregeln och ordningen efter FR-43 i stället för
// S10.10 punkt 4: ett datumled stannar i nyckeln utom direkt efter ett
// versionsled, och senaste versionen är högsta versionen. Fallen NYC, FAM, ORD,
// YTA och DOK står sist, och de förväntningar i (a) och (b) som mätte den äldre
// regeln är omskrivna i samma bygge.
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import supertest from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ACTIONS, actionManifest } from '../src/actions/registry.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { harEgenKroppsgrans } from '../src/http/routes/actions.js';
import {
  DOKUMENTFORTECKNING_KROPP_BYTES, DOKUMENTGRANS, familjenyckel, forteckningsschema, grupperaDokument,
  lasDokumentforteckning, skrivDokumentforteckning, type Dokumentrad,
} from '../src/services/uppdragDokument.js';
import { LEVERANSKONTRAKT_NVR001 } from './fixtures/leveranskontrakt-nvr-001.js';
import { importeraOchGodkann } from './uppdragImportHelper.js';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';

const PASSWORD = 'mycket-hemligt-losen-123';
const ROTLANK = 'https://drive.google.com/drive/folders/nvr-001-fas-2';

/** Leveranskontraktets tre versioner — Davids verkliga filnamnsform. */
const KONTRAKT_V1 = 'Leveranskontrakt-NVR-001-FRYST-v1-2026-09-01.md';
const KONTRAKT_V2 = 'Leveranskontrakt-NVR-001-FRYST-v2-2026-09-03.md';
const KONTRAKT_V3 = 'Leveranskontrakt-NVR-001-FRYST-v3-2026-09-07.md';
/** Samma versionsled, men ett ORD till i namnet: en annan handling. */
const KONTRAKT_IMPORTFORM = 'Leveranskontrakt-NVR-001-FRYST-v3-importform-2026-09-07.md';

let user: TestUser;
let companyId: string;
let agentToken: string;
/** Uppdraget med hela förteckningen (b, d, f). */
let projektId: string;
/** Uppdraget som får sin rad borttagen i andra pushen (c). */
let gallringProjekt: string;
/** Uppdraget vars förteckning aldrig lästs (f: första tomheten). */
let olastProjekt: string;
/** Uppdraget vars förteckning lästes och var TOM (f: andra tomheten). */
let tomtProjekt: string;
let grannen: TestUser;
let grannbolag: string;
let grannprojekt: string;
let ua: ReturnType<typeof supertest.agent>;

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const agent = () => ({ Authorization: `Bearer ${agentToken}` });
const co = (id = companyId) => `/api/companies/${id}`;

type Svar = { status: number; body: Record<string, unknown> };

async function act(
  namn: string, kropp: Record<string, unknown>, headers = auth(), id = companyId,
): Promise<Svar> {
  const res = await api.post(`${co(id)}/actions/${namn}`).set(headers).send(kropp);
  return res as unknown as Svar;
}

async function ok(namn: string, kropp: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await act(namn, kropp);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

interface Familjsvar {
  nyckel: string;
  senaste: { namn: string; lank: string; andrad: string | null };
  tidigare: { namn: string }[];
}
interface Forteckningssvar {
  rot: { namn: string; lank: string } | null;
  orsak: 'manifest_saknas' | null;
  last_nar: string | null;
  antal: number;
  mappar: { sokvag: string; familjer: Familjsvar[] }[];
  valv: Familjsvar[];
}

const las = async (projectId: string): Promise<Forteckningssvar> =>
  (await ok('las_dokumentforteckning', { project_id: projectId })) as unknown as Forteckningssvar;

/** Raderna som de STÅR i tabellen, förbi hela applikationslagret. */
async function rader(projectId: string): Promise<{ namn: string; kalla: string; sokvag: string }[]> {
  return withAdmin(async (c) => (await c.query<{ namn: string; kalla: string; sokvag: string }>(
    'SELECT namn, kalla, sokvag FROM uppdrag_dokument WHERE project_id = $1 ORDER BY kalla, sokvag, namn',
    [projectId],
  )).rows);
}

interface Push {
  kalla: 'drive' | 'valv';
  extern_id: string;
  namn: string;
  lank: string;
  sokvag?: string;
  andrad?: string;
  mime?: string;
  storlek?: number;
}

const dok = (
  extern_id: string, namn: string, over: Partial<Push> = {},
): Push => ({
  kalla: 'drive',
  extern_id,
  namn,
  lank: `https://drive.google.com/file/d/${extern_id}/view`,
  ...over,
});

/**
 * Hela förteckningen för NVR-001 Fas 2 — tre mappar i Drive plus valvet.
 *
 * Riggen är inte pynt: den bär varje sorteringsregel ur storyns punkt 4 i EN
 * push, så att grupperingen mäts på den form Hermes faktiskt skickar och inte på
 * fyra handplockade specialfall.
 */
const FORTECKNINGEN: Push[] = [
  // Roten: tre versioner av samma kontrakt + en HANDLING MED ETT ORD TILL.
  dok('k1', KONTRAKT_V1, { andrad: '2026-09-01T10:00:00Z' }),
  dok('k2', KONTRAKT_V2, { andrad: '2026-09-03T10:00:00Z' }),
  dok('k3', KONTRAKT_V3, { andrad: '2026-09-07T10:00:00Z', storlek: 40960, mime: 'text/markdown' }),
  dok('ki', KONTRAKT_IMPORTFORM, { andrad: '2026-09-06T10:00:00Z' }),
  // En egen mapp.
  dok('a1', 'Mötesanalys 2026-08-20.docx', { sokvag: 'Analys', andrad: '2026-08-20T09:00:00Z' }),
  // En mapp där v2 SAKNAR datum — versionen går före datumet, så v2 är senast.
  dok('p1', 'Protokoll v1.pdf', { sokvag: 'Fas 2/Protokoll', andrad: '2026-08-10T09:00:00Z' }),
  dok('p2', 'Protokoll v2.pdf', { sokvag: 'Fas 2/Protokoll' }),
  // Valvet: eget avsnitt, samma radform.
  {
    kalla: 'valv', extern_id: 'v1', namn: 'Mötesanalys 2026-08-20.docx',
    lank: 'https://valvet.example.se/nvr-001/motesanalys-2026-08-20.docx',
    sokvag: 'nvr-001', andrad: '2026-08-21T09:00:00Z',
  },
];

const push = (projectId: string, dokument: Push[] = FORTECKNINGEN): Record<string, unknown> => ({
  project_id: projectId,
  rot: { namn: 'NVR-001 Fas 2', lank: ROTLANK },
  dokument,
});

async function sida(path: string): Promise<string> {
  const res = await ua.get(path);
  expect(res.status, `${path} gav ${res.status}`).toBe(200);
  return res.text;
}

const dokumentvag = (projectId: string, id = companyId): string =>
  `/app/c/${id}/projects/${projectId}/dokumenten`;

/** En navigation, isolerad: `aria-current` gäller per meny, aldrig per sida. */
function meny(html: string): string {
  const i = html.indexOf('<nav class="subnav"');
  expect(i, 'undermenyn saknas i sidan').toBeGreaterThan(-1);
  const slut = html.indexOf('</nav>', i);
  expect(slut).toBeGreaterThan(i);
  return html.slice(i, slut);
}

/** Sidans innehåll utan sidhuvud och stilmall — annars mäts husets prosa. */
const innehall = (html: string): string => html.slice(html.indexOf('<main>'));

/** En rad i familjeregelns prov. Bara fälten regeln läser spelar roll. */
const rad = (namn: string, over: Partial<Dokumentrad> = {}): Dokumentrad => ({
  id: namn,
  kalla: 'drive',
  extern_id: namn,
  namn,
  mime: null,
  andrad: null,
  lank: `https://drive.google.com/file/d/${namn}/view`,
  sokvag: '',
  storlek: null,
  ...over,
});

beforeAll(async () => {
  user = await registerUser('dokumenten-david');
  companyId = await createCompany(user.token, 'Locollabs AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });

  projektId = (await ok('create_project', { name: 'NVR-001 Fas 2' })).id as string;
  // Ett uppdrag är ett projekt MED avtal — och (g) mäter menyn på alla elva
  // sidorna, av vilka flera bara renderar när det finns ett avtal att läsa.
  // Samma rigg som `uppdragsytan-menyn.test.ts`. Dokumenten självt kräver inget
  // avtal: dokument hänger på PROJEKTET, inte på kontraktet.
  const avtalId = (await ok('skapa_uppdrag', {
    project_id: projektId, name: 'Leveranskontrakt NVR-001', signed_date: '2026-09-03',
  })).contract_id as string;
  await importeraOchGodkann(companyId, auth(), { contract_id: avtalId, kontraktstext: LEVERANSKONTRAKT_NVR001 });

  gallringProjekt = (await ok('create_project', { name: 'NVR-001 gallring' })).id as string;
  olastProjekt = (await ok('create_project', { name: 'ILT utan förteckning' })).id as string;
  tomtProjekt = (await ok('create_project', { name: 'ILT tom mapp' })).id as string;

  const tok = await api.post(`${co()}/agent-tokens`).set(auth()).send({ name: 'Cowork' });
  expect(tok.status, JSON.stringify(tok.body)).toBe(201);
  agentToken = tok.body.token;

  ua = supertest.agent(app);
  const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
  expect([302, 303]).toContain(login.status);

  grannen = await registerUser('dokumenten-granne');
  grannbolag = await createCompany(grannen.token, 'Grannbolaget AB');
  const gp = await api.post(`${co(grannbolag)}/actions/create_project`)
    .set({ Authorization: `Bearer ${grannen.token}` }).send({ name: 'Grannens uppdrag' });
  expect(gp.status, JSON.stringify(gp.body)).toBe(200);
  grannprojekt = (gp.body.result as { id: string }).id;
});

// ---------------------------------------------------------------------------
// (a) Familjeregeln — rena funktioner, ingen databas (KRAV-5)
// ---------------------------------------------------------------------------

describe('(a) familjeregeln', () => {
  it('version, datum, status, kopia och löpnummer faller — som EGNA led', () => {
    const nyckel = familjenyckel(KONTRAKT_V3);
    expect(nyckel).toBe('leveranskontrakt nvr 001');
    // Tre versioner av samma handling → samma nyckel.
    expect(familjenyckel(KONTRAKT_V1)).toBe(nyckel);
    expect(familjenyckel(KONTRAKT_V2)).toBe(nyckel);
    // Kopian och löpnummerdubbletten hör till samma familj som originalet.
    expect(familjenyckel('Kopia av Rapport.pdf')).toBe(familjenyckel('Rapport.pdf'));
    expect(familjenyckel('Copy of Rapport.pdf')).toBe(familjenyckel('Rapport.pdf'));
    expect(familjenyckel('Rapport (1).pdf')).toBe(familjenyckel('Rapport.pdf'));
    // Statusleden och de andra versionsformerna också.
    expect(familjenyckel('Rapport utkast.pdf')).toBe(familjenyckel('Rapport FINAL.pdf'));
    expect(familjenyckel('Rapport rev.2.pdf')).toBe(familjenyckel('Rapport version 3.pdf'));
    expect(familjenyckel('Rapport v2 20260907.pdf')).toBe(familjenyckel('Rapport v3 2026-09-07.pdf'));
  });

  it('ALLT annat hör till namnet — ett ord till är en annan handling', () => {
    // Storyns egna två filnamn: samma version, samma datum, ett ord till.
    expect(familjenyckel(KONTRAKT_IMPORTFORM)).not.toBe(familjenyckel(KONTRAKT_V3));
    expect(familjenyckel(KONTRAKT_IMPORTFORM)).toBe('leveranskontrakt nvr 001 importform 2026 09 07');
    // Ett versionsled MITT i ett ord är inte ett versionsled.
    expect(familjenyckel('Arkivering.pdf')).not.toBe(familjenyckel('Arkiering.pdf'));
    expect(familjenyckel('Slutlig.pdf')).not.toBe(familjenyckel('Slutligt bokslut.pdf'));
    // Och ett namn som BARA är ett versionsled tappar inte sin identitet.
    expect(familjenyckel('v2.pdf')).not.toBe('');
  });

  it('senaste = högst version, sedan störst datum, sedan namnet', () => {
    const g = grupperaDokument([
      rad(KONTRAKT_V1, { andrad: '2026-09-01T10:00:00Z' }),
      rad(KONTRAKT_V3, { andrad: '2026-09-07T10:00:00Z' }),
      rad(KONTRAKT_V2, { andrad: '2026-09-03T10:00:00Z' }),
    ]);
    expect(g.mappar).toHaveLength(1);
    const familjer = g.mappar[0]!.familjer;
    expect(familjer).toHaveLength(1);
    expect(familjer[0]!.senaste.namn).toBe(KONTRAKT_V3);
    expect(familjer[0]!.tidigare.map((r) => r.namn)).toEqual([KONTRAKT_V2, KONTRAKT_V1]);

    // Samma datum → högsta versionsnumret vinner.
    const lika = grupperaDokument([
      rad('Rapport v2.pdf', { andrad: '2026-09-07T10:00:00Z' }),
      rad('Rapport v7.pdf', { andrad: '2026-09-07T10:00:00Z' }),
    ]);
    expect(lika.mappar[0]!.familjer[0]!.senaste.namn).toBe('Rapport v7.pdf');

    // Versionen går före datumet: v2 utan datum är senast, v1 med datum under.
    const utan = grupperaDokument([
      rad('Protokoll v2.pdf'),
      rad('Protokoll v1.pdf', { andrad: '2026-08-10T09:00:00Z' }),
    ]);
    expect(utan.mappar[0]!.familjer[0]!.senaste.namn).toBe('Protokoll v2.pdf');
    expect(utan.mappar[0]!.familjer[0]!.tidigare.map((r) => r.namn)).toEqual(['Protokoll v1.pdf']);
  });

  it('samma namn i två mappar är två familjer — mappen hör till identiteten', () => {
    const g = grupperaDokument([
      rad('Protokoll.pdf', { sokvag: 'Fas 1', andrad: '2026-07-01T09:00:00Z' }),
      rad('Protokoll.pdf', { sokvag: 'Fas 2', andrad: '2026-09-01T09:00:00Z' }),
    ]);
    expect(g.mappar.map((m) => m.sokvag)).toEqual(['Fas 1', 'Fas 2']);
    for (const m of g.mappar) expect(m.familjer).toHaveLength(1);
  });

  it('mapparna står i sv-ordning med roten först, familjerna nyast först', () => {
    const g = grupperaDokument([
      rad('Ö.pdf', { sokvag: 'Övrigt' }),
      rad('A.pdf', { sokvag: 'Analys' }),
      rad('R1.pdf', { andrad: '2026-01-01T09:00:00Z' }),
      rad('R2.pdf', { andrad: '2026-06-01T09:00:00Z' }),
      rad('V.pdf', { kalla: 'valv', sokvag: 'valvet' }),
    ]);
    expect(g.mappar.map((m) => m.sokvag)).toEqual(['', 'Analys', 'Övrigt']);
    // Roten: nyast först.
    expect(g.mappar[0]!.familjer.map((f) => f.senaste.namn)).toEqual(['R2.pdf', 'R1.pdf']);
    // Valvet ligger utanför mappindelningen, i sin egen lista.
    expect(g.valv.map((f) => f.senaste.namn)).toEqual(['V.pdf']);
  });
});

// ---------------------------------------------------------------------------
// (b) Push → läs: raderna, grupperingen och ordningen (KRAV-2/KRAV-3/KRAV-4)
// ---------------------------------------------------------------------------

describe('(b) push och läsning genom registret', () => {
  it('åtgärderna står i registret: write utan kravManniska, och en read', () => {
    const skriv = ACTIONS.find((a) => a.name === 'skriv_dokumentforteckning');
    expect(skriv, 'skriv_dokumentforteckning saknas i registret').toBeTruthy();
    expect(skriv!.sensitivity).toBe('write');
    // Källsystemets fakta, inte ett omdöme — samma skäl som `kor_uppdragssvep`.
    expect(skriv!.kravManniska).toBeUndefined();
    const las_ = ACTIONS.find((a) => a.name === 'las_dokumentforteckning');
    expect(las_, 'las_dokumentforteckning saknas i registret').toBeTruthy();
    expect(las_!.sensitivity).toBe('read');
  });

  it('agenten får pusha — förteckningen är källsystemets fakta', async () => {
    const res = await act('skriv_dokumentforteckning', push(projektId), agent());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const kvitto = res.body.result as Record<string, unknown>;
    expect(kvitto.project_id).toBe(projektId);
    expect(kvitto.antal).toBe(FORTECKNINGEN.length);
    expect(kvitto.borttagna).toBe(0);
    expect(typeof kvitto.last_nar).toBe('string');
  });

  it('läsningen ger roten, talet, mapparna och familjerna i storyns ordning', async () => {
    const f = await las(projektId);
    expect(f.rot).toEqual({ namn: 'NVR-001 Fas 2', lank: ROTLANK });
    expect(f.antal).toBe(FORTECKNINGEN.length);
    expect(typeof f.last_nar).toBe('string');

    // Mapparna: roten först, sedan sv-bokstavsordning.
    expect(f.mappar.map((m) => m.sokvag)).toEqual(['', 'Analys', 'Fas 2/Protokoll']);

    // Roten: kontraktsfamiljen (nyast) före importformsfamiljen.
    const roten = f.mappar[0]!.familjer;
    expect(roten).toHaveLength(2);
    expect(roten[0]!.nyckel).toBe('leveranskontrakt nvr 001');
    expect(roten[0]!.senaste.namn).toBe(KONTRAKT_V3);
    expect(roten[0]!.tidigare.map((r) => r.namn)).toEqual([KONTRAKT_V2, KONTRAKT_V1]);
    expect(roten[1]!.nyckel).toBe('leveranskontrakt nvr 001 importform 2026 09 07');
    expect(roten[1]!.tidigare).toEqual([]);

    // Protokollet: högsta versionen är senast, också när den saknar datum.
    const protokoll = f.mappar[2]!.familjer;
    expect(protokoll).toHaveLength(1);
    expect(protokoll[0]!.senaste.namn).toBe('Protokoll v2.pdf');
    expect(protokoll[0]!.tidigare.map((r) => r.namn)).toEqual(['Protokoll v1.pdf']);

    // Valvet: eget avsnitt, aldrig inblandat i Drives mappar.
    expect(f.valv.map((v) => v.senaste.namn)).toEqual(['Mötesanalys 2026-08-20.docx']);
    expect(f.mappar.some((m) => m.sokvag === 'nvr-001')).toBe(false);
  });

  it('schemat är strikt, och länken måste vara https', async () => {
    for (const kropp of [
      // Okänt fält.
      { ...push(olastProjekt), extra: true },
      // Roten saknas — utan den vet sidan inte var mappen ligger.
      { project_id: olastProjekt, dokument: [] },
      // Okänd källa: uppräkningen är sluten i schemat OCH i 0076:s CHECK.
      push(olastProjekt, [{ ...dok('x1', 'X.pdf'), kalla: 'mejl' } as unknown as Push]),
    ]) {
      const res = await act('skriv_dokumentforteckning', kropp as Record<string, unknown>);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error).toBe('validation_error');
    }

    // En `javascript:`-adress hade gjort förteckningen till en angreppsyta.
    const lank = await act('skriv_dokumentforteckning',
      push(olastProjekt, [{ ...dok('x2', 'X.pdf'), lank: 'javascript:alert(1)' }]));
    expect(lank.status, JSON.stringify(lank.body)).toBe(400);
    expect(lank.body.error).toBe('invalid_link_url');

    // Samma dokument två gånger i EN push räknar fel om sig självt.
    const dubbel = await act('skriv_dokumentforteckning',
      push(olastProjekt, [dok('x3', 'X.pdf'), dok('x3', 'X (1).pdf')]));
    expect(dubbel.status, JSON.stringify(dubbel.body)).toBe(400);
    expect(dubbel.body.error).toBe('dubblerat_dokument');

    // Inget av försöken skrev något: uppdraget är fortfarande oläst.
    expect(await rader(olastProjekt)).toEqual([]);
    const f = await las(olastProjekt);
    expect(f.rot).toBeNull();
    expect(f.last_nar).toBeNull();
    expect(f.antal).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// (c) Andra pushen utan en rad → raden är borta (KRAV-3)
// ---------------------------------------------------------------------------

describe('(c) förteckningen ersätts, den växer inte', () => {
  it('en rad som inte kom i andra pushen faller ur — det är så "inte raderad" hålls sann', async () => {
    const forst = await ok('skriv_dokumentforteckning', push(gallringProjekt, [
      dok('g1', 'Underlag A.pdf', { andrad: '2026-09-01T09:00:00Z' }),
      dok('g2', 'Underlag B.pdf', { andrad: '2026-09-02T09:00:00Z' }),
    ]));
    expect(forst.antal).toBe(2);
    expect(forst.borttagna).toBe(0);

    // B låg i papperskorgen när Hermes läste igen.
    const sedan = await ok('skriv_dokumentforteckning', push(gallringProjekt, [
      dok('g1', 'Underlag A.pdf', { andrad: '2026-09-01T09:00:00Z' }),
    ]));
    expect(sedan.antal).toBe(1);
    expect(sedan.borttagna).toBe(1);

    expect((await rader(gallringProjekt)).map((r) => r.namn)).toEqual(['Underlag A.pdf']);
    const f = await las(gallringProjekt);
    expect(f.antal).toBe(1);
    expect(JSON.stringify(f)).not.toContain('Underlag B.pdf');
  });

  it('en tom push tömmer förteckningen — och roten står kvar som "läst, men tom"', async () => {
    const svar = await ok('skriv_dokumentforteckning', push(tomtProjekt, []));
    expect(svar.antal).toBe(0);
    expect(svar.borttagna).toBe(0);

    const f = await las(tomtProjekt);
    expect(f.antal).toBe(0);
    expect(f.mappar).toEqual([]);
    expect(f.valv).toEqual([]);
    // Skillnaden mot ett oläst uppdrag: roten och lästidpunkten FINNS.
    expect(f.rot).toEqual({ namn: 'NVR-001 Fas 2', lank: ROTLANK });
    expect(typeof f.last_nar).toBe('string');
  });
});

// ---------------------------------------------------------------------------
// (d) Samma push två gånger → samma svar och borttagna: 0 (KRAV-3)
// ---------------------------------------------------------------------------

describe('(d) idempotens', () => {
  it('samma push igen ger samma rader, samma gruppering och borttagna: 0', async () => {
    const fore = await las(projektId);
    const kvitto = await ok('skriv_dokumentforteckning', push(projektId));
    expect(kvitto.antal).toBe(FORTECKNINGEN.length);
    expect(kvitto.borttagna).toBe(0);

    const efter = await las(projektId);
    // `last_nar` ÄR läsningens tidpunkt och får ändras — allt annat är identiskt.
    expect({ ...efter, last_nar: null }).toEqual({ ...fore, last_nar: null });
    expect(Date.parse(efter.last_nar!)).toBeGreaterThanOrEqual(Date.parse(fore.last_nar!));
  });
});

// ---------------------------------------------------------------------------
// (e) Tenantgränsen: okänt eller annat bolags projekt (KRAV-3)
// ---------------------------------------------------------------------------

describe('(e) ett annat bolags projekt finns inte', () => {
  it('grannens projekt och ett okänt id ger 404 — och ingenting skrivs', async () => {
    const okand = '00000000-0000-4000-8000-000000000000';
    for (const projectId of [grannprojekt, okand]) {
      const skriv = await act('skriv_dokumentforteckning', push(projectId));
      expect(skriv.status, JSON.stringify(skriv.body)).toBe(404);
      expect(skriv.body.error).toBe('not_found');
      const las_ = await act('las_dokumentforteckning', { project_id: projectId });
      expect(las_.status, JSON.stringify(las_.body)).toBe(404);
      expect(las_.body.error).toBe('not_found');
    }
    expect(await rader(grannprojekt)).toEqual([]);

    // Och åt andra hållet: grannen kan inte skriva i VÅRT projekt via sitt bolag.
    const grannauth = { Authorization: `Bearer ${grannen.token}` };
    const res = await act('skriv_dokumentforteckning', push(projektId), grannauth, grannbolag);
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error).toBe('not_found');
    // Vår förteckning är oförändrad.
    expect((await las(projektId)).antal).toBe(FORTECKNINGEN.length);
  });

  it('vyn svarar 404 på ett annat bolags uppdrag', async () => {
    const grannUa = supertest.agent(app);
    const login = await grannUa.post('/app/login').type('form')
      .send({ email: grannen.email, password: PASSWORD });
    expect([302, 303]).toContain(login.status);

    expect((await grannUa.get(dokumentvag(projektId, grannbolag))).status).toBe(404);
    // Grannen når sitt EGET uppdrag, och ser ingenting av vårt.
    const egen = await grannUa.get(dokumentvag(grannprojekt, grannbolag));
    expect(egen.status).toBe(200);
    expect(egen.text).not.toContain(KONTRAKT_V3);
  });
});

// ---------------------------------------------------------------------------
// (f) Sidan (KRAV-6/KRAV-7/KRAV-8)
// ---------------------------------------------------------------------------

describe('(f) sidan Dokumenten', () => {
  it('undermenyn bär Dokumenten SIST med aria-current på exakt en post', async () => {
    const nav = meny(await sida(dokumentvag(projektId)));
    const vagar = [...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
    expect(vagar).toHaveLength(11);
    expect(vagar[vagar.length - 1]).toBe(dokumentvag(projektId));
    expect(vagar[vagar.length - 2]).toBe(`/app/c/${companyId}/projects/${projektId}/kontraktet`);
    expect((nav.match(/aria-current="page"/g) ?? [])).toHaveLength(1);
    expect(nav).toContain(`href="${dokumentvag(projektId)}" aria-current="page">Dokumenten</a>`);
  });

  it('talet, Drive-länken och .farskhet-raden står överst', async () => {
    const html = innehall(await sida(dokumentvag(projektId)));
    // Åtta dokument i fyra mappar: tre mappar i Drive plus valvet, som är en
    // plats på sidan — talet ska stämma med rubrikerna man kan räkna.
    expect(html).toContain('8 dokument i 4 mappar');
    expect(html).toContain(`href="${ROTLANK}" target="_blank" rel="noopener">Öppna mappen i Drive</a>`);
    expect(html).toContain('class="farskhet"');
    expect(html).toContain('läst ur Drive');
  });

  it('varje mapp är en h2 med sin väg, roten heter "Mappens rot"', async () => {
    const html = innehall(await sida(dokumentvag(projektId)));
    for (const rubrik of ['Mappens rot', 'Analys', 'Fas 2/Protokoll', 'I valvet']) {
      expect(html, `rubriken ${rubrik} saknas`).toContain(`>${rubrik}</h2>`);
    }
    // Mapparnas ordning i sidan är tjänstens: roten, Analys, Fas 2 — valvet sist.
    expect(html.indexOf('>Mappens rot</h2>')).toBeLessThan(html.indexOf('>Analys</h2>'));
    expect(html.indexOf('>Analys</h2>')).toBeLessThan(html.indexOf('>Fas 2/Protokoll</h2>'));
    expect(html.indexOf('>Fas 2/Protokoll</h2>')).toBeLessThan(html.indexOf('>I valvet</h2>'));
  });

  it('senaste versionen är raden, tidigare versioner ligger i ett <details>', async () => {
    const html = innehall(await sida(dokumentvag(projektId)));
    // Senaste versionen står som länk med rel="noopener" — och den står FÖRE vecket.
    const senaste = html.indexOf(KONTRAKT_V3);
    const veck = html.indexOf('<details');
    const tidigare = html.indexOf(KONTRAKT_V2);
    expect(senaste).toBeGreaterThan(-1);
    expect(veck).toBeGreaterThan(senaste);
    expect(tidigare).toBeGreaterThan(veck);
    expect(html).toContain('<summary class="muted"');
    expect(html).toContain('2 tidigare versioner');
    // Familjen utan historia får inget veck: importformsraden står ensam.
    expect(html).toContain(KONTRAKT_IMPORTFORM);
    expect((html.match(/<details/g) ?? []).length).toBe(2);
    expect(html).toContain('1 tidigare version<');
  });

  it('varje länk bär target="_blank" rel="noopener", och sidan är JS-fri', async () => {
    const html = innehall(await sida(dokumentvag(projektId)));
    // Varje extern handling öppnas i sitt källsystem — ingen utan noopener.
    const externa = [...html.matchAll(/<a [^>]*href="https:[^"]+"[^>]*>/g)].map((m) => m[0]);
    expect(externa.length).toBeGreaterThanOrEqual(9);
    for (const a of externa) {
      expect(a, a).toContain('target="_blank"');
      expect(a, a).toContain('rel="noopener"');
    }
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onclick');
    // Ingen ny CSS-klass: ytan bär husets egna namn (designparitet.py räknar dem).
    expect(html).toContain('<div class="log">');
    expect(html).toContain('<div class="log-when">');
    expect(html).toContain('<div class="log-what">');
  });

  it('tomheten har två olika texter — "inte läst" är inte samma sak som "tom"', async () => {
    const olast = innehall(await sida(dokumentvag(olastProjekt)));
    expect(olast).toContain('Förteckningen har inte lästs än — Hermes läser projektets mappar varje timme.');
    expect(olast).not.toContain('Mappen är tom i Drive.');
    // Utan läsning finns ingen lästidpunkt att datera, och då står ingen rad.
    expect(olast).not.toContain('class="farskhet"');
    expect(olast).toContain('Inte läst än');

    const tomt = innehall(await sida(dokumentvag(tomtProjekt)));
    expect(tomt).toContain('Mappen är tom i Drive.');
    expect(tomt).not.toContain('Förteckningen har inte lästs än');
    // En läst men tom mapp daterar sitt svar: tomheten är ett MÄTVÄRDE här.
    expect(tomt).toContain('class="farskhet"');
    expect(tomt).toContain('läst ur Drive');
    expect(tomt).toContain(`href="${ROTLANK}"`);
  });

  it('agentens läsväg öppnar sidan, som på uppdragsytans övriga sidor', async () => {
    const res = await api.get(dokumentvag(projektId)).set(agent());
    expect(res.status, res.text.slice(0, 300)).toBe(200);
    expect(res.text).toContain('<nav class="subnav"');
    expect(res.text).toContain(KONTRAKT_V3);
  });
});

// ---------------------------------------------------------------------------
// (g) Menyn: elva poster på VARJE uppdragssida (KRAV-6)
// ---------------------------------------------------------------------------

const UPPDRAGSSIDOR: string[] = [
  '', 'laget', 'avtal', 'bedomning', 'signaler', 'planen', 'leveranserna',
  'pengarna', 'rapporterna', 'kontraktet', 'dokumenten',
];

describe('(g) undermenyn på varje uppdragssida', () => {
  it.each(UPPDRAGSSIDOR)('sidan "%s" bär elva poster med Dokumenten sist', async (slug) => {
    const vag = `/app/c/${companyId}/projects/${projektId}${slug === '' ? '' : `/${slug}`}`;
    const nav = meny(await sida(vag));
    const vagar = [...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
    expect(vagar).toHaveLength(11);
    expect(vagar[vagar.length - 1]).toBe(dokumentvag(projektId));
    expect(nav).toContain('>Dokumenten</a>');
    expect((nav.match(/aria-current="page"/g) ?? [])).toHaveLength(1);
    expect(nav).toContain(`href="${vag}" aria-current="page"`);
  });
});

// ---------------------------------------------------------------------------
// NYC — nyckelns form (Story 9.1, kriterium 1)
//
// Ett datumled är handlingens datum och skiljer familjer. Det faller bara när
// det står omedelbart efter ett versionsled, för då är det versionens datum.
// Inget annat steg — ändelsen, löpnumret, versionsledets eget nummer — får ta
// ett datum. Och "omedelbart efter" prövas på namnet som det står, aldrig på
// en sträng där en annan borttagning redan gett datumet en ny granne (NYC e).
// ---------------------------------------------------------------------------

describe('NYC nyckelns form', () => {
  it('NYC a datumet stannar i nyckeln, utom direkt efter ett versionsled', () => {
    expect(familjenyckel('Protokoll-2026-09-03.pdf')).toBe('protokoll 2026 09 03');
    expect(familjenyckel(KONTRAKT_IMPORTFORM)).toBe('leveranskontrakt nvr 001 importform 2026 09 07');
    expect(familjenyckel(KONTRAKT_V3)).toBe('leveranskontrakt nvr 001');
    expect(familjenyckel('Kopia av Rapport utkast (2).pdf')).toBe('rapport');
    expect(familjenyckel('Rapport rev 2.pdf')).toBe('rapport');
  });

  it('NYC b datumledet direkt efter versionsledet faller, i varje form', () => {
    for (const namn of [
      'Rapport v2 2026-09-07.pdf',
      'Rapport_v2_20260907.pdf',
      'Rapport-rev 2-2026-09-07.pdf',
      'Rapport version 3 2026-09-07.pdf',
      'Rapport v2 (2026-09-07).pdf',
    ]) {
      expect(familjenyckel(namn), namn).toBe('rapport');
    }
    // Något mellan versionsledet och datumet, eller datumet före: datumet stannar.
    expect(familjenyckel('Rapport v2 utkast 2026-09-07.pdf')).toBe('rapport 2026 09 07');
    expect(familjenyckel('Rapport 2026-09-07 v2.pdf')).toBe('rapport 2026 09 07');
  });

  it('NYC c datumskyddet: ändelsen och löpnumret tar aldrig ett datum', () => {
    expect(familjenyckel('Rapport (20260907).pdf')).toBe('rapport 20260907');
    expect(familjenyckel('Rapport ( 20260907 ).pdf')).toBe('rapport 20260907');
    expect(familjenyckel('Protokoll.20260903')).toBe('protokoll 20260903');
    expect(familjenyckel('Rapport (20260915).pdf')).not.toBe(familjenyckel('Rapport (20260907).pdf'));
    // Vakten: skyddet tar inte mer än det ska.
    expect(familjenyckel('Rapport (1).pdf')).toBe('rapport');
    expect(familjenyckel('Rapport v2 (20260907).pdf')).toBe('rapport');
    expect(familjenyckel('Rapport.docx')).toBe('rapport');
  });

  it('NYC d datumskyddet: versionsledets nummer är aldrig ett datum', () => {
    expect(familjenyckel('Rapport rev 2026-09-07.pdf')).toBe('rapport rev 2026 09 07');
    expect(familjenyckel('Rapport v20260907.pdf')).toBe('rapport v20260907');
    expect(familjenyckel('Rapport version 20260907.pdf')).toBe('rapport version 20260907');
    expect(familjenyckel('Protokoll rev 2026-09-03.pdf'))
      .not.toBe(familjenyckel('Protokoll rev 2025-09-03.pdf'));
    // Vakten: ett versionsled med nummer faller som förut, med eller utan datum efter.
    expect(familjenyckel('Rapport rev 2 2026-09-07.pdf')).toBe('rapport');
    expect(familjenyckel('Rapport v12.pdf')).toBe('rapport');
  });

  it('NYC e "omedelbart efter" prövas på namnet som det står — ingen borttagning ställer ett datum intill ett versionsled', () => {
    // Granskarens namn: « v2 2026-09-03» faller, men 2026-09-17 stod aldrig
    // direkt efter ett versionsled och stannar.
    expect(familjenyckel('Rapport v1 v2 2026-09-03 2026-09-17.pdf')).toBe('rapport 2026 09 17');
    expect(familjenyckel('Rapport v1 v2 2026-09-03 2026-09-17.pdf'))
      .not.toBe(familjenyckel('Rapport v1 v2 2026-09-03 2026-09-24.pdf'));

    // Klassen, i varje versionsform, avgränsare och datumform: två versionsled
    // och två datum, där bara det första datumet står direkt efter ett.
    const versionspar = [
      ['v1', 'v2'], ['rev 1', 'rev 2'], ['version 1', 'version 2'], ['ver.1', 'ver.2'], ['rev 1', 'v2'],
    ] as const;
    const datumpar = [['2026-09-03', '2026-09-17'], ['20260903', '20260917']] as const;
    for (const d of [' ', '-', '_', '.']) {
      for (const [v1, v2] of versionspar) {
        for (const [d1, d2] of datumpar) {
          const kedja = `Rapport${d}${v1}${d}${v2}${d}${d1}${d}${d2}.pdf`;
          expect(familjenyckel(kedja), kedja).toBe(`rapport ${d2.replace(/-/g, ' ')}`);
          // Negativ kontroll: strängen en kaskad hade prövat i andra varvet —
          // den första enheten borta — tappar datumet. Fallet skiljer alltså
          // ett svep på namnet från en omprövning efter en borttagning.
          const hopdragen = `Rapport${d}${v1}${d}${d2}.pdf`;
          expect(familjenyckel(hopdragen), hopdragen).toBe('rapport');
        }
      }
    }

    // Tre i kedjan: bara det första datumet faller.
    expect(familjenyckel('Rapport v1 v2 v3 2026-09-03 2026-09-10 2026-09-17.pdf'))
      .toBe('rapport 2026 09 10 2026 09 17');
    // Kedjan först i namnet, och inne i en parentes.
    expect(familjenyckel('v1 v2 2026-09-03 2026-09-17.pdf')).toBe('2026 09 17');
    expect(familjenyckel('Rapport v1 (v2 2026-09-03) 2026-09-17.pdf')).toBe('rapport 2026 09 17');
    // Ett löpnummer eller statusord som faller emellan ställer inte heller
    // datumet intill versionsledet.
    for (const mellan of ['(1)', 'utkast', 'fryst (2)', 'utkast-fryst']) {
      expect(familjenyckel(`Rapport v2 ${mellan} 2026-09-07.pdf`), mellan).toBe('rapport 2026 09 07');
    }
    // Vakten: enheter som var för sig står direkt efter sitt versionsled
    // faller alla, i samma svep.
    expect(familjenyckel('Rapport v1 2026-09-03 v2 2026-09-17.pdf')).toBe('rapport');
    expect(familjenyckel('Rapport-v1-20260903-v2-20260917.pdf')).toBe('rapport');
  });
});

// ---------------------------------------------------------------------------
// FAM — familjeregelns åtta fall (Story 9.1, kriterium 2), på rader med källa
// och mappväg, genom samma `grupperaDokument` som läsvägen
// ---------------------------------------------------------------------------

/** Familjerna i roten, eller i den enda mappen. */
const rotfamiljer = (g: ReturnType<typeof grupperaDokument>) => {
  expect(g.mappar).toHaveLength(1);
  return g.mappar[0]!.familjer;
};

describe('FAM familjeregelns åtta fall', () => {
  it('FAM 1 v1, v2 och v3 blir en familj med v3 senast, också när v1 är senare ändrad', () => {
    const familjer = rotfamiljer(grupperaDokument([
      rad(KONTRAKT_V1, { andrad: '2026-09-20T10:00:00Z' }),
      rad(KONTRAKT_V2, { andrad: '2026-09-03T10:00:00Z' }),
      rad(KONTRAKT_V3, { andrad: '2026-09-07T10:00:00Z' }),
    ]));
    expect(familjer).toHaveLength(1);
    expect(familjer[0]!.senaste.namn).toBe(KONTRAKT_V3);
    expect(familjer[0]!.tidigare.map((r) => r.namn)).toEqual([KONTRAKT_V2, KONTRAKT_V1]);
  });

  it('FAM 2 samma namn i två mappar blir två familjer', () => {
    const g = grupperaDokument([
      rad('Protokoll.pdf', { sokvag: 'Fas 1' }),
      rad('Protokoll.pdf', { sokvag: 'Fas 2' }),
    ]);
    expect(g.mappar.map((m) => m.sokvag)).toEqual(['Fas 1', 'Fas 2']);
    for (const m of g.mappar) expect(m.familjer).toHaveLength(1);
  });

  it('FAM 3 -v3-importform- hålls skild från -v3-', () => {
    const familjer = rotfamiljer(grupperaDokument([rad(KONTRAKT_V3), rad(KONTRAKT_IMPORTFORM)]));
    expect(familjer).toHaveLength(2);
    expect(familjer[0]!.nyckel).not.toBe(familjer[1]!.nyckel);
  });

  it('FAM 4 "Kopia av X" och "X (1)" hör till familjen X', () => {
    const familjer = rotfamiljer(grupperaDokument([
      rad('Rapport.pdf'), rad('Kopia av Rapport.pdf'), rad('Rapport (1).pdf'),
    ]));
    expect(familjer).toHaveLength(1);
    // Tre rader: den senaste och två tidigare.
    expect(familjer[0]!.tidigare).toHaveLength(2);
  });

  it('FAM 5 Protokoll-2026-09-03 och Protokoll-2026-09-17 blir två familjer', () => {
    const familjer = rotfamiljer(grupperaDokument([
      rad('Protokoll-2026-09-03.pdf'), rad('Protokoll-2026-09-17.pdf'),
    ]));
    expect(familjer).toHaveLength(2);
  });

  it('FAM 6 …-v1-2026-09-03 och …-v3-2026-09-07 blir en familj med v3 senast', () => {
    const familjer = rotfamiljer(grupperaDokument([
      rad('Leveranskontrakt-ILT-v1-2026-09-03.pdf'), rad('Leveranskontrakt-ILT-v3-2026-09-07.pdf'),
    ]));
    expect(familjer).toHaveLength(1);
    expect(familjer[0]!.senaste.namn).toBe('Leveranskontrakt-ILT-v3-2026-09-07.pdf');
  });

  it('FAM 7 Protokoll-2026-09-03-v1 och Protokoll-2026-09-17-v1 blir två familjer', () => {
    const familjer = rotfamiljer(grupperaDokument([
      rad('Protokoll-2026-09-03-v1.pdf'), rad('Protokoll-2026-09-17-v1.pdf'),
    ]));
    expect(familjer).toHaveLength(2);
  });

  it('FAM 8 Protokoll-2026-09-03-v1 och -v2 blir en familj med v2 senast', () => {
    const familjer = rotfamiljer(grupperaDokument([
      rad('Protokoll-2026-09-03-v1.pdf', { andrad: '2026-09-20T10:00:00Z' }),
      rad('Protokoll-2026-09-03-v2.pdf', { andrad: '2026-09-10T10:00:00Z' }),
    ]));
    expect(familjer).toHaveLength(1);
    expect(familjer[0]!.senaste.namn).toBe('Protokoll-2026-09-03-v2.pdf');
    expect(familjer[0]!.tidigare.map((r) => r.namn)).toEqual(['Protokoll-2026-09-03-v1.pdf']);
  });
});

// ---------------------------------------------------------------------------
// ORD — ordningen inom en familj (Story 9.1, kriterium 3): högst
// versionsnummer, sedan störst ändringsdatum (saknat sist), sedan namnet
// ---------------------------------------------------------------------------

describe('ORD ordningen inom en familj', () => {
  /** Familjens rader i sidans ordning: den senaste, sedan de tidigare. */
  const familjensOrdning = (rader: Dokumentrad[]): string[] => {
    const familjer = rotfamiljer(grupperaDokument(rader));
    expect(familjer).toHaveLength(1);
    return [familjer[0]!.senaste, ...familjer[0]!.tidigare].map((r) => r.namn);
  };

  it('ORD a samma version: störst datum först, raden utan datum sist', () => {
    expect(familjensOrdning([
      rad('Rapport v2.pdf', { andrad: '2026-09-01T09:00:00Z' }),
      rad('Kopia av Rapport v2.pdf', { andrad: '2026-09-05T09:00:00Z' }),
      rad('Rapport v2 (1).pdf'),
    ])).toEqual(['Kopia av Rapport v2.pdf', 'Rapport v2.pdf', 'Rapport v2 (1).pdf']);
  });

  it('ORD b utan versionsled: störst datum först, raden utan datum sist', () => {
    expect(familjensOrdning([
      rad('Rapport.pdf'),
      rad('Rapport (1).pdf', { andrad: '2026-09-02T09:00:00Z' }),
      rad('Kopia av Rapport.pdf', { andrad: '2026-09-05T09:00:00Z' }),
    ])).toEqual(['Kopia av Rapport.pdf', 'Rapport (1).pdf', 'Rapport.pdf']);
  });

  it('ORD c samma version och samma datum: namnet i sv-ordning, inte inmatningens', () => {
    expect(familjensOrdning([
      rad('Rapport v2.pdf', { andrad: '2026-09-05T09:00:00Z' }),
      rad('Kopia av Rapport v2.pdf', { andrad: '2026-09-05T09:00:00Z' }),
    ])).toEqual(['Kopia av Rapport v2.pdf', 'Rapport v2.pdf']);
  });

  it('ORD d ett versionsled går före en senare ändrad rad utan versionsled', () => {
    expect(familjensOrdning([
      rad('Rapport.pdf', { andrad: '2026-10-01T09:00:00Z' }),
      rad('Rapport v2.pdf', { andrad: '2026-09-01T09:00:00Z' }),
    ])[0]).toBe('Rapport v2.pdf');
  });

  it('ORD e v2 utan datum är senast, v1 med datum står under den', () => {
    expect(familjensOrdning([
      rad('Protokoll v2.pdf'),
      rad('Protokoll v1.pdf', { andrad: '2026-08-10T09:00:00Z' }),
    ])).toEqual(['Protokoll v2.pdf', 'Protokoll v1.pdf']);
  });

  it('ORD f ett datum är aldrig ett versionsnummer', () => {
    expect(familjensOrdning([
      rad('Protokoll rev 2026-09-03 v2.pdf', { andrad: '2026-09-20T09:00:00Z' }),
      rad('Protokoll rev 2026-09-03 v3.pdf', { andrad: '2026-09-10T09:00:00Z' }),
    ])).toEqual(['Protokoll rev 2026-09-03 v3.pdf', 'Protokoll rev 2026-09-03 v2.pdf']);
  });
});

// ---------------------------------------------------------------------------
// YTA — ytan (Story 9.1, kriterium 3–6): sidan ritar tjänstens svar i dess
// ordning, läsvägen är en, och ingen läsning eller skrivning går ut på nätet
// ---------------------------------------------------------------------------

/** YTA a:s uppdrag, som YTA b läser igen. */
let ytaProjekt: string;

/**
 * Sant när varje position finns (≥ 0) och står strikt efter den förra — sidans
 * ordning är svarets. Ren, så att den negativa kontrollen kan pröva den.
 */
const strangtVaxande = (positioner: readonly number[]): boolean =>
  positioner.every((p, i) => p >= 0 && (i === 0 || p > positioner[i - 1]!));

describe('YTA ytan', () => {
  it('YTA a rundturen: en senare redigerad v1 står under v3, i svaret och på sidan', async () => {
    ytaProjekt = (await ok('create_project', { name: 'NVR-001 versionerna' })).id as string;
    const v1 = dok('y1', KONTRAKT_V1, { andrad: '2026-09-20T10:00:00Z' });
    const v2 = dok('y2', KONTRAKT_V2, { andrad: '2026-09-03T10:00:00Z' });
    const v3 = dok('y3', KONTRAKT_V3, { andrad: '2026-09-07T10:00:00Z' });
    const res = await act('skriv_dokumentforteckning', push(ytaProjekt, [v1, v2, v3]), agent());
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const f = await las(ytaProjekt);
    expect(f.mappar).toHaveLength(1);
    expect(f.mappar[0]!.familjer).toHaveLength(1);
    expect(f.mappar[0]!.familjer[0]!.senaste.namn).toBe(KONTRAKT_V3);

    const html = innehall(await sida(dokumentvag(ytaProjekt)));
    const plats = (d: Push): number => html.indexOf(`href="${d.lank}"`);
    const veck = html.indexOf('<details');
    expect(plats(v3)).toBeGreaterThan(-1);
    expect(veck).toBeGreaterThan(plats(v3));
    expect(plats(v2)).toBeGreaterThan(veck);
    expect(plats(v1)).toBeGreaterThan(plats(v2));
    expect(html).toContain('2 tidigare versioner');
    expect(html).toContain(`href="${v3.lank}" target="_blank" rel="noopener"`);
  }, 60_000);

  it('YTA b sidans ordning är svarets: mapparna, familjerna och valvet sist', async () => {
    let riggens: number[] = [];
    for (const projectId of [projektId, ytaProjekt]) {
      const f = await las(projectId);
      const html = innehall(await sida(dokumentvag(projectId)));
      // Svaret utplattat: varje mapps rubrik och dess familjers senaste
      // version, i svarets ordning, och valvet sist när det har rader.
      const markorer = [
        ...f.mappar.flatMap((m) => [
          `>${m.sokvag === '' ? 'Mappens rot' : m.sokvag}</h2>`,
          ...m.familjer.map((fam) => `href="${fam.senaste.lank}"`),
        ]),
        ...(f.valv.length === 0 ? [] : [
          '>I valvet</h2>',
          ...f.valv.map((fam) => `href="${fam.senaste.lank}"`),
        ]),
      ];
      const positioner = markorer.map((m) => html.indexOf(m));
      expect(strangtVaxande(positioner), `${JSON.stringify(markorer)} → ${JSON.stringify(positioner)}`)
        .toBe(true);
      if (projectId === projektId) {
        expect(markorer).toContain('>I valvet</h2>');
        riggens = positioner;
      }
    }
    // Negativ kontroll: hjälparen fäller riggens positioner i omvänd ordning
    // och en lista där en position saknas.
    expect(riggens.length).toBeGreaterThan(2);
    expect(strangtVaxande([...riggens].reverse())).toBe(false);
    expect(strangtVaxande([-1, ...riggens])).toBe(false);
  }, 60_000);

  it('YTA c en läsväg: åtgärderna står en gång var i manifestet, och agent och människa läser samma svar', async () => {
    const manifest = actionManifest();
    const lasning = manifest.filter((a) => a.name === 'las_dokumentforteckning');
    expect(lasning).toHaveLength(1);
    expect(lasning[0]!.sensitivity).toBe('read');
    expect(lasning[0]!.requires_approval).toBe(false);
    const skrivning = manifest.filter((a) => a.name === 'skriv_dokumentforteckning');
    expect(skrivning).toHaveLength(1);
    expect(skrivning[0]!.sensitivity).toBe('write');

    const somAgent = await act('las_dokumentforteckning', { project_id: projektId }, agent());
    expect(somAgent.status, JSON.stringify(somAgent.body)).toBe(200);
    expect(somAgent.body.result).toEqual(await las(projektId));
  });

  describe('YTA d inget nätanrop', () => {
    let spion: Mock;

    beforeEach(() => {
      spion = vi.fn(() => { throw new Error('ett nätanrop ur provet: appen öppnar aldrig Drive själv'); });
      vi.stubGlobal('fetch', spion);
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('YTA d spionen fångar ett planterat anrop (negativ kontroll)', () => {
      expect(() => globalThis.fetch('https://drive.google.com/')).toThrow();
      expect(spion).toHaveBeenCalledTimes(1);
    });

    it('YTA d sidan, läsningen och skrivningen går aldrig ut på nätet', async () => {
      // `sida` kräver själv 200.
      await sida(dokumentvag(projektId));
      const lasning = await act('las_dokumentforteckning', { project_id: projektId });
      expect(lasning.status, JSON.stringify(lasning.body)).toBe(200);
      const skrivning = await act('skriv_dokumentforteckning', push(projektId), agent());
      expect(skrivning.status, JSON.stringify(skrivning.body)).toBe(200);
      expect(spion).toHaveBeenCalledTimes(0);
    }, 60_000);
  });

  it('YTA e färskheten per källa: valvets avsnitt bär sin egen rad, panelen Drives', async () => {
    const html = innehall(await sida(dokumentvag(projektId)));
    const valv = html.indexOf('>I valvet</h2>');
    expect(valv).toBeGreaterThan(-1);
    const avsnitt = html.slice(valv, html.indexOf('</section>', valv));
    expect(avsnitt).toMatch(/<p class="farskhet">\s*<span>läst ur valvet [^<]+<\/span>/);
    const oversikt = html.indexOf('id="dok-oversikt"');
    expect(oversikt).toBeGreaterThan(-1);
    expect(html.slice(oversikt, html.indexOf('</section>', oversikt))).toContain('läst ur Drive');
    // Panelens rad och valvets — inga fler.
    expect(html.match(/class="farskhet"/g) ?? []).toHaveLength(2);

    // Utan valvrader finns ingen valvrad.
    for (const projectId of [gallringProjekt, tomtProjekt]) {
      expect(innehall(await sida(dokumentvag(projectId)))).not.toContain('läst ur valvet');
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// DOK — dokumentationen följer koden (Story 9.1, Task 4)
// ---------------------------------------------------------------------------

const BERATTELSEN = '9-1-senaste-versionen-ar-hogsta-versionen-och-familjerna-halls-isar-ratt';

/**
 * Sant när avsnittet beskriver regeln och inte den äldre ordningen. Varje följd
 * av blanktecken blir ett mellanslag först: MCP_ACTIONS bryter raderna vid
 * omkring 78 tecken, och en mening kan stå på två rader.
 */
const beskriverRegeln = (avsnitt: string): boolean => {
  const text = avsnitt.replace(/\s+/g, ' ');
  return text.includes('högst versionsnummer, sedan störst ändringsdatum, sedan namnet')
    && text.includes('omedelbart efter ett versionsled')
    && !text.includes('störst `andrad`, sedan högst versionsnummer');
};

/**
 * Sant när avsnittet säger att en rad utan `andrad` sorteras sist bara INOM
 * samma versionsnummer, och ingenstans utan den begränsningen: versionen går
 * före datumet, så en högre version utan datum är senaste versionen.
 */
const begransarDatumregeln = (avsnitt: string): boolean => {
  const text = avsnitt.replace(/\s+/g, ' ');
  return text.includes('sorteras raden SIST inom samma versionsnummer')
    && !/sorteras raden sist(?! inom samma versionsnummer)/i.test(text);
};

const BERATTELSEN_9_2 = '9-2-mottagaren-tar-emot-hela-forteckningen-och-visar-ett-saknat-manifest-arligt';

/**
 * Sant när avsnittet beskriver gränsen som det namngivna värdet och
 * manifestets orsak, och inte längre det gamla talet (Story 9.2). Samma
 * blankteckensnormalisering som `beskriverRegeln`.
 */
const beskriverGransen = (avsnitt: string): boolean => {
  const text = avsnitt.replace(/\s+/g, ' ');
  return text.includes('DOKUMENTGRANS')
    && text.includes(`${String(DOKUMENTGRANS)} rader`)
    && text.includes('orsak')
    && text.includes('manifest saknas — förteckningen räknas inte om')
    && !text.includes('högst 5 000 rader')
    && !text.includes('fler än 5 000 rader');
};

/** Avsnittet om dokumentförteckningen i MCP_ACTIONS, till nästa rubrik. */
async function forteckningsavsnittet(): Promise<string> {
  const doc = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
  const rader = doc.split('\n');
  const start = rader.findIndex((r) => r.startsWith('### Dokumentförteckningen'));
  expect(start).toBeGreaterThan(-1);
  const slut = rader.findIndex((r, i) => i > start && (r.startsWith('## ') || r.startsWith('### ')));
  return rader.slice(start, slut === -1 ? undefined : slut).join('\n');
}

describe('DOK dokumentationen', () => {
  it('DOK a MCP_ACTIONS beskriver familjeregeln och ordningen, och sessionsloggen bär berättelsen', async () => {
    const avsnitt = await forteckningsavsnittet();
    expect(beskriverRegeln(avsnitt)).toBe(true);

    // Negativ kontroll: den gamla meningen planterad fälls, och en radbrytning
    // mitt i den nya meningen godtas.
    expect(beskriverRegeln(`${avsnitt}\n- Nyast först: störst \`andrad\`, sedan högst versionsnummer.`)).toBe(false);
    const platt = avsnitt.replace(/\s+/g, ' ');
    const bruten = platt.replace(', sedan störst ändringsdatum', ',\n  sedan störst ändringsdatum');
    expect(bruten).not.toBe(platt);
    expect(beskriverRegeln(bruten)).toBe(true);

    const status = await readFile(new URL('../../docs/STATUS.md', import.meta.url), 'utf8');
    const logg = status.slice(status.indexOf('## Sessionslogg'));
    expect(logg.split('\n').some((r) => r.includes(BERATTELSEN))).toBe(true);
  });

  it('DOK b en rad utan andrad sorteras sist bara inom samma versionsnummer — kontraktet säger aldrig mer', async () => {
    const avsnitt = await forteckningsavsnittet();
    expect(begransarDatumregeln(avsnitt)).toBe(true);
    // Negativ kontroll: den gamla, obegränsade meningen fälls, också med en
    // radbrytning i den och i gemener; den begränsade godtas bruten.
    for (const gammal of [
      'Saknas den sorteras raden SIST, aldrig som om den var nyast;',
      'Saknas den sorteras raden\n    sist.',
    ]) {
      expect(begransarDatumregeln(`${avsnitt}\n  ${gammal}`), gammal).toBe(false);
    }
    expect(begransarDatumregeln(avsnitt.replace(/\s+/g, ' ')
      .replace('SIST inom samma', 'SIST\n    inom samma'))).toBe(true);
  });

  it('DOK c MCP_ACTIONS beskriver gränsen som DOKUMENTGRANS och orsaken, och sessionsloggen bär berättelsen', async () => {
    const avsnitt = await forteckningsavsnittet();
    expect(beskriverGransen(avsnitt)).toBe(true);
    // Negativ kontroll: det gamla taket planterat fälls.
    expect(beskriverGransen(`${avsnitt}\n- \`dokument[]\` — högst 5 000 rader.`)).toBe(false);

    const status = await readFile(new URL('../../docs/STATUS.md', import.meta.url), 'utf8');
    const logg = status.slice(status.indexOf('## Sessionslogg'));
    expect(logg.split('\n').some((r) => r.includes(BERATTELSEN_9_2))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// GR — gränsen (Story 9.2, kriterium 1–3): taket är ett namngivet värde som
// insamlaren kan använda, ett anrop över det fälls i stället för att klippas,
// och en verklig push över den globala kroppsgränsen tas emot hel
// ---------------------------------------------------------------------------

/** n rader med unika id i `dok`-form. */
const raderna = (n: number, prefix: string): Push[] =>
  Array.from({ length: n }, (_, i) => dok(`${prefix}${String(i)}`, `Underlag ${String(i)}.pdf`));

/**
 * n rader i den form Hermes skickar ur Drive: ett Drive-id på 33 tecken, en
 * lång mime-typ, ändringstid, mappväg, storlek och länken med `?usp=drivesdk`.
 * Alla står i samma mapp, och varje rad är sin egen familj.
 */
const driverader = (n: number): Push[] => Array.from({ length: n }, (_, i) => {
  const id = `1Bx${String(i).padStart(5, '0')}Qm7rT2vLk9WzN4pHc8YdF6sJa`;
  return {
    kalla: 'drive',
    extern_id: id,
    namn: `Underlagsrapport ${String(i)} NVR-001 Fas 2 arbetsmaterial.docx`,
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    andrad: '2026-11-20T08:15:42.000Z',
    lank: `https://drive.google.com/file/d/${id}/view?usp=drivesdk`,
    sokvag: '01_Kunder/NVR - Nordvästra/Fas 2/Underlag',
    storlek: 48_213 + i,
  };
});

describe('GR gränsen', () => {
  it('GR a gränsen är ett namngivet värde, och schemat fäller en rad för mycket i stället för att klippa', async () => {
    expect(Number.isInteger(DOKUMENTGRANS)).toBe(true);
    expect(DOKUMENTGRANS).toBeGreaterThan(5000);
    const id = '7b0c2e4a-1d3f-4a5b-9c6d-8e7f6a5b4c3d';

    const femtusen = forteckningsschema(5000);
    const vid = femtusen.safeParse(push(id, raderna(5000, 'gra')));
    expect(vid.success).toBe(true);
    // Godtaget är helt: ingenting klipps bort.
    expect(vid.data?.dokument).toHaveLength(5000);
    expect(femtusen.safeParse(push(id, raderna(5001, 'gra'))).success).toBe(false);

    // Registrets schema är fabriken med konstanten.
    const skriv = ACTIONS.find((a) => a.name === 'skriv_dokumentforteckning')!;
    expect(skriv.inputSchema.safeParse(push(id, raderna(DOKUMENTGRANS, 'gra'))).success).toBe(true);
    expect(skriv.inputSchema.safeParse(push(id, raderna(DOKUMENTGRANS + 1, 'gra'))).success).toBe(false);

    // Inget annat ställe i tjänsten har ett tal för taket.
    const kalla = await readFile(new URL('../src/services/uppdragDokument.ts', import.meta.url), 'utf8');
    expect(kalla).not.toMatch(/\.max\(\s*\d/);
  });

  it('GR b med gränsen 5 000 fälls en push på 5 001 rader, och förteckningen är orörd', async () => {
    const projectId = (await ok('create_project', { name: 'GR b gränsen' })).id as string;
    await ok('skriv_dokumentforteckning', push(projectId, raderna(2, 'grb')));
    const foreRader = await rader(projectId);
    const foreLas = await las(projectId);

    const skriv = (grans: number, dokument: Push[]) => withTenantTransaction(user.userId, companyId,
      (c) => skrivDokumentforteckning(c, companyId, push(projectId, dokument), grans));
    await expect(skriv(5000, raderna(5001, 'grb'))).rejects.toMatchObject({ name: 'ZodError' });
    // Gränsen är parametern, inte konstanten: två rader över gränsen 1 fälls också.
    await expect(skriv(1, raderna(2, 'grb'))).rejects.toMatchObject({ name: 'ZodError' });

    expect(await rader(projectId)).toEqual(foreRader);
    expect(await las(projectId)).toEqual(foreLas);
  }, 120_000);

  it('GR c en verklig push på 5 001 rader tas emot genom REST och visas hel i ytan', async () => {
    const projectId = (await ok('create_project', { name: 'GR c hela förteckningen' })).id as string;
    const dokument = driverader(5001);
    expect(dokument[0]!.extern_id).toHaveLength(33);
    const kropp = push(projectId, dokument);
    // Över den globala gränsen på 1 MB och inom åtgärdens egen: fallet prövar
    // verkligen undantaget.
    const byte = Buffer.byteLength(JSON.stringify(kropp));
    expect(byte).toBeGreaterThan(1_048_576);
    expect(byte).toBeLessThanOrEqual(DOKUMENTFORTECKNING_KROPP_BYTES);

    const res = await act('skriv_dokumentforteckning', kropp, agent());
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    expect((res.body.result as Record<string, unknown>).antal).toBe(5001);
    expect((await las(projectId)).antal).toBe(5001);

    const html = innehall(await sida(dokumentvag(projectId)));
    expect(html).toContain('5001 dokument i 1 mapp');
    expect(html.split('/file/d/').length - 1).toBe(5001);
  }, 120_000);

  it('GR d undantaget är exakt de två åtgärderna, och en stor kropp tolkas aldrig före inloggningen', async () => {
    const bas = '/api/companies/7b0c2e4a-1d3f-4a5b-9c6d-8e7f6a5b4c3d/actions';
    for (const namn of ['attach_document', 'skriv_dokumentforteckning']) {
      expect(harEgenKroppsgrans('POST', `${bas}/${namn}`), namn).toBe(true);
      expect(harEgenKroppsgrans('POST', `${bas}/${namn}/`), `${namn}/`).toBe(true);
    }
    const falska: Array<[string, string]> = [
      ['GET', `${bas}/skriv_dokumentforteckning`],
      ['POST', `${bas}/las_dokumentforteckning`],
      ['POST', `${bas}/skriv_dokumentforteckning/x`],
      ['POST', `${bas}/skriv_dokumentforteckningx`],
      ['POST', `${bas}/SKRIV_DOKUMENTFORTECKNING`],
      // Lärdom 9: ett namn ur objektets prototyp är inget namn i tabellen.
      ['POST', `${bas}/constructor`],
    ];
    for (const [metod, sokvag] of falska) {
      expect(harEgenKroppsgrans(metod, sokvag), `${metod} ${sokvag}`).toBe(false);
    }

    // Öppen sträng utan avslut: tolkad av någon parser ger den 413 eller 400.
    // 401 betyder alltså att ingen parser läst den före inloggningen.
    const trasig2mb = `{"x":"${'a'.repeat(2_097_152)}`;
    const res = await api.post(`${co()}/actions/skriv_dokumentforteckning`)
      .set('Content-Type', 'application/json').send(trasig2mb);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// TOM — tömda tabeller (Story 9.2, kriterium 5): tomläget med färskhet, och
// nästa push återskapar förteckningen utan annan förlust än fart
// ---------------------------------------------------------------------------

/** Töm projektets rader i båda tabellerna, förbi hela applikationslagret. */
async function tom(projectId: string): Promise<void> {
  await withAdmin(async (c) => {
    await c.query('DELETE FROM uppdrag_dokument WHERE project_id = $1', [projectId]);
    await c.query('DELETE FROM uppdrag_dokumentrot WHERE project_id = $1', [projectId]);
  });
}

/** Svaret utan radernas id och utan lästider — det som får skilja två läsningar av samma källa. */
const utanIdOchTid = (f: Forteckningssvar): unknown =>
  JSON.parse(JSON.stringify(f, (nyckel, varde: unknown) =>
    (nyckel === 'id' || nyckel === 'last_nar' ? undefined : varde)));

describe('TOM tömda tabeller', () => {
  it('TOM a tömt visas som oläst med färskhet, och nästa push ger samma förteckning', async () => {
    const projectId = (await ok('create_project', { name: 'TOM a tömd' })).id as string;
    await ok('skriv_dokumentforteckning', push(projectId));
    const fore = await las(projectId);
    expect(fore.antal).toBe(FORTECKNINGEN.length);

    await tom(projectId);
    const html = innehall(await sida(dokumentvag(projectId)));
    expect(html).toContain('data-tomlage="dokumenten_aldrig_last"');
    expect(html).toContain('Källa: Drive · senast läst aldrig');
    const tomd = await las(projectId);
    expect(tomd.rot).toBeNull();
    expect(tomd.antal).toBe(0);
    expect(tomd.last_nar).toBeNull();
    expect(tomd.orsak).toBeNull();

    await ok('skriv_dokumentforteckning', push(projectId));
    const efter = await las(projectId);
    expect(utanIdOchTid(efter)).toEqual(utanIdOchTid(fore));
    expect(typeof efter.last_nar).toBe('string');
  });
});

// ---------------------------------------------------------------------------
// MS — manifest saknas (Story 9.2, kriterium 6): samma åtgärd, en sluten
// orsak, ingen rad kvar och orsaken i rotraden, som är CACHE
// ---------------------------------------------------------------------------

/** MS a:s två uppdrag: det ena hade rader, det andra var redan tömt. MS c och MS d läser dem igen. */
let manifestProjekt: string;
let manifestTomtProjekt: string;

const manifestpush = (projectId: string): Record<string, unknown> =>
  ({ project_id: projectId, orsak: 'manifest_saknas' });

describe('MS manifest saknas', () => {
  it('MS a manifestpushen tar bort projektets rader och sparar orsaken, också när tabellerna redan tömts', async () => {
    manifestProjekt = (await ok('create_project', { name: 'MS a utan manifest' })).id as string;
    manifestTomtProjekt = (await ok('create_project', { name: 'MS a utan manifest, tömt' })).id as string;
    await ok('skriv_dokumentforteckning', push(manifestProjekt, raderna(2, 'msa')));
    await ok('skriv_dokumentforteckning', push(manifestTomtProjekt, raderna(2, 'mst')));
    await tom(manifestTomtProjekt);

    for (const [projectId, borttagna] of [[manifestProjekt, 2], [manifestTomtProjekt, 0]] as const) {
      const res = await act('skriv_dokumentforteckning', manifestpush(projectId), agent());
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const kvitto = res.body.result as Record<string, unknown>;
      expect(kvitto.project_id).toBe(projectId);
      expect(kvitto.antal).toBe(0);
      expect(kvitto.borttagna).toBe(borttagna);
      expect(typeof kvitto.last_nar).toBe('string');

      const f = await las(projectId);
      expect(f.orsak).toBe('manifest_saknas');
      expect(f.rot).toBeNull();
      expect(f.antal).toBe(0);
      expect(f.mappar).toEqual([]);
      expect(f.valv).toEqual([]);
      expect(typeof f.last_nar).toBe('string');
      expect(await rader(projectId)).toEqual([]);
    }
  });

  it('MS b orsaken är en sluten form: fyra fel kroppar ger 400 och skriver ingenting', async () => {
    const projectId = (await ok('create_project', { name: 'MS b formen' })).id as string;
    await ok('skriv_dokumentforteckning', push(projectId, raderna(2, 'msb')));
    const foreRader = await rader(projectId);
    const foreLas = await las(projectId);

    for (const kropp of [
      { ...manifestpush(projectId), rot: { namn: 'NVR-001 Fas 2', lank: ROTLANK } },
      { ...manifestpush(projectId), dokument: [] },
      { project_id: projectId, orsak: 'annat' },
      { project_id: projectId },
    ]) {
      const res = await act('skriv_dokumentforteckning', kropp, agent());
      expect(res.status, JSON.stringify(kropp)).toBe(400);
      expect(res.body.error, JSON.stringify(kropp)).toBe('validation_error');
    }
    expect(await rader(projectId)).toEqual(foreRader);
    expect(await las(projectId)).toEqual(foreLas);
  });

  it('MS c sidan visar orsaken som eget tomläge med källa och lästid, och ingen Drive-väg', async () => {
    for (const projectId of [manifestProjekt, manifestTomtProjekt]) {
      const html = innehall(await sida(dokumentvag(projectId)));
      expect(html, projectId).toContain('data-tomlage="dokumenten_manifest_saknas"');
      expect(html, projectId).toContain('data-tomhet="ofullstandigt"');
      expect(html, projectId).toContain('manifest saknas — förteckningen räknas inte om');
      expect(html, projectId).toContain('Källa: valvet · senast läst ');
      expect(html, projectId).not.toContain('senast läst aldrig');
      expect(html, projectId)
        .toContain('<span class="chip chip--warn"><span class="chip__i" aria-hidden="true">○</span>Manifest saknas</span>');
      expect(html, projectId).not.toContain('läst ur Drive');
      expect(html, projectId).not.toContain('Öppna mappen i Drive');
      // Varken det olästa eller det tomma beskedet: orsaken är ett eget besked.
      expect(html, projectId).not.toContain('data-tomlage="dokumenten_aldrig_last"');
      expect(html, projectId).not.toContain('data-tomlage="dokumenten_tom_mapp"');
    }
  });

  it('MS d en vanlig push efter manifestpushen ger roten och raderna tillbaka och orsaken NULL', async () => {
    await ok('skriv_dokumentforteckning', push(manifestProjekt, raderna(2, 'msa')));
    const f = await las(manifestProjekt);
    expect(f.orsak).toBeNull();
    expect(f.rot).toEqual({ namn: 'NVR-001 Fas 2', lank: ROTLANK });
    expect(f.antal).toBe(2);
    expect((await rader(manifestProjekt)).map((r) => r.namn)).toEqual(['Underlag 0.pdf', 'Underlag 1.pdf']);
  });
});

// ---------------------------------------------------------------------------
// KAT — kategorin (Story 9.2, kriterium 4 och 6): fortfarande två
// CACHE-tabeller, och orsaken är en kolumn i rotraden, bunden av CHECK
// ---------------------------------------------------------------------------

describe('KAT kategorin', () => {
  it('KAT a de två tabellerna är CACHE, rotraden bär orsaken, och CHECK binder orsaken till en rot utan namn', async () => {
    const tabeller = await withAdmin(async (c) => (await c.query<{ relname: string; kommentar: string | null }>(
      `SELECT c.relname, obj_description(c.oid, 'pg_class') AS kommentar
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND starts_with(c.relname, 'uppdrag_dokument')
        ORDER BY c.relname`,
    )).rows);
    expect(tabeller.map((t) => t.relname)).toEqual(['uppdrag_dokument', 'uppdrag_dokumentrot']);
    for (const t of tabeller) expect(t.kommentar ?? '', t.relname).toMatch(/^Kategori: CACHE\./);

    const kolumner = await withAdmin(async (c) => (await c.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'uppdrag_dokumentrot'`,
    )).rows.map((r) => r.column_name));
    expect(kolumner).toContain('orsak');

    // Negativ kontroll: orsaken på en rotrad som har namn fälls av CHECK, och
    // likaså en rotrad utan namn och utan orsak.
    const projectId = (await ok('create_project', { name: 'KAT a villkoret' })).id as string;
    await ok('skriv_dokumentforteckning', push(projectId, raderna(1, 'kat')));
    for (const sats of [
      "UPDATE uppdrag_dokumentrot SET orsak = 'manifest_saknas' WHERE project_id = $1",
      'UPDATE uppdrag_dokumentrot SET namn = NULL, lank = NULL WHERE project_id = $1',
    ]) {
      await expect(withAdmin((c) => c.query(sats, [projectId])), sats)
        .rejects.toMatchObject({ code: '23514', constraint: 'uppdrag_dokumentrot_orsak_ck' });
    }
    expect((await las(projectId)).rot).toEqual({ namn: 'NVR-001 Fas 2', lank: ROTLANK });
  });
});

// ---------------------------------------------------------------------------
// SAM — samtidighet (granskningens fynd, kriterium 4 och 6): två pushar till
// samma projekt lämnar alltid EN pushs förteckning, och en läsning ser alltid
// EN committad förteckning. Aldrig manifestets orsak ihop med en vanlig pushs
// dokument, aldrig två pushars dokument under en rot, och aldrig en vanlig rot
// ihop med manifestpushens tomma lista, som sidan hade kallat en tom mapp.
//
// Fallen räknar inte med hur många satser tjänsten har. Den ena transaktionen
// pausas efter sin n:te sats, för n = 1, 2, … tills pausen inte längre kommer,
// och vid pausen släpps den andra in tills den antingen har committat eller
// väntar på ett lås som den pausade håller (`pg_blocking_pids`, samma mätning
// som crm-event-provenance). Varje ställe där en READ COMMITTED-transaktion
// kan få se en annans commit prövas alltså, för varje ordnat par av pushar.
// Samma projekt är samma projekt i varje stavning av dess id (SAM c): två
// pushar som stavar bolagets eller projektets id olika ska vänta in varandra.
// ---------------------------------------------------------------------------

/**
 * Klienten tjänsten får: efter sin n:te sats kör den `mellan` och väntar in
 * den. Har tjänsten färre än n satser kommer pausen aldrig. Tjänsten anropar
 * bara `query`.
 */
function pausandeKlient(client: PoolClient, n: number, mellan: () => Promise<void>): PoolClient {
  let satser = 0;
  return {
    query: async (text: string, values?: unknown[]) => {
      const res = await client.query(text, values);
      satser += 1;
      if (satser === n) await mellan();
      return res;
    },
  } as unknown as PoolClient;
}

/** Felet ett löfte slutade med, eller null. */
const felet = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

const pid = async (c: PoolClient): Promise<number> =>
  (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;

interface Inslappt {
  /** Den andra transaktionen. Väntas in först när den pausade har committat. */
  klar: Promise<unknown>;
  /** Sant när den andra stod och väntade på ett lås som den pausade höll. */
  vantade: boolean;
}

/**
 * Släpper in `skriv` i en egen transaktion medan transaktionen `pausad` står
 * still, och återvänder när den andra är klar eller väntar på `pausad` —
 * längre än så kan den inte komma förrän den pausade committat.
 */
async function slappIn(pausad: number, skriv: (c: PoolClient) => Promise<unknown>): Promise<Inslappt> {
  const lage = { pid: null as number | null, klar: false };
  const klar = withTenantTransaction(user.userId, companyId, async (c) => {
    lage.pid = await pid(c);
    return skriv(c);
  });
  // Koppla hanteraren direkt, så ett fel i den andra inte blir ett osett avslag.
  klar.then(() => { lage.klar = true; }, () => { lage.klar = true; });
  const vantade = await withAdmin(async (admin) => {
    const slut = Date.now() + 10_000;
    while (Date.now() < slut) {
      if (lage.klar) return false;
      if (lage.pid !== null && (await admin.query<{ b: boolean }>(
        'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS b', [pausad, lage.pid])).rows[0]!.b) return true;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('den andra transaktionen blev varken klar eller väntade på den pausade');
  });
  return { klar, vantade };
}

/**
 * Fyra pushar som var och en ersätter allt. B delar ett dokument med A (samma
 * nyckel, annat namn) och C delar inget med någon, och båda har en egen rot:
 * två vanliga pushar som krockar på en rad och två som aldrig ser varandra är
 * två olika sammanflätningar, och en blandning syns i raderna och i roten.
 */
const PUSHARNA = {
  M: (p: string): Record<string, unknown> => manifestpush(p),
  A: (p: string): Record<string, unknown> => push(p, [dok('sam1', 'Avtal A.pdf'), dok('sam2', 'Bilaga A.pdf')]),
  B: (p: string): Record<string, unknown> => ({
    ...push(p, [dok('sam2', 'Bilaga B.pdf'), dok('sam3', 'Protokoll B.pdf')]),
    rot: { namn: 'NVR-001 Fas 3', lank: `${ROTLANK}-fas-3` },
  }),
  C: (p: string): Record<string, unknown> => ({
    ...push(p, [dok('sam4', 'Kalkyl C.xlsx')]),
    rot: { namn: 'NVR-001 Fas 4', lank: `${ROTLANK}-fas-4` },
  }),
};
type Pushnamn = keyof typeof PUSHARNA;
const PUSHNAMNEN = Object.keys(PUSHARNA) as Pushnamn[];
/** Varje ordnat par av två olika pushar. */
const PARVIS: Array<[Pushnamn, Pushnamn]> =
  PUSHNAMNEN.flatMap((a) => PUSHNAMNEN.filter((b) => b !== a).map((b): [Pushnamn, Pushnamn] => [a, b]));
/** Förteckningen före en skrivning: delar sam1 med A och sam3 med B, så båda tar bort och skriver över rader. */
const FORE = (p: string): Record<string, unknown> =>
  push(p, [dok('sam1', 'Avtal 0.pdf'), dok('sam3', 'Protokoll 0.pdf')]);
const FORELAGEN = ['tömt', 'förteckning'] as const;
type Forelage = (typeof FORELAGEN)[number];

/**
 * Hur en push stavar bolagets och projektets id. Postgres läser alla
 * stavningarna som samma uuid, men som text är de olika, och en push som får
 * sitt id i en annan stavning ska ändå vänta in en annan push till samma
 * projekt.
 */
interface Stavning {
  namn: string;
  bolag: (id: string) => string;
  projekt: (id: string) => string;
}
const somDet = (id: string): string => id;
const versaler = (id: string): string => id.toUpperCase();
/** Varannan bokstav i versaler: varken gemener eller versaler rakt igenom. */
const blandat = (id: string): string => {
  let i = 0;
  return id.replace(/[a-f]/g, (t) => (i++ % 2 === 0 ? t.toUpperCase() : t));
};
/** Husets egen stavning: gemener, som `requireCompanyAccess` och databasen ger. */
const GEMENER: Stavning = { namn: 'gemener', bolag: somDet, projekt: somDet };
/** Samma två id i fyra andra stavningar. */
const STAVNINGAR: Stavning[] = [
  { namn: 'projektet i versaler', bolag: somDet, projekt: versaler },
  { namn: 'projektet blandat', bolag: somDet, projekt: blandat },
  { namn: 'bolaget i versaler', bolag: versaler, projekt: somDet },
  { namn: 'båda blandade', bolag: blandat, projekt: blandat },
];

describe('SAM samtidighet', () => {
  /** Varje pushs förteckning när den är ensam: det enda en läsning får se, och det enda två pushar får lämna. */
  const facit = new Map<Pushnamn, unknown>();
  /** Vilken pushs förteckning svaret är, eller null när det är en blandning. */
  const vems = (svar: unknown): Pushnamn | null =>
    PUSHNAMNEN.find((namn) => isDeepStrictEqual(facit.get(namn), svar)) ?? null;

  beforeAll(async () => {
    for (const namn of PUSHNAMNEN) {
      const p = (await ok('create_project', { name: `SAM facit ${namn}` })).id as string;
      await ok('skriv_dokumentforteckning', PUSHARNA[namn](p));
      facit.set(namn, utanIdOchTid(await las(p)));
    }
    expect(PUSHNAMNEN.map((namn) => vems(facit.get(namn)))).toEqual(PUSHNAMNEN);
  });

  /**
   * Pushen `forst` pausas efter sin n:te sats, för n = 1, 2, … tills pausen
   * inte längre kommer, och pushen `andra` släpps in vid pausen; var och en får
   * bolagets och projektets id i sin stavning. Varje fynd läggs i `fynd`: en
   * blandning, ett fel i någon av pusharna (två pushar som låser ut varandra
   * har tappat en push), och ett par där den andra aldrig väntade på den
   * pausade — då serialiserades pusharna aldrig, och att inget blandades var tur.
   */
  async function provaParet(
    fynd: string[], forelage: Forelage,
    [forst, stavForst]: [Pushnamn, Stavning], [andra, stavAndra]: [Pushnamn, Stavning],
  ): Promise<void> {
    const med = (namn: Pushnamn, stav: Stavning): string => (stav === GEMENER ? namn : `${namn} (${stav.namn})`);
    const skriv = (c: PoolClient, namn: Pushnamn, stav: Stavning, p: string) =>
      skrivDokumentforteckning(c, stav.bolag(companyId), PUSHARNA[namn](stav.projekt(p)));
    const paret = `${forelage}: ${med(forst, stavForst)} och ${med(andra, stavAndra)}`;
    let vantade = false;
    for (let n = 1; ; n += 1) {
      const fall = `${forelage}: ${med(forst, stavForst)} pausad efter sats ${String(n)}, ${med(andra, stavAndra)} emellan`;
      const p = (await ok('create_project', { name: `SAM ${forelage} ${forst}${andra} ${String(n)}` })).id as string;
      if (stavForst !== stavAndra) {
        // Fallet prövar verkligen två stavningar av samma id.
        expect([stavForst.bolag(companyId), stavForst.projekt(p)], fall)
          .not.toEqual([stavAndra.bolag(companyId), stavAndra.projekt(p)]);
      }
      await ok('skriv_dokumentforteckning', FORE(p));
      if (forelage === 'tömt') await tom(p);

      const paus: { inslappt?: Inslappt } = {};
      const forstaFel = await felet(withTenantTransaction(user.userId, companyId, async (c) => {
        const pausad = await pid(c);
        const klient = pausandeKlient(c, n, async () => {
          paus.inslappt = await slappIn(pausad, (c2) => skriv(c2, andra, stavAndra, p));
        });
        await skriv(klient, forst, stavForst, p);
      }));
      if (paus.inslappt === undefined) {
        expect(forstaFel, fall).toBeNull();
        break;
      }
      const andraFel = await felet(paus.inslappt.klar);
      if (paus.inslappt.vantade) vantade = true;
      for (const e of [forstaFel, andraFel]) if (e !== null) fynd.push(`${fall}: ${(e as Error).message}`);
      const blev = vems(utanIdOchTid(await las(p)));
      if (blev !== forst && blev !== andra) fynd.push(`${fall}: blandning`);
    }
    if (!vantade) fynd.push(`${paret}: den andra väntade aldrig på den pausade`);
  }

  it('SAM a två pushar till samma projekt lämnar EN pushs förteckning, var den ena än pausas', async () => {
    // Alla fall körs och varje fynd listas, så ett rött varv visar hela klassen
    // och inte bara första fyndet.
    const fynd: string[] = [];
    for (const forelage of FORELAGEN) {
      for (const [forst, andra] of PARVIS) await provaParet(fynd, forelage, [forst, GEMENER], [andra, GEMENER]);
    }
    expect(fynd).toEqual([]);
  }, 120_000);

  it('SAM b en läsning ser EN committad förteckning, också när en push committar mellan dess satser', async () => {
    const fynd: string[] = [];
    let pausade = 0;
    for (const [fore, efter] of PARVIS) {
      for (let n = 1; ; n += 1) {
        const fall = `${fore} läst, ${efter} committad efter läsningens sats ${String(n)}`;
        const p = (await ok('create_project', { name: `SAM b ${fore}${efter} ${String(n)}` })).id as string;
        await ok('skriv_dokumentforteckning', PUSHARNA[fore](p));

        const paus: { inslappt?: Inslappt } = {};
        const svar = await withTenantTransaction(user.userId, companyId, async (c) => {
          const pausad = await pid(c);
          const klient = pausandeKlient(c, n, async () => {
            paus.inslappt = await slappIn(pausad, (c2) => skrivDokumentforteckning(c2, companyId, PUSHARNA[efter](p)));
          });
          return lasDokumentforteckning(klient, companyId, { project_id: p });
        });
        if (paus.inslappt === undefined) break;
        await paus.inslappt.klar;
        pausade += 1;
        const blev = vems(utanIdOchTid(svar as unknown as Forteckningssvar));
        if (blev !== fore && blev !== efter) fynd.push(`${fall}: blandning`);
        // Pushen committade verkligen under läsningen: efteråt står den andras förteckning.
        expect(vems(utanIdOchTid(await las(p))), fall).toBe(efter);
      }
    }
    expect(fynd).toEqual([]);
    expect(pausade).toBeGreaterThanOrEqual(PARVIS.length);
  }, 120_000);

  it('SAM c samma id i en annan stavning är samma projekt: två pushar lämnar EN pushs förteckning', async () => {
    // Granskningens fynd: ett projekt-id i versaler och ett i gemener är samma
    // uuid för Postgres men olika text. Varje stavning i STAVNINGAR prövas mot
    // husets i båda riktningarna, för manifestpushen mot en vanlig push och för
    // två vanliga pushar som inte delar någon rad (då finns inget radlås som av
    // en slump serialiserar dem), i båda ordningarna och från båda förelägena.
    const fynd: string[] = [];
    const KORSVIS: Array<[Pushnamn, Pushnamn]> = [['M', 'A'], ['A', 'M'], ['A', 'C'], ['C', 'A']];
    for (const forelage of FORELAGEN) {
      for (const [forst, andra] of KORSVIS) {
        for (const stav of STAVNINGAR) {
          await provaParet(fynd, forelage, [forst, GEMENER], [andra, stav]);
          await provaParet(fynd, forelage, [forst, stav], [andra, GEMENER]);
        }
      }
    }
    expect(fynd).toEqual([]);
  }, 240_000);
});
