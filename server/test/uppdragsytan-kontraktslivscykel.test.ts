// Story 6.4: kontraktsytan bär avtalets livscykel (FR-38, FR-36, FR-6, FR-14,
// FR-19, NFR-6, NFR-12).
//
// RISKERNA som filen finns för:
//
//   * **En kopia av avtalets text på ytan.** Ytan är vägen till dokumentet och
//     aldrig dess innehåll. Utkastets frågor visas som rubriker med en länk till
//     dokumentet; texten, svaren och kontrollsumman förs aldrig vidare (KD d,
//     KY c, VY b, VY h).
//   * **En version som byts tyst när den driver.** Vilken kontraktsversion som
//     gäller avgörs av när den länkades, aldrig av läget. En version i `drift`
//     står kvar med sin revision och säger det (KD c, VY k).
//   * **En klausul som bara är text.** Klausulen ska gå att klicka på i
//     Kontraktet, i registret och på Läget, med samma adress på alla ytor, och
//     bara en ritare skriver länken (KD e, KL a–f, KT a).
//   * **Ett verb utan bärare.** Davids fyra verb (skriva, veta var, hantera
//     ändringar, hänvisa) har var sitt element på sidan, och bara en funktion
//     skriver attributet (VY n, KT a).
//   * **Ett utkast som ser gällande ut.** Ett utkast är märkt utkast, har sin
//     redigeringslänk och visar varken «Det som gäller nu», en leveranskarta
//     eller en version (VY b–d).
//   * **Ett spärrutfall som byter version eller öppnar en fil.** Läget får
//     aldrig välja bort en version, så en spärrad eller trasig gällande version
//     står kvar utan länk och ingen äldre tar dess plats. Varje Drive-länk går
//     genom samma tillåtelselista, också utkastets dokument ur cachen, och
//     importen skriver aldrig ett dokument som svepet sett utanför spärren
//     (KD f–g, IM k–l, KY h–j).
//   * **En panel som påstår att något saknas som svaret bär.** «Ingen pekare»,
//     «inte länkat än» och «ingen version» står bara när det är sant (VY q).
//
// Lagren: den rena regeln (KD), importens skrivväg (IM), kontraktsytans läsväg
// genom REST och tjänsten (KY), de renderade sidorna (VY, KL) och källtexten och
// dokumenten (KT).
import { beforeAll, describe, expect, it } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import {
  KONTRAKTSDOKUMENT_NYCKEL, OPPNINGSBARA_LAGEN, UTKASTFRAGOR_NYCKEL, klausulvagar, kontraktsversioner, tolkaUtkastfragor,
  type Kontraktsversion, type Versionsrad,
} from '../src/lib/kontraktsdokument.js';
import { driveLank, referensFormFel } from '../src/lib/referens.js';
import { REFERENSSTATUSAR, REGISTERKOPIA_NYCKEL } from '../src/services/uppdragReferens.js';
import { UTKASTFRAGENYCKEL } from '../src/services/uppdragSvep.js';
import { lasKontraktsdokument, type Kontraktsyta } from '../src/services/uppdragKontrakt.js';
import { withTenantTransaction } from '../src/db/tx.js';
import { chip, statusChip } from '../src/http/view/html.js';
import { INGEN_PERIOD, bedomningsrytmlage } from '../src/lib/bedomningsrytm.js';
import {
  KLAUSUL_UTAN_DOKUMENT, KLAUSUL_VERSION_STANGD, UTKAST_EJ_LANKAT, UTKAST_REDIGERING, UTKAST_STANGT, VERBEN,
  VERSION_DRIVER, VERSION_TRASIG, VERSION_UTANFOR_SPARR, versionspanel,
} from '../src/http/view/uppdragKontraktet.js';
import { withAdmin } from './helpers.js';
import { act, frisktUppdrag, nyttBolag, nyttUppdrag, ok, rest, sida, type Bolag, type Uppdrag } from './undantagsvynRigg.js';
import { importeraOchGodkann } from './uppdragImportHelper.js';
import { LEVERANSKONTRAKT_NVR001 } from './fixtures/leveranskontrakt-nvr-001.js';
import { LEVERANSKONTRAKT_NVR001_V3 } from './fixtures/leveranskontrakt-nvr-001-v3.js';
import { LEVERANSKONTRAKT_SYNTETISK_V3FORM } from './fixtures/leveranskontrakt-syntetisk-v3form.js';

// ---------------------------------------------------------------------------
// Utkasttexten och dess rubriker, avskrivna ur import-v3-provet (rad 477–493):
// en annan provfil importeras aldrig, eftersom dess fall då registreras här.
// ---------------------------------------------------------------------------

const UTKAST = LEVERANSKONTRAKT_SYNTETISK_V3FORM.replace('kontrakt_tillstand: fryst', 'kontrakt_tillstand: utkast');
const TABELLUTKAST = `${UTKAST}
## 6. Öppna frågor till David

| # | Frågan | Förslag |
|---|---|---|
| 1 | Godkänner David de fyra acceptanskriterierna? | Ja, som de står i sektion 2 |
| 2 | Vem hos beställaren godkänner en leverabel? | Projektägaren |
`;
const RUBRIKER = ['Godkänner David de fyra acceptanskriterierna?', 'Vem hos beställaren godkänner en leverabel?'];
const SVARSKOLUMNEN = ['Ja, som de står i sektion 2', 'Projektägaren'];

/** Ett avtal i utkastläge: projekt och avtal utan undertecknandedatum. */
async function utkastavtal(b: Bolag, namn: string): Promise<Uppdrag> {
  const projektId = (await ok(b, 'create_project', { name: namn })).id as string;
  const contractId = (await ok(b, 'create_contract', { project_id: projektId, name: `Utkast ${namn}` })).id as string;
  return { projektId, contractId };
}

/** Importen anropad direkt, med `dokument` bara när fallet skickar det. */
const importera = (b: Bolag, contractId: string, kontraktstext: string, dokument?: Record<string, unknown>) =>
  act(b, 'importera_leveranskontrakt', { contract_id: contractId, kontraktstext, ...(dokument ? { dokument } : {}) });

/** Avtalets referenser i kontraktsdokumentets nyckelrymd, som ägarrollen ser dem. */
async function versionsrader(b: Bolag, contractId: string): Promise<Record<string, any>[]> {
  return withAdmin(async (c) => (await c.query(
    `SELECT id, sort, extern_id, extern_nyckel, extern_kalla, titel_vid_lankning, revision, status
       FROM uppdrag_referens WHERE company_id = $1 AND contract_id = $2 AND extern_nyckel = $3
      ORDER BY created_at, id`,
    [b.id, contractId, KONTRAKTSDOKUMENT_NYCKEL],
  )).rows);
}

async function utkastcache(b: Bolag, contractId: string): Promise<Record<string, unknown> | undefined> {
  return withAdmin(async (c) => (await c.query<{ varde: Record<string, unknown> }>(
    'SELECT varde FROM uppdrag_svepvarde WHERE company_id = $1 AND contract_id = $2 AND nyckel = $3',
    [b.id, contractId, UTKASTFRAGENYCKEL],
  )).rows[0]?.varde);
}

async function koposter(b: Bolag, contractId: string): Promise<{ id: string; input: Record<string, unknown> }[]> {
  return withAdmin(async (c) => (await c.query(
    `SELECT id, input FROM action_approvals
      WHERE company_id = $1 AND action = 'satt_baseline' AND input->>'contract_id' = $2 ORDER BY created_at, id`,
    [b.id, contractId],
  )).rows);
}

// ---------------------------------------------------------------------------
// Provets egna hjälpare för de renderade sidorna.
// ---------------------------------------------------------------------------

/** Sektionen från `<section` med `aria-labelledby="<id>"` till dess `</section>`, eller tom sträng. */
function panelen(html: string, id: string): string {
  const etikett = html.indexOf(`aria-labelledby="${id}"`);
  if (etikett === -1) return '';
  const start = html.lastIndexOf('<section', etikett);
  const slut = html.indexOf('</section>', etikett);
  return start === -1 || slut === -1 ? '' : html.slice(start, slut + '</section>'.length);
}

/** Antalet förekomster av en delsträng. */
const antal = (s: string, del: string): number => s.split(del).length - 1;

/** Varje följd av blanktecken blir ett blanksteg. */
const normaliserad = (s: string): string => s.replace(/\s+/g, ' ');

/** Tomlägets block från `<p class="tomt" data-tomlage="<id>"` till närmaste `</p>`, eller null (6.3:s provfil). */
function blocket(html: string, id: string): string | null {
  const start = html.indexOf(`<p class="tomt" data-tomlage="${id}"`);
  if (start === -1) return null;
  const slut = html.indexOf('</p>', start);
  return slut === -1 ? null : html.slice(start, slut + '</p>'.length);
}

/** Elementets slut: öppnande och stängande taggar av samma namn räknas (lasvarde-provets `elementslut`). */
function elementslut(html: string, start: number, tagg: string): number {
  const re = new RegExp(`<(/?)${tagg}\\b[^>]*>`, 'g');
  re.lastIndex = start;
  let djup = 0;
  for (let m = re.exec(html); m !== null; m = re.exec(html)) {
    djup += m[1] === '/' ? -1 : 1;
    if (djup === 0) return m.index + m[0].length;
  }
  return html.length;
}

/** Tabellkroppens rader, var och en från `<tr` till nästa `</tr>`. */
function raderna(panel: string): string[] {
  const kropp = panel.slice(panel.indexOf('<tbody'), panel.indexOf('</tbody>'));
  return kropp.split('<tr').slice(1).map((r) => `<tr${r.slice(0, r.indexOf('</tr>'))}`);
}

/** En referens planterad som ägarrollen, i den form svepet eller överlämningen lämnar. */
async function planteraReferens(
  b: Bolag, contractId: string, externId: string, falt: { extern_nyckel: string; status: string; revision?: number },
): Promise<string> {
  return withAdmin(async (c) => (await c.query<{ id: string }>(
    `INSERT INTO uppdrag_referens (company_id, contract_id, sort, extern_id, extern_nyckel, extern_kalla, status, revision)
     VALUES ($1, $2, 'drive', $3, $4, 'drive:locollabs', $5, $6) RETURNING id`,
    [b.id, contractId, externId, falt.extern_nyckel, falt.status, falt.revision ?? null],
  )).rows[0]!.id);
}

