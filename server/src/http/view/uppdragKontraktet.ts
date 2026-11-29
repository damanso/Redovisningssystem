// Story 6.4 (FR-38, FR-36, FR-6, FR-14, FR-19): Kontraktets paneler för
// avtalets livscykel.
//
// David ska kunna skriva avtalet, veta var det ligger, se vad som ändrats och
// hänvisa till en klausul på en plats i uppdraget. Varje sådant verb har här
// ett element som bär det, och sidan visar vägen till dokumentet, aldrig dess
// innehåll: utkastets frågor står som rubriker med länk till dokumentet, och
// en kontraktsversion är en referens till filens egen revision i Drive.
//
// Tre beslut bär filen:
//
//  1. **En ritare för klausullänken.** `klausullank` är den enda platsen i
//     modulen som skriver klausulens attribut. Kontraktet, Leveranserna och
//     Läget ritar alltså samma länk till samma adress, och källtextprovet kan
//     pröva det.
//  2. **Verben är en sluten lista.** `verbattribut` är den enda som skriver
//     verbets attribut, och bara på de fyra bärarna.
//  3. **Inga egna regler.** Vilken version som gäller, vart en klausul leder och
//     när nästa bedömningstillfälle är räknas i lib och läsvägen. Panelerna
//     ritar bara det som kom, med husets klasser och tomlägenas dörrar.
//
// Filen är en ren funktion av sina argument: ingen databas, ingen klocka, ingen
// egen stil utöver husets marginaler och inget skript. Länkar ut till Drive
// öppnas i en ny flik.
import { chip, html, raw, referensvisning, statusChip, type Raw } from './html.js';
import { lasvardesFarskhet } from './uppdragForbrukning.js';
import { LASVAGSETIKETT, nastaTillfalle } from './uppdragUppfoljning.js';
import { ofullstandigtUnderlag, registretsTomlage, saknasIUnderlaget, verifieratTomt, type Vag } from './uppdragTomhet.js';
import { faltvarde, type Leverabelfalt } from '../../lib/leverabelfalt.js';
import type { Klausulvag, Kontraktsversion, Utkastdokument } from '../../lib/kontraktsdokument.js';
import type { Mattlasvag } from '../../lib/leveranskontrakt.js';
import type { Leverabelrad } from '../../services/uppdragRegister.js';
import type { Kontraktsyta } from '../../services/uppdragKontrakt.js';

/** Davids fyra verb, i hans ordning: skriva, veta var, hantera ändringar och hänvisa. */
export const VERBEN = ['skriva', 'veta-var', 'andringar', 'hanvisa'] as const;
export type Verb = typeof VERBEN[number];

/** Den enda som skriver verbets attribut, så att varje bärare går att räkna. */
export function verbattribut(v: Verb): Raw {
  return html` data-verb="${v}"`;
}

/** Under leveranskartan och i klausulens title när ingen kontraktsversion är länkad. */
export const KLAUSUL_UTAN_DOKUMENT = 'Kontraktsdokumentet är inte länkat än, så klausulerna kan inte öppnas härifrån.';
/** När en version gäller men inte kan öppnas: den finns, och ingen äldre tar dess plats (FR-36). */
export const KLAUSUL_VERSION_STANGD = 'Den gällande kontraktsversionen kan inte öppnas härifrån, och ingen äldre version tar dess plats. Kontraktets versioner säger varför.';
/** FR-35, FR-36: en version vars fil ändrats står kvar och säger det. */
export const VERSION_DRIVER = 'Filen i Drive har ändrats sedan versionen frystes. Den frysta versionen står kvar med sin revision och byts aldrig tyst; den läses i filens versionshistorik i Drive.';
export const VERSION_TRASIG = 'Filen finns inte längre i Drive, så versionen kan inte öppnas härifrån.';
export const VERSION_UTANFOR_SPARR = 'Filen ligger enligt svepet utanför uppdragets spärrmapp, så versionen kan inte öppnas härifrån. Den står kvar med sin revision, och ingen äldre version tar dess plats.';
export const UTKAST_REDIGERING = 'Öppna förhandlingsutkastet i Drive';
export const UTKAST_EJ_LANKAT = 'Förhandlingsutkastets dokument i Drive är inte länkat än.';
/** Utkastets dokument är länkat, men svepets utfall för filen stänger länken; chippet säger vilket. */
export const UTKAST_STANGT = 'Förhandlingsutkastets dokument kan inte öppnas härifrån.';
export const UTKAST_FORKLARING = 'Frågorna besvaras i dokumentet. Här står bara deras rubriker, och modulen redigerar aldrig texten själv.';

