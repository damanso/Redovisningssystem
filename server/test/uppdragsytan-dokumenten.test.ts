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
import supertest from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ACTIONS, actionManifest } from '../src/actions/registry.js';
import {
  familjenyckel, grupperaDokument, type Dokumentrad,
  DOKUMENTGRANS, DOKUMENTFORTECKNING_KROPP_BYTES, forteckningsschema, skrivDokumentforteckning,
  lasDokumentforteckning,
} from '../src/services/uppdragDokument.js';
import { harEgenKroppsgrans } from '../src/http/routes/actions.js';
import { withTenantTransaction } from '../src/db/tx.js';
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
  orsak: 'manifest_saknas' | null;
  rot: { namn: string; lank: string } | null;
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

  it('DOK c kontraktet anger den namngivna gränsen och manifestorsaken', async () => {
    const beskriverMottagaren = (avsnitt: string): boolean => {
      const text = avsnitt.replace(/\s+/g, ' ');
      return text.includes('DOKUMENTGRANS') && text.includes(`${DOKUMENTGRANS} rader`)
        && text.includes('orsak') && text.includes('manifest saknas — förteckningen räknas inte om')
        && !text.includes('högst 5 000 rader') && !text.includes('fler än 5 000 rader');
    };
    const avsnitt = await forteckningsavsnittet();
    expect(beskriverMottagaren(avsnitt)).toBe(true);
    expect(beskriverMottagaren(`${avsnitt}\n- dokument[] — högst 5 000 rader.`)).toBe(false);
    const status = await readFile(new URL('../../docs/STATUS.md', import.meta.url), 'utf8');
    expect(status.slice(status.indexOf('## Sessionslogg')).split('\n').some((r) =>
      r.includes('9-2-mottagaren-tar-emot-hela-forteckningen-och-visar-ett-saknat-manifest-arligt'))).toBe(true);
  });

});


