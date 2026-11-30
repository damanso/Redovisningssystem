// K1: preliminärskatt enligt Skatteverkets tabell 30, kolumn 1 (SKVFS 2025:20
// för 2026). Kontrollvärdena kommer ur kravet: 50 000 → 10 650, 56 500 → 12 943,
// 60 000 → 14 643, 70 000 → 19 643 kr. Ett år utan tabell ger felet
// tax_table_missing, och manuell jämkning (tax_ore) går alltid före. Story 4.1
// lägger in hela kolumn 1 ur Skatteverkets fil, och fallen F1–F6 och M1–M5
// binder tabellen till filen och felet för ett år som saknas.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import { kronorToOre } from '../src/domain/money.js';
import { BadRequestError } from '../src/lib/errors.js';
import { table30TaxOre, hasTaxTable, taxTable } from '../src/domain/taxTable30.js';
import type { TaxTable } from '../src/domain/taxTable30.js';
import { computePayslipTax } from '../src/services/payroll.js';

// Källradens Fil:, Adress: och sha256: (server/test/fixtures/skatteverket/KALLA.md),
// ordagrant. F1 binder alla tre till filen: summan räknas på filens bytes här.
const KALLFIL_NAMN = 'allmanna-tabeller-manad.txt';
const KALLFIL_ADRESS = 'https://www.skatteverket.se/download/18.1522bf3f19aea8075ba5af/1765287119989/allmanna-tabeller-manad.txt';
const KALLFIL_SHA256 = '8c5abe81d774ce083fec81ceed430282e39208c8b5a7a961a4760e4875e850ce';
const KALLKATALOG = new URL('./fixtures/skatteverket/', import.meta.url);

/** Värdet på källradens rad «Nyckel: värde», eller null om raden saknas. */
function kallradensVarde(text: string, nyckel: string): string | null {
  const rad = text.split('\n').find((r) => r.startsWith(`${nyckel}: `));
  return rad === undefined ? null : rad.slice(nyckel.length + 2).trim();
}

/** Källfilens bytes, oförändrade. Saknas filen blir felet sökvägen, aldrig en tyst tom tabell. */
async function kallfilensBytes(): Promise<Buffer> {
  const sokvag = new URL(KALLFIL_NAMN, KALLKATALOG);
  try {
    return await readFile(sokvag);
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') {
      throw new Error(`källfilen för tabell 30 (2026) saknas: ${sokvag.pathname} — se KALLA.md`);
    }
    throw err;
  }
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** En rad för tabell 30 kolumn 1 i källfilen, i tabellens enheter: hela kronor och hela procent. */
interface Kallfilsrad {
  slag: 'belopp' | 'procent';
  fran: number;
  till: number | null; // null bara för den öppna sista procentraden
  kolumn1: number;
}

const HELTAL = /^[0-9]+$/;

/**
 * Raderna för tabell 30 kolumn 1 i filens ordning. Fälten läses på de fasta
 * teckenpositionerna i SKV 433 (berättelsens «Filens form»), aldrig genom att
 * dela raden på blanktecken: fälten står ihop när talen fyller sin bredd (rad
 * 1048 och 1132–1134). En rad för tabell 30 som inte går att tolka kastar med
 * radens nummer och text och hoppas aldrig över.
 */
function tolkaKallfilen(text: string): Kallfilsrad[] {
  const rader: Kallfilsrad[] = [];
  text.split('\n').forEach((rad, index) => {
    // Tecken 1–2 är periodlängden (30 = månadslön) och tecken 4–5 tabellnumret.
    // Talet i «30B» är dagarna, inte tabellen.
    if (rad.slice(0, 2) !== '30' || rad.slice(3, 5) !== '30') return;
    const otolkbar = (falt: string) =>
      new Error(`källfilens rad ${index + 1} för tabell 30 går inte att tolka (${falt}): «${rad}»`);
    const tecken = rad.slice(2, 3);
    if (tecken !== 'B' && tecken !== '%') throw otolkbar('slaget');
    const slag = tecken === 'B' ? 'belopp' : 'procent';
    // Ett tomt fält får aldrig nå Number, eftersom Number('') ger 0.
    const fran = rad.slice(5, 12).trim();
    const till = rad.slice(12, 19).trim();
    const kolumn1 = rad.slice(19, 24).trim();
    if (!HELTAL.test(fran)) throw otolkbar('inkomst från');
    const oppen = slag === 'procent' && till === '';
    if (!oppen && !HELTAL.test(till)) throw otolkbar('inkomst till');
    if (!HELTAL.test(kolumn1)) throw otolkbar('kolumn 1');
    rader.push({ slag, fran: Number(fran), till: oppen ? null : Number(till), kolumn1: Number(kolumn1) });
  });
  if (!rader.some((r) => r.slag === 'belopp')) throw new Error('källfilen saknar beloppsrader för tabell 30');
  if (!rader.some((r) => r.slag === 'procent')) throw new Error('källfilen saknar procentrader för tabell 30');
  return rader;
}

