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
//   5. **Ett avgörandes underlag läst ur signalen.** Sedan avgörandet kan vila
//      på ett annat underlag än signalen tändes på är signalens underlag inte
//      längre avgörandets. Varje läsväg som visar eller fryser ett avgörandes
//      underlag läser det ur avgörandet (granskningens uppföljning, AU).
//
// Lagren: tjänsten direkt (UL, i tenanttransaktion som användaren),
// åtgärdslagret genom REST (TV, AU), vyn genom en inloggad webbsession (FV, NV,
// AU) och källtexten (FB).
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import supertest from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { api, app, createCompany, createFiscalYear, registerUser, withAdmin, type TestUser } from './helpers.js';
import { artikel } from './undantagsvynRigg.js';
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

// ---------------------------------------------------------------------------
// Granskningens uppföljning: avgörandets underlag följer avgörandet
// ---------------------------------------------------------------------------

/** Referensernas id i ett stycke HTML, i dokumentets ordning (`referensvisning` skriver `data-referens`). */
const referenserI = (stycke: string): string[] => [...stycke.matchAll(/data-referens="([^"]+)"/g)].map((m) => m[1]!);

/**
 * Frasens rad i tabellen Avgjorda: hela raden, underlagscellen och raderna
 * «Tidigare:» i sidans ordning (närmast föregående överst).
 */
function avgjordRad(html: string, fras: string): { rad: string; underlag: string; tidigare: string[] } {
  const tabell = html.slice(html.indexOf('>Avgjorda</h2>'));
  // Taggarna bär attribut som läggs till efter renderingen (`role`), så mönstren tål dem.
  const rubriker = [...(/<thead\b[^>]*>([\s\S]*?)<\/thead>/.exec(tabell)?.[1] ?? '').matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)]
    .map((m) => m[1]!.trim());
  expect(rubriker).toContain('Underlag');
  const rad = [...tabell.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]!).find((r) => r.includes(`”${fras}”`));
  expect(rad, `raden för ”${fras}” saknas i Avgjorda`).toBeDefined();
  const celler = [...rad!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]!);
  return {
    rad: rad!,
    underlag: celler[rubriker.indexOf('Underlag')]!,
    tidigare: [...rad!.matchAll(/<div\b[^>]*>\s*Tidigare:([\s\S]*?)<\/div>/g)].map((m) => m[1]!),
  };
}

/** Undantagsvyns post för köposten genom REST (`las_undantag`), som David och Hermes läser den. */
async function undantagspost(approvalId: string): Promise<{ kallor: { lage: string; varde: { typ: string; referens_id?: string }[] | null } }> {
  const res = await api.post(`/api/companies/${companyId}/actions/las_undantag`).set(auth()).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const post = (res.body.result.poster as { id: string }[]).find((p) => p.id === approvalId);
  expect(post, `posten ${approvalId} saknas i undantagsvyn`).toBeDefined();
  return post as never;
}
const postensReferenser = async (approvalId: string): Promise<string[]> => {
  const { kallor } = await undantagspost(approvalId);
  expect(kallor.lage).toBe('last');
  return (kallor.varde ?? []).filter((k) => k.typ === 'referens').map((k) => k.referens_id!);
};