// Story 9.2: gränsen fäller hela anropet innan någon SQL skriver.
describe('GR gränsen', () => {
  it('GR a gränsen är namngiven och schemat fäller i stället för att klippa', () => {
    expect(Number.isInteger(DOKUMENTGRANS)).toBe(true);
    expect(DOKUMENTGRANS).toBeGreaterThan(5000);
    const lista = Array.from({ length: 5001 }, (_, i) => dok(`gr-${i}`, `Handling ${i}.pdf`));
    const projectId = '00000000-0000-4000-8000-000000000001';
    expect(forteckningsschema(5000).safeParse(push(projectId, lista.slice(0, 5000))).success).toBe(true);
    expect(forteckningsschema(5000).safeParse(push(projectId, lista)).success).toBe(false);
    const schema = ACTIONS.find((a) => a.name === 'skriv_dokumentforteckning')!.inputSchema;
    expect(schema.safeParse(push(projectId,
      Array.from({ length: DOKUMENTGRANS + 1 }, (_, i) => dok(`gr-${i}`, `Handling ${i}.pdf`)))).success).toBe(false);
  });

  it('GR b en push över provets gräns lämnar rader och lässvar orörda', async () => {
    const projectId = (await ok('create_project', { name: 'GR b orörd förteckning' })).id as string;
    await ok('skriv_dokumentforteckning', push(projectId, FORTECKNINGEN.slice(0, 2)));
    const fore = { rader: await rader(projectId), svar: await las(projectId) };
    const lista = Array.from({ length: 5001 }, (_, i) => dok(`gr-${i}`, `Handling ${i}.pdf`));
    await expect(withTenantTransaction(user.userId, companyId, (c) =>
      skrivDokumentforteckning(c, companyId, push(projectId, lista), 5000)))
      .rejects.toMatchObject({ name: 'ZodError' });
    expect({ rader: await rader(projectId), svar: await las(projectId) }).toEqual(fore);
  }, 120_000);

  it('GR c agentens realistiska 5001 rader över 1 MB tas emot och visas hela', async () => {
    const projectId = (await ok('create_project', { name: 'GR c stor förteckning' })).id as string;
    const lista = Array.from({ length: 5001 }, (_, i) => {
      const id = `drive${String(i).padStart(28, '0')}`;
      return dok(id, `Underlag ${i}.docx`, {
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        andrad: '2026-12-03T08:30:00Z', sokvag: 'Underlag/Projektets dokument', storlek: 123456,
        lank: `https://drive.google.com/file/d/${id}/view?usp=drivesdk`,
      });
    });
    expect(lista.every((r) => r.extern_id.length === 33)).toBe(true);
    const kropp = push(projectId, lista);
    expect(Buffer.byteLength(JSON.stringify(kropp))).toBeGreaterThan(1_048_576);
    expect(Buffer.byteLength(JSON.stringify(kropp))).toBeLessThan(DOKUMENTFORTECKNING_KROPP_BYTES);
    const res = await act('skriv_dokumentforteckning', kropp, agent());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toMatchObject({ antal: 5001 });
    expect((await las(projectId)).antal).toBe(5001);
    const html = innehall(await sida(dokumentvag(projectId)));
    expect(html).toContain('5001 dokument i 1 mapp');
    expect(html.match(/\/file\/d\//g) ?? []).toHaveLength(5001);
  }, 120_000);

  it('GR d tillåtelselistan är sluten och stora kroppar tolkas först efter inloggning', async () => {
    expect(DOKUMENTFORTECKNING_KROPP_BYTES).toBe(DOKUMENTGRANS * 1024 + 16 * 1024);
    for (const namn of ['attach_document', 'skriv_dokumentforteckning']) {
      const path = `${co()}/actions/${namn}`;
      expect(harEgenKroppsgrans('POST', path)).toBe(true);
      expect(harEgenKroppsgrans('POST', `${path}/`)).toBe(true);
      for (const [method, vag] of [
        ['GET', path], ['POST', `${path}/extra`], ['POST', `${path}s`],
        ['POST', `${co()}/actions/${namn.toUpperCase()}`],
      ]) expect(harEgenKroppsgrans(method!, vag!), `${method} ${vag}`).toBe(false);
    }
    for (const namn of ['las_dokumentforteckning', 'constructor', '__proto__']) {
      expect(harEgenKroppsgrans('POST', `${co()}/actions/${namn}`)).toBe(false);
    }
    const res = await api.post(`${co()}/actions/skriv_dokumentforteckning`)
      .send({ x: 'a'.repeat(2_097_152) });
    expect(res.status, JSON.stringify(res.body)).toBe(401);
  });

});


// Story 9.2: CACHE kan tömmas och nästa push återskapar svaret.
describe('TOM tömda tabeller', () => {
  it('TOM a tömning visas med källa och nästa push återställer innehållet', async () => {
    const projectId = (await ok('create_project', { name: 'TOM a omräkning' })).id as string;
    await ok('skriv_dokumentforteckning', push(projectId));
    const fore = await las(projectId);
    await withAdmin(async (c) => {
      await c.query('DELETE FROM uppdrag_dokument WHERE company_id=$1 AND project_id=$2', [companyId, projectId]);
      await c.query('DELETE FROM uppdrag_dokumentrot WHERE company_id=$1 AND project_id=$2', [companyId, projectId]);
    });
    const html = innehall(await sida(dokumentvag(projectId)));
    expect(html).toContain('data-tomlage="dokumenten_aldrig_last"');
    expect(html).toContain('Källa: Drive · senast läst aldrig');
    expect(await las(projectId)).toMatchObject({ rot: null, antal: 0, last_nar: null, orsak: null });
    await ok('skriv_dokumentforteckning', push(projectId));
    const innehallsdata = (v: unknown) => JSON.parse(JSON.stringify(v,
      (key, value: unknown) => key === 'id' || key === 'last_nar' ? undefined : value)) as unknown;
    expect(innehallsdata(await las(projectId))).toEqual(innehallsdata(fore));
  });
});

/** MS a:s två uppdrag används igen av MS c och MS d. */
const manifestProjekt: string[] = [];

describe('MS manifest saknas', () => {
  it('MS a orsaken ersätter både en befintlig och en tömd förteckning', async () => {
    for (const tomd of [false, true]) {
      const projectId = (await ok('create_project', { name: `MS a ${tomd ? 'tömd' : 'befintlig'}` })).id as string;
      manifestProjekt.push(projectId);
      await ok('skriv_dokumentforteckning', push(projectId, FORTECKNINGEN.slice(0, 2)));
      if (tomd) await withAdmin(async (c) => {
        await c.query('DELETE FROM uppdrag_dokument WHERE company_id=$1 AND project_id=$2', [companyId, projectId]);
        await c.query('DELETE FROM uppdrag_dokumentrot WHERE company_id=$1 AND project_id=$2', [companyId, projectId]);
      });
      const res = await act('skriv_dokumentforteckning', { project_id: projectId, orsak: 'manifest_saknas' }, agent());
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.result).toMatchObject({ project_id: projectId, antal: 0, borttagna: tomd ? 0 : 2 });
      const f = await las(projectId);
      expect(f).toMatchObject({ orsak: 'manifest_saknas', rot: null, antal: 0, mappar: [], valv: [] });
      expect(typeof f.last_nar).toBe('string');
      expect(Number.isNaN(Date.parse(f.last_nar!))).toBe(false);
      expect(await rader(projectId)).toEqual([]);
    }
  });

  it('MS b blandade och okända orsaksformer skriver ingenting', async () => {
    const projectId = (await ok('create_project', { name: 'MS b ogiltiga former' })).id as string;
    await ok('skriv_dokumentforteckning', push(projectId, FORTECKNINGEN.slice(0, 2)));
    const fore = { rader: await rader(projectId), svar: await las(projectId) };
    for (const kropp of [
      { project_id: projectId, orsak: 'manifest_saknas', rot: { namn: 'Rot', lank: ROTLANK } },
      { project_id: projectId, orsak: 'manifest_saknas', dokument: [] },
      { project_id: projectId, orsak: 'annat' },
      { project_id: projectId },
    ]) {
      const res = await act('skriv_dokumentforteckning', kropp, agent());
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error).toBe('validation_error');
      expect({ rader: await rader(projectId), svar: await las(projectId) }).toEqual(fore);
    }
  });

  it('MS c båda orsaksfallen visar eget tomläge med valvets färskhet', async () => {
    expect(manifestProjekt).toHaveLength(2);
    for (const projectId of manifestProjekt) {
      const html = innehall(await sida(dokumentvag(projectId)));
      expect(html).toContain('data-tomlage="dokumenten_manifest_saknas"');
      expect(html).toContain('data-tomhet="ofullstandigt"');
      expect(html).toContain('manifest saknas — förteckningen räknas inte om');
      expect(html).toContain('Källa: valvet · senast läst');
      expect(html).not.toContain('aldrig');
      expect(html).toContain('Manifest saknas');
      expect(html).not.toContain('läst ur Drive');
      expect(html).not.toContain('Öppna mappen i Drive');
      expect(html).toContain(`href="/app/c/${companyId}/projects/${projectId}/kontraktet">Kontraktet</a>`);
    }
  });

  it('MS d en vanlig push tar bort orsaken och återställer roten och raderna', async () => {
    expect(manifestProjekt).toHaveLength(2);
    const projectId = manifestProjekt[0]!;
    await ok('skriv_dokumentforteckning', push(projectId));
    expect(await las(projectId)).toMatchObject({
      orsak: null, rot: { namn: 'NVR-001 Fas 2', lank: ROTLANK }, antal: FORTECKNINGEN.length,
    });
    expect(await rader(projectId)).toHaveLength(FORTECKNINGEN.length);
  });
});