/** Källfilens text: BOM:en (EF BB BF) före rad 1 tas bort, resten är ASCII och avkodas som latin1. */
async function kallfilensText(): Promise<string> {
  const bytes = await kallfilensBytes();
  const harBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return bytes.subarray(harBom ? 3 : 0).toString('latin1');
}

/** Provets egen läsare av källfilen. Förväntade belopp tas härifrån, aldrig ur taxTable30.ts. */
async function lasKallfilen(): Promise<Kallfilsrad[]> {
  return tolkaKallfilen(await kallfilensText());
}

/** Kolumn 1 i hela kronor för den beloppsrad i källfilen som innehåller kronorna. */
function filBelopp(rader: readonly Kallfilsrad[], kronor: number): number {
  const traffar = rader.filter((r) => r.slag === 'belopp' && r.till !== null && kronor >= r.fran && kronor <= r.till);
  if (traffar.length !== 1) throw new Error(`källfilen har ${traffar.length} beloppsrader för ${kronor} kr, väntat exakt en`);
  return traffar[0]!.kolumn1;
}

/** Luckor och överlapp i tabellens intervall som text; tom lista när allt är sammanhängande från 1 kr. */
function luckorOchOverlapp(fasta: TaxTable['fixed'], procent: TaxTable['percent']): string[] {
  const fel: string[] = [];
  if (fasta.length === 0) fel.push('inga kronintervall');
  if (procent.length === 0) fel.push('inga procentrader');
  fasta.forEach(([fran, till], i) => {
    const forra = fasta[i - 1];
    if (i === 0 && fran !== 1) fel.push(`första kronintervallet börjar på ${fran} kr, inte 1 kr`);
    if (forra && fran !== forra[1] + 1) fel.push(`kronintervall ${i + 1} börjar på ${fran} kr, väntat ${forra[1] + 1} kr`);
    if (fran > till) fel.push(`kronintervall ${i + 1} har undre gräns ${fran} kr över övre ${till} kr`);
  });
  const sistaFasta = fasta[fasta.length - 1];
  procent.forEach(([fran, till], i) => {
    const forra = i === 0 ? sistaFasta : procent[i - 1];
    if (forra && fran !== forra[1] + 1) {
      fel.push(i === 0
        ? `första procentraden börjar på ${fran} kr, väntat ${forra[1] + 1} kr`
        : `procentrad ${i + 1} börjar på ${fran} kr, väntat ${forra[1] + 1} kr`);
    }
    const sist = i === procent.length - 1;
    if (till === 0 && !sist) fel.push(`procentrad ${i + 1} är öppen men inte sist`);
    if (till !== 0 && sist) fel.push('sista procentraden är inte öppen');
  });
  return fel;
}