describe('AU avgörandets underlag följer avgörandet', () => {
  const tandAU = async (fras: string, underlagRefId?: string): Promise<string> => {
    const res = await act('tand_scopesignal', { contract_id: avtalId, fras, ...(underlagRefId ? { underlag_ref_id: underlagRefId } : {}) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.result.id as string;
  };
  const avgorAU = async (signalId: string, kropp: Record<string, unknown>): Promise<Record<string, any>> => {
    const res = await act('avgor_scopesignal', { signal_id: signalId, ...kropp });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.result;
  };
  const tillagg = (code: string) => ({ contract_id: avtalId, code, name: `Tillägg ${code}`, valid_from: '2026-10-01' });
  /** Köposterna ur AU b, som AU c godkänner: köpost, signal och det underlag förslaget bär. */
  const koade: { kopost: string; signal: string; underlag: string }[] = [];

  beforeAll(async () => {
    // Ett tillägg kan bara godkännas på ett avtal med en första version (AU c).
    const res = await act('upsert_contract_part', {
      change_reason: 'avtal', contract_id: avtalId, code: '2A', name: 'Fas 2A', cap_hours: 32, cap_confirmed: true, valid_from: '2026-09-01',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const godkand = await api.post(`/api/companies/${companyId}/approvals/${res.body.approval.id as string}/approve`).set(auth()).send({});
    expect(godkand.status, JSON.stringify(godkand.body)).toBe(200);
  });

  it('AU a Avgjorda visar varje avgörandes eget underlag, det senaste i underlagscellen och de tidigare på sina rader', async () => {
    // Signalens underlag, avgörandena i ordning med valt underlag (utan = signalens), och varje avgörandes underlag.
    const fall: { fras: string; signal?: string; val: [string, string | undefined][]; vantat: (string | null)[] }[] = [
      // Tänd på mejlet, avgjord två gånger på andra referenser: mejlet står inte på raden.
      { fras: 'AU a ett', signal: ref.mejl, val: [['innanfor', ref.kalender], ['utanfor', ref.dokument]], vantat: [ref.kalender, ref.dokument] },
      // Tänd utan underlag, avgjord på en referens.
      { fras: 'AU a två', val: [['innanfor', ref.svar]], vantat: [ref.svar] },
      // Tänd på mejlet, avgjord utan val: signalens eget underlag.
      { fras: 'AU a tre', signal: ref.mejl, val: [['innanfor', undefined]], vantat: [ref.mejl] },
      // Utan underlag hela vägen.
      { fras: 'AU a fyra', val: [['innanfor', undefined]], vantat: [null] },
      // Det tidigare avgörandet på en annan referens, det senaste på signalens eget.
      { fras: 'AU a fem', signal: ref.kalender, val: [['innanfor', ref.mejl], ['utanfor', undefined]], vantat: [ref.mejl, ref.kalender] },
      // Tre avgöranden på tre olika referenser, ingen av dem signalens.
      { fras: 'AU a sex', signal: ref.svar, val: [['utanfor', ref.dokument], ['innanfor', ref.kalender], ['utanfor', ref.mejl]],
        vantat: [ref.dokument, ref.kalender, ref.mejl] },
    ];
    for (const f of fall) {
      const s = await tandAU(f.fras, f.signal);
      for (const [avgjord, underlagRefId] of f.val) {
        await avgorAU(s, { avgjord, ...(underlagRefId ? { underlag_ref_id: underlagRefId } : {}) });
      }
      // Raderna själva bär avgörandets underlag; frågan är vad sidan visar.
      expect((await avgorandrader(s)).map((r) => r.underlag_ref_id), f.fras).toEqual(f.vantat);
    }

    const html = await sida(signalsidan());
    for (const f of fall) {
      const { rad, underlag, tidigare } = avgjordRad(html, f.fras);
      const senaste = f.vantat[f.vantat.length - 1]!;
      const tidigareVantat = f.vantat.slice(0, -1).reverse();
      expect(referenserI(underlag), `${f.fras}: underlagscellen`).toEqual(senaste ? [senaste] : []);
      if (!senaste) expect(underlag, f.fras).toContain('—');
      expect(tidigare, `${f.fras}: raderna Tidigare`).toHaveLength(tidigareVantat.length);
      tidigare.forEach((t, i) => {
        const v = tidigareVantat[i]!;
        expect(referenserI(t), `${f.fras}: Tidigare ${i + 1}`).toEqual(v ? [v] : []);
        if (!v) expect(t, f.fras).toContain('utan underlag');
      });
      // Raden visar exakt avgörandenas underlag och inget annat — inte signalens, när inget avgörande vilar på det.
      expect(referenserI(rad), `${f.fras}: hela raden`).toEqual([...tidigareVantat, senaste].filter((v): v is string => v !== null));
    }
  });

  it('AU b undantagsvyn visar förslagets källreferens ur avgörandet som köade det, och senare avgöranden byter den inte', async () => {
    // Tänd på mejlet, Utanför på kalenderposten med tillägg: förslaget vilar på kalenderposten.
    const s1 = await tandAU('AU b ett', ref.mejl);
    const q1 = (await avgorAU(s1, { avgjord: 'utanfor', underlag_ref_id: ref.kalender, tillagg: tillagg('AU1') })).tillagg_godkannande;
    expect(q1.redan_koad).toBe(false);
    expect(await postensReferenser(q1.id), 'ett: direkt efter köningen').toEqual([ref.kalender]);
    // Två senare avgöranden på andra referenser, det andra med ett tillägg som inte köas: förslaget står kvar på kalenderposten.
    await avgorAU(s1, { avgjord: 'innanfor', underlag_ref_id: ref.dokument });
    const igen = (await avgorAU(s1, { avgjord: 'utanfor', underlag_ref_id: ref.svar, tillagg: tillagg('AU1b') })).tillagg_godkannande;
    expect(igen).toMatchObject({ id: q1.id, redan_koad: true });
    expect(await postensReferenser(q1.id), 'ett: efter senare avgöranden').toEqual([ref.kalender]);
    koade.push({ kopost: q1.id, signal: s1, underlag: ref.kalender });

    // Tänd utan underlag, Utanför på dokumentet med tillägg.
    const s2 = await tandAU('AU b två');
    const q2 = (await avgorAU(s2, { avgjord: 'utanfor', underlag_ref_id: ref.dokument, tillagg: tillagg('AU2') })).tillagg_godkannande;
    expect(await postensReferenser(q2.id), 'två').toEqual([ref.dokument]);
    koade.push({ kopost: q2.id, signal: s2, underlag: ref.dokument });

    // Tänd på mejlet, Utanför utan val: avgörandet vilar på signalens eget underlag.
    const s3 = await tandAU('AU b tre', ref.mejl);
    const q3 = (await avgorAU(s3, { avgjord: 'utanfor', tillagg: tillagg('AU3') })).tillagg_godkannande;
    expect(await postensReferenser(q3.id), 'tre').toEqual([ref.mejl]);

    // En köpost som inget avgörande köat (direkt med signal_id): signalens underlag, också sedan ett
    // avgörande på en annan referens funnit den redan köad.
    const s4 = await tandAU('AU b fyra', ref.kalender);
    const direkt = await act('andra_baseline', { ...tillagg('AU4'), change_reason: 'Tilläggsavtal ur API', signal_id: s4 });
    expect(direkt.status, JSON.stringify(direkt.body)).toBe(202);
    const q4 = direkt.body.approval.id as string;
    expect((await avgorAU(s4, { avgjord: 'utanfor', underlag_ref_id: ref.mejl, tillagg: tillagg('AU4') })).tillagg_godkannande)
      .toMatchObject({ id: q4, redan_koad: true });
    expect(await postensReferenser(q4), 'fyra').toEqual([ref.kalender]);
    koade.push({ kopost: q4, signal: s4, underlag: ref.kalender });

    // Vyn David svarar i visar samma källa som läsvägen.
    const html = await sida(`/app/c/${companyId}/uppdrag`);
    for (const [kopost, vantat] of [[q1.id, ref.kalender], [q2.id, ref.dokument], [q3.id, ref.mejl], [q4, ref.kalender]] as const) {
      const post = artikel(html, kopost);
      expect(post, `posten ${kopost} saknas i vyn`).not.toBeNull();
      expect(referenserI(post!), kopost).toEqual([vantat]);
    }
  });

  it('AU c ja fryser beslutet med förslagets källreferens, aldrig signalens eller ett senare avgörandes', async () => {
    expect(koade).toHaveLength(3);
    for (const k of koade) {
      const res = await api.post(`/api/companies/${companyId}/approvals/${k.kopost}/approve`).set(auth()).send({});
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const kallor = await withAdmin(async (c) => (await c.query<{ kallor: unknown }>(
        `SELECT underlag->'kallor' AS kallor FROM uppdrag_beslut WHERE approval_id = $1`, [k.kopost],
      )).rows.map((r) => r.kallor));
      expect(kallor, k.kopost).toEqual([[{ typ: 'scopesignal', id: k.signal }, { typ: 'referens', id: k.underlag }]]);
    }
  });
});