/** En versions läge i ord, nyckeln är hindret eller läget. Sluten: ett läge utan text får ingen mening. */
const VERSIONSTEXT: Readonly<Record<string, string>> = {
  drift: VERSION_DRIVER, trasig: VERSION_TRASIG, utanfor_sparr: VERSION_UTANFOR_SPARR,
};

/** Ett fält som saknas står där värdet hade stått, i samma form som registrets celler. */
const saknat = (text: string): Raw => html`<span class="muted">${text}</span>`;
/** Ett saknat värde i en rad, märkt så att färskhetsregeln inte läser det som ett tal. */
const saknatVarde = (text: string): Raw => html`<span class="muted" data-falt="saknas">${text}</span>`;

const bas = (companyId: string, y: Kontraktsyta): string => `/app/c/${companyId}/projects/${y.contract.project_id}`;
const tillDokumenten = (companyId: string, y: Kontraktsyta): Vag =>
  ({ mal: 'sida', bas: bas(companyId, y), sida: 'dokumenten', text: 'Öppna Dokumenten' });

/**
 * En leverabels klausul, ett klick från kontraktsdokumentet. Med en gällande
 * version som kan öppnas är klausulen en länk till dokumentet i Drive; annars
 * är den text, och `title` säger om ingen version är länkad eller om den
 * gällande är stängd. Ingen av formerna lägger till synlig text, så att cellen
 * läses som fältets eget värde i alla ytor. Förklaringen står en gång under
 * kartan. Anroparen ritar en saknad klausul själv.
 */
export function klausullank(v: Klausulvag): Raw {
  if (v.lank !== null) {
    return html`<a href="${v.lank}" target="_blank" rel="noopener" data-klausul="${v.kod}" title="Öppnar kontraktsdokumentet i Drive, revision ${String(v.revision)}">${v.klausul ?? ''}</a>`;
  }
  return html`<span data-klausul="${v.kod}" title="${v.revision === null ? KLAUSUL_UTAN_DOKUMENT : KLAUSUL_VERSION_STANGD}">${v.klausul ?? ''}</span>`;
}

/**
 * Veta var (FR-38): förhandlingsutkastets dokument som en pekare bland avtalets
 * vägar till Drive. Med ett hinder står id:t och svepets utfall där länken hade
 * stått, så att pekaren varken försvinner eller öppnar en stängd fil.
 */
export function utkastpekare(d: Utkastdokument): Raw {
  const namn = d.titel ?? 'Förhandlingsutkastet i Drive';
  return html`<p style="margin:10px 16px 4px">${d.lank === null
    ? html`<span>${namn}</span>` : html`<a href="${d.lank}" target="_blank" rel="noopener">${namn}</a>`}
    <span class="code" style="font-size:12px">${d.extern_id}</span>${d.hinder === null ? '' : html` ${statusChip(d.hinder)}`}
    <span class="muted">— förhandlingsutkastet, som Hermes läste in ur projektets Drive-mapp.</span></p>`;
}

const VECKODAGAR = ['måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag'] as const;

/** Rytmens intervall i ord, med ISO-veckodagen (måndag = 1); null utan intervall. */
export function intervalltext(dagar: number | null, veckodag: number | null): string | null {
  if (dagar === null) return null;
  const dag = veckodag === null ? undefined : VECKODAGAR[veckodag - 1];
  return `${dagar === 1 ? '1 dag' : `${String(dagar)} dagar`}${dag === undefined ? '' : ` · ${dag}`}`;
}