// ---------------------------------------------------------------------------
// KD — kontraktsdokumentets regel (ren, utan databas)
// ---------------------------------------------------------------------------

/** En referensrad i läsvägens form; varje fall skriver bara det som skiljer. */
function rad(over: Partial<Versionsrad> & { id: string }): Versionsrad {
  return {
    sort: 'drive',
    extern_id: `Fil${over.id}`,
    extern_nyckel: KONTRAKTSDOKUMENT_NYCKEL,
    extern_kalla: 'drive:locollabs',
    titel_vid_lankning: null,
    revision: 1,
    status: 'overifierad',
    senast_verifierad: null,
    handelse_datum: null,
    created_at: '2026-11-01 10:00:00+00',
    ...over,
  };
}

/** En gällande version med länk, för klausulvägarna. */
function version(over: Partial<Kontraktsversion> = {}): Kontraktsversion {
  return {
    id: 'v1', extern_id: 'Konsultavtal', extern_kalla: 'drive:locollabs', titel_vid_lankning: null,
    revision: 7, status: 'levande', senast_verifierad: null, handelse_datum: null,
    created_at: '2026-11-01 10:00:00+00', gallande: true, lank: driveLank('Konsultavtal'), hinder: null, ...over,
  };
}

/** Referensernas lägen ur tjänstens slutna lista, så att ett nytt läge prövas utan att provet skrivs om. */
const LAGEN: readonly string[] = REFERENSSTATUSAR;
const oppnas = (lage: string): boolean => OPPNINGSBARA_LAGEN.includes(lage);

describe('KD kontraktsdokumentets regel (ren)', () => {
  it('KD a nycklarna: kontraktsdokument, samma cachenyckel som svepet och en annan än registerkopian', () => {
    expect(KONTRAKTSDOKUMENT_NYCKEL).toBe('kontraktsdokument');
    expect(UTKASTFRAGOR_NYCKEL).toBe(UTKASTFRAGENYCKEL);
    expect(REGISTERKOPIA_NYCKEL).not.toBe(KONTRAKTSDOKUMENT_NYCKEL);
  });

  it('KD b urvalet: bara Drive-referenser i nyckelrymden med revision, i tidsordning, och läget väljer aldrig bort en version', () => {
    const rader: Versionsrad[] = [
      rad({ id: 'c', revision: 5, created_at: '2026-11-03 10:00:00+00' }),
      rad({ id: 'd', revision: null, created_at: '2026-11-04 10:00:00+00' }),
      rad({ id: 'e', extern_nyckel: 'drive#file', created_at: '2026-11-05 10:00:00+00' }),
      rad({ id: 'a', revision: 3, created_at: '2026-11-01 10:00:00+00' }),
      rad({ id: 'f', extern_nyckel: REGISTERKOPIA_NYCKEL, revision: 2, created_at: '2026-11-06 10:00:00+00' }),
      rad({ id: 'g', status: 'utanfor_sparr', created_at: '2026-11-07 10:00:00+00' }),
      rad({ id: 'h', sort: 'mejl', extern_id: 'x@nvr.se', created_at: '2026-11-08 10:00:00+00' }),
    ];
    const kopia = structuredClone(rader);
    const ut = kontraktsversioner(rader);
    // Raden utanför spärren är en version (nyckelrymden och revisionen) och den
    // senast länkade: den gäller, utan länk, i stället för att c tyst tar över.
    expect(ut.map((v) => [v.id, v.revision, v.gallande])).toEqual([['a', 3, false], ['c', 5, false], ['g', 1, true]]);
    expect(ut.filter((v) => v.gallande)).toHaveLength(1);
    expect(ut[1]!.lank).toBe(driveLank('Filc'));
    expect(ut[2]).toMatchObject({ lank: null, hinder: 'utanfor_sparr' });
    expect(rader).toEqual(kopia);
  });

  it('KD c den gällande väljs på tid och aldrig på läge', () => {
    const drift = kontraktsversioner([
      rad({ id: 'b', status: 'drift', revision: 4, created_at: '2026-11-02 10:00:00+00' }),
      rad({ id: 'a', status: 'levande', revision: 3, created_at: '2026-11-01 10:00:00+00' }),
    ]);
    expect(drift.map((v) => [v.id, v.gallande])).toEqual([['a', false], ['b', true]]);
    expect(drift[1]!.lank).toBe(driveLank('Filb'));
    expect(drift[1]!.revision).toBe(4);

    const trasig = kontraktsversioner([
      rad({ id: 'a', status: 'levande', created_at: '2026-11-01 10:00:00+00' }),
      rad({ id: 'b', status: 'trasig', created_at: '2026-11-02 10:00:00+00' }),
    ]);
    expect(trasig.map((v) => [v.id, v.gallande, v.lank])).toEqual([
      ['a', false, driveLank('Fila')], ['b', true, null],
    ]);

    const sparrad = kontraktsversioner([
      rad({ id: 'a', status: 'levande', created_at: '2026-11-01 10:00:00+00' }),
      rad({ id: 'b', status: 'utanfor_sparr', created_at: '2026-11-02 10:00:00+00' }),
    ]);
    expect(sparrad.map((v) => [v.id, v.gallande, v.lank, v.hinder])).toEqual([
      ['a', false, driveLank('Fila'), null], ['b', true, null, 'utanfor_sparr'],
    ]);

    const sammaTid = kontraktsversioner([
      rad({ id: 'b', created_at: '2026-11-01 10:00:00.5+00' }),
      rad({ id: 'a', created_at: '2026-11-01 10:00:00.5+00' }),
    ]);
    expect(sammaTid.map((v) => [v.id, v.gallande])).toEqual([['a', false], ['b', true]]);
  });

  it('KD d tolkaUtkastfragor för bara vidare rubrikerna och dokumentets id', () => {
    const t = tolkaUtkastfragor({
      fragor: [{ rubrik: 'Första frågan?' }, { rubrik: 'Andra frågan?' }],
      source_file_id: '4f1c0c8e-6a55-4c1e-9f11-1d3a0f6b2a10',
      kontraktstext_sha256: 'a'.repeat(64),
      dokument: { extern_id: 'UtkastNvrFas3', extern_kalla: 'drive:locollabs', titel: 'Avtalsutkast' },
    });
    expect(t).not.toBeNull();
    expect(Object.keys(t!).sort()).toEqual(['dokument', 'fragor']);
    expect(t!.fragor).toEqual(['Första frågan?', 'Andra frågan?']);
    expect(t!.dokument).toEqual({ extern_id: 'UtkastNvrFas3', titel: 'Avtalsutkast', lank: driveLank('UtkastNvrFas3'), hinder: null });
    expect(JSON.stringify(t)).not.toContain('a'.repeat(64));
    expect(JSON.stringify(t)).not.toContain('4f1c0c8e');

    expect(tolkaUtkastfragor({ fragor: [{ rubrik: 'F?' }] })).toEqual({ fragor: ['F?'], dokument: null });
    expect(tolkaUtkastfragor({ fragor: [], dokument: { extern_id: 'https://drive.google.com/x' } })!.dokument)
      .toEqual({ extern_id: 'https://drive.google.com/x', titel: null, lank: null, hinder: null });
    expect(tolkaUtkastfragor({ fragor: [], dokument: { titel: 'utan id' } })!.dokument).toBeNull();

    for (const fel of [null, [], { fragor: 'x' }, { fragor: [{ rubrik: 1 }] }, { fragor: [{ rubrik: '' }] }]) {
      expect(tolkaUtkastfragor(fel), JSON.stringify(fel)).toBeNull();
    }
  });

  it('KD e klausulvagar: en väg per rad i radernas ordning, och bara med klausul och gällande länk', () => {
    const rader = [{ kod: 'L1', klausul: '2.1' }, { kod: 'L2', klausul: null }, { kod: 'L3', klausul: '   ' }];
    expect(klausulvagar(rader, [version()])).toEqual([
      { kod: 'L1', klausul: '2.1', lank: driveLank('Konsultavtal'), revision: 7 },
      { kod: 'L2', klausul: null, lank: null, revision: null },
      { kod: 'L3', klausul: null, lank: null, revision: null },
    ]);
    expect(klausulvagar(rader, [])[0]).toEqual({ kod: 'L1', klausul: '2.1', lank: null, revision: null });
    // En gällande version som inte kan öppnas: ingen länk, men revisionen säger
    // att en version gäller, så ingen yta påstår att dokumentet inte är länkat.
    for (const hinder of ['trasig', 'utanfor_sparr']) {
      expect(klausulvagar(rader, [version({ status: hinder, lank: null, hinder })])[0], hinder)
        .toEqual({ kod: 'L1', klausul: '2.1', lank: null, revision: 7 });
    }
    expect(klausulvagar(rader, [version({ gallande: false })])[0]).toEqual({ kod: 'L1', klausul: '2.1', lank: null, revision: null });
    expect(klausulvagar([...rader].reverse(), [version()]).map((v) => v.kod)).toEqual(['L3', 'L2', 'L1']);
  });

  it('KD f varje par av lägen: den senast länkade gäller, länken följer tillåtelselistan och klausulen faller aldrig tillbaka', () => {
    expect([...OPPNINGSBARA_LAGEN].sort()).toEqual(['drift', 'levande', 'overifierad']);
    const leverabler = [{ kod: 'L1', klausul: '2.1' }];
    for (const aldre of LAGEN) {
      for (const nyare of LAGEN) {
        const fall = `${aldre} → ${nyare}`;
        const ut = kontraktsversioner([
          rad({ id: 'b', status: nyare, revision: 2, created_at: '2026-11-02 10:00:00+00' }),
          rad({ id: 'a', status: aldre, revision: 1, created_at: '2026-11-01 10:00:00+00' }),
        ]);
        expect(ut.map((v) => [v.id, v.gallande]), fall).toEqual([['a', false], ['b', true]]);
        for (const v of ut) {
          expect(v.lank, `${fall}: ${v.id}`).toBe(oppnas(v.status) ? driveLank(v.extern_id) : null);
          expect(v.hinder, `${fall}: ${v.id}`).toBe(oppnas(v.status) ? null : v.status);
        }
        // Klausulen pekar på den gällande eller ingenstans, aldrig på den äldre.
        expect(klausulvagar(leverabler, ut)[0], fall).toEqual({ kod: 'L1', klausul: '2.1', lank: ut[1]!.lank, revision: 2 });
      }
    }
    // Spärren gäller filen: en annan referens till samma id utanför spärren stänger versionen.
    const delad = kontraktsversioner([
      rad({ id: 'a', status: 'levande', extern_id: 'Delad' }),
      rad({ id: 'x', status: 'utanfor_sparr', extern_id: 'Delad', extern_nyckel: 'drive#file', revision: null }),
    ]);
    expect(delad.map((v) => [v.id, v.gallande, v.lank, v.hinder])).toEqual([['a', true, null, 'utanfor_sparr']]);
    // Negativ kontroll: ett läge som inte står i listan, också ett nytt, ger ingen länk.
    expect(kontraktsversioner([rad({ id: 'a', status: 'nytt_lage' })])[0]).toMatchObject({ gallande: true, lank: null, hinder: 'nytt_lage' });
  });

  it('KD g utkastets dokument följer samma tillåtelselista: ett känt utfall för filen stänger länken', () => {
    const cache = { fragor: [{ rubrik: 'F?' }], dokument: { extern_id: 'UtkastX', titel: 'Utkast' } };
    for (const lage of LAGEN) {
      const d = tolkaUtkastfragor(cache, [rad({ id: 'r', extern_id: 'UtkastX', extern_nyckel: 'drive#file', revision: null, status: lage })])!.dokument;
      expect(d, lage).toEqual({
        extern_id: 'UtkastX', titel: 'Utkast',
        lank: oppnas(lage) ? driveLank('UtkastX') : null, hinder: oppnas(lage) ? null : lage,
      });
    }
    // Spärren går före ett annat hinder för samma fil, och läsordningen avgör inte.
    for (const ordning of [['trasig', 'utanfor_sparr'], ['utanfor_sparr', 'trasig']]) {
      const rader = ordning.map((status, i) => rad({ id: `r${i}`, extern_id: 'UtkastX', status }));
      expect(tolkaUtkastfragor(cache, rader)!.dokument!.hinder, ordning.join(', ')).toBe('utanfor_sparr');
    }
    // Negativ kontroll: ett annat id, eller en mejlreferens med samma id, stänger inte.
    for (const annan of [rad({ id: 'r', extern_id: 'AnnanFil', status: 'utanfor_sparr' }),
      rad({ id: 'm', sort: 'mejl', extern_id: 'UtkastX', status: 'utanfor_sparr' })]) {
      expect(tolkaUtkastfragor(cache, [annan])!.dokument).toMatchObject({ lank: driveLank('UtkastX'), hinder: null });
    }
  });
});