describe('KAT kategorin', () => {
  it('KAT a bara de två CACHE-tabellerna bär dokumenten och CHECK binder orsaken till en saknad rot', async () => {
    const tabeller = await withAdmin(async (c) => (await c.query<{ namn: string; kommentar: string }>(
      `SELECT relname AS namn, obj_description(oid, 'pg_class') AS kommentar FROM pg_class
        WHERE relnamespace='public'::regnamespace AND relkind='r' AND relname LIKE 'uppdrag_dokument%'
        ORDER BY relname`,
    )).rows);
    expect(tabeller.map((r) => r.namn)).toEqual(['uppdrag_dokument', 'uppdrag_dokumentrot']);
    for (const t of tabeller) expect(t.kommentar).toMatch(/^Kategori: CACHE\./);
    const kolumner = await withAdmin(async (c) => (await c.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='uppdrag_dokumentrot'",
    )).rows.map((r) => r.column_name));
    expect(kolumner).toContain('orsak');
    const projectId = (await ok('create_project', { name: 'KAT a rotradens CHECK' })).id as string;
    await ok('skriv_dokumentforteckning', push(projectId));
    await expect(withAdmin((c) => c.query(
      "UPDATE uppdrag_dokumentrot SET orsak='manifest_saknas' WHERE company_id=$1 AND project_id=$2",
      [companyId, projectId],
    ))).rejects.toMatchObject({ code: '23514', constraint: 'uppdrag_dokumentrot_orsak_ck' });
  });
});