/** Skriva (FR-38): utkastets obesvarade frågor och vägen till dokumentet där de besvaras. */
export function utkastpanel(companyId: string, y: Kontraktsyta, idag: string): Raw {
  const id = y.contract.id;
  const dokument = y.utkast?.dokument ?? null;
  const lank = dokument?.lank ?? null;
  const fragor = y.varden.utkast.lage !== 'last' || y.utkast === null
    ? ofullstandigtUnderlag('kontraktet_utkastfragor_ej_lasta', {
      mening: 'Utkastets frågor är inte inlästa.',
      forklaring: 'Rubrikerna läses när Hermes läser in utkastet ur projektets Drive-mapp. Till dess står frågorna '
        + 'bara i dokumentet.',
      kalla: 'leveranskontraktet', senast: y.varden.utkast.last_nar, idag,
      vag: tillDokumenten(companyId, y),
    }, 'kort')
    : y.utkast.fragor.length === 0
      ? verifieratTomt('kontraktet_utkast_inga_fragor', {
        mening: 'Utkastet har inga obesvarade frågor.',
        forklaring: 'Rubrikerna läses ur utkastets frågeavsnitt, och ett utkast utan frågor väntar bara på att frysas.',
        vag: tillDokumenten(companyId, y),
      }, 'kort')
      : html`<ol style="margin:8px 16px 10px;padding-left:22px;line-height:1.6">${y.utkast.fragor.map((f) => html`<li>${
        lank === null ? f : html`<a href="${lank}" target="_blank" rel="noopener">${f}</a>`}</li>`)}</ol>`;
  return html`<section class="panel" style="margin-top:14px" aria-labelledby="utkast-${id}">
    <div class="panel__head"><h2 id="utkast-${id}">Utkastets obesvarade frågor</h2>${chip('Utkast', 'warn', '◔')}</div>
    <div class="panel__body">
      <p${verbattribut('skriva')} style="margin:10px 16px 4px">${dokument === null
        ? saknatVarde(UTKAST_EJ_LANKAT)
        : lank === null
          // Länkat men stängt: id:t och svepets utfall, aldrig «inte länkat».
          ? html`${UTKAST_STANGT} <span class="code" style="font-size:12px">${dokument.extern_id}</span>${
            dokument.hinder === null ? '' : html` ${statusChip(dokument.hinder)}`}`
          : html`<a href="${lank}" target="_blank" rel="noopener">${UTKAST_REDIGERING}</a>
          <span class="code" style="font-size:12px">${dokument.extern_id}</span><br>
          <span class="muted" style="font-size:12.5px">${UTKAST_FORKLARING}</span>`}</p>
      ${fragor}
      ${lasvardesFarskhet(y.varden.utkast, 'utkastets frågor', idag)}
    </div>
  </section>`;
}

/**
 * En versions rad: läget, referensen till filens revision och vad läget
 * betyder. Hindret går före läget i texten, eftersom det är skälet till att
 * länken saknas.
 */
function versionsrad(v: Kontraktsversion, idag: string): Raw {
  const referens = referensvisning({
    referens_id: v.id, sort: 'drive', extern_id: v.extern_id, extern_kalla: v.extern_kalla,
    titel: v.titel_vid_lankning, status: v.status, senast_verifierad: v.senast_verifierad, handelse_datum: v.handelse_datum,
  }, idag);
  // Husets referensritare härleder en adress även för en borttagen fil. Här
  // styr versionsregelns länk: behåll ritarens redan escapade text och status,
  // men gör dess länk till text när versionen inte kan öppnas (AC 6).
  const handling = v.lank === null
    ? raw(referens.value.replace(/<a\b[^>]*>/g, '<span>').replace(/<\/a>/g, '</span>'))
    : referens;
  const lage = v.hinder ?? v.status;
  const text = Object.hasOwn(VERSIONSTEXT, lage) ? VERSIONSTEXT[lage] : undefined;
  return html`<tr>
    <td>${v.gallande ? chip('Gäller', 'ok', '✓') : chip('Tidigare version', 'muted', '○')}</td>
    <td>${handling}${v.hinder !== null && v.hinder !== v.status ? html` ${statusChip(v.hinder)}` : ''}
      <span class="code">revision ${String(v.revision)}</span>
      ${text === undefined ? '' : html`<p style="margin:6px 0 0;font-size:12.5px">${text}</p>`}</td>
  </tr>`;
}