// KT — slutna skrivvägar och dokumentens spegling av kontraktet.
const SRC = new URL('../src/', import.meta.url);
async function kallfiler(): Promise<Map<string, string>> {
  const namn = (await readdir(SRC, { recursive: true })).filter((n) => n.endsWith('.ts')).sort();
  const filer = new Map<string, string>();
  for (const n of namn) filer.set(n.replaceAll('\\', '/'), await readFile(new URL(n, SRC), 'utf8'));
  return filer;
}

const innehaller = (filer: ReadonlyMap<string, string>, text: string): string[] =>
  [...filer].filter(([, kalla]) => kalla.includes(text)).map(([namn]) => namn).sort();
const ensammaNamn = (s: string): string[] => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)
  .filter((v) => /^[a-z_]+$/.test(v) && v.includes('_'));
const utanDiakritik = (s: string): boolean => !/[åäöÅÄÖ]/.test(s);

describe('KT källtexten och dokumenten', () => {
  it('KT a bara klausulens ritare skriver klausulens och verbets attribut', async () => {
    const filer = await kallfiler();
    expect(filer.size).toBeGreaterThan(50);
    for (const attribut of ['data-klausul', 'data-verb']) {
      expect(innehaller(filer, attribut)).toEqual(['http/view/uppdragKontraktet.ts']);
      const planterad = new Map(filer);
      planterad.set('http/view/planterad.ts', `<a ${attribut}="fel">`);
      expect(innehaller(planterad, attribut)).toEqual(['http/view/planterad.ts', 'http/view/uppdragKontraktet.ts']);
    }
  });

  it('KT b arkitekturen beskriver livscykeln i ett stycke utan diakritik', async () => {
    const doc = await readFile(new URL('../../docs/ARKITEKTUR.md', import.meta.url), 'utf8');
    const rubrik = '**Kontraktsytans livscykel (FR-38, Story 6.4).**';
    const start = doc.indexOf(rubrik);
    expect(start, 'livscykelns stycke saknas').toBeGreaterThan(-1);
    const slut = doc.indexOf('\n\n', start);
    const stycke = doc.slice(start, slut === -1 ? undefined : slut);
    for (const namn of ['kontraktsdokument', 'kontraktsversioner', 'klausulvagar', 'klausullank',
      'lasKontraktsdokument', 'tolkaUtkastfragor']) expect(stycke, namn).toContain(namn);
    expect(utanDiakritik(stycke)).toBe(true);
    expect(utanDiakritik(`${stycke} ä`)).toBe(false);
  });

  it('KT c tre nya punkter i Uppdragsytan utan ensamma åtgärdsnamn', async () => {
    const doc = await readFile(new URL('../../docs/MCP_ACTIONS.md', import.meta.url), 'utf8');
    const rader = doc.split('\n');
    const start = rader.findIndex((r) => r.startsWith('## Uppdragsytan'));
    expect(start).toBeGreaterThan(-1);
    const slut = rader.findIndex((r, i) => i > start && r.startsWith('## '));
    const avsnitt = rader.slice(start, slut === -1 ? undefined : slut);
    for (const prefix of ['- Avtalets livscykel (Story 6.4', '- Klausulvägen (Story 6.4',
      '- **Kontraktsdokumentet (Story 6.4']) {
      const i = avsnitt.findIndex((r) => r.startsWith(prefix));
      expect(i, prefix).toBeGreaterThan(-1);
      const j = avsnitt.findIndex((r, n) => n > i && (r.startsWith('- ') || r.startsWith('#')));
      const punkt = avsnitt.slice(i, j === -1 ? undefined : j).join('\n');
      expect(ensammaNamn(punkt)).toEqual([]);
      expect(ensammaNamn(`${punkt} \`planterat_namn\``)).toEqual(['planterat_namn']);
    }
  });

  it('KT d sessionsloggen namnger berättelsen', async () => {
    const doc = await readFile(new URL('../../docs/STATUS.md', import.meta.url), 'utf8');
    expect(doc.slice(doc.indexOf('## Sessionslogg'))).toContain('6-4-kontraktsytan-bar-avtalets-livscykel');
  });

  it('KT e referensernas INSERT och anropare är en sluten lista', async () => {
    const filer = await kallfiler();
    expect(innehaller(filer, 'INSERT INTO uppdrag_referens')).toEqual(['services/uppdragReferens.ts']);
    const anropare = ['services/uppdragImport.ts', 'services/uppdragReferens.ts',
      'services/uppdragSignal.ts', 'services/uppdragStatus.ts'];
    expect(innehaller(filer, 'skapaReferens(')).toEqual(anropare);
    const planterad = new Map(filer);
    planterad.set('services/planterad.ts', 'skapaReferens(');
    expect(innehaller(planterad, 'skapaReferens(')).toEqual(['services/planterad.ts', ...anropare]);
  });
});

// ---------------------------------------------------------------------------
// IM — importen länkar kontraktsdokumentet (bolaget B1, egna avtal per fall)
// ---------------------------------------------------------------------------

