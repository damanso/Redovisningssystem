// Story 7.1 (FR-7, FR-26, NFR-6): underlaget väljs där signalen tänds och avgörs.
//
// Fyra risker, alla sådana som går sönder i tysthet:
//
//   1. **Ett rått id i formuläret.** David skriver in ett Message-ID för hand,
//      och ett felskrivet id blir ett underlag som ingen kan öppna. Formuläret
//      ska bara låta honom välja bland uppdragets länkade referenser.
//   2. **En lista och en kontroll som glider isär.** Det formuläret visar och det
//      åtgärden godtar är samma regel (`UNDERLAGSVILLKOR`), annars kan en post
//      visas som valbar och fällas, eller godtas utan att någonsin ha visats.
//   3. **En kopia av mejlets innehåll.** Signalen lagrar en pekare, aldrig en
//      kropp: kolumnlistorna är slutna och scheman strikta.
//   4. **Ett blockerande anrop vid rendering.** Signaler och Läget läser bara
//      egna tabeller; öppningsvägen är en sträng som byggs ur id:t.
//
// Lagren: tjänsten direkt (UL, i tenanttransaktion som användaren),
// åtgärdslagret genom REST (TV), vyn genom en inloggad webbsession (FV, NV) och
// källtexten (FB).
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import supertest from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import { withTenantTransaction } from '../src/db/tx.js';
import {
  kravUnderlagsreferens, listaUnderlagsreferenser, skapaReferens, type SkapaReferensInput,
} from '../src/services/uppdragReferens.js';

let user: TestUser;
let companyId = '';
let projektId = '';
let avtalId = '';
let annatAvtal = '';
let grannen: TestUser;
let grannbolag = '';
let grannavtal = '';

/** De tillåtna referenserna på avtalet, i den ordning listan ska ge dem. */
const ref = { kalender: '', mejl: '', svar: '', dokument: '' };
/** De fyra uteslutningarna. */
const ute = { registerkopia: '', utanforSparr: '', annatAvtal: '', grannbolag: '' };

const auth = (u: TestUser = user) => ({ Authorization: `Bearer ${u.token}` });

async function ok(bolag: string, u: TestUser, namn: string, kropp: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await api.post(`/api/companies/${bolag}/actions/${namn}`).set(auth(u)).send(kropp);
  expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body.result as Record<string, unknown>;
}

const tx = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  withTenantTransaction(user.userId, companyId, fn);

/** En referens som användaren länkar den, i egen transaktion så att skapelsetiden skiljer. */
async function lanka(bolag: string, u: TestUser, input: SkapaReferensInput): Promise<string> {
  return withTenantTransaction(u.userId, bolag, async (c) => (await skapaReferens(c, bolag, input)).id);
}

/** Händelsedatumet sätts av svepet i drift, aldrig av länkningen (Story 3.1). */
async function handelsedatum(id: string, datum: string): Promise<void> {
  await withAdmin((c) => c.query('UPDATE uppdrag_referens SET handelse_datum = $2 WHERE id = $1', [id, datum]));
}

const MEJL = {
  sort: 'mejl', extern_id: 'CAF-ul-mejl@mail.gmail.com', extern_nyckel: 'rfc822#message-id',
  extern_kalla: 'gmail:david@locollabs.com', titel_vid_lankning: 'Kan ni även ta fram en rapport?',
} as const;

