// Story 7.1 (FR-7, FR-42, B-5): eskaleringen av en scopesignal förbereder ett utkast
// till styrgruppen, som David själv läser och skickar.
//
// Riskerna, alla sådana som annars går sönder i tysthet:
//
//   1. **Ett utkast som skickas.** Redovisningen har ingen sändande väg; utkastet
//      lagras, visas och lämnas till Hermes utkastmapp, och ingenting går ut.
//   2. **Ett andra utkast för samma signal.** En upprepad eskalering ska inte ge en
//      ny markör: då vet ingen vilket utskick som hör till vilken eskalering.
//   3. **En markör som krockar med nej-utkastens.** `-E` och `-B` är skilda serier,
//      och den avslutande hakparentesen gör att `-E1` aldrig är en del av `-E12`.
//   4. **Ett villkor som ingen sagt.** Texten är en fast mall med bara signalens
//      egna värden; inget löfte och inget villkor läggs till.
//   5. **En eskalering utan spår.** Stämpeln, utkastet, löpnumret och auditraden
//      skrivs i samma transaktion, eller inte alls.
//
// Lagren: de rena reglerna (ER, WV a), katalogen och tabellen som `app` (EM),
// åtgärdslagret genom REST (ES, MF), svepets arbetslista (EO), vyerna genom en
// inloggad webbsession (WV) och dokumenten (DK). Förväntningarna byggs ur raderna
// som ägarrollen läst dem och ur provets egna bokstavliga strängar, aldrig genom att
// anropa koden som prövas, utom de rena funktionerna som prövas mot bokstavliga värden.
import { readFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { withAdmin } from './helpers.js';
import { act, nyttBolag, sida, type Bolag } from './undantagsvynRigg.js';
import { iltUppdrag, ovrigtFraga, svepa, type Ilt } from './ovrigtRigg.js';
import { blocktext, kundIlt, nej, projektnummer } from './utkastRigg.js';
import { beslutForKalla } from './kompletteringRigg.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { skapaReferens } from '../src/services/uppdragReferens.js';
import { listaOppnaUtkast } from '../src/services/uppdragSvep.js';
import { isoVecka, nastaTorsdag, signalveckor } from '../src/lib/signalvecka.js';
import {
  ESKALERING_MARKOR, eskaleringAmne, eskaleringMarkor, eskaleringMottagare, eskaleringText,
} from '../src/lib/eskaleringsutkast.js';

const TABELL = 'uppdrag_eskaleringsutkast';

/** En signal tänd som människa; ger dess id. */
async function tand(b: Bolag, contractId: string, kropp: Record<string, unknown> = {}): Promise<string> {
  const res = await act(b, 'tand_scopesignal', { contract_id: contractId, fras: 'kan ni även', klausul: '5.4', ...kropp });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result.id as string;
}

/** En rad i tabellen som bolagets användare med rollen app skriver den. */
function skrivSomApp(b: Bolag, rad: { contractId: string; signalId: string; markor: string; amne?: string }) {
  return withTenantTransaction(b.user.userId, b.id, (c) => c.query(
    `INSERT INTO uppdrag_eskaleringsutkast (company_id, contract_id, signal_id, utkast, markor)
     VALUES ($1, $2, $3, $4::jsonb, $5)`,
    [b.id, rad.contractId, rad.signalId,
      JSON.stringify({ mottagare: null, amne: rad.amne ?? `Scopefråga ${rad.markor}`, text: 'Text' }), rad.markor],
  ));
}

// ---------------------------------------------------------------------------
// Task 4: utkastets regler och tabellen
// ---------------------------------------------------------------------------

describe('ER utkastets regler (ren)', () => {
  it('ER a markören är [ref U<nummer>-E<löpnummer>] och kastar för allt som inte är två positiva heltal', () => {
    expect(eskaleringMarkor(12, 3)).toBe('[ref U12-E3]');
    for (const fel of [0, -1, 1.5, Number.NaN]) {
      expect(() => eskaleringMarkor(fel, 3), `projektnummer ${fel}`).toThrow();
      expect(() => eskaleringMarkor(12, fel), `löpnummer ${fel}`).toThrow();
    }
    expect(ESKALERING_MARKOR.test('[ref U12-E3]')).toBe(true);
    expect(ESKALERING_MARKOR.test('[ref U12-B3]')).toBe(false);
  });

  it('ER b ämnet och texten är exakt mallen för tre indata, med tio rader', () => {
    expect(eskaleringAmne({ projektnummer: 12, datum: '2026-11-24', markor: '[ref U12-E3]' }))
      .toBe('Scopefråga till styrgruppen, uppdrag 12, signal den 2026-11-24 [ref U12-E3]');

    const fall: [Parameters<typeof eskaleringText>[0], string][] = [
      [{ fras: '  kan ni även  ', klausul: ' 5.4 ', datum: '2026-11-24',
        underlag: { sort: 'mejl', titel: 'Kan ni även ta fram en rapport?', handelse_datum: '2026-11-20' } },
      ['Hej,', '', 'Jag lyfter en fråga om uppdragets omfattning till styrgruppen.', '',
        'Det som sades: ”kan ni även”', 'Kontraktets klausul: 5.4',
        'Underlag: mejl ”Kan ni även ta fram en rapport?”, 2026-11-20', 'Signalen tändes den 2026-11-24.', '',
        'Vänliga hälsningar'].join('\n')],
      [{ fras: 'medan ni ändå är inne i systemet', klausul: null, datum: '2026-11-25',
        underlag: { sort: 'kalender', titel: null, handelse_datum: null } },
      ['Hej,', '', 'Jag lyfter en fråga om uppdragets omfattning till styrgruppen.', '',
        'Det som sades: ”medan ni ändå är inne i systemet”', 'Kontraktets klausul: anges inte i signalen',
        'Underlag: kalenderpost, datum saknas', 'Signalen tändes den 2026-11-25.', '',
        'Vänliga hälsningar'].join('\n')],
      [{ fras: 'bara en snabb', klausul: '  ', datum: '2026-11-26', underlag: null },
      ['Hej,', '', 'Jag lyfter en fråga om uppdragets omfattning till styrgruppen.', '',
        'Det som sades: ”bara en snabb”', 'Kontraktets klausul: anges inte i signalen',
        'Underlag: inget underlag är fäst vid signalen', 'Signalen tändes den 2026-11-26.', '',
        'Vänliga hälsningar'].join('\n')],
    ];
    for (const [indata, vantat] of fall) {
      const text = eskaleringText(indata);
      expect(text).toBe(vantat);
      expect(text.split('\n')).toHaveLength(10);
    }
    expect(eskaleringText({ fras: 'x', klausul: null, datum: '2026-11-26', underlag: { sort: 'drive', titel: 'Protokoll', handelse_datum: '2026-11-01' } })
      .split('\n')[6]).toBe('Underlag: dokument ”Protokoll”, 2026-11-01');
  });

  it('ER c mottagaren är kontraktets eskalering när den är en e-postadress, annars saknad', () => {
    expect(eskaleringMottagare('styrgrupp@nvr.example')).toBe('styrgrupp@nvr.example');
    for (const fel of ['Eva Larsson (VD)', '', null]) expect(eskaleringMottagare(fel), String(fel)).toBeNull();
  });
});

/** Katalogens bild av tabellen, som ägarrollen läser den. */
async function katalog() {
  return withAdmin(async (c) => ({
    kolumner: (await c.query(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1 ORDER BY column_name`, [TABELL])).rows,
    villkor: (await c.query(
      `SELECT conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = $1::regclass AND contype IN ('p', 'f', 'u', 'c') ORDER BY conname`, [TABELL])).rows,
    rls: (await c.query('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass', [TABELL])).rows[0],
    policyer: (await c.query(
      'SELECT policyname, cmd, qual, with_check FROM pg_policies WHERE tablename = $1 ORDER BY policyname', [TABELL])).rows,
    rattigheter: (await c.query(
      `SELECT privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'app' AND table_name = $1 ORDER BY privilege_type`, [TABELL])).rows.map((r) => r.privilege_type),
    triggrar: (await c.query(
      'SELECT tgname FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname', [TABELL])).rows.map((r) => r.tgname),
    kommentar: (await c.query("SELECT obj_description($1::regclass, 'pg_class') AS k", [TABELL])).rows[0]!.k as string | null,
  }));
}

describe('EM tabellen', () => {
  let b: Bolag;
  let ilt: Ilt;
  let grannen: Bolag;
  let grannilt: Ilt;

  beforeAll(async () => {
    b = await nyttBolag('Eskaleringstabellen AB');
    ilt = await iltUppdrag(b);
    grannen = await nyttBolag('Eskaleringstabellens granne AB');
    grannilt = await iltUppdrag(grannen);
  }, 120_000);

  it('EM a katalogen: kolumner, villkor, RLS, policyer, rättigheter, trigger och kategori', async () => {
    const k = await katalog();
    expect(k.kolumner).toEqual([
      { column_name: 'company_id', data_type: 'uuid', is_nullable: 'NO' },
      { column_name: 'contract_id', data_type: 'uuid', is_nullable: 'NO' },
      { column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
      { column_name: 'id', data_type: 'uuid', is_nullable: 'NO' },
      { column_name: 'markor', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'signal_id', data_type: 'uuid', is_nullable: 'NO' },
      { column_name: 'utkast', data_type: 'jsonb', is_nullable: 'NO' },
    ]);
    expect(k.villkor.map((v) => [v.conname, v.contype])).toEqual([
      ['uppdrag_eskaleringsutkast_amne_bar_markor', 'c'],
      ['uppdrag_eskaleringsutkast_company_id_fkey', 'f'],
      ['uppdrag_eskaleringsutkast_contract_fk', 'f'],
      ['uppdrag_eskaleringsutkast_form', 'c'],
      ['uppdrag_eskaleringsutkast_markor_form', 'c'],
      ['uppdrag_eskaleringsutkast_markor_uk', 'u'],
      ['uppdrag_eskaleringsutkast_pkey', 'p'],
      ['uppdrag_eskaleringsutkast_signal_fk', 'f'],
      ['uppdrag_eskaleringsutkast_signal_uk', 'u'],
    ]);
    const def = Object.fromEntries(k.villkor.map((v) => [v.conname, v.def as string]));
    expect(def.uppdrag_eskaleringsutkast_contract_fk).toBe('FOREIGN KEY (contract_id, company_id) REFERENCES contracts(id, company_id)');
    expect(def.uppdrag_eskaleringsutkast_signal_fk)
      .toBe('FOREIGN KEY (signal_id, company_id, contract_id) REFERENCES uppdrag_scopesignal(id, company_id, contract_id)');
    expect(def.uppdrag_eskaleringsutkast_signal_uk).toBe('UNIQUE (company_id, signal_id)');
    expect(def.uppdrag_eskaleringsutkast_markor_uk).toBe('UNIQUE (company_id, markor)');
    expect(k.rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    expect(k.policyer.map((p) => [p.policyname, p.cmd])).toEqual([
      ['uppdrag_eskaleringsutkast_insert', 'INSERT'],
      ['uppdrag_eskaleringsutkast_select', 'SELECT'],
    ]);
    expect(k.policyer[0]!.with_check).toBe('app_has_company_access(company_id)');
    expect(k.policyer[1]!.qual).toBe('app_has_company_access(company_id)');
    expect(k.rattigheter).toEqual(['INSERT', 'SELECT']);
    expect(k.triggrar).toEqual(['uppdrag_eskaleringsutkast_vagrar_avslutat']);
    expect(k.kommentar).toMatch(/^Kategori: FRYST HISTORIK/);
    // Strängare än ägandeprovet: ingen kolumn i dess baselinelista, inte ens i fryst historik.
    for (const baseline of ['cap_hours', 'cap_amount_ore', 'cap_confirmed', 'valid_from', 'hourly_rate_ore']) {
      expect(k.kolumner.map((x) => x.column_name)).not.toContain(baseline);
    }
  });

  it('EM b som app: markörens form och ämnets markör fälls, och UPDATE och DELETE saknar rättighet', async () => {
    const s = await tand(b, ilt.contractId);
    await expect(skrivSomApp(b, { contractId: ilt.contractId, signalId: s, markor: '[ref U1-B1]' }))
      .rejects.toThrow(/uppdrag_eskaleringsutkast_markor_form/);
    await expect(skrivSomApp(b, { contractId: ilt.contractId, signalId: s, markor: '[ref U1-E1]', amne: 'Scopefråga utan markör' }))
      .rejects.toThrow(/uppdrag_eskaleringsutkast_amne_bar_markor/);
    await expect(withTenantTransaction(b.user.userId, b.id, (c) => c.query(
      `UPDATE uppdrag_eskaleringsutkast SET markor = markor WHERE company_id = $1`, [b.id],
    ))).rejects.toThrow(/permission denied/);
    await expect(withTenantTransaction(b.user.userId, b.id, (c) => c.query(
      'DELETE FROM uppdrag_eskaleringsutkast WHERE company_id = $1', [b.id],
    ))).rejects.toThrow(/permission denied/);
    expect(await withAdmin(async (c) => (await c.query(`SELECT count(*)::int AS n FROM ${TABELL} WHERE company_id = $1`, [b.id])).rows[0]!.n)).toBe(0);
  });

  it('EM c som app: samma signal och samma markör i bolaget fälls, samma markör i ett annat bolag godtas', async () => {
    const s1 = await tand(b, ilt.contractId);
    const s2 = await tand(b, ilt.contractId);
    await skrivSomApp(b, { contractId: ilt.contractId, signalId: s1, markor: '[ref U1-E1]' });
    await expect(skrivSomApp(b, { contractId: ilt.contractId, signalId: s1, markor: '[ref U1-E2]' }))
      .rejects.toThrow(/uppdrag_eskaleringsutkast_signal_uk/);
    await expect(skrivSomApp(b, { contractId: ilt.contractId, signalId: s2, markor: '[ref U1-E1]' }))
      .rejects.toThrow(/uppdrag_eskaleringsutkast_markor_uk/);
    const g = await tand(grannen, grannilt.contractId);
    await skrivSomApp(grannen, { contractId: grannilt.contractId, signalId: g, markor: '[ref U1-E1]' });
    expect(await withAdmin(async (c) => (await c.query(
      `SELECT company_id, markor FROM ${TABELL} WHERE company_id = ANY($1::uuid[]) ORDER BY company_id = $2 DESC`,
      [[b.id, grannen.id], b.id],
    )).rows)).toEqual([{ company_id: b.id, markor: '[ref U1-E1]' }, { company_id: grannen.id, markor: '[ref U1-E1]' }]);
  });

  it('EM d migrationen körs en gång till utan fel och lämnar katalogen som den var', async () => {
    const fore = await katalog();
    const sql = await readFile(new URL('../migrations/0102_eskaleringsutkast.sql', import.meta.url), 'utf8');
    await withAdmin((c) => c.query(sql));
    expect(await katalog()).toEqual(fore);
  });
});

// ---------------------------------------------------------------------------
// Task 5: eskaleringens skrivväg och den enda vägen in
// ---------------------------------------------------------------------------

const STYRGRUPP = 'styrgrupp@nvr.example';
const KALLA_TITEL = 'Kan ni även ta fram en rapport?';

/** Avtalets eskalering, som importen fyller den i drift. */
async function eskaleringsadress(contractId: string, varde: string): Promise<void> {
  await withAdmin((c) => c.query('UPDATE contracts SET godkannare_eskalering = $2 WHERE id = $1', [contractId, varde]));
}

interface Utkastrad { id: string; markor: string; utkast: { mottagare: string | null; amne: string; text: string }; created_at: string; byggd_nar: string }

/** Signalens utkast som ägarrollen läser dem. */
async function utkastFor(signalId: string): Promise<Utkastrad[]> {
  return withAdmin(async (c) => (await c.query<Utkastrad>(
    `SELECT id, markor, utkast, created_at::text,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS byggd_nar
       FROM uppdrag_eskaleringsutkast WHERE signal_id = $1 ORDER BY created_at, id`, [signalId],
  )).rows);
}

async function signalFor(signalId: string): Promise<{ eskalerad_nar: string | null; datum: string } | undefined> {
  return withAdmin(async (c) => (await c.query(
    'SELECT eskalerad_nar::text, tand_nar::date::text AS datum FROM uppdrag_scopesignal WHERE id = $1', [signalId],
  )).rows[0]);
}

/** Nästa värde i bolagets serie för eskaleringsutkasten, eller null när serien inte finns. */
async function eskaleringsserie(bolagId: string): Promise<number | null> {
  const r = await withAdmin(async (c) => (await c.query<{ next_value: string | number }>(
    "SELECT next_value FROM number_sequences WHERE company_id = $1 AND kind = 'uppdrag_eskaleringsutkast'", [bolagId],
  )).rows);
  return r[0] === undefined ? null : Number(r[0].next_value);
}

async function bolagetsRader(bolagId: string): Promise<{ signaler: number; avgoranden: number; utkast: number; eskalerade: number }> {
  return withAdmin(async (c) => (await c.query(`SELECT
    (SELECT count(*)::int FROM uppdrag_scopesignal WHERE company_id = $1) AS signaler,
    (SELECT count(*)::int FROM uppdrag_scopeavgorande WHERE company_id = $1) AS avgoranden,
    (SELECT count(*)::int FROM uppdrag_eskaleringsutkast WHERE company_id = $1) AS utkast,
    (SELECT count(*)::int FROM uppdrag_scopesignal WHERE company_id = $1 AND eskalerad_nar IS NOT NULL) AS eskalerade`,
  [bolagId])).rows[0]);
}

/** Den väntade texten ur provets bokstavliga mall. */
const vantadText = (fras: string, klausul: string, datum: string, underlag: string): string => [
  'Hej,', '', 'Jag lyfter en fråga om uppdragets omfattning till styrgruppen.', '', `Det som sades: ”${fras}”`,
  `Kontraktets klausul: ${klausul}`, underlag, `Signalen tändes den ${datum}.`, '', 'Vänliga hälsningar',
].join('\n');

describe('ES eskaleringen', () => {
  let b: Bolag;
  let ilt: Ilt;
  let nummer: number;
  let mejl: string;
  let grannen: Bolag;
  let grannilt: Ilt;
  /** Signalen som ES a eskalerade. */
  let forsta = '';
  /** En öppen signal som aldrig eskaleras. */
  let oppen = '';

  beforeAll(async () => {
    b = await nyttBolag('Eskaleringen AB');
    ilt = await iltUppdrag(b);
    await eskaleringsadress(ilt.contractId, STYRGRUPP);
    nummer = await projektnummer(ilt.projektId);
    mejl = await withTenantTransaction(b.user.userId, b.id, async (c) => (await skapaReferens(c, b.id, {
      contract_id: ilt.contractId, sort: 'mejl', extern_id: 'CAF-eskalering@mail.gmail.com', extern_nyckel: 'rfc822#message-id',
      extern_kalla: 'gmail:david@locollabs.com', titel_vid_lankning: KALLA_TITEL,
    })).id);
    await withAdmin((c) => c.query("UPDATE uppdrag_referens SET handelse_datum = '2026-11-20' WHERE id = $1", [mejl]));
    grannen = await nyttBolag('Eskaleringens granne AB');
    grannilt = await iltUppdrag(grannen);
  }, 120_000);

  it('ES a eskaleringen stämplar signalen och fryser exakt ett utkast med markör, mottagare, ämne och text, och auditloggas', async () => {
    forsta = await tand(b, ilt.contractId, { underlag_ref_id: mejl });
    const res = await act(b, 'eskalera_scopesignal', { signal_id: forsta });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const signal = (await signalFor(forsta))!;
    const rader = await utkastFor(forsta);
    expect(rader).toHaveLength(1);
    const markor = `[ref U${nummer}-E1]`;
    expect(signal.eskalerad_nar).not.toBeNull();
    expect(signal.eskalerad_nar).toBe(rader[0]!.created_at);
    expect(rader[0]!.markor).toBe(markor);
    expect(rader[0]!.utkast).toEqual({
      mottagare: STYRGRUPP,
      amne: `Scopefråga till styrgruppen, uppdrag ${nummer}, signal den ${signal.datum} ${markor}`,
      text: vantadText('kan ni även', '5.4', signal.datum, `Underlag: mejl ”${KALLA_TITEL}”, 2026-11-20`),
    });
    expect(res.body.result.eskalering).toEqual({
      utkast_id: rader[0]!.id, mottagare: STYRGRUPP, amne: rader[0]!.utkast.amne, text: rader[0]!.utkast.text,
      markor, byggd_nar: rader[0]!.byggd_nar,
    });

    const audit = await withAdmin(async (c) => (await c.query(
      `SELECT entity_type, entity_id, details FROM audit_log WHERE company_id = $1 AND action = 'uppdrag.scope_eskalerad'`, [b.id],
    )).rows);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity_type: 'uppdrag_eskaleringsutkast', entity_id: rader[0]!.id });
    expect(audit[0]!.details).toMatchObject({ signal_id: forsta, markor });
    expect(JSON.stringify(audit[0]!.details)).not.toContain('kan ni även');
    expect(JSON.stringify(audit[0]!.details)).not.toContain(KALLA_TITEL);
  });

  it('ES b en andra eskalering ger 409 redan_eskalerad och rör varken utkastet, stämpeln eller serien', async () => {
    const fore = { utkast: await utkastFor(forsta), signal: await signalFor(forsta), serie: await eskaleringsserie(b.id) };
    const res = await act(b, 'eskalera_scopesignal', { signal_id: forsta });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('redan_eskalerad');
    expect({ utkast: await utkastFor(forsta), signal: await signalFor(forsta), serie: await eskaleringsserie(b.id) }).toEqual(fore);
  });

  it('ES c tänd med eskalera: true ger signalen och exakt ett utkast i samma svar, och en eskalering därefter ger 409', async () => {
    const res = await act(b, 'tand_scopesignal', { contract_id: ilt.contractId, fras: 'det borde väl gå att', eskalera: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const s = res.body.result.id as string;
    const rader = await utkastFor(s);
    expect(rader).toHaveLength(1);
    expect(res.body.result.eskalering).toMatchObject({ utkast_id: rader[0]!.id, markor: `[ref U${nummer}-E2]` });
    expect((await signalFor(s))!.eskalerad_nar).toBe(rader[0]!.created_at);
    const igen = await act(b, 'eskalera_scopesignal', { signal_id: s });
    expect(igen.status, JSON.stringify(igen.body)).toBe(409);
    expect(igen.body.error).toBe('redan_eskalerad');
    expect(await utkastFor(s)).toHaveLength(1);
  });

  it('ES d ett fel i frysningen rullar tillbaka signalen, stämpeln och löpnumret', async () => {
    const d = await nyttBolag('Eskaleringens återställning AB');
    const dilt = await iltUppdrag(d);
    const dnummer = await projektnummer(dilt.projektId);
    const a = await tand(d, dilt.contractId);
    const planterad = `[ref U${dnummer}-E1]`;
    await withAdmin((c) => c.query(
      `INSERT INTO uppdrag_eskaleringsutkast (company_id, contract_id, signal_id, utkast, markor) VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [d.id, dilt.contractId, a, JSON.stringify({ mottagare: null, amne: `Planterad ${planterad}`, text: 'Planterad' }), planterad],
    ));
    const fore = await bolagetsRader(d.id);

    const t = await act(d, 'tand_scopesignal', { contract_id: dilt.contractId, fras: 'kan ni även', eskalera: true });
    expect(t.status, JSON.stringify(t.body)).toBe(409);
    expect(t.body.error).toBe('conflict');
    expect(await bolagetsRader(d.id)).toEqual(fore);

    const bSignal = await tand(d, dilt.contractId, { fras: 'en liten sak till' });
    const e = await act(d, 'eskalera_scopesignal', { signal_id: bSignal });
    expect(e.status, JSON.stringify(e.body)).toBe(409);
    expect(e.body.error).toBe('conflict');
    expect((await signalFor(bSignal))!.eskalerad_nar).toBeNull();

    expect(await eskaleringsserie(d.id)).toBeNull();
    expect(await withAdmin(async (c) => (await c.query(
      'SELECT markor FROM uppdrag_eskaleringsutkast WHERE company_id = $1', [d.id],
    )).rows)).toEqual([{ markor: planterad }]);
  }, 60_000);

  it('ES e ett motivfält fälls med 400 validation_error, och ingenting skrivs', async () => {
    oppen = await tand(b, ilt.contractId, { fras: 'bara en snabb' });
    const fore = await bolagetsRader(b.id);
    const res = await act(b, 'eskalera_scopesignal', { signal_id: oppen, motiv: 'kunden tjatar' });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('validation_error');
    expect(await bolagetsRader(b.id)).toEqual(fore);
  });

  it('ES f agentens token får 403 human_required, och ingenting skrivs', async () => {
    const fore = { rader: await bolagetsRader(b.id), serie: await eskaleringsserie(b.id) };
    const res = await act(b, 'eskalera_scopesignal', { signal_id: oppen }, b.agent);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.error).toBe('human_required');
    expect({ rader: await bolagetsRader(b.id), serie: await eskaleringsserie(b.id) }).toEqual(fore);
  });

  it('ES g på ett stängt uppdrag ger 409 rule_violation, och ingenting skrivs', async () => {
    const stangt = await iltUppdrag(b, { namn: 'Stängt' });
    const s = await tand(b, stangt.contractId);
    const stang = await act(b, 'set_project_status', { project_id: stangt.projektId, status: 'closed' });
    expect(stang.status, JSON.stringify(stang.body)).toBe(200);
    const fore = { rader: await bolagetsRader(b.id), serie: await eskaleringsserie(b.id) };
    const res = await act(b, 'eskalera_scopesignal', { signal_id: s });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('rule_violation');
    expect({ rader: await bolagetsRader(b.id), serie: await eskaleringsserie(b.id) }).toEqual(fore);
  }, 60_000);

  it('ES h bolagets egen signal ger 200, och grannbolagets signal ger 404 utan stämpel och utkast', async () => {
    const egen = await tand(b, ilt.contractId, { fras: 'vi antog att det ingick' });
    const ok = await act(b, 'eskalera_scopesignal', { signal_id: egen });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);

    const g = await tand(grannen, grannilt.contractId);
    const res = await act(b, 'eskalera_scopesignal', { signal_id: g });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error).toBe('not_found');
    expect((await signalFor(g))!.eskalerad_nar).toBeNull();
    expect(await utkastFor(g)).toEqual([]);
  });

  it('ES i en signal eskalerad före eskaleringsutkasten ger 409 redan_eskalerad och inget utkast i efterhand', async () => {
    const s = await tand(b, ilt.contractId, { fras: 'medan ni ändå är inne i systemet' });
    await withAdmin((c) => c.query('UPDATE uppdrag_scopesignal SET eskalerad_nar = now() WHERE id = $1', [s]));
    const res = await act(b, 'eskalera_scopesignal', { signal_id: s });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('redan_eskalerad');
    expect(await utkastFor(s)).toEqual([]);
  });

  it('ES j eskaleringen ringer aldrig ut och lägger ingenting i e-postkön', async () => {
    const s = await tand(b, ilt.contractId, { fras: 'kan ni titta på det här också' });
    const utkorg = async () => (await withAdmin((c) => c.query<{ n: number }>('SELECT count(*)::int AS n FROM email_outbox'))).rows[0]!.n;
    const fore = await utkorg();
    const stub = vi.fn(() => { throw new Error('nätverksanrop i eskaleringsprovet'); });
    vi.stubGlobal('fetch', stub);
    try {
      const res = await act(b, 'eskalera_scopesignal', { signal_id: s });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    } finally { vi.unstubAllGlobals(); }
    expect(stub).not.toHaveBeenCalled();
    expect(await utkorg()).toBe(fore);
  });

  it('ES k två signaler i ett bolag får -E1 och -E2, och ett annat bolags första eskalering får -E1', async () => {
    const k = await nyttBolag('Eskaleringens löpnummer AB');
    const kilt = await iltUppdrag(k);
    const knummer = await projektnummer(kilt.projektId);
    for (const [i, fras] of ['kan ni även', 'bara en snabb'].entries()) {
      const s = await tand(k, kilt.contractId, { fras });
      expect((await act(k, 'eskalera_scopesignal', { signal_id: s })).status).toBe(200);
      expect((await utkastFor(s)).map((r) => r.markor)).toEqual([`[ref U${knummer}-E${i + 1}]`]);
    }
    const gnummer = await projektnummer(grannilt.projektId);
    const g = await tand(grannen, grannilt.contractId, { fras: 'en liten sak till' });
    expect((await act(grannen, 'eskalera_scopesignal', { signal_id: g })).status).toBe(200);
    expect((await utkastFor(g)).map((r) => r.markor)).toEqual([`[ref U${gnummer}-E1]`]);
  }, 60_000);

  it('ES l las_uppdragslage bär utkastet på den eskalerade signalen, null på en annan, och mottagaren null utan giltig adress', async () => {
    const lage = await act(b, 'las_uppdragslage', { project_id: ilt.projektId });
    expect(lage.status, JSON.stringify(lage.body)).toBe(200);
    const signaler = (lage.body.result.avtal as { oppna_signaler: { id: string; eskalering: unknown }[] }[])[0]!.oppna_signaler;
    const rad = (await utkastFor(forsta))[0]!;
    expect(signaler.find((s) => s.id === forsta)!.eskalering).toEqual({
      utkast_id: rad.id, mottagare: rad.utkast.mottagare, amne: rad.utkast.amne, text: rad.utkast.text,
      markor: rad.markor, byggd_nar: rad.byggd_nar,
    });
    expect(signaler.find((s) => s.id === oppen)!.eskalering).toBeNull();

    const utan = await iltUppdrag(b, { namn: 'Utan adress' });
    await eskaleringsadress(utan.contractId, 'Eva Larsson (VD)');
    const s = await tand(b, utan.contractId);
    expect((await act(b, 'eskalera_scopesignal', { signal_id: s })).status).toBe(200);
    const lage2 = await act(b, 'las_uppdragslage', { project_id: utan.projektId });
    const e = (lage2.body.result.avtal as { oppna_signaler: { id: string; eskalering: { mottagare: string | null } | null }[] }[])[0]!
      .oppna_signaler.find((x) => x.id === s)!.eskalering;
    expect(e).not.toBeNull();
    expect(e!.mottagare).toBeNull();
    expect((await utkastFor(s))[0]!.utkast.mottagare).toBeNull();
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Task 6: oppna_utkast[] bär eskaleringsutkasten
// ---------------------------------------------------------------------------

/** Postens nycklar i kontraktets ordning (B-5, Story 1.20). */
const NYCKLAR = ['utkast_typ', 'utkast_id', 'mottagare', 'amne', 'text', 'markor', 'byggd_nar'];

/** Funktionens lista för bolaget `bolagId`, som bolaget `b`:s användare med rollen app. */
const oppnaUtkast = (b: Bolag, bolagId = b.id) => withTenantTransaction(b.user.userId, b.id, (c) => listaOppnaUtkast(c, bolagId));

/** Den väntade eskaleringsposten ur raden som ägarrollen läst den. */
const eskaleringspost = (rad: Utkastrad) => ({
  utkast_typ: 'eskalering', utkast_id: rad.id, mottagare: rad.utkast.mottagare, amne: rad.utkast.amne,
  text: rad.utkast.text, markor: rad.markor, byggd_nar: rad.byggd_nar,
});

/** En signal som tänds och eskaleras som människa; ger signalens utkastrad. */
async function eskalerad(b: Bolag, contractId: string, fras = 'kan ni även'): Promise<Utkastrad> {
  const s = await tand(b, contractId, { fras });
  const res = await act(b, 'eskalera_scopesignal', { signal_id: s });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (await utkastFor(s))[0]!;
}

describe('EO eskaleringsutkasten i oppna_utkast', () => {
  it('EO a nej-utkastet och eskaleringsutkastet står båda i listan i skapelseordning, med kontraktets sju nycklar', async () => {
    const b = await nyttBolag('Eskaleringsutkasten i listan AB');
    const { ilt } = await kundIlt(b);
    const { anteckningId, approvalId } = await ovrigtFraga(b, ilt);
    expect((await nej(b, approvalId)).status).toBe(200);
    const nejrad = (await beslutForKalla(b.id, anteckningId))[0]!;
    expect(nejrad.utkast).not.toBeNull();
    await eskaleringsadress(ilt.contractId, STYRGRUPP);
    const rad = await eskalerad(b, ilt.contractId);

    const poster = await oppnaUtkast(b);
    expect(poster.map((p) => [p.utkast_typ, p.utkast_id])).toEqual([['beslut', nejrad.id], ['eskalering', rad.id]]);
    const post = poster[1]!;
    expect(Object.keys(post)).toEqual(NYCKLAR);
    expect(post).toEqual(eskaleringspost(rad));
    expect(post.mottagare).toBe(STYRGRUPP);
  }, 120_000);

  it('EO b ett eskaleringsutkast utan giltig adress står med mottagare: null', async () => {
    const b = await nyttBolag('Eskaleringsutkast utan adress AB');
    const ilt = await iltUppdrag(b);
    await eskaleringsadress(ilt.contractId, 'Eva Larsson (VD)');
    const rad = await eskalerad(b, ilt.contractId);
    const poster = await oppnaUtkast(b);
    expect(poster).toEqual([eskaleringspost(rad)]);
    expect(Object.hasOwn(poster[0]!, 'mottagare')).toBe(true);
    expect(poster[0]!.mottagare).toBeNull();
  }, 60_000);

  it('EO c ett grannbolags eskaleringsutkast står inte i listan, också med grannbolagets id', async () => {
    const b = await nyttBolag('Eskaleringslistan AB');
    const ilt = await iltUppdrag(b);
    const g = await nyttBolag('Eskaleringslistans granne AB');
    const gilt = await iltUppdrag(g);
    const egen = await eskalerad(b, ilt.contractId);
    const grannens = await eskalerad(g, gilt.contractId);
    expect(await oppnaUtkast(b)).toEqual([eskaleringspost(egen)]);
    expect(await oppnaUtkast(b, g.id)).toEqual([]);
    expect(await oppnaUtkast(g)).toEqual([eskaleringspost(grannens)]);
  }, 60_000);

  it('EO d svepets arbetslista bär eskaleringsposten, två svep i följd ger samma lista och skriver ingenting', async () => {
    const b = await nyttBolag('Eskaleringen i svepet AB');
    const ilt = await iltUppdrag(b);
    await eskaleringsadress(ilt.contractId, STYRGRUPP);
    const rad = await eskalerad(b, ilt.contractId);
    const las = async () => ({
      rader: await withAdmin(async (c) => (await c.query('SELECT * FROM uppdrag_eskaleringsutkast WHERE company_id = $1 ORDER BY id', [b.id])).rows),
      serie: await eskaleringsserie(b.id),
    });
    const fore = await las();
    const forsta = (await svepa(b)).arbetslista.oppna_utkast as Record<string, unknown>[];
    const andra = (await svepa(b)).arbetslista.oppna_utkast as Record<string, unknown>[];
    expect(forsta).toEqual([eskaleringspost(rad)]);
    expect(andra).toEqual(forsta);
    expect(await las()).toEqual(fore);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Task 7: veckan, torsdagsmötet och eskaleringen i vyerna
// ---------------------------------------------------------------------------

/** Davids skickhandling som RFC 6068 skriver den, byggd i provet ur radens värden. */
function mailto(u: { mottagare: string | null; amne: string; text: string }): string {
  const adress = u.mottagare === null ? '' : encodeURIComponent(u.mottagare).replace(/%40/g, '@');
  return `mailto:${adress}?subject=${encodeURIComponent(u.amne)}&body=${encodeURIComponent(u.text.replace(/\n/g, '\r\n'))}`;
}
/** Adressen som den står i HTML, med `&` escapat. */
const hrefFor = (u: { mottagare: string | null; amne: string; text: string }) => `href="${mailto(u).replace(/&/g, '&amp;')}"`;

/** Kortet ur Läget: från rubrikens id till panelens slut. */
function lagetsKort(html: string, id: string): string {
  const start = html.indexOf(`id="${id}"`);
  expect(start, id).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf('</section>', start));
}

/** Formulären i ett stycke HTML, med sin öppningstagg och sitt innehåll. */
const formularen = (html: string) => [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].map((m) => ({ oppning: m[1]!, innehall: m[2]! }));

/** Eskaleringsformulären för en signal: `handling=eskalera` och signalens id. */
const eskaleringsformular = (html: string, signalId: string) => formularen(html)
  .filter((f) => f.innehall.includes('name="handling" value="eskalera"') && f.innehall.includes(`name="signal_id" value="${signalId}"`));

/** Eskaleringsblocken `<div data-eskaleringsutkast …>…</div>`, med djupräkning av `<div>`. */
function eskaleringsblocken(html: string): string[] {
  const block: string[] = [];
  for (const start of html.matchAll(/<div\b[^>]*\bdata-eskaleringsutkast\b/g)) {
    const rest = html.slice(start.index);
    let djup = 0;
    for (const tagg of rest.matchAll(/<\/?div\b[^>]*>/g)) {
      djup += tagg[0].startsWith('</') ? -1 : 1;
      if (djup === 0) { block.push(rest.slice(0, tagg.index + tagg[0].length)); break; }
    }
  }
  return block;
}

/** Den väntade blocktexten ur provets bokstavliga meningar och radens värden. */
const vantadBlocktext = (rad: Utkastrad): string => `Eskaleringsutkast till styrgruppen Till: ${
  rad.utkast.mottagare ?? 'saknas — kontraktets eskalering har ingen giltig e-postadress, så du fyller i mottagaren i din e-post'
} Ämne: ${rad.utkast.amne} ${rad.utkast.text} Referensen ${rad.markor} i ämnet är det som gör att utskicket känns igen. Låt den stå kvar. Öppna utkastet i din e-post Du läser och skickar själv från din e-post. Inget skickas härifrån.`
  .replace(/\s+/g, ' ').trim();

describe('WV veckan och eskaleringen i vyerna', () => {
  let b: Bolag;
  let ilt: Ilt;
  /** Öppna signaler: s1 i vecka 48, s2 i vecka 49, s3 i vecka 49 och eskalerad. */
  const s = { s1: '', s2: '', s3: '' };
  let rad3: Utkastrad;
  const laget = () => `/app/c/${b.id}/projects/${ilt.projektId}/laget`;
  const signalsidan = () => `/app/c/${b.id}/projects/${ilt.projektId}/signaler`;
  const tandDen = (id: string, tid: string) => withAdmin((c) => c.query('UPDATE uppdrag_scopesignal SET tand_nar = $2 WHERE id = $1', [id, tid]));

  beforeAll(async () => {
    b = await nyttBolag('Veckan och eskaleringen AB');
    ilt = await iltUppdrag(b);
    await eskaleringsadress(ilt.contractId, STYRGRUPP);
    s.s1 = await tand(b, ilt.contractId, { fras: 'kan ni även' });
    s.s2 = await tand(b, ilt.contractId, { fras: 'bara en snabb' });
    s.s3 = await tand(b, ilt.contractId, { fras: 'en liten sak till' });
    await tandDen(s.s1, '2026-11-24 10:00:00+00');
    await tandDen(s.s2, '2026-12-01 10:00:00+00');
    await tandDen(s.s3, '2026-12-02 10:00:00+00');
    expect((await act(b, 'eskalera_scopesignal', { signal_id: s.s3 })).status).toBe(200);
    rad3 = (await utkastFor(s.s3))[0]!;
  }, 120_000);

  it('WV a nästa torsdag, ISO-veckan och veckogrupperingen (ren)', () => {
    for (const [idag, torsdag] of [['2026-11-30', '2026-12-03'], ['2026-12-03', '2026-12-03'], ['2026-12-04', '2026-12-10'],
      ['2026-12-31', '2026-12-31'], ['2027-01-01', '2027-01-07']]) {
      expect(nastaTorsdag(idag!), idag).toBe(torsdag);
    }
    expect(isoVecka('2026-12-28')).toEqual({ ar: 2026, vecka: 53, mandag: '2026-12-28', sondag: '2027-01-03' });
    expect(isoVecka('2027-01-03')).toEqual({ ar: 2026, vecka: 53, mandag: '2026-12-28', sondag: '2027-01-03' });
    expect(isoVecka('2027-01-04')).toEqual({ ar: 2027, vecka: 1, mandag: '2027-01-04', sondag: '2027-01-10' });

    const signaler = [
      { id: 'a', tand_nar: '2026-11-24 10:00:00+00' },
      { id: 'b', tand_nar: '2026-12-01 09:00:00+00' },
      { id: 'c', tand_nar: '2026-11-26 08:00:00+00' },
    ];
    expect(signalveckor(signaler, '2026-12-02')).toEqual({
      nasta_tillfalle: '2026-12-03',
      veckor: [
        { ar: 2026, vecka: 49, mandag: '2026-11-30', sondag: '2026-12-06', signaler: [signaler[1]] },
        { ar: 2026, vecka: 48, mandag: '2026-11-23', sondag: '2026-11-29', signaler: [signaler[0], signaler[2]] },
      ],
    });
    expect(signalveckor([], '2026-12-02')).toEqual({ nasta_tillfalle: '2026-12-03', veckor: [] });
  });

  it('WV b Lägets kort samlar veckorna till torsdagsmötet och erbjuder eskalering utan textfält', async () => {
    const idag = new Date().toLocaleDateString('sv-SE');
    const kort = lagetsKort(await sida(b, laget()), 'kort-signaler');
    expect(kort).toContain(`<time datetime="${nastaTorsdag(idag)}">`);
    const veckor = [...kort.matchAll(/Vecka (\d+) · tända (\d{4}-\d{2}-\d{2})–(\d{4}-\d{2}-\d{2})/g)].map((m) => [m[1], m[2], m[3]]);
    expect(veckor).toEqual([['49', '2026-11-30', '2026-12-06'], ['48', '2026-11-23', '2026-11-29']]);

    for (const id of [s.s1, s.s2]) {
      const f = eskaleringsformular(kort, id);
      expect(f, id).toHaveLength(1);
      expect(attrIn(f[0]!.oppning, 'action')).toBe(laget());
      expect(attrIn(f[0]!.oppning, 'method')).toBe('post');
      expect(f[0]!.innehall).toContain('Eskalera till styrgruppen');
      expect(f[0]!.innehall).not.toMatch(/type="text"|<textarea/);
    }
    expect(eskaleringsformular(kort, s.s3)).toEqual([]);
    expect(kort).toContain('Eskalerad');
    expect(kort).toContain(hrefFor(rad3.utkast));
    expect(kort).toContain('Öppna eskaleringsutkastet i din e-post');

    const stangt = await iltUppdrag(b, { namn: 'Stängt' });
    const st = await tand(b, stangt.contractId);
    expect((await act(b, 'set_project_status', { project_id: stangt.projektId, status: 'closed' })).status).toBe(200);
    const stangtKort = lagetsKort(await sida(b, `/app/c/${b.id}/projects/${stangt.projektId}/laget`), 'kort-signaler');
    expect(stangtKort).toContain('kan ni även');
    expect(eskaleringsformular(stangtKort, st)).toEqual([]);
    expect(stangtKort).not.toContain('value="eskalera"');
  }, 60_000);

  it('WV c POST till Läget eskalerar och leder tillbaka, och en andra POST ger en notis och inget nytt utkast', async () => {
    const forsta = await b.ua.post(laget()).type('form').send({ handling: 'eskalera', signal_id: s.s1 });
    expect(forsta.status).toBe(302);
    expect(forsta.headers.location).toBe(laget());
    expect(await utkastFor(s.s1)).toHaveLength(1);
    const andra = await b.ua.post(laget()).type('form').send({ handling: 'eskalera', signal_id: s.s1 });
    expect(andra.status).toBe(302);
    expect(andra.headers.location).toMatch(/\/laget\?fel=/);
    expect(await utkastFor(s.s1)).toHaveLength(1);
  });

  it('WV d Signaler visar blocket, eskaleringen före utkasten och formuläret, och Avgjorda bär länken', async () => {
    const fore = await utkastFor(s.s3);
    const s4 = await tand(b, ilt.contractId, { fras: 'vi antog att det ingick' });
    await withAdmin((c) => c.query('UPDATE uppdrag_scopesignal SET eskalerad_nar = now() WHERE id = $1', [s4]));
    const html = await sida(b, signalsidan());

    const block = eskaleringsblocken(html).find((x) => x.includes(rad3.markor));
    expect(block, 'eskaleringsblocket saknas').toBeDefined();
    expect(block).toContain(STYRGRUPP);
    expect(block).toContain(rad3.utkast.amne);
    expect(block).toContain(hrefFor(rad3.utkast));
    expect(html).toContain('eskalerad före eskaleringsutkasten, inget utkast finns');
    expect(eskaleringsformular(html, s4)).toEqual([]);

    const f = eskaleringsformular(html, s.s2);
    expect(f).toHaveLength(1);
    expect(attrIn(f[0]!.oppning, 'action')).toBe(signalsidan());
    const post = await b.ua.post(signalsidan()).type('form').send({ handling: 'eskalera', signal_id: s.s2 });
    expect(post.status).toBe(302);
    expect(post.headers.location).toBe(signalsidan());
    expect(await utkastFor(s.s2)).toHaveLength(1);

    expect((await act(b, 'avgor_scopesignal', { signal_id: s.s3, avgjord: 'innanfor' })).status).toBe(200);
    const efter = await sida(b, signalsidan());
    expect(eskaleringsblocken(efter).some((x) => x.includes(rad3.markor))).toBe(false);
    const tabell = efter.slice(efter.indexOf('<table'));
    expect(tabell).toContain(hrefFor(rad3.utkast));
    expect(tabell).toContain('Öppna eskaleringsutkastet i din e-post');
    expect(await utkastFor(s.s3)).toEqual(fore);
  });

  it('WV e blockets text är exakt de fasta meningarna med radens värden, utan Gmail och utan skickat', async () => {
    const rad2 = (await utkastFor(s.s2))[0]!;
    const utan = await iltUppdrag(b, { namn: 'Utan adress' });
    await eskaleringsadress(utan.contractId, 'Eva Larsson (VD)');
    const su = await tand(b, utan.contractId);
    expect((await act(b, 'eskalera_scopesignal', { signal_id: su })).status).toBe(200);
    const radU = (await utkastFor(su))[0]!;
    for (const [sidan, rad] of [[signalsidan(), rad2], [`/app/c/${b.id}/projects/${utan.projektId}/signaler`, radU]] as const) {
      const block = eskaleringsblocken(await sida(b, sidan)).find((x) => x.includes(rad.markor));
      expect(block, rad.markor).toBeDefined();
      const text = blocktext(block!);
      expect(text).toBe(vantadBlocktext(rad));
      expect(text).not.toContain('Gmail');
      expect(text).not.toContain('skickat');
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Task 8: dokumentationen
// ---------------------------------------------------------------------------

describe('DK dokumentationen', () => {
  it('DK a åtgärdskatalogen, arkitekturen och sessionsloggen nämner berättelsens namn', async () => {
    const dok = (fil: string) => readFile(new URL(`../../docs/${fil}`, import.meta.url), 'utf8');
    const mcp = await dok('MCP_ACTIONS.md');
    const start = mcp.indexOf('\n## Uppdragsytan');
    expect(start).toBeGreaterThan(-1);
    const slut = mcp.indexOf('\n## ', start + 1);
    const avsnitt = mcp.slice(start, slut === -1 ? undefined : slut);
    for (const namn of ['eskalera_scopesignal', 'underlag_ref_id', 'underlag_okant', 'redan_eskalerad']) {
      expect(avsnitt, namn).toContain(`\`${namn}\``);
    }
    expect(await dok('ARKITEKTUR.md')).toMatch(/^\*\*Scopesignalens underlag och eskalering \(FR-7, FR-26, FR-42, Story 7\.1\)\.\*\*/m);
    expect(await dok('STATUS.md')).toContain('7-1-underlaget-visas-dar-signalen-tands-och-avgors');
  });
});

/** Ett attributs värde i en tagg, eller null. */
const attrIn =(tagg: string, namn: string): string | null => new RegExp(`\\b${namn}="([^"]*)"`).exec(tagg)?.[1] ?? null;

/** Hela server/src: sökvägen i src (posix) till filens text. */
async function kodbasen(): Promise<Map<string, string>> {
  const dir = fileURLToPath(new URL('../src/', import.meta.url));
  const filer = new Map<string, string>();
  for (const fil of readdirSync(dir, { recursive: true })) {
    if (typeof fil === 'string' && fil.endsWith('.ts')) filer.set(fil.split('\\').join('/'), await readFile(`${dir}/${fil}`, 'utf8'));
  }
  return filer;
}

describe('MF maskinella fynd', () => {
  let b: Bolag;
  let ilt: Ilt;

  beforeAll(async () => {
    b = await nyttBolag('Maskinella fynd AB');
    ilt = await iltUppdrag(b);
  }, 120_000);

  it('MF a bara uppdragSignal.ts skriver signaler och eskaleringsutkast, en gång var', async () => {
    const filer = await kodbasen();
    expect(filer.size).toBeGreaterThanOrEqual(140);
    for (const strang of ['INSERT INTO uppdrag_scopesignal', 'INSERT INTO uppdrag_eskaleringsutkast']) {
      const traffar = [...filer].map(([fil, text]) => [fil, text.split(strang).length - 1] as const).filter(([, n]) => n > 0);
      expect(traffar, strang).toEqual([['services/uppdragSignal.ts', 1]]);
    }
  });

  it('MF b agenten kan varken tända, avgöra eller eskalera, och tabellerna står orörda', async () => {
    const s = await tand(b, ilt.contractId);
    const fore = await bolagetsRader(b.id);
    for (const [namn, kropp] of [
      ['tand_scopesignal', { contract_id: ilt.contractId, fras: 'kan ni även' }],
      ['avgor_scopesignal', { signal_id: s, avgjord: 'innanfor' }],
      ['eskalera_scopesignal', { signal_id: s }],
    ] as const) {
      const res = await act(b, namn, kropp, b.agent);
      expect(res.status, `${namn}: ${JSON.stringify(res.body)}`).toBe(403);
      expect(res.body.error, namn).toBe('human_required');
    }
    expect(await bolagetsRader(b.id)).toEqual(fore);
  });

  it('MF c svepet tar inga signaler eller fynd, och Läget och läsvägen räknar bara tabellens öppna signaler', async () => {
    const fore = await bolagetsRader(b.id);
    for (const falt of ['signaler', 'scopeforslag']) {
      const res = await act(b, 'kor_uppdragssvep', { [falt]: [{ contract_id: ilt.contractId, fras: 'kan ni även' }] }, b.agent);
      expect(res.status, `${falt}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(res.body.error).toBe('validation_error');
    }
    expect(await bolagetsRader(b.id)).toEqual(fore);

    const iTabellen = await withAdmin(async (c) => (await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM uppdrag_scopesignal s WHERE s.contract_id = $1
         AND NOT EXISTS (SELECT 1 FROM uppdrag_scopeavgorande a WHERE a.signal_id = s.id)`, [ilt.contractId],
    )).rows[0]!.n);
    expect(iTabellen).toBeGreaterThan(0);
    const lage = await act(b, 'las_uppdragslage', { project_id: ilt.projektId });
    expect((lage.body.result.avtal as { oppna_signaler: unknown[] }[])[0]!.oppna_signaler).toHaveLength(iTabellen);
    const html = await sida(b, `/app/c/${b.id}/projects/${ilt.projektId}/laget`);
    const start = html.indexOf('id="kort-signaler"');
    expect(start).toBeGreaterThan(-1);
    const kort = html.slice(start, html.indexOf('</section>', start));
    expect(/(\d+) öppna/.exec(kort)?.[1]).toBe(String(iTabellen));
  });
});