describe('IM importen länkar kontraktsdokumentet', () => {
  let B1: Bolag;
  /** IM d–f delar avtalet: samma import igen och en andra fil gäller samma avtal. */
  let D: Uppdrag;
  let referensD = '';
  const DOK = { extern_id: 'KonsultavtalNvrFas2', extern_kalla: 'drive:locollabs', revision: 7, titel: 'Konsultavtal NVR Fas 2, signerat' };
  const UTKASTDOK = { extern_id: 'UtkastNvrFas3', extern_kalla: 'drive:locollabs', titel: 'Avtalsutkast ILT Fas 3' };

  beforeAll(async () => {
    B1 = await nyttBolag('Livscykel B1');
  }, 60_000);

  it('IM a utkastet med dokument utan revision: cachen får ett fjärde fält, och ingen referens skapas', async () => {
    const u = await utkastavtal(B1, 'IM a');
    const res = await importera(B1, u.contractId, TABELLUTKAST, UTKASTDOK);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).not.toHaveProperty('approval_id');
    const varde = await utkastcache(B1, u.contractId);
    expect(varde, 'cachen saknas').toBeDefined();
    expect(Object.keys(varde!).sort()).toEqual(['dokument', 'fragor', 'kontraktstext_sha256', 'source_file_id']);
    expect(varde!.dokument).toEqual(UTKASTDOK);
    expect(await versionsrader(B1, u.contractId)).toEqual([]);
  });

  it('IM b utkastet med revision: 400 dokument_revision_i_utkast, ingen cache och ingen referens', async () => {
    const u = await utkastavtal(B1, 'IM b');
    const res = await importera(B1, u.contractId, TABELLUTKAST, { ...UTKASTDOK, revision: 3 });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('dokument_revision_i_utkast');
    expect(await utkastcache(B1, u.contractId)).toBeUndefined();
    expect(await versionsrader(B1, u.contractId)).toEqual([]);
  });

  it('IM c fryst text med dokument utan revision: 400 dokument_revision_saknas, ingen köpost och ingen referens', async () => {
    const u = await nyttUppdrag(B1, 'IM c');
    const { revision: _r, ...utan } = DOK;
    const res = await importera(B1, u.contractId, LEVERANSKONTRAKT_NVR001, utan);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('dokument_revision_saknas');
    expect(await koposter(B1, u.contractId)).toEqual([]);
    expect(await versionsrader(B1, u.contractId)).toEqual([]);
  });

  it('IM d fryst text med dokument: en version länkas, och köpostens indata är bara avtalet och texten', async () => {
    D = await nyttUppdrag(B1, 'IM d');
    const res = await importera(B1, D.contractId, LEVERANSKONTRAKT_NVR001, DOK);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const svar = res.body.result as Record<string, any>;
    expect(svar.dokument).toEqual({ referens_id: expect.any(String), ny: true, version: true, revision: 7 });
    referensD = svar.dokument.referens_id as string;
    expect(svar.redan_koad).toBe(false);

    const rader = await versionsrader(B1, D.contractId);
    expect(rader).toHaveLength(1);
    expect(rader[0]).toMatchObject({
      id: referensD, sort: 'drive', extern_id: DOK.extern_id, extern_nyckel: KONTRAKTSDOKUMENT_NYCKEL,
      extern_kalla: DOK.extern_kalla, titel_vid_lankning: DOK.titel, revision: 7, status: 'overifierad',
    });

    const ko = await koposter(B1, D.contractId);
    expect(ko).toHaveLength(1);
    expect(Object.keys(ko[0]!.input).sort()).toEqual(['contract_id', 'kontraktstext']);
    const godkant = await rest(B1, `approvals/${ko[0]!.id}/approve`);
    expect(godkant.status, JSON.stringify(godkant.body)).toBe(200);
    expect(godkant.body.approval.status).toBe('executed');
  });

  it('IM e samma import igen med en annan revision: ingen ny rad, och den lagrade revisionen står i svaret', async () => {
    expect(referensD).not.toBe('');
    const res = await importera(B1, D.contractId, LEVERANSKONTRAKT_NVR001, { ...DOK, revision: 8 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.redan_koad).toBe(true);
    expect(res.body.result.dokument).toEqual({ referens_id: referensD, ny: false, version: true, revision: 7 });
    const rader = await versionsrader(B1, D.contractId);
    expect(rader.map((r) => [r.id, r.revision])).toEqual([[referensD, 7]]);
  });

  it('IM f samma avtal med en annan fil: en andra version länkas', async () => {
    expect(referensD).not.toBe('');
    const res = await importera(B1, D.contractId, LEVERANSKONTRAKT_NVR001, { ...DOK, extern_id: 'KonsultavtalNvrTillagg', revision: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.dokument).toEqual({ referens_id: expect.any(String), ny: true, version: true, revision: 2 });
    expect(res.body.result.dokument.referens_id).not.toBe(referensD);
    expect((await versionsrader(B1, D.contractId)).map((r) => [r.extern_id, r.revision]))
      .toEqual([[DOK.extern_id, 7], ['KonsultavtalNvrTillagg', 2]]);
  });

  it('IM g en adress i stället för ett id: 400 validation_error, ingen rad och ingen köpost', async () => {
    const u = await nyttUppdrag(B1, 'IM g');
    const res = await importera(B1, u.contractId, LEVERANSKONTRAKT_NVR001,
      { ...DOK, extern_id: 'https://drive.google.com/open?id=KonsultavtalNvrFas2' });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('validation_error');
    // Avvisningen gäller adressen i fältet, inte att fältet är okänt.
    expect((res.body.details as { path: string }[]).map((d) => d.path)).toEqual(['dokument.extern_id']);
    const alla = await withAdmin(async (c) => (await c.query(
      'SELECT id FROM uppdrag_referens WHERE company_id = $1 AND contract_id = $2', [B1.id, u.contractId],
    )).rows);
    expect(alla).toEqual([]);
    expect(await koposter(B1, u.contractId)).toEqual([]);
  });

  it('IM h samma id utanför spärren: 409 utanfor_sparr och ingen köpost', async () => {
    const u = await nyttUppdrag(B1, 'IM h');
    await planteraReferens(B1, u.contractId, 'SparratKonsultavtal', { extern_nyckel: 'drive#file', status: 'utanfor_sparr' });
    const res = await importera(B1, u.contractId, LEVERANSKONTRAKT_NVR001, { ...DOK, extern_id: 'SparratKonsultavtal' });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('utanfor_sparr');
    expect(await koposter(B1, u.contractId)).toEqual([]);
    expect(await versionsrader(B1, u.contractId)).toEqual([]);
  });

  it('IM i utan dokument: svaret saknar nyckeln, och cachen har sina tre nycklar (regressionsvakt)', async () => {
    const u = await utkastavtal(B1, 'IM i utkast');
    const utkast = await importera(B1, u.contractId, TABELLUTKAST);
    expect(utkast.status, JSON.stringify(utkast.body)).toBe(200);
    expect(utkast.body.result).not.toHaveProperty('dokument');
    expect(Object.keys((await utkastcache(B1, u.contractId))!).sort())
      .toEqual(['fragor', 'kontraktstext_sha256', 'source_file_id']);

    const f = await nyttUppdrag(B1, 'IM i fryst');
    const fryst = await importera(B1, f.contractId, LEVERANSKONTRAKT_NVR001);
    expect(fryst.status, JSON.stringify(fryst.body)).toBe(200);
    expect(fryst.body.result).not.toHaveProperty('dokument');
    expect(fryst.body.result.approval_id).toEqual(expect.any(String));
  });

  it('IM j filen redan länkad som handling: ingen version, och svaret säger det', async () => {
    const u = await nyttUppdrag(B1, 'IM j');
    const planterad = await planteraReferens(B1, u.contractId, 'OverlamnadHandling', { extern_nyckel: 'drive#file', status: 'overifierad' });
    const fore = await withAdmin(async (c) => (await c.query('SELECT * FROM uppdrag_referens WHERE id = $1', [planterad])).rows);
    const res = await importera(B1, u.contractId, LEVERANSKONTRAKT_NVR001, { ...DOK, extern_id: 'OverlamnadHandling', revision: 5 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.dokument).toEqual({ referens_id: planterad, ny: false, version: false, revision: null });
    expect(await versionsrader(B1, u.contractId)).toEqual([]);
    const efter = await withAdmin(async (c) => (await c.query('SELECT * FROM uppdrag_referens WHERE id = $1', [planterad])).rows);
    expect(efter).toEqual(fore);
  });

  it('IM k utkastets dokument som svepet sett utanför spärren: 409 utanfor_sparr, och cachen skrivs inte eller står orörd', async () => {
    // Före första importen, i varje nyckelrymd: spärren gäller filen, inte raden.
    for (const nyckel of ['drive#file', REGISTERKOPIA_NYCKEL]) {
      const u = await utkastavtal(B1, `IM k ${nyckel}`);
      await planteraReferens(B1, u.contractId, 'SparratUtkast', { extern_nyckel: nyckel, status: 'utanfor_sparr' });
      const res = await importera(B1, u.contractId, TABELLUTKAST, { ...UTKASTDOK, extern_id: 'SparratUtkast' });
      expect(res.status, `${nyckel}: ${JSON.stringify(res.body)}`).toBe(409);
      expect(res.body.error).toBe('utanfor_sparr');
      expect(await utkastcache(B1, u.contractId), nyckel).toBeUndefined();
    }
    // Efter en import: spärrdomen kommer, och nästa import lämnar cachen som den var.
    const v = await utkastavtal(B1, 'IM k efter');
    const forsta = await importera(B1, v.contractId, TABELLUTKAST, UTKASTDOK);
    expect(forsta.status, JSON.stringify(forsta.body)).toBe(200);
    const fore = await utkastcache(B1, v.contractId);
    await planteraReferens(B1, v.contractId, UTKASTDOK.extern_id, { extern_nyckel: 'drive#file', status: 'utanfor_sparr' });
    const igen = await importera(B1, v.contractId, TABELLUTKAST, UTKASTDOK);
    expect(igen.status, JSON.stringify(igen.body)).toBe(409);
    expect(igen.body.error).toBe('utanfor_sparr');
    expect(await utkastcache(B1, v.contractId)).toEqual(fore);
    // Negativ kontroll: ett annat id i samma avtal stängs inte, och utan dokument är importen oförändrad.
    const annat = await importera(B1, v.contractId, TABELLUTKAST, { ...UTKASTDOK, extern_id: 'UtkastInnanforSparren' });
    expect(annat.status, JSON.stringify(annat.body)).toBe(200);
    expect(((await utkastcache(B1, v.contractId))!.dokument as { extern_id: string }).extern_id).toBe('UtkastInnanforSparren');
    expect((await importera(B1, v.contractId, TABELLUTKAST)).status).toBe(200);
  });

  it('IM l fryst text: spärren gäller filen också när den spärrade raden är registerkopians', async () => {
    const u = await nyttUppdrag(B1, 'IM l');
    await planteraReferens(B1, u.contractId, 'SparradKopia', { extern_nyckel: REGISTERKOPIA_NYCKEL, status: 'utanfor_sparr' });
    const res = await importera(B1, u.contractId, LEVERANSKONTRAKT_NVR001, { ...DOK, extern_id: 'SparradKopia' });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe('utanfor_sparr');
    expect(await koposter(B1, u.contractId)).toEqual([]);
    expect(await versionsrader(B1, u.contractId)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Bolaget B2: riggarna för läsvägen och sidorna, byggda en gång genom
// produktens egna åtgärder. Varje fall läser bara.
// ---------------------------------------------------------------------------

const FV_DOK = { extern_id: 'KonsultavtalNvrFas2', extern_kalla: 'drive:locollabs', revision: 7, titel: 'Konsultavtal NVR Fas 2, signerat' };
const UD_DOK = { extern_id: 'UtkastNvrFas3', extern_kalla: 'drive:locollabs', titel: 'Avtalsutkast ILT Fas 3' };

describe('kontraktsytan i bolaget B2', () => {
  let B2: Bolag;
  let Grannen: Bolag;
  /** FV: v1 med en länkad version (revision 7). */
  let FV: Uppdrag;
  /** FU: v1 utan dokument. */
  let FU: Uppdrag;
  /** FR: v3 med rytmen, utan ankare. */
  let FR: Uppdrag;
  /** FA: v3 med ankaret 2026-10-08 (Davids svar 2026-10-07). */
  let FA: Uppdrag;
  /** FD: v1 med en version i drift (revision 4). */
  let FD: Uppdrag;
  /** F2: v1 med två versioner (V1 revision 3, sedan V2 revision 1). */
  let F2: Uppdrag;
  /** UD: utkast med två frågor och dokumentet. */
  let UD: Uppdrag;
  /** U0: utkast utan frågeavsnitt, med dokumentet. */
  let U0: Uppdrag;
  /** UT: utkast utan import. */
  let UT: Uppdrag;
  let GA: Uppdrag;
  let fdVersion = '';

  /** Ett v3-avtal som matt-rytm-provets: `skapa_uppdrag` med v3:s frysningsdatum och v3 genom Davids ja. */
  async function v3Uppdrag(namn: string): Promise<Uppdrag> {
    const projektId = (await ok(B2, 'create_project', { name: namn })).id as string;
    const contractId = (await ok(B2, 'skapa_uppdrag', {
      project_id: projektId, name: `Avtal ${namn}`, signed_date: '2026-09-07',
    })).contract_id as string;
    await importeraOchGodkann(B2.id, B2.auth, { contract_id: contractId, kontraktstext: LEVERANSKONTRAKT_NVR001_V3 });
    return { projektId, contractId };
  }

  beforeAll(async () => {
    B2 = await nyttBolag('Livscykel B2');
    FV = await nyttUppdrag(B2, 'FV');
    await importeraOchGodkann(B2.id, B2.auth, { contract_id: FV.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001, dokument: FV_DOK });
    FU = await frisktUppdrag(B2, 'FU');
    FR = await v3Uppdrag('FR');
    FA = await v3Uppdrag('FA');
    await ok(B2, 'satt_bedomningsankare', {
      contract_id: FA.contractId, ankare: '2026-10-08', kalla: { typ: 'davids_uppgift', datum: '2026-10-07' },
    });
    FD = await nyttUppdrag(B2, 'FD');
    await importeraOchGodkann(B2.id, B2.auth, { contract_id: FD.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001,
      dokument: { ...FV_DOK, extern_id: 'KonsultavtalNvrDrift', revision: 4 } });
    fdVersion = (await versionsrader(B2, FD.contractId))[0]!.id as string;
    // Svepet såg att filen ändrats: läget går till drift, revisionen står kvar (0093).
    await withAdmin((c) => c.query(
      "UPDATE uppdrag_referens SET status = 'drift', senast_verifierad = now() WHERE id = $1 AND company_id = $2",
      [fdVersion, B2.id]));
    F2 = await nyttUppdrag(B2, 'F2');
    await importeraOchGodkann(B2.id, B2.auth, { contract_id: F2.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001,
      dokument: { ...FV_DOK, extern_id: 'KonsultavtalNvrV1', revision: 3 } });
    const andra = await ok(B2, 'importera_leveranskontrakt', { contract_id: F2.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001,
      dokument: { ...FV_DOK, extern_id: 'KonsultavtalNvrV2', revision: 1 } });
    expect(andra.redan_koad).toBe(true);
    expect((andra.dokument as { ny: boolean }).ny).toBe(true);
    UD = await utkastavtal(B2, 'UD');
    await ok(B2, 'importera_leveranskontrakt', { contract_id: UD.contractId, kontraktstext: TABELLUTKAST, dokument: UD_DOK });
    U0 = await utkastavtal(B2, 'U0');
    await ok(B2, 'importera_leveranskontrakt', { contract_id: U0.contractId, kontraktstext: UTKAST,
      dokument: { ...UD_DOK, extern_id: 'UtkastUtanFragor' } });
    UT = await utkastavtal(B2, 'UT');

    Grannen = await nyttBolag('Livscykel grannen');
    GA = await nyttUppdrag(Grannen, 'Grannens avtal');
    await planteraReferens(Grannen, GA.contractId, 'GrannensKonsultavtal', {
      extern_nyckel: KONTRAKTSDOKUMENT_NYCKEL, status: 'overifierad', revision: 1,
    });
  }, 180_000);

  /** Kontraktsytan genom åtgärden, som människan eller agenten läser den. */
  async function yta(u: Uppdrag, headers?: Record<string, string>): Promise<Kontraktsyta> {
    const res = await act(B2, 'las_kontraktsyta', { contract_id: u.contractId }, headers ?? B2.auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.result as Kontraktsyta;
  }

  // -------------------------------------------------------------------------
  // KY — kontraktsytans läsväg
  // -------------------------------------------------------------------------

  describe('KY kontraktsytans läsväg', () => {
    it('KY a FV: en gällande version, leveranskartan L1–L6 och sex klausulvägar med versionens länk', async () => {
      const y = await yta(FV);
      const lank = driveLank(FV_DOK.extern_id);
      expect(y.versioner).toHaveLength(1);
      expect(y.versioner[0]).toMatchObject({ gallande: true, revision: 7, lank, extern_id: FV_DOK.extern_id });
      const koder = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'];
      expect(y.leveranskarta.map((r) => r.kod)).toEqual(koder);
      expect(y.leveranskarta[0]).not.toHaveProperty('lage');
      expect(y.klausuler).toEqual(koder.map((kod, i) => ({ kod, klausul: `2.${i + 1}`, lank, revision: 7 })));
      expect(y.registertomhet).toBeNull();
    });

    it('KY b FV: tolv nycklar i varden, och utkastet är oläst ur leveranskontraktet', async () => {
      const y = await yta(FV);
      expect(Object.keys(y.varden)).toEqual(['kontrakt', 'parter', 'luckor', 'dokument', 'dokumentpekare', 'gallande',
        'tillagg', 'scopelinje', 'leveranskarta', 'rytm', 'utkast', 'versioner']);
      for (const nyckel of ['leveranskarta', 'rytm', 'versioner'] as const) {
        expect(y.varden[nyckel], nyckel).toMatchObject({ kalla: 'redovisning', lage: 'last' });
      }
      expect(y.varden.leveranskarta.varde!.klausuler).toEqual(y.klausuler);
      expect(y.varden.versioner.varde).toEqual(y.versioner);
      expect(y.varden.utkast).toEqual({ varde: null, kalla: 'leveranskontraktet', last_nar: null, lage: 'olast' });
    });

    it('KY c UD: rubrikerna och dokumentet ur cachen med cachens lästid, aldrig texten', async () => {
      const y = await yta(UD);
      expect(y.utkast).toEqual({
        fragor: RUBRIKER,
        dokument: { extern_id: UD_DOK.extern_id, titel: UD_DOK.titel, lank: driveLank(UD_DOK.extern_id), hinder: null },
      });
      const cacherad = await withAdmin(async (c) => (await c.query<{ last_nar: Date }>(
        'SELECT last_nar FROM uppdrag_svepvarde WHERE company_id = $1 AND contract_id = $2 AND nyckel = $3',
        [B2.id, UD.contractId, UTKASTFRAGENYCKEL],
      )).rows[0]!);
      expect(y.varden.utkast).toMatchObject({ kalla: 'leveranskontraktet', lage: 'last', last_nar: cacherad.last_nar.toISOString() });
      const text = JSON.stringify(y);
      expect(text.includes('kontraktstext'), 'kontraktstext i svaret').toBe(false);
      for (const s of SVARSKOLUMNEN) expect(text.includes(s), s).toBe(false);
    });

    it('KY d UT: inget utkast i cachen ger null och ett oläst värde utan lästid', async () => {
      const y = await yta(UT);
      expect(y.utkast).toBeNull();
      expect(y.varden.utkast).toEqual({ varde: null, kalla: 'leveranskontraktet', last_nar: null, lage: 'olast' });
    });

    it('KY e FR: rytmen och mottagarkretsen ur v3:s del 4, och datum saknas utan ankare', async () => {
      const y = await yta(FR);
      expect(y.rytm).toMatchObject({
        rytm_text: 'Varannan torsdag', bedomning_intervall_dagar: 14, bedomning_veckodag: 4,
        rapport_mottagarkrets: 'Styrgruppen, hela', lage: 'datum_saknas',
      });
    });

    it('KY f agentens token ger samma versioner, klausuler och utkast som människans', async () => {
      const [manniska, agent] = [await yta(FV), await yta(FV, B2.agent)];
      expect(manniska.versioner, 'människans svar saknar versionen').toHaveLength(1);
      expect(manniska.klausuler, 'människans svar saknar klausulerna').toHaveLength(6);
      expect(agent.versioner).toEqual(manniska.versioner);
      expect(agent.klausuler).toEqual(manniska.klausuler);
      const [mu, au] = [await yta(UD), await yta(UD, B2.agent)];
      expect(mu.utkast?.fragor, 'människans svar saknar utkastet').toEqual(RUBRIKER);
      expect(au.utkast).toEqual(mu.utkast);
    });

    it('KY g grannens version når aldrig B2, och en tom lista ger en tom karta', async () => {
      const karta = await withTenantTransaction(B2.user.userId, B2.id, (db) =>
        lasKontraktsdokument(db, B2.id, [FV.contractId, GA.contractId]));
      expect([...karta.keys()]).toEqual([FV.contractId, GA.contractId]);
      expect(karta.get(FV.contractId)!.versioner.map((v) => v.extern_id)).toEqual([FV_DOK.extern_id]);
      expect(karta.get(GA.contractId)).toEqual({
        versioner: [], utkast: { varde: null, kalla: 'leveranskontraktet', last_nar: null, lage: 'olast' },
      });
      const tom = await withTenantTransaction(B2.user.userId, B2.id, (db) => lasKontraktsdokument(db, B2.id, []));
      expect(tom.size).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // VY — Kontraktets sida
  // -------------------------------------------------------------------------

  const bas = (u: Uppdrag): string => `/app/c/${B2.id}/projects/${u.projektId}`;
  const kontraktet = (u: Uppdrag): Promise<string> => sida(B2, `${bas(u)}/kontraktet`);

  /** Utkastpanelens redigeringsrad, från `<p data-verb="skriva"` till dess `</p>`. */
  function redigeringsrad(html: string): string {
    const start = html.indexOf('<p data-verb="skriva"');
    return start === -1 ? '' : html.slice(start, html.indexOf('</p>', start) + '</p>'.length);
  }

  /** Elementet som bär `data-falt="nasta_tillfalle"`, från dess `<p` till `</p>`. */
  function nastaTillfallet(panel: string): string {
    const i = panel.indexOf('data-falt="nasta_tillfalle"');
    if (i === -1) return '';
    return panel.slice(panel.lastIndexOf('<p', i), panel.indexOf('</p>', i) + '</p>'.length);
  }

  /** Länkar med `data-klausul`, oavsett länkmål. */
  const klausullankar = (s: string): number => (s.match(/<a [^>]*data-klausul="/g) ?? []).length;

  describe('VY Kontraktets sida', () => {
    it('VY a Kontraktet är en plats i undermenyn med exakt en markering, aldrig en post i snabbraden', async () => {
      for (const u of [FV, UD]) {
        const html = await kontraktet(u);
        const navStart = html.indexOf('<nav class="subnav"');
        expect(navStart, 'undermenyn saknas').toBeGreaterThan(-1);
        const nav = html.slice(navStart, html.indexOf('</nav>', navStart));
        expect(antal(nav, 'aria-current="page"')).toBe(1);
        expect(nav).toMatch(/<a href="[^"]*\/kontraktet" aria-current="page">/);
        const snabb = html.indexOf('class="nav__quick"');
        expect(snabb, 'snabbraden saknas').toBeGreaterThan(-1);
        const start = html.lastIndexOf('<div', snabb);
        const raden = html.slice(start, elementslut(html, start, 'div'));
        expect(/href="[^"]*\/kontraktet"/.test(raden), 'Kontraktet i snabbraden').toBe(false);
        expect(html.includes('aria-current="location"'), 'aria-current="location" på sidan').toBe(false);
      }
    });

    it('VY b UD: märkt utkast, rubrikerna som länkar till dokumentet och redigeringslänken, aldrig svaren', async () => {
      const html = await kontraktet(UD);
      const huvud = html.slice(html.indexOf('<div class="page-head"'), html.indexOf('<nav class="subnav"'));
      expect(huvud).toContain(chip('Utkast', 'warn', '◔').value);
      const lank = driveLank(UD_DOK.extern_id);
      const panel = panelen(html, `utkast-${UD.contractId}`);
      expect(panel, 'utkastpanelen saknas').not.toBe('');
      expect(antal(panel, '<li')).toBe(2);
      for (const r of RUBRIKER) expect(panel).toContain(`<li><a href="${lank}" target="_blank" rel="noopener">${r}</a></li>`);
      const rad = redigeringsrad(panel);
      expect(rad).toContain(`<a href="${lank}" target="_blank" rel="noopener">${UTKAST_REDIGERING}</a>`);
      for (const s of SVARSKOLUMNEN) expect(html.includes(s), s).toBe(false);
      expect(html.includes('Det som gäller nu'), 'Det som gäller nu').toBe(false);
      expect(html.includes('id="karta-'), 'leveranskartan').toBe(false);
      expect(html.includes('id="versioner-'), 'versionerna').toBe(false);
      expect(html.includes('<script'), 'skript').toBe(false);
      expect(panel.includes('<form'), 'formulär i panelen').toBe(false);
    });

    it('VY c UT: frågorna är inte inlästa, med källan och en väg till Dokumenten, och dokumentet är inte länkat', async () => {
      const html = await kontraktet(UT);
      const b = blocket(html, 'kontraktet_utkastfragor_ej_lasta');
      expect(b, 'blocket saknas').not.toBeNull();
      expect(b).toContain('data-tomhet="ofullstandigt"');
      expect(b).toContain('senast läst aldrig');
      expect(b).toContain(`href="${bas(UT)}/dokumenten"`);
      expect(redigeringsrad(html)).toContain(UTKAST_EJ_LANKAT);
    });

    it('VY d U0: utkastet har inga obesvarade frågor, och redigeringsraden har länken', async () => {
      const html = await kontraktet(U0);
      const b = blocket(html, 'kontraktet_utkast_inga_fragor');
      expect(b, 'blocket saknas').not.toBeNull();
      expect(b).toContain('data-tomhet="verifierat_tomt"');
      expect(redigeringsrad(html)).toContain(`<a href="${driveLank('UtkastUtanFragor')}" target="_blank" rel="noopener">`);
    });

    it('VY e FV: leveranskartan har sex rader med klausullänk, kriterium, mått och läsväg', async () => {
      const html = await kontraktet(FV);
      const panel = panelen(html, `karta-${FV.contractId}`);
      expect(panel, 'leveranskartan saknas').not.toBe('');
      expect(panel).toContain('data-verb="hanvisa"');
      const rader = raderna(panel);
      expect(rader).toHaveLength(6);
      const lank = driveLank(FV_DOK.extern_id);
      for (let n = 1; n <= 6; n += 1) {
        expect(rader[n - 1]).toContain(`<a href="${lank}" target="_blank" rel="noopener" data-klausul="L${n}"`);
      }
      expect(rader[0]).toContain('Kartan genomgången med styrgruppen och protokollförd');
      expect(rader[0]).toContain('Antal kartlagda flöden');
      expect(rader[0]).toContain('Ärendeplattformen');
      expect(rader[2]).toContain('Registret');
      expect(rader[4]).toContain('Kalendern');
      expect(rader[5]).toContain('Läsväg saknas');
      expect(panel).toContain('leveranskartan läst ur redovisningen');
    });

    it('VY f FR: rytmen ordagrant, intervallet, mottagarkretsen och datum saknas utan ankare', async () => {
      const panel = panelen(await kontraktet(FR), `rytm-kontrakt-${FR.contractId}`);
      expect(panel, 'rytmpanelen saknas').not.toBe('');
      expect(panel).toContain('<b>Varannan torsdag</b>');
      expect(panel).toContain('14 dagar · torsdag');
      expect(panel).toContain('Mottagarkrets: Styrgruppen, hela');
      expect(nastaTillfallet(panel)).toContain('datum saknas');
    });

    it('VY g FA: nästa tillfälle är rytmregelns datum för läsdagen', async () => {
      const panel = panelen(await kontraktet(FA), `rytm-kontrakt-${FA.contractId}`);
      const nasta = bedomningsrytmlage({ intervall_dagar: 14, veckodag: 4, ankare: '2026-10-08' },
        new Date().toISOString().slice(0, 10)).nasta;
      expect(nasta).not.toBeNull();
      expect(nastaTillfallet(panel)).toContain(nasta!);
    });

    it('VY h FU: utan rytm står rytmregelns mening och tre saknade fält, och ingen text ur avtalet', async () => {
      const html = await kontraktet(FU);
      const panel = panelen(html, `rytm-kontrakt-${FU.contractId}`);
      expect(panel, 'rytmpanelen saknas').not.toBe('');
      expect(normaliserad(panel)).toContain(INGEN_PERIOD.rytm_saknas);
      expect(antal(panel, 'data-falt="saknas"')).toBe(3);
      for (const ord of ['Parter: Locollabs AB', 'Rapporteringstakt', 'Varannan vecka', 'Bilaga 1', 'Uppdragets ram',
        'content_base64', 'kontraktstext']) expect(html.includes(ord), ord).toBe(false);
    });

    it('VY i FV: alla sju signalfraser, varje Drive-pekare som länk och dokumentets plats som bärare', async () => {
      const html = await kontraktet(FV);
      const scope = panelen(html, `scope-${FV.contractId}`);
      for (const fras of ['kan ni även', 'det borde väl gå att', 'en liten sak till', 'medan ni ändå är inne i systemet',
        'vi antog att det ingick', 'bara en snabb', 'kan ni titta på det här också']) expect(scope).toContain(fras);
      const dok = panelen(html, `dok-${FV.contractId}`);
      expect(dok.slice(0, dok.indexOf('>'))).toContain('data-verb="veta-var"');
      const y = await yta(FV);
      const giltiga = y.dokument.referenser.filter((r) => referensFormFel('drive', r.extern_id) === null);
      expect(giltiga.length).toBeGreaterThan(0);
      for (const r of giltiga) {
        const start = dok.indexOf(`<span data-referens="${r.id}">`);
        expect(start, r.extern_id).toBeGreaterThan(-1);
        expect(dok.slice(start, elementslut(dok, start, 'span'))).toContain(`<a href="${driveLank(r.extern_id)}"`);
      }
    });

    it('VY j FV: versionen med chippet Gäller, revisionen, länken och vägen till Tilläggen', async () => {
      const panel = panelen(await kontraktet(FV), `versioner-${FV.contractId}`);
      expect(panel, 'versionspanelen saknas').not.toBe('');
      expect(panel.slice(0, panel.indexOf('>'))).toContain('data-verb="andringar"');
      const y = await yta(FV);
      const rad = raderna(panel).find((r) => r.includes(`data-referens="${y.versioner[0]!.id}"`));
      expect(rad, 'versionens rad').toBeDefined();
      expect(rad).toContain(chip('Gäller', 'ok', '✓').value);
      expect(rad).toContain('revision 7');
      expect(rad).toContain(`href="${driveLank(FV_DOK.extern_id)}"`);
      expect(panel).toContain(`href="#tillagg-${FV.contractId}"`);
    });

    it('VY k FD: en version i drift står kvar som den gällande med sin revision och säger det', async () => {
      const panel = panelen(await kontraktet(FD), `versioner-${FD.contractId}`);
      const rad = raderna(panel).find((r) => r.includes(`data-referens="${fdVersion}"`));
      expect(rad, 'versionens rad').toBeDefined();
      expect(rad).toContain('revision 4');
      expect(rad).toContain(statusChip('drift').value);
      expect(rad).toContain(chip('Gäller', 'ok', '✓').value);
      expect(normaliserad(rad!)).toContain(VERSION_DRIVER);
      const y = await yta(FD);
      const gallande = y.versioner.find((v) => v.gallande);
      expect(gallande).toMatchObject({ id: fdVersion, revision: 4, status: 'drift' });
      const lagrad = await withAdmin(async (c) => (await c.query<{ revision: number }>(
        'SELECT revision FROM uppdrag_referens WHERE id = $1', [fdVersion])).rows[0]!.revision);
      expect(lagrad).toBe(4);
    });

    it('VY l F2: den nya versionen gäller, den gamla står kvar med egen länk och revision', async () => {
      const html = await kontraktet(F2);
      const rader = raderna(panelen(html, `versioner-${F2.contractId}`));
      expect(rader).toHaveLength(2);
      expect(rader[0]).toContain('KonsultavtalNvrV2');
      expect(rader[0]).toContain(chip('Gäller', 'ok', '✓').value);
      expect(rader[1]).toContain('KonsultavtalNvrV1');
      expect(rader[1]).toContain(chip('Tidigare version', 'muted', '○').value);
      expect(rader[1]).toContain(`href="${driveLank('KonsultavtalNvrV1')}"`);
      expect(rader[1]).toContain('revision 3');
      const karta = panelen(html, `karta-${F2.contractId}`);
      expect(antal(karta, `<a href="${driveLank('KonsultavtalNvrV2')}" target="_blank" rel="noopener" data-klausul=`)).toBe(6);
      expect(karta.includes(driveLank('KonsultavtalNvrV1')), 'V1 i leveranskartan').toBe(false);
    });

    it('VY m FU: ingen version länkad, och klausulerna står som text med förklaringen en gång', async () => {
      const html = await kontraktet(FU);
      const b = blocket(html, 'kontraktet_ingen_version');
      expect(b, 'blocket saknas').not.toBeNull();
      expect(b).toContain('data-tomhet="saknas"');
      expect(b).toContain(`href="${bas(FU)}/dokumenten"`);
      const karta = panelen(html, `karta-${FU.contractId}`);
      expect(antal(karta, '<span data-klausul=')).toBe(6);
      expect(klausullankar(karta)).toBe(0);
      // Förklaringen står en gång som text under kartan; i klausulens title är den ingen synlig text.
      expect(antal(karta.replace(/<[^>]*>/g, ''), KLAUSUL_UTAN_DOKUMENT)).toBe(1);
    });

    it('VY o en trasig version behåller identitet och revision utan öppningslänk', async () => {
      const y = await yta(FV);
      const trasig = { ...y.versioner[0]!, status: 'trasig', lank: null };
      const panel = versionspanel(B2.id, { ...y, versioner: [trasig] }, '2026-11-29').value;
      const rad = raderna(panel)[0]!;
      expect(rad).toContain(`data-referens="${trasig.id}"`);
      expect(rad).toContain('revision 7');
      expect(rad).toContain(statusChip('trasig').value);
      expect(rad).toContain(chip('Gäller', 'ok', '✓').value);
      expect(normaliserad(rad)).toContain(VERSION_TRASIG);
      expect(rad.includes('<a '), 'trasig version har en öppningslänk').toBe(false);
    });

    it('VY n de fyra verben har var sin bärare, och utkastet bär bara sina två', async () => {
      expect([...VERBEN]).toEqual(['skriva', 'veta-var', 'andringar', 'hanvisa']);
      const fv = await kontraktet(FV);
      for (const v of ['veta-var', 'andringar', 'hanvisa']) expect(antal(fv, `data-verb="${v}"`), v).toBe(1);
      expect(antal(fv, 'data-verb="skriva"')).toBe(0);
      expect(klausullankar(panelen(fv, `karta-${FV.contractId}`))).toBe(6);
      const ud = await kontraktet(UD);
      for (const v of ['skriva', 'veta-var']) expect(antal(ud, `data-verb="${v}"`), v).toBe(1);
      for (const v of ['andringar', 'hanvisa']) expect(antal(ud, `data-verb="${v}"`), v).toBe(0);
      expect(redigeringsrad(ud)).toContain(`<a href="${driveLank(UD_DOK.extern_id)}"`);
    });

    it('VY q ingen panel påstår att något saknas som svaret bär, och tvärtom', async () => {
      const ingenPekare = chip('Ingen pekare', 'warn', '!').value;
      for (const [namn, u] of [['UD', UD], ['U0', U0], ['UT', UT], ['FV', FV], ['FU', FU], ['FD', FD], ['F2', F2]] as const) {
        const y = await yta(u);
        const html = await kontraktet(u);
        const dok = panelen(html, `dok-${u.contractId}`);
        const pekare = y.dokument.source_file_id !== null || y.dokument.referenser.length > 0 || (y.utkast?.dokument ?? null) !== null;
        expect(dok.includes(ingenPekare), `${namn}: chippet Ingen pekare`).toBe(!pekare);
        expect(blocket(html, 'kontraktet_ingen_pekare') !== null, `${namn}: tomläget utan pekare`).toBe(!pekare);
        if (y.utkast?.dokument) {
          // Utkastets dokument är en pekare i Vägen till dokumentet, med samma länk som redigeringsraden.
          expect(dok, `${namn}: utkastets pekare`).toContain(`<a href="${y.utkast.dokument.lank!}" target="_blank" rel="noopener">`);
          expect(dok, namn).toContain(y.utkast.dokument.extern_id);
        }
        const fryst = y.contract.kontrakt_tillstand === 'fryst';
        expect(blocket(html, 'kontraktet_ingen_version') !== null, `${namn}: tomläget utan version`)
          .toBe(fryst && y.versioner.length === 0);
        // Texten om ett olänkat dokument står bara utan version, också i klausulens title.
        expect(html.includes(KLAUSUL_UTAN_DOKUMENT), `${namn}: klausulen utan dokument`)
          .toBe(fryst && y.versioner.length === 0 && y.leveranskarta.length > 0);
        expect(html.includes(UTKAST_EJ_LANKAT), `${namn}: utkastet inte länkat`)
          .toBe(!fryst && (y.utkast?.dokument ?? null) === null);
      }
    });
  });

  // -------------------------------------------------------------------------
  // KL — klausulen klickbar i registret och på Läget
  // -------------------------------------------------------------------------

  describe('KL klausulen i registret och på Läget', () => {
    const KODER = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'];
    const brada = (u: Uppdrag) => sida(B2, `${bas(u)}/leveranserna`);
    const tabell = (u: Uppdrag) => sida(B2, `${bas(u)}/leveranserna?lage=tabell`);
    const laget = (u: Uppdrag) => sida(B2, `${bas(u)}/laget`);
    const utanTaggar = (s: string): string => s.replace(/<[^>]*>/g, '');

    /** Brädans kort, vart och ett från `<li class="leverabelkort">` till dess `</li>`. */
    function korten(html: string): string[] {
      return html.split('<li class="leverabelkort">').slice(1).map((k) => k.slice(0, k.indexOf('</li>')));
    }
    /** Kortets Klausul-ruta: innehållet i `dd` efter `dt` Klausul. */
    const kortetsKlausul = (kort: string): string =>
      /<dt[^>]*>Klausul<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/.exec(kort)?.[1] ?? '';
    /** Tabellens Klausul-cell per rad, i kolumnen som rubriken pekar ut. */
    function tabellensKlausuler(html: string): string[] {
      const rubriker = [...html.slice(html.indexOf('<thead'), html.indexOf('</thead>')).matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)]
        .map((m) => utanTaggar(m[1]!).trim());
      const kolumn = rubriker.indexOf('Klausul');
      expect(kolumn, 'kolumnen Klausul').toBeGreaterThan(-1);
      return raderna(html).map((r) => [...r.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)][kolumn]?.[1] ?? '');
    }
    /** Lägets block för nästa leverans. */
    function nastaBlock(html: string, contractId: string): string {
      const start = html.indexOf(`<div data-nasta-leverans="${contractId}"`);
      return start === -1 ? '' : html.slice(start, elementslut(html, start, 'div'));
    }

    it('KL a FV: brädan har sex klausullänkar till versionen, var och en på sitt kort', async () => {
      const lank = driveLank(FV_DOK.extern_id);
      const kort = korten(await brada(FV));
      expect(kort).toHaveLength(6);
      for (const kod of KODER) {
        const egna = kort.filter((k) => k.includes(`<a href="${lank}" target="_blank" rel="noopener" data-klausul="${kod}"`));
        expect(egna, kod).toHaveLength(1);
      }
    });

    it('KL b FV: tabellen har sex klausullänkar till versionen', async () => {
      const lank = driveLank(FV_DOK.extern_id);
      const celler = tabellensKlausuler(await tabell(FV));
      expect(celler).toHaveLength(6);
      KODER.forEach((kod, i) => {
        expect(celler[i]).toContain(`<a href="${lank}" target="_blank" rel="noopener" data-klausul="${kod}"`);
      });
    });

    it('KL c FV: nästa leverans på Läget har raden Klausul med länken till versionen', async () => {
      const lage = await ok(B2, 'las_uppdragslage', { project_id: FV.projektId }) as Record<string, any>;
      const kod = lage.avtal[0].nasta_leverans.varde.kod as string;
      expect(kod).toMatch(/^L\d$/);
      const block = nastaBlock(await laget(FV), FV.contractId);
      expect(block, 'blocket för nästa leverans').not.toBe('');
      const rad = /<p[^>]*>Klausul: [\s\S]*?<\/p>/.exec(block)?.[0] ?? '';
      expect(rad).toContain(`<a href="${driveLank(FV_DOK.extern_id)}" target="_blank" rel="noopener" data-klausul="${kod}"`);
    });

    it('KL d FU utan version: klausulen står som text på alla tre ytorna, med fältets värde i cellen', async () => {
      const kort = korten(await brada(FU));
      expect(kort).toHaveLength(6);
      KODER.forEach((kod, i) => {
        const ruta = kortetsKlausul(kort.find((k) => k.includes(`data-klausul="${kod}"`)) ?? '');
        expect(ruta, kod).toContain(`<span data-klausul="${kod}"`);
        expect(utanTaggar(ruta), kod).toBe(`2.${i + 1}`);
      });
      const celler = tabellensKlausuler(await tabell(FU));
      KODER.forEach((kod, i) => {
        expect(celler[i]).toContain(`<span data-klausul="${kod}"`);
        expect(utanTaggar(celler[i]!)).toBe(`2.${i + 1}`);
      });
      const block = nastaBlock(await laget(FU), FU.contractId);
      expect(block).toContain('<span data-klausul=');
      for (const s of [kort.join(''), celler.join(''), block]) expect(klausullankar(s)).toBe(0);
    });

    it('KL e FV: Lägets läsväg ger samma klausulvägar som kontraktsytan, som ett läst värde', async () => {
      const lage = await ok(B2, 'las_uppdragslage', { project_id: FV.projektId }) as Record<string, any>;
      const y = await yta(FV);
      expect(y.klausuler).toHaveLength(6);
      expect(lage.avtal[0].klausuler).toEqual(y.klausuler);
      expect(lage.varden.avtal[0].klausuler).toMatchObject({ kalla: 'redovisning', lage: 'last', varde: y.klausuler });
    });

    it('KL f FV: L2 har samma adress på Kontraktet, i brädan och i tabellen', async () => {
      const href = (s: string): string | undefined => /<a href="([^"]+)"[^>]*data-klausul="L2"/.exec(s)?.[1];
      const pa = [href(await kontraktet(FV)), href(await brada(FV)), href(await tabell(FV))];
      expect(pa[0]).toBe(driveLank(FV_DOK.extern_id));
      expect(pa).toEqual([pa[0], pa[0], pa[0]]);
    });
  });
});

// ---------------------------------------------------------------------------
// Bolaget B3: svepets domar genom läsvägen och ytorna. Varje fall har sitt eget
// avtal, läser före och efter domen och skriver bara domen.
// ---------------------------------------------------------------------------

describe('KY svepets domar genom läsvägen och ytorna (bolaget B3)', () => {
  let B3: Bolag;
  beforeAll(async () => {
    B3 = await nyttBolag('Livscykel B3');
  }, 60_000);

  const bas = (u: Uppdrag): string => `/app/c/${B3.id}/projects/${u.projektId}`;
  const yta = async (u: Uppdrag): Promise<Kontraktsyta> =>
    (await ok(B3, 'las_kontraktsyta', { contract_id: u.contractId })) as unknown as Kontraktsyta;
  /** Svepets dom som den skrivs (`verifieraReferens`): på filen, alla avtalets referenser till samma id. */
  const doma = (u: Uppdrag, externId: string, status: string) => withAdmin((c) => c.query(
    `UPDATE uppdrag_referens SET status = $4, senast_verifierad = now()
      WHERE company_id = $1 AND contract_id = $2 AND sort = 'drive' AND extern_id = $3`,
    [B3.id, u.contractId, externId, status]));
  /** Länkar med `data-klausul`, oavsett länkmål. */
  const klausulankare = (s: string): number => (s.match(/<a [^>]*data-klausul="/g) ?? []).length;
  /** Utkastpanelens redigeringsrad, från `<p data-verb="skriva"` till dess `</p>`. */
  function redigeringsrad(html: string): string {
    const start = html.indexOf('<p data-verb="skriva"');
    return start === -1 ? '' : html.slice(start, html.indexOf('</p>', start) + '</p>'.length);
  }

  /** Ett fryst avtal med två versioner: `<namn>A` (revision 3) länkas först och `<namn>B` (revision 1) sedan. */
  async function tvaVersioner(namn: string): Promise<Uppdrag> {
    const u = await nyttUppdrag(B3, namn);
    await importeraOchGodkann(B3.id, B3.auth, { contract_id: u.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001,
      dokument: { ...FV_DOK, extern_id: `${namn}A`, revision: 3 } });
    await ok(B3, 'importera_leveranskontrakt', { contract_id: u.contractId, kontraktstext: LEVERANSKONTRAKT_NVR001,
      dokument: { ...FV_DOK, extern_id: `${namn}B`, revision: 1 } });
    return u;
  }

  it('KY h den gällande versionen går utanför spärren: den står kvar utan länk, och ingen yta faller tillbaka på den äldre', async () => {
    const u = await tvaVersioner('SparradGallande');
    const [a, b] = [driveLank('SparradGallandeA'), driveLank('SparradGallandeB')];
    expect((await yta(u)).klausuler.map((k) => k.lank), 'före domen').toEqual(Array(6).fill(b));
    await doma(u, 'SparradGallandeB', 'utanfor_sparr');

    const y = await yta(u);
    expect(y.versioner.map((v) => [v.extern_id, v.gallande, v.lank, v.hinder])).toEqual([
      ['SparradGallandeA', false, a, null], ['SparradGallandeB', true, null, 'utanfor_sparr'],
    ]);
    expect(y.klausuler.map((k) => [k.lank, k.revision])).toEqual(Array(6).fill([null, 1]));
    const lage = await ok(B3, 'las_uppdragslage', { project_id: u.projektId }) as Record<string, any>;
    expect(lage.avtal[0].klausuler).toEqual(y.klausuler);

    const kontraktet = await sida(B3, `${bas(u)}/kontraktet`);
    const karta = panelen(kontraktet, `karta-${u.contractId}`);
    expect(antal(karta, '<span data-klausul=')).toBe(6);
    expect(antal(karta.replace(/<[^>]*>/g, ''), KLAUSUL_VERSION_STANGD)).toBe(1);
    const rader = raderna(panelen(kontraktet, `versioner-${u.contractId}`));
    expect(rader).toHaveLength(2);
    expect(rader[0]).toContain('SparradGallandeB');
    expect(rader[0]).toContain(chip('Gäller', 'ok', '✓').value);
    expect(rader[0]).toContain(statusChip('utanfor_sparr').value);
    expect(rader[0]).toContain('revision 1');
    expect(normaliserad(rader[0]!)).toContain(VERSION_UTANFOR_SPARR);
    expect(rader[0]!.includes('<a '), 'den spärrade versionen har en länk').toBe(false);
    expect(rader[1]).toContain(chip('Tidigare version', 'muted', '○').value);
    expect(rader[1]).toContain(`href="${a}"`);

    const ytor: [string, string][] = [
      ['Kontraktet', kontraktet],
      ['brädan', await sida(B3, `${bas(u)}/leveranserna`)],
      ['tabellen', await sida(B3, `${bas(u)}/leveranserna?lage=tabell`)],
      ['Läget', await sida(B3, `${bas(u)}/laget`)],
    ];
    for (const [namn, html] of ytor) {
      expect(klausulankare(html), `${namn}: klausullänkar`).toBe(0);
      expect(html.includes(`href="${b}"`), `${namn}: den spärrade filens länk`).toBe(false);
      expect(html.includes(KLAUSUL_UTAN_DOKUMENT), `${namn}: påstår att dokumentet inte är länkat`).toBe(false);
    }
    for (const [namn, html] of ytor.slice(1, 3)) {
      expect(antal(html, `title="${KLAUSUL_VERSION_STANGD}"`), `${namn}: klausulens förklaring`).toBe(6);
    }
  });

  it('KY i en tidigare version går utanför spärren: den står kvar i historiken utan länk, och den gällande behåller klausulerna', async () => {
    const u = await tvaVersioner('SparradTidigare');
    const [a, b] = [driveLank('SparradTidigareA'), driveLank('SparradTidigareB')];
    await doma(u, 'SparradTidigareA', 'utanfor_sparr');

    const y = await yta(u);
    expect(y.versioner.map((v) => [v.extern_id, v.gallande, v.lank, v.hinder])).toEqual([
      ['SparradTidigareA', false, null, 'utanfor_sparr'], ['SparradTidigareB', true, b, null],
    ]);
    expect(y.klausuler.map((k) => k.lank)).toEqual(Array(6).fill(b));
    const html = await sida(B3, `${bas(u)}/kontraktet`);
    const rader = raderna(panelen(html, `versioner-${u.contractId}`));
    expect(rader).toHaveLength(2);
    expect(rader[1]).toContain('SparradTidigareA');
    expect(rader[1]).toContain(chip('Tidigare version', 'muted', '○').value);
    expect(rader[1]).toContain(statusChip('utanfor_sparr').value);
    expect(normaliserad(rader[1]!)).toContain(VERSION_UTANFOR_SPARR);
    expect(rader[1]!.includes('<a '), 'den spärrade versionen har en länk').toBe(false);
    expect(html.includes(`href="${a}"`), 'den spärrade filens länk på sidan').toBe(false);
    expect(antal(panelen(html, `karta-${u.contractId}`), `<a href="${b}" target="_blank" rel="noopener" data-klausul=`)).toBe(6);

    // Återflytten: svepets dom innanför ger länken tillbaka, och ingenting annat byter plats.
    await doma(u, 'SparradTidigareA', 'overifierad');
    expect((await yta(u)).versioner.map((v) => [v.extern_id, v.gallande, v.lank])).toEqual([
      ['SparradTidigareA', false, a], ['SparradTidigareB', true, b],
    ]);
  });

  it('KY j utkastets dokument efter ett utfall för filen: ingen länk i utkastet, och hindret står där länken stod', async () => {
    for (const hinder of ['utanfor_sparr', 'trasig']) {
      const u = await utkastavtal(B3, `KY j ${hinder}`);
      const id = hinder === 'trasig' ? 'UtkastTrasigt' : 'UtkastSparrat';
      const lank = driveLank(id);
      await ok(B3, 'importera_leveranskontrakt', { contract_id: u.contractId, kontraktstext: TABELLUTKAST,
        dokument: { ...UD_DOK, extern_id: id } });
      expect(redigeringsrad(await sida(B3, `${bas(u)}/kontraktet`)), `${hinder}: före domen`).toContain(`href="${lank}"`);
      await planteraReferens(B3, u.contractId, id, { extern_nyckel: 'drive#file', status: hinder });

      const y = await yta(u);
      expect(y.utkast, hinder).toEqual({ fragor: RUBRIKER, dokument: { extern_id: id, titel: UD_DOK.titel, lank: null, hinder } });
      const html = await sida(B3, `${bas(u)}/kontraktet`);
      const panel = panelen(html, `utkast-${u.contractId}`);
      const rad = redigeringsrad(panel);
      expect(rad, hinder).toContain(UTKAST_STANGT);
      expect(rad, hinder).toContain(statusChip(hinder).value);
      expect(rad, hinder).toContain(id);
      expect(rad.includes(UTKAST_EJ_LANKAT), `${hinder}: påstår att dokumentet inte är länkat`).toBe(false);
      expect(panel.includes(lank), `${hinder}: länken i utkastpanelen`).toBe(false);
      expect(antal(panel, '<li>')).toBe(2);
      const dok = panelen(html, `dok-${u.contractId}`);
      expect(dok.includes(chip('Ingen pekare', 'warn', '!').value), `${hinder}: Ingen pekare`).toBe(false);
      expect(dok, hinder).toContain(statusChip(hinder).value);
      expect(dok, hinder).toContain(id);
      // Spärren gäller filen: utanför spärren finns länken ingenstans på sidan.
      if (hinder === 'utanfor_sparr') expect(html.includes(lank), 'den spärrade filens länk på sidan').toBe(false);
    }
  });
});