// Story 9.2, AI-Review 1/3: ersättning gäller också samtidiga pushar.
// A har skrivit men inte committat när B startar. Databasens låsväntan är
// barriären, aldrig en gissad paus. B ska vänta före varje cachemutation,
// även utan rotrad. Alla transaktioner släpps och inväntas också vid provfel.
describe('SAM samtidiga ersättningar', () => {
  const former = ['vanlig', 'manifest'] as const;
  for (const befintlig of [false, true]) {
    for (const forsta of former) for (const andra of former) {
      for (const delad of forsta === 'vanlig' && andra === 'vanlig' ? [false, true] : [false]) {
        it(`SAM a ${befintlig ? 'befintlig' : 'tom'} cache, ${forsta} → ${andra}, ${delad ? 'delade' : 'skilda'} nycklar`, async () => {
          const projectId = (await ok('create_project', { name: 'SAM samtidig ersättning' })).id as string;
          if (befintlig) await ok('skriv_dokumentforteckning', push(projectId));
          const aRader = [dok('a', 'Första.pdf'), dok('v', 'Första.md', { kalla: 'valv' })];
          const bRader = [dok(delad ? 'a' : 'b', 'Andra.pdf'), dok('w', 'Andra.md', { kalla: 'valv' })];
          const kropp = (form: typeof former[number], lista: Push[], namn: string) => form === 'manifest'
            ? { project_id: projectId, orsak: 'manifest_saknas' }
            : { ...push(projectId, lista), rot: { namn, lank: ROTLANK } };
          let aRedo!: () => void;
          let slapp!: () => void;
          let bRedo!: () => void;
          const skriven = new Promise<void>((r) => { aRedo = r; });
          const fortsatt = new Promise<void>((r) => { slapp = r; });
          const startad = new Promise<void>((r) => { bRedo = r; });
          // Fånga felen direkt så ett fel aldrig lämnar ett ohanterat löfte.
          const fel = <T>(p: Promise<T>) => p.then(() => null, (e: unknown) => e);
          const a = fel(withTenantTransaction(user.userId, companyId, async (c) => {
            try { await skrivDokumentforteckning(c, companyId, kropp(forsta, aRader, 'Första roten')); }
            finally { aRedo(); }
            await fortsatt;
          }));
          await skriven;
          let pid = 0;
          let avgjord = false;
          const b = fel(withTenantTransaction(user.userId, companyId, async (c) => {
            try { pid = (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid; }
            finally { bRedo(); }
            await skrivDokumentforteckning(c, companyId, kropp(andra, bRader, 'Andra roten'));
          })).then((e) => { avgjord = true; return e; });
          let vantandeSats = '';
          let utfall: unknown[] = [];
          try {
            await startad;
            await withAdmin(async (c) => {
              const slut = Date.now() + 5000;
              while (!avgjord && Date.now() < slut) {
                const r = await c.query<{ query: string }>(
                  `SELECT query FROM pg_stat_activity
                    WHERE datname=current_database() AND pid=$1 AND cardinality(pg_blocking_pids(pid))>0`, [pid],
                );
                if (r.rows[0]) { vantandeSats = r.rows[0].query; break; }
                await new Promise((r) => setTimeout(r, 10));
              }
            });
          } finally {
            slapp();
            utfall = await Promise.all([a, b]);
          }
          expect(utfall).toEqual([null, null]);
          // Ett lås först i rotens upsert är för sent: osynliga dokument kan
          // redan ha undgått B:s DELETE. Föräldern finns även i tom cache.
          expect(vantandeSats, 'B måste vänta på projektet före första cachemutation').toMatch(/FROM projects\b/i);
          const svar = await las(projectId);
          expect(svar).toMatchObject(andra === 'manifest'
            ? { orsak: 'manifest_saknas', rot: null, antal: 0, mappar: [], valv: [] }
            : { orsak: null, rot: { namn: 'Andra roten', lank: ROTLANK }, antal: bRader.length });
          expect(await rader(projectId)).toEqual(andra === 'manifest' ? [] : bRader.map((r) => ({
            namn: r.namn, kalla: r.kalla, sokvag: '',
          })));
          const html = innehall(await sida(dokumentvag(projectId)));
          if (andra === 'manifest') {
            expect(html).toContain('data-tomlage="dokumenten_manifest_saknas"');
            expect(html).not.toContain('/file/d/');
          } else {
            expect(html).not.toContain('data-tomlage="dokumenten_manifest_saknas"');
            for (const r of bRader) expect(html).toContain(r.namn);
            expect(html).not.toContain('Första.pdf');
          }
        });
      }
    }
  }
});

// AI-Review 2/4: en verklig push committar direkt efter den första cache-
// läsningen, innan tjänsten får dess svar. Inga databasresultat ersätts: spionen
// vidarebefordrar varje fråga till Postgres. Två SELECT ger ett blandat svar;
// en gemensam snapshot ger hela det gamla svaret och nästa läsning det nya.
describe('SAM läsningen ser en hel förteckning', () => {
  for (const [fran, till] of [
    ['dokument', 'manifest'], ['manifest', 'dokument'], ['dokument', 'andra_dokument'],
    ['olast', 'dokument'], ['utan_rot', 'manifest'],
  ] as const) {
    it(`SAM b ${fran} → ${till} committar vid läsgränsen utan att blanda rot och dokument`, async () => {
      const projectId = (await ok('create_project', { name: `SAM snapshot ${fran}` })).id as string;
      const manifest = { project_id: projectId, orsak: 'manifest_saknas' };
      if (fran !== 'olast') await ok('skriv_dokumentforteckning', fran === 'manifest'
        ? manifest : push(projectId));
      if (fran === 'utan_rot') await withAdmin((c) => c.query(
        'DELETE FROM uppdrag_dokumentrot WHERE company_id=$1 AND project_id=$2', [companyId, projectId],
      ));
      const fore = await las(projectId);
      const nyaRader = [dok('ny-drive', 'Ny handling.pdf'), dok('ny-valv', 'Ny handling.md', { kalla: 'valv' })];
      const nyPush = till === 'manifest' ? manifest
        : { ...push(projectId, nyaRader), rot: { namn: 'Ny rot', lank: ROTLANK } };
      let pushad = false;
      const underLasningen = await withTenantTransaction(user.userId, companyId, async (c) => {
        const query = c.query.bind(c);
        const spion = vi.spyOn(c, 'query').mockImplementation((async (sql: string, values?: unknown[]) => {
          const res = await query(sql, values);
          if (!pushad && /\bFROM\s+uppdrag_dokument(?:rot)?\b/i.test(sql)) {
            pushad = true;
            await withTenantTransaction(user.userId, companyId, (skrivare) =>
              skrivDokumentforteckning(skrivare, companyId, nyPush));
          }
          return res;
        }) as typeof c.query);
        try { return await lasDokumentforteckning(c, companyId, { project_id: projectId }); }
        finally { spion.mockRestore(); }
      });
      expect(pushad, 'provet måste faktiskt committa mellan läsningen och svaret').toBe(true);
      expect(underLasningen).toEqual(fore);
      const efter = await las(projectId);
      expect(efter).toMatchObject(till === 'manifest'
        ? { orsak: 'manifest_saknas', rot: null, antal: 0, mappar: [], valv: [] }
        : { orsak: null, rot: { namn: 'Ny rot', lank: ROTLANK }, antal: nyaRader.length });
      expect(efter).not.toEqual(fore);
      const html = innehall(await sida(dokumentvag(projectId)));
      if (till === 'manifest') {
        expect(html).toContain('data-tomlage="dokumenten_manifest_saknas"');
        expect(html).not.toContain('Mappen är tom i Drive');
        expect(html).not.toContain('/file/d/');
      } else {
        expect(html).not.toContain('data-tomlage="dokumenten_manifest_saknas"');
        for (const r of nyaRader) expect(html).toContain(r.namn);
      }
    });
  }
});