/** Felet som fn kastar, eller undefined när den inte kastar. */
function fangaFel(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

let user: TestUser;
let companyId: string;
const auth = () => ({ Authorization: `Bearer ${user.token}` });
const co = () => `/api/companies/${companyId}`;

beforeAll(async () => {
  user = await registerUser('payrolltax');
  companyId = await createCompany(user.token, 'Tabell30 AB');
});

describe('Story 4.1 — källfilen', () => {
  it('F1 källfilen finns och bär sin sha256', async () => {
    const kallrad = await readFile(new URL('KALLA.md', KALLKATALOG), 'utf8');
    expect(kallradensVarde(kallrad, 'Fil')).toBe(KALLFIL_NAMN);
    expect(kallradensVarde(kallrad, 'Adress')).toBe(KALLFIL_ADRESS);
    expect(kallradensVarde(kallrad, 'sha256')).toBe(KALLFIL_SHA256);

    const bytes = await kallfilensBytes();
    expect(sha256(bytes), `${KALLFIL_NAMN} är inte filen som KALLA.md beskriver`).toBe(KALLFIL_SHA256);

    // Negativ kontroll: en enda ändrad byte ger en annan summa.
    const kopia = Buffer.from(bytes);
    kopia[0] = kopia[0]! ^ 0xff;
    expect(sha256(kopia)).not.toBe(KALLFIL_SHA256);
  });
});

describe('Story 4.1 — hela kolumn 1 ur källfilen', () => {
  let rader: Kallfilsrad[];
  let lagUser: TestUser;
  let lagCompanyId: string;

  beforeAll(async () => {
    rader = await lasKallfilen();
    lagUser = await registerUser('tabell30lag');
    lagCompanyId = await createCompany(lagUser.token, 'Tabell30 låga löner AB');
  });

  const beloppsrader = () => rader.filter((r) => r.slag === 'belopp');
  const procentrader = () => rader.filter((r) => r.slag === 'procent');

  it('F2 kronintervallen är sammanhängande från 1 kr, procentraderna tar vid utan lucka', () => {
    const tabell = taxTable(2026);
    expect(tabell, 'tabellåret 2026 saknas').toBeDefined();
    expect(luckorOchOverlapp(tabell!.fixed, tabell!.percent)).toEqual([]);

    // Negativa kontroller: en borttagen mittrad (lucka) och en övre gräns + 1 (överlapp).
    const mitt = Math.floor(tabell!.fixed.length / 2);
    const medLucka = tabell!.fixed.filter((_, i) => i !== mitt);
    const medOverlapp = tabell!.fixed.map((r, i) => (i === mitt ? ([r[0], r[1] + 1, r[2]] as const) : r));
    expect(luckorOchOverlapp(medLucka, tabell!.percent)).not.toEqual([]);
    expect(luckorOchOverlapp(medOverlapp, tabell!.percent)).not.toEqual([]);
  });

  it('F3 varje krona från 1 kr till sista kronintervallet ger filens belopp', async () => {
    const sistaKrona = beloppsrader()[beloppsrader().length - 1]!.till!;
    const vantat: number[] = [];
    for (let kronor = 1; kronor <= sistaKrona; kronor++) vantat.push(kronorToOre(filBelopp(rader, kronor)));
    const avvikelser: string[] = [];
    vantat.forEach((ore, i) => {
      const kronor = i + 1;
      const fatt = table30TaxOre(2026, kronorToOre(kronor));
      if (fatt !== ore) avvikelser.push(`${kronor} kr: väntat ${ore}, fick ${fatt}`);
    });
    expect(avvikelser.length, avvikelser.slice(0, 10).join('\n')).toBe(0);

    // Tabellens rader är filens rader, rad för rad (jämfört i kronor, som tabellen).
    const tabell = taxTable(2026)!;
    expect(tabell.fixed).toHaveLength(beloppsrader().length);
    expect(tabell.fixed.map((r) => [...r])).toEqual(beloppsrader().map((r) => [r.fran, r.till, r.kolumn1]));
    expect(tabell.percent.map((r) => [...r])).toEqual(procentrader().map((r) => [r.fran, r.till ?? 0, r.kolumn1]));

    // Negativ kontroll: första raden för tabell 30 (rad 568) kapad efter tecken 19,
    // före kolumn 1, kastar och namnger raden.
    const text = (await kallfilensText()).split('\n');
    text[567] = text[567]!.slice(0, 19);
    expect(() => tolkaKallfilen(text.join('\n'))).toThrow(/rad 568/);
  });

  it('F4 löner under 39 801 kr ger beloppet på källfilens rad', () => {
    for (const kronor of [1, 12_000, 25_000, 39_800]) {
      expect(table30TaxOre(2026, kronorToOre(kronor)), `${kronor} kr`).toBe(kronorToOre(filBelopp(rader, kronor)));
    }
  });

  it('F5 ett lönebesked på 25 000 kr får tabellens skatt genom åtgärden', async () => {
    const lagAuth = { Authorization: `Bearer ${lagUser.token}` };
    const emp = await api.post(`/api/companies/${lagCompanyId}/actions/create_employee`).set(lagAuth).send({
      name: 'Låg Lönsson', monthly_salary_ore: 2_500_000, tax_rate: 30,
    });
    expect(emp.status, JSON.stringify(emp.body)).toBe(200);
    const res = await api.post(`/api/companies/${lagCompanyId}/actions/create_payslip`).set(lagAuth).send({
      employee_id: emp.body.result.id, period: '2026-07',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const skatt = kronorToOre(filBelopp(rader, 25_000));
    expect(res.body.result.tax_source).toBe('table30');
    expect(res.body.result.tax_ore).toBe(skatt);
    expect(res.body.result.net_ore).toBe(2_500_000 - skatt);
  });

  it('F6 kommentaren i taxTable30.ts bär källan', async () => {
    const kalltext = await readFile(new URL('../src/domain/taxTable30.ts', import.meta.url), 'utf8');
    for (const krav of ['SKVFS 2025:20', 'tabell 30', 'kolumn 1', KALLFIL_NAMN, KALLFIL_ADRESS, KALLFIL_SHA256]) {
      expect(kalltext, krav).toContain(krav);
    }
  });

  it('tabellens gränser: 1 kr första intervallet, 39 801 och 80 000 som förut, 39 800 ur källfilen', () => {
    expect(table30TaxOre(2026, 39_801_00)).toBe(7_650_00);
    expect(table30TaxOre(2026, 80_000_00)).toBe(24_643_00);
    expect(table30TaxOre(2026, 39_800_00)).toBe(kronorToOre(filBelopp(rader, 39_800)));
    expect(table30TaxOre(2026, kronorToOre(1))).toBe(kronorToOre(filBelopp(rader, 1)));
  });

  it('computePayslipTax: tabell för 2026, fel för ett år utan tabell', () => {
    expect(computePayslipTax(56_500_00, 2026)).toEqual({ tax_ore: 12_943_00, tax_source: 'table30' });
    const fel = fangaFel(() => computePayslipTax(56_500_00, 2025));
    expect(fel).toBeInstanceOf(BadRequestError);
    expect((fel as BadRequestError).code).toBe('tax_table_missing');
    expect(computePayslipTax(30_000_00, 2026)).toEqual({ tax_ore: kronorToOre(filBelopp(rader, 30_000)), tax_source: 'table30' });
  });
});

describe('tabell 30 kolumn 1 (2026) — uppslag', () => {
  it('kontrollvärden ur kravet (kr → kr)', () => {
    expect(table30TaxOre(2026, 50_000_00)).toBe(10_650_00);
    expect(table30TaxOre(2026, 56_500_00)).toBe(12_943_00);
    expect(table30TaxOre(2026, 60_000_00)).toBe(14_643_00);
    expect(table30TaxOre(2026, 70_000_00)).toBe(19_643_00);
  });

  it('över kronintervallet: procentsats, öppet uppåt', () => {
    // 80 001–81 600: 31 %.
    expect(table30TaxOre(2026, 81_000_00)).toBe(Math.round(81_000 * 0.31) * 100);
    // Öppet uppåt (≥ 1 249 401): 49 %.
    expect(table30TaxOre(2026, 2_000_000_00)).toBe(Math.round(2_000_000 * 0.49) * 100);
  });

  it('årsversionering: 2025 saknar tabell → null', () => {
    expect(hasTaxTable(2026)).toBe(true);
    expect(hasTaxTable(2025)).toBe(false);
    expect(table30TaxOre(2025, 56_500_00)).toBeNull();
  });
});

describe('lönebesked med tabellskatt (action-lagret)', () => {
  let employeeId: string;

  it('anställd med 56 500 kr/mån och gammal platt sats 23 %', async () => {
    const res = await api.post(`${co()}/actions/create_employee`).set(auth()).send({
      name: 'David Testson', monthly_salary_ore: 5_650_000, tax_rate: 23, personnummer: '750301-9155',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    employeeId = res.body.result.id;
  });

  it('juli 2026: skatt 12 943 (tabell 30), netto 43 557, arbavg 17 752,30', async () => {
    const res = await api.post(`${co()}/actions/create_payslip`).set(auth()).send({ employee_id: employeeId, period: '2026-07' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.tax_ore).toBe(1_294_300);
    expect(res.body.result.net_ore).toBe(4_355_700);
    expect(res.body.result.employer_contribution_ore).toBe(1_775_230);
    expect(res.body.result.tax_source).toBe('table30');
  });

  it('manuell jämkning (tax_ore) går före tabellen och märks manual', async () => {
    const res = await api.post(`${co()}/actions/create_payslip`).set(auth()).send({
      employee_id: employeeId, period: '2026-08', tax_ore: 1_100_000,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.tax_ore).toBe(1_100_000);
    expect(res.body.result.net_ore).toBe(4_550_000);
    expect(res.body.result.tax_source).toBe('manual');
  });

  it('AGI-underlaget bygger på faktisk skatt och utan schablonvarning', async () => {
    const res = await api.post(`${co()}/actions/agi_declaration`).set(auth()).send({ period: '2026-07' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.summary.employee_tax_total_ore).toBe(1_294_300);
    expect(res.body.result.disclaimer).not.toContain('platt skattesats');
    expect(res.body.result.disclaimer).toContain('tabell 30');
  });

  it('AGI-XML visar 12 943 kr avdragen skatt', async () => {
    await api.patch(`${co()}`).set(auth()).send({ org_number: '556677-8899' });
    const res = await api.post(`${co()}/actions/generate_agi_file`).set(auth()).send({ period: '2026-07' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.xml).toContain('faltkod="001">12943<');
    expect(res.body.result.xml).toContain('faltkod="497">12943<');
  });

  it('omräkning rättar utkast med fel skatt men rör inte manuella jämkningar', async () => {
    // Simulera lönekörningens verkliga läge: utkast skapade med platt sats
    // (12 995) innan tabell 30 fanns.
    await withAdmin((admin) =>
      admin.query(
        `UPDATE payslips SET tax_ore = 1299500, net_ore = gross_ore - 1299500, tax_source = 'flat_rate'
         WHERE company_id = $1 AND period = '2026-07'`,
        [companyId],
      ));
    const res = await api.post(`${co()}/actions/recalculate_draft_payslips`).set(auth()).send({ from_period: '2026-03', to_period: '2026-12' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toHaveLength(1); // bara juli — augusti är manual och rörs inte
    expect(res.body.result[0].period).toBe('2026-07');
    expect(res.body.result[0].old_tax_ore).toBe(1_299_500);
    expect(res.body.result[0].new_tax_ore).toBe(1_294_300);

    const list = await api.post(`${co()}/actions/list_payslips`).set(auth()).send({ period: '2026-08' });
    expect(list.status).toBe(200);
    expect(list.body.result[0].tax_ore).toBe(1_100_000); // jämkningen orörd
  });

  it('bokförda lönebesked rörs inte av omräkningen', async () => {
    const fy = await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
    const slips = await api.post(`${co()}/actions/list_payslips`).set(auth()).send({ period: '2026-07' });
    const payslipId = slips.body.result[0].id;
    const req = await api.post(`${co()}/actions/book_payslip`).set(auth()).send({
      payslip_id: payslipId, fiscal_year_id: fy.id, payment_date: '2026-07-24',
    });
    expect(req.status, JSON.stringify(req.body)).toBe(202);
    const ok = await api.post(`${co()}/approvals/${req.body.approval.id}/approve`).set(auth()).send({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);

    // KRAV-1 (LOC-355): juli 2026 ligger före brytpunkten 2026-09 — kontant-
    // metodens två rader, oavsett att skatten kommer ur tabell 30.
    const lines = await withAdmin(async (admin) => (await admin.query(
      'SELECT account_number, debit_ore::text, credit_ore::text FROM voucher_lines WHERE voucher_id = $1 ORDER BY line_no',
      [ok.body.result.voucher_id],
    )).rows);
    expect(lines.map((l) => [l.account_number, Number(l.debit_ore), Number(l.credit_ore)])).toEqual([
      [7010, 4_355_700, 0],
      [1930, 0, 4_355_700],
    ]);

    const recalc = await api.post(`${co()}/actions/recalculate_draft_payslips`).set(auth()).send({});
    expect(recalc.status).toBe(200);
    expect(recalc.body.result).toHaveLength(0); // booked + manual → inget att räkna om
  });
});

describe('Story 4.1 — saknat tabellår', () => {
  let saknatUser: TestUser;
  let saknatCompanyId: string;
  let employeeId: string;
  const saknatAuth = () => ({ Authorization: `Bearer ${saknatUser.token}` });
  const saknatCo = () => `/api/companies/${saknatCompanyId}`;

  beforeAll(async () => {
    saknatUser = await registerUser('saknattabell');
    saknatCompanyId = await createCompany(saknatUser.token, 'Saknat tabellår AB');
    const res = await api.post(`${saknatCo()}/actions/create_employee`).set(saknatAuth()).send({
      name: 'Saknad Tabellsson', monthly_salary_ore: 5_650_000, tax_rate: 23,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    employeeId = res.body.result.id;
  });

  it('M1 computePayslipTax kastar tax_table_missing för 2025 och 2027', () => {
    for (const ar of [2025, 2027]) {
      const fel = fangaFel(() => computePayslipTax(5_650_000, ar));
      expect(fel, `${ar}`).toBeInstanceOf(BadRequestError);
      const badRequest = fel as BadRequestError;
      expect(badRequest.status).toBe(400);
      expect(badRequest.code).toBe('tax_table_missing');
      expect(badRequest.details).toEqual({ year: ar, table: 30 });
      expect(badRequest.message).toContain(String(ar));
      expect(badRequest.message).toContain('tabell 30');
    }
    // Negativ kontroll: året med tabell kastar inte.
    expect(computePayslipTax(5_650_000, 2026).tax_source).toBe('table30');
  });

  it('M2 create_payslip för ett år utan tabell ger 400 och inget lönebesked', async () => {
    const res = await api.post(`${saknatCo()}/actions/create_payslip`).set(saknatAuth()).send({
      employee_id: employeeId, period: '2025-06',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('tax_table_missing');
    expect(res.body.details.year).toBe(2025);

    const list = await api.post(`${saknatCo()}/actions/list_payslips`).set(saknatAuth()).send({ period: '2025-06' });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.result).toEqual([]);

    // Jämkningen är vägen för ett år utan tabell.
    const jamkad = await api.post(`${saknatCo()}/actions/create_payslip`).set(saknatAuth()).send({
      employee_id: employeeId, period: '2025-06', tax_ore: 1_299_500,
    });
    expect(jamkad.status, JSON.stringify(jamkad.body)).toBe(200);
    expect(jamkad.body.result.tax_source).toBe('manual');
    expect(jamkad.body.result.tax_ore).toBe(1_299_500);
    expect(jamkad.body.result.net_ore).toBe(4_350_500);
  });

  it('M3 omräkningen fäller hela körningen för ett utkast utan tabell', async () => {
    const juli = await api.post(`${saknatCo()}/actions/create_payslip`).set(saknatAuth()).send({
      employee_id: employeeId, period: '2026-07',
    });
    expect(juli.status, JSON.stringify(juli.body)).toBe(200);
    expect(juli.body.result.tax_source).toBe('table30');
    const juliSkatt = juli.body.result.tax_ore;

    // Som ett äldre utkast i driften: 2025-utkastet från M2 bär den platta satsen.
    await withAdmin((admin) => admin.query(
      `UPDATE payslips SET tax_source = 'flat_rate' WHERE company_id = $1 AND period = '2025-06'`,
      [saknatCompanyId],
    ));

    const res = await api.post(`${saknatCo()}/actions/recalculate_draft_payslips`).set(saknatAuth()).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('tax_table_missing');

    // Periodordningen gör att 2025-utkastet kastar innan någon rad skrivs.
    const rows = await withAdmin(async (admin) => (await admin.query<{ period: string; tax_ore: string; tax_source: string }>(
      'SELECT period, tax_ore::text, tax_source FROM payslips WHERE company_id = $1 ORDER BY period',
      [saknatCompanyId],
    )).rows);
    expect(rows.map((r) => [r.period, Number(r.tax_ore), r.tax_source])).toEqual([
      ['2025-06', 1_299_500, 'flat_rate'],
      ['2026-07', juliSkatt, 'table30'],
    ]);
  });

  it('M4 ett belopp utan rad ger tax_table_no_row', async () => {
    const res = await api.post(`${saknatCo()}/actions/create_payslip`).set(saknatAuth()).send({
      employee_id: employeeId, period: '2026-08', gross_ore: 49,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('tax_table_no_row');
    expect(res.body.details).toEqual({ year: 2026, gross_kr: 0 });
  });

  it('M5 den platta satsen finns inte kvar i lönetjänsten', async () => {
    const kalltext = await readFile(new URL('../src/services/payroll.ts', import.meta.url), 'utf8');
    expect(kalltext).not.toContain('flat_rate');
    expect(kalltext).not.toContain('fallbackRatePercent');
  });
});