beforeAll(async () => {
  user = await registerUser('signalunderlag');
  companyId = await createCompany(user.token, 'Locollabs AB');
  await createFiscalYear(companyId, auth(), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  projektId = (await ok(companyId, user, 'create_project', { name: 'NVR' })).id as string;
  avtalId = (await ok(companyId, user, 'create_contract', {
    project_id: projektId, name: 'NVR-001 leveranskontrakt', signed_date: '2026-09-01',
  })).id as string;
  const annatProjekt = (await ok(companyId, user, 'create_project', { name: 'Annat uppdrag' })).id as string;
  annatAvtal = (await ok(companyId, user, 'create_contract', {
    project_id: annatProjekt, name: 'Annat avtal', signed_date: '2026-09-01',
  })).id as string;

  // Uppdragets länkade referenser, en per transaktion.
  ref.mejl = await lanka(companyId, user, { contract_id: avtalId, ...MEJL });
  ref.kalender = await lanka(companyId, user, {
    contract_id: avtalId, sort: 'kalender', extern_id: 'ulkalender01', extern_nyckel: 'gcal#event',
    extern_kalla: 'gcal:david@locollabs.com', titel_vid_lankning: 'Styrgruppsmöte',
  });
  ref.svar = await lanka(companyId, user, {
    contract_id: avtalId, sort: 'mejl', extern_id: 'CAF-ul-svar@mail.gmail.com', extern_nyckel: 'rfc822#message-id',
    extern_kalla: 'gmail:david@locollabs.com',
  });
  ref.dokument = await lanka(companyId, user, {
    contract_id: avtalId, sort: 'drive', extern_id: '1ULdokumentAbc', extern_nyckel: 'drive#file',
    extern_kalla: 'drive:locollabs', titel_vid_lankning: 'Mötesanteckningar',
  });
  await handelsedatum(ref.kalender, '2026-09-15');
  await handelsedatum(ref.mejl, '2026-09-10');
  await handelsedatum(ref.svar, '2026-09-10');

  // Uteslutningarna: registerkopians köpost, en referens utanför spärrmappen,
  // en referens på ett annat avtal och en i ett grannbolag.
  ute.registerkopia = await withAdmin(async (c) => (await c.query<{ id: string }>(
    `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, ko_status)
     VALUES ($1, $2, 'drive', $3, 'registerkopia', 'drive:sparrmapp', 'koad') RETURNING id`,
    [companyId, avtalId, `registerkopia:${avtalId}`],
  )).rows[0]!.id);
  ute.utanforSparr = await lanka(companyId, user, {
    contract_id: avtalId, sort: 'drive', extern_id: '1ULutanforSparr', extern_nyckel: 'drive#file', extern_kalla: 'drive:locollabs',
  });
  await withAdmin((c) => c.query(`UPDATE uppdrag_referens SET status = 'utanfor_sparr' WHERE id = $1`, [ute.utanforSparr]));
  ute.annatAvtal = await lanka(companyId, user, {
    contract_id: annatAvtal, sort: 'mejl', extern_id: 'CAF-ul-annat@mail.gmail.com', extern_nyckel: 'rfc822#message-id',
    extern_kalla: 'gmail:david@locollabs.com',
  });

  grannen = await registerUser('signalunderlag-granne');
  grannbolag = await createCompany(grannen.token, 'Grannbolaget AB');
  await createFiscalYear(grannbolag, auth(grannen), { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
  const grannprojekt = (await ok(grannbolag, grannen, 'create_project', { name: 'Grannens uppdrag' })).id as string;
  grannavtal = (await ok(grannbolag, grannen, 'create_contract', {
    project_id: grannprojekt, name: 'Grannens avtal', signed_date: '2026-09-01',
  })).id as string;
  ute.grannbolag = await lanka(grannbolag, grannen, {
    contract_id: grannavtal, sort: 'mejl', extern_id: 'CAF-ul-granne@mail.gmail.com', extern_nyckel: 'rfc822#message-id',
    extern_kalla: 'gmail:granne@example.se',
  });
});

// ---------------------------------------------------------------------------
// Task 1: listan och kontrollen delar en regel
// ---------------------------------------------------------------------------

describe('UL underlagsreferenserna', () => {
  it('UL a listan ger avtalets mejl, kalenderpost och dokument med händelsedatum, nyast först och saknat datum sist', async () => {
    const lista = await tx((c) => listaUnderlagsreferenser(c, companyId, avtalId));
    // Kalenderposten (15/9) först, de två mejlen (10/9) i skapelseordning, dokumentet utan datum sist.
    expect(lista.map((r) => r.id)).toEqual([ref.kalender, ref.mejl, ref.svar, ref.dokument]);
    expect(lista.map((r) => r.sort)).toEqual(['kalender', 'mejl', 'mejl', 'drive']);
    expect(lista.map((r) => r.handelse_datum)).toEqual(['2026-09-15', '2026-09-10', '2026-09-10', null]);
    expect(lista[1]!.extern_id).toBe(MEJL.extern_id);
    expect(lista[1]!.titel_vid_lankning).toBe(MEJL.titel_vid_lankning);
  });

  it('UL b listan saknar köposten, referensen utanför spärrmappen, annat avtals och grannbolagets referens', async () => {
    const ids = (await tx((c) => listaUnderlagsreferenser(c, companyId, avtalId))).map((r) => r.id);
    for (const [namn, id] of Object.entries(ute)) {
      expect(id, namn).toMatch(/^[0-9a-f-]{36}$/);
      expect(ids, `${namn} står i listan`).not.toContain(id);
    }
  });

  it('UL c kontrollen godtar varje listad referens och fäller varje uteslutning och en okänd uuid med 400 underlag_okant', async () => {
    for (const id of Object.values(ref)) {
      expect(await tx((c) => kravUnderlagsreferens(c, companyId, avtalId, id))).toBe(id);
    }
    for (const [namn, id] of [...Object.entries(ute), ['okand', randomUUID()] as const]) {
      await expect(tx((c) => kravUnderlagsreferens(c, companyId, avtalId, id)), namn)
        .rejects.toMatchObject({ status: 400, code: 'underlag_okant' });
    }
  });
});

// ---------------------------------------------------------------------------
// Task 2: tänd och avgör tar referensens id
// ---------------------------------------------------------------------------

async function act(namn: string, kropp: Record<string, unknown>): Promise<{ status: number; body: Record<string, any> }> {
  return api.post(`/api/companies/${companyId}/actions/${namn}`).set(auth()).send(kropp) as never;
}

/** Bolagets rader som ägarrollen ser dem, förbi applikationslagret. */
async function rakna(): Promise<{ signaler: number; referenser: number; avgoranden: number; ko: number; tandaudit: number }> {
  return withAdmin(async (c) => (await c.query(`SELECT
    (SELECT count(*)::int FROM uppdrag_scopesignal WHERE company_id = $1) AS signaler,
    (SELECT count(*)::int FROM uppdrag_referens WHERE company_id = $1) AS referenser,
    (SELECT count(*)::int FROM uppdrag_scopeavgorande WHERE company_id = $1) AS avgoranden,
    (SELECT count(*)::int FROM action_approvals WHERE company_id = $1) AS ko,
    (SELECT count(*)::int FROM audit_log WHERE company_id = $1 AND action = 'action.executed'
       AND entity_id = 'tand_scopesignal') AS tandaudit`, [companyId])).rows[0]);
}

async function avgorandrader(signalId: string): Promise<{ lopnummer: number; avgorande: string; underlag_ref_id: string | null }[]> {
  return withAdmin(async (c) => (await c.query(
    'SELECT lopnummer, avgorande, underlag_ref_id FROM uppdrag_scopeavgorande WHERE signal_id = $1 ORDER BY lopnummer',
    [signalId],
  )).rows);
}

async function kolumner(tabell: string): Promise<string[]> {
  return withAdmin(async (c) => (await c.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY column_name`,
    [tabell],
  )).rows.map((r) => r.column_name));
}

describe('TV tänd och avgör med vald referens', () => {
  it('TV a tänd med det länkade mejlets id ger signalen mejlet som underlag utan att skriva eller ändra någon referens', async () => {
    const fore = await rakna();
    const mejlrad = async () => withAdmin(async (c) => (await c.query('SELECT * FROM uppdrag_referens WHERE id = $1', [ref.mejl])).rows[0]);
    const mejlFore = await mejlrad();

    const res = await act('tand_scopesignal', { contract_id: avtalId, fras: 'kan ni även', klausul: '5.4', underlag_ref_id: ref.mejl });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.underlag_ref_id).toBe(ref.mejl);
    const signal = await withAdmin(async (c) => (await c.query(
      'SELECT underlag_ref_id FROM uppdrag_scopesignal WHERE id = $1', [res.body.result.id],
    )).rows[0]);
    expect(signal).toEqual({ underlag_ref_id: ref.mejl });

    const efter = await rakna();
    expect(efter.referenser).toBe(fore.referenser);
    expect(efter.signaler).toBe(fore.signaler + 1);
    const mejlEfter = await mejlrad();
    expect(mejlEfter).toEqual(mejlFore);
    // Identiteten och datumet står i referensraden, aldrig i signalen.
    expect(mejlEfter.extern_id).toBe(MEJL.extern_id);
    expect(mejlEfter.extern_nyckel).toBe('rfc822#message-id');
    expect((await withAdmin(async (c) => (await c.query(
      'SELECT handelse_datum::text AS d FROM uppdrag_referens WHERE id = $1', [ref.mejl],
    )).rows[0])).d).toBe('2026-09-10');
  });

  it('TV b tänd med en utesluten referens ger 400 underlag_okant utan signalrad och utan auditrad', async () => {
    for (const [namn, id] of Object.entries(ute)) {
      const fore = await rakna();
      const res = await act('tand_scopesignal', { contract_id: avtalId, fras: 'kan ni även', underlag_ref_id: id });
      expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(res.body.error, namn).toBe('underlag_okant');
      expect(await rakna(), namn).toEqual(fore);
    }
  });

  it('TV c tänd med både underlag och underlag_ref_id ger 400 validation_error och skriver ingenting', async () => {
    const fore = await rakna();
    const res = await act('tand_scopesignal', {
      contract_id: avtalId, fras: 'kan ni även', underlag_ref_id: ref.mejl,
      underlag: { sort: 'mejl', extern_id: MEJL.extern_id, extern_nyckel: MEJL.extern_nyckel, extern_kalla: MEJL.extern_kalla },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('validation_error');
    expect(await rakna()).toEqual(fore);
  });

  it('TV d avgörandet tar valt underlag, och samma val på samma underlag ger 409 också med versaler', async () => {
    const s1 = (await act('tand_scopesignal', { contract_id: avtalId, fras: 'det borde väl gå att', underlag_ref_id: ref.mejl })).body.result.id as string;

    const a1 = await act('avgor_scopesignal', { signal_id: s1, avgjord: 'innanfor', underlag_ref_id: ref.kalender });
    expect(a1.status, JSON.stringify(a1.body)).toBe(200);
    expect(await avgorandrader(s1)).toEqual([{ lopnummer: 1, avgorande: 'innanfor', underlag_ref_id: ref.kalender }]);

    for (const id of [ref.kalender, ref.kalender.toUpperCase()]) {
      const igen = await act('avgor_scopesignal', { signal_id: s1, avgjord: 'innanfor', underlag_ref_id: id });
      expect(igen.status, `${id}: ${JSON.stringify(igen.body)}`).toBe(409);
      expect(igen.body.error).toBe('redan_avgjord');
    }
    expect(await avgorandrader(s1)).toHaveLength(1);

    const a2 = await act('avgor_scopesignal', { signal_id: s1, avgjord: 'innanfor', underlag_ref_id: ref.mejl });
    expect(a2.status, JSON.stringify(a2.body)).toBe(200);
    expect((await avgorandrader(s1))[1]).toEqual({ lopnummer: 2, avgorande: 'innanfor', underlag_ref_id: ref.mejl });

    // Utan val gäller signalens eget underlag (mejlet), som redan är senaste radens.
    const utan = await act('avgor_scopesignal', { signal_id: s1, avgjord: 'innanfor' });
    expect(utan.status, JSON.stringify(utan.body)).toBe(409);
    expect(utan.body.error).toBe('redan_avgjord');
    expect(await avgorandrader(s1)).toHaveLength(2);

    // Dagens beteende på en andra signal: utan val blir signalens underlag radens.
    const s2 = (await act('tand_scopesignal', { contract_id: avtalId, fras: 'en liten sak till', underlag_ref_id: ref.mejl })).body.result.id as string;
    const a3 = await act('avgor_scopesignal', { signal_id: s2, avgjord: 'innanfor' });
    expect(a3.status, JSON.stringify(a3.body)).toBe(200);
    expect(await avgorandrader(s2)).toEqual([{ lopnummer: 1, avgorande: 'innanfor', underlag_ref_id: ref.mejl }]);
  });

  it('TV e avgörandet med en utesluten referens ger 400 underlag_okant utan avgörandrad och utan köpost', async () => {
    const s = (await act('tand_scopesignal', { contract_id: avtalId, fras: 'bara en snabb' })).body.result.id as string;
    for (const [namn, id] of Object.entries(ute)) {
      const fore = await rakna();
      const res = await act('avgor_scopesignal', {
        signal_id: s, avgjord: 'utanfor', underlag_ref_id: id,
        tillagg: { contract_id: avtalId, code: 'T1', name: 'Tillägg', valid_from: '2026-10-01' },
      });
      expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(res.body.error, namn).toBe('underlag_okant');
      expect(await rakna(), namn).toEqual(fore);
    }
    expect(await avgorandrader(s)).toEqual([]);
  });

  it('TV f tabellerna har ingen kolumn för innehåll, och ett fält med innehåll fälls av scheman', async () => {
    expect(await kolumner('uppdrag_scopesignal')).toEqual([
      'avgjord', 'company_id', 'contract_id', 'created_at', 'eskalerad_nar', 'fras', 'id', 'klausul',
      'ledde_till_part_id', 'tand_av', 'tand_nar', 'underlag_ref_id',
    ]);
    expect(await kolumner('uppdrag_referens')).toEqual([
      'company_id', 'contract_id', 'created_at', 'extern_id', 'extern_kalla', 'extern_nyckel', 'forsok',
      'handelse_datum', 'hash_vid_lankning', 'id', 'ko_fel', 'ko_status', 'registerhash', 'registerkopia_id',
      'revision', 'senast_verifierad', 'sort', 'status', 'titel_vid_lankning',
    ]);
    expect(await kolumner('uppdrag_scopeavgorande')).toEqual([
      'avgjort_av', 'avgjort_nar', 'avgorande', 'company_id', 'contract_id', 'created_at', 'id', 'lopnummer',
      'overford', 'signal_id', 'tillagg_approval_id', 'underlag_ref_id',
    ]);
    const fore = await rakna();
    const s = (await act('tand_scopesignal', { contract_id: avtalId, fras: 'vi antog att det ingick' })).body.result.id as string;
    const innehall = 'Hej! Kan ni även ta fram en rapport över fakturorna?';
    const t = await act('tand_scopesignal', { contract_id: avtalId, fras: 'kan ni även', underlag_ref_id: ref.mejl, innehall });
    expect(t.status, JSON.stringify(t.body)).toBe(400);
    expect(t.body.error).toBe('validation_error');
    const a = await act('avgor_scopesignal', { signal_id: s, avgjord: 'innanfor', underlag_ref_id: ref.mejl, innehall });
    expect(a.status, JSON.stringify(a.body)).toBe(400);
    expect(a.body.error).toBe('validation_error');
    const efter = await rakna();
    expect({ ...efter, signaler: efter.signaler - 1, tandaudit: efter.tandaudit - 1 }).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// Task 3: formuläret på Signaler
// ---------------------------------------------------------------------------

const PASSWORD = 'mycket-hemligt-losen-123';
let ua: ReturnType<typeof supertest.agent>;
const FRASER: [string, string | null][] = [['kan ni även', '5.4'], ['medan ni ändå är inne i systemet', '5.4'], ['bara en snabb', null]];

const signalsidan = () => `/app/c/${companyId}/projects/${projektId}/signaler`;

async function sida(path: string): Promise<string> {
  const res = await ua.get(path);
  expect(res.status, `${path} gav ${res.status}`).toBe(200);
  return res.text;
}

/** Sidans formulär med sitt eget innehåll, i dokumentets ordning. */
function formular(html: string): { oppning: string; innehall: string }[] {
  return [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].map((m) => ({ oppning: m[1]!, innehall: m[2]! }));
}

/** Ett attributs värde i en tagg, eller null. */
const attr = (tagg: string, namn: string): string | null => new RegExp(`\\b${namn}="([^"]*)"`).exec(tagg)?.[1] ?? null;

/** Radiovalen för underlaget i ett stycke HTML: värdet och om det är förvalt. */
function radioval(stycke: string, formId?: string): { value: string; checked: boolean }[] {
  return [...stycke.matchAll(/<input\b[^>]*>/g)].map((m) => m[0])
    .filter((t) => attr(t, 'name') === 'underlag_ref_id' && attr(t, 'type') === 'radio'
      && (formId === undefined || attr(t, 'form') === formId))
    .map((t) => ({ value: attr(t, 'value') ?? '', checked: /\schecked\b/.test(t) }));
}

async function signalPaFras(fras: string): Promise<{ id: string; klausul: string | null; underlag_ref_id: string | null }[]> {
  return withAdmin(async (c) => (await c.query(
    'SELECT id, klausul, underlag_ref_id FROM uppdrag_scopesignal WHERE company_id = $1 AND fras = $2 ORDER BY created_at',
    [companyId, fras],
  )).rows);
}

const mejlvag = `https://mail.google.com/mail/u/0/#search/rfc822msgid%3A${encodeURIComponent(MEJL.extern_id)}`;

describe('FV formuläret', () => {
  beforeAll(async () => {
    await tx(async (client) => {
      for (const [i, [text, klausul]] of FRASER.entries()) {
        await client.query(
          `INSERT INTO uppdrag_scopelinje (company_id, contract_id, sort, text, klausul, ordning)
           VALUES ($1, $2, 'fras', $3, $4, $5)`,
          [companyId, avtalId, text, klausul, i],
        );
      }
    });
    ua = supertest.agent(app);
    const login = await ua.post('/app/login').type('form').send({ email: user.email, password: PASSWORD });
    expect([302, 303]).toContain(login.status);
  });

  it('FV a varje frasrad och den öppna signalens avgörande väljer underlaget bland avtalets referenser, aldrig som rått id', async () => {
    const tillatna = (await tx((c) => listaUnderlagsreferenser(c, companyId, avtalId))).map((r) => r.id);
    const s = (await act('tand_scopesignal', { contract_id: avtalId, fras: 'FV a kalender', underlag_ref_id: ref.kalender })).body.result.id as string;
    const html = await sida(signalsidan());

    expect(html).not.toContain('name="underlag_id"');
    expect(html).not.toContain('name="underlag_sort"');
    expect(html).not.toContain('name="underlag_kalla"');

    const tand = formular(html).filter((f) => f.innehall.includes('name="handling" value="tand"'));
    expect(tand).toHaveLength(FRASER.length);
    for (const f of tand) {
      expect(radioval(f.innehall)).toEqual([{ value: '', checked: true }, ...tillatna.map((id) => ({ value: id, checked: false }))]);
      expect(f.innehall).toContain('Utan underlag');
      expect(f.innehall).not.toMatch(/type="text"/);
      expect(f.innehall).toContain(`href="${mejlvag}"`);
      expect(f.innehall).toContain('href="https://drive.google.com/open?id=1ULdokumentAbc"');
      expect(f.innehall).toContain('händelse 2026-09-10');
      expect(f.innehall).toContain('datum saknas');
    }

    // Avgörandet: ett formulär med två knappar, och radiovalet kopplat till det med form=.
    const formId = `tillagg-${s}`;
    const avgor = formular(html).find((f) => attr(f.oppning, 'id') === formId);
    expect(avgor, 'avgörformuläret saknas').toBeDefined();
    expect([...avgor!.innehall.matchAll(/<button\b[^>]*\bname="avgjord"[^>]*>/g)].map((m) => attr(m[0], 'value')))
      .toEqual(['innanfor', 'utanfor']);
    expect(radioval(html, formId)).toEqual(tillatna.map((id) => ({ value: id, checked: id === ref.kalender })));
  });

  it('FV b tänd via formuläret tar den valda referensen, och ett tillverkat rått id läses aldrig', async () => {
    const posta = (kropp: Record<string, string>) => ua.post(signalsidan()).type('form').send({ handling: 'tand', contract_id: avtalId, ...kropp });

    const a = await posta({ fras: 'FV b vald', underlag_ref_id: ref.dokument });
    expect(a.status).toBe(302);
    expect(a.headers.location).toBe(signalsidan());
    expect((await signalPaFras('FV b vald')).map((r) => r.underlag_ref_id)).toEqual([ref.dokument]);

    const b = await posta({ fras: 'FV b tom', underlag_ref_id: '' });
    expect(b.status).toBe(302);
    expect(b.headers.location).toBe(signalsidan());
    expect((await signalPaFras('FV b tom')).map((r) => r.underlag_ref_id)).toEqual([null]);

    const fore = await rakna();
    const c = await posta({ fras: 'FV b tillverkat', underlag_id: 'CAF-tillverkat@mail.gmail.com', underlag_sort: 'mejl', underlag_kalla: 'gmail:x' });
    expect(c.status).toBe(302);
    expect((await signalPaFras('FV b tillverkat')).map((r) => r.underlag_ref_id)).toEqual([null]);
    expect((await rakna()).referenser).toBe(fore.referenser);
  });

  it('FV c avgör via formuläret tar valt underlag, och Innanför läser aldrig tilläggsfälten', async () => {
    const s1 = (await act('tand_scopesignal', { contract_id: avtalId, fras: 'FV c ett', underlag_ref_id: ref.mejl })).body.result.id as string;
    const a = await ua.post(signalsidan()).type('form').send({ handling: 'avgor', signal_id: s1, avgjord: 'innanfor', underlag_ref_id: ref.kalender });
    expect(a.status).toBe(302);
    expect(a.headers.location).toBe(signalsidan());
    expect(await avgorandrader(s1)).toEqual([{ lopnummer: 1, avgorande: 'innanfor', underlag_ref_id: ref.kalender }]);

    const s2 = (await act('tand_scopesignal', { contract_id: avtalId, fras: 'FV c två', underlag_ref_id: ref.mejl })).body.result.id as string;
    const fore = await rakna();
    const b = await ua.post(signalsidan()).type('form').send({
      handling: 'avgor', signal_id: s2, avgjord: 'innanfor', underlag_ref_id: '', tillagg_contract_id: avtalId,
      tillagg_code: '2B', tillagg_name: 'Fas 2B', tillagg_valid_from: '2026-10-01', tillagg_change_reason: '', tillagg_cap_hours: '8',
    });
    expect(b.status).toBe(302);
    expect(b.headers.location).toBe(signalsidan());
    expect(await avgorandrader(s2)).toEqual([{ lopnummer: 1, avgorande: 'innanfor', underlag_ref_id: ref.mejl }]);
    expect((await rakna()).ko).toBe(fore.ko);
  });

  it('FV d varje fras står med frasen, klausulen och avtalet som dolda fält, och formulärets värden tänder exakt den', async () => {
    const html = await sida(signalsidan());
    const tand = formular(html).filter((f) => f.innehall.includes('name="handling" value="tand"'));
    const dolda = tand.map((f) => {
      const falt = Object.fromEntries([...f.innehall.matchAll(/<input\b[^>]*>/g)].map((m) => m[0])
        .filter((t) => ['fras', 'klausul', 'contract_id'].includes(attr(t, 'name') ?? ''))
        .map((t) => {
          expect(attr(t, 'type'), t).toBe('hidden');
          return [attr(t, 'name')!, attr(t, 'value')!];
        }));
      return falt;
    });
    expect(dolda).toEqual(FRASER.map(([text, klausul]) => ({ fras: text, contract_id: avtalId, ...(klausul ? { klausul } : {}) })));

    const fore = (await signalPaFras('medan ni ändå är inne i systemet')).length;
    const res = await ua.post(signalsidan()).type('form').send({ handling: 'tand', ...dolda[1] });
    expect(res.status).toBe(302);
    const efter = await signalPaFras('medan ni ändå är inne i systemet');
    expect(efter).toHaveLength(fore + 1);
    expect(efter[efter.length - 1]!.klausul).toBe('5.4');
  });
});

describe('NV visningen utan externa anrop', () => {
  it('NV a Signaler och Läget renderas utan ett enda anrop ut, och Signaler visar mejlets öppningsväg', async () => {
    let anrop = 0;
    vi.stubGlobal('fetch', () => {
      anrop += 1;
      throw new Error('ingen utgång vid rendering');
    });
    try {
      const signalhtml = await sida(signalsidan());
      expect(signalhtml).toContain(`href="${mejlvag}"`);
      await sida(`/app/c/${companyId}/projects/${projektId}/laget`);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(anrop).toBe(0);
  });
});

describe('FB tjänstfilerna bär company_id', () => {
  /** Mallarna inom backticks som når en `uppdrag_*`-tabell utan `company_id` (Hermes flerbolag, regel 5). */
  const utanBolag = (text: string): string[] => (text.match(/`[^`]*`/g) ?? [])
    .filter((mall) => /\b(?:from|into|update)\s+uppdrag_/i.test(mall) && !mall.includes('company_id'));

  it('FB a varje SQL-mall mot uppdrag_* i modulens tjänstfiler bär company_id', async () => {
    // Negativ kontroll: regeln fäller en planterad sats utan bolag och släpper samma sats med.
    expect(utanBolag('const q = `SELECT 1 FROM uppdrag_referens WHERE id = $1`;')).toHaveLength(1);
    expect(utanBolag('const q = `SELECT 1 FROM uppdrag_referens WHERE id = $1 AND company_id = $2`;')).toEqual([]);

    const katalog = new URL('../src/services/', import.meta.url);
    const filer = (await readdir(katalog)).filter((f) => f.startsWith('uppdrag') && f.endsWith('.ts'));
    expect(filer.length).toBeGreaterThan(10);
    const utan: string[] = [];
    for (const fil of filer) {
      for (const mall of utanBolag(await readFile(new URL(fil, katalog), 'utf8'))) utan.push(`${fil}: ${mall.slice(0, 80)}`);
    }
    expect(utan).toEqual([]);
  });
});