/**
 * Hantera ändringar (FR-36, FR-38): kontraktets versioner, den gällande först.
 * Den gällande är den senast länkade, aldrig den läget pekar ut, och en
 * tidigare version står kvar med sin egen länk. Ändringarnas datum och orsak
 * står i Tilläggen, som panelen länkar till.
 */
export function versionspanel(companyId: string, y: Kontraktsyta, idag: string): Raw {
  const id = y.contract.id;
  const n = y.versioner.length;
  return html`<section class="panel" style="margin-top:14px"${verbattribut('andringar')} aria-labelledby="versioner-${id}">
    <div class="panel__head"><h2 id="versioner-${id}">Kontraktets versioner</h2>
      ${n === 0 ? chip('Ingen version', 'warn', '!') : chip(n === 1 ? '1 version' : `${String(n)} versioner`, 'muted')}</div>
    <div class="panel__body">
      ${n === 0
        ? saknasIUnderlaget('kontraktet_ingen_version', {
          mening: 'Ingen fryst kontraktsversion är länkad.',
          forklaring: 'En version är dokumentets egen revision i Drive och länkas när Hermes läser in det frysta '
            + 'kontraktet. Ändringarna med datum och orsak står i Tilläggen.',
          vag: tillDokumenten(companyId, y),
        }, 'kort')
        : html`<div class="table-wrap" style="margin:10px 0 4px"><table>
            <thead><tr><th scope="col">Version</th><th scope="col">Handlingen i Drive</th></tr></thead>
            <tbody>${[...y.versioner].reverse().map((v) => versionsrad(v, idag))}</tbody></table></div>
          <p class="muted" style="margin:8px 16px 12px;font-size:12.5px">Versionen är filens egen revision i Drive,
            frusen när den länkades; den senast länkade gäller. Ändringarnas datum och orsak står i
            <a href="#tillagg-${id}">Tilläggen</a>.</p>`}
      ${lasvardesFarskhet(y.varden.versioner, 'versionerna', idag)}
    </div>
  </section>`;
}

/** Ett registerfält genom registrets enda källa till cellens värde. */
function falt(rad: Leverabelrad, f: Leverabelfalt): Raw {
  const v = faltvarde(rad, f);
  return v.lage === 'saknas' ? saknat(v.text) : html`${String(v.varde)}`;
}

/** Läsvägen med husets etikett; 0068 tillåter bara de kända vägarna eller ingen. */
function lasvagschip(lasvag: string | null): Raw {
  return lasvag !== null && Object.hasOwn(LASVAGSETIKETT, lasvag)
    ? chip(LASVAGSETIKETT[lasvag as Mattlasvag], 'info', '→')
    : chip('Läsväg saknas', 'neg', '!');
}

/**
 * Hänvisa (FR-38, FR-6, FR-19): leveranskartan, en rad per leverabel med
 * klausulen som länk till kontraktsdokumentet, acceptanskriteriet,
 * uppföljningsmåttet och dess läsväg. Ett tomt register säger sin orsak genom
 * registrets egen ritare, samma som Läget och Leveranserna.
 */
export function leveranskartapanel(companyId: string, y: Kontraktsyta, idag: string): Raw {
  const id = y.contract.id;
  const gallande = y.versioner.find((v) => v.gallande);
  const n = y.leveranskarta.length;
  return html`<section class="panel" style="margin-top:14px"${verbattribut('hanvisa')} aria-labelledby="karta-${id}">
    <div class="panel__head"><h2 id="karta-${id}">Leveranskartan</h2>
      ${y.registertomhet === null ? chip(n === 1 ? '1 leverabel' : `${String(n)} leverabler`, 'muted') : ''}</div>
    <div class="panel__body">
      ${/* Story 6.5: på telefonen staplar kanon tabellen, och ett långt ord i
            kriteriet («Förvaltningsdokumentationen») gjorde den bredare än sin
            plats. Samma ordbrytning som Leveransernas fält och Dokumenten. */ ''}
      ${y.registertomhet !== null
        ? registretsTomlage(y.registertomhet, { bas: bas(companyId, y), bolag: companyId }, 'kort')
        : html`<div class="table-wrap" style="margin:10px 0 4px;overflow-wrap:anywhere"><table>
            <thead><tr><th scope="col">Id</th><th scope="col">Leverabel</th><th scope="col">Klausul</th>
              <th scope="col">Acceptanskriterium</th><th scope="col">Uppföljningsmått</th><th scope="col">Läsväg</th></tr></thead>
            <tbody>${y.leveranskarta.map((rad, i) => {
              const klausul = faltvarde(rad, 'klausul');
              const vag = y.klausuler[i];
              return html`<tr>
                <td><strong class="code">${rad.kod}</strong></td>
                <td>${falt(rad, 'namn')}</td>
                <td>${klausul.lage === 'saknas' ? saknat(klausul.text)
                  : vag === undefined ? html`${String(klausul.varde)}` : klausullank(vag)}</td>
                <td>${falt(rad, 'acceptanskriterium')}</td>
                <td>${falt(rad, 'uppfoljningsmatt')}</td>
                <td>${lasvagschip(rad.matt_lasvag)}</td></tr>`;
            })}</tbody></table></div>
          ${gallande !== undefined && gallande.lank !== null ? ''
            : html`<p class="muted" style="margin:8px 16px 12px;font-size:12.5px">${
              gallande === undefined ? KLAUSUL_UTAN_DOKUMENT : KLAUSUL_VERSION_STANGD}</p>`}`}
      ${lasvardesFarskhet(y.varden.leveranskarta, 'leveranskartan', idag)}
    </div>
  </section>`;
}

// Ett saknat rytmfält säger vad databasen har, aldrig vad kontraktet innehåller:
// samma läge uppstår för ett avtal vars kontrakt aldrig lästs (som `INGEN_PERIOD`).
const INGEN_RYTM = 'Ingen rytm är inläst ur kontraktets del 4';
const INGET_INTERVALL = 'Inget intervall är inläst ur kontraktets del 4';
const INGEN_MOTTAGARKRETS = 'Ingen mottagarkrets är inläst ur kontraktets del 4';

/**
 * Rytmen och mottagarkretsen ur kontraktets del 4 (FR-14). Nästa tillfälle
 * ritas av uppföljningens ritare utan väg vidare: ankaret sätts på Bedömning,
 * och Kontraktet har inget formulär.
 */
export function kontraktsrytmpanel(y: Kontraktsyta, idag: string): Raw {
  const id = y.contract.id;
  const r = y.rytm;
  const intervall = intervalltext(r.bedomning_intervall_dagar, r.bedomning_veckodag);
  return html`<section class="panel" style="margin-top:14px" aria-labelledby="rytm-kontrakt-${id}">
    <div class="panel__head"><h2 id="rytm-kontrakt-${id}">Rytmen och mottagarkretsen</h2></div>
    <div class="panel__body"><div style="padding:6px 16px 8px">
      <p style="margin:6px 0 0">Rytm: ${r.rytm_text === null ? saknatVarde(INGEN_RYTM) : html`<b>${r.rytm_text}</b>`}</p>
      <p style="margin:6px 0 0">Intervall: ${intervall === null ? saknatVarde(INGET_INTERVALL) : intervall}</p>
      ${nastaTillfalle(r)}
      <p style="margin:8px 0 0">Mottagarkrets: ${r.rapport_mottagarkrets === null
        ? saknatVarde(INGEN_MOTTAGARKRETS) : r.rapport_mottagarkrets}</p>
    </div>
      ${lasvardesFarskhet(y.varden.rytm, 'rytmen', idag)}
    </div>
  </section>`;
}
