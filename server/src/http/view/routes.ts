import { LUCKRUBRIK, LUCKTEXT, mottagarpartlage, godkannandeformtext } from '../../lib/kontraktsluckor.js';
import { randomUUID } from 'node:crypto';
import { Router, urlencoded, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { Ore } from '../../domain/money.js';
import { config } from '../../config.js';
import { withTenantTransaction, withUserTransaction } from '../../db/tx.js';
import { writeAudit } from '../../services/auditService.js';
import { OrgNumberSchema, createOwnedCompany } from '../../services/companies.js';
import { kronorToOre } from '../../domain/money.js';
import { signToken as signAgentToken } from '../../lib/jwt.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, ReferenceNotFoundError } from '../../lib/errors.js';
import { EmailSchema, UuidSchema, safeText } from '../../lib/validation.js';
import { csvKronor, toCsv } from '../../lib/csv.js';
import { generateInvoicePdfFile, getInvoice, listInvoices } from '../../services/invoices.js';
import { FAKTURA_TEXT, lasFaktureringsunderlag, type Faktureringsunderlag } from '../../services/invoiceFromTime.js';
import { hasBeenVoucherLinked } from '../../services/draftDelete.js';
import { getInvoiceAppendix } from '../../services/invoiceAppendix.js';
import { HOUSEWORK_DISCLAIMER } from '../../services/housework.js';
import { getCustomer, getSupplier, listCustomers, listSuppliers, listArticles } from '../../services/parties.js';
import { getPartyCrm, type PartyType } from '../../services/crm.js';
import { attachReceiptFile, listReceipts } from '../../services/receipts.js';
import { singleFileUpload } from '../../lib/upload.js';
import { getApproval, listApprovals, listRecentDecisions, listaVantandeKoposter } from '../../services/approvals.js';
import { forslagskort, avgjordRad, utanUuid } from '../../services/approvalSummary.js';
import { approveAction, executeAction, rejectApproval, type ActionResult } from '../../actions/execute.js';
import { getAction } from '../../actions/registry.js';
import { vatReport } from '../../services/accounting/vatReport.js';
import { accountsPayableAging, accountsReceivableAging, balanceSheet, cashFlow, dashboard, generalLedger, incomeStatement, liquidityByMonth, liquidityForecast, monthlyRevenue, type LiquiditySourceStatus } from '../../services/reports.js';
import { listSupplierInvoices } from '../../services/supplierInvoices.js';
import { listRecurringInvoices } from '../../services/recurringInvoices.js';
import { getProject, listProjects, listTimeEntries, TILLATNA_BYTEN, type TimeEntryLink, type TimeEntryStatus } from '../../services/projects.js';
import { listContracts } from '../../services/contracts.js';
import { listaBedomningar, listaObesvaradeBegaranden, byggRapportunderlag, lasScopelinjer, BEDOMNINGSLAGEN,
  kalenderreferenser, lasBedomningsrytm, rytmUrKolumner,
  type Avtalsrytm, type Begaransrad, type Begaransvar, type Bedomningslage, type Bedomningsrad, type FrystaSiffror,
  type Kalenderreferens, type Rapportunderlag, type Scopelinje } from '../../services/uppdragBedomning.js';
import { bedomningsperiod, INGEN_BEDOMNING_SATT, periodensBedomning, type Bedomningsperiod } from '../../lib/bedomningsrytm.js';
import { listaScopefraser, listaSignaler, type AvgorSignalSvar, type Eskaleringsutkastrad, type Scopeavgorandrad,
  type Scopefras, type Signalrad } from '../../services/uppdragSignal.js';
import { signalveckor } from '../../lib/signalvecka.js';
import { signalorsak, TILLAGGSORSAK_MAX } from '../../lib/scopeavgorande.js';
import { listaReferenser, listaUnderlagsreferenser, tillReferensvisning } from '../../services/uppdragReferens.js';
import { lasLeverabelregister, lasRegistertomhet, type Leverabelrad, type Registerrad } from '../../services/uppdragRegister.js';
import type { Registertomhet } from '../../lib/registertomhet.js';
import { LEVERABELFALT, faltvarde, type Leverabelfalt } from '../../lib/leverabelfalt.js';
import { NASTA_TEXT, type Nastaleverans } from '../../lib/nastaLeverans.js';
import { GODKANNANDEKANALER, type Godkannandekanal } from '../../services/uppdragStatus.js';
import { lasKontraktsdokument, lasKontraktsyta, lasKontraktsparter, type LastaKontraktsparter, type Kontraktsyta, type Scopelinjerad } from '../../services/uppdragKontrakt.js';
import { klausulvagar, type Klausulvag } from '../../lib/kontraktsdokument.js';
import { SCOPELINJESORTER, type Scopelinjelage, type Scopelinjesort } from '../../lib/leveranskontrakt.js';
import { beslutsplats, beskrivHandling } from '../../services/uppdragBeslut.js';
import { TimmarSchema } from '../../lib/beslutsunderlag.js';
import { lasPlandelar, lasSvepfarskhet, lasUppdragslage, LEVERABELLAGEN, type Farskhet, type Uppdragslage } from '../../services/uppdragLage.js';
import { ANTECKNINGSLOGGEN_STANGD, listaUppdragsanteckningar, type Anteckningsrad } from '../../services/uppdragAnteckning.js';
import {
  lasDokumentforteckning,
  type Dokumentfamilj, type Dokumentforteckning, type Dokumentrad,
} from '../../services/uppdragDokument.js';
import type { Larm, Trosklar } from '../../lib/troskel.js';
import { lasUndantag } from '../../services/uppdragUndantag.js';
import { lasUppdragspengar, lasOplaneradeKostnader, type Kostnadsrad, type Avtalspengar, type Uppdragspengar } from '../../services/uppdragPengar.js';
import { KALLA_REDOVISNING, last, type Lasvarde } from '../../lib/lasvarde.js';
import { lasAvslutslista, lasAvslutsunderlag, type Avslutatavtal, type Avslutsunderlag } from '../../services/uppdragAvslut.js';
import { LEVERABELORD } from '../../lib/bedomningsbegaran.js';
import {
  byggPlan, grupperaEfterSlut, visaDatum, type Datumprecision, type Plan, type Plandel, type Planrad,
} from '../../lib/uppdragsplan.js';
import { ContractDraftSchema, type ContractDraftFields, type Kundtraff } from '../../services/contractExtraction.js';
import { TIDSHJALP, hhmm as tidHhMm, parseDuration } from '../../lib/duration.js';
import { arMarktForslag, MARKERAD_ORSAK } from '../../lib/forslagsmarkering.js';
import { assertEventInOrganization, assertPersonInOrganization, getEventFields, type EventFields, customerRelationSummary, dueAtFromLocal, getOrganization, getRetention, listCommitments, listOrganizations, listPeople } from '../../services/crmRelations.js';
import { correctedEventFields, correctedOrganizationFields, parseOpenForm, correctedCustomerFields, parseEditTarget, nameTakenOrganization, mergeCandidate, parseThreadCursor, formatThreadCursor, THREAD_CURSOR_ERROR, parsePersonParam, PERSON_PARAM_ERROR, daysSince, correctedPersonFields, captureTexts, promisedAtFromForm, RETENTION_MISSING_ERROR, retentionPeriodText } from '../../lib/crmRules.js';
import type { ProvenanceSource } from '../../services/crmProvenance.js';
import { CAPTURE_PATHS_IN_OPERATION, contactSuggestions, DEFAULT_SILENCE_DAYS, INCLUDE_UNCONFIRMED_AI_COMMITMENTS, relationState, todayView } from '../../services/crmDerivations.js';
import { openDeals, type OpenDeal, type OpenDeals } from '../../services/crmDeals.js';
import { searchCrm } from '../../services/crmMerge.js';
import { CONTRACT_ROLES, listContractChoices, listPersonContractRoles, type ContractChoice, type PersonContractRole } from '../../services/crmContractRoles.js';
import { ORG_ROLLER, SFARFILTER, type SfarFilter } from '../../services/crmSfar.js';
import {
  angraFelText, angraPrivatFlytt, flyttaTillPrivat, flyttFelText, lasPrivatFlytt, lasPrivatIntern, NYCKEL as FLYTT_NYCKEL,
  privataForslag, type FlyttRad,
} from '../../services/crmPrivat.js';
import { arGdprRaderad } from '../../services/gdpr.js';
import { arEpostnamn, markeraOlikaPersoner, namnetAvviker, namnforslag, rattaPersonnamn,
  slaIhopPersoner, stadbild, type StadPerson, type Utfall } from '../../services/crmStadning.js';
import { steeringOverview } from '../../services/steering.js';
import { contractUsageReport, unbilledTimeReport, type CapStatusLabel } from '../../services/timeReports.js';
import { OSORTERAT } from '../../services/timeProposals.js';
import { isThreadFilter, relationThread, THREAD_PAGE_SIZE, type ThreadEvent, type ThreadFilter, type ThreadKind } from '../../services/crmThread.js';
import { consolidatedOverview } from '../../services/consolidated.js';
import { inviteMember, listMembers, removeMember, setMemberRole } from '../../services/team.js';
import { expenseBreakdown, keyRatios, topCustomers } from '../../services/analytics.js';
import { removeStoredFile, resolveStoredPath, validateUpload, writeStoredFile } from '../../services/fileStorage.js';
import { listDocuments } from '../../services/documents.js';
import { checkApprovalDependency } from '../../actions/dependencies.js';
import { getUserId } from '../middleware/authenticate.js';
import type { Referensvisning } from '../../lib/referens.js';
import { aiMarkning, amount, chip, direktFarskhet, entityLink, errorPage, esc, eyebrow, farskhetsrad, farskhetstid, html, kronor, layout, loginPage, money, monthlyChart, raw, referensvisning, registerPage as registerAccountPage, statusChip, statusEtikett, totpChallengePage, type EntityKind, type Raw } from './html.js';
import { clearSessionCookie, issuePendingSession, issueSession, page, readPendingUserId, registerUser, verifyCredentials, viewAuth } from './auth.js';
import { beginTotpSetup, changePassword, confirmTotp, disableTotp, getProfile, updateName, verifyLoginTotp } from '../../services/profile.js';
import { listNotifications, markAllRead, markRead, unreadCount } from '../../services/notifications.js';
import { emailEnabled } from '../../services/email.js';
import { mailtoLank, type Nejutkast } from '../../lib/utkast.js';
import { listBankTransactions } from '../../services/bankImport.js';
import { kontrolleraSieInnehall } from '../../services/sieImport.js';
import { exportFiscalYearSie } from '../../services/sie.js';
import { listEmployees, listPayslips } from '../../services/payroll.js';
import { k2AnnualReport, k2ManagementReport, type K2Report, type K2Section, type ManagementReport } from '../../services/k2.js';
import { runTaxReminders, setOpeningTaxLoss, setVatPeriod, taxOverview } from '../../services/taxes.js';
import { taxPlanning } from '../../services/taxPlanning.js';
import { listFixedAssets } from '../../services/fixedAssets.js';
import { addTaxAdjustment, deleteTaxAdjustment, ink2rReport, ink2sReport, type Ink2rReport, type Ink2sResult } from '../../services/ink2.js';
import { vatDeclaration, type VatBox, type VatDeclaration } from '../../services/vatDeclaration.js';
import { generateInk2Sru } from '../../services/sruExport.js';
import { generateK2Ixbrl } from '../../services/ixbrlExport.js';
import { agiDeclaration, generateAgiXml } from '../../services/agi.js';
import { generateKu10Xml } from '../../services/ku10.js';
import { k10Computation, generateK10Sru, type K10Result } from '../../services/k10.js';
import { k10Prefill } from '../../services/k10Store.js';
import { ecSalesList, generateEcSalesFile, type EcSalesList } from '../../services/ecSalesList.js';
import { createFiscalYear, listFiscalYears } from '../../services/accounting/fiscalYears.js';
import { destination, destinationsAdress, destinationsFraga, ruttensAgare } from './kontrakt.js';
import { mandatdel, undantagssida } from './undantagsvyn.js';
import { bedomningsmarke } from './bedomningsmarke.js';
import { rytmpanel, TAK_INTE_LAST, takstatusChipYta, uppfoljningspanel } from './uppdragUppfoljning.js';
import { lasvardesdel, lasvardesFarskhet, nivapanel, ofordeladUppdrag, svepvardesFarskhet } from './uppdragForbrukning.js';
import { golvmarkering, troskelnsFarskhet, troskelregel, utanEgenRamLista } from './uppdragTroskel.js';
import { prognosplatsHtml } from './uppdragPrognos.js';
import { ofullstandigtUnderlag, registretsTomlage, saknasIUnderlaget, verifieratTomt } from './uppdragTomhet.js';
import {
  klausullank, kontraktsrytmpanel, leveranskartapanel, utkastpanel, utkastpekare, verbattribut, versionspanel,
} from './uppdragKontraktet.js';
import { kostnadstackning } from './kostnadstackning.js';
import { likviditet } from './likviditet.js';
import { pipen } from './pipen.js';

// En väg in för varje fångstmening i tomlägen och hintar (FR-31): de fem ytorna
// (Idag, Relationer, åtagandevyn, Lova något och kundkortets Åtaganden) skriver
// ingen egen, så att de bara nämner vägar i drift och följer konstanten när en
// ny väg tas i drift. Undantagen är personregistrets ingress och kundkortets rad
// under Kontaktpersoner, som skriver sin egen text och inte läser konstanten.
const CAPTURE_TEXTS = captureTexts(CAPTURE_PATHS_IN_OPERATION);

export const viewRouter = Router();
// AD-10:s prejudikat i http/app.ts: stora formulär läses av sin egen parser
// först efter viewAuth. Varje annan vybegäran behåller gränsen på 16 kB.
function isLargeImportForm(method: string, path: string): boolean {
  return method === 'POST' && /^\/c\/[^/]+\/import\/(sie|bank)$/.test(path);
}
const globalFormParser = urlencoded({ extended: false, limit: '16kb' });
viewRouter.use((req, res, next) => {
  if (isLargeImportForm(req.method, req.path)) {
    next();
    return;
  }
  globalFormParser(req, res, next);
});

// ---- Autentisering ----
viewRouter.get('/login', (req, res) => {
  // Destinationen foljer med IN i formularet som ett dolt falt, sa att den
  // overlever POST:en. Bara ett kant id -- ett okant slappas tyst, aldrig
  // vidare som en adress.
  res.type('html').send(loginPage(undefined, destination(req.query.destination)?.id).value);
});

viewRouter.post(
  '/login',
  rateLimit({ windowMs: 60_000, limit: config.isTest ? 100_000 : 20, standardHeaders: true, legacyHeaders: false }),
  page(async (req, res) => {
    assertSameOrigin(req);
    const mal = destination((req.body as { destination?: unknown }).destination);
    const parsed = z.object({ email: z.string().max(254), password: z.string().max(200) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).type('html').send(loginPage('Fyll i e-post och lösenord.', mal?.id).value);
      return;
    }
    const user = await verifyCredentials(parsed.data.email, parsed.data.password);
    if (!user) {
      res.status(401).type('html').send(loginPage('Fel e-post eller lösenord.', mal?.id).value);
      return;
    }
    if (user.totpEnabled) {
      // Lösenordet stämmer men kontot har 2FA → utfärda mellansteg och be om kod.
      issuePendingSession(res, user.id);
      res.redirect('/app/login/2fa' + destinationsFraga(mal));
      return;
    }
    issueSession(res, user.id);
    res.redirect(mal ? '/app/' + destinationsFraga(mal) : '/app');
  }),
);

// Självbetjänad registrering i webbvyn (samma logik som API:ts /register).
viewRouter.get('/register', (_req, res) => {
  res.type("html").send(registerAccountPage().value);
});

viewRouter.post(
  '/register',
  rateLimit({ windowMs: 60_000, limit: config.isTest ? 100_000 : 20, standardHeaders: true, legacyHeaders: false }),
  page(async (req, res) => {
    assertSameOrigin(req);
    const parsed = z
      .object({ name: safeText(200), email: EmailSchema, password: z.string().min(8).max(200) })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) {
      const body = req.body as { email?: string; name?: string };
      res.status(400).type('html').send(
        registerAccountPage('Kontrollera uppgifterna: namn krävs, giltig e-post och lösenord (minst 8 tecken).', {
          email: typeof body.email === 'string' ? body.email : undefined,
          name: typeof body.name === 'string' ? body.name : undefined,
        }).value,
      );
      return;
    }
    let userId: string;
    try {
      userId = await registerUser(parsed.data.email, parsed.data.password, parsed.data.name);
    } catch (err) {
      if (err instanceof ConflictError) {
        res.status(409).type('html').send(
          registerAccountPage('Det finns redan ett konto med den e-posten. Logga in i stället.', {
            email: parsed.data.email,
            name: parsed.data.name,
          }).value,
        );
        return;
      }
      throw err;
    }
    issueSession(res, userId);
    res.redirect('/app');
  }),
);

// Andra steget i 2FA-inloggning: kräver en giltig pending-cookie + TOTP-kod.
viewRouter.get('/login/2fa', page(async (req, res) => {
  const mal = destination(req.query.destination);
  const pending = readPendingUserId(req);
  if (!pending) { res.redirect('/app/login' + destinationsFraga(mal)); return; }
  res.type('html').send(totpChallengePage(undefined, mal?.id).value);
}));

viewRouter.post('/login/2fa',
  rateLimit({ windowMs: 60_000, limit: config.isTest ? 100_000 : 20, standardHeaders: true, legacyHeaders: false }),
  page(async (req, res) => {
    assertSameOrigin(req);
    const mal = destination((req.body as { destination?: unknown }).destination);
    const pending = readPendingUserId(req);
    if (!pending) { res.redirect('/app/login' + destinationsFraga(mal)); return; }
    const code = z.string().max(12).safeParse((req.body as { code?: unknown }).code);
    const ok = code.success && await withUserTransaction(pending, (client) => verifyLoginTotp(client, pending, code.data));
    if (!ok) {
      res.status(401).type('html').send(totpChallengePage('Fel kod. Försök igen.', mal?.id).value);
      return;
    }
    issueSession(res, pending); // ersätter pending-cookien med en full session
    res.redirect(mal ? '/app/' + destinationsFraga(mal) : '/app');
  }),
);

viewRouter.post('/logout', (req, res) => {
  assertSameOrigin(req);
  clearSessionCookie(res);
  res.redirect('/app/login');
});

// Allt nedan kräver inloggning.
viewRouter.use(viewAuth);

// Företagsval.
/**
 * Jämlika ingångar: /app/g/ekonomi, /app/g/projekt, /app/g/crm.
 *
 * Hermes huvudmeny är identisk i tre kodbaser och kan inte känna till vilket
 * bolag som är valt — därför slår den här rutten upp bolaget själv, med samma
 * fråga som bolagsväljaren på /app. Ett bolag går rakt in; flera visar
 * väljaren med målet bevarat, så att valet inte kastar bort vart man var på
 * väg.
 *
 * Redovisningen är inte längre taket över projekt och CRM. Den är en av
 * fyra jämlika delar (Astras analys 2026-09-09 §3).
 */
const OMRADESMAL: Record<string, string> = {
  ekonomi: '',
  projekt: 'projects',
  crm: 'relations',
  // Min sida (9/11): /app/g/min är adressen som läggs på telefonens hemskärm.
  min: 'min-sida',
};

/**
 * Omradets INGANG i navigationskontraktet. Bolagsvaljaren ar sjalv ingangen:
 * utan det har id:t bar sidan varken omradesnamn eller markering, och sager
 * alltsa ingenting om var man ar (WCAG 2.4.8). Id:na ar kontraktets egna —
 * navigation.test.ts kraver att de finns, sa ett omdopt id faller dar och
 * inte tyst har.
 */
const OMRADESINGANG: Record<string, string> = {
  ekonomi: 'accounting_entry',
  projekt: 'projects_entry',
  crm: 'crm_entry',
};

viewRouter.get(
  '/g/:omrade',
  page(async (req, res) => {
    const mal = OMRADESMAL[String(req.params.omrade)];
    if (mal === undefined) {
      res.status(404).type('html').send(
        layout({ title: 'Finns inte', body: html`<h1>Området finns inte</h1>
          <p class="lede">Kända områden: ekonomi, projekt, crm.</p>` }).value);
      return;
    }
    const userId = getUserId(req);
    const companies = await withUserTransaction(userId, async (client) => {
      const r = await client.query<{ id: string; name: string }>(
        `SELECT c.id, c.name FROM companies c JOIN company_members m ON m.company_id = c.id
         WHERE m.user_id = $1 ORDER BY c.name`,
        [userId],
      );
      return r.rows;
    });
    if (companies.length === 1) {
      res.redirect(`/app/c/${companies[0]!.id}${mal ? '/' + mal : ''}`);
      return;
    }
    const rubrik =
      req.params.omrade === 'projekt' ? 'Projekt'
        : req.params.omrade === 'crm' ? 'CRM'
          : 'Redovisning';
    const body = html`<div class="page-head"><div>${eyebrow('Välj bolag')}<h1>${rubrik}</h1>
        <p class="lede">Området finns per bolag. Välj vilket.</p></div></div>
      ${
        companies.length === 0
          ? html`<div class="empty"><div class="big">Inga bolag ännu</div>
              Skapa ett bolag på <a href="/app">startsidan</a> först.</div>`
          : html`<div class="kpi-grid" style="margin-top:14px">
              ${companies.map(
                (c) => html`<a class="kpi" href="/app/c/${c.id}${mal ? '/' + mal : ''}"
                    style="text-decoration:none;color:inherit;display:block">
                  <div class="v" style="font-size:18px">${c.name}</div>
                  <div class="muted" style="font-size:12.5px;margin-top:6px">Öppna →</div>
                </a>`,
              )}
            </div>`
      }`;
    res.type('html').send(
      layout({ title: rubrik, ingang: OMRADESINGANG[String(req.params.omrade)], body }).value,
    );
  }),
);

viewRouter.get(
  '/',
  page(async (req, res) => {
    // BOLAGSUPPLOSNINGEN. En meny som inte vet vilket bolag som galler lankar
    // hit med ?destination=<id> i stallet for att gissa ett bolags-id.
    // Parametern bar ett ID ur navigationskontraktet, aldrig en retur-URL.
    const mal = destination(req.query.destination);
    if (req.query.destination !== undefined && mal === undefined) {
      res.status(404).type('html').send(layout({
        title: 'Okänd destination',
        body: html`<div class="page-head"><div><h1>Okänd destination</h1>
          <p class="lede">Adressen bad om en destination som inte finns i
          navigationskontraktet. Den avvisas — ett okänt mål gissas aldrig.</p>
          </div></div><p><a class="btn btn--ghost btn--sm" href="/app">Till dina bolag</a></p>`,
      }).value);
      return;
    }
    const userId = getUserId(req);
    const companies = await withUserTransaction(userId, async (client) => {
      const r = await client.query<{ id: string; name: string; role: string }>(
        `SELECT c.id, c.name, m.role FROM companies c JOIN company_members m ON m.company_id = c.id
         WHERE m.user_id = $1 ORDER BY c.name`,
        [userId],
      );
      return r.rows;
    });
    if (mal) {
      // Ett mal som inte behover ett bolag gar direkt.
      const utan = destinationsAdress(mal, null);
      if (utan) { res.redirect(utan); return; }
      // Ett tillgangligt bolag valjs at honom. Flera kraver ett val. Noll
      // visar befintligt flode for att skapa bolag -- och behaller avsikten.
      if (companies.length === 1) {
        res.redirect(destinationsAdress(mal, companies[0]!.id)!);
        return;
      }
    }
    const malLank = (id: string): string =>
      (mal ? destinationsAdress(mal, id) : null) ?? `/app/c/${id}`;
    const created = typeof req.query.skapat === 'string';
    const body = html`<div class="page-head"><div>${eyebrow('Välj bolag')}
        <h1>${mal ? mal.label : 'Dina bolag'}</h1>
        <p class="lede">${
          mal
            ? html`${mal.hint} — välj vilket bolag det gäller.`
            : html`Öppna ett bolag för att se dess bokföring.`
        }</p></div></div>
      ${felNotis(req)}
      ${
        companies.length === 0
          ? html`<div class="empty"><div class="big">Inga bolag ännu</div>Skapa ditt första bolag nedan för att komma igång.</div>`
          : html`<div class="kpi-grid" style="margin-top:14px">
              ${companies.map(
                (c) => html`<a class="kpi" href="${malLank(c.id)}" style="text-decoration:none;color:inherit;display:block">
                  <div class="l">${chip(roleLabel(c.role), c.role === 'owner' ? 'info' : 'muted')}</div>
                  <div class="v" style="font-size:18px;margin-top:9px">${c.name}</div>
                  <div class="muted" style="font-size:12.5px;margin-top:6px">Öppna →</div>
                </a>`,
              )}
            </div>
            ${companies.length > 1 ? html`<p class="lede" style="margin-top:16px"><a class="btn btn--ghost btn--sm" href="/app/consolidated">Se koncernöversikt över alla bolag →</a></p>` : ''}`
      }
      <div class="panel" style="margin-top:22px;max-width:520px">
        <div class="panel__head"><h2>Skapa bolag</h2></div>
        <div class="panel__body" style="padding:16px">
          ${created ? html`<p class="notice">Bolaget skapades.</p>` : ''}
          <form method="post" action="/app/companies" style="display:flex;flex-direction:column;gap:12px">
            ${mal ? html`<input type="hidden" name="destination" value="${mal.id}">` : ''}
            <label class="field" style="margin:0"><span>Bolagsnamn</span>
              <input type="text" name="name" required autofocus placeholder="T.ex. Mitt Företag AB"></label>
            <label class="field" style="margin:0"><span>Organisationsnummer (valfritt)</span>
              <input type="text" name="org_number" placeholder="5560123456"></label>
            <button class="btn btn--primary" type="submit" style="align-self:flex-start">Skapa bolag</button>
          </form>
        </div>
      </div>`;
    res.type('html').send(layout({ title: 'Bolag', body }).value);
  }),
);

// Skapa bolag från vyn — SAMMA tjänst och validering som API:t (createOwnedCompany:
// RLS-säker sekvens, ägar-medlemskap, audit, normaliserat org.nr NNNNNN-NNNN).
// Webbvyn är alltid människa (viewAuth), så ingen agent-kontroll behövs.
viewRouter.post(
  '/companies',
  page(async (req, res) => {
    assertSameOrigin(req);
    const userId = getUserId(req);
    const parsed = z
      .object({ name: safeText(200), org_number: OrgNumberSchema.optional() })
      .safeParse({ name: (req.body as { name?: unknown }).name, org_number: (req.body as { org_number?: unknown }).org_number || undefined });
    if (!parsed.success) {
      res.redirect(`/app/?fel=${encodeURIComponent('Kontrollera namnet och org.numret (NNNNNN-NNNN).')}`);
      return;
    }
    const company = await createOwnedCompany(userId, parsed.data);
    // Avsikten overlever bolagsskapandet: bad han om Fakturor innan han hade
    // ett bolag ar det Fakturor han ska landa pa, inte en oversikt.
    const mal = destination((req.body as { destination?: unknown }).destination);
    res.redirect((mal && destinationsAdress(mal, company.id)) ?? `/app/c/${company.id}`);
  }),
);

// Skapa räkenskapsår från vyn (kom-igång-kortet på översikten).
viewRouter.post(
  '/c/:companyId/fiscal-years',
  page(async (req, res) => {
    assertSameOrigin(req);
    const userId = getUserId(req);
    const companyId = parseCompanyId(req.params.companyId);
    const parsed = z
      .object({
        // safeText(20): samma kontrakt som REST-API:ts CreateFiscalYearSchema.
        label: safeText(20),
        start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .safeParse(req.body);
    if (!parsed.success) { res.redirect(`/app/c/${companyId}`); return; }
    try {
      await withTenantTransaction(userId, companyId, (client) =>
        createFiscalYear(client, companyId, userId, {
          label: parsed.data.label, startDate: parsed.data.start_date, endDate: parsed.data.end_date,
        }));
    } catch (err) {
      if (err instanceof ConflictError || err instanceof BadRequestError) { res.redirect(`/app/c/${companyId}`); return; }
      throw err;
    }
    res.redirect(`/app/c/${companyId}`);
  }),
);

// Anslut AI (Claude Desktop / MCP): ägaren mintar ett agent-token och får en
// färdig konfig. Agent-token kan BEGÄRA åtgärder men aldrig godkänna dem — känsliga
// operationer hamnar i "Att göra" och måste godkännas av en människa.
// S-1, beslut #156: läsnyckeln (`lasnyckel`) är ett agent-token som bara kan
// läsa; den är till för Hermes kö och får ingen Claude Desktop-konfig.
function connectPageBody(companyId: string, companyName: string, token: string | null, lasnyckel: boolean): Raw {
  const configJson = token
    ? `{
  "mcpServers": {
    "redovisning": {
      "command": "node",
      "args": ["<SÖKVÄG-TILL-REPOT>/server/dist/mcp/server.js"],
      "env": {
        "REDOVISNING_API_URL": "http://127.0.0.1:3000",
        "REDOVISNING_COMPANY_ID": "${companyId}",
        "REDOVISNING_AGENT_TOKEN": "${token}"
      }
    }
  }
}`
    : '';
  return html`<div class="page-head"><div>${eyebrow('Anslut AI')}<h1>Anslut Claude Desktop</h1>
      <p class="lede">Låt en AI (via MCP) sköta bokföringen i ${companyName}. AI:t kan <strong>föreslå och begära</strong> åtgärder — men känsliga saker (bokföra, låsa period) hamnar i <strong>Att göra</strong> och måste godkännas av dig som människa.</p></div></div>
    <div class="panel" style="max-width:720px">
      <div class="panel__head"><h2>Skapa AI-token</h2></div>
      <div class="panel__body" style="padding:16px">
        ${
          token && lasnyckel
            ? html`<div class="empty" style="text-align:left;padding:12px 14px">${chip('Läsnyckel skapad', 'ok', '✓')} <span class="muted">Kopiera nu — den visas bara denna enda gång.</span></div>
                <pre style="background:var(--surface-2);padding:14px;border-radius:8px;font-size:12.5px;white-space:pre-wrap;word-break:break-all;margin-top:12px">${token}</pre>
                <h3 style="margin:20px 0 6px">Lägg nyckeln hos Hermes</h3>
                <p class="lede">Spara nyckeln i filen <code>~/.hermes/redovisning-lasnyckel</code> med läget 0600. Den kan bara läsa: varje försök att skriva avvisas. Den gäller lika länge som ett AI-token.</p>`
            : token
            ? html`<div class="empty" style="text-align:left;padding:12px 14px">${chip('Token skapad', 'ok', '✓')} <span class="muted">Kopiera nu — det visas bara denna enda gång.</span></div>
                <pre style="background:var(--surface-2);padding:14px;border-radius:8px;font-size:12.5px;white-space:pre-wrap;word-break:break-all;margin-top:12px">${token}</pre>
                <h3 style="margin:20px 0 6px">Klistra in i Claude Desktop</h3>
                <p class="lede">Öppna <code>~/Library/Application Support/Claude/claude_desktop_config.json</code> och klistra in nedan. Byt <code>&lt;SÖKVÄG-TILL-REPOT&gt;</code> mot din projektmapp (t.ex. <code>/Users/dittnamn/redovisningssystem</code>). Kör <code>npm run build</code> en gång och starta om Claude Desktop.</p>
                <pre style="background:var(--surface-2);padding:14px;border-radius:8px;font-size:12.5px;white-space:pre-wrap;word-break:break-all">${configJson}</pre>`
            : html`<p class="lede">Skapa ett token som Claude Desktop använder för att nå ${companyName}. Det är låst till detta bolag och giltigt i 30 dagar.</p>
                <form method="post" action="/app/c/${companyId}/connect/token" style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;margin-top:8px">
                  <label class="field" style="margin:0;flex:1;max-width:320px"><span>Namn (valfritt)</span><input type="text" name="name" placeholder="Claude Desktop"></label>
                  <label class="field" style="margin:0"><span>Nyckel</span><select name="scope"><option value="" selected>AI-token — kan föreslå och begära åtgärder</option><option value="read">Läsnyckel — kan bara läsa</option></select></label>
                  <button class="btn btn--primary" type="submit">Skapa AI-token</button>
                </form>
                <p class="muted">Läsnyckeln är för Hermes kö: den kan bara läsa, och varje försök att skriva avvisas.</p>`
        }
      </div>
    </div>`;
}

viewRouter.get('/c/:companyId/connect', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const { name, role } = await withTenantTransaction(userId, companyId, async (client, actorRole) => {
    const company = await loadCompany(client, companyId);
    return { name: company.name, role: actorRole };
  });
  // Icke-ägare får en förklaring i stället för ett formulär som skulle sluta i 403.
  const body = role === 'owner'
    ? connectPageBody(companyId, name, null, false)
    : html`<div class="page-head"><div>${eyebrow('Anslut AI')}<h1>Anslut Claude Desktop</h1></div></div>
        <div class="empty"><div class="big">Endast ägaren</div>AI-token skapas av bolagets ägare — be dem gå hit och skapa ett.</div>`;
  res.type('html').send(layout({ title: 'Anslut AI', companyId, companyName: name, active: 'connect', body }).value);
}));

viewRouter.post('/c/:companyId/connect/token', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  // S-1, beslut #156: valet av nyckel är en sluten lista. Utelämnat eller tomt
  // ger ett vanligt AI-token som i dag och `read` läsnyckeln; varje annat värde
  // (bara möjligt med ett förfalskat formulär) avvisas innan något signeras
  // eller auditloggas.
  const scope = (req.body as { scope?: unknown }).scope;
  const lasnyckel = scope === 'read';
  if (scope !== undefined && scope !== '' && !lasnyckel) throw new BadRequestError('invalid_input', 'Okänt val av nyckel.');
  // safeParse: ett för långt/ogiltigt namn ska inte ge en 500-sida — namnet är
  // bara en audit-etikett, så ogiltigt värde ignoreras hellre än stoppar.
  const nameParsed = safeText(100).optional().safeParse((req.body as { name?: unknown }).name || undefined);
  const name = nameParsed.success ? nameParsed.data : undefined;
  const result = await withTenantTransaction(userId, companyId, async (client, actorRole) => {
    if (actorRole !== 'owner') throw new ForbiddenError('only_owner', 'Bara ägaren kan skapa AI-token.');
    const company = await loadCompany(client, companyId);
    await writeAudit(client, {
      companyId, userId, action: 'agent_token.minted', entityType: 'company', entityId: companyId,
      details: { name: name ?? null, via: 'web', ...(lasnyckel ? { scope: 'read' } : {}) },
    });
    const token = signAgentToken(userId, { actor: 'agent', company_id: companyId, ...(lasnyckel ? { scope: 'read' } : {}) }, config.AI_AGENT_TOKEN_TTL_SECONDS);
    return { token, companyName: company.name };
  });
  res.type('html').send(layout({ title: 'Anslut AI', companyId, companyName: result.companyName, active: 'connect', body: connectPageBody(companyId, result.companyName, result.token, lasnyckel) }).value);
}));

// Konsoliderad koncernöversikt: nyckeltal summerade över alla bolag användaren
// är medlem i. Varje bolags siffror hämtas i sin egen tenant-transaktion.
viewRouter.get('/consolidated', page(async (req, res) => {
  const userId = getUserId(req);
  const con = await consolidatedOverview(userId);
  const t = con.totals;
  const body = html`<div class="page-head"><div>${eyebrow('Koncern')}<h1>Konsoliderad översikt</h1>
      <p class="lede">Nyckeltal summerade över ${con.truncated ? html`${String(con.rows.length)} av dina ${String(con.total_companies)}` : html`dina ${String(con.rows.length)}`} bolag. <a href="/app/">← Bolag</a></p></div></div>
    ${con.truncated ? html`<p class="lede">${chip(`Endast de ${String(con.rows.length)} första bolagen (alfabetiskt) summeras här`, 'warn', '!')}</p>` : ''}
    <div class="kpi-grid">
      ${kpiCell('Kundfordringar', amount(t.receivables_ore))}
      ${kpiCell('Leverantörsskulder', amount(t.payables_ore))}
      ${kpiCell('Likvida medel', amount(t.bank_ore))}
      ${kpiCell('Resultat (i år)', amount(t.result_ore))}
    </div>
    ${
      con.rows.length === 0
        ? html`<div class="empty"><div class="big">Inga bolag</div>Du är inte medlem i något bolag.</div>`
        : html`<div class="table-wrap" style="margin-top:16px"><table>
            <thead><tr><th>Bolag</th><th>Roll</th><th class="num">Kundfordringar</th><th class="num">Lev.skulder</th><th class="num">Likvida medel</th><th class="num">Resultat</th><th class="num">Att göra</th></tr></thead>
            <tbody>${con.rows.map((r) => html`<tr>
              <td><a href="/app/c/${r.company_id}">${r.company_name}</a></td>
              <td>${chip(roleLabel(r.role), r.role === 'owner' ? 'info' : 'muted')}</td>
              <td class="num">${amount(r.receivables_ore, { unit: false })}</td>
              <td class="num">${amount(r.payables_ore, { unit: false })}</td>
              <td class="num">${amount(r.bank_ore, { unit: false })}</td>
              <td class="num">${amount(r.result_ore, { unit: false })}</td>
              <td class="num">${r.pending_approvals ? chip(String(r.pending_approvals), 'warn') : ''}</td></tr>`)}
              <tr class="subtot"><td><strong>Summa</strong></td><td></td>
                <td class="num"><strong>${amount(t.receivables_ore, { unit: false })}</strong></td>
                <td class="num"><strong>${amount(t.payables_ore, { unit: false })}</strong></td>
                <td class="num"><strong>${amount(t.bank_ore, { unit: false })}</strong></td>
                <td class="num"><strong>${amount(t.result_ore, { unit: false })}</strong></td>
                <td class="num">${t.pending_approvals ? chip(String(t.pending_approvals), 'warn') : ''}</td></tr>
            </tbody></table></div>`
    }`;
  res.type('html').send(layout({ title: 'Koncernöversikt', body }).value);
}));

// Kontosida: profil, lösenordsbyte och tvåfaktor. Toppnivå (ej bolagsbunden).
function accountBody(profile: { name: string; email: string; totp_enabled: boolean }, notice?: string): Raw {
  return html`<div class="page-head"><div>${eyebrow('Konto')}<h1>Ditt konto</h1>
      <p class="lede">Namn, lösenord och tvåfaktor. <a href="/app/">← Bolag</a></p></div></div>
    ${notice ? html`<p class="lede">${chip(notice, 'ok', '✓')}</p>` : ''}
    <div class="panel"><div class="panel__head"><h2>Profil</h2></div><div class="panel__body" style="padding:14px 16px">
      <form method="post" action="/app/account/name" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
        <label class="field" style="margin:0"><span>Namn</span><input type="text" name="name" value="${profile.name}" required maxlength="200"></label>
        <button class="btn btn--primary" type="submit">Spara namn</button></form>
      <p class="muted" style="font-size:12.5px;margin-top:10px">E-post: ${profile.email} · Notiser via e-post: ${emailEnabled() ? 'aktiva' : 'ej konfigurerade (kräver SMTP)'}</p></div></div>
    <div class="panel" style="margin-top:14px"><div class="panel__head"><h2>Byt lösenord</h2></div><div class="panel__body" style="padding:14px 16px">
      <form method="post" action="/app/account/password" style="display:grid;gap:10px;max-width:360px">
        <label class="field" style="margin:0"><span>Nuvarande lösenord</span><input type="password" name="current" autocomplete="current-password" required></label>
        <label class="field" style="margin:0"><span>Nytt lösenord (minst 12 tecken)</span><input type="password" name="new" autocomplete="new-password" minlength="12" required></label>
        <button class="btn btn--primary" type="submit">Byt lösenord</button></form></div></div>
    <div class="panel" style="margin-top:14px"><div class="panel__head"><h2>Tvåfaktor (2FA)</h2>${profile.totp_enabled ? chip('Aktiverad', 'ok') : chip('Av', 'muted')}</div>
      <div class="panel__body" style="padding:14px 16px">${
        profile.totp_enabled
          ? html`<p class="lede">Tvåfaktor är aktiverad. För att stänga av, ange en aktuell kod.</p>
              <form method="post" action="/app/account/totp/disable" style="display:flex;gap:8px;align-items:flex-end">
                <label class="field" style="margin:0"><span>Engångskod</span><input type="text" name="code" inputmode="numeric" maxlength="6" pattern="[0-9]*" required></label>
                <button class="btn btn--ghost" type="submit">Stäng av 2FA</button></form>`
          : html`<p class="lede">Lägg till ett extra lager säkerhet med en autentiseringsapp (Google Authenticator, Authy m.fl.).</p>
              <form method="post" action="/app/account/totp/begin"><button class="btn btn--primary" type="submit">Aktivera tvåfaktor</button></form>`
      }</div></div>`;
}

function totpSetupBody(secret: string, otpauthUri: string): Raw {
  return html`<div class="page-head"><div>${eyebrow('Tvåfaktor')}<h1>Aktivera tvåfaktor</h1>
      <p class="lede">Lägg till hemligheten i din autentiseringsapp och bekräfta med en kod. <a href="/app/account">← Konto</a></p></div></div>
    <div class="panel"><div class="panel__body" style="padding:16px">
      <p>1. Öppna din autentiseringsapp och lägg till ett nytt konto med denna nyckel (manuell inmatning):</p>
      <p class="code" style="font-size:18px;letter-spacing:2px;user-select:all;margin:10px 0">${secret}</p>
      <p class="muted" style="font-size:12.5px;word-break:break-all">Eller använd URI:n: ${otpauthUri}</p>
      <p style="margin-top:14px">2. Ange den sexsiffriga koden appen visar:</p>
      <form method="post" action="/app/account/totp/confirm" style="display:flex;gap:8px;align-items:flex-end;margin-top:6px">
        <label class="field" style="margin:0"><span>Engångskod</span><input type="text" name="code" inputmode="numeric" maxlength="6" pattern="[0-9]*" required autofocus></label>
        <button class="btn btn--primary" type="submit">Bekräfta & aktivera</button></form></div></div>`;
}

viewRouter.get('/account', page(async (req, res) => {
  const userId = getUserId(req);
  const profile = await withUserTransaction(userId, (client) => getProfile(client, userId));
  const notice = typeof req.query.ok === 'string' ? decodeURIComponent(req.query.ok).slice(0, 80) : undefined;
  res.type('html').send(layout({ title: 'Konto', body: accountBody(profile, notice) }).value);
}));

function accountRedirect(res: import('express').Response, okMsg: string, run: () => Promise<unknown>): Promise<void> {
  return run().then(() => { res.redirect(`/app/account?ok=${encodeURIComponent(okMsg)}`); }, (err) => {
    if (err instanceof BadRequestError || err instanceof ConflictError) {
      res.redirect(`/app/account?ok=${encodeURIComponent(err.message)}`); return;
    }
    throw err;
  });
}

viewRouter.post('/account/name', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const name = z.string().min(1).max(200).parse((req.body as { name?: unknown }).name);
  await accountRedirect(res, 'Namnet är uppdaterat.', () => withUserTransaction(userId, (c) => updateName(c, userId, name)));
}));

viewRouter.post('/account/password', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const b = z.object({ current: z.string().max(200), new: z.string().max(200) }).parse(req.body);
  await accountRedirect(res, 'Lösenordet är bytt.', () => withUserTransaction(userId, (c) => changePassword(c, userId, b.current, b.new)));
}));

viewRouter.post('/account/totp/begin', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  try {
    const setup = await withUserTransaction(userId, (c) => beginTotpSetup(c, userId));
    res.type('html').send(layout({ title: 'Aktivera 2FA', body: totpSetupBody(setup.secret, setup.otpauth_uri) }).value);
  } catch (err) {
    if (err instanceof ConflictError) { res.redirect('/app/account'); return; }
    throw err;
  }
}));

viewRouter.post('/account/totp/confirm', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const code = z.string().max(12).parse((req.body as { code?: unknown }).code);
  await accountRedirect(res, 'Tvåfaktor är aktiverad.', () => withUserTransaction(userId, (c) => confirmTotp(c, userId, code)));
}));

viewRouter.post('/account/totp/disable', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const code = z.string().max(12).parse((req.body as { code?: unknown }).code);
  await accountRedirect(res, 'Tvåfaktor är avstängd.', () => withUserTransaction(userId, (c) => disableTotp(c, userId, code)));
}));

// Notiser (in-app). Bell/länk i appbaren visar antal olästa.
viewRouter.get('/notifications', page(async (req, res) => {
  const userId = getUserId(req);
  const { list, unread } = await withUserTransaction(userId, async (client) => ({
    list: await listNotifications(client, userId, {}),
    unread: await unreadCount(client, userId),
  }));
  const body = html`<div class="page-head"><div>${eyebrow('Notiser')}<h1>Dina notiser</h1>
      <p class="lede">${emailEnabled() ? 'E-postnotiser är aktiverade.' : 'E-post är inte konfigurerad — notiser visas här i appen. (E-postutskick kräver SMTP-inställningar.)'} <a href="/app/">← Bolag</a></p></div>
      <div class="actions">${list.some((n) => !n.read_at) ? html`<form method="post" action="/app/notifications/read-all" style="margin:0"><button class="btn btn--ghost btn--sm" type="submit">Markera alla som lästa</button></form>` : ''}</div></div>
    ${
      list.length === 0
        ? html`<div class="empty"><div class="big">Inga notiser</div>Här dyker viktiga händelser upp.</div>`
        : html`<div class="log">${list.map((n) => html`<div class="log-row" style="${n.read_at ? '' : 'background:var(--surface-2, rgba(79,107,237,.06))'}">
            <div class="log-when">${n.created_at.replace('T', ' ').slice(0, 16)}${n.read_at ? '' : html` ${chip('Ny', 'info')}`}</div>
            <div class="log-what"><strong>${n.title}</strong>${n.body ? html`<br>${n.body}` : ''}
              ${n.link ? html`<br><a href="${n.link}">Öppna →</a>` : ''}</div></div>`)}</div>`
    }`;
  res.type('html').send(layout({ title: 'Notiser', unread, body }).value);
}));

viewRouter.post('/notifications/read-all', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  await withUserTransaction(userId, (c) => markAllRead(c, userId));
  res.redirect('/app/notifications');
}));

viewRouter.post('/notifications/:id/read', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const id = parseApprovalId(req.params.id);
  await withUserTransaction(userId, (c) => markRead(c, userId, id));
  res.redirect('/app/notifications');
}));

// ---- Bolagskontext: ALLTID från URL + verifierat medlemskap (ingen global
// "current company" — regression mot den gamla currentCompanyId-buggen). ----
async function loadCompany(client: PoolClient, companyId: string): Promise<{ id: string; name: string }> {
  const r = await client.query<{ id: string; name: string }>('SELECT id, name FROM companies WHERE id = $1', [companyId]);
  if (!r.rows[0]) throw new NotFoundError('company');
  return r.rows[0];
}

// Ogiltigt bolags-id i vyn → HTML-404 (inte ett JSON-valideringsfel).
function parseCompanyId(value: unknown): string {
  const parsed = UuidSchema.safeParse(value);
  if (!parsed.success) throw new NotFoundError('company');
  return parsed.data.toLowerCase();
}

/**
 * Kör en action som människa från ett vy-formulär — SAMMA action-lager som AI:t
 * använder (validering, tenant-härledning, audit). write-actions utförs direkt;
 * sensitive hamnar i godkännandekön och vi skickar användaren till Att göra.
 * Valideringsfel ger en redirect tillbaka med ?fel=1 (ingen felsida för formulärslarv).
 *
 * `avvikelse` (valfri) läser ett lyckat svar och ger en text när utfallet inte
 * blev det formuläret lovade. Texten står då i sidans notis, så att svaret
 * inte kastas tyst (Story 1.9, "Inga tysta utfall").
 *
 * `lyckat` (valfri, Story 1.11) läser ett lyckat svar och ger platsen dit
 * redirecten leder, när den inte är `backTo` — undantagsvyn leder till
 * beslutets plats på Läget, och felen tillbaka till vyn.
 * `felParametrar` bär valfria adressvärden från verksamhetsfelet till sidans notis.
 */
const FORM_FEL = 'Något i formuläret gick inte att spara — kontrollera fälten (belopp med siffror, t.ex. 1234,50) och försök igen.';

async function runViewAction(
  req: Request,
  res: import('express').Response,
  companyId: string,
  actionName: string,
  input: Record<string, unknown>,
  backTo: string,
  avvikelse?: (result: ActionResult) => string | undefined,
  lyckat?: (result: Extract<ActionResult, { status: 'ok' }>) => Promise<string>,
  felParametrar?: (err: BadRequestError | ConflictError) => Record<string, string> | undefined,
  vantande?: string,
): Promise<void> {
  const userId = getUserId(req);
  let result;
  try {
    result = await executeAction({ companyId, userId, actor: 'human', actionName, input });
  } catch (err) {
    // Skilj på formulärslarv och verksamhetsregler: zod-fel får den generella
    // formulärtexten; BadRequest/Conflict bär redan ett begripligt svenskt
    // meddelande (t.ex. "verifikationsdatum utanför räkenskapsåret", "perioden
    // är låst") — visa DET i stället för en vilseledande beloppshint.
    if (err instanceof z.ZodError) {
      res.redirect(`${backTo}${backTo.includes('?') ? '&' : '?'}fel=${encodeURIComponent(FORM_FEL)}`);
      return;
    }
    if (err instanceof BadRequestError || err instanceof ConflictError) {
      const extra = Object.entries(felParametrar?.(err) ?? {})
        .map(([key, value]) => `&${key}=${encodeURIComponent(value)}`).join('');
      res.redirect(`${backTo}${backTo.includes('?') ? '&' : '?'}fel=${encodeURIComponent(err.message)}${extra}`);
      return;
    }
    throw err;
  }
  const text = avvikelse?.(result);
  if (text) {
    res.redirect(`${backTo}${backTo.includes('?') ? '&' : '?'}fel=${encodeURIComponent(text)}`);
    return;
  }
  if (lyckat && result.status === 'ok') {
    res.redirect(await lyckat(result));
    return;
  }
  res.redirect(result.status === 'pending_approval' ? vantande ?? `/app/c/${companyId}/approvals` : backTo);
}

/**
 * "1 234,56" | "1234.56" → öre (heltal ≥ 0). null om ogiltigt. Delegerar till
 * domänens kronorToOre (money.ts) — samma decimalsäkra parsning som resten av
 * systemet, ingen egen flyttalsvariant.
 */
function kronorTillOre(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  try {
    const ore = kronorToOre(value.replace(/\s/g, ''));
    return ore >= 0 ? ore : null;
  } catch {
    return null;
  }
}

/** Minuter → svenska timmar med två decimaler (25 → "0,42") — samma som PDF:en. */
function timmar(minutes: number): string {
  return new Intl.NumberFormat('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minutes / 60);
}

/** Felnotis (?fel=<text>) för sidor med formulär. Texten HTML-escapas av html``. */
function felNotis(req: Request, formatText: (text: string) => string = (text) => text): Raw | '' {
  const fel = req.query.fel;
  if (typeof fel !== 'string' || !fel) return '';
  return html`<p class="notice">${formatText(fel === '1' ? FORM_FEL : fel)}</p>`;
}

/**
 * Räkenskapsåret som innehåller ett givet datum — dokumentets datum styr vilket
 * år det bokförs i (inte "senaste året": en 2024-faktura ska in i 2024 även när
 * 2025 finns). null om inget år täcker datumet.
 */
async function fiscalYearForDate(client: PoolClient, companyId: string, isoDate: string): Promise<string | null> {
  const r = await client.query<{ id: string }>(
    'SELECT id FROM fiscal_years WHERE company_id = $1 AND $2::date BETWEEN start_date AND end_date LIMIT 1',
    [companyId, isoDate],
  );
  return r.rows[0]?.id ?? null;
}

/** Finns något räkenskapsår alls? (styr om bokför-knappar visas). */
async function hasFiscalYear(client: PoolClient, companyId: string): Promise<boolean> {
  const r = await client.query('SELECT 1 FROM fiscal_years WHERE company_id = $1 LIMIT 1', [companyId]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * `sidan` (valfri) bär sidans objekt och kanons markeringsval till `layout()`.
 * Story 1.11: uppdragsytans sidor sätter `markering: 'page'` här.
 */
function pageFor(
  active: string,
  title: string,
  render: (client: PoolClient, companyId: string, req: Request) => Promise<Raw>,
  sidan: { objekt?: string; markering?: 'page' } = {},
) {
  return page(async (req, res) => {
    const userId = getUserId(req);
    const companyId = parseCompanyId(req.params.companyId);
    const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
      const company = await loadCompany(client, companyId);
      return { name: company.name, body: traffytan(sidan.markering === 'page', await render(client, companyId, req)) };
    });
    // AC 2 omfattar också Att göras sidram. Bara visningstexten maskas.
    const companyName = active === 'approvals' ? utanUuid(name) : name;
    res.type('html').send(layout({ title, companyId, companyName, active, ...sidan, body }).value);
  });
}

async function reportingPeriod(client: PoolClient, companyId: string): Promise<{ from: string; to: string }> {
  const r = await client.query<{ start_date: string; end_date: string }>(
    'SELECT start_date::text, end_date::text FROM fiscal_years WHERE company_id = $1 ORDER BY start_date DESC LIMIT 1',
    [companyId],
  );
  return r.rows[0]
    ? { from: r.rows[0].start_date, to: r.rows[0].end_date }
    : { from: '0001-01-01', to: '9999-12-31' };
}

const MANADER_KORT = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
/** "27 nov" — med året när datumet ligger ett annat år än `idag`. */
function dagManad(iso: string, idag: string): string {
  const [ar, manad, dag] = iso.split('-');
  const text = `${Number(dag)} ${MANADER_KORT[Number(manad) - 1]}`;
  return ar === idag.slice(0, 4) ? text : `${text} ${ar}`;
}

// Dashboard
viewRouter.get(
  '/c/:companyId',
  pageFor('', 'Översikt', async (client, companyId) => {
    // Utan räkenskapsår går ingenting att bokföra — visa ett kom-igång-kort i stället.
    const fyCount = await client.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM fiscal_years WHERE company_id = $1', [companyId]);
    if (fyCount.rows[0]!.n === '0') {
      const yr = new Date().getFullYear(); // innevarande år som förslag; användaren kan ändra
      return html`<div class="page-head"><div>${eyebrow('Kom igång')}<h1>Skapa räkenskapsår</h1>
          <p class="lede">Bokföringen behöver ett räkenskapsår innan du kan skapa fakturor, kvitton och rapporter.</p></div></div>
        <div class="panel" style="max-width:520px">
          <div class="panel__head"><h2>Nytt räkenskapsår</h2></div>
          <div class="panel__body" style="padding:16px">
            <form method="post" action="/app/c/${companyId}/fiscal-years" style="display:flex;flex-direction:column;gap:12px">
              <label class="field" style="margin:0"><span>Namn</span>
                <input type="text" name="label" required value="${String(yr)}" placeholder="2025"></label>
              <div style="display:flex;gap:12px">
                <label class="field" style="margin:0;flex:1"><span>Startdatum</span>
                  <input type="date" name="start_date" required value="${String(yr)}-01-01"></label>
                <label class="field" style="margin:0;flex:1"><span>Slutdatum</span>
                  <input type="date" name="end_date" required value="${String(yr)}-12-31"></label>
              </div>
              <button class="btn btn--primary" type="submit" style="align-self:flex-start">Skapa räkenskapsår</button>
            </form>
          </div>
        </div>`;
    }
    const period = await reportingPeriod(client, companyId);
    const d = await dashboard(client, companyId, period);
    const trend = await monthlyRevenue(client, companyId);
    const kpi = (label: string, value: Raw) => html`<div class="kpi"><div class="l">${label}</div><div class="v">${value}</div></div>`;
    const resultGood = d.result_ore >= 0;
    return html`<div class="page-head"><div>${eyebrow('Översikt')}<h1>Så går det just nu</h1></div></div>
      <div class="hero">
        <div class="hero-card hero-card--accent">
          <div class="l muted" style="font-size:13px;font-weight:550">Årets resultat</div>
          <div class="big">${amount(d.result_ore, { signed: true })}</div>
          <div class="hero-note">${chip(resultGood ? 'Vinst hittills' : 'Förlust hittills', resultGood ? 'ok' : 'neg', resultGood ? '▲' : '▼')}
            <span>Räkenskapsår ${period.from} – ${period.to}</span></div>
        </div>
        <div class="hero-card">
          <div class="l muted" style="font-size:13px;font-weight:550">Likvida medel</div>
          <div class="big">${amount(d.bank_ore)}</div>
          <div class="hero-note"><span>Bokfört på bankkontona 1910–1940 per ${dagManad(d.bank_as_of, d.bank_as_of)}${
            d.bank_last_voucher_date ? ` · senast bokförd bankhändelse ${dagManad(d.bank_last_voucher_date, d.bank_as_of)}` : ''
          }</span></div>
          ${
            d.bank_import_date === null
              ? html`<div class="hero-note"><span>Banken är inte inläst – talet är bokföringen. <a href="/app/c/${companyId}/import#bank-csv">Importera kontoutdraget</a> för att stämma av.</span></div>`
              : d.bank_statement_date === null || d.bank_statement_ore === null
                ? html`<div class="hero-note"><span>Banken inläst t.o.m. ${dagManad(d.bank_import_date, d.bank_as_of)}, men kontoutdraget saknar saldo – det går inte att stämma av.</span></div>`
                : html`<div class="hero-note"><span>Banken ${dagManad(d.bank_statement_date, d.bank_as_of)}: ${amount(d.bank_statement_ore)}</span>${
                    d.bank_diff_ore !== null && d.bank_diff_ore !== 0
                      ? chip(`Skillnad mot bokföringen: ${money(d.bank_diff_ore)} kr`, 'warn', '!')
                      : ''
                  }</div>`
          }
          ${
            d.bank_future_ore !== 0
              ? html`<div class="hero-note"><span>${amount(d.bank_future_ore)} bokfört med datum efter i dag ingår inte.</span></div>`
              : ''
          }
        </div>
      </div>
      <div class="kpi-grid">
        ${kpi('Kundfordringar', amount(d.receivables_ore))}
        ${kpi('Leverantörsskulder', amount(d.payables_ore))}
        ${kpi('Fakturor', html`<span class="num">${String(d.invoice_count)}</span>`)}
        ${kpi('Kvitton', html`<span class="num">${String(d.receipt_count)}</span>`)}
        ${kpi('Verifikat', html`<span class="num">${String(d.voucher_count)}</span>`)}
      </div>
      <div class="panel" style="margin-top:20px">
        <div class="panel__head"><h2>Intäkter och kostnader</h2><span class="muted" style="font-size:12.5px">Senaste 12 månaderna</span></div>
        <div class="panel__body" style="padding:16px">
          ${monthlyChart(trend)}
          <div class="chart-legend">
            <span class="k"><span class="sw" style="background:var(--accent)"></span>Intäkter</span>
            <span class="k"><span class="sw" style="background:var(--ink-3);opacity:.5"></span>Kostnader</span>
          </div>
        </div>
      </div>
      <div class="panel" style="margin-top:20px">
        <div class="panel__head"><h2>Att göra</h2>${
          d.pending_approvals > 0
            ? chip(`${d.pending_approvals} väntar`, 'warn', '◔')
            : chip('Inget väntar', 'ok', '✓')
        }</div>
        <div class="panel__body" style="padding:16px">
          ${
            d.pending_approvals > 0
              ? html`<p class="lede" style="margin:0 0 12px">AI:t har föreslagit bokföringar som behöver din granskning innan de bokförs.</p>
                  <a class="btn btn--primary btn--sm" href="/app/c/${companyId}/approvals">Granska förslag →</a>`
              : html`<p class="lede" style="margin:0">Du är i kapp. Inga AI-förslag väntar på godkännande just nu.</p>`
          }
        </div>
      </div>`;
  }),
);

// Huvudbok / verifikationslista
viewRouter.get(
  '/c/:companyId/ledger',
  pageFor('ledger', 'Huvudbok', async (client, companyId) => {
    const vouchers = await generalLedger(client, companyId, { limit: 100 });
    return html`<div class="page-head"><div>${eyebrow('Huvudbok')}<h1>Huvudbok</h1>
        <p class="lede">Varje affärshändelse blir ett verifikat. Öppna “Visa konteringen” för debet och kredit.</p></div></div>
      ${
        vouchers.length === 0
          ? html`<div class="empty"><div class="big">Inga verifikat ännu</div>Bokförda fakturor och kvitton dyker upp här.</div>`
          : vouchers.map((v) => {
              const total = v.lines.reduce((s, l) => s + Number(l.debit_ore || 0), 0);
              // Ankaret gör verifikatet adresserbart: en faktura kan peka på
              // SITT verifikat i stället för att lämna av en i listan.
              return html`<article class="voucher" id="v-${v.id}">
                <div class="voucher__head">
                  <span class="voucher__id">${v.series}${v.number}</span>
                  <span class="voucher__date">${v.voucher_date}</span>
                  <span class="voucher__desc">${v.description}</span>
                  <span style="margin-left:auto">${amount(total)}</span>
                </div>
                <details class="kontering">
                  <summary>Visa konteringen · ${v.lines.length} rader</summary>
                  <table><thead><tr><th>Konto</th><th>Text</th><th class="num">Debet</th><th class="num">Kredit</th></tr></thead><tbody>
                  ${v.lines.map(
                    (l) => html`<tr><td class="code">${l.account_number}</td><td>${l.description ?? ''}</td>
                      <td class="num">${l.debit_ore ? amount(l.debit_ore, { unit: false }) : ''}</td>
                      <td class="num">${l.credit_ore ? amount(l.credit_ore, { unit: false }) : ''}</td></tr>`,
                  )}
                  </tbody></table>
                </details>
              </article>`;
            })
      }`;
  }),
);

// Rapporter: resultat, balans, moms
viewRouter.get(
  '/c/:companyId/reports',
  pageFor('reports', 'Rapporter', async (client, companyId) => {
    const period = await reportingPeriod(client, companyId);
    const is = await incomeStatement(client, companyId, period.from, period.to);
    const bs = await balanceSheet(client, companyId, period.to);
    const vat = await vatReport(client, companyId, period.from, period.to);
    const rowsFor = (rows: { account_number: number; name: string; balance_ore: number }[]) =>
      rows.map((r) => html`<tr><td class="code">${r.account_number}</td><td>${r.name}</td><td class="num">${amount(r.balance_ore, { unit: false })}</td></tr>`);
    const section = (heading: string, rows: { account_number: number; name: string; balance_ore: number }[], total: Ore, totalLabel: string) =>
      html`<h3>${heading}</h3>
        <div class="table-wrap"><table><thead><tr><th>Konto</th><th>Namn</th><th class="num">Belopp</th></tr></thead>
        <tbody>${rows.length ? rowsFor(rows) : html`<tr><td class="muted" colspan="3">Inga poster.</td></tr>`}
        <tr class="subtot"><td></td><td>${totalLabel}</td><td class="num">${amount(total, { unit: false })}</td></tr></tbody></table></div>`;
    const balanced = bs.difference_ore === 0;
    return html`<div class="page-head"><div>${eyebrow('Rapporter')}<h1>Rapporter</h1>
        <p class="lede">Period: ${period.from} – ${period.to}</p></div>
        <div class="actions">
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/reports/export/income.csv">Resultat (CSV)</a>
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/reports/export/balance.csv">Balans (CSV)</a>
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/reports/export/vat.csv">Moms (CSV)</a>
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/reports/export/ledger.csv">Huvudbok (CSV)</a>
        </div></div>

      <section class="statement">
        <div class="statement__cap"><h2>Resultaträkning</h2></div>
        ${section('Intäkter', is.revenue, is.total_revenue_ore, 'Summa intäkter')}
        ${section('Kostnader', is.expense, is.total_expense_ore, 'Summa kostnader')}
        <div class="statement__total"><span>Resultat</span>${amount(is.result_ore, { signed: true })}</div>
      </section>

      <section class="statement">
        <div class="statement__cap"><h2>Balansräkning</h2><p class="lede" style="margin:0 0 8px">Per ${bs.as_of}</p></div>
        ${section('Tillgångar', bs.assets, bs.total_assets_ore, 'Summa tillgångar')}
        ${section('Skulder', bs.liabilities, bs.total_liabilities_ore, 'Summa skulder')}
        ${section('Eget kapital', bs.equity, bs.total_equity_ore, 'Summa eget kapital')}
        ${bs.unclassified.length > 0
          ? section('Ej klassificerade konton (saknar kontotyp)', bs.unclassified, bs.unclassified.reduce((s, r) => s + r.balance_ore, 0), 'Summa oklassificerat')
          : ''}
        <div class="balance-status">${
          balanced
            ? chip('Balanserar', 'ok', '✓')
            : chip(`Avvikelse ${money(bs.difference_ore)} kr`, 'neg', '!')
        }<span class="muted">Tillgångar ${money(bs.total_assets_ore)} kr = Skulder + eget kapital + resultat ${money(bs.total_liabilities_ore + bs.total_equity_ore + bs.result_ore)} kr</span></div>
      </section>

      <section class="statement">
        <div class="statement__cap"><h2>Momsrapport</h2></div>
        <div class="table-wrap"><table><tbody>
          <tr><td>Utgående moms (försäljning)</td><td class="num">${amount(vat.output_vat_ore, { unit: false })}</td></tr>
          <tr><td>Ingående moms (inköp)</td><td class="num">${amount(vat.input_vat_ore, { unit: false })}</td></tr>
        </tbody></table></div>
        <div class="statement__total"><span>Att betala</span>${amount(vat.net_to_pay_ore, { signed: true })}</div>
      </section>`;
  }),
);

// K2-årsredovisning (bokslut): resultat- och balansräkning i K2-uppställning + noter.
// Ett UNDERLAG för manuell inlämning — ingen digital inlämning till Bolagsverket.
function k2SectionRows(sec: K2Section, hasPrev: boolean): Raw {
  return html`${sec.lines.map((l) => html`<tr><td>${l.label}</td><td class="num">${amount(l.amount_ore, { unit: false })}</td>${hasPrev ? html`<td class="num muted">${l.prev_ore === null ? '' : amount(l.prev_ore, { unit: false })}</td>` : ''}</tr>`)}`;
}
function forvaltningsberattelseBody(companyId: string, fyId: string, m: ManagementReport, r: K2Report): Raw {
  const ek = m.equity_changes;
  return html`<section class="statement"><div class="statement__cap"><h2>Förvaltningsberättelse</h2></div>
    <h3>Verksamheten</h3>
    ${m.business_description
      ? html`<p>${m.business_description}</p>`
      : html`<p class="muted">Ingen verksamhetsbeskrivning angiven.</p>`}
    <form method="post" action="/app/c/${companyId}/annual/description" style="display:grid;gap:8px;max-width:640px;margin:8px 0 16px">
      <input type="hidden" name="fy" value="${fyId}">
      <textarea name="business_description" rows="3" placeholder="Beskriv bolagets verksamhet…" style="width:100%">${m.business_description ?? ''}</textarea>
      <div><button class="btn btn--ghost btn--sm" type="submit">Spara verksamhetstext</button></div></form>

    <h3>Flerårsöversikt</h3>
    <div class="table-wrap"><table><thead><tr><th>Nyckeltal</th>${m.flerarsoversikt.map((y) => html`<th class="num">${y.year}</th>`)}</tr></thead><tbody>
      <tr><td>Nettoomsättning</td>${m.flerarsoversikt.map((y) => html`<td class="num">${amount(y.net_revenue_ore, { unit: false })}</td>`)}</tr>
      <tr><td>Resultat efter finansiella poster</td>${m.flerarsoversikt.map((y) => html`<td class="num">${amount(y.result_after_financial_ore, { unit: false })}</td>`)}</tr>
      <tr><td>Balansomslutning</td>${m.flerarsoversikt.map((y) => html`<td class="num">${amount(y.balance_total_ore, { unit: false })}</td>`)}</tr>
      <tr><td>Soliditet</td>${m.flerarsoversikt.map((y) => html`<td class="num">${y.solidity_permille === null ? '–' : `${(y.solidity_permille / 10).toFixed(1)} %`}</td>`)}</tr>
    </tbody></table></div>

    <h3 style="margin-top:14px">Förändringar i eget kapital</h3>
    <div class="table-wrap"><table><thead><tr><th></th><th class="num">Aktiekapital</th><th class="num">Balanserat resultat</th><th class="num">Årets resultat</th></tr></thead><tbody>
      <tr><td>Belopp vid årets ingång</td><td class="num">${amount(ek.opening_aktiekapital_ore, { unit: false })}</td><td class="num">${amount(ek.opening_balanserat_ore, { unit: false })}</td><td class="num"></td></tr>
      <tr><td>Årets resultat</td><td class="num"></td><td class="num"></td><td class="num">${amount(ek.arets_resultat_ore, { unit: false })}</td></tr>
      <tr class="subtot"><td><strong>Belopp vid årets utgång</strong></td><td class="num"><strong>${amount(ek.closing_aktiekapital_ore, { unit: false })}</strong></td><td class="num"><strong>${amount(ek.closing_balanserat_ore, { unit: false })}</strong></td><td class="num"><strong>${amount(m.resultatdisposition.arets_resultat_ore, { unit: false })}</strong></td></tr>
    </tbody></table></div>

    <h3 style="margin-top:14px">Resultatdisposition</h3>
    <p>Till årsstämmans förfogande står följande medel (kr):</p>
    <div class="table-wrap"><table><tbody>
      <tr><td>Balanserat resultat</td><td class="num">${amount(m.resultatdisposition.balanserat_ore, { unit: false })}</td></tr>
      <tr><td>Årets resultat</td><td class="num">${amount(m.resultatdisposition.arets_resultat_ore, { unit: false })}</td></tr>
      <tr class="subtot"><td><strong>Summa</strong></td><td class="num"><strong>${amount(m.resultatdisposition.total_ore, { unit: false })}</strong></td></tr>
    </tbody></table></div>
    <p class="muted">Styrelsen föreslår att medlen balanseras i ny räkning (förslag — justera vid utdelning).</p>
  </section>`;
}

function signaturesBody(r: K2Report, m: ManagementReport): Raw {
  return html`<section class="statement"><div class="statement__cap"><h2>Fastställelseintyg och underskrifter</h2></div>
    <p>Undertecknad intygar att resultaträkningen och balansräkningen fastställts på årsstämma. Årsstämman beslutade att godkänna styrelsens förslag till resultatdisposition.</p>
    <p class="muted">Ort och datum: ______________________</p>
    <div style="display:flex;gap:40px;flex-wrap:wrap;margin-top:24px">
      <div><div style="border-top:1px solid var(--ink-3);width:220px;padding-top:4px">Underskrift</div><div class="muted" style="font-size:12.5px">Namnförtydligande / styrelseledamot</div></div>
      <div><div style="border-top:1px solid var(--ink-3);width:220px;padding-top:4px">Underskrift</div><div class="muted" style="font-size:12.5px">Namnförtydligande / styrelseledamot</div></div>
    </div>
    <p class="muted" style="font-size:12px;margin-top:16px">Min revisionsberättelse/yttrande har lämnats separat (om bolaget har revisor). Detta är ett underlag — ingen digital inlämning till Bolagsverket ingår.</p>
  </section>`;
}

function k2Body(companyId: string, fyId: string, r: K2Report): Raw {
  const hasPrev = r.prev_fiscal_year !== null;
  const yrHead = html`<th class="num">${r.fiscal_year.label}</th>${hasPrev ? html`<th class="num muted">${r.prev_fiscal_year!.label}</th>` : ''}`;
  const totalRow = (label: string, cur: number, prev: number | null) => html`<tr class="subtot"><td><strong>${label}</strong></td><td class="num"><strong>${amount(cur, { unit: false })}</strong></td>${hasPrev ? html`<td class="num muted"><strong>${prev === null ? '' : amount(prev, { unit: false })}</strong></td>` : ''}</tr>`;
  const is = r.income_statement;
  const bs = r.balance_sheet;
  return html`<div class="page-head"><div>${eyebrow('Bokslut · K2')}<h1>Årsredovisning ${r.fiscal_year.label}</h1>
      <p class="lede">${r.company.name}${r.company.org_number ? html` · org.nr ${r.company.org_number}` : ''} · räkenskapsår ${r.fiscal_year.start} – ${r.fiscal_year.end}</p></div>
      <div class="actions"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/annual/export.csv?fy=${fyId}">Exportera CSV</a>
        <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/annual/export.sie?fy=${fyId}">SIE4 (till revisor)</a>
        <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/annual/arsredovisning.xhtml?fy=${fyId}">Ladda ner iXBRL (Bolagsverket)</a></div></div>
    <div class="empty" style="text-align:left;padding:12px 14px">${chip('Underlag — ej inlämnad årsredovisning', 'warn', '!')} <span class="muted">Detta är ett beräknat underlag ur din bokföring för manuell inmatning (t.ex. till deklarationsprogram). Förvaltningsberättelsens text, resultatdisposition, underskrifter och slutlig granskning görs av dig/din revisor. Ingen digital inlämning till Bolagsverket ingår.</span></div>

    <section class="statement"><div class="statement__cap"><h2>Resultaträkning</h2></div>
      <div class="table-wrap"><table><thead><tr><th>Post</th>${yrHead}</tr></thead><tbody>
        ${k2SectionRows(is.operating, hasPrev)}
        ${totalRow('Rörelseresultat', is.rorelseresultat_ore, is.rorelseresultat_prev_ore)}
        ${k2SectionRows(is.financial, hasPrev)}
        ${totalRow('Resultat efter finansiella poster', is.resultat_efter_finansiella_ore, is.resultat_efter_finansiella_prev_ore)}
        ${is.bokslutsdispositioner.lines.length ? k2SectionRows(is.bokslutsdispositioner, hasPrev) : ''}
        ${is.skatt.lines.length ? k2SectionRows(is.skatt, hasPrev) : ''}
        ${totalRow('Årets resultat', is.arets_resultat_ore, is.arets_resultat_prev_ore)}
      </tbody></table></div></section>

    <section class="statement"><div class="statement__cap"><h2>Balansräkning</h2><p class="lede" style="margin:0 0 8px">Per ${r.fiscal_year.end}</p></div>
      <div class="table-wrap"><table><thead><tr><th>Tillgångar</th>${yrHead}</tr></thead><tbody>
        ${k2SectionRows(bs.assets, hasPrev)}
        ${totalRow('Summa tillgångar', bs.total_assets_ore, bs.assets.prev_total_ore)}
      </tbody></table></div>
      <div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Eget kapital och skulder</th>${yrHead}</tr></thead><tbody>
        ${bs.equity.bound.lines.length ? k2SectionRows(bs.equity.bound, hasPrev) : ''}
        ${bs.equity.free.lines.length ? k2SectionRows(bs.equity.free, hasPrev) : ''}
        ${bs.equity.other.lines.length ? k2SectionRows(bs.equity.other, hasPrev) : ''}
        <tr><td>Årets resultat</td><td class="num">${amount(bs.equity.arets_resultat_ore, { unit: false })}</td>${hasPrev ? html`<td class="num muted"></td>` : ''}</tr>
        ${totalRow('Summa eget kapital', bs.equity.total_ore, null)}
        ${bs.untaxed.lines.length ? k2SectionRows(bs.untaxed, hasPrev) : ''}
        ${bs.provisions.lines.length ? k2SectionRows(bs.provisions, hasPrev) : ''}
        ${bs.long_liabilities.lines.length ? k2SectionRows(bs.long_liabilities, hasPrev) : ''}
        ${k2SectionRows(bs.short_liabilities, hasPrev)}
        ${totalRow('Summa eget kapital och skulder', bs.total_equity_liabilities_ore, null)}
      </tbody></table></div>
      <div class="balance-status">${bs.difference_ore === 0 ? chip('Balanserar', 'ok', '✓') : chip(`Avvikelse ${money(bs.difference_ore)} kr`, 'neg', '!')}</div>
    </section>

    <section class="statement"><div class="statement__cap"><h2>Noter</h2></div>
      <p><strong>Not 1 — Redovisnings- och värderingsprinciper.</strong></p>
      <ul>${r.notes.principer.map((p) => html`<li class="muted">${p}</li>`)}</ul>
      <p><strong>Not 2 — Medelantal anställda.</strong> ${String(r.notes.avg_employees)} (baserat på aktiva anställda; justera vid behov).</p>
      ${r.notes.periodiseringsfonder_ore ? html`<p><strong>Not 3 — Obeskattade reserver.</strong> Periodiseringsfonder: ${money(r.notes.periodiseringsfonder_ore)} kr.</p>` : ''}
    </section>`;
}

function ink2Body(companyId: string, fyId: string, r: Ink2rReport, s: Ink2sResult): Raw {
  const signed = (n: number) => amount(n, { unit: false });
  const adj = s.adjustments;
  return html`<div class="page-head"><div>${eyebrow('Deklaration · INK2')}<h1>Inkomstdeklaration 2 — underlag ${r.fiscal_year.label}</h1>
      <p class="lede">${r.company.name}${r.company.org_number ? html` · org.nr ${r.company.org_number}` : ''} · räkenskapsår ${r.fiscal_year.start} – ${r.fiscal_year.end}</p></div></div>
    <div class="empty" style="text-align:left;padding:12px 14px">${chip('Beräknat underlag — ingen digital inlämning', 'warn', '!')} <span class="muted">Beloppen kommer ur din bokföring och ställs i INK2:s standardfält. Fältnumren följer INK2R/INK2S; exakta SRU-koder och filgenerering kommer i en senare fas. Stäm av mot Skatteverkets blankett och din revisor innan inlämning.</span></div>

    <section class="statement"><div class="statement__cap"><h2>INK2R — Räkenskapsschema</h2></div>
      <div class="table-wrap"><table><thead><tr><th>Fält</th><th>Post</th><th class="num">Belopp</th></tr></thead><tbody>
        <tr><td colspan="3" class="muted"><strong>Resultaträkning</strong></td></tr>
        ${r.income_statement.fields.map((f) => html`<tr><td class="code">${f.code}</td><td>${f.label}</td><td class="num">${signed(f.amount_ore)}</td></tr>`)}
        <tr class="subtot"><td class="code">3.26</td><td><strong>Årets resultat</strong></td><td class="num"><strong>${signed(r.income_statement.arets_resultat_ore)}</strong></td></tr>
        <tr><td colspan="3" class="muted"><strong>Balansräkning — Tillgångar</strong></td></tr>
        ${r.balance_sheet.assets.map((f) => html`<tr><td class="code">${f.code}</td><td>${f.label}</td><td class="num">${signed(f.amount_ore)}</td></tr>`)}
        <tr class="subtot"><td></td><td><strong>Summa tillgångar</strong></td><td class="num"><strong>${signed(r.balance_sheet.total_assets_ore)}</strong></td></tr>
        <tr><td colspan="3" class="muted"><strong>Eget kapital och skulder</strong></td></tr>
        ${r.balance_sheet.equity_liabilities.map((f) => html`<tr><td class="code">${f.code}</td><td>${f.label}</td><td class="num">${signed(f.amount_ore)}</td></tr>`)}
        <tr class="subtot"><td></td><td><strong>Summa eget kapital och skulder</strong></td><td class="num"><strong>${signed(r.balance_sheet.total_equity_liabilities_ore)}</strong></td></tr>
      </tbody></table></div>
      <div class="balance-status">${r.balance_sheet.difference_ore === 0 ? chip('Balanserar', 'ok', '✓') : chip(`Avvikelse ${money(r.balance_sheet.difference_ore)} kr`, 'neg', '!')}</div>
    </section>

    <section class="statement"><div class="statement__cap"><h2>INK2S — Skattemässiga justeringar</h2></div>
      <div class="table-wrap"><table><thead><tr><th>Fält</th><th>Post</th><th class="num">Belopp</th></tr></thead><tbody>
        ${s.lines.map((l) => html`<tr${l.code === '1.1' || l.code === '1.2' ? html` class="subtot"` : ''}><td class="code">${l.code}</td><td>${l.code === '1.1' || l.code === '1.2' ? html`<strong>${l.label}</strong>` : l.label}</td><td class="num">${l.code === '1.1' || l.code === '1.2' ? html`<strong>${signed(l.amount_ore)}</strong>` : signed(l.amount_ore)}</td></tr>`)}
      </tbody></table></div>
      <div class="kpi-grid" style="margin-top:12px">
        ${kpiCell('Beskattningsbart resultat', amount(s.taxable_result_ore))}
        ${kpiCell('Beräknad bolagsskatt (20,6 %)', amount(s.computed_tax_ore))}
        ${kpiCell('Bokförd skatt', amount(s.booked_tax_ore))}
        ${kpiCell('Differens (beräknad − bokförd)', amount(s.tax_difference_ore))}
      </div>
      <p class="muted" style="font-size:12.5px;margin-top:8px">Tillgängligt inrullat underskott: ${money(s.loss_available_ore)} kr, varav ${money(s.loss_used_ore)} kr utnyttjas i år. En differens mot bokförd skatt betyder att den bokförda skatten bör justeras — bolagsskatten beräknas på det skattemässiga överskottet, inte på det bokförda resultatet.</p>
    </section>

    <section class="statement"><div class="statement__cap"><h2>Manuella justeringar</h2></div>
      <p class="lede" style="margin:0 0 8px">Poster som inte kan härledas ur bokföringen: ej avdragsgilla kostnader (ökar överskottet) och ej skattepliktiga intäkter (minskar överskottet). Registrera dem här så räknas de in i INK2S ovan.</p>
      ${adj.length ? html`<div class="table-wrap"><table><thead><tr><th>Typ</th><th>Benämning</th><th class="num">Belopp</th><th></th></tr></thead><tbody>
        ${adj.map((a) => html`<tr><td>${a.kind === 'non_deductible' ? 'Ej avdragsgill kostnad' : 'Ej skattepliktig intäkt'}</td><td>${a.label}</td><td class="num">${signed(a.amount_ore)}</td>
          <td><form method="post" action="/app/c/${companyId}/ink2/adjustment/delete"><input type="hidden" name="fy" value="${fyId}"><input type="hidden" name="id" value="${a.id}"><button class="btn btn--ghost btn--sm" type="submit">Ta bort</button></form></td></tr>`)}
      </tbody></table></div>` : html`<p class="muted">Inga manuella justeringar registrerade.</p>`}
      <form method="post" action="/app/c/${companyId}/ink2/adjustment" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-top:10px">
        <input type="hidden" name="fy" value="${fyId}">
        <label class="field" style="margin:0"><span>Typ</span><select name="kind" class="input"><option value="non_deductible">Ej avdragsgill kostnad</option><option value="non_taxable">Ej skattepliktig intäkt</option></select></label>
        <label class="field" style="margin:0"><span>Benämning</span><input name="label" maxlength="200" required placeholder="T.ex. ej avdragsgill representation"></label>
        <label class="field" style="margin:0"><span>Belopp (kr)</span><input type="number" name="amount_kr" min="1" step="1" required style="width:120px"></label>
        <button class="btn btn--ghost btn--sm" type="submit">Lägg till justering</button>
      </form>
    </section>

    <section class="statement"><div class="statement__cap"><h2>SRU-filer för Skatteverket</h2></div>
      <p class="lede" style="margin:0 0 8px">Ladda ner INK2R + INK2S som SRU-filer (Skatteverkets filformat) och ladda upp dem själv i e-tjänsten "Filöverföring". Två filer krävs: <span class="code">info.sru</span> (avsändaruppgifter) och <span class="code">blanketter.sru</span> (deklarationsblanketterna).</p>
      <div class="empty" style="text-align:left;padding:12px 14px">${chip('Kontrollera blankett-årtal', 'warn', '!')} <span class="muted">Fältkoderna följer Skatteverkets SKV 269. Blankett-id:t bär inkomståret (t.ex. INK2R-2025P4) — verifiera årtalssuffixet mot Skatteverkets specifikation för aktuellt inkomstår innan uppladdning. Ingen digital inlämning sker härifrån.</span></div>
      <div class="actions" style="margin-top:10px">
        <a class="btn btn--primary btn--sm" href="/app/c/${companyId}/ink2/info.sru?fy=${fyId}">Ladda ner info.sru</a>
        <a class="btn btn--primary btn--sm" href="/app/c/${companyId}/ink2/blanketter.sru?fy=${fyId}">Ladda ner blanketter.sru</a>
      </div>
    </section>`;
}

function vatDeclarationBody(companyId: string, d: VatDeclaration): Raw {
  const boxRows = (boxes: VatBox[]) => boxes.map((b) => html`<tr><td class="code">${b.code}</td><td>${b.label}</td><td class="num">${amount(b.amount_ore, { unit: false })}</td></tr>`);
  const grp = (title: string, boxes: VatBox[]) => html`<tr><td colspan="3" class="muted"><strong>${title}</strong></td></tr>${boxRows(boxes)}`;
  return html`<div class="page-head"><div>${eyebrow('Moms · Skattedeklaration')}<h1>Momsdeklaration</h1>
      <p class="lede">Perioden ${d.from} – ${d.to}. Alla rutor 05–49 beräknade ur bokföringen.</p></div></div>
    <div class="empty" style="text-align:left;padding:12px 14px">${chip('Beräknat underlag — ingen digital inlämning', 'warn', '!')} <span class="muted">${d.disclaimer}</span></div>
    ${d.warnings.length ? html`<div class="empty" style="text-align:left;padding:12px 14px">${chip(`${d.warnings.length} att kontrollera`, 'warn', '!')} <span class="muted">${d.warnings.join(' ')}</span></div>` : ''}
    <form method="get" action="/app/c/${companyId}/vat" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin:6px 0 12px">
      <label class="field" style="margin:0"><span>Från</span><input type="date" name="from" value="${d.from}"></label>
      <label class="field" style="margin:0"><span>Till</span><input type="date" name="to" value="${d.to}"></label>
      <button class="btn btn--ghost btn--sm" type="submit">Visa period</button></form>
    <div class="kpi-grid">
      ${kpiCell('Utgående moms', amount(d.output_vat.reduce((s, b) => s + b.amount_ore, 0) + d.reverse_output_vat.reduce((s, b) => s + b.amount_ore, 0)))}
      ${kpiCell('Ingående moms (48)', amount(d.input_vat.amount_ore))}
      ${kpiCell(d.net_to_pay_ore >= 0 ? 'Moms att betala (49)' : 'Moms att få tillbaka (49)', amount(d.net.amount_ore))}
    </div>
    <div class="table-wrap" style="margin-top:14px"><table><thead><tr><th>Ruta</th><th>Post</th><th class="num">Belopp</th></tr></thead><tbody>
      ${grp('A. Momspliktig försäljning eller uttag exkl. moms', d.sales)}
      ${grp('B. Utgående moms på försäljning i ruta 05–08', d.output_vat)}
      ${grp('C. Momspliktiga inköp vid omvänd skattskyldighet', d.reverse_purchases)}
      ${grp('D. Utgående moms på inköp i ruta 20–24', d.reverse_output_vat)}
      ${grp('E. Försäljning m.m. som är undantagen från moms', d.exempt_sales)}
      <tr><td colspan="3" class="muted"><strong>F. Ingående moms</strong></td></tr>
      ${boxRows([d.input_vat])}
      <tr class="subtot"><td class="code">49</td><td><strong>G. ${d.net.label}</strong></td><td class="num"><strong>${amount(d.net.amount_ore, { unit: false })}</strong></td></tr>
    </tbody></table></div>`;
}

function k10Body(
  companyId: string,
  fys: { id: string; label: string; year: number }[],
  selectedFy: string | null,
  parsed: { fy: string; input: import('../../services/k10.js').K10Input } | null,
  prefill: import('../../services/k10Store.js').K10Prefill | null,
  r: K10Result | null,
  error: string | null,
  saved: boolean,
): Raw {
  const inp = parsed?.input;
  const kr = (ore: number) => String(Math.round(ore / 100));
  const selectedYear = fys.find((f) => f.id === selectedFy)?.year ?? null;
  const newModel = selectedYear !== null && selectedYear >= 2026;
  // Tillägg 2 (T2.4): förifyllt ur systemdata när inget angetts — redigerbart,
  // med källan angiven vid fältet (beslutsstöd-principen).
  // Källhinten ligger I etikettraden — inputen måste vara .field:s sista barn
  // för att designsystemets bottenjustering (justify-content:flex-end) ska
  // hålla fälten i linje oavsett hur många rader etiketten radbryts till.
  const field = (label: string, name: string, value: string, source?: string) =>
    html`<label class="field" style="margin:0"><span>${label}${source ? html` <span class="muted" style="font-weight:400;font-size:11.5px">· ${source}</span>` : ''}</span><input type="number" name="${name}" value="${value}" min="0" step="1"></label>`;
  const pf = (parsedOre: number | undefined, pre: { value: number } | undefined) =>
    parsedOre !== undefined ? kr(parsedOre) : pre ? kr(pre.value) : '0';
  const src = (pre: { source: string } | undefined) => (inp ? undefined : pre?.source);
  const chosenLabel = r?.model === 'grundbelopp' ? 'nya grundbeloppsmodellen' : r?.input.rule === 'huvudregel' ? 'huvudregeln' : 'förenklingsregeln';
  const dividendUsed = inp?.dividend_ore ?? prefill?.dividend_ore.value ?? 0;
  const equityWarning = prefill && dividendUsed > Math.max(0, prefill.free_equity_ore ?? 0) && dividendUsed > 0
    ? `Utdelningen (${kr(dividendUsed)} kr) överstiger fritt eget kapital per ${prefill.free_equity_as_of} (${kr(prefill.free_equity_ore ?? 0)} kr) — utdelning kräver utdelningsbara medel enligt ABL. Beslutsstöd, inget hinder: kontrollera senaste fastställda balansräkning.`
    : null;
  return html`<div class="page-head"><div>${eyebrow('K10 · 3:12')}<h1>K10 — utdelning i fåmansföretag</h1>
      <p class="lede">${newModel
        ? 'Gränsbelopp enligt nya 3:12-reglerna (grundbeloppsmodellen) och hur en utdelning fördelas mellan kapital (20 %) och tjänst.'
        : 'Beräkna gränsbeloppet (utdelningsutrymme) enligt förenklingsregeln och huvudregeln, och hur en utdelning fördelas mellan kapital (20 %) och tjänst.'}</p></div></div>
    ${newModel ? html`<div class="empty" style="text-align:left;padding:12px 14px">${chip('Nya 3:12-regler fr.o.m. 2026', 'info', '§')} <span class="muted">Riksdagsbeslut 2025-12-03: grundbelopp 4 inkomstbasbelopp (året före beskattningsåret) ersätter förenklings- och huvudregeln; löneavdrag 8 IBB utan löneuttagskrav; sparat utrymme räknas inte upp. För inkomstår t.o.m. 2025 gäller de gamla reglerna oförändrat.</span></div>` : ''}
    <div class="empty" style="text-align:left;padding:12px 14px">${chip('Beslutsstöd, ej skatterådgivning', 'warn', '!')} <span class="muted">Förifyllda värden kommer ur systemdata (källa anges vid fältet) och är redigerbara. ${newModel ? 'Ett grundbelopp per delägare och år — äger du andelar i flera fåmansföretag fördelas det.' : 'Förenklingsregeln får bara användas i ett bolag per år.'}</span></div>
    ${saved ? html`<p class="lede" style="margin-top:8px">${chip('Beräkningen sparad — nästa års "sparat utrymme f.å." autofylls härifrån', 'ok', '✓')}</p>` : ''}
    ${equityWarning ? html`<p class="lede" style="margin-top:8px">${chip('Utdelningsbarhet (ABL)', 'neg', '!')} <span class="muted">${equityWarning}</span></p>` : ''}
    ${fys.length === 0 ? html`<div class="empty"><div class="big">Inget räkenskapsår</div>Skapa ett räkenskapsår först.</div>` : html`
    <form method="get" action="/app/c/${companyId}/k10" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;max-width:760px">
      <label class="field" style="margin:0"><span>Räkenskapsår (inkomstår)</span><select name="fy">${fys.map((f) => html`<option value="${f.id}"${selectedFy === f.id ? html` selected` : ''}>${f.label}</option>`)}</select></label>
      ${newModel ? '' : html`<label class="field" style="margin:0"><span>Regel</span><select name="rule"><option value="forenkling"${inp?.rule !== 'huvudregel' ? html` selected` : ''}>Förenklingsregeln</option><option value="huvudregel"${inp?.rule === 'huvudregel' ? html` selected` : ''}>Huvudregeln</option></select></label>`}
      ${field('Ägarandel (promille, 1000=100 %)', 'ownership_permille', inp ? String(inp.ownership_permille) : prefill ? String(prefill.ownership_permille.value) : '1000', src(prefill?.ownership_permille))}
      ${field('Omkostnadsbelopp (kr)', 'omkostnad_kr', pf(inp?.omkostnadsbelopp_ore, prefill?.omkostnadsbelopp_ore), src(prefill?.omkostnadsbelopp_ore))}
      ${field('Sparat utdelningsutrymme f.å. (kr)', 'saved_kr', pf(inp?.saved_allowance_ore, prefill?.saved_allowance_ore), src(prefill?.saved_allowance_ore))}
      ${field(newModel ? 'Ägarens kontanta lön underlagsåret (kr)' : 'Ägarens egen lön i år (kr)', 'salary_kr', pf(inp?.owner_salary_ore, prefill?.owner_salary_ore), src(prefill?.owner_salary_ore))}
      ${newModel ? field('Makes/makas kontanta lön (kr, valfritt)', 'spouse_salary_kr', inp?.spouse_salary_ore !== undefined ? kr(inp.spouse_salary_ore) : '0', 'makar beräknar lönebaserat utrymme gemensamt') : ''}
      ${field('Faktisk utdelning (kr)', 'dividend_kr', pf(inp?.dividend_ore, prefill?.dividend_ore), src(prefill?.dividend_ore))}
      <div style="align-self:end"><button class="btn btn--primary btn--sm" type="submit">Beräkna</button></div>
    </form>`}
    ${error ? html`<p class="lede" style="margin-top:12px">${chip(error, 'neg', '!')}</p>` : ''}
    ${r ? html`<h2 style="margin-top:20px">Resultat (inkomstår ${String(r.income_year)}, ${chosenLabel})</h2>
      <div class="kpi-grid">
        ${kpiCell('Gränsbelopp', amount(r.chosen_gransbelopp_ore))}
        ${kpiCell('Utdelning i kapital', amount(r.dividend_within_gransbelopp_ore))}
        ${kpiCell('Beskattas i tjänst', amount(r.dividend_over_gransbelopp_ore))}
        ${kpiCell('Sparat till nästa år', amount(r.saved_to_next_year_ore))}
      </div>
      ${r.model === 'grundbelopp' && r.grundbelopp ? html`
      <div class="table-wrap" style="margin-top:12px"><table><tbody>
        <tr><td colspan="2" class="muted"><strong>Grundbeloppsmodellen (nya 3:12-reglerna)</strong></td></tr>
        <tr><td>Grundbelopp (4 × IBB ${String(r.grundbelopp.ibb_year)} × andel)</td><td class="num">${amount(r.grundbelopp.grundbelopp_ore, { unit: false })}</td></tr>
        <tr><td>Löneunderlag (kontanta löner ${String(r.grundbelopp.ibb_year)})</td><td class="num">${amount(r.wage_base_ore, { unit: false })}</td></tr>
        <tr><td>Löneavdrag (8 × IBB)</td><td class="num">−${amount(r.grundbelopp.lone_avdrag_ore, { unit: false })}</td></tr>
        <tr><td>Lönebaserat utrymme (50 % av överskjutande, max 50 × lön)</td><td class="num">${amount(r.grundbelopp.lonebaserat_utrymme_ore, { unit: false })}</td></tr>
        <tr><td>Uppräknat omkostnadsbelopp (delen över 100 000 kr)</td><td class="num">${amount(r.grundbelopp.omkostnad_uplift_ore, { unit: false })}</td></tr>
        <tr><td>Sparat utrymme f.å. (utan uppräkning)</td><td class="num">${amount(r.grundbelopp.saved_ore, { unit: false })}</td></tr>
        <tr class="subtot"><td><strong>Gränsbelopp</strong></td><td class="num"><strong>${amount(r.grundbelopp.total_gransbelopp_ore, { unit: false })}</strong></td></tr>
        <tr><td>Utdelning som tas upp i kapital (2/3)</td><td class="num">${amount(r.capital_taxed_ore, { unit: false })}</td></tr>
      </tbody></table></div>
      <div class="empty" style="text-align:left;padding:12px 14px;margin-top:10px">${chip('SRU för nya modellen ej tillgänglig ännu', 'warn', '!')} <span class="muted">K10-blankettens fältkoder för inkomstår 2026+ är inte fastställda — använd beräkningen som underlag och fyll i blanketten manuellt.</span></div>` : ''}
      ${r.model === 'classic' && r.forenkling && r.huvudregel ? html`
      <div class="table-wrap" style="margin-top:12px"><table><tbody>
        <tr><td colspan="2" class="muted"><strong>Förenklingsregeln</strong></td></tr>
        <tr><td>Årets gränsbelopp (schablon × andel)</td><td class="num">${amount(r.forenkling.arets_gransbelopp_ore, { unit: false })}</td></tr>
        <tr><td>Sparat f.å. uppräknat</td><td class="num">${amount(r.forenkling.saved_uprated_ore, { unit: false })}</td></tr>
        <tr class="subtot"><td><strong>Gränsbelopp förenkling</strong></td><td class="num"><strong>${amount(r.forenkling.total_gransbelopp_ore, { unit: false })}</strong></td></tr>
        <tr><td colspan="2" class="muted"><strong>Huvudregeln</strong></td></tr>
        <tr><td>Uppräknat omkostnadsbelopp</td><td class="num">${amount(r.huvudregel.uprated_omkostnad_ore, { unit: false })}</td></tr>
        <tr><td>Löneunderlag (kontanta löner)</td><td class="num">${amount(r.wage_base_ore, { unit: false })}</td></tr>
        <tr><td>Löneuttagskrav ${r.huvudregel.salary_requirement_met ? chip('uppfyllt', 'ok', '✓') : chip('ej uppfyllt', 'warn', '!')}</td><td class="num">${amount(r.huvudregel.loneuttagskrav_ore, { unit: false })}</td></tr>
        <tr><td>Lönebaserat utrymme</td><td class="num">${amount(r.huvudregel.lonebaserat_utrymme_ore, { unit: false })}</td></tr>
        <tr class="subtot"><td><strong>Gränsbelopp huvudregeln</strong></td><td class="num"><strong>${amount(r.huvudregel.total_gransbelopp_ore, { unit: false })}</strong></td></tr>
        <tr><td>Utdelning som tas upp i kapital (2/3)</td><td class="num">${amount(r.capital_taxed_ore, { unit: false })}</td></tr>
      </tbody></table></div>` : ''}
      <form method="post" action="/app/c/${companyId}/k10/save" style="margin-top:12px">
        <input type="hidden" name="fy" value="${parsed!.fy}">${inp!.rule ? html`<input type="hidden" name="rule" value="${inp!.rule}">` : ''}
        <input type="hidden" name="ownership_permille" value="${String(inp!.ownership_permille)}"><input type="hidden" name="omkostnad_kr" value="${kr(inp!.omkostnadsbelopp_ore)}">
        <input type="hidden" name="saved_kr" value="${kr(inp!.saved_allowance_ore)}"><input type="hidden" name="salary_kr" value="${kr(inp!.owner_salary_ore)}">
        ${inp!.spouse_salary_ore !== undefined ? html`<input type="hidden" name="spouse_salary_kr" value="${kr(inp!.spouse_salary_ore)}">` : ''}
        <input type="hidden" name="dividend_kr" value="${kr(inp!.dividend_ore)}">
        <button class="btn btn--ghost btn--sm" type="submit">Spara beräkningen (autofyller nästa år)</button>
      </form>
      ${r.model === 'classic' ? html`<h3 style="margin-top:16px">Generera K10 SRU-blankett (förenklingsregeln)</h3>
      <div class="empty" style="text-align:left;padding:12px 14px">${chip('Verifiera fältkoder mot aktuell blankett', 'warn', '!')} <span class="muted">${r.disclaimer}</span></div>
      <form method="post" action="/app/c/${companyId}/k10/sru" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-top:8px">
        <input type="hidden" name="fy" value="${parsed!.fy}"><input type="hidden" name="rule" value="${inp!.rule ?? 'forenkling'}">
        <input type="hidden" name="ownership_permille" value="${String(inp!.ownership_permille)}"><input type="hidden" name="omkostnad_kr" value="${kr(inp!.omkostnadsbelopp_ore)}">
        <input type="hidden" name="saved_kr" value="${kr(inp!.saved_allowance_ore)}"><input type="hidden" name="salary_kr" value="${kr(inp!.owner_salary_ore)}"><input type="hidden" name="dividend_kr" value="${kr(inp!.dividend_ore)}">
        <label class="field" style="margin:0"><span>Ägarens namn</span><input name="owner_name" maxlength="100" required></label>
        <label class="field" style="margin:0"><span>Ägarens personnummer</span><input name="owner_personnummer" placeholder="ÅÅÅÅMMDD-NNNN" required></label>
        <button class="btn btn--ghost btn--sm" type="submit" name="file" value="info">info.sru</button>
        <button class="btn btn--primary btn--sm" type="submit" name="file" value="blanketter">blanketter.sru</button>
      </form>` : ''}` : ''}`;
}

function ecSalesBody(companyId: string, d: EcSalesList): Raw {
  return html`<div class="page-head"><div>${eyebrow('EU-moms · Periodisk sammanställning')}<h1>Periodisk sammanställning</h1>
      <p class="lede">EU-försäljning av varor (konto 3105) och tjänster (konto 3308) per köpare, ${d.from} – ${d.to}.</p></div></div>
    <div class="empty" style="text-align:left;padding:12px 14px">${chip('Beräknat underlag — ingen digital inlämning', 'warn', '!')} <span class="muted">${d.disclaimer}</span></div>
    <form method="get" action="/app/c/${companyId}/ec-sales" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin:6px 0 12px">
      <label class="field" style="margin:0"><span>Från</span><input type="date" name="from" value="${d.from}"></label>
      <label class="field" style="margin:0"><span>Till</span><input type="date" name="to" value="${d.to}"></label>
      <button class="btn btn--ghost btn--sm" type="submit">Visa period</button></form>
    <div class="kpi-grid">
      ${kpiCell('Varor (EU)', amount(d.total_goods_ore))}
      ${kpiCell('Tjänster (EU)', amount(d.total_services_ore))}
      ${kpiCell('Antal köpare', html`${String(d.rows.length)}`)}
    </div>
    ${d.missing_vat.length ? html`<p class="lede" style="margin-top:10px">${chip(`${d.missing_vat.length} kund(er) saknar giltigt momsnummer: ${d.missing_vat.join(', ')}`, 'warn', '!')} <span class="muted">Fyll i momsregistreringsnummer på kunden innan filen genereras.</span></p>` : ''}
    ${!d.reconciles ? html`<p class="lede" style="margin-top:10px">${chip('Stämmer inte mot huvudboken', 'neg', '!')} <span class="muted">Huvudbokens EU-försäljning (ruta 35/39): varor ${money(d.ledger_goods_ore)} kr, tjänster ${money(d.ledger_services_ore)} kr. Differensen beror sannolikt på återförda verifikat som inte kan knytas till en kund — makulera fakturan i stället, annars stämmer inte sammanställningen mot momsdeklarationen.</span></p>` : ''}
    <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>Köpare</th><th>Momsnummer</th><th class="num">Varor</th><th class="num">Tjänster</th></tr></thead><tbody>
      ${d.rows.length === 0 ? html`<tr><td colspan="4" class="muted">Ingen EU-försäljning i perioden.</td></tr>` : d.rows.map((r) => html`<tr><td>${entityLink(companyId, 'customer', r.customer_id, r.customer_name)}</td><td class="code">${r.vat_number ?? chip('saknas', 'warn', '!')}</td>
        <td class="num">${amount(r.goods_ore, { unit: false })}</td><td class="num">${amount(r.services_ore, { unit: false })}</td></tr>`)}
    </tbody></table></div>
    <h2 style="margin-top:20px">Generera fil (SKV574008)</h2>
    <form method="post" action="/app/c/${companyId}/ec-sales/file" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">
      <label class="field" style="margin:0"><span>Period</span><input name="period" placeholder="2024-06 eller 2024-Q2" required></label>
      <label class="field" style="margin:0"><span>Kontaktperson</span><input name="contact_name" maxlength="35" required></label>
      <label class="field" style="margin:0"><span>Telefon</span><input name="contact_phone" maxlength="17" required></label>
      <label class="field" style="margin:0"><span>E-post (valfritt)</span><input name="contact_email" maxlength="254"></label>
      <button class="btn btn--primary btn--sm" type="submit">Ladda ner fil</button>
    </form>
    <p class="muted" style="font-size:12px;margin-top:6px">Perioden avgör månad (YYYY-MM) eller kvartal (YYYY-Qn) i filen. Alla EU-köpare måste ha momsnummer.</p>`;
}

viewRouter.get('/c/:companyId/annual', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const fyParam = typeof req.query.fy === 'string' ? req.query.fy : null;
  const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const fys = await client.query<{ id: string; label: string }>(
      'SELECT id, label FROM fiscal_years WHERE company_id = $1 ORDER BY start_date DESC', [companyId],
    );
    if (fys.rows.length === 0) {
      return { name: company.name, body: html`${felNotis(req)}<div class="page-head"><div>${eyebrow('Bokslut')}<h1>Årsredovisning</h1></div></div><div class="empty"><div class="big">Inget räkenskapsår</div>Skapa ett räkenskapsår först.</div>` };
    }
    const chosen = fyParam && fys.rows.some((f) => f.id === fyParam) ? fyParam : fys.rows[0]!.id;
    const koposter = await listaVantandeKoposter(client, companyId,
      ['book_periodiseringsfond', 'book_corporate_tax', 'book_year_result', 'lock_period']);
    const vantande = new Map<string, string>();
    for (const post of koposter) {
      if (Object.hasOwn(post.input, 'fiscal_year_id') && post.input.fiscal_year_id === chosen && !vantande.has(post.action)) {
        vantande.set(post.action, post.id);
      }
    }
    const vantandeLank = (atgard: string) => {
      const id = vantande.get(atgard);
      return id ? html`<a href="/app/c/${companyId}/approvals#forslag-${id}">${statusChip('pending')}</a>` : null;
    };
    const report = await k2AnnualReport(client, companyId, chosen);
    const mgmt = await k2ManagementReport(client, companyId, chosen);
    const extraNoter = mgmt.fixed_assets_note
      ? html`<section class="statement"><div class="statement__cap"><h2>Not — Anläggningstillgångar</h2></div>
          <div class="table-wrap"><table><tbody>
            <tr><td>Anskaffningsvärde</td><td class="num">${amount(mgmt.fixed_assets_note.acquisition_cost_ore, { unit: false })}</td></tr>
            <tr><td>Ackumulerade avskrivningar</td><td class="num">−${amount(mgmt.fixed_assets_note.accumulated_depreciation_ore, { unit: false })}</td></tr>
            <tr class="subtot"><td><strong>Bokfört värde</strong></td><td class="num"><strong>${amount(mgmt.fixed_assets_note.net_book_value_ore, { unit: false })}</strong></td></tr>
          </tbody></table></div><p class="muted">${String(mgmt.fixed_assets_note.count)} anläggningstillgång(ar).</p></section>`
      : '';
    const lockRow = await client.query<{ is_locked: boolean }>('SELECT is_locked FROM fiscal_years WHERE id = $1 AND company_id = $2', [chosen, companyId]);
    const locked = lockRow.rows[0]?.is_locked ?? false;
    const plan = await taxPlanning(client, companyId, chosen);
    const picker = html`<div class="page-head" style="padding-bottom:0"><div>${eyebrow('Välj räkenskapsår')}</div>
      <div class="actions">${fys.rows.map((f) => html`<a class="btn ${f.id === chosen ? 'btn--primary' : 'btn--ghost'} btn--sm" href="/app/c/${companyId}/annual?fy=${f.id}">${f.label}</a> `)}</div></div>`;
    const bokslut = html`<section class="statement"><div class="statement__cap"><h2>Bokslutsåtgärder</h2><span class="muted" style="font-size:12.5px">kräver godkännande</span></div>
      <div class="empty" style="text-align:left;padding:12px 14px">${locked ? chip('Räkenskapsåret är låst', 'ok', '🔒') : chip('Bokför bokslutstransaktionerna i ordning', 'info')} <span class="muted">Avsättning periodiseringsfond → årets skatt → överför årets resultat → lås. Bokningarna skapar verifikat i huvudboken när du godkänner dem i Att göra.</span></div>
      ${locked ? '' : html`<div class="table-wrap"><table><tbody>
        <tr><td>Avsättning periodiseringsfond (max ${money(plan.periodiseringsfond_max_ore)} kr)</td><td>
          ${vantandeLank('book_periodiseringsfond') ?? html`<form method="post" action="/app/c/${companyId}/annual/pf" style="display:inline-flex;gap:6px;align-items:center"><input type="hidden" name="fy" value="${chosen}"><input type="number" name="amount_kr" aria-label="Avsättning till periodiseringsfond i kronor" min="0" step="1" value="${String(Math.round(plan.periodiseringsfond_max_ore / 100))}" style="width:120px"><button class="btn btn--ghost btn--sm" type="submit">Bokför avsättning…</button></form>`}</td></tr>
        <tr><td>Årets skatt (uppskattad ${money(plan.optimized.tax_ore)} kr)</td><td>
          ${vantandeLank('book_corporate_tax') ?? html`<form method="post" action="/app/c/${companyId}/annual/tax" style="display:inline-flex;gap:6px;align-items:center"><input type="hidden" name="fy" value="${chosen}"><input type="number" name="amount_kr" aria-label="Årets skatt i kronor" min="0" step="1" value="${String(Math.round(plan.optimized.tax_ore / 100))}" style="width:120px"><button class="btn btn--ghost btn--sm" type="submit">Bokför skatt…</button></form>`}</td></tr>
        <tr><td>Överför årets resultat till eget kapital (2099)</td><td>
          ${vantandeLank('book_year_result') ?? html`<form method="post" action="/app/c/${companyId}/annual/result"><input type="hidden" name="fy" value="${chosen}"><button class="btn btn--ghost btn--sm" type="submit">Bokför årets resultat…</button></form>`}</td></tr>
        <tr><td><strong>Lås räkenskapsåret</strong> (inga fler verifikat kan bokföras)</td><td>
          ${vantandeLank('lock_period') ?? html`<form method="post" action="/app/c/${companyId}/annual/lock"><input type="hidden" name="fy" value="${chosen}"><button class="btn btn--primary btn--sm" type="submit">Lås bokslut…</button></form>`}</td></tr>
      </tbody></table></div>`}
      <p class="muted" style="font-size:12px;margin-top:6px">Skatten ovan är en uppskattning ur bokföringen (utan skattemässiga justeringar). Justera beloppet efter din revisors bedömning innan du bokför.</p></section>`;
    return { name: company.name, body: html`${felNotis(req)}${picker}${forvaltningsberattelseBody(companyId, chosen, mgmt, report)}${k2Body(companyId, chosen, report)}${extraNoter}${signaturesBody(report, mgmt)}${bokslut}` };
  });
  res.type('html').send(layout({ title: 'Årsredovisning', companyId, companyName: name, active: 'annual', body }).value);
}));

// Inga tysta utfall (AD-1, UX K2): formulär- och affärsfel syns på Bokslut.
async function bokslutRedirect(
  req: Request, res: import('express').Response, companyId: string,
  run: (backTo: string) => Promise<void>,
): Promise<void> {
  const fy = UuidSchema.safeParse((req.body as { fy?: unknown }).fy);
  const backTo = `/app/c/${companyId}/annual${fy.success ? `?fy=${fy.data}` : ''}`;
  try {
    await run(backTo);
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.redirect(`${backTo}${backTo.includes('?') ? '&' : '?'}fel=${encodeURIComponent(FORM_FEL)}`);
      return;
    }
    if (err instanceof BadRequestError || err instanceof ConflictError) {
      res.redirect(`${backTo}${backTo.includes('?') ? '&' : '?'}fel=${encodeURIComponent(err.message)}`);
      return;
    }
    throw err;
  }
}

// AC 4/UX K2: ett låst år ska ge ?fel= före kön, i linje med husets knappregel
// och fakturans uppslag före köandet. Läs genom tjänsten, utan SQL här.
// Tjänstens låsregel avgör fortfarande vid godkännandet om året låsts sedan dess.
async function kontrolleraBokslutsar(userId: string, companyId: string, fy: string): Promise<void> {
  const year = await withTenantTransaction(userId, companyId, async (client) =>
    (await listFiscalYears(client, companyId)).find((row) => row.id === fy));
  if (!year) throw new BadRequestError('fiscal_year_not_found', 'Räkenskapsåret finns inte i bolaget.');
  if (year.is_locked) throw new ConflictError('year_locked', 'räkenskapsåret är låst');
}

viewRouter.post('/c/:companyId/annual/description', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  await bokslutRedirect(req, res, companyId, async (backTo) => {
    z.string().uuid().parse((req.body as { fy?: unknown }).fy);
    // Rensa NUL/C0-styrtecken (utom tab/CR/LF) och DEL som safeText avvisar.
    const desc = z.string().max(4000).parse((req.body as { business_description?: unknown }).business_description ?? '')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
    // Samma åtgärdslager och auditrad som övriga genomförda åtgärder (FR-3).
    await runViewAction(req, res, companyId, 'set_business_description', { business_description: desc || null }, backTo);
  });
}));

viewRouter.post('/c/:companyId/annual/pf', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  await bokslutRedirect(req, res, companyId, async (backTo) => {
    const fy = z.string().uuid().parse((req.body as { fy?: unknown }).fy);
    const kr = z.coerce.number().int().min(0).max(1_000_000_000).parse((req.body as { amount_kr?: unknown }).amount_kr);
    if (kr === 0) throw new BadRequestError('invalid_amount', 'Ange ett belopp större än 0 kr för avsättningen till periodiseringsfond.');
    await kontrolleraBokslutsar(getUserId(req), companyId, fy);
    await runViewAction(req, res, companyId, 'book_periodiseringsfond',
      { fiscal_year_id: fy, type: 'avsattning', amount_ore: kr * 100 }, backTo);
  });
}));

viewRouter.post('/c/:companyId/annual/tax', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  await bokslutRedirect(req, res, companyId, async (backTo) => {
    const fy = z.string().uuid().parse((req.body as { fy?: unknown }).fy);
    const kr = z.coerce.number().int().min(0).max(1_000_000_000).parse((req.body as { amount_kr?: unknown }).amount_kr);
    await kontrolleraBokslutsar(getUserId(req), companyId, fy);
    await runViewAction(req, res, companyId, 'book_corporate_tax', { fiscal_year_id: fy, amount_ore: kr * 100 }, backTo);
  });
}));

viewRouter.post('/c/:companyId/annual/result', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  await bokslutRedirect(req, res, companyId, async (backTo) => {
    const fy = z.string().uuid().parse((req.body as { fy?: unknown }).fy);
    await kontrolleraBokslutsar(getUserId(req), companyId, fy);
    await runViewAction(req, res, companyId, 'book_year_result', { fiscal_year_id: fy }, backTo);
  });
}));

// Låset är sensitive (FR-2/FR-38): vyn köar lock_period i Att göra i stället
// för att låsa direkt — samma godkännandeväg som AI:n och REST-API:t.
viewRouter.post('/c/:companyId/annual/lock', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  await bokslutRedirect(req, res, companyId, async (backTo) => {
    const fy = z.string().uuid().parse((req.body as { fy?: unknown }).fy);
    await runViewAction(req, res, companyId, 'lock_period', { fiscal_year_id: fy, locked: true }, backTo);
  });
}));

viewRouter.get('/c/:companyId/annual/export.csv', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const fyId = z.string().uuid().parse(req.query.fy);
  const csv = await withTenantTransaction(userId, companyId, async (client) => {
    await loadCompany(client, companyId);
    const r = await k2AnnualReport(client, companyId, fyId);
    const rows: (string | number)[][] = [['K2-årsredovisning', r.company.name, r.fiscal_year.label],
      ['Del', 'Post', `Belopp ${r.fiscal_year.label} (kr)`, r.prev_fiscal_year ? `Belopp ${r.prev_fiscal_year.label} (kr)` : '']];
    const sec = (part: string, s: K2Section) => s.lines.forEach((l) => rows.push([part, l.label, csvKronor(l.amount_ore), l.prev_ore === null ? '' : csvKronor(l.prev_ore)]));
    const is = r.income_statement;
    sec('Resultaträkning', is.operating);
    rows.push(['Resultaträkning', 'Rörelseresultat', csvKronor(is.rorelseresultat_ore), is.rorelseresultat_prev_ore === null ? '' : csvKronor(is.rorelseresultat_prev_ore)]);
    sec('Resultaträkning', is.financial);
    sec('Resultaträkning', is.bokslutsdispositioner);
    sec('Resultaträkning', is.skatt);
    rows.push(['Resultaträkning', 'Årets resultat', csvKronor(is.arets_resultat_ore), is.arets_resultat_prev_ore === null ? '' : csvKronor(is.arets_resultat_prev_ore)]);
    const bs = r.balance_sheet;
    sec('Balansräkning tillgångar', bs.assets);
    rows.push(['Balansräkning tillgångar', 'Summa tillgångar', csvKronor(bs.total_assets_ore), '']);
    sec('Balansräkning EK/skulder', bs.equity.bound);
    sec('Balansräkning EK/skulder', bs.equity.free);
    sec('Balansräkning EK/skulder', bs.equity.other);
    rows.push(['Balansräkning EK/skulder', 'Årets resultat', csvKronor(bs.equity.arets_resultat_ore), '']);
    sec('Balansräkning EK/skulder', bs.untaxed);
    sec('Balansräkning EK/skulder', bs.provisions);
    sec('Balansräkning EK/skulder', bs.long_liabilities);
    sec('Balansräkning EK/skulder', bs.short_liabilities);
    rows.push(['Balansräkning EK/skulder', 'Summa eget kapital och skulder', csvKronor(bs.total_equity_liabilities_ore), '']);
    return toCsv(rows);
  });
  res.setHeader('Content-Disposition', 'attachment; filename="arsredovisning-k2.csv"');
  res.type('text/csv; charset=utf-8').send('﻿' + csv);
}));

// SIE4-export av hela räkenskapsåret (konton + verifikat) — filen du lämnar till din
// revisor eller tar med vid systembyte. Samma motor som API:ts /sie, men via
// cookie-sessionen i webbvyn.
viewRouter.get('/c/:companyId/annual/export.sie', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const fyId = z.string().uuid().parse(req.query.fy);
  const gen = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const { buffer } = await withTenantTransaction(userId, companyId, async (client) => {
    await loadCompany(client, companyId);
    return exportFiscalYearSie(client, companyId, fyId, gen);
  });
  res.setHeader('Content-Disposition', 'attachment; filename="bokforing.se"');
  res.type('application/octet-stream').send(buffer);
}));

// Kundreskontra med åldersanalys (öppna, bokförda, obetalda kundfakturor).
viewRouter.get('/c/:companyId/receivables', pageFor('receivables', 'Kundreskontra', async (client, companyId) => {
  const aging = await accountsReceivableAging(client, companyId);
  const t = aging.totals;
  const bucket = (r: { not_due_ore: number; d1_30_ore: number; d31_60_ore: number; d61_90_ore: number; d90_plus_ore: number; total_ore: number }) => html`
    <td class="num">${r.not_due_ore ? amount(r.not_due_ore, { unit: false }) : ''}</td>
    <td class="num">${r.d1_30_ore ? amount(r.d1_30_ore, { unit: false }) : ''}</td>
    <td class="num">${r.d31_60_ore ? amount(r.d31_60_ore, { unit: false }) : ''}</td>
    <td class="num">${r.d61_90_ore ? amount(r.d61_90_ore, { unit: false }) : ''}</td>
    <td class="num">${r.d90_plus_ore ? amount(r.d90_plus_ore, { unit: false }) : ''}</td>
    <td class="num"><strong>${amount(r.total_ore, { unit: false })}</strong></td>`;
  return html`<div class="page-head"><div>${eyebrow('Kundreskontra')}<h1>Åldersanalys av kundfordringar</h1>
      <p class="lede">Öppna, bokförda och obetalda kundfakturor per kund och hur långt förbi förfallodagen de är (per ${aging.as_of}).</p></div>
      <div class="actions"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/receivables/export.csv">Exportera CSV</a></div></div>
    ${
      aging.rows.length === 0
        ? html`<div class="empty"><div class="big">Inga utestående fakturor 🎉</div>Alla bokförda kundfakturor är betalda.</div>`
        : html`<div class="table-wrap"><table>
            <thead><tr><th>Kund</th><th class="num">Ej förfallet</th><th class="num">1–30 d</th><th class="num">31–60 d</th><th class="num">61–90 d</th><th class="num">&gt;90 d</th><th class="num">Totalt</th></tr></thead>
            <tbody>
              ${aging.rows.map((r) => html`<tr><td>${entityLink(companyId, 'customer', r.customer_id, r.customer_name)}</td>${bucket(r)}</tr>`)}
              <tr class="subtot"><td>Summa</td>${bucket(t)}</tr>
            </tbody></table></div>
            ${t.d90_plus_ore > 0 ? html`<p class="lede">${chip(`${money(t.d90_plus_ore)} kr är mer än 90 dagar förfallet`, 'neg', '!')}</p>` : ''}`
    }`;
}));

// Leverantörsreskontra med åldersanalys (öppna, bokförda leverantörsfakturor).
viewRouter.get('/c/:companyId/payables', pageFor('payables', 'Leverantörsreskontra', async (client, companyId) => {
  const aging = await accountsPayableAging(client, companyId);
  const invoices = await listSupplierInvoices(client, companyId, {});
  const t = aging.totals;
  const bucket = (r: { not_due_ore: number; d1_30_ore: number; d31_60_ore: number; d61_90_ore: number; d90_plus_ore: number; total_ore: number }) => html`
    <td class="num">${r.not_due_ore ? amount(r.not_due_ore, { unit: false }) : ''}</td>
    <td class="num">${r.d1_30_ore ? amount(r.d1_30_ore, { unit: false }) : ''}</td>
    <td class="num">${r.d31_60_ore ? amount(r.d31_60_ore, { unit: false }) : ''}</td>
    <td class="num">${r.d61_90_ore ? amount(r.d61_90_ore, { unit: false }) : ''}</td>
    <td class="num">${r.d90_plus_ore ? amount(r.d90_plus_ore, { unit: false }) : ''}</td>
    <td class="num"><strong>${amount(r.total_ore, { unit: false })}</strong></td>`;
  return html`<div class="page-head"><div>${eyebrow('Leverantörsreskontra')}<h1>Åldersanalys av leverantörsskulder</h1>
      <p class="lede">Öppna, bokförda leverantörsfakturor per leverantör och förfalloålder (per ${aging.as_of}).</p></div>
      <div class="actions"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/payables/export.csv">Exportera CSV</a></div></div>
    ${
      aging.rows.length === 0
        ? html`<div class="empty"><div class="big">Inga obetalda leverantörsskulder 🎉</div>Alla bokförda leverantörsfakturor är betalda.</div>`
        : html`<div class="table-wrap"><table>
            <thead><tr><th>Leverantör</th><th class="num">Ej förfallet</th><th class="num">1–30 d</th><th class="num">31–60 d</th><th class="num">61–90 d</th><th class="num">&gt;90 d</th><th class="num">Totalt</th></tr></thead>
            <tbody>${aging.rows.map((r) => html`<tr><td>${entityLink(companyId, 'supplier', r.supplier_id, r.supplier_name)}</td>${bucket(r)}</tr>`)}
              <tr class="subtot"><td>Summa</td>${bucket(t)}</tr></tbody></table></div>`
    }
    <h2>Leverantörsfakturor</h2>
    ${
      invoices.length === 0
        ? html`<p class="muted">Inga leverantörsfakturor ännu.</p>`
        : html`<div class="table-wrap"><table><thead><tr><th>Nr</th><th>Leverantör</th><th>Datum</th><th>Förfaller</th><th class="num">Totalt</th><th class="num">Betalt</th><th>Status</th></tr></thead><tbody>
            ${invoices.map((r) => html`<tr><td class="code">${
              r.voucher_id ? html`<a href="/app/c/${companyId}/ledger#v-${r.voucher_id as string}">${r.number as number}</a>` : html`${r.number as number}`
            }</td><td>${entityLink(companyId, 'supplier', r.supplier_id as string, r.supplier_name)}</td><td>${r.invoice_date as string}</td><td>${r.due_date as string}</td>
              <td class="num">${amount(r.total_ore as number)}</td><td class="num">${amount(r.paid_amount_ore as number)}</td><td>${statusChip(String(r.status))}</td></tr>`)}
            </tbody></table></div>`
    }`;
}));

// Återkommande fakturor (abonnemang): mallar som genererar fakturor per intervall.
const INTERVAL_SV: Record<string, string> = { monthly: 'Varje månad', quarterly: 'Varje kvartal', yearly: 'Varje år' };
viewRouter.get('/c/:companyId/recurring', pageFor('recurring', 'Abonnemang', async (client, companyId) => {
  const rows = await listRecurringInvoices(client, companyId);
  return html`<div class="page-head"><div>${eyebrow('Abonnemang')}<h1>Återkommande fakturor</h1>
      <p class="lede">Mallar som genererar riktiga fakturautkast vid varje förfallodatum. Kör genereringen (t.ex. via AI-assistenten eller <span class="code">run_recurring_invoices</span>) för att skapa dem — inget bokförs automatiskt.</p></div></div>
    ${
      rows.length === 0
        ? html`<div class="empty"><div class="big">Inga abonnemang ännu</div>Skapa en mall så genererar systemet fakturor åt dig enligt intervallet.</div>`
        : html`<div class="table-wrap"><table>
            <thead><tr><th>Mall</th><th>Kund</th><th>Intervall</th><th>Nästa faktura</th><th>Slutar</th><th class="num">Skapade</th><th>Status</th></tr></thead>
            <tbody>${rows.map((r) => html`<tr>
              <td>${r.title as string}</td><td>${entityLink(companyId, 'customer', r.customer_id as string, r.customer_name)}</td>
              <td>${INTERVAL_SV[String(r.interval)] ?? String(r.interval)}</td>
              <td class="code">${(r.next_run_date as string) ?? ''}</td>
              <td class="code">${(r.end_date as string) ?? '—'}</td>
              <td class="num">${r.generated_count as number}</td>
              <td>${r.active ? chip('Aktiv', 'ok') : chip('Pausad', 'muted')}</td></tr>`)}
            </tbody></table></div>`
    }`;
}));

// Projekt & tid. Listvy med upparbetad/fakturerbar tid; detaljvy med tidposter.
const hhmm = (minutes: number): string => `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
const kpiCell = (label: string, value: Raw): Raw => html`<div class="kpi"><div class="l">${label}</div><div class="v">${value}</div></div>`;
const roleLabel = (r: string): string => (r === 'owner' ? 'Ägare' : r === 'admin' ? 'Administratör' : r === 'member' ? 'Medlem' : r === 'contractor' ? 'Underkonsult' : r);
viewRouter.get('/c/:companyId/projects', pageFor('projects', 'Projekt', async (client, companyId) => {
  const rows = await listProjects(client, companyId, {});
  return html`<div class="page-head"><div>${eyebrow('Projekt')}<h1>Projekt & tid</h1>
      <p class="lede">Upparbetad och fakturerbar tid per projekt. Klicka på ett projekt för tidposterna.</p></div></div>
    ${
      rows.length === 0
        ? html`<div class="empty"><div class="big">Inga projekt ännu</div>Skapa ett projekt och börja tidrapportera.</div>`
        : html`<div class="table-wrap"><table>
            <thead><tr><th>Nr</th><th>Projekt</th><th>Kund</th><th class="num">Total tid</th><th class="num">Fakturerbar</th><th>Status</th></tr></thead>
            <tbody>${rows.map((r) => html`<tr>
              <td class="code">${r.number as number}</td>
              <td>${entityLink(companyId, 'project', r.id as string, r.name)}</td>
              <td>${entityLink(companyId, 'customer', r.customer_id as string | null, r.customer_name)}</td>
              <td class="num">${hhmm(r.total_minutes as number)}</td>
              <td class="num">${hhmm(r.billable_minutes as number)}</td>
              <td>${r.status === 'active' ? chip('Aktivt', 'ok') : chip('Stängt', 'muted')}</td></tr>`)}
            </tbody></table></div>`
    }`;
}));

// ---------------------------------------------------------------------------
// Uppdragsytan S8.1, våg 4: avslutet med öppna leverabler (FR-8).
//
// Åtgärden `avsluta_uppdrag` fryser `contracts.avslutat_med_oppna` och stänger
// uppdraget. Därefter fäller 0068:s trigger varje skrivning — och det som stod
// öppet finns bara kvar på ett ställe: i listan. Fyra beslut styr ytan:
//
//  1. **Panelen, inte `.ai-card`.** Ockran betyder "väntar på en människa", och
//     här finns inget att svara på: uppdraget är stängt och listan fryst. Husets
//     `.panel` är formen för något som STÅR, inte något som frågar. Ingen ny
//     CSS, ingen ny klass, ingen egen rutt (den hade blivit en sida ingen
//     öppnar — avslutet läses av den som redan står på uppdraget).
//  2. **Den står högst upp**, före både förslag och tidposter: den enda frågan
//     som är kvar på ett avslutat uppdrag är "vad blev inte klart?".
//  3. **Chipet bär färg OCH glyf OCH text** (husets regel — färgen är aldrig
//     ensam bärare), och talet står i klartext så att listans längd går att läsa
//     utan att räkna raderna.
//  4. **Koderna och ingenting annat.** Status och tidsstämplar hör till
//     historiken, inte till listan: fler kolumner hade gjort en fryst rad till
//     något som ser levande ut.
// ---------------------------------------------------------------------------

function avslutspanel(rader: Avslutatavtal[]): Raw {
  const flera = rader.length > 1;
  const antal = rader.reduce((n, r) => n + r.oppna.length, 0);
  const etikett = antal === 1 ? '1 leverabel stod öppen' : `${String(antal)} leverabler stod öppna`;
  return html`<section class="panel" style="margin-top:18px" aria-labelledby="avslut-oppet">
    <div class="panel__head">
      <h2 id="avslut-oppet">Öppet vid avslutet</h2>
      ${antal === 0 ? chip('Inget stod öppet', 'ok', '✓') : chip(etikett, 'warn', '!')}
    </div>
    <div class="panel__body">
      <p class="muted" style="margin:8px 16px;font-size:12.5px">
        Listan frystes när uppdraget avslutades och skrivs aldrig om. Uppdraget tar inte emot
        fler skrivningar — det som stod öppet står kvar här, läsbart.</p>
      ${rader.map((r) => html`
        ${flera ? html`<h3 style="margin:14px 16px 2px">${r.namn}</h3>` : ''}
        ${/* Med bara ett avtal säger chipet redan att ingenting stod öppet —
              raden hade upprepat det. Med flera avtal säger den vilket. */ ''}
        ${r.oppna.length === 0
          ? (flera ? html`<p class="muted" style="margin:6px 16px 14px;font-size:12.5px">Allt var godkänt.</p>` : '')
          : html`<ul style="margin:6px 16px 14px;padding-left:20px">
              ${r.oppna.map((kod) => html`<li><span class="code">${kod}</span></li>`)}
            </ul>`}`)}
    </div>
  </section>`;
}

viewRouter.post('/c/:companyId/projects/:projectId/statusforslag', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const kropp = req.body as Record<string, unknown>;
  const falt = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  // Formulären på leverabelns kort i Leveranserna postar hit. Adressens namn
  // är historiskt och står kvar eftersom navigationskontraktet bara synkas
  // genom generatorn (docs/project-context.md, Navigationskontraktet).
  // Rutten visar ingenting och väntar inte på något förslag. Samma action-lager
  // som övriga vyn; tjänstens fel visas på förstasidan genom felNotis.
  const handlingId = falt(kropp.handling_id);
  const mottagare = falt(kropp.mottagare);
  await runViewAction(req, res, companyId, 'bekrafta_statusbyte', {
    contract_id: falt(kropp.contract_id),
    leverabel_kod: falt(kropp.leverabel_kod),
    utfall: falt(kropp.utfall),
    ...(handlingId ? { handling: {
      sort: falt(kropp.handling_sort), extern_id: handlingId, extern_kalla: falt(kropp.handling_kalla),
    } } : {}),
    ...(mottagare ? { mottagare } : {}),
  }, `/app/c/${companyId}/projects/${projectId}`);
}));

viewRouter.get('/c/:companyId/projects/:projectId', page(async (req, res) => {
  const idag = new Date().toLocaleDateString('sv-SE');
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const { name, objekt: objektnamn, harUppdrag, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const p = await getProject(client, companyId, projectId) as {
      id: string; number: number; name: string; status: string;
      customer_id: string | null; customer_name: string | null;
      hourly_rate_ore: number | null; budget_ore: number | null; notes: string | null;
      entries: Array<{
        id: string; work_date: string; minutes: number; description: string; billable: boolean; invoiced: boolean;
        hourly_rate_ore: number | null; performed_by: string | null;
      }>;
      summary: {
        total_minutes: number; billable_minutes: number; billable_amount_ore: number;
        cost_amount_ore: number; margin_ore: number;
      };
      by_actor: Array<{ name: string; minutes: number; billable_minutes: number; cost_ore: number; margin_ore: number }>;
    };
    const snabb = await snabbunderlag(client, companyId, projectId);
    // S8.1: bara ett STÄNGT uppdrag har ett avslut att redovisa. Kolumnen kan
    // stå kvar från ett avslut som återöppnats på annat håll, och en panel om
    // "avslutet" på ett pågående uppdrag hade beskrivit ett läge som inte gäller.
    const avslut = p.status === 'closed' ? await lasAvslutslista(client, companyId, projectId) : [];
    // S10.8: ett projekt ÄR ett uppdrag först när det har ett avtal — samma
    // härledning som uppdragslistan (`listContracts`, husets enda läsväg), läst
    // i sidans egen transaktion. Ett projekt utan avtal får ingen undermeny: nio
    // av tio poster hade bara svarat "uppdraget har inget avtal ännu".
    const harUppdrag = (await listContracts(client, companyId, { project_id: projectId })).length > 0;
    const underlag = harUppdrag ? await lasFaktureringsunderlag(client, companyId, projectId) : null;
    const b = html`<div class="page-head"><div>${eyebrow('Projekt')}<h1>${p.name}</h1>
        <p class="lede">Projekt ${p.number} · ${p.customer_name ? html`${entityLink(companyId, 'customer', p.customer_id, p.customer_name)} · ` : ''}<a href="/app/c/${companyId}/projects">← Projekt</a></p></div>
        <div class="actions">${p.status === 'active' ? chip('Aktivt', 'ok') : chip('Stängt', 'muted')}
          ${/* S10.1: Läget FÖRST i bandet — den svarar "var står vi?", och det är
                frågan man ställer innan alla andra. Utan knappen vore ytan en
                url ingen hittar till. */ ''}
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${projectId}/laget">Läget</a>
          ${/* Vägen in för avtalet självt: utan den bor taket kvar i en DOCX,
                och ett tak som inte är inskrivet kan aldrig varna. */ ''}
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${projectId}/avtal">Läs in avtal</a>
          ${/* S4.1: bedömningen bor bredvid avtalet — man svarar på "håller
                det?" mot det som står där, inte mot tidposterna nedan. */ ''}
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${projectId}/bedomning">Bedömning</a>
          ${/* S5.1: signalerna bor bredvid bedömningen — samma fråga sedd från
                andra hållet. Bedömningen svarar "håller det?", signalerna
                "börjar något krypa in som inte står i avtalet?". */ ''}
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${projectId}/signaler">Signaler</a>
          ${/* S10.2: planen bor sist i bandet — den svarar på "när landar det?",
                och den frågan ställs efter "vad står i avtalet?" och "håller
                det?". (S10.8: bandet är fortfarande handgreppen härifrån —
                undermenyn nedan är vägen MELLAN uppdragets tio sidor.) */ ''}
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${projectId}/planen">Planen</a>
          ${/* S10.6: kontraktet sist i bandet. Planen svarar "när landar det?",
                Kontraktet svarar "vad står det, var ligger det, och vad har
                ändrats sedan dess?" — den frågan ställer man när ett av de
                andra svaren förvånar. Fortfarande husets knappband; menyn
                står i `.subnav` nedan (S10.7, rättad av S10.8). */ ''}
          <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${projectId}/kontraktet">Kontraktet</a></div></div>
      ${/* S10.8: undermenyn direkt under sidhuvudet, som på modulens övriga
            sidor. Knappbandet ovanför är handgreppen HÄRIFRÅN; menyn är vägen
            mellan uppdragets tio sidor, och den är enda vägen på telefon där
            `.nav__quick` är dold. `aria-current` sitter på "Projektet". */ ''}
      ${harUppdrag ? subnav(companyId, projectId, '') : ''}
      ${tidsnotiser(req)}
      ${/* S8.1: högst upp på ett avslutat uppdrag — det öppna är det enda som
            är kvar att veta. Har uppdraget aldrig avslutats via åtgärden står
            ingenting alls. */ ''}
      ${avslut.length === 0 ? '' : avslutspanel(avslut)}
      ${p.status === 'active'
        ? snabbformular(companyId, `/app/c/${companyId}/projects/${projectId}`, snabb)
        : html`<p class="muted" style="margin:14px 0">Uppdraget är stängt — ny tid registreras inte här. Öppna det igen för att fortsätta rapportera.</p>`}
      <div class="kpi-grid">
        ${kpiCell('Total tid', html`${hhmm(p.summary.total_minutes)}`)}
        ${kpiCell('Fakturerbar tid', html`${hhmm(p.summary.billable_minutes)}`)}
        ${kpiCell('Fakturerbart belopp', amount(p.summary.billable_amount_ore))}
        ${/* Kostnad och marginal visas bara när någon timme faktiskt har en
              inköpskostnad — annars är marginalen bara intäkten igen, och en
              KPI som alltid upprepar grannrutan är brus. */ ''}
        ${p.summary.cost_amount_ore > 0 ? kpiCell('Inköpskostnad', amount(p.summary.cost_amount_ore)) : ''}
        ${p.summary.cost_amount_ore > 0 ? kpiCell('Marginal', amount(p.summary.margin_ore)) : ''}
        ${p.budget_ore != null ? kpiCell('Budget', amount(p.budget_ore)) : ''}
      </div>
      ${underlag ? faktureringsunderlagsblock(underlag, idag) : ''}
      ${
        p.by_actor.length > 1 || p.summary.cost_amount_ore > 0
          ? html`<h2 style="margin-top:18px">Per utförare</h2>
              <div class="table-wrap"><table><thead><tr><th>Utförd av</th><th class="num">Tid</th><th class="num">Fakturerbar</th><th class="num">Inköpskostnad</th><th class="num">Marginal</th></tr></thead><tbody>
                ${p.by_actor.map((a) => html`<tr><td>${a.name}</td>
                  <td class="num">${hhmm(a.minutes)}</td><td class="num">${hhmm(a.billable_minutes)}</td>
                  <td class="num">${amount(a.cost_ore, { unit: false })}</td>
                  <td class="num">${amount(a.margin_ore, { unit: false })}</td></tr>`)}
                </tbody></table></div>`
          : ''
      }
      <h2 style="margin-top:18px">Tidposter</h2>
      ${
        p.entries.length === 0
          ? html`<p class="muted">Inga tidposter ännu.</p>`
          : html`<div class="table-wrap"><table><thead><tr><th>Datum</th><th>Beskrivning</th><th>Utförd av</th><th class="num">Tid</th><th>Fakturerbar</th><th>Fakturerad</th><th></th></tr></thead><tbody>
              ${p.entries.map((e) => html`<tr><td class="code">${e.work_date}</td><td>${kapaOrd(String(e.description ?? ''))}</td>
                <td>${e.performed_by ?? '—'}</td>
                <td class="num">${hhmm(e.minutes)}</td><td>${e.billable ? chip('Ja', 'ok') : chip('Nej', 'muted')}</td>
                <td>${e.invoiced ? chip('Ja', 'info') : ''}</td>
                ${/* Vägen till rättelsen. Utan den syns felskrivningen men går
                      inte att laga utan AI — och då är vyn ingen reserv. */ ''}
                <td><a href="/app/c/${companyId}/tid/${e.id}">${e.invoiced ? 'Visa' : 'Ändra'}</a></td></tr>`)}
              </tbody></table></div>${fakturalankSaknas()}`
      }`;
    return { name: company.name, objekt: p.name, harUppdrag, body: b };
  });
  res.type('html').send(layout({
    title: name, companyId, companyName: name, active: 'projects', objekt: objektnamn,
    ...uppdragsmarkering(harUppdrag), body: traffytan(harUppdrag, body),
  }).value);
}));

// ---------------------------------------------------------------------------
// Läs in avtal (story 6, PRD §1B/§4/§5/§7.1/§9.6)
//
// Avtalet bodde i en DOCX och i Davids huvud. Det som aldrig skrevs in kunde
// heller aldrig varna — Fas 2A:s tak passerades utan att någon sa något. Ytan
// här är vägen in, och tre beslut styr den:
//
//  1. **AI:n fyller i, människan bestämmer.** Utkastet ligger i husets
//     `.ai-card` med `aiMarkning()` (AI-förordningen art. 50), precis som
//     tidsförslagen — samma sorts sak ska se likadan ut. VARJE fält är ett
//     vanligt redigerbart formulärfält; ingenting är låst, ingenting sparas
//     förrän "Skapa avtal" trycks. Utan utkast är det samma formulär i en
//     vanlig `.panel`: att märka ett handifyllt formulär som AI-genererat vore
//     lika fel som att inte märka ett som är det.
//  2. **Tomt formulär är inte ett fel-läge, det är reservläget.** Utan
//     API-nyckel står texten "AI-extraktion avstängd — fyll i manuellt" där
//     uppladdningen annars stått, och resten av sidan fungerar hela vägen.
//     Samma sak när läsningen misslyckas: sidan tappar aldrig formuläret.
//  3. **Faserna är rader utan JavaScript.** Varje rad börjar med "Ta med /
//     Utelämna" (en select, inte en kryssruta: en okryssad ruta skickas inte
//     och raderna skulle glida ur fas med varandra), och tre tomma rader
//     ligger sist för de faser AI:n inte hittade. Ingen ny CSS: husets
//     `.field`, `.ai-card`, `.ai-actions` och `.chip` bär hela ytan.
// ---------------------------------------------------------------------------

/** Tomma fasrader under de inlästa — "lägg till" utan en rad JavaScript. */
const TOMMA_FASRADER = 3;
/**
 * Gränserna finns för att formuläret postas som ett vanligt urlencoded-anrop,
 * och vyns kropp är begränsad till 16 kB (`viewRouter.use(urlencoded …)`). En
 * inläsning som spränger gränsen hade gett ett obegripligt 413 mitt i flödet.
 * Ingenting kapas TYST: både antalet faser och en kapad beskrivning står
 * utskrivna på sidan.
 */
const MAX_FASRADER = 12;
const MAX_BESKRIVNING = 240;

interface Fasrad {
  med: boolean;
  code: string;
  name: string;
  parent_code: string;
  cap_hours: string;
  cap_amount: string;
  description: string;
  /** Beskrivningen ur filen var längre än fältet — sagt på raden, inte gömt. */
  kapad: boolean;
  /** Avtalets uppskattning. Har ingen kolumn att bo i — men den ska SYNAS. */
  suggested_hours: number | null;
}

interface Avtalsformvarden {
  name: string;
  customer_id: string;
  signed_date: string;
  payment_terms_days: string;
  hourly_rate: string;
  notes: string;
  cap_confirmed: boolean;
  source_file_id: string;
  rader: Fasrad[];
  /** Jämförelsegrunden som postas tillbaka (dolt fält). Null = handifyllt. */
  draft: ContractDraftFields | null;
  /** Hela läsningen — bara till kortet "Vad lästes ur filen?", postas aldrig. */
  utkast: ContractDraftFields | null;
  matchad: Kundtraff;
}

function tomFasrad(): Fasrad {
  return {
    med: true, code: '', name: '', parent_code: '', cap_hours: '', cap_amount: '',
    description: '', kapad: false, suggested_hours: null,
  };
}

/** Timmar som fält: 32 → "32", 32.5 → "32,5". Svensk decimal, som resten av vyn. */
function timfalt(v: number | null | undefined): string {
  return v === null || v === undefined ? '' : String(v).replace('.', ',');
}

/** Ören → kronorfält, i heltalsaritmetik (aldrig ore/100 som flyttal). */
function kronorfalt(ore: number | null | undefined): string {
  if (ore === null || ore === undefined) return '';
  return `${Math.trunc(ore / 100)},${String(Math.abs(ore % 100)).padStart(2, '0')}`;
}

/** "32" | "32,5" → timmar. undefined = tomt fält, null = obegripligt. */
function timmarUrText(text: string): number | null | undefined {
  const t = text.trim();
  if (t === '') return undefined;
  if (!/^\d{1,6}([.,]\d{1,2})?$/.test(t)) return null;
  return Number(t.replace(',', '.'));
}

/** Ett upprepat formulärfält (name="x" på flera rader) som en indexerad lista. */
function radvarden(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : ''));
  return typeof v === 'string' ? [v] : [];
}

/**
 * Utkastet tillbaka från det dolda fältet. Det parsas genom SAMMA schema som
 * extraktionen använde — ett fält som browsern hittat på når aldrig tjänsten.
 */
function utkastUrFormular(v: unknown): ContractDraftFields | null {
  if (typeof v !== 'string' || v.trim() === '') return null;
  try {
    return ContractDraftSchema.parse(JSON.parse(v));
  } catch {
    return null;
  }
}

function fasraderUrUtkast(draft: ContractDraftFields | null): Fasrad[] {
  const inlasta = (draft?.parts ?? [])
    .filter((d) => (d.code ?? '').trim() !== '' || (d.name ?? '').trim() !== '')
    .slice(0, MAX_FASRADER)
    .map((d) => {
      const beskrivning = (d.description ?? '').trim();
      return {
        med: true,
        code: (d.code ?? '').trim(),
        name: (d.name ?? '').trim(),
        parent_code: (d.parent_code ?? '').trim(),
        cap_hours: timfalt(d.cap_hours),
        cap_amount: kronorfalt(d.cap_amount_ore),
        description: beskrivning.slice(0, MAX_BESKRIVNING),
        kapad: beskrivning.length > MAX_BESKRIVNING,
        suggested_hours: d.suggested_hours ?? null,
      };
    });
  return [...inlasta, ...Array.from({ length: TOMMA_FASRADER }, tomFasrad)];
}

/**
 * Jämförelsegrunden som följer med formuläret tillbaka — och INGENTING mer.
 *
 * Den byggs ur raderna som faktiskt renderas, inte ur det råa utkastet. Då kan
 * en oförändrad rad aldrig råka räknas som ändrad (en kapad beskrivning eller
 * ett omformaterat tal hade annars sett ut som en mänsklig rättelse), och det
 * dolda fältet bär bara det `manually_edited` faktiskt vilar på: fasernas
 * värden och avtalets kundpart (som kundmatchningen läser).
 */
function utkastForFormular(draft: ContractDraftFields, rader: Fasrad[]): ContractDraftFields {
  return {
    parties: draft.parties?.customer ? { customer: draft.parties.customer } : null,
    parts: rader
      .filter((r) => r.code !== '' || r.name !== '')
      .map((r) => {
        const timmar = timmarUrText(r.cap_hours);
        const belopp = r.cap_amount === '' ? null : kronorTillOre(r.cap_amount);
        return {
          code: r.code,
          name: r.name,
          description: r.description === '' ? null : r.description,
          parent_code: r.parent_code === '' ? null : r.parent_code,
          cap_hours: typeof timmar === 'number' ? timmar : null,
          cap_amount_ore: belopp,
          suggested_hours: r.suggested_hours,
        };
      }),
  };
}

function tommaAvtalsvarden(projektKundNamn: string | null): Avtalsformvarden {
  return {
    name: projektKundNamn ? `Avtal ${projektKundNamn}` : '',
    customer_id: '', signed_date: '', payment_terms_days: '', hourly_rate: '', notes: '',
    cap_confirmed: false, source_file_id: '',
    rader: Array.from({ length: TOMMA_FASRADER + 1 }, tomFasrad),
    draft: null, utkast: null, matchad: null,
  };
}

const KUNDTRAFF_TEXT: Record<string, string> = {
  org_number: 'Kunden föreslagen ur avtalets organisationsnummer — bekräfta att det är rätt.',
  name: 'Kunden föreslagen ur avtalets namn — bekräfta att det är rätt.',
};

/** Ett fält i formuläret. Etiketten är SYNLIG, aldrig bara en aria-label. */
function avtalsfalt(
  etikett: string, namn: string, varde: string,
  opts: { bredd?: string; typ?: string; required?: boolean; hjalp?: string; maxlength?: number; placeholder?: string } = {},
): Raw {
  return html`<label class="field" style="margin:0;flex:${opts.bredd ?? '1 1 190px'}">
    <span>${etikett}${opts.hjalp ? html` <span class="muted" style="font-weight:400">· ${opts.hjalp}</span>` : ''}</span>
    <input type="${opts.typ ?? 'text'}" name="${namn}" value="${varde}"
      maxlength="${String(opts.maxlength ?? 200)}"${opts.placeholder ? html` placeholder="${opts.placeholder}"` : ''}${opts.required ? html` required` : ''}></label>`;
}

/**
 * Själva formuläret. Samma markup med och utan utkast — det är hela poängen
 * med reservläget: den som fyller i för hand ska möta exakt den yta AI:n
 * annars fyllt i åt honom.
 */
function avtalsformular(
  companyId: string, projectId: string, kunder: { id: string; name: string }[],
  projektKundNamn: string | null, v: Avtalsformvarden,
): Raw {
  return html`<form method="post" action="/app/c/${companyId}/projects/${projectId}/avtal/skapa" style="margin:0">
    ${v.draft ? html`<input type="hidden" name="draft" value="${JSON.stringify(v.draft)}">` : ''}
    ${v.source_file_id ? html`<input type="hidden" name="source_file_id" value="${v.source_file_id}">` : ''}
    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;padding:12px 16px 4px">
      ${avtalsfalt('Avtalets namn', 'name', v.name, { bredd: '2 1 240px', required: true })}
      <label class="field" style="margin:0;flex:1 1 210px"><span>Kund</span>
        <select name="customer_id">
          ${/* Tom = ingen egen kund på avtalet; createContract ärver då
               uppdragets. Alternativet — att gissa fram en kund — hade lagt
               arbetet på fel kunds faktura utan att något sagt det (lärdom 7). */ ''}
          <option value="">${projektKundNamn ? `Kunden från uppdraget (${projektKundNamn})` : 'Ingen kund vald'}</option>
          ${kunder.map((k) => html`<option value="${k.id}"${k.id === v.customer_id ? html` selected` : ''}>${k.name}</option>`)}
        </select></label>
      ${avtalsfalt('Undertecknat', 'signed_date', v.signed_date, {
        bredd: '0 1 168px', typ: 'date', required: true, hjalp: 'faserna räknas från detta datum',
      })}
      ${avtalsfalt('Betalningsvillkor', 'payment_terms_days', v.payment_terms_days, {
        bredd: '0 1 150px', hjalp: 'dagar', maxlength: 3, placeholder: '20',
      })}
      ${avtalsfalt('Timpris', 'hourly_rate', v.hourly_rate, { bredd: '0 1 150px', hjalp: 'kr/h', maxlength: 20, placeholder: '1 100,00' })}
      <label class="field" style="margin:0;flex:1 1 100%"><span>Anteckningar
          <span class="muted" style="font-weight:400">· vad avtalet säger som inte ryms i fälten</span></span>
        <textarea name="notes" rows="2" maxlength="2000">${v.notes}</textarea></label>
    </div>
    <h3 style="margin:14px 0 0;padding:0 16px;font-size:14px">Faser och tak</h3>
    <p class="muted" style="margin:2px 0 0;padding:0 16px;font-size:12.5px">
      En rad per fas i avtalet. Töm koden eller välj <em>Utelämna</em> för en rad du inte vill ha med;
      de tomma raderna längst ned är till för faser som inte lästes in.
      <em>Ingår i</em> är den överordnade fasens kod — så att Fas 2:s tak gäller över 2A och 2B.
    </p>
    ${v.rader.map((r, i) => html`
      <fieldset style="border:0;margin:10px 0 0;padding:8px 0 2px;box-shadow:inset 0 1px 0 var(--line)">
        <legend style="padding:0 0 0 16px;font-size:11px;letter-spacing:0.03em;text-transform:uppercase;color:var(--ink-3)">Rad ${String(i + 1)}</legend>
        <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;padding:2px 16px 8px">
          <label class="field" style="margin:0;flex:0 1 128px"><span>Ta med</span>
            <select name="part_med">
              <option value="ja"${r.med ? html` selected` : ''}>Ta med</option>
              <option value="nej"${r.med ? '' : html` selected`}>Utelämna</option>
            </select></label>
          ${avtalsfalt('Kod', 'part_code', r.code, { bredd: '0 1 96px', maxlength: 40, placeholder: '2A' })}
          ${avtalsfalt('Fas', 'part_name', r.name, { bredd: '2 1 200px', placeholder: 'Fas 2A — integration' })}
          ${avtalsfalt('Ingår i', 'part_parent', r.parent_code, { bredd: '0 1 104px', maxlength: 40, placeholder: '2' })}
          ${avtalsfalt('Tak, timmar', 'part_cap_hours', r.cap_hours, { bredd: '0 1 118px', maxlength: 10, placeholder: '32' })}
          ${avtalsfalt('Tak, kronor', 'part_cap_amount', r.cap_amount, { bredd: '0 1 132px', maxlength: 20, placeholder: '35 200,00' })}
          ${avtalsfalt('Beskrivning', 'part_description', r.description, { bredd: '3 1 240px', maxlength: MAX_BESKRIVNING })}
          ${r.suggested_hours !== null
            ? html`<p class="muted" style="flex:1 1 100%;margin:0;font-size:12px">Avtalet uppskattar ${timfalt(r.suggested_hours)} h för fasen — en uppskattning, inte ett tak. Skriv in den som tak bara om avtalet skriver ut en gräns.</p>`
            : ''}
          ${r.kapad
            ? html`<p class="muted" style="flex:1 1 100%;margin:0;font-size:12px">Beskrivningen i filen var längre än ${String(MAX_BESKRIVNING)} tecken och är kapad här — komplettera själv om något viktigt föll bort.</p>`
            : ''}
        </div>
      </fieldset>`)}
    <div style="padding:12px 16px 0">
      <label style="display:flex;gap:9px;align-items:flex-start;font-size:13px;color:var(--ink-2)">
        <input type="checkbox" name="cap_confirmed" value="ja"${v.cap_confirmed ? html` checked` : ''} style="width:auto;margin-top:2px">
        <span><strong>Jag har läst taken i avtalshandlingen.</strong> Först då varnar de och spärrar faktureringen.
          Ett obekräftat tak redovisas som <em>vet ej</em> med förbrukningen bredvid — en varning på ett tal ingen läst
          lär mottagaren att strunta i varningar.</span></label>
    </div>
    <div class="${v.draft ? 'ai-actions' : 'actions'}" style="${v.draft ? '' : 'padding:14px 16px'}">
      <button class="btn btn--primary" type="submit">Skapa avtal</button>
      <span class="${v.draft ? 'hint' : 'muted'}" style="font-size:12px">Avtalet och alla faser skapas i ett svep — faller något skapas ingenting.</span>
    </div>
  </form>`;
}

function avtalsinlasningSida(
  req: Request, companyId: string, projekt: { id: string; number: number; name: string; customer_name: string | null },
  kunder: { id: string; name: string }[], v: Avtalsformvarden,
  opts: { aiAv?: boolean; fel?: string; harUppdrag?: boolean } = {},
): Raw {
  const formular = avtalsformular(companyId, projekt.id, kunder, projekt.customer_name, v);
  const lasning = v.utkast;
  const inlasta = (lasning?.parts ?? []).length;
  const kundnamn = (v.utkast ?? v.draft)?.parties?.customer?.name ?? null;
  return html`<div class="page-head"><div>${eyebrow('Avtal')}<h1>Läs in avtal</h1>
      <p class="lede">Uppdrag ${String(projekt.number)} · ${entityLink(companyId, 'project', projekt.id, projekt.name)}.
        Ladda upp avtalet som PDF (eller foto) så fylls formuläret i åt dig — allt går att rätta innan något sparas.
        Det som står här blir avtalets taxa och fasernas tak, alltså det faktureringen mäter emot.</p></div>
      <div class="actions"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${projekt.id}">← Uppdraget</a></div></div>
    ${/* S10.8: menyn står här när uppdraget redan har ett avtal — sidan är då
          en av tio, inte en ensam ingång. Det FÖRSTA avtalet läses in innan
          modulen finns, och en meny till nio tomma sidor vore en lögn. */ ''}
    ${opts.harUppdrag ? subnav(companyId, projekt.id, 'avtal') : ''}
    ${opts.fel ? html`<p class="notice">${opts.fel}</p>` : felNotis(req)}
    ${
      opts.aiAv
        ? html`<p class="notice" style="background:var(--surface-2);color:var(--ink-2);border-color:var(--line-2)">
            <strong>AI-extraktion avstängd — fyll i manuellt.</strong>
            Utan <span class="code">ANTHROPIC_API_KEY</span> läser systemet inga avtalsfiler, men formuläret nedan
            fungerar hela vägen. Vill du ändå spara handlingen: ladda upp den under
            <a href="/app/c/${companyId}/documents">Dokument</a>.</p>`
        : html`<div class="panel" style="margin-top:14px;max-width:720px">
            <div class="panel__head"><h2>Avtalsfilen</h2></div>
            <div class="panel__body" style="padding:16px">
              <form method="post" action="/app/c/${companyId}/projects/${projekt.id}/avtal/las-in"
                enctype="multipart/form-data" style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end">
                <label class="field" style="margin:0;flex:2 1 260px"><span>Avtal som PDF, PNG eller JPG</span>
                  <input type="file" name="file" required accept=".pdf,application/pdf,image/png,image/jpeg"></label>
                <button class="btn" type="submit" style="flex:0 0 auto">Läs in och förifyll</button>
                <p class="muted" style="flex:1 1 100%;margin:0;font-size:12.5px">
                  Filen sparas som avtalets handling och kopplas till avtalet du skapar.
                  Word-filer läses inte — spara avtalet som PDF först.
                  Inget avtal skapas av inläsningen: du får ett förslag att gå igenom.</p>
              </form>
            </div>
          </div>`
    }
    ${
      v.draft
        ? html`<article class="ai-card" style="margin-top:16px">
            <div class="ai-card__head">
              ${aiMarkning()}
              ${/* En riktig rubrik, inte ett span: annars hoppar sidan från h1
                    till h3 och den som läser med skärmläsare tappar nivån. */ ''}
              <h2 class="ai-card__title" style="font-size:15px;margin:0">Förifyllt ur avtalsfilen</h2>
              ${lasning && lasning.confidence !== null && lasning.confidence !== undefined
                ? chip(`Säkerhet ${String(Math.round(lasning.confidence * 100))} %`, lasning.confidence >= 0.8 ? 'ok' : 'warn', lasning.confidence >= 0.8 ? '✓' : '!')
                : ''}
              ${inlasta > MAX_FASRADER ? chip(`${String(inlasta)} faser lästa, ${String(MAX_FASRADER)} visas`, 'warn', '!') : ''}
            </div>
            <div class="ai-card__why">Ingenting är sparat än. Varje fält nedan går att ändra, och det du ändrar
              märks som ditt — nästa inläsning skriver aldrig över en rad du rört.</div>
            ${v.matchad !== null && Object.hasOwn(KUNDTRAFF_TEXT, v.matchad)
              ? html`<div class="ai-card__why muted">${KUNDTRAFF_TEXT[v.matchad]}</div>`
              : kundnamn
                ? html`<div class="ai-card__why muted">Avtalets kund (${kundnamn}) matchade ingen i kundregistret — välj kund i listan, annars ärvs uppdragets.</div>`
                : ''}
            ${lasning
              ? html`<details class="ai-raw"><summary>Vad lästes ur filen?</summary>
                  <div class="ai-fields">
                    <div class="ai-field"><span class="l">Leverantör</span><span class="v">${lasning.parties?.supplier?.name ?? '—'}</span></div>
                    <div class="ai-field"><span class="l">Kund</span><span class="v">${lasning.parties?.customer?.name ?? '—'}</span></div>
                    <div class="ai-field"><span class="l">Org.nr kund</span><span class="v code">${lasning.parties?.customer?.org_number ?? '—'}</span></div>
                    <div class="ai-field"><span class="l">Undertecknat</span><span class="v code">${lasning.signed_date ?? '—'}</span></div>
                    <div class="ai-field"><span class="l">Faser</span><span class="v">${String(inlasta)}</span></div>
                    ${lasning.notes ? html`<div class="ai-field" style="flex:1 1 100%"><span class="l">Modellens anteckning</span><span class="v" style="font-weight:400">${lasning.notes}</span></div>` : ''}
                  </div>
                </details>`
              : ''}
            ${formular}
          </article>`
        : html`<div class="panel" style="margin-top:16px">
            <div class="panel__head"><h2>Avtalet</h2></div>
            <div class="panel__body" style="padding:4px 0 12px">${formular}</div>
          </div>`
    }`;
}

/** Uppdraget och kundregistret — det formuläret behöver, och inget mer. */
async function avtalsunderlag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<{
  projekt: { id: string; number: number; name: string; customer_id: string | null; customer_name: string | null };
  kunder: { id: string; name: string }[];
  /** S10.8: bär projektet redan ett avtal står undermenyn här — annars inte. */
  harUppdrag: boolean;
}> {
  const p = await getProject(client, companyId, projectId) as {
    id: string; number: number; name: string; customer_id: string | null; customer_name: string | null;
  };
  const kunder = (await listCustomers(client, companyId)) as unknown as { id: string; name: string }[];
  const harUppdrag = (await listContracts(client, companyId, { project_id: projectId })).length > 0;
  return { projekt: p, kunder: kunder.map((k) => ({ id: k.id, name: k.name })), harUppdrag };
}

viewRouter.get('/c/:companyId/projects/:projectId/avtal', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const { name, harUppdrag, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const { projekt, kunder, harUppdrag } = await avtalsunderlag(client, companyId, projectId);
    return {
      name: company.name,
      harUppdrag,
      body: avtalsinlasningSida(req, companyId, projekt, kunder, tommaAvtalsvarden(projekt.customer_name), {
        aiAv: !config.ANTHROPIC_API_KEY, harUppdrag,
      }),
    };
  });
  res.type('html').send(layout({
    title: 'Läs in avtal', companyId, companyName: name, active: 'projects', objekt: 'Läs in avtal',
    ...uppdragsmarkering(harUppdrag), body: traffytan(harUppdrag, body),
  }).value);
}));

// Multer-fel (för stor fil, trasig multipart) → vänlig notis (samma mönster som
// kvitton och dokument).
function avtalUpload(req: Request, res: import('express').Response, next: import('express').NextFunction): void {
  singleFileUpload()(req, res, (err?: unknown) => {
    if (err) {
      let companyId = '';
      try { companyId = parseCompanyId(req.params.companyId); } catch { res.status(404).end(); return; }
      const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
      res.redirect(`/app/c/${companyId}/projects/${projectId}/avtal?fel=${encodeURIComponent('Filen kunde inte tas emot — max 10 MB, PDF eller bild.')}`);
      return;
    }
    next();
  });
}

viewRouter.post('/c/:companyId/projects/:projectId/avtal/las-in', avtalUpload, page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);

  const bas = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const { projekt, kunder, harUppdrag } = await avtalsunderlag(client, companyId, projectId);
    return { name: company.name, projekt, kunder, harUppdrag };
  });
  const tomt = tommaAvtalsvarden(bas.projekt.customer_name);
  const sida = (v: Avtalsformvarden, opts: { aiAv?: boolean; fel?: string }): Raw =>
    avtalsinlasningSida(req, companyId, bas.projekt, bas.kunder, v, { ...opts, harUppdrag: bas.harUppdrag });

  const { name, body } = await (async () => {
    if (!req.file) {
      return { name: bas.name, body: sida(tomt, { aiAv: !config.ANTHROPIC_API_KEY, fel: 'Ingen fil bifogad.' }) };
    }
    try {
      // Samma action som AI-vägen (actor human) — vyn bygger aldrig en egen väg.
      const utfall = await executeAction({
        companyId, userId, actor: 'human', actionName: 'extract_contract_draft',
        input: { filename: req.file.originalname, content_base64: req.file.buffer.toString('base64') },
      });
      // Actionen har sensitivity write och hamnar aldrig i godkännandekö, men
      // ActionResult är en union — samma smala narrowing som övriga vyer.
      if (utfall.status !== 'ok') {
        return { name: bas.name, body: sida(tomt, { aiAv: !config.ANTHROPIC_API_KEY }) };
      }
      const r = utfall.result as {
        draft: ContractDraftFields & { model?: string }; file_id: string;
        customer_id: string | null; customer_matched_on: Kundtraff;
      };
      const rader = fasraderUrUtkast(r.draft);
      return {
        name: bas.name,
        body: sida({
          ...tomt,
          name: r.draft.parties?.customer?.name ? `Avtal ${r.draft.parties.customer.name}` : tomt.name,
          customer_id: r.customer_id ?? '',
          signed_date: r.draft.signed_date ?? '',
          payment_terms_days: r.draft.payment_terms_days === null || r.draft.payment_terms_days === undefined
            ? '' : String(r.draft.payment_terms_days),
          hourly_rate: kronorfalt(r.draft.hourly_rate_ore),
          notes: r.draft.notes ?? '',
          source_file_id: r.file_id,
          rader,
          // Utkastet som följer med tillbaka är jämförelsegrunden, inte en
          // kopia av allt modellen sa — resten står redan i synliga fält.
          utkast: r.draft,
          draft: utkastForFormular(r.draft, rader),
          matchad: r.customer_matched_on,
        }, {}),
      };
    } catch (err) {
      // Graciös degradering: en avstängd nyckel, en DOCX eller ett svar som
      // inte gick att tolka lämnar formuläret PÅ PLATS och tomt. Att skicka
      // David till en felsida hade gjort AI:n till ett villkor för att lägga
      // in ett avtal — och den är en genväg, inte en förutsättning.
      if (err instanceof ConflictError && err.code === 'ai_disabled') {
        return { name: bas.name, body: sida(tomt, { aiAv: true }) };
      }
      if (err instanceof BadRequestError || err instanceof ConflictError || err instanceof NotFoundError) {
        return {
          name: bas.name,
          body: sida(tomt, {
            aiAv: !config.ANTHROPIC_API_KEY,
            fel: `Avtalet gick inte att läsa: ${err.message}. Fyll i formuläret nedan för hand.`,
          }),
        };
      }
      throw err;
    }
  })();
  res.type('html').send(layout({
    title: 'Läs in avtal', companyId, companyName: name, active: 'projects', objekt: 'Läs in avtal',
    ...uppdragsmarkering(bas.harUppdrag), body: traffytan(bas.harUppdrag, body),
  }).value);
}));

/** Formulärets rader → avtalsdelar. Tomma rader och "Utelämna" faller bort. */
function fasraderUrFormular(b: Record<string, unknown>): { rader: Fasrad[]; fel: string | null } {
  const med = radvarden(b.part_med);
  const koder = radvarden(b.part_code);
  const namn = radvarden(b.part_name);
  const foralder = radvarden(b.part_parent);
  const takTimmar = radvarden(b.part_cap_hours);
  const takKronor = radvarden(b.part_cap_amount);
  const beskrivning = radvarden(b.part_description);
  const rader: Fasrad[] = koder.map((code, i) => ({
    med: (med[i] ?? 'ja') === 'ja',
    code: code.trim(),
    name: (namn[i] ?? '').trim(),
    parent_code: (foralder[i] ?? '').trim(),
    cap_hours: (takTimmar[i] ?? '').trim(),
    cap_amount: (takKronor[i] ?? '').trim(),
    description: (beskrivning[i] ?? '').trim(),
    kapad: false,
    suggested_hours: null,
  }));
  const halva = rader.find((r) => r.med && ((r.code === '') !== (r.name === '')));
  return {
    rader,
    fel: halva ? 'Varje fas behöver både en kod och ett namn — eller inget av dem (då hoppas raden över).' : null,
  };
}

viewRouter.post('/c/:companyId/projects/:projectId/avtal/skapa', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const b = req.body as Record<string, unknown>;

  const draft = utkastUrFormular(b.draft);
  const { rader, fel: radfel } = fasraderUrFormular(b);
  const varden: Avtalsformvarden = {
    name: (fritext(b, 'name') ?? ''),
    customer_id: fritext(b, 'customer_id') ?? '',
    signed_date: fritext(b, 'signed_date') ?? '',
    payment_terms_days: fritext(b, 'payment_terms_days') ?? '',
    hourly_rate: fritext(b, 'hourly_rate') ?? '',
    notes: fritext(b, 'notes') ?? '',
    cap_confirmed: b.cap_confirmed === 'ja',
    source_file_id: fritext(b, 'source_file_id') ?? '',
    rader: rader.length > 0 ? rader : [tomFasrad()],
    draft,
    utkast: null,
    matchad: null,
  };

  // Rätta i formuläret, inte i minnet: ett fel efter tio ifyllda fält får
  // aldrig kosta de tio fälten.
  const visaIgen = async (fel: string): Promise<void> => {
    const { name, harUppdrag, body } = await withTenantTransaction(userId, companyId, async (client) => {
      const company = await loadCompany(client, companyId);
      const { projekt, kunder, harUppdrag } = await avtalsunderlag(client, companyId, projectId);
      return {
        name: company.name,
        harUppdrag,
        body: avtalsinlasningSida(req, companyId, projekt, kunder, varden, {
          aiAv: !config.ANTHROPIC_API_KEY, fel, harUppdrag,
        }),
      };
    });
    res.type('html').send(layout({
      title: 'Läs in avtal', companyId, companyName: name, active: 'projects', objekt: 'Läs in avtal',
      ...uppdragsmarkering(harUppdrag), body: traffytan(harUppdrag, body),
    }).value);
  };

  if (radfel) { await visaIgen(radfel); return; }

  const parts: Record<string, unknown>[] = [];
  for (const r of varden.rader) {
    if (!r.med || r.code === '' || r.name === '') continue;
    const timmar = timmarUrText(r.cap_hours);
    if (timmar === null) {
      await visaIgen(`Taket i timmar för ${r.code} ska skrivas som ett tal, t.ex. 32 eller 32,5.`);
      return;
    }
    const belopp = r.cap_amount === '' ? undefined : kronorTillOre(r.cap_amount);
    if (belopp === null) {
      await visaIgen(`Taket i kronor för ${r.code} ska skrivas som ett belopp, t.ex. 35 200,00.`);
      return;
    }
    parts.push({
      code: r.code, name: r.name,
      ...(r.description ? { description: r.description } : {}),
      ...(r.parent_code ? { parent_code: r.parent_code } : {}),
      ...(timmar === undefined ? {} : { cap_hours: timmar }),
      ...(belopp === undefined ? {} : { cap_amount_ore: belopp }),
      // Ett tak David inte bekräftat varnar aldrig — se kryssrutan i formuläret.
      cap_confirmed: varden.cap_confirmed && (timmar !== undefined || belopp !== undefined),
    });
  }

  const taxa = varden.hourly_rate === '' ? undefined : kronorTillOre(varden.hourly_rate);
  if (taxa === null) { await visaIgen('Timpriset ska skrivas som ett belopp, t.ex. 1 100,00.'); return; }
  const villkor = varden.payment_terms_days === '' ? undefined : Number(varden.payment_terms_days);
  if (villkor !== undefined && !Number.isInteger(villkor)) {
    await visaIgen('Betalningsvillkor anges som antal dagar, t.ex. 20.'); return;
  }

  try {
    await executeAction({
      companyId, userId, actor: 'human', actionName: 'create_contract_from_draft',
      input: {
        project_id: projectId,
        ...(varden.customer_id ? { customer_id: varden.customer_id } : {}),
        ...(varden.source_file_id ? { source_file_id: varden.source_file_id } : {}),
        name: varden.name,
        ...(varden.signed_date ? { signed_date: varden.signed_date } : {}),
        ...(villkor === undefined ? {} : { payment_terms_days: villkor }),
        ...(taxa === undefined ? {} : { hourly_rate_ore: taxa }),
        ...(varden.notes ? { notes: varden.notes } : {}),
        parts,
        ...(draft ? { draft } : {}),
      },
    });
  } catch (err) {
    if (err instanceof z.ZodError) { await visaIgen(FORM_FEL); return; }
    if (err instanceof BadRequestError || err instanceof ConflictError || err instanceof NotFoundError) {
      await visaIgen(err.message); return;
    }
    throw err;
  }
  const kvitto = parts.length === 0
    ? 'Avtalet är skapat.'
    : `Avtalet är skapat med ${parts.length} ${parts.length === 1 ? 'fas' : 'faser'}.`;
  res.redirect(`/app/c/${companyId}/projects/${projectId}?ok=${encodeURIComponent(kvitto)}`);
}));

// ---------------------------------------------------------------------------
// Bedömningen (Uppdragsytan S4.1, PRD FR-14/FR-15/FR-17)
//
// Uppdragets enda subjektiva tal, och därför den enda ytan i huset där hela
// poängen är att en människa svarar. Tre beslut styr sidan:
//
//  1. **Tre synliga val, inget förvalt.** En dropdown hade haft ett värde redan
//     innan David bestämt sig, och det värdet går inte att ta tillbaka efteråt.
//     Radioknapparna står därför tomma tills han väljer, och varje läge bär sin
//     innebörd bredvid sig — man ska inte behöva minnas vad "risk" betyder här.
//  2. **Oåterkalleligheten står FÖRE knappen, inte efter.** Det som inte går
//     att ändra ska man få veta innan man gör det.
//  3. **Historiken är sidans andra halva, inte en undersida.** Bedömningen görs
//     mot det man sa förra gången; ligger den bakom ytterligare ett klick
//     sätter man i praktiken varje bedömning från noll.
//
// Perioden följer avtalets rytm (Story 2.3, FR-14, B-14). Rytmen kommer ur
// leveranskontraktets del 4 och ankardatumet ur Davids egen uppgift, och varje
// period räknas av `bedomningsrytmlage` — sidan räknar ingen egen. Utan ankare
// räknas ingen period: rytmpanelen säger varför med `INGEN_PERIOD`, och David
// anger själv perioden han bedömer. Sidan spärrar ingen dag; att kunna sätta
// bedömningen när som helst är fortfarande avsiktligt.
// ---------------------------------------------------------------------------

/**
 * De tre lägenas innebörd i skalans ordning. Lägets symbol, ord och färg står i
 * `BEDOMNINGSMARKE` och ritas bara av `bedomningsmarke` (Story 6.5), så att
 * formulärets val, sidhuvudet och historiken aldrig kan glida isär.
 */
const BEDOMNINGSLAGE: Record<Bedomningslage, { innebord: string }> = {
  pa_spar: {
    innebord: 'Det som lovats håller — omfattning, tid och pengar ligger som avtalet säger.',
  },
  risk: {
    innebord: 'Det kan spricka. Fortfarande möjligt att hålla, men inte av sig självt.',
  },
  ur_spar: {
    innebord: 'Baselinen håller inte längre. Det ska sägas till kunden, inte upptäckas av kunden.',
  },
};

/**
 * Uppdraget, dess avtal och hela bedömningshistoriken. Egen typ för att den har
 * TVÅ läsare: Bedömningssidan och Rapporterna (S10.5). Ett andra sätt att hämta
 * historiken hade varit ett andra svar på "vad sa vi om uppdraget?" — och den
 * dagen de två glider isär vet ingen vilket av dem som gäller (KRAV-4).
 */
interface Bedomningshistorik {
  /** `status` avgör om ankaret kan sättas (Story 2.3): ett avslutat uppdrag tar inte emot det. */
  projekt: { id: string; number: number; name: string; status: string };
  avtal: { id: string; name: string }[];
  historik: (Bedomningsrad & { avtalsnamn: string })[];
  /** Story 6.1: samma historik med redovisningens källa och lästid; `historik` står kvar. */
  varde: Lasvarde<(Bedomningsrad & { avtalsnamn: string })[]>;
}

interface Bedomningsunderlag extends Bedomningshistorik {
  oplanerade: Lasvarde<Kostnadsrad[]> | null;
  /**
   * Perioden ur det förvalda avtalets rytm — formulärets förval OCH rapportens
   * period. Utan period (inget ankare, ingen rytm) är båda gränserna NULL.
   */
  period: Bedomningsperiod;
  /** Rapporten för det första avtalet. `null` = inget avtal, eller ingen period att räkna talen för. */
  rapport: Rapportunderlag | null;
  /** Det förvalda avtalets rytm och läge (Story 2.3). `null` = uppdraget har inget avtal. */
  rytm: Avtalsrytm | null;
  /** Avtalets kalenderreferenser, källorna ankarformuläret erbjuder. */
  kalenderref: Kalenderreferens[];
  /** Underlagets UTC-dag: perioden och ankarformulärets Davids uppgift räknas på den. */
  idag: string;
  scopelinje: Scopelinje[];
  /** Avtalens obesvarade begäranden (Story 1.10): bedömningen här besvarar dem. */
  oppnaBegaranden: Begaransrad[];
}

/** Uppdraget, dess avtal och alla bedömningar — historikens enda läsväg. */
async function bedomningshistorik(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Bedomningshistorik> {
  const p = await getProject(client, companyId, projectId) as { id: string; number: number; name: string; status: string };
  const avtal = (await listContracts(client, companyId, { project_id: projectId }))
    .map((a) => ({ id: a.id as string, name: a.name as string }));
  const historik: (Bedomningsrad & { avtalsnamn: string })[] = [];
  for (const a of avtal) {
    for (const rad of await listaBedomningar(client, companyId, a.id)) {
      historik.push({ ...rad, avtalsnamn: a.name });
    }
  }
  // Kronologiskt över alla avtal: listan ska läsas som en berättelse om
  // uppdraget, inte som en tabell per avtal.
  historik.sort((a, b) => a.period_start.localeCompare(b.period_start)
    || a.created_at.localeCompare(b.created_at));
  return { projekt: p, avtal, historik, varde: last(historik, KALLA_REDOVISNING, new Date().toISOString()) };
}

/** Uppdraget, dess avtal, rapportunderlaget och alla bedömningar. */
async function bedomningsunderlag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Bedomningsunderlag> {
  const { projekt: p, avtal, historik, varde } = await bedomningshistorik(client, companyId, projectId);
  // Perioden ur det förvalda avtalets rytm (Story 2.3), på UTC-dagen — samma
  // regel och samma dag som undantagsvyns post räknar sin period på. Samma
  // period styr rapporten ovanför formuläret, så att sidan aldrig visar tal för
  // ett annat intervall än det som står i fälten.
  const idag = new Date().toISOString().slice(0, 10);
  const forsta = avtal[0];
  const rytm = forsta ? await lasBedomningsrytm(client, companyId, forsta.id, idag) : null;
  const period: Bedomningsperiod = rytm
    ? bedomningsperiod(rytmUrKolumner(rytm), idag)
    : { lage: 'rytm_saknas', start: null, slut: null };
  // Rapporten byggs för det avtal formuläret har förvalt — samma tjänstefunktion
  // som fryser talen vid INSERT:en, så förhandsvisningen och den frysta raden
  // kan aldrig svara olika på samma fråga. Utan period finns inga periodtal.
  return {
    projekt: p,
    avtal,
    historik,
    varde,
    period,
    rytm,
    kalenderref: forsta ? await kalenderreferenser(client, companyId, forsta.id) : [],
    idag,
    rapport: forsta && period.lage === 'raknad'
      ? await byggRapportunderlag(client, companyId, forsta.id, period.start, period.slut)
      : null,
    oplanerade: forsta && period.lage === 'raknad'
      ? await lasOplaneradeKostnader(client, companyId, forsta.id, period.start, period.slut)
      : null,
    scopelinje: forsta ? await lasScopelinjer(client, companyId, forsta.id) : [],
    oppnaBegaranden: avtal.length === 0 ? [] : await listaObesvaradeBegaranden(client, companyId, avtal.map((a) => a.id)),
  };
}

/**
 * Rapporten ovanför formuläret (S4.2, FR-16/FR-20/FR-32).
 *
 * Ordningen är den man bedömer i: hur mycket tid gick åt, hur står delarna mot
 * sina tak, vad rörde sig i leveransen, vad hände — och sist vad avtalet
 * faktiskt lovade. Talen är husets egna: förbrukningen kommer ur samma
 * takberäkning som varningen och faktureringsspärren läser, och sidan räknar
 * ingenting själv.
 */
function bedomningsrapport(companyId: string, u: Bedomningsunderlag, idag: string): Raw {
  const r = u.rapport;
  if (!r) return html``;
  const f = r.frysta;
  const delar = f.delar;
  const avSort = (sort: Scopelinje['sort']): Scopelinje[] => u.scopelinje.filter((s) => s.sort === sort);
  // Story 6.3: en rad i rapporten som saknas sägs rakt ut, aldrig gissat (FR-32),
  // och vägen pekar dit underlaget läses — aldrig till en handling.
  const bas = `/app/c/${companyId}/projects/${u.projekt.id}`;
  return html`<section class="panel" style="margin-top:16px" aria-labelledby="underlag-rubrik">
    <div class="panel__head"><h2 id="underlag-rubrik">Underlaget för perioden</h2>
      <span class="code" style="font-size:12.5px">${f.period_start} – ${f.period_slut}</span></div>
    <div class="panel__body">
      <div class="kpi-grid" style="padding:10px 16px 4px">
        ${kpiCell('Registrerad tid', html`${hhmm(f.timmar.minuter)}`)}
        ${kpiCell('Debiterbar tid', html`${hhmm(f.timmar.fakturerbara_minuter)}`)}
        ${kpiCell('Tidposter', html`<span class="num">${String(f.timmar.poster)}</span>`)}
        ${kpiCell('Händelser', html`<span class="num">${String(f.handelser)}</span>`)}
      </div>
      ${/* Tiden är periodens; förbrukningen mot tak är avtalets hela livslängd.
            Ett tak mäts aldrig per månad, och en kolumnrubrik som låtsas det
            hade gjort en trygg siffra av ett missförstånd. */ ''}
      <h3 style="margin:16px 16px 4px">Förbrukning mot tak <span class="muted" style="font-weight:400;font-size:12.5px">· hela avtalet</span></h3>
      ${delar.length === 0
        ? saknasIUnderlaget('bedomning_inga_delar', {
          mening: 'Avtalet har inga delar ännu — utan baseline finns inget tak att mäta mot.',
          vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Läs kontraktet' },
        }, 'kort')
        : html`<div class="table-wrap" style="margin:4px 16px 12px">
            <table><thead><tr><th scope="col">Kod</th><th scope="col">Del</th>
              <th scope="col" class="num">Förbrukat</th><th scope="col" class="num">Belopp</th>
              <th scope="col">Tak</th><th scope="col">Taket läst</th></tr></thead>
            <tbody>${delar.map((d) => html`<tr>
              <td class="code">${d.code}</td>
              <td>${d.name}</td>
              <td class="num">${hhmm(d.minuter)}</td>
              <td class="num">${amount(d.belopp_ore)}</td>
              <td>${takText(d.tak_timmar, d.tak_ore)}${d.andel === null
                ? ''
                : html` <span class="muted" style="font-size:12.5px">${String(Math.round(d.andel * 100))} %</span>`}</td>
              <td>${takstatusChipYta(d.tak_status)}</td></tr>`)}
            </tbody></table></div>`}

      <h3 style="margin:16px 16px 4px">Leverabelrörelser i perioden</h3>
      ${f.leverabelrorelser.length === 0
        ? verifieratTomt('bedomning_inga_rorelser', {
          mening: 'Ingen leverabel bytte läge i perioden.',
          vag: { mal: 'sida', bas, sida: 'leveranserna', text: 'Leveranserna' },
        }, 'kort')
        : html`<ul style="margin:4px 16px 12px;padding-left:20px">
            ${f.leverabelrorelser.map((h) => html`<li style="margin-bottom:3px">
              <span class="code">${h.kod}</span> ${h.fran ?? '—'} → <b>${h.till}</b>
              <span class="muted code" style="font-size:12px"> ${h.nar.slice(0, 10)}</span></li>`)}
          </ul>`}

      <h3 style="margin:16px 16px 4px">Händelser i perioden</h3>
      ${/* Referenser, aldrig innehåll: id:t står här, mejlkroppen ligger kvar i
            sitt källsystem (FR-26). Saknas de sägs det rakt ut — en tom lista
            utan förklaring läses som "inget hände". */ ''}
      ${r.handelser.length === 0
        // Story 6.3 (FR-32): svepet länkar händelserna; David ombeds aldrig länka dem för hand.
        ? verifieratTomt('bedomning_inga_handelser', {
          mening: 'Inga kalenderposter eller mejl är länkade till avtalet i perioden.',
          forklaring: 'Rapporten tar bara med händelser som svepet har länkat, och den hittar aldrig på en händelse.',
          vag: { mal: 'sida', bas, sida: 'rapporterna', text: 'Rapporterna' },
        }, 'kort')
        : html`<ul style="margin:4px 16px 12px;padding-left:20px">
            ${r.handelser.map((h) => html`<li style="margin-bottom:3px">
              ${referensvisning(tillReferensvisning(h), idag)}</li>`)}
          </ul>`}

      <h3 style="margin:16px 16px 4px">Vad avtalet lovade</h3>
      ${u.scopelinje.length === 0
        ? saknasIUnderlaget('bedomning_inga_scopelinjer', {
          mening: 'Avtalet har inga scopelinjer ännu.',
          forklaring: 'De läses ur leveranskontraktets text och skrivs aldrig här.',
          vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Läs kontraktet' },
        }, 'kort')
        : html`${scopegrupp('Innanför uppdraget', chip('Ingår', 'ok', '✓'), avSort('innanfor'),
            'Avtalet räknar inte upp något som uttryckligen ingår.')}
          ${scopegrupp('Utanför uppdraget', chip('Ingår inte', 'info', '→'), avSort('utanfor'),
            'Avtalet räknar inte upp något som uttryckligen ligger utanför.')}
          ${scopegrupp('Fraser att lyssna efter', chip('Signal', 'muted', '○'), avSort('fras'),
            'Kontraktet har inga signalfraser.')}`}

      <p class="muted" style="margin:6px 16px 12px;font-size:12.5px">Talen är husets egna — samma förbrukning som
        takvarningen och faktureringsspärren läser. Ändrar du perioden i formuläret räknas de om av servern och fryses
        med bedömningen; det är de frysta talen historiken visar${u.avtal.length > 1
          ? html`. Rapporten gäller <b>${u.avtal[0]!.name}</b>, avtalet som är förvalt i formuläret`
          : ''}.</p>
      <h3>Oplanerade kostnader i perioden</h3>
      ${u.oplanerade?.lage !== 'last'
        ? ofullstandigtUnderlag('bedomning_kostnader_olast', {
          mening: 'Periodens kostnader kunde inte läsas.',
          kalla: 'redovisningen', senast: u.oplanerade?.last_nar ?? null, idag,
          vag: { mal: 'sida', bas, sida: 'pengarna', text: 'Pengarna' },
        }, 'kort')
        : (u.oplanerade.varde ?? []).length === 0
          ? verifieratTomt('bedomning_inga_oplanerade', {
            mening: 'Inga oplanerade kostnader i perioden.',
            vag: { mal: 'sida', bas, sida: 'pengarna', text: 'Pengarna' },
          }, 'kort')
          : html`<div class="table-wrap"><table><thead><tr>
              <th scope="col">Datum</th><th scope="col">Leverantör</th><th scope="col">Avtalsdel</th><th scope="col" class="num">Belopp</th>
            </tr></thead><tbody>${u.oplanerade.varde!.map((k) => html`<tr>
              <td class="code">${k.datum}</td><td>${k.leverantor ?? saknatFalt('Ingen leverantör')}</td>
              <td><span class="code">${k.kod}</span> ${chip('Oplanerad', 'warn', '!')}</td><td class="num">${beloppForKostnad(k)}</td>
            </tr>`)}</tbody></table></div>
            <p>Oplanerad = kostnaden fanns inte i uppdragets avtalade omfattning när den bands till avtalsdelen. Den räknas separat, aldrig som planerad.</p>`}
      ${u.oplanerade ? farskhetsrad([u.oplanerade.last_nar === null ? 'periodens kostnader: lästid saknas'
        : `periodens kostnader ${direktFarskhet({ kalla: u.oplanerade.kalla, last_nar: u.oplanerade.last_nar }, idag)}`]) : ''}
    </div>
  </section>`;
}

/**
 * Den frysta postens egna tal (FR-20). Kolumnen läser `frysta_siffror` och rör
 * ALDRIG källorna: en bedömning ska gå att förstå i efterhand av det som stod
 * då, inte av det som står nu. NULL = raden sattes före S4.2, och det sägs rakt
 * ut — en nolla där hade sett ut som ett underlag utan innehåll.
 */
function frystCell(b: Bedomningsrad): Raw {
  const f: FrystaSiffror | null = b.frysta_siffror;
  if (f === null) return html`<span class="muted" style="font-size:12.5px">Satt innan underlaget frystes</span>`;
  const antal = b.handelse_ref_ids?.length ?? 0;
  const medTak = f.delar.filter((d) => d.andel !== null);
  return html`<span style="font-size:13px">${hhmm(f.timmar.minuter)}
      <span class="muted"> · ${String(antal)} ${antal === 1 ? 'händelse' : 'händelser'}
        · ${String(f.leverabelrorelser.length)} ${f.leverabelrorelser.length === 1 ? 'rörelse' : 'rörelser'}</span></span>
    ${medTak.length === 0
      ? ''
      : html`<details style="margin-top:2px">
          <summary class="muted" style="cursor:pointer;font-size:12px;padding:1px 0">Mot taket då</summary>
          ${medTak.map((d) => html`<div style="font-size:12.5px;margin-top:2px">
            <span class="code">${d.code}</span> ${hhmm(d.minuter)} · ${amount(d.belopp_ore)}
            <span class="muted">av ${takText(d.tak_timmar, d.tak_ore)} (${String(Math.round(d.andel! * 100))} %)</span></div>`)}
        </details>`}`;
}

function bedomningsformular(companyId: string, u: Bedomningsunderlag): Raw {
  // Med en period står den som förval; utan period är fälten tomma och
  // obligatoriska, och David anger själv perioden han bedömer (Story 2.3).
  const start = u.period.start ?? '';
  const slut = u.period.slut ?? '';
  const flera = u.avtal.length > 1;
  return html`<form method="post" action="/app/c/${companyId}/projects/${u.projekt.id}/bedomning" style="margin:0">
    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;padding:12px 16px 4px">
      ${flera
        ? html`<label class="field" style="margin:0;flex:2 1 240px"><span>Avtal</span>
            <select name="contract_id" required>
              ${u.avtal.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
            </select></label>`
        : html`<input type="hidden" name="contract_id" value="${u.avtal[0]!.id}">`}
      <label class="field" style="margin:0;flex:0 1 168px"><span>Perioden från</span>
        <input type="date" name="period_start"${start ? html` value="${start}"` : ''} required></label>
      <label class="field" style="margin:0;flex:0 1 168px"><span>till och med</span>
        <input type="date" name="period_slut"${slut ? html` value="${slut}"` : ''} required></label>
    </div>
    ${/* Story 2.3: perioden räknas ur det förvalda avtalets rytm. Med flera
          avtal säger formuläret vilket, så att förvalet aldrig läses som
          perioden för ett annat avtal i listan. */ ''}
    ${flera && u.period.lage === 'raknad'
      ? html`<p class="muted" style="margin:2px 16px 0;font-size:12px">Förvalet är perioden för ${u.avtal[0]!.name}.
          Gäller bedömningen ett annat avtal anger du dess period.</p>`
      : ''}
    <fieldset style="border:0;margin:0;padding:6px 16px 0">
      <legend style="padding:0;font-size:12.5px;font-weight:550;color:var(--ink-2)">Läge</legend>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">
        ${BEDOMNINGSLAGEN.map((kod) => html`
          ${/* Hela rutan är träffyta, inte bara den lilla ringen. */ ''}
          <label style="flex:1 1 230px;display:flex;gap:10px;align-items:flex-start;padding:11px 13px;border:1px solid var(--line-2);border-radius:var(--radius-sm);background:var(--surface);cursor:pointer">
            <input type="radio" name="lage" value="${kod}" required style="width:auto;margin:3px 0 0">
            <span>${bedomningsmarke(kod)}
              <span class="muted" style="display:block;font-size:12.5px;margin-top:5px">${BEDOMNINGSLAGE[kod].innebord}</span></span>
          </label>`)}
      </div>
    </fieldset>
    <div style="padding:12px 16px 0">
      <label class="field" style="margin:0"><span>Kommentar
          <span class="muted" style="font-weight:400">· valfri — varför just det här läget</span></span>
        <textarea name="kommentar" rows="2" maxlength="2000"
          placeholder="T.ex. leverans L3 flyttad två veckor efter kundens omprioritering."></textarea></label>
    </div>
    <div class="actions" style="padding:14px 16px">
      <button class="btn btn--primary" type="submit">Sätt bedömningen</button>
      ${/* Före knappen, aldrig efter: det som inte går att ångra ska stå
            framför handen som ska göra det. */ ''}
      <span class="muted" style="font-size:12px">Bedömningen går inte att ändra eller ta bort efteråt — den står kvar som du skrev den.
        Ändrar läget sig sätter du en ny, och båda syns i historiken.</span>
    </div>
  </form>`;
}

/**
 * Story 1.10: en rad per öppen begäran, FÖRE formuläret. En bedömning som
 * besvarar en begäran ska säga det innan den sätts (FR-16, "Inga tysta
 * utfall"): `satt_bedomning` besvarar avtalets öppna begäran också utan id.
 */
function begaranderader(u: Bedomningsunderlag): Raw {
  const flera = u.avtal.length > 1;
  const namn = new Map(u.avtal.map((a): [string, string] => [a.id, a.name]));
  return html`${u.oppnaBegaranden.map((b) => html`<p class="muted" style="margin:10px 16px 0;font-size:12.5px">
    Ny bedömning begärd ${b.begard_nar.slice(0, 10)} av ${b.begard_av_namn}${flera
      ? html` för <b>${namn.get(b.contract_id) ?? ''}</b>` : ''}.
    Bedömningen du sätter här för avtalet besvarar begäran, och frågan försvinner.</p>`)}`;
}

function bedomningsSida(req: Request, companyId: string, u: Bedomningsunderlag, idag: string): Raw {
  const senaste = u.historik[u.historik.length - 1];
  const flera = u.avtal.length > 1;
  return html`<div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Bedömning</h1>
      <p class="lede">Uppdrag ${String(u.projekt.number)} · ${entityLink(companyId, 'project', u.projekt.id, u.projekt.name)}.
        Håller det som lovats? Svaret ges av en människa, en gång per period, och skrivs aldrig om i efterhand.</p></div>
      <div class="actions">${bedomningsmarke(senaste?.lage ?? null)}
        ${/* Rapporten står först, för den läses före omdömet. Genvägen finns
              därför direkt i huvudet: den som redan bestämt sig — och den som
              tabbar — ska inte behöva passera hela underlaget för att svara. */ ''}
        ${u.avtal.length === 0 ? '' : html`<a class="btn btn--ghost btn--sm" href="#satt-bedomningen">Sätt bedömningen ↓</a>`}
        <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${u.projekt.id}">← Uppdraget</a></div></div>
    ${/* S10.8: undermenyn, som på modulens övriga sidor. Utan den var sidan en
          återvändsgränd — man kom hit ur knappbandet och kunde bara gå tillbaka. */ ''}
    ${u.avtal.length === 0 ? '' : subnav(companyId, u.projekt.id, 'bedomning')}
    ${felNotis(req)}
    ${
      u.avtal.length === 0
        // Story 6.3: historikens tomläge pekar på #satt-bedomningen i båda
        // grenarna. Utan avtal är platsen där bedömningen sätts det här blocket:
        // det säger varför ingen kan sättas än, och nästa Tab når dess väg.
        ? html`<div id="satt-bedomningen">${saknasIUnderlaget('inget_avtal', {
          mening: 'Uppdraget har inget avtal ännu.',
          forklaring: 'Bedömningen sätts mot avtalet — det är där det står vad som lovats.',
          vag: { mal: 'sida', bas: `/app/c/${companyId}/projects/${u.projekt.id}`, sida: 'avtal', text: 'Läs in avtalet' },
        }, 'sida')}</div>`
        : html`${/* Story 2.3: rytmen först, för den säger vilken period som
                bedöms — eller varför ingen period räknas och vägen vidare. */ ''}
          ${u.rytm ? rytmpanel(companyId, u.projekt.id, u.avtal[0]!.id, u.rytm, u.kalenderref, u.idag,
            { status: u.projekt.status, avtal: u.avtal.map((a) => a.id) }) : ''}
          ${bedomningsrapport(companyId, u, idag)}
          <div class="panel" id="satt-bedomningen" style="margin-top:16px">
            <div class="panel__head"><h2>Sätt bedömningen</h2></div>
            <div class="panel__body" style="padding:4px 0 4px">${begaranderader(u)}${bedomningsformular(companyId, u)}</div>
          </div>`
    }
    <h2 style="margin-top:18px">Historik</h2>
    ${
      u.historik.length === 0
        ? verifieratTomt('bedomning_ingen_historik', {
          mening: 'Ingen bedömning satt ännu.',
          forklaring: 'Den första du sätter blir uppdragets utgångsläge.',
          vag: { mal: 'ankare', id: 'satt-bedomningen', text: 'Sätt bedömningen' },
        }, 'sida')
        : html`<div class="table-wrap"><table>
            <thead><tr><th scope="col">Period</th>${flera ? html`<th scope="col">Avtal</th>` : ''}<th scope="col">Läge</th>
              <th scope="col">Kommentar</th><th scope="col">Underlaget då</th><th scope="col">Satt</th></tr></thead>
            <tbody>${u.historik.map((b) => html`<tr>
              <td class="code">${b.period_start} – ${b.period_slut}</td>
              ${flera ? html`<td>${b.avtalsnamn}</td>` : ''}
              <td>${bedomningsmarke(b.lage)}</td>
              <td>${b.kommentar ?? '—'}</td>
              <td>${frystCell(b)}</td>
              ${/* Kolumnen talar bara när den har något att säga: varje rad här
                    ÄR satt av en människa (åtgärden kräver det), så en evig
                    ja-kolumn hade bara varit brus. En rad som säger något annat
                    ska däremot inte gå att missa. */ ''}
              <td class="code">${b.created_at.slice(0, 16)}
                ${b.satt_av_manniska ? '' : html` ${chip('Ej satt av människa', 'warn', '!')}`}</td></tr>`)}
            </tbody></table></div>
          <p class="muted" style="margin-top:8px;font-size:12.5px">Äldst först. Raderna går bara att lägga till —
            databasen ger varken ändra eller ta bort på den här tabellen. Talen i <em>Underlaget då</em> är de som frystes
            när bedömningen sattes; de räknas aldrig om, hur mycket källorna än ändras efteråt.</p>`
    }`;
}

viewRouter.get('/c/:companyId/projects/:projectId/bedomning', page(async (req, res) => {
  const idag = new Date().toLocaleDateString('sv-SE');
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const { name, medUndermeny, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const u = await bedomningsunderlag(client, companyId, projectId);
    // Samma villkor som undermenyn i bedomningsSida.
    return { name: company.name, medUndermeny: u.avtal.length > 0, body: bedomningsSida(req, companyId, u, idag) };
  });
  res.type('html').send(layout({
    title: 'Bedömning', companyId, companyName: name, active: 'projects', objekt: 'Bedömning',
    ...uppdragsmarkering(medUndermeny), body: traffytan(medUndermeny, body),
  }).value);
}));

viewRouter.post('/c/:companyId/projects/:projectId/bedomning', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const kropp = req.body as Record<string, unknown>;
  const falt = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const kommentar = falt(kropp.kommentar);
  // Samma väg som AI:t skulle ha tagit om den fick — den gör den inte:
  // `satt_bedomning` bär `kravManniska`, och här är actor 'human' (lärdom 5).
  //
  // Tillbaka till sidan UTAN kvittotext: den nya raden i historiken och läget i
  // sidhuvudet är kvittot. Ett `?ok=` i adressen hade dessutom blivit kvar när
  // `runViewAction` lägger på sitt `&fel=` vid ett avvisat anrop — en sida som
  // säger både "klart" och "gick inte" är värre än ingen text alls.
  await runViewAction(req, res, companyId, 'satt_bedomning', {
    contract_id: falt(kropp.contract_id),
    period_start: falt(kropp.period_start),
    period_slut: falt(kropp.period_slut),
    lage: falt(kropp.lage),
    ...(kommentar ? { kommentar } : {}),
  }, `/app/c/${companyId}/projects/${projectId}/bedomning`);
}));

/**
 * Story 2.3 (FR-14): David sätter ankardatumet på Bedömning. Samma väg som
 * bedömningens POST: `satt_bedomningsankare` bär `kravManniska`, och här är
 * actor 'human'. Källan väljs ur radioknappen — `davids_uppgift` med dagens
 * UTC-datum, eller `kalender:<id>`. Ett värde i någon annan form utelämnar
 * källan, och schemat svarar 400 i stället för att en källa gissas.
 */
viewRouter.post('/c/:companyId/projects/:projectId/bedomning/ankare', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const kropp = req.body as Record<string, unknown>;
  const falt = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const val = falt(kropp.kalla);
  const kalender = /^kalender:(.+)$/.exec(val);
  const kalla = val === 'davids_uppgift'
    ? { typ: 'davids_uppgift', datum: new Date().toISOString().slice(0, 10) }
    : kalender ? { typ: 'kalender', referens_id: kalender[1] } : undefined;
  await runViewAction(req, res, companyId, 'satt_bedomningsankare', {
    contract_id: falt(kropp.contract_id),
    ankare: falt(kropp.ankare),
    ...(kalla ? { kalla } : {}),
  }, `/app/c/${companyId}/projects/${projectId}/bedomning`);
}));

// ---------------------------------------------------------------------------
// Uppdragsytan S5.1, våg 3: SIGNALERNA (PRD FR-6/FR-7/FR-26)
//
// Sidan finns för meningen "kan ni även…". Den sägs i förbifarten, den låter
// som ingenting, och tre månader senare är den 40 timmar. Kontraktet räknar upp
// sju sådana fraser; den här ytan är enda stället där de lyssnas efter.
//
// Fyra beslut styr sidan:
//
//  1. **Öppna signaler överst, före allt annat.** En tänd fras som ingen avgjort
//     är ett ärende, inte historik. Ligger den under fraslistan blir den läst
//     sist, och en obesvarad scopefråga som läses sist blir i praktiken ett ja.
//  2. **Innanför och Utanför är två likvärdiga knappar.** Ingen av dem är
//     primär och ingen är förvald. Görs den ena tyngre svarar man med handen i
//     stället för med omdömet — och det är precis det svaret som ska vara ett
//     omdöme.
//  3. **Underlaget ligger ETT klick bort, per fras.** Vanligaste fallet är ett
//     klick: hör frasen, tänd den. Den som har mejlet öppnar `<details>` på
//     just den raden och klistrar in Message-ID:t. En gemensam underlagsruta
//     ovanför sju knappar hade tyst kunnat fästa fel mejl på fel fras.
//  4. **Fraserna kommer ur kontraktet, aldrig ur koden.** Står de i koden gäller
//     de fel kund nästa gång. Har importen inte körts säger sidan det, i stället
//     för att visa en lista som ser komplett ut.
//
// Ingen egen CSS: knappen **Signaler** står i uppdragets knappband bredvid
// **Bedömning**, och sidan följer S4.1:s mönster rakt av. (S10.8: sidan bär
// numera husets `.subnav` som modulens övriga sidor — ingen egen meny, samma
// funktion och samma klass.)
// ---------------------------------------------------------------------------

/** Avgörandets två värden med husets färgspråk. Ingetdera är ett fel. */
const AVGORANDE: Record<string, { etikett: string; kind: 'ok' | 'info'; ikon: string }> = {
  innanfor: { etikett: 'Innanför', kind: 'ok', ikon: '✓' },
  utanfor: { etikett: 'Utanför', kind: 'info', ikon: '→' },
};

/** Köpostens status med samma ord som kvittolistan i Att göra. */
const KOPOSTSTATUS: Record<string, string> = {
  pending: 'väntar i Att göra', approved: 'mottaget', rejected: 'avvisat', executed: 'utfört', failed: 'misslyckat',
};

/**
 * Story 1.9, AC 6: en signal får ett baselineförslag, i vilken status det än
 * står. Fanns ett redan köas inget nytt, och då säger sidan det med förslagets
 * id och status. Tilläggsfälten David fyllde i användes inte, och en sida som
 * bara laddades om hade sett ut som att de gjorde det.
 */
function tillaggetsAvvikelse(result: ActionResult): string | undefined {
  if (result.status !== 'ok') return undefined;
  const t = (result.result as AvgorSignalSvar).tillagg_godkannande;
  if (!t?.redan_koad) return undefined;
  return `Avgörandet är sparat, men tillägget köades inte: signalen har redan ett baselineförslag `
    + `(${t.id}, ${KOPOSTSTATUS[t.status] ?? t.status}), och en signal får ett förslag. `
    + 'Tilläggsfälten du fyllde i användes inte.';
}

const signalChip = (rad: Signalrad): Raw => {
  const a = rad.avgjord ? AVGORANDE[rad.avgjord] : undefined;
  return a ? chip(a.etikett, a.kind, a.ikon) : chip('Öppen', 'warn', '◔');
};

/**
 * Vem och när för ett avgörande (Story 1.9). En överförd rad saknar båda i
 * underlaget, och sidan säger det i stället för att visa en tom cell som ser ut
 * som ett fel — eller en gissning som ser ut som ett spår.
 */
const avgjortAvOchNar = (a: Scopeavgorandrad): string => (a.overford
  ? 'Överfört ur den äldre kolumnen — vem och när saknas i underlaget'
  : `${a.avgjort_av_namn ?? '—'} ${(a.avgjort_nar ?? '').slice(0, 16)}`);

/**
 * Underlaget ett avgörande vilar på, ur avgörandets egen rad. Sedan Story 7.1
 * kan det vara ett annat än signalen tändes på, så signalens underlag säger
 * ingenting om avgörandet.
 */
const avgorandetsUnderlag = (u: Signalunderlagsvy, a: Scopeavgorandrad | undefined): Referensvisning | undefined =>
  (a?.underlag_ref_id ? u.underlag.get(a.underlag_ref_id) : undefined);

interface Signalunderlagsvy {
  projekt: { id: string; number: number; name: string };
  avtal: { id: string; name: string }[];
  fraser: (Scopefras & { avtalId: string; avtalsnamn: string })[];
  signaler: (Signalrad & { avtalsnamn: string })[];
  /** Referensen med sitt lagrade läge — underlaget ska synas. */
  underlag: Map<string, Referensvisning>;
  /**
   * Story 7.1: per avtal de referenser som får vara underlag, ur
   * `listaUnderlagsreferenser` — samma regel som åtgärdens kontroll.
   */
  underlagsval: Map<string, Referensvisning[]>;
}

async function signalunderlag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Signalunderlagsvy> {
  const p = await getProject(client, companyId, projectId) as { id: string; number: number; name: string };
  const avtal = (await listContracts(client, companyId, { project_id: projectId }))
    .map((a) => ({ id: a.id as string, name: a.name as string }));

  const fraser: (Scopefras & { avtalId: string; avtalsnamn: string })[] = [];
  const signaler: (Signalrad & { avtalsnamn: string })[] = [];
  const underlag = new Map<string, Referensvisning>();
  const underlagsval = new Map<string, Referensvisning[]>();
  for (const a of avtal) {
    for (const f of await listaScopefraser(client, companyId, a.id)) {
      fraser.push({ ...f, avtalId: a.id, avtalsnamn: a.name });
    }
    for (const s of await listaSignaler(client, companyId, a.id)) {
      signaler.push({ ...s, avtalsnamn: a.name });
    }
    // Referenserna läses genom S7.1:s enda läsväg — vyn rör aldrig
    // `uppdrag_referens` själv.
    for (const r of await listaReferenser(client, companyId, a.id)) {
      underlag.set(r.id, tillReferensvisning(r));
    }
    underlagsval.set(a.id, (await listaUnderlagsreferenser(client, companyId, a.id)).map(tillReferensvisning));
  }
  // Öppna först över ALLA avtal, nyast överst — samma ordning som tjänsten ger
  // per avtal, men listan här är sammanslagen och måste ordnas om.
  signaler.sort((x, y) => Number(x.avgjord !== null) - Number(y.avgjord !== null)
    || y.tand_nar.localeCompare(x.tand_nar));

  return { projekt: p, avtal, fraser, signaler, underlag, underlagsval };
}

/**
 * Story 7.1 (FR-26, B-8): underlaget väljs bland uppdragets länkade referenser
 * och skrivs aldrig in som ett rått id. Värdena skriver servern själv ur
 * listan; det tomma alternativet betyder "utan underlag" vid tändningen och
 * "signalens eget underlag" vid avgörandet, och POST-rutten utelämnar det.
 * Varje alternativ visar referensen som överallt annars (`referensvisning`):
 * öppningsvägen ur id:t, källan och händelsedatumet eller att det saknas.
 * Med `formId` hör valet till ett formulär som står på annat ställe på raden,
 * samma koppling som tilläggsfälten.
 */
function underlagsval(refs: Referensvisning[], vald: string | null, idag: string, formId?: string): Raw {
  const knapp = (value: string, checked: boolean): Raw => html`<input type="radio"${formId ? html` form="${formId}"` : ''}
      name="underlag_ref_id" value="${value}"${checked ? html` checked` : ''} style="width:auto;margin-top:3px;flex:none">`;
  const rad = (value: string, checked: boolean, innehall: Raw | string): Raw => html`<label
      style="display:flex;gap:9px;align-items:flex-start;padding:5px 0;font-size:13.5px">
      ${knapp(value, checked)}<span style="min-width:0;overflow-wrap:anywhere">${innehall}</span></label>`;
  const valdFinns = vald !== null && refs.some((r) => r.referens_id === vald);
  return html`<fieldset style="border:0;margin:8px 0 0;padding:0;min-width:0">
    <legend class="muted" style="padding:0;margin-bottom:2px;font-size:12.5px">Underlag</legend>
    ${refs.length === 0
      ? html`<p class="muted" style="margin:0 0 2px;font-size:12.5px">Uppdraget har inga länkade mejl, kalenderposter eller dokument ännu.</p>`
      : ''}
    ${valdFinns ? '' : rad('', true, vald === null ? 'Utan underlag' : 'Signalens underlag, som det står ovan')}
    ${refs.map((r) => rad(r.referens_id, r.referens_id === vald, referensvisning(r, idag)))}
  </fieldset>`;
}

/**
 * Tilläggsfälten (S5.2). De hör till UTANFÖR-formuläret, men står FÖRE knapparna
 * i dokumentet: man överväger, fyller eventuellt i, och svarar sedan. Låg de
 * efter knapparna skulle den som tabbar sig fram passera svaret innan hon vet
 * att fälten finns. Kopplingen görs med `form=`-attributet — HTML:s eget sätt,
 * alltså noll skript, precis som `popover` i radmenyn.
 *
 * Tomma fält = inget tillägg. Alla utanför-avgöranden blir inte tilläggsavtal,
 * och ett förifyllt tak hade varit ett förslag ingen läst i avtalet.
 *
 * Story 2.2: `forifylld` är orsaken ur signalens fras (`signalorsak`). Den står
 * som platshållare och i texten under fälten; ett tomt orsaksfält ger just den.
 * Saknas den (tom fras) säger texten att orsaken måste skrivas.
 */
function tillaggsfalt(companyId: string, formId: string, forifylld: string | null): Raw {
  const f = (namn: string, etikett: string, bredd: string, extra: Raw): Raw =>
    html`<label class="field" style="margin:0;flex:${bredd}"><span>${etikett}</span>
      <input form="${formId}" name="${namn}" ${extra}></label>`;
  return html`<details style="margin-top:8px">
    <summary class="muted" style="cursor:pointer;font-size:12.5px;padding:2px 0">Blev det ett tilläggsavtal?</summary>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">
      ${f('tillagg_code', 'Kod', '0 1 108px', html`type="text" maxlength="40" placeholder="2B"`)}
      ${f('tillagg_name', 'Namn', '2 1 230px', html`type="text" maxlength="200" placeholder="Fas 2B: extra workshop"`)}
      ${f('tillagg_valid_from', 'Gäller från', '0 1 158px', html`type="date"`)}
      ${/* Story 1.9: köpostens orsak blir ”Tillägg: ” + texten, så fältet tar
            emot exakt så mycket som schemat godtar — inte 2000 som sedan fälls. */ ''}
      ${f('tillagg_change_reason', 'Orsak', '2 1 260px', html`type="text" maxlength="${String(TILLAGGSORSAK_MAX)}" placeholder="${forifylld ?? ''}"`)}
      ${/* Taket är valfritt HÄR med flit: ett tak som ingen läst i avtals-
            handlingen varnar aldrig och spärrar aldrig — det redovisas som
            'vet ej'. Ett gissat tal hade sett ut som ett åtagande. */ ''}
      ${f('tillagg_cap_hours', 'Tak, timmar', '0 1 118px', html`type="text" inputmode="decimal" maxlength="10" placeholder="32"`)}
    </div>
    <p class="muted" style="margin:7px 0 0;font-size:12.5px">Fälten hör till <strong>Utanför</strong>. Fyller du i dem
      hamnar tillägget i <a href="/app/c/${companyId}/approvals">Att göra</a> — den nya avtalsversionen skrivs först när
      du godkänt den där, och den gamla ligger kvar. En signal får ett förslag: finns det redan ett, avgörs signalen
      ändå och sidan säger att tillägget inte köades. Lämnar du dem tomma avgörs signalen bara.
      ${forifylld ? html`Lämnar du orsaken tom blir den ”${forifylld}”.` : 'Signalen saknar fras, så orsaken måste skrivas.'}</p>
  </details>`;
}

/** En öppen signal: vad som sades, vad det vilar på, och de två svaren. */
function oppenSignal(companyId: string, u: Signalunderlagsvy, s: Signalrad & { avtalsnamn: string }, idag: string): Raw {
  const flera = u.avtal.length > 1;
  const ref = s.underlag_ref_id ? u.underlag.get(s.underlag_ref_id) : undefined;
  const tillaggForm = `tillagg-${s.id}`;
  return html`<div style="display:flex;gap:14px;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;padding:12px 16px;border-top:1px solid var(--line-2)">
    <div style="flex:1 1 320px;min-width:0">
      <div class="actions" style="gap:7px">${signalChip(s)}
        ${s.eskalerad_nar ? chip('Eskalerad', 'neg', '↑') : ''}
        ${s.klausul ? html`<span class="code">${s.klausul}</span>` : ''}
        ${flera ? html`<span class="muted" style="font-size:12.5px">${s.avtalsnamn}</span>` : ''}</div>
      <p style="margin:7px 0 0;font-size:15px">”${s.fras}”</p>
      ${/* Underlaget ska SYNAS. En referens som bara finns i en kolumn är inte
            spårbar för den som läser sidan — och spårbarheten är hela FR-26. */ ''}
      <p style="margin:4px 0 0;font-size:12.5px"><span class="muted">Tänd av ${s.tand_av ?? '—'} ${s.tand_nar.slice(0, 16)}</span>
        ${ref ? html` · Underlag: ${referensvisning(ref, idag)}` : ' · utan underlag'}</p>
      ${/* Story 7.1 (FR-7, FR-42): eskaleringen står under signalens text,
            utanför avgörformuläret — utkastet med mailto-reserven, skälet till
            att det saknas, eller knappen utan textfält. */ ''}
      ${s.eskalering
        ? eskaleringsblock(s.eskalering)
        : s.eskalerad_nar
          ? html`<p class="muted" style="margin:6px 0 0;font-size:12.5px">eskalerad före eskaleringsutkasten, inget utkast finns</p>`
          : html`<form method="post" action="/app/c/${companyId}/projects/${u.projekt.id}/signaler" style="margin:8px 0 0">
              <input type="hidden" name="handling" value="eskalera">
              <input type="hidden" name="signal_id" value="${s.id}">
              <button class="btn btn--ghost btn--sm" type="submit" aria-label="Eskalera ”${s.fras}” till styrgruppen">Eskalera till styrgruppen</button>
            </form>`}
      ${/* Story 7.1: avgörandet vilar på ett underlag som David väljer bland
            avtalets referenser, med signalens eget förvalt. Valet står före
            knapparna i dokumentet, som tilläggsfälten: man väljer, och svarar sedan. */ ''}
      ${underlagsval(u.underlagsval.get(s.contract_id) ?? [], s.underlag_ref_id, idag, tillaggForm)}
      ${tillaggsfalt(companyId, tillaggForm, signalorsak(s.fras))}
    </div>
    ${/* Två likvärdiga knappar, ingen förvald: svaret ska komma ur omdömet.
          Sedan Story 7.1 är de två knappar med värde i ETT formulär (undantags-
          vyns mönster), eftersom ett radioval bara kan höra till ett formulär.
          Tilläggsfälten följer med, men rutten läser dem bara för Utanför:
          frågan är vad frasen betydde, inte vad man vill skriva. */ ''}
    <form method="post" action="/app/c/${companyId}/projects/${u.projekt.id}/signaler" class="actions" style="margin:0"
      id="${tillaggForm}">
      <input type="hidden" name="handling" value="avgor">
      <input type="hidden" name="signal_id" value="${s.id}">
      <input type="hidden" name="tillagg_contract_id" value="${s.contract_id}">
      ${(['innanfor', 'utanfor'] as const).map((varde) => html`
        <button class="btn btn--ghost btn--sm" type="submit" name="avgjord" value="${varde}"
          aria-label="Avgör ”${s.fras}” som ${AVGORANDE[varde]!.etikett.toLowerCase()} uppdraget">${AVGORANDE[varde]!.etikett}</button>`)}
    </form>
  </div>`;
}

/** En fras ur kontraktet med sin tänd-knapp, och underlaget ett klick bort. */
function frasrad(companyId: string, u: Signalunderlagsvy, f: Scopefras & { avtalId: string; avtalsnamn: string }, idag: string): Raw {
  const flera = u.avtal.length > 1;
  return html`<form method="post" action="/app/c/${companyId}/projects/${u.projekt.id}/signaler"
      style="padding:11px 16px;border-top:1px solid var(--line-2);margin:0">
    <input type="hidden" name="handling" value="tand">
    <input type="hidden" name="contract_id" value="${f.avtalId}">
    <input type="hidden" name="fras" value="${f.text}">
    ${f.klausul ? html`<input type="hidden" name="klausul" value="${f.klausul}">` : ''}
    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;justify-content:space-between">
      <span style="flex:1 1 260px;font-size:15px">”${f.text}”</span>
      <span class="actions">
        ${f.klausul ? html`<span class="code">${f.klausul}</span>` : ''}
        ${flera ? html`<span class="muted" style="font-size:12.5px">${f.avtalsnamn}</span>` : ''}
        <button class="btn btn--ghost btn--sm" type="submit" aria-label="Tänd signalen ”${f.text}”">Tänd</button>
      </span>
    </div>
    ${/* Ett klick är normalfallet. Den som har mejlet framme öppnar den här
          raden och väljer det — på just den här frasen, inte på sidan. Story
          7.1: valet står bland uppdragets länkade referenser, aldrig som ett
          inskrivet id; ett felskrivet id hade blivit ett underlag ingen kan öppna. */ ''}
    <details style="margin-top:6px">
      <summary class="muted" style="cursor:pointer;font-size:12.5px;padding:2px 0">Underlag och eskalering</summary>
      ${underlagsval(u.underlagsval.get(f.avtalId) ?? [], null, idag)}
      <label style="display:flex;gap:9px;align-items:flex-start;margin-top:9px;font-size:13.5px">
        <input type="checkbox" name="eskalera" value="ja" style="width:auto;margin-top:2px">
        <span>Eskalera direkt — signalen stämplas som eskalerad och ett utkast till styrgruppen förbereds, som du läser och skickar själv.
          <span class="muted">Ingen motivering krävs.</span></span>
      </label>
    </details>
  </form>`;
}

function signalsida(req: Request, companyId: string, u: Signalunderlagsvy, idag: string): Raw {
  const oppna = u.signaler.filter((s) => s.avgjord === null);
  const avgjorda = u.signaler.filter((s) => s.avgjord !== null);
  const flera = u.avtal.length > 1;
  const bas = `/app/c/${companyId}/projects/${u.projekt.id}`;
  return html`<div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Signaler</h1>
      <p class="lede">Uppdrag ${String(u.projekt.number)} · ${entityLink(companyId, 'project', u.projekt.id, u.projekt.name)}.
        Fraserna står i kontraktet; en människa tänder dem och en människa avgör vad de betydde.
        Ingen maskin gör något av det.</p></div>
      <div class="actions">${oppna.length > 0
        ? chip(`${String(oppna.length)} öppna`, 'warn', '◔')
        : chip('Inga öppna', 'ok', '✓')}
        <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${u.projekt.id}">← Uppdraget</a></div></div>
    ${/* S10.8: undermenyn, som på modulens övriga sidor. Kommentaren nedan om
          "ingen egen meny" beskrev S5.1:s läge och gäller inte längre. */ ''}
    ${u.avtal.length === 0 ? '' : subnav(companyId, u.projekt.id, 'signaler')}
    ${felNotis(req)}
    ${
      u.avtal.length === 0
        ? saknasIUnderlaget('inget_avtal', {
          mening: 'Uppdraget har inget avtal ännu.',
          forklaring: 'Signalfraserna står i leveranskontraktet — utan avtal finns ingen scopelinje att bevaka.',
          vag: { mal: 'sida', bas, sida: 'avtal', text: 'Läs in avtalet' },
        }, 'sida')
        : html`
          ${/* Öppna först: en obesvarad scopefråga som läses sist blir ett ja. */ ''}
          <div class="panel" style="margin-top:16px">
            <div class="panel__head"><h2>Öppna signaler</h2>${oppna.length > 0 ? chip(String(oppna.length), 'warn') : ''}</div>
            ${oppna.length === 0
              ? html`<div class="panel__body">${verifieratTomt('signaler_inget_obesvarat', {
                  mening: 'Inget obesvarat.',
                  forklaring: 'En tänd fras står kvar här tills någon avgjort om den låg innanför eller utanför '
                    + 'uppdraget — den försvinner aldrig av sig själv.',
                  vag: { mal: 'sida', bas, sida: 'laget', text: 'Läget' },
                }, 'kort')}</div>`
              : html`<div>${oppna.map((s) => oppenSignal(companyId, u, s, idag))}</div>`}
          </div>

          <div class="panel" style="margin-top:14px">
            <div class="panel__head"><h2>Fraser ur kontraktet</h2>${u.fraser.length > 0 ? chip(String(u.fraser.length), 'muted') : ''}</div>
            ${u.fraser.length === 0
              ? html`<div class="panel__body">${saknasIUnderlaget('signaler_inga_fraser', {
                  mening: 'Kontraktet har inga signalfraser ännu.',
                  forklaring: 'De läses in ur leveranskontraktets text — och de hittas aldrig på här: en fras som '
                    + 'står i koden gäller för fel kund nästa gång.',
                  vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Läs kontraktet' },
                }, 'kort')}</div>`
              : html`<div>${u.fraser.map((f) => frasrad(companyId, u, f, idag))}</div>`}
          </div>`
    }
    <h2 style="margin-top:18px">Avgjorda</h2>
    ${
      avgjorda.length === 0
        ? verifieratTomt('signaler_ingen_avgjord', {
          mening: 'Ingen signal är avgjord ännu.',
          vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Scopelinjen står på Kontraktet' },
        }, 'sida')
        : html`<div class="table-wrap"><table>
            <thead><tr><th>Fras</th>${flera ? html`<th>Avtal</th>` : ''}<th>Klausul</th><th>Avgjord</th><th>Av och när</th><th>Underlag</th><th>Tänd</th></tr></thead>
            <tbody>${avgjorda.map((s) => {
              // Senaste avgörandet står först; de tidigare under det, närmast
              // föregående överst — samma riktning som tabellens ”nyast först”.
              // Varje avgörande visar sitt eget underlag: det senastes i
              // kolumnen Underlag, de tidigares på sin rad (Story 7.1).
              const senaste = s.avgoranden[s.avgoranden.length - 1];
              const tidigare = s.avgoranden.slice(0, -1).reverse();
              const senastesUnderlag = avgorandetsUnderlag(u, senaste);
              return html`<tr>
              <td>”${s.fras}”${s.eskalerad_nar ? html` ${chip('Eskalerad', 'neg', '↑')}` : ''}${s.eskalering
                ? html` <a href="${mailtoLank(s.eskalering)}" target="_blank" rel="noopener">Öppna eskaleringsutkastet i din e-post</a>`
                : ''}</td>
              ${flera ? html`<td>${s.avtalsnamn}</td>` : ''}
              <td class="code">${s.klausul ?? '—'}</td>
              <td>${signalChip(s)}${tidigare.map((a) => {
                const ref = avgorandetsUnderlag(u, a);
                return html`
                <div class="muted" style="font-size:12.5px">Tidigare: ${AVGORANDE[a.avgorande]?.etikett ?? '—'} · ${avgjortAvOchNar(a)}
                  · ${ref ? html`underlag ${referensvisning(ref, idag)}` : 'utan underlag'}</div>`;
              })}</td>
              ${senaste?.overford
                ? html`<td class="muted" style="font-size:12.5px">${avgjortAvOchNar(senaste)}</td>`
                : html`<td class="code">${senaste ? avgjortAvOchNar(senaste) : '—'}</td>`}
              <td>${senastesUnderlag ? referensvisning(senastesUnderlag, idag) : '—'}</td>
              <td class="code">${s.tand_av ?? '—'} ${s.tand_nar.slice(0, 16)}</td></tr>`;
            })}
            </tbody></table></div>
          <p class="muted" style="margin-top:8px;font-size:12.5px">Nyast först. Varje avgörande är en egen rad: ett nytt
            avgörande läggs till och skriver aldrig över det förra, och de tidigare står kvar under det senaste.</p>`
    }`;
}

viewRouter.get('/c/:companyId/projects/:projectId/signaler', page(async (req, res) => {
  const idag = new Date().toLocaleDateString('sv-SE');
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const { name, medUndermeny, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const u = await signalunderlag(client, companyId, projectId);
    // Samma villkor som undermenyn i signalsida.
    return { name: company.name, medUndermeny: u.avtal.length > 0, body: signalsida(req, companyId, u, idag) };
  });
  res.type('html').send(layout({
    title: 'Signaler', companyId, companyName: name, active: 'projects', objekt: 'Signaler',
    ...uppdragsmarkering(medUndermeny), body: traffytan(medUndermeny, body),
  }).value);
}));

viewRouter.post('/c/:companyId/projects/:projectId/signaler', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const kropp = req.body as Record<string, unknown>;
  const falt = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const tillbaka = `/app/c/${companyId}/projects/${projectId}/signaler`;

  // Samma väg som AI:t skulle ha tagit om den fick — den får inte: båda
  // åtgärderna bär `kravManniska`, och här är actor 'human' (lärdom 5).
  // Tillbaka till sidan utan kvittotext: den nya raden ÄR kvittot.
  // Story 7.1: varje handling läser en sluten lista av fält och för aldrig
  // vidare ett id ur något annat fält. Underlaget är bara det valda
  // `underlag_ref_id`; ett tomt val utelämnas.
  if (falt(kropp.handling) === 'eskalera') {
    // Story 7.1: bara signalens id, inget motiv (FR-7).
    await runViewAction(req, res, companyId, 'eskalera_scopesignal', { signal_id: falt(kropp.signal_id) }, tillbaka);
    return;
  }
  const underlagRefId = falt(kropp.underlag_ref_id);
  const valtUnderlag: Record<string, unknown> = underlagRefId ? { underlag_ref_id: underlagRefId } : {};
  if (falt(kropp.handling) === 'avgor') {
    const avgjord = falt(kropp.avgjord);
    // S5.2: tilläggsfälten hör till Utanför. Är ALLA tomma avgörs signalen
    // bara — det är normalfallet, och ett halvfyllt tillägg är ett fel som ska
    // synas (zod svarar 400 och notisen står kvar på sidan) hellre än en tyst
    // bortkastad ifyllnad. Sedan Story 7.1 delar knapparna formulär, och
    // fälten läses därför bara när svaret är Utanför.
    const tak = falt(kropp.tillagg_cap_hours);
    const namn = falt(kropp.tillagg_name);
    const orsak = falt(kropp.tillagg_change_reason);
    const tillaggsfalten = [falt(kropp.tillagg_code), namn, falt(kropp.tillagg_valid_from), orsak, tak];
    const timmar = timmarUrText(tak);
    const tillagg: Record<string, unknown> = avgjord === 'utanfor' && tillaggsfalten.some((v) => v !== '')
      ? {
          tillagg: {
            // Avtalet står i ett dolt fält med signalens eget avtal (`s.contract_id`),
            // eftersom `tillagg` är `andra_baseline`:s indata och kräver det. Tjänsten
            // prövar det mot den låsta signalraden (400 `signal_annat_avtal` om det
            // skiljer sig), och köposten bär alltid signalens avtal (Story 1.9).
            contract_id: falt(kropp.tillagg_contract_id),
            code: falt(kropp.tillagg_code),
            valid_from: falt(kropp.tillagg_valid_from),
            // Story 2.2: ett tomt orsaksfält utelämnas (project-context.md,
            // tomma valfria fält skickas inte som ""), och tjänsten ger då
            // orsaken ur signalens fras.
            ...(orsak ? { change_reason: orsak } : {}),
            ...(namn ? { name: namn } : {}),
            ...(timmar === undefined ? {} : { cap_hours: timmar }),
          },
        }
      : {};
    // Den nya raden är kvittot, utom när tillägget inte köades: då säger
    // notisen det (Story 1.9, AC 6).
    // Ett tomt val betyder signalens eget underlag, och tjänsten tar det.
    await runViewAction(req, res, companyId, 'avgor_scopesignal', {
      signal_id: falt(kropp.signal_id),
      avgjord,
      ...valtUnderlag,
      ...tillagg,
    }, tillbaka, tillaggetsAvvikelse);
    return;
  }

  // Ett tomt val betyder "jag har inget underlag just nu" — inte en referens
  // utan pekare.
  const klausul = falt(kropp.klausul);
  await runViewAction(req, res, companyId, 'tand_scopesignal', {
    contract_id: falt(kropp.contract_id),
    fras: falt(kropp.fras),
    ...(klausul ? { klausul } : {}),
    ...(kropp.eskalera ? { eskalera: true } : {}),
    ...valtUnderlag,
  }, tillbaka);
}));

// ---------------------------------------------------------------------------
// Uppdragsytan S10.2, våg 3: PLANEN (PRD FR-34, NFR-2/NFR-8)
//
// Vad är avtalat, och när landar det? Svaret finns i `contract_parts` sedan
// 0068, men bara som datum i kolumner — det gick inte att SE att tre leverabler
// låg i samma vecka förrän veckan var här.
//
// Fem beslut styr sidan:
//
//  1. **Tabellen är primärkällan, grafiken är dekoration.** Hela tidslinjen bär
//     `aria-hidden="true"` och innehåller inte ett enda värde som inte står i
//     tabellen under. En stapel kan inte ljuga ensam: går renderingen fel står
//     datumen kvar i klartext. Därför också en rad i tidslinjen per rad i
//     tabellen, i samma ordning — även för de delar som inte har någon period.
//  2. **Rutnätet räknas serverside och i hela månader** (`lib/uppdragsplan.ts`,
//     ren funktion). CSS får tre tal: `--kolumner`, `--start`, `--span`. Ingen
//     JavaScript, ingen mätning i webbläsaren, inget dagdatum uppfunnet åt ett
//     kvartal.
//  3. **Ärvt intervall syns som ärvt, i BÅDA lagren.** Staplen ritas streckad
//     (`data-arvd`, 1D:s grammatik) och tabellen skriver ut vilken del perioden
//     kom ifrån. Leverabler får aldrig egna datum av importen — arvet är
//     normalfallet här, inte ett undantag, och en läsare som tror att L3:s
//     period står i avtalet läser fel sak som ett åtagande.
//  4. **Saknat visas som saknat.** Ingen nolla, inget gissat datum, ingen
//     stapel som täcker hela rutnätet för att en period fattas.
//  5. **På smal skärm byts tidslinjen mot en datumlista** (1D §4.2), grupperad
//     mot dagens datum: försenat / denna vecka / senare. Samma serverrenderade
//     sida — bytet är en mediefråga, inte en andra rutt. Ingen rullning i
//     sidled: en plan man måste dra i sidled för att läsa är ingen plan.
// ---------------------------------------------------------------------------

/** Precisionen i klartext. Ett kvartal ska aldrig läsas som ett datum. */
const PRECISIONSTEXT: Record<string, string> = {
  ar: 'År', halvar: 'Halvår', kvartal: 'Kvartal', manad: 'Månad', dag: 'Dag',
};

interface Planunderlag {
  projekt: { id: string; number: number; name: string };
  avtal: { id: string; name: string }[];
  plan: Plan;
  idag: string;
  /** Story 6.1: avtalsdelarna med källa och lästid; null när uppdraget saknar avtal. */
  delar: Lasvarde<Plandel[]> | null;
}

/**
 * Uppdragets avtalsdelar med sina perioder. ALLA versioner läses — den rena
 * funktionen väljer den gällande, med samma regel som takberäkningen, så att
 * planen och taket aldrig kan visa var sin version av samma del. Frågan står
 * i läsvägen `lasPlandelar` (Story 6.1); vyn gör ingen egen SQL.
 */
async function planunderlag(
  client: PoolClient, companyId: string, projectId: string, idag: string,
): Promise<Planunderlag> {
  const p = await getProject(client, companyId, projectId) as { id: string; number: number; name: string };
  const avtal = (await listContracts(client, companyId, { project_id: projectId }))
    .map((a) => ({ id: a.id as string, name: a.name as string }));
  const delar = avtal.length === 0 ? null : await lasPlandelar(client, companyId, projectId);
  return { projekt: p, avtal, plan: byggPlan(delar?.varde ?? [], idag), idag, delar };
}

/** En rad i tidslinjen: rutnätet, och noll eller en stapel i det. */
function tidslinjerad(plan: Plan, rad: Planrad): Raw {
  // `aria-hidden` på VARJE rad, inte bara på behållaren: raden är grafiken, och
  // en rad som råkar hamna utanför behållaren i en framtida omskrivning ska
  // fortfarande vara stum. Skärmläsaren läser tabellen.
  return html`<div class="tidslinje" aria-hidden="true" style="--kolumner:${plan.kolumner}">${
    rad.stapel
      ? html`<span class="stapel stapel--baseline" style="--start:${rad.stapel.start};--span:${rad.stapel.span}"${
          rad.stapel.arvd ? raw(' data-arvd') : ''
        }${
          rad.stapel.precision ? raw(` data-precision="${esc(rad.stapel.precision)}"`) : ''
        }>${rad.code}</span>`
      : ''
  }</div>`;
}

/** Datumlistan som ersätter tidslinjen på smal skärm (1D §4.2). */
function datumlista(u: Planunderlag, bas: string): Raw {
  const grupper = grupperaEfterSlut(u.plan.rader, u.idag);
  const avsnitt: { rubrik: string; rader: Planrad[] }[] = [
    { rubrik: 'Försenat', rader: grupper.forsenat },
    { rubrik: 'Denna vecka', rader: grupper.denna_vecka },
    { rubrik: 'Senare', rader: grupper.senare },
  ];
  const nagot = avsnitt.some((a) => a.rader.length > 0);
  return html`<div data-planlista>
    ${nagot
      ? avsnitt.filter((a) => a.rader.length > 0).map((a) => html`<h3>${a.rubrik}</h3>
          <ul style="margin:0 0 4px;padding-left:20px">
            ${/* En rad = en milstolpe: koden, delen och det datum den landar.
                  1D:s namn på just den raden är `.milstolpe` (S10.7). */ ''}
            ${a.rader.map((r) => html`<li class="milstolpe"><span class="code">${r.code}</span> ${r.name}
              — <span class="code">${visaDatum(r.stapel!.end_date, r.stapel!.precision)}</span>
              ${r.stapel!.arvd ? html` ${chip(`Ärvd från ${r.stapel!.kalla_kod}`, 'muted', '↳')}` : ''}</li>`)}
          </ul>`)
      : saknasIUnderlaget('planen_inga_perioder', {
        mening: 'Ingen avtalsdel har någon period ännu.',
        forklaring: 'Strömmarna får sina datum när leveranskontraktet läses in.',
        vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Läs kontraktet' },
      }, 'sida')}
  </div>`;
}

/** Start- eller slutdatumet som det STÅR i avtalet, efter sin precision. Saknat sägs som saknat. */
const plandatum = (varde: string | null, precision: Datumprecision | null): Raw =>
  varde ? html`<span class="code">${visaDatum(varde, precision)}</span>` : html`<span class="muted">saknas</span>`;

/**
 * Precisionskolumnen bär också varifrån perioden kommer. Det är inte en sjätte
 * kolumn i smyg utan samma svar på samma fråga: hur exakt är det här, och vems
 * period är det? Utan den vore staplens streckning information som bara finns
 * i grafiken — och grafiken bär `aria-hidden`.
 */
function precisionscell(rad: Planrad): Raw {
  const egen = rad.date_precision ? PRECISIONSTEXT[rad.date_precision] ?? rad.date_precision : null;
  if (rad.start_date && rad.end_date) return html`${egen ?? html`<span class="muted">saknas</span>`}`;
  if (!rad.stapel) return html`<span class="muted">saknas</span>`;
  const arvd = rad.stapel.precision ? PRECISIONSTEXT[rad.stapel.precision] ?? rad.stapel.precision : null;
  return html`<span class="muted">ärver ${rad.stapel.kalla_kod}</span>
    ${arvd ? html`· ${arvd}` : ''}`;
}

function plansida(companyId: string, u: Planunderlag, dag: string): Raw {
  const p = u.plan;
  // Story 6.1: båda blocken bär avtalsdelarnas källa och lästid, sist i kroppen.
  const farskhet = u.delar === null ? '' : lasvardesFarskhet(u.delar, 'avtalsdelarna', dag);
  const spann = p.forsta_manad && p.sista_manad
    ? (p.forsta_manad === p.sista_manad ? p.forsta_manad : `${p.forsta_manad} – ${p.sista_manad}`)
    : null;
  const bas = `/app/c/${companyId}/projects/${u.projekt.id}`;
  return html`<div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Planen</h1>
      <p class="lede">Uppdrag ${String(u.projekt.number)} · ${entityLink(companyId, 'project', u.projekt.id, u.projekt.name)}.
        Vad är avtalat, och när landar det? Perioderna står som de skrevs i avtalet — en del som saknar datum
        får inget påhittat.</p></div>
      <div class="actions">${spann ? chip(spann, 'info', '▤') : chip('Ingen period', 'muted', '○')}
        <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${u.projekt.id}">← Uppdraget</a></div></div>
    ${subnav(companyId, u.projekt.id, 'planen')}
    ${
      u.avtal.length === 0
        ? saknasIUnderlaget('inget_avtal', {
          mening: 'Uppdraget har inget avtal ännu.',
          forklaring: 'Planen ritas ur avtalets delar — utan avtal finns ingen period att visa.',
          vag: { mal: 'sida', bas, sida: 'avtal', text: 'Läs in avtalet' },
        }, 'sida')
        : html`<div class="panel" style="margin-top:16px">
            <div class="panel__head"><h2>Tidslinje</h2>${spann ? chip(`${String(p.kolumner)} mån`, 'muted') : ''}</div>
            <div class="panel__body" style="padding:0">
              <div style="padding:10px 16px 14px">
              ${p.kolumner === 0
                ? saknasIUnderlaget('planen_inga_datum', {
                  mening: 'Ingen avtalsdel har både start och slut ännu, så det finns inget att rita.',
                  forklaring: 'Datumen läses in med leveranskontraktet — de gissas aldrig fram här.',
                  vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Läs kontraktet' },
                }, 'sida')
                : html`${/* Grafiken. Varje rad speglar en rad i tabellen nedan, i
                            samma ordning, och innehåller inget som inte står där. */ ''}
                  ${p.rader.map((rad) => tidslinjerad(p, rad))}
                  <p class="muted" style="margin:10px 0 0;font-size:12.5px">Rutnätet är hela månader
                    (${spann}). Streckad stapel = perioden är ärvd från en överliggande del.
                    Grafiken är en bild av tabellen nedan — den bär inga egna värden.</p>`}
              ${datumlista(u, bas)}
              </div>
              ${farskhet}
            </div>
          </div>`
    }
    ${/* Story 6.1: tabellen står i ett värdeblock med sin färskhet, i samma form
          som Kontraktets paneler: rubriken i panelhuvudet och tabellen kant i kant. */ ''}
    <section class="panel" style="margin-top:16px" aria-labelledby="avtalsdelar">
      <div class="panel__head"><h2 id="avtalsdelar">Avtalsdelar</h2></div>
      <div class="panel__body">
    ${
      p.rader.length === 0
        ? saknasIUnderlaget('planen_inga_delar', {
          mening: 'Avtalet har inga aktiva delar ännu.',
          forklaring: 'Delarna läses in med leveranskontraktet.',
          vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Läs kontraktet' },
        }, 'kort')
        : html`<div class="table-wrap" style="margin:10px 0 4px"><table>
            <thead><tr><th>Kod</th><th>Del</th><th>Start</th><th>Slut</th><th>Precision</th></tr></thead>
            <tbody>${p.rader.map((rad) => html`<tr>
              <td class="code">${rad.code}</td>
              <td>${rad.name}</td>
              <td>${plandatum(rad.start_date, rad.date_precision)}</td>
              <td>${plandatum(rad.end_date, rad.date_precision)}</td>
              <td>${precisionscell(rad)}</td></tr>`)}
            </tbody></table></div>
          <p class="muted" style="margin:8px 16px 12px;font-size:12.5px">Gällande version per delkod, aktiva delar,
            i avtalets egen ordning. Ett tomt datum är ett datum som inte står i avtalet.</p>`
    }
        ${farskhet}
      </div>
    </section>`;
}

viewRouter.get('/c/:companyId/projects/:projectId/planen', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const idag = new Date().toISOString().slice(0, 10);
  // Färskheten jämförs mot det lokala datumet, som på de andra sidorna; planens
  // rader styrs av det befintliga UTC-datumet ovan.
  const dag = new Date().toLocaleDateString('sv-SE');
  const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    return { name: company.name, body: plansida(companyId, await planunderlag(client, companyId, projectId, idag), dag) };
  });
  res.type('html').send(layout({
    title: 'Planen', companyId, companyName: name, active: 'projects', objekt: 'Planen',
    ...uppdragsmarkering(true), body: traffytan(true, body),
  }).value);
}));

// ---------------------------------------------------------------------------
// Uppdragsytan S10.6, våg 5: KONTRAKTET (PRD FR-6/FR-38, NFR-6/NFR-12)
//
// Avtalets livscykel låg i fyra tabeller och fyra frågor som ingen kunde ställa
// på en gång: var är dokumentet, vad gäller nu, vilka tillägg har gjorts och
// varför, och vad ingår? Var för sig fanns svaren; tillsammans fanns de bara i
// en DOCX som ingen läser förrän det är för sent.
//
// Fem beslut styr sidan:
//
//  1. **Sidan är en VÄG, inte en kopia.** Dokumentpanelen står först, för allt
//     under den är ett register över handlingens läge — inte handlingen. Ingen
//     kontraktstext återges någonstans, och pekaren är ett ID, aldrig en länk
//     till ett grannsystem: ett id överlever att filen döps om och flyttas
//     (S7.1). Den enda länk som finns går till husets EGET dokumentarkiv, där
//     handlingen faktiskt ligger.
//  2. **Ett utkast renderas som ett utkast.** Rubriken byter från "Det som
//     gäller nu" till "Utkastets delar", och notisen säger rakt ut att
//     ingenting här gäller. Det som står obesvarat i utkastet står i
//     handlingen — sidan pekar dit och återger det aldrig (NFR-12). Ett utkast
//     som ser ut som en baseline är värre än inget utkast alls.
//  3. **Tilläggen bär sitt skäl, aldrig bara sitt datum.** 0068:s trigger
//     kräver `change_reason` vid varje ny version — och en tilläggslista utan
//     orsaken säger bara att något ändrades, aldrig varför. Orsaken får därför
//     den sista och bredaste kolumnen: det är den man läser.
//  4. **Ordningen är läsarens frågor, inte tabellernas.** Var → vad gäller →
//     vad har ändrats → vad ingår. Scopelinjen står sist därför att den är det
//     man går tillbaka till, inte det man börjar med.
//  5. **Noll skript, noll utgående anrop.** Allt kommer ur redan lagrad data
//     (NFR-6); Drive-referensernas läge är det svepet SÅG (S7.4), aldrig något
//     sidan hämtar när den renderas. Ingen ny CSS: husets `.panel`, `.chip`,
//     `.empty`, `.code` och tabeller bär hela ytan.
// ---------------------------------------------------------------------------

interface Kontraktsunderlag {
  projekt: { id: string; number: number; name: string };
  ytor: Kontraktsyta[];
}

/**
 * Uppdragets avtal, var och ett läst genom SAMMA tjänstefunktion som
 * `las_kontraktsyta` (FR-23). Vyn har alltså ingen egen fråga mot databasen och
 * kan inte visa något åtgärden inte svarar — och tvärtom.
 */
async function kontraktsunderlag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Kontraktsunderlag> {
  const projekt = await getProject(client, companyId, projectId) as { id: string; number: number; name: string };
  const avtal = await listContracts(client, companyId, { project_id: projectId });
  const ytor: Kontraktsyta[] = [];
  for (const a of avtal) {
    ytor.push(await lasKontraktsyta(client, companyId, { contract_id: a.id as string }));
  }
  return { projekt, ytor };
}

/**
 * Utkast eller fryst. Ockran betyder "väntar på en människa" i huset, och ett
 * utkast gör precis det: det väntar på en signatur. Färg OCH glyf OCH ord —
 * skillnaden mellan arbetsmaterial och baseline får inte bara vara en nyans.
 */
const tillstandChip = (t: Kontraktsyta['contract']['kontrakt_tillstand']): Raw =>
  t === 'fryst' ? chip('Fryst', 'ok', '✓') : chip('Utkast', 'warn', '◔');

// `takstatusChipYta` och `TAK_INTE_LAST` står i uppdragUppfoljning.ts (Story
// 2.3): måttets värde på Läget visar taket med samma chip och samma ord.

/** Vägen till handlingen: husets egen fil, och pekarna ut till Drive. */
function dokumentpanel(companyId: string, y: Kontraktsyta, idag: string): Raw {
  const d = y.dokument;
  // Story 6.4: förhandlingsutkastets dokument ur cachen är också en väg till
  // Drive och räknas, utom när samma fil redan står bland referenserna.
  const utkastet = y.utkast?.dokument ?? null;
  const utkastpekaren = utkastet !== null && !d.referenser.some((r) => r.extern_id === utkastet.extern_id) ? utkastet : null;
  const pekare = d.referenser.length + (d.source_file_id ? 1 : 0) + (utkastpekaren === null ? 0 : 1);
  const tomt = pekare === 0;
  return html`<section class="panel" style="margin-top:16px"${verbattribut('veta-var')} aria-labelledby="dok-${y.contract.id}">
    <div class="panel__head"><h2 id="dok-${y.contract.id}">Vägen till dokumentet</h2>
      ${tomt ? chip('Ingen pekare', 'warn', '!') : chip(String(pekare), 'muted')}</div>
    <div class="panel__body">
      ${tomt
        // Story 6.3: avtalet finns redan, så vägen går till Dokumenten — aldrig till att läsa in det igen.
        ? saknasIUnderlaget('kontraktet_ingen_pekare', {
          mening: 'Avtalet har varken en handling i dokumentarkivet eller en pekare till en fil i Drive.',
          forklaring: 'Pekarna kommer med leveranskontraktet ur projektets Drive-mapp. Utan pekare är avtalet en fil '
            + 'någon minns var den ligger.',
          vag: { mal: 'sida', bas: `/app/c/${companyId}/projects/${y.contract.project_id}`, sida: 'dokumenten', text: 'Öppna Dokumenten' },
        }, 'kort')
        : html`
          ${d.source_file_id
            ? html`<p style="margin:10px 16px 4px"><a href="/app/c/${companyId}/documents/${d.source_file_id}/download">Hämta
                avtalshandlingen</a> <span class="muted">— filen som avtalet lästes in ur, i dokumentarkivet.</span></p>`
            : ''}
          ${utkastpekaren === null ? '' : utkastpekare(utkastpekaren)}
          ${d.referenser.length === 0
            ? ''
            : html`<div class="table-wrap" style="margin:10px 0 4px"><table>
                <thead><tr><th scope="col">Handling</th><th scope="col">Läge och källa</th></tr></thead>
                ${/* Samma sammanhållna referensfragment som i de andra vyerna. */ ''}
                <tbody>${d.referenser.map((r) => html`<tr><td colspan="2">
                  ${referensvisning({ referens_id: r.id, sort: 'drive', extern_id: r.extern_id, extern_kalla: r.extern_kalla,
                    titel: r.titel_vid_lankning, status: r.status, senast_verifierad: r.senast_verifierad, handelse_datum: r.handelse_datum }, idag)}
                  ${r.extern_nyckel ? html`<div class="muted" style="font-size:12.5px">${r.extern_nyckel}</div>` : ''}</td></tr>`)}
                </tbody></table></div>`}
          <p class="muted" style="margin:8px 16px 12px;font-size:12.5px">Pekaren lagras som id, aldrig som länk;
            länken härleds när sidan ritas. Id:t överlever att filen döps om, flyttas och delas om.
            Läget är det svepet senast såg; sidan frågar aldrig Drive.
            En rad med nyckelrymden <span class="code">registerkopia</span> är den frysta registerkopian i spärrmappen —
            den får sitt riktiga id först när svepet skrivit filen. Innehållet står kvar i handlingen: den här ytan är
            vägen dit, aldrig en kopia av den.</p>`}
      ${lasvardesFarskhet(y.varden.dokument, 'pekarna', idag)}
    </div>
  </section>`;
}

/** Det som gäller — eller, för ett osignerat avtal, det som bara föreslås. */
function gallandepanel(y: Kontraktsyta, idag: string): Raw {
  const utkast = y.contract.kontrakt_tillstand === 'utkast';
  return html`<section class="panel" style="margin-top:14px" aria-labelledby="gallande-${y.contract.id}">
    <div class="panel__head"><h2 id="gallande-${y.contract.id}">${utkast ? 'Utkastets delar' : 'Det som gäller nu'}</h2>
      ${utkast ? tillstandChip('utkast') : chip(`${String(y.gallande.length)} delar`, 'muted')}</div>
    <div class="panel__body">
      ${/* KRAV-5: ett utkast får aldrig läsas som en baseline. Frågorna som
            står öppna i utkastet står i HANDLINGEN — sidan hänvisar dit och
            återger dem aldrig (NFR-12). */ ''}
      ${utkast
        ? html`<p class="muted" style="margin:8px 16px 4px">Avtalet är inte signerat, så ingenting här gäller ännu —
            det är utkastets innehåll. Det som står obesvarat i utkastet står i handlingen ovan, inte här; ett tak
            blir bindande först när det är läst i den och bekräftat.</p>`
        : ''}
      ${y.gallande.length === 0
        ? saknasIUnderlaget('kontraktet_inga_delar', {
          mening: 'Avtalet har inga delar ännu.',
          forklaring: 'De läses in med leveranskontraktets text — och hittas aldrig på här.',
          vag: { mal: 'ankare', id: `dok-${y.contract.id}`, text: 'Vägen till dokumentet' },
        }, 'kort')
        : html`<div class="table-wrap" style="margin:10px 0 4px"><table>
            <thead><tr><th>Kod</th><th>Del</th><th>${utkast ? 'Föreslagen från' : 'Gäller från'}</th>
              <th>Tak</th><th>Taket läst</th></tr></thead>
            <tbody>${y.gallande.map((g) => html`<tr>
              <td class="code">${g.code}</td>
              <td>${g.name}${g.active ? '' : html` ${chip('Avslutad', 'muted', '×')}`}
                ${g.parent_code ? html`<span class="muted" style="font-size:12.5px"> · under ${g.parent_code}</span>` : ''}</td>
              <td class="code">${g.valid_from ?? '—'}</td>
              <td>${takText(g.cap_hours, g.cap_amount_ore)}${
                g.cap_derived ? html` <span class="muted" style="font-size:12.5px">härlett</span>` : ''}</td>
              <td>${takstatusChipYta(g.cap_status)}</td></tr>`)}
            </tbody></table></div>
          <p class="muted" style="margin:8px 16px 12px;font-size:12.5px">Den gällande versionen per delkod — samma
            regel som takvarningen och faktureringsspärren läser. Ett tak som ingen bekräftat står som
            <em>vet ej</em>: det varnar aldrig och spärrar aldrig.</p>`}
      ${lasvardesFarskhet(y.varden.gallande, 'delarna', idag)}
    </div>
  </section>`;
}

/** Tilläggen: varje version utöver den första, i tidsordning, med sitt skäl. */
function tillaggspanel(y: Kontraktsyta, idag: string): Raw {
  return html`<section class="panel" style="margin-top:14px" aria-labelledby="tillagg-${y.contract.id}">
    <div class="panel__head"><h2 id="tillagg-${y.contract.id}">Tilläggen</h2>
      ${y.tillagg.length === 0 ? chip('Inga', 'muted', '○') : chip(String(y.tillagg.length), 'info', '±')}</div>
    <div class="panel__body">
      ${y.tillagg.length === 0
        ? verifieratTomt('kontraktet_inga_tillagg', {
          mening: 'Inga tillägg.',
          forklaring: 'Avtalet gäller i den version det skrevs, och den första versionen av en kod behöver inget skäl '
            + '— det finns ingenting den ändrar.',
          vag: { mal: 'ankare', id: `gallande-${y.contract.id}`, text: 'Avtalets delar' },
        }, 'kort')
        : html`<div class="table-wrap" style="margin:10px 0 4px"><table>
            <thead><tr><th>Kod</th><th>Gäller från</th><th>Tak</th><th>Orsak</th></tr></thead>
            <tbody>${y.tillagg.map((t) => html`<tr>
              <td class="code">${t.code} ${t.gallande ? chip('Gäller nu', 'ok', '✓') : ''}</td>
              <td class="code">${t.valid_from}</td>
              <td>${takText(t.cap_hours, t.cap_amount_ore)}</td>
              ${/* Orsaken sist och bredast: det är den man läser. Ett tomt skäl
                    skrivs som saknat — aldrig som ett tomt fält som ser ut som
                    att ingen ändring gjordes. */ ''}
              <td>${t.change_reason ?? html`<span class="muted">Orsak saknas</span>`}</td></tr>`)}
            </tbody></table></div>
          <p class="muted" style="margin:8px 16px 12px;font-size:12.5px">Delen är koden, raderna är dess versioner. Den
            version som gällde i juli går att läsa i oktober — ett tillägg skriver aldrig över den gamla raden.</p>`}
      ${lasvardesFarskhet(y.varden.tillagg, 'tilläggen', idag)}
    </div>
  </section>`;
}

/**
 * En grupp scopelinjer: avtalets egna ord, med klausulen de står i.
 * `radbrytning` bevarar styckebrytningen i ett stycke som åtgärden — utan
 * blanktecken mellan texten och slutet av raden, som annars hade blivit en
 * tom rad sist i stycket.
 */
function scopegrupp(rubrik: string, marke: Raw, rader: Scopelinjerad[], tomtext: string, radbrytning = false): Raw {
  return html`<h3 style="margin:14px 16px 4px">${marke} ${rubrik}</h3>
    ${rader.length === 0
      ? html`<p class="muted" style="margin:2px 16px 10px;font-size:12.5px">${tomtext}</p>`
      : html`<ul style="margin:4px 16px 12px;padding-left:20px">
          ${rader.map((r) => html`<li style="margin-bottom:3px${radbrytning ? ';white-space:pre-wrap' : ''}">${r.text}${
            r.klausul ? html` <span class="code">${r.klausul}</span>` : ''}</li>`)}
        </ul>`}`;
}

// Story 2.6 (FR-6, FR-27): scopelinjens panel. Meningarna står var för sig på
// en rad, så att proven kan läsa dem som de renderas.
const SCOPE_SAKNAS = 'Saknas i kontraktet. Det gissas inte här — en ny kontraktsversion fyller det.';
const SCOPE_UTKAST_EJ_INLAST = 'Avtalet är ett utkast. Scopelinjen läses in ur leveranskontraktets del 5 först när kontraktet är fryst och baselinen godkänd — till dess står den i handlingen.';
const SCOPE_GALLANDE_EJ_INLAST = 'Ingen scopelinje är inläst för avtalet. Den läses ur leveranskontraktets del 5 när baselinen godkänns och skrivs aldrig här.';

/**
 * Vad som ingår: innanför, utanför, fraserna att lyssna efter och vad som görs
 * när en av dem hörs. Den ENDA funktion som ritar scopelinjens panel — på
 * Kontraktet och på Läget.
 *
 * Märkningen och det saknade räknas aldrig här: båda kommer ur `lage`, som
 * läsvägen räknat med `scopelinjelage`. Utkast bär samma ockra som sidhuvudets
 * tillstånd; en saknad del står kvar som grupp, med Saknas i stället för sitt
 * vanliga märke (FR-27), och en panel utan rader säger att inget är inläst —
 * aldrig att fyra delar saknas.
 */
function scopelinjepanel(
  companyId: string, projectId: string, contractId: string, rader: readonly Scopelinjerad[],
  lage: Scopelinjelage, avtalsnamn?: string, farskhet?: Raw,
): Raw {
  // Samma ord och samma märken som signalsidan använder för samma sak:
  // Innanför ✓, Utanför →. Två vokabulärer för en och samma linje hade gjort
  // gränsen till en tolkningsfråga.
  const grupper: Record<Scopelinjesort, [rubrik: string, marke: Raw]> = {
    innanfor: ['Innanför uppdraget', chip('Ingår', 'ok', '✓')],
    utanfor: ['Utanför uppdraget', chip('Ingår inte', 'info', '→')],
    fras: ['Fraser att lyssna efter', chip('Signal', 'muted', '○')],
    atgard: ['När en signal tänds', chip('Åtgärd', 'muted', '→')],
  };
  return html`<section class="panel" style="margin-top:14px" aria-labelledby="scope-${contractId}">
    <div class="panel__head"><h2 id="scope-${contractId}">Vad som ingår${avtalsnamn ? html` — ${avtalsnamn}` : ''}</h2>
      ${lage.markning === 'gallande' ? chip('Gällande', 'ok', '✓') : tillstandChip('utkast')}</div>
    <div class="panel__body">
      ${lage.lage === 'ej_inlast'
        // Story 6.3: ett utkast saknar underlaget; ett fryst avtal utan linje är
        // en källa som inte är inläst. Utan lästid läses ingen dag.
        ? (lage.markning === 'utkast'
          ? saknasIUnderlaget('scopelinje_utkast', {
            mening: SCOPE_UTKAST_EJ_INLAST,
            vag: { mal: 'sida', bas: `/app/c/${companyId}/projects/${projectId}`, sida: 'dokumenten', text: 'Öppna Dokumenten' },
          }, 'kort')
          : ofullstandigtUnderlag('scopelinje_ej_inlast', {
            mening: SCOPE_GALLANDE_EJ_INLAST, kalla: 'leveranskontraktet', senast: null, idag: '',
            vag: { mal: 'sida', bas: `/app/c/${companyId}/projects/${projectId}`, sida: 'dokumenten', text: 'Öppna Dokumenten' },
          }, 'kort'))
        : html`
          ${SCOPELINJESORTER.map((sort) => {
            const [rubrik, marke] = grupper[sort];
            // En grupp som inte saknas har alltid minst en rad, så tomtexten
            // nås bara av en saknad grupp.
            return scopegrupp(rubrik, lage.saknade.includes(sort) ? chip('Saknas', 'warn', '!') : marke,
              rader.filter((r) => r.sort === sort), SCOPE_SAKNAS, sort === 'atgard');
          })}
          <p class="muted" style="margin:2px 16px 12px;font-size:12.5px">Fraserna tänds och avgörs under
            <a href="/app/c/${companyId}/projects/${projectId}/signaler">Signaler</a> — av en människa,
            aldrig av en maskin.</p>`}
      ${farskhet ?? ''}
    </div>
  </section>`;
}

/** Kontraktets lagrade parter och beräknade luckor, med husets panel och textskala. */
function parterpanel(y: Kontraktsyta, idag: string): Raw {
  const p = y.parter;
  return html`<section class="panel" style="margin-top:14px" aria-labelledby="parter-${y.contract.id}">
    <div class="panel__head"><h2 id="parter-${y.contract.id}">Parterna och luckorna</h2></div>
    <div class="panel__body">
      ${p.lage === 'ej_inlast'
        ? ofullstandigtUnderlag('kontraktet_parter_ej_inlast', {
          mening: mottagarpartlage(p, false).text, kalla: 'leveranskontraktet', senast: null, idag,
          vag: { mal: 'ankare', id: `dok-${y.contract.id}`, text: 'Vägen till dokumentet' },
        }, 'kort')
        : html`<dl style="margin:0;padding:10px 16px 4px;overflow-wrap:anywhere">
            <dt style="font-size:12.5px;color:var(--ink-3);margin-top:8px">Mottagarpart och godkännare</dt><dd style="margin:2px 0 0">${mottagarpartlage(p, true).text}</dd>
            <dt style="font-size:12.5px;color:var(--ink-3);margin-top:8px">Eskalering</dt><dd style="margin:2px 0 0">${p.godkannare_eskalering ?? saknatFalt('Eskalering saknas')}</dd>
            <dt style="font-size:12.5px;color:var(--ink-3);margin-top:8px">Godkännandeform</dt><dd style="margin:2px 0 0">${godkannandeformtext(p.godkannandeform)}</dd>
            <dt style="font-size:12.5px;color:var(--ink-3);margin-top:8px">Källa</dt><dd style="margin:2px 0 0">${p.kalla ?? saknatFalt('källa saknas')}</dd>
          </dl>
          ${y.luckor.length === 0
            ? verifieratTomt('kontraktet_inga_luckor', {
              mening: 'Inga luckor i de kontraktsburna fälten.',
              vag: { mal: 'ankare', id: `dok-${y.contract.id}`, text: 'Vägen till dokumentet' },
            }, 'kort')
            : html`<div style="margin:8px 16px 12px"><h3>${LUCKRUBRIK}</h3>
                <ul>${y.luckor.map((l) => html`<li><strong>${l.vad}</strong><br>
                  ${l.var}<br><span class="muted">${l.ja_innebar}</span></li>`)}</ul></div>`}`}
      ${lasvardesFarskhet(y.varden.parter, 'parterna', idag)}
    </div>
  </section>`;
}

/**
 * Ett avtal: vägen dit, versionerna eller utkastets frågor, det som gäller,
 * tilläggen, leveranskartan, rytmen, parterna och scopelinjen (Story 6.4). Ett
 * utkast har varken en fryst version eller ett register, så de panelerna ritas
 * bara för ett fryst avtal.
 */
function kontraktsavsnitt(companyId: string, y: Kontraktsyta, flera: boolean, idag: string): Raw {
  const utkast = y.contract.kontrakt_tillstand === 'utkast';
  return html`${flera
      ? html`<h2 style="margin:22px 0 0">${y.contract.name}
          <span style="font-weight:400"> ${tillstandChip(y.contract.kontrakt_tillstand)}</span></h2>`
      : ''}
    ${dokumentpanel(companyId, y, idag)}
    ${utkast ? utkastpanel(companyId, y, idag) : versionspanel(companyId, y, idag)}
    ${gallandepanel(y, idag)}
    ${tillaggspanel(y, idag)}
    ${utkast ? '' : leveranskartapanel(companyId, y, idag)}
    ${kontraktsrytmpanel(y, idag)}
    ${parterpanel(y, idag)}
    ${scopelinjepanel(companyId, y.contract.project_id, y.contract.id, y.scopelinje, y.scopelinje_lage, undefined,
      lasvardesFarskhet(y.varden.scopelinje, 'scopelinjen', idag))}`;
}

function kontraktssida(companyId: string, u: Kontraktsunderlag, idag: string): Raw {
  const flera = u.ytor.length > 1;
  const en = u.ytor[0];
  return html`<div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Kontraktet</h1>
      <p class="lede">Uppdrag ${String(u.projekt.number)} · ${entityLink(companyId, 'project', u.projekt.id, u.projekt.name)}.
        Var ligger avtalet, vad gäller nu, vad har lagts till sedan dess — och vad ingår? Sidan pekar på handlingen;
        den återger den aldrig.</p></div>
      <div class="actions">${
        en === undefined
          ? chip('Inget avtal', 'muted', '○')
          : (flera ? chip(`${String(u.ytor.length)} avtal`, 'info', '▤') : tillstandChip(en.contract.kontrakt_tillstand))}
        ${en !== undefined && !flera && en.contract.signed_date
          ? html`<span class="muted" style="font-size:12.5px">Signerat ${en.contract.signed_date}</span>`
          : ''}
        <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${u.projekt.id}">← Uppdraget</a></div></div>
    ${subnav(companyId, u.projekt.id, 'kontraktet')}
    ${
      en === undefined
        ? saknasIUnderlaget('inget_avtal', {
          mening: 'Uppdraget har inget avtal ännu.',
          forklaring: 'Kontraktsytan läser avtalets eget läge — utan avtal finns varken dokument, tak eller scopelinje att peka på.',
          vag: { mal: 'sida', bas: `/app/c/${companyId}/projects/${u.projekt.id}`, sida: 'avtal', text: 'Läs in avtalet' },
        }, 'sida')
        : u.ytor.map((y) => kontraktsavsnitt(companyId, y, flera, idag))
    }`;
}

viewRouter.get('/c/:companyId/projects/:projectId/kontraktet', page(async (req, res) => {
  const idag = new Date().toLocaleDateString('sv-SE');
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    return { name: company.name, body: kontraktssida(companyId, await kontraktsunderlag(client, companyId, projectId), idag) };
  });
  res.type('html').send(layout({
    title: 'Kontraktet', companyId, companyName: name, active: 'projects', objekt: 'Kontraktet',
    ...uppdragsmarkering(true), body: traffytan(true, body),
  }).value);
}));

// ---------------------------------------------------------------------------
// Uppdragsytan S10.1, våg 6: LÄGET och uppdragslistan (FR-18, FR-22, FR-35)
//
// Kontrollytetestet, ordagrant: *kan David se läget utan att fråga?* Talen fanns
// redan, men i fem vyer — och en fråga man måste ställa fem gånger ställer man
// till slut noll gånger. Sex beslut styr ytan:
//
//  1. **Mandatdelen överst, sedan fyra kort.** Det som VÄNTAR på ett
//     människosvar står före det som bara är sant: en obesvarad fråga som läses
//     sist blir i praktiken ett ja. Story 6.2: frågorna är undantagsvyns poster
//     för uppdraget (`varden.mandatfragor`), och de avgörs där — delen länkar dit
//     och svarar aldrig själv. Korten står i FR-18:s egen ordning, och alla fyra
//     finns alltid i sidan — ett kort som försvinner när det saknar data lär
//     läsaren att ytan är ofullständig.
//  2. **Ockran är mandatdelens när det finns frågor, aldrig kortens.** `.ai-card`
//     betyder "väntar på en människa" i huset (S8.1). Utan frågor står delen som
//     `.panel` — det är inte längre något som ropar, och färgskiftet säger det
//     innan orden gör det.
//  3. **Aldrig en naken nolla (FR-22).** Varje kort som saknar sin innehållsdel
//     skriver vad tomheten BETYDER och en väg vidare. En tyst nolla ser ut som
//     ett sant svar (lärdom 7 i STATUS.md), och det är exakt den lögnen som gör
//     att man slutar lita på en yta utan att någonsin klaga.
//  4. **Färskhet per källa, aldrig en sidstämpel (FR-35).** `.farskhet`-raden
//     står sist i varje kort och daterar just det kortets tal. Tröskeln är
//     SVEPT — den bär svepets lästidpunkt, inte sidans — och har svepet aldrig
//     kört säger raden det, i stället för att låta ett tomt larm se ut som lugn.
//  5. **`.subnav`, inte en andra huvudmeny.** Modulens undersidor låg redan i
//     husets knappband; undermenyn står på VARJE uppdragssida — fyrkantig form,
//     "en nivå ner", `aria-current` på exakt en post. Menyn i `.nav__quick` ägs
//     av S10.7 och rörs inte. (S10.8 rättade S10.7: menyn fanns bara på fyra
//     sidor — Läget, Leveranserna, Pengarna och Rapporterna. Projektsidan
//     (ingången från Projekt-listan), Avtal, Bedömning, Signaler, Planen och
//     Kontraktet stod som poster i en meny de själva saknade, alltså som
//     återvändsgränder. På telefon, där `.nav__quick` är dold, fanns då ingen
//     väg vidare alls. Alla tio poster bär nu menyn.)
//  6. **Vyn räknar ingenting.** Allt kommer ur `lasUppdragslage`, alltså ur
//     samma svar som MCP och REST läser (FR-23). Kan sidan visa något åtgärden
//     inte svarar har en av dem fel — och då vet ingen vilken.
// ---------------------------------------------------------------------------

/** Uppdragets undersidor. En post = en fråga; ordningen är frågornas ordning. */
const UPPDRAGSSIDOR: readonly (readonly [string, string])[] = [
  // S10.8: uppdraget SJÄLVT först, med tom slug — det är sidan man kommer från
  // (Projekt-listan länkar hit) och den man vill tillbaka till. Utan posten
  // pekade menyn bara framåt: nio vägar in i modulen och ingen väg hem.
  ['', 'Projektet'],
  ['laget', 'Läget'],
  ['avtal', 'Avtal'],
  ['bedomning', 'Bedömning'],
  ['signaler', 'Signaler'],
  ['planen', 'Planen'],
  // S10.3: Leveranserna står mellan Planen och Kontraktet — 1D:s ordning, och
  // läsarens: när landar det, vad är "det", och vad lovade avtalet?
  ['leveranserna', 'Leveranserna'],
  // S10.4: Pengarna står efter Leveranserna och före Kontraktet (1E Del 5) —
  // vad kostar det vi levererar, innan man går tillbaka till vad som avtalades?
  ['pengarna', 'Pengarna'],
  // S10.5: Rapporterna står mellan Pengarna och Kontraktet (1E Del 5:s ruttlista)
  // — vad har vi SAGT om uppdraget, innan man går tillbaka till vad som avtalades?
  ['rapporterna', 'Rapporterna'],
  ['kontraktet', 'Kontraktet'],
  // S10.10: Dokumenten SIST, efter Kontraktet — vad avtalet lovade, och sedan
  // var underlagen ligger. Posten står sist därför att den är den enda som inte
  // svarar på en fråga om uppdragets LÄGE: den svarar på "var är handlingen?".
  ['dokumenten', 'Dokumenten'],
];

/**
 * Undermenyn (designkontraktets menygrammatik). `aria-current="page"` sätts på
 * EXAKT en post — WCAG 2.4.8 gäller per navigation, och två aktuella poster är
 * lika obegripligt som noll.
 */
function subnav(companyId: string, projectId: string, aktuell: string): Raw {
  const bas = `/app/c/${companyId}/projects/${projectId}`;
  return html`<nav class="subnav" aria-label="Uppdragets sidor">
    ${UPPDRAGSSIDOR.map(([slug, etikett]) => html`<a href="${slug === '' ? bas : `${bas}/${slug}`}"${
      slug === aktuell ? raw(' aria-current="page"') : ''
    }>${etikett}</a>`)}
  </nav>`;
}

/**
 * Story 1.11 (NFR-8, B-3): en sida som bär uppdragets `.subnav` är en av
 * uppdragsytans sidor och markerar menyn med `page`. Villkoret är undermenyns
 * eget — en sida utan undermeny är Projekt-produktens och renderas som förut.
 */
const uppdragsmarkering = (medUndermeny: boolean): { markering?: 'page' } =>
  (medUndermeny ? { markering: 'page' } : {});

/**
 * Story 6.5 (NFR-8): markeringen och träffytan följer samma val. En sida som
 * markerar menyn med `page` är en av uppdragsytans sidor, och dess kropp bär
 * kanons regel för 44 px genom `data-traffyta`. Kanon ändras inte, och en sida
 * utan undermeny renderas som förut.
 */
const traffytan = (medUndermeny: boolean, body: Raw): Raw =>
  (medUndermeny ? html`<div data-traffyta>${body}</div>` : body);

/** Ett faktakort. Egen behållare så att `.panel + .panel` inte flyttar rutnätet. */
function faktakort(id: string, rubrik: string, marke: Raw, kropp: Raw, farskhet: Raw): Raw {
  return html`<div><section class="panel" aria-labelledby="${id}">
    <div class="panel__head"><h2 id="${id}">${rubrik}</h2>${marke}</div>
    <div class="panel__body">${kropp}${farskhet}</div>
  </section></div>`;
}

/** Avtalets namn som mellanrubrik — bara när uppdraget faktiskt har flera. */
const avtalsrubrik = (namn: string, flera: boolean): Raw =>
  flera ? html`<h3 style="margin:12px 16px 2px">${namn}</h3>` : html``;

// --- De fyra faktakorten ----------------------------------------------------

/**
 * Ett tröskellarm i klartext (S6.2). Talen är AVVIKELSEN och TRÖSKELN i sin
 * egen enhet — aldrig en kvot och aldrig en färdigställandegrad (NFR-11): det
 * som gör ett larm läsbart är att man kan pröva jämförelsen för hand. När
 * tröskeln är absolutgolvet bär den golvets märkning (Story 5.3, kriterium 7).
 */
function larmtext(larm: Larm, trosklar: Trosklar | undefined): Raw {
  const grund = 'grund' in larm && larm.grund === 'prognos' ? html` <span class="muted">(prognos)</span>` : html``;
  if (larm.ram === 'timmar') {
    return html`<span class="code">${larm.kod}</span> ${hhmm(larm.avvikelse_minuter)} över tröskeln ${
      hhmm(larm.troskel_minuter)}${golvmarkering(larm, trosklar)}${grund}`;
  }
  if (larm.ram === 'kronor') {
    return html`<span class="code">${larm.kod}</span> ${kronor(larm.avvikelse_ore)} över tröskeln ${
      kronor(larm.troskel_ore)}${golvmarkering(larm, trosklar)}${grund}`;
  }
  // Ett äldre cachevärde saknar `precision` fram till nästa svep: då visas datumet som det står.
  return html`<span class="code">${larm.kod}</span> ${String(larm.forsening_dagar)} dagar efter ${
    visaDatum(larm.slutdatum, larm.precision ?? null)}${
    larm.arvt_fran === null ? '' : html` <span class="muted">(ärvt intervall från ${larm.arvt_fran})</span>`}`;
}

function kortForbrukning(companyId: string, l: Uppdragslage, idag: string): Raw {
  const flera = l.avtal.length > 1;
  const bas = `/app/c/${companyId}/projects/${l.uppdrag.project_id}`;
  const kropp = html`${l.avtal.map((a) => {
    const f = a.forbrukning;
    const tomt = f.tak_minuter === null && f.tak_ore === null && f.minuter === 0 && f.belopp_ore === 0;
    return html`${avtalsrubrik(a.contract_name, flera)}
      ${tomt
        ? saknasIUnderlaget('ram_saknas', {
          mening: 'Avtalet har varken ett läst tak eller registrerad tid.',
          forklaring: 'Utan ram finns ingenting att mäta mot — och ett tak som inte är inskrivet kan aldrig varna.',
          vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Läs kontraktet' },
        }, 'kort')
        : html`<div class="kpi-grid" style="padding:10px 16px 2px">
            ${kpiCell('Timmar', html`${hhmm(f.minuter)} av ${
              f.tak_minuter === null ? html`<span class="muted">${TAK_INTE_LAST}</span>` : html`${hhmm(f.tak_minuter)}`}`)}
            ${kpiCell('Kronor', html`${kronor(f.belopp_ore)} av ${
              f.tak_ore === null ? html`<span class="muted">${TAK_INTE_LAST}</span>` : kronor(f.tak_ore)}`)}
          </div>
          ${/* Två tal, aldrig en kvot (1D §4.1 och NFR-11): en procentsats döljer
                vilket av talen som rörde sig. */ ''}
          ${/* Samma takstatus-chip som kontraktsytan: ett oläst tak varnar
                aldrig och spärrar aldrig, och det ska stå — inte gissas. */ ''}
          <p class="muted" style="margin:6px 16px 2px;font-size:12.5px">Taket: ${takstatusChipYta(f.tak_status)}
            ${f.tidposter > 0
              ? html` Underlaget: ${String(f.tidposter)} tidposter, ${hhmm(f.registrerade_minuter)} registrerat.`
              : html` Ingen tid är registrerad på uppdraget ännu.`}</p>`}
      ${a.troskellarm === null
        ? ''
        : (a.troskellarm.larm.length === 0
          ? html`<p class="muted" style="margin:6px 16px 2px;font-size:12.5px">${chip('Ingen tröskel passerad', 'ok', '✓')}</p>`
          : html`<p class="muted" style="margin:6px 16px 0;font-size:12.5px">${
              chip(a.troskellarm.larm.length === 1 ? '1 tröskel passerad' : `${String(a.troskellarm.larm.length)} trösklar passerade`, 'warn', '!')}</p>
            <ul style="margin:4px 16px 4px;padding-left:20px;font-size:12.5px">
              ${a.troskellarm.larm.map((larm) => html`<li>${larmtext(larm, a.troskellarm?.trosklar)}</li>`)}
            </ul>`)}
      ${/* Story 5.4: prognosens plats per avtal, också i tomläget. Källa och tid
            står i platsens mening, så kortets färskhetsrad är oförändrad. */ ''}
      <div style="padding:0 16px 2px">${prognosplatsHtml(a.prognos, { bas, contractId: a.contract_id, idag })}</div>`;
  })}`;
  return faktakort('kort-ram', 'Förbrukning mot ram',
    chip(l.avtal.length === 1 ? '1 avtal' : `${String(l.avtal.length)} avtal`, 'muted'),
    kropp,
    // Story 6.1: tröskeln bär varje avtals egen cacherad, aldrig den
    // sammanslagna färskheten — ett gammalt avtals tröskel får aldrig ett
    // nyare avtals lästid, och ett oläst värde sägs aldrig läst.
    farskhetsrad([
      direktFarskhet(l.farskhet.forbrukning, idag),
      ...l.avtal.map((a, i) => troskelnsFarskhet(l.varden.avtal[i]!.troskel, idag, flera ? a.contract_name : null)),
    ]));
}

/** Story 4.3, FR-45: läsning i avtalets ordning, ingen prioritering eller formulär. */
function nastaLeveransblock(bas: string, contractId: string, n: Nastaleverans, klausul?: Klausulvag): Raw {
  if (n.lage === 'ingen') {
    if (n.orsak === 'tomt_register') return html``;
    // Story 6.3: formen `kort` bär marginalen, så omslaget har ingen egen stil här.
    return html`<div data-nasta-leverans="${contractId}">${verifieratTomt('nasta_allt_overlamnat', {
      mening: n.text, vag: { mal: 'sida', bas, sida: 'leveranserna', text: 'Öppna Leveranserna' },
    }, 'kort')}</div>`;
  }
  return html`<div data-nasta-leverans="${contractId}" style="margin:8px 16px 4px;font-size:13px">
    <p style="margin:0;font-weight:550">${NASTA_TEXT.rubrik}</p>
    <p style="margin:4px 0 0"><span class="code">${n.kod}</span> ${n.namn.text} ${statusChip(n.status)} <span class="muted">${NASTA_TEXT.kallor.registret}</span></p>
    <p style="margin:4px 0 0">Avtalat slut: ${n.datum.text} <span class="muted">${NASTA_TEXT.kallor.baselinen}</span></p>
    <p style="margin:4px 0 0">Acceptanskriterium: ${n.acceptanskriterium.text} <span class="muted">${NASTA_TEXT.kallor.registret}</span></p>
    <p style="margin:4px 0 0">Klausul: ${klausul?.klausul ? klausullank(klausul) : html`<span class="muted">${LUCKTEXT.klausul.vad}</span>`} <span class="muted">${NASTA_TEXT.kallor.kontraktet}</span></p>
    <p style="margin:4px 0 0">Mottagare: ${n.mottagare.text} <span class="muted">${n.mottagare.markning}</span></p>
    <p style="margin:4px 0 0">Revision: ${n.revision.text} <span class="muted">${NASTA_TEXT.kallor.registret}</span></p>
    <p class="muted" style="margin:6px 0 0;font-size:12.5px">${n.ordning} <a href="${bas}/leveranserna">Öppna Leveranserna</a>.</p>
  </div>`;
}

function kortLeverabler(companyId: string, l: Uppdragslage, idag: string): Raw {
  const flera = l.avtal.length > 1;
  const bas = `/app/c/${companyId}/projects/${l.uppdrag.project_id}`;
  const totalt = l.avtal.reduce((n, a) => n + a.leverabler_totalt, 0);
  // Story 6.3: orsaken till ett tomt register kommer ur läsvägen, samma värde
  // som MCP ser — aldrig ur vyn, och aldrig en väg till sidan Avtal.
  const kropp = html`${l.avtal.map((a, i) => {
    const tomhet = l.varden.avtal[i]!.registertomhet.varde;
    return html`${avtalsrubrik(a.contract_name, flera)}
    ${tomhet !== null
      ? registretsTomlage(tomhet, { bas, bolag: companyId }, 'kort')
      : html`<div style="display:flex;flex-wrap:wrap;gap:6px 14px;padding:10px 16px 4px;font-size:13px">
          ${/* Uppräknade tillstånd, aldrig en procentsats (NFR-11): "70 % klart"
                döljer vilka som står stilla. */ ''}
          ${a.leverabler.map((r) => html`<span style="display:inline-flex;align-items:baseline;gap:6px">${
            statusChip(r.lage)}<strong>${String(r.antal)}</strong></span>`)}
        </div>${a.nasta_leverans.varde === null ? '' : nastaLeveransblock(bas, a.contract_id, a.nasta_leverans.varde,
          a.klausuler.find((k) => a.nasta_leverans.varde?.lage === 'nasta' && k.kod === a.nasta_leverans.varde.kod))}`}`;
  })}`;
  return faktakort('kort-leverabler', 'Leverabler per läge',
    totalt === 0 ? chip('Inget register', 'warn', '!') : chip(`${String(totalt)} leverabler`, 'muted'),
    kropp, farskhetsrad([direktFarskhet(l.farskhet.leverabler, idag),
      `nästa leverans ${direktFarskhet(l.farskhet.nasta_leverans, idag)}`]));
}

/**
 * Story 1.10: begäran om ny bedömning, per avtal i kortet. Formuläret visas
 * bara där en begäran kan skrivas — ett aktivt uppdrag utan öppen begäran —
 * eftersom en knapp som bara kan ge 409 inte visas. En öppen begäran sägs rakt
 * ut, också på ett stängt uppdrag, där den aldrig besvarades.
 */
function begaranIKort(bas: string, a: Uppdragslage['avtal'][number], aktivt: boolean): Raw {
  const o = a.oppen_begaran;
  if (o !== null) {
    const datum = o.begard_nar.slice(0, 10);
    return aktivt
      ? html`<p class="muted" style="margin:4px 16px 4px;font-size:12.5px">Ny bedömning begärd ${datum} av ${o.begard_av_namn}.
          Begäran står som en fråga till dig tills en bedömning är satt. <a href="${bas}/bedomning">Sätt bedömningen</a>.</p>`
      : html`<p class="muted" style="margin:4px 16px 4px;font-size:12.5px">Ny bedömning begärd ${datum} av ${o.begard_av_namn}.
          Uppdraget är avslutat, så begäran kan inte längre besvaras.</p>`;
  }
  if (!aktivt) return html``;
  // Husets fält och en sekundär knapp: kortets uppgift är att visa läget.
  // Begäran är en handling bredvid det, inte kortets huvudhandling.
  return html`<form method="post" action="${bas}/laget" style="margin:6px 16px 10px">
    <input type="hidden" name="handling" value="begar_bedomning">
    <input type="hidden" name="contract_id" value="${a.contract_id}">
    <label class="field" style="margin:0"><span>Varför (valfritt)</span>
      <input name="kommentar" maxlength="2000" placeholder="T.ex. kunden flyttade L3 två veckor."></label>
    <div class="actions" style="margin-top:8px">
      <button class="btn btn--ghost btn--sm" type="submit">Begär ny bedömning</button></div>
  </form>`;
}

function kortBedomning(companyId: string, l: Uppdragslage, idag: string): Raw {
  const flera = l.avtal.length > 1;
  const bas = `/app/c/${companyId}/projects/${l.uppdrag.project_id}`;
  const aktivt = l.uppdrag.status === 'active';
  // Story 6.2: en regel per avtal avgör om den senaste bedömningen gäller rytmens
  // innevarande period. Ett äldre läge ärvs aldrig tyst (FR-17); det nämns bara
  // som en tidigare period, och läget står på Rapporterna.
  const perioder = l.avtal.map((a) => periodensBedomning(a.bedomning, a.rytm));
  const nagon = perioder.some((p) => p.lage === 'satt');
  const kropp = html`${l.avtal.map((a, i) => {
    const b = a.bedomning;
    const p = perioder[i]!;
    return html`${avtalsrubrik(a.contract_name, flera)}
      ${b === null || p.lage === 'ingen'
        ? html`<p class="tomt" data-falt="ingen-bedomning" style="margin:10px 16px 4px;padding:.6rem .8rem;font-size:13px"><b>${
            p.lage === 'ingen' && p.period !== null
              ? `${INGEN_BEDOMNING_SATT} för perioden ${p.period.start} – ${p.period.slut}.` : `${INGEN_BEDOMNING_SATT}.`}</b>${
            p.lage === 'ingen' && p.tidigare !== null
              ? html`Den senaste bedömningen gällde ${p.tidigare.start} – ${p.tidigare.slut} och står på
                  <a href="${bas}/rapporterna">Rapporterna</a>. Ett läge förs aldrig vidare av sig självt.`
              : 'Läget är okänt, inte bra — en bedömning sätts alltid av en människa.'}
            <a href="${bas}/bedomning">Bedömning</a> är platsen där den sätts.</p>`
        : html`<p style="margin:10px 16px 2px">${bedomningsmarke(b.lage)}
            <span class="code" style="margin-left:6px">${b.period_start} – ${b.period_slut}</span>
            ${/* Raden bär `satt_av` och namnet sedan 0082; äldre rader saknar
                  namnet och säger då bara att en människa satte den. */ ''}
            <span class="muted" style="margin-left:6px;font-size:12.5px">satt ${b.created_at.slice(0, 10)} ${
              b.satt_av_namn !== null ? `av ${b.satt_av_namn}` : b.satt_av_manniska ? 'av en människa' : 'utan människa'}</span></p>
          <p class="muted" style="margin:4px 16px 4px;font-size:13px">${
            b.forsta_meningen ?? html`<em>Ingen kommentar skrevs till bedömningen.</em>`}</p>`}
      ${begaranIKort(bas, a, aktivt)}`;
  })}`;
  return faktakort('kort-bedomning', 'Senaste bedömning',
    // Aldrig grön default: en saknad bedömning är ett öppet läge, inte ett bra.
    // «Satt» är inget läge: det säger att kortet har en bedömning för perioden,
    // och läget står i kroppen.
    nagon ? chip('Satt', 'muted', '✓') : bedomningsmarke(null),
    kropp, farskhetsrad([direktFarskhet(l.farskhet.bedomning, idag)]));
}

/**
 * Story 7.1: eskaleringens väg för en öppen signal på Läget. Med utkast står
 * länken till Davids e-post, eskalerad utan utkast säger varför inget finns, och
 * annars, på ett aktivt uppdrag, en knapp utan textfält: eskaleringen kräver
 * ingen motivering (FR-7). Formuläret postar till Läget, som begäran om ny
 * bedömning, så ingen ny rutt behövs.
 */
function lagetsEskalering(companyId: string, l: Uppdragslage, s: Signalrad): Raw | '' {
  if (s.eskalering) {
    return html` ${chip('Eskalerad', 'neg', '↑')}
      <a href="${mailtoLank(s.eskalering)}" target="_blank" rel="noopener">Öppna eskaleringsutkastet i din e-post</a>`;
  }
  if (s.eskalerad_nar) {
    return html` ${chip('Eskalerad', 'neg', '↑')}
      <span class="muted" style="font-size:12.5px">eskalerad före eskaleringsutkasten, inget utkast finns</span>`;
  }
  if (l.uppdrag.status !== 'active') return '';
  return html`<form method="post" action="/app/c/${companyId}/projects/${l.uppdrag.project_id}/laget" style="margin:4px 0 0">
      <input type="hidden" name="handling" value="eskalera">
      <input type="hidden" name="signal_id" value="${s.id}">
      <button class="btn btn--ghost btn--sm" type="submit" aria-label="Eskalera ”${s.fras}” till styrgruppen">Eskalera till styrgruppen</button>
    </form>`;
}

function kortSignaler(companyId: string, l: Uppdragslage, idag: string): Raw {
  const flera = l.avtal.length > 1;
  const bas = `/app/c/${companyId}/projects/${l.uppdrag.project_id}`;
  const oppna = l.avtal.reduce((n, a) => n + a.oppna_signaler.length, 0);
  // Story 7.1 (FR-7, Davids svar 2026-09-03): veckans signaler samlas till
  // torsdagsmötet. Ordet ”avgjorda” står först efter listan.
  const veckorna = (a: Uppdragslage['avtal'][number]): Raw => {
    const v = signalveckor(a.oppna_signaler, idag);
    return html`<p class="muted" style="margin:10px 16px 2px;font-size:12.5px">Tas upp på torsdagsmötet
        <time datetime="${v.nasta_tillfalle}">${dagrubrik(v.nasta_tillfalle)}</time>.
        Du kan också eskalera en signal direkt till styrgruppen, utan motivering. Eskaleringen förbereder ett utkast
        som du läser och skickar själv.</p>
      ${v.veckor.map((vecka) => html`<p style="margin:12px 16px 0;font-size:12.5px;font-weight:550">Vecka ${
        String(vecka.vecka)} · tända ${vecka.mandag}–${vecka.sondag}</p>
        <ul style="margin:4px 16px 2px;padding-left:20px;font-size:13px">
          ${vecka.signaler.map((s) => html`<li style="margin-bottom:6px">”${s.fras}”
            ${s.klausul ? html`<span class="code">${s.klausul}</span>` : ''}${lagetsEskalering(companyId, l, s)}</li>`)}
        </ul>`)}`;
  };
  const kropp = html`${l.avtal.map((a) => html`${avtalsrubrik(a.contract_name, flera)}
    ${a.oppna_signaler.length === 0 && a.avgjorda_signaler === 0
      ? verifieratTomt('laget_signaler_inga', {
        mening: 'Ingen scopesignal har tänts.',
        forklaring: 'Fraserna att lyssna efter står i kontraktet, och en signal tänds av en människa som hört en '
          + 'av dem — aldrig av en maskin.',
        vag: { mal: 'sida', bas, sida: 'signaler', text: 'Öppna signalerna' },
      }, 'kort')
      : html`${a.oppna_signaler.length === 0
          ? verifieratTomt('laget_signaler_inga_oppna', {
            mening: 'Inga öppna signaler.',
            forklaring: `${String(a.avgjorda_signaler)} avgjorda står i historiken.`,
            vag: { mal: 'sida', bas, sida: 'signaler', text: 'Öppna signalerna' },
          }, 'kort')
          : html`${/* Öppna först — en obesvarad signal är ett ärende, en avgjord är
                    historik, och en lista som blandar dem lär läsaren att inte titta. */ ''}
            ${veckorna(a)}
            ${a.avgjorda_signaler === 0
              ? ''
              : html`<p class="muted" style="margin:2px 16px 2px;font-size:12.5px">Därtill ${
                  String(a.avgjorda_signaler)} avgjorda i historiken.</p>`}`}`}`)}`;
  return faktakort('kort-signaler', 'Tända scopesignaler',
    oppna === 0 ? chip('Inga öppna', 'ok', '✓') : chip(`${String(oppna)} öppna`, 'warn', '!'),
    kropp, farskhetsrad([direktFarskhet(l.farskhet.signaler, idag)]));
}

// --- Panelen Övrigt: anteckningsloggen (överlämning #268) -------------------
//
// Småuppdragen (ILT) sägs i förbifarten, görs samma dag och lever sedan i mejl
// och i huvudet. Panelen är den plats raden får i stället — en rad i taget, i
// Davids egna ord, med en bock för det som gäller arbete UTANFÖR avtalet.
//
// Sex beslut styr panelen:
//
//  1. **Full bredd under de fem korten, inte ett sjätte kort.** Korten svarar på
//     var sin mätbar fråga i en 298px-kolumn; en logg är löpande text och läses
//     inte i en smal spalt. Panelen ligger därför under rutnätet, i husets
//     `.panel`, och stjäl ingen plats från FR-18:s fem delar.
//  2. **`.log`, inte en ny komponent.** Husets kronologikomponent bär redan
//     revisionsloggen, notiserna, CRM-anteckningarna och Rapporterna: datumet i
//     mono-axeln till vänster, innehållet till höger. Noll ny CSS, och en läsare
//     som sett en logg i huset känner igen den här.
//  3. **Räkningen står i panelhuvudet, i ord.** "2 rader gäller arbete utanför
//     avtalet" — inte en naken siffra och inte en procentsats. Är ingen rad
//     bockad sägs DET; ett tomt chip hade sett ut som ett svar ingen gett.
//     Någon "behandlad"-status finns inte och ska inte finnas: loggen är
//     append-only och ingenting i den drivs vidare automatiskt.
//  4. **Markeringen bär färg, form OCH ord** (samma regel som statuschippen):
//     `.chip--info` med glyf och etiketten *Utanför avtalet*. En rad som bara
//     färgkodats är obrukbar i svartvitt och för den som inte skiljer färgerna.
//  5. **Fälten före knappen.** Det som inte går att ångra ska stå framför handen
//     som gör det: texten, bocken och meningen om att raden inte går att ändra
//     står alla ovanför *Lägg till*.
//  6. **JS-fri, som resten av vyn.** Formuläret postar till Lägets egen adress
//     och landar tillbaka där med raden synlig; felet — en tom rad — kommer
//     tillbaka som `?fel=` i `felNotis`, aldrig som en tyst omladdning.

/** Markeringen på en flaggad rad. Färg, form och ord — alltid alla tre. */
const utanforChip = (): Raw => chip('Utanför avtalet', 'info', '↗');

/** Panelhuvudets räkning: flaggade rader TOTALT, i ord (överlämningens exempel). */
function utanforRakning(antal: number): Raw {
  if (antal === 0) return chip('Ingen rad gäller arbete utanför avtalet', 'muted', '○');
  return chip(
    antal === 1 ? '1 rad gäller arbete utanför avtalet' : `${String(antal)} rader gäller arbete utanför avtalet`,
    'info', '↗',
  );
}

/**
 * En anteckning som en post: när den skrevs, av vem, om den gäller utanför
 * avtalet — och därunder orden själva, som huvudtext.
 *
 * `white-space:pre-wrap` är inte kosmetik: raden ÄR människans egna ord, och
 * radbrytningarna hon skrev är en del av dem.
 */
function anteckningspost(r: Anteckningsrad, avtalsnamn: string | undefined, flera: boolean): Raw {
  return html`<div class="log-row" style="align-items:start">
    <div class="log-when">${r.created_at.replace('T', ' ').slice(0, 16)}</div>
    <div>
      <div class="log-what">${r.utanfor_avtal ? utanforChip() : ''}
        <span class="muted" style="font-size:12.5px">${r.skriven_av_namn}</span>
        ${flera && avtalsnamn ? html`<span class="muted" style="font-size:12.5px">${avtalsnamn}</span>` : ''}</div>
      <p style="margin:6px 0 0;font-size:14px;white-space:pre-wrap">${r.text}</p>
    </div>
  </div>`;
}

/** Formuläret: avtal (bara när uppdraget har flera), texten, bocken, knappen. */
function anteckningsformular(companyId: string, l: Uppdragslage): Raw {
  const flera = l.avtal.length > 1;
  return html`<form method="post" action="/app/c/${companyId}/projects/${l.uppdrag.project_id}/laget"
      style="margin:0;border-top:1px solid var(--line)">
    ${flera
      ? html`<div style="padding:12px 16px 0">
          <label class="field" style="margin:0;max-width:320px"><span>Avtal</span>
            <select name="contract_id" required>
              ${l.avtal.map((a) => html`<option value="${a.contract_id}">${a.contract_name}</option>`)}
            </select></label></div>`
      : html`<input type="hidden" name="contract_id" value="${l.avtal[0]!.contract_id}">`}
    <div style="padding:12px 16px 0">
      <label class="field" style="margin:0"><span>Anteckning
          <span class="muted" style="font-weight:400">· dina egna ord, en rad i taget</span></span>
        <textarea name="text" id="anteckning-text" rows="3" maxlength="2000" required
          placeholder="T.ex. Rättade ILT:s momskod på tre fakturor efter samtal med Karin, ca 40 min."></textarea></label>
    </div>
    ${/* Hela raden är träffyta, inte bara den lilla rutan — samma grepp som
          bedömningens lägesval och signalens eskaleringsbock. */ ''}
    <label style="display:flex;gap:9px;align-items:flex-start;margin:11px 16px 0;font-size:13.5px">
      <input type="checkbox" name="utanfor_avtal" value="ja" style="width:auto;margin-top:2px">
      <span>Gäller arbete utanför avtalet
        <span class="muted" style="display:block;font-size:12.5px;margin-top:3px">Markeringen följer raden och räknas
          i panelhuvudet. När Hermes formulerat ett förslag blir raden en fråga till dig i undantagsvyn, med beräkningen
          färdig. Den blir aldrig ett tillägg utan ditt ja.</span></span>
    </label>
    ${/* Före knappen, aldrig efter: det som inte går att ångra ska stå framför
          handen som ska göra det. */ ''}
    <p class="muted" style="margin:11px 16px 0;font-size:12px">Raden går inte att ändra eller ta bort efteråt —
      den står kvar som du skrev den. Blev det fel skriver du nästa rad, som rättar.</p>
    <div class="actions" style="padding:12px 16px 14px"><button class="btn btn--primary" type="submit">Lägg till</button></div>
  </form>`;
}

function ovrigtpanelen(companyId: string, l: Uppdragslage, lasta: Lasvarde<readonly Anteckningsrad[]>, idag: string): Raw {
  const flera = l.avtal.length > 1;
  const avtalsnamn = new Map(l.avtal.map((a): [string, string] => [a.contract_id, a.contract_name]));
  const rader = lasta.varde ?? [];
  const utanfor = rader.reduce((n, r) => n + (r.utanfor_avtal ? 1 : 0), 0);
  // Story 8.3: på ett avslutat uppdrag kan knappen «Lägg till» bara ge 409, och
  // ingen knapp visas som bara kan ge 409 (project-context rad 75). Samma
  // villkor som eskaleringsknappen på den här sidan; raderna står kvar.
  const oppet = l.uppdrag.status === 'active';
  return html`<section class="panel" aria-labelledby="kort-ovrigt" style="margin-top:16px">
    <div class="panel__head"><h2 id="kort-ovrigt">Övrigt</h2>${utanforRakning(utanfor)}</div>
    <div class="panel__body" style="padding:0">
      <p class="muted" style="margin:0;padding:12px 16px 4px;font-size:13px">En rad i taget om det som görs vid sidan
        av: ett samtal, ett småuppdrag, en fråga som var besvarad på tio minuter. Raderna går bara att lägga till —
        databasen ger varken ändra eller ta bort på dem — och de står här som underlag den dag ett tillägg ska skrivas.</p>
      ${rader.length === 0
        // Story 6.3: vägen är fältet nedan — ankaret skapar ingenting, och texten ber inte om en rad.
        // På ett stängt uppdrag finns inget fält, och vägen pekar på beskedet i dess ställe.
        ? verifieratTomt('ovrigt_inga', {
          mening: 'Ingen anteckning är skriven ännu.',
          forklaring: oppet
            ? 'Det som sägs i förbifarten — ”kan ni titta på det här också?” — hamnar annars i mejlen och i '
              + 'huvudet; den första raden du skriver är uppdragets första spår av det.'
            : 'Uppdraget avslutades utan att någon rad skrevs.',
          vag: oppet
            ? { mal: 'ankare', id: 'anteckning-text', text: 'Fältet nedan' }
            : { mal: 'ankare', id: 'anteckningar-stangda', text: 'Raden nedan' },
        }, 'kort')
        : html`<div class="log" style="border:0;border-radius:0;box-shadow:none;border-top:1px solid var(--line)">
            ${rader.map((r) => anteckningspost(r, avtalsnamn.get(r.contract_id), flera))}
          </div>`}
      ${oppet
        ? anteckningsformular(companyId, l)
        : html`<p class="muted" id="anteckningar-stangda" style="margin:0;padding:12px 16px 14px;border-top:1px solid var(--line);font-size:13px">${ANTECKNINGSLOGGEN_STANGD}</p>`}
      ${lasvardesFarskhet(lasta, 'anteckningarna', idag)}
    </div>
  </section>`;
}

/**
 * Story 1.16 (B-5, FR-42): nej-utkastet som David själv läser och skickar.
 * Skickhandlingen är en mailto-länk till hans egen e-postklient; inget skickas
 * härifrån, och blocket säger aldrig att något är skickat.
 */
function utkastblock(u: Nejutkast, markor: string): Raw {
  return html`<div data-utkast data-traffyta style="margin:10px 0 0;padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius-sm)">
    <p style="margin:0;font-size:13px;font-weight:550">Svarsutkast till kunden</p>
    <p style="margin:6px 0 0;font-size:14px;overflow-wrap:anywhere">Till: ${u.mottagare ?? 'saknas — kundkortet har ingen giltig e-postadress, så du fyller i mottagaren i din e-post'}</p>
    <p style="margin:4px 0 0;font-size:14px;overflow-wrap:anywhere">Ämne: ${u.amne}</p>
    <p style="margin:6px 0 0;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere">${u.text}</p>
    <p class="muted" style="margin:6px 0 0;font-size:12.5px">Referensen ${markor} i ämnet är det som gör att utskicket känns igen. Låt den stå kvar.</p>
    <p style="margin:8px 0 0"><a class="btn btn--ghost btn--sm" href="${mailtoLank(u)}" target="_blank" rel="noopener">Öppna utkastet i din e-post</a></p>
    <p class="muted" style="margin:6px 0 0;font-size:12.5px">Du läser och skickar själv från din e-post. Inget går till kunden förrän du gör det.</p>
  </div>`;
}

/**
 * Story 7.1 (FR-42, B-5): eskaleringens utkast till styrgruppen, i samma form
 * som nej-utkastet. Skickhandlingen är en mailto-länk till Davids egen
 * e-postklient; inget skickas härifrån, och blocket säger aldrig att något är
 * skickat. Den här reserven står kvar när Hermes lagt utkastet i utkastmappen.
 */
function eskaleringsblock(e: Eskaleringsutkastrad): Raw {
  return html`<div data-eskaleringsutkast data-traffyta style="margin:10px 0 0;padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius-sm)">
    <p style="margin:0;font-size:13px;font-weight:550">Eskaleringsutkast till styrgruppen</p>
    <p style="margin:6px 0 0;font-size:14px;overflow-wrap:anywhere">Till: ${e.mottagare ?? 'saknas — kontraktets eskalering har ingen giltig e-postadress, så du fyller i mottagaren i din e-post'}</p>
    <p style="margin:4px 0 0;font-size:14px;overflow-wrap:anywhere">Ämne: ${e.amne}</p>
    <p style="margin:6px 0 0;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere">${e.text}</p>
    <p class="muted" style="margin:6px 0 0;font-size:12.5px">Referensen ${e.markor} i ämnet är det som gör att utskicket känns igen. Låt den stå kvar.</p>
    <p style="margin:8px 0 0"><a class="btn btn--ghost btn--sm" href="${mailtoLank(e)}" target="_blank" rel="noopener">Öppna utkastet i din e-post</a></p>
    <p class="muted" style="margin:6px 0 0;font-size:12.5px">Du läser och skickar själv från din e-post. Inget skickas härifrån.</p>
  </div>`;
}

/** Samma logg som Övrigt: beslutets spår är läsning, med panelens egen färskhet. */
function beslutspanelen(companyId: string, l: Uppdragslage, idag: string): Raw {
  const etiketter: Record<string, string> = {
    anteckning: 'Övrigt-raden', kvitto: 'Kvittot', scopesignal: 'Scopesignalen',
    baselineforslag: 'Kontraktets baselineförslag', avslut: 'Avslutsförslaget', koforslag: 'Förslaget i kön',
  };
  const { registrerade, mottagna } = l.beslut;
  return html`<section class="panel" id="beslut" aria-labelledby="kort-beslut" style="margin-top:16px">
    <div class="panel__head"><h2 id="kort-beslut">Beslut och utkast</h2></div>
    <div class="panel__body" style="padding:0">
      ${registrerade.length === 0 && mottagna.length === 0
        // Story 6.3 (FR-40): mandatfrågorna avgörs i undantagsvyn, aldrig via Att göra.
        ? verifieratTomt('beslut_inga', {
          mening: 'Inga beslut är registrerade i uppdraget.',
          forklaring: 'Frågorna som kräver ditt mandat står överst på Läget och avgörs i undantagsvyn.',
          vag: { mal: 'undantagsvyn', bolag: companyId, text: 'Undantagsvyn' },
        }, 'kort')
        : html`<div class="log" style="border:0;border-radius:0;box-shadow:none">
          ${mottagna.map((b) => html`<div class="log-row" id="beslut-${b.approval_id}" style="align-items:start">
            <div class="log-when">${b.beslutad_nar.replace('T', ' ').slice(0, 16)}</div>
            <div><div class="log-what">${chip('Mottaget', 'info', '…')} ${getAction(b.atgard)?.title ?? b.atgard}</div>
              <p style="margin:6px 0 0;font-size:14px">${b.utfall === 'ja'
                ? 'Ditt ja är mottaget och utförs utan att du behöver svara igen.'
                : 'Ditt nej är mottaget och utförs utan att du behöver svara igen.'}</p></div>
          </div>`)}
          ${registrerade.map((b) => html`<div class="log-row" id="beslut-${b.approval_id}" style="align-items:start">
            <div class="log-when">${b.beslutad_nar.replace('T', ' ').slice(0, 16)}</div>
            <div><div class="log-what">${b.utfall === 'ja' ? chip('Ja', 'ok', '✓') : chip('Nej', 'muted', '✕')}
              ${getAction(b.atgard)?.title ?? b.atgard} <span class="muted" style="font-size:12.5px">${b.beslutad_av_namn}</span></div>
              <p style="margin:6px 0 0;font-size:14px;white-space:pre-wrap">${typeof b.underlag.forslagstext === 'string' ? b.underlag.forslagstext : 'Förslaget saknas i underlaget'}</p>
              ${b.utfall === 'nej' ? html`<p style="margin:6px 0 0;font-size:14px;white-space:pre-wrap">${b.skal}</p>`
                : html`<p style="margin:6px 0 0;font-size:14px">${beskrivHandling(b.handling)}</p>`}
              <p style="margin:6px 0 0;font-size:12.5px">${etiketter[b.kalla.typ] ?? b.kalla.typ}${b.referenser.map((r) => html` · ${referensvisning(r, idag)}`)}</p>
              ${b.utkast !== null && b.utkast_markor !== null ? utkastblock(b.utkast, b.utkast_markor) : ''}
            </div>
          </div>`)}
        </div>`}
      ${farskhetsrad([direktFarskhet(l.farskhet.beslut, idag)])}
    </div>
  </section>`;
}

function lagessida(
  req: Request, companyId: string, l: Uppdragslage,
  anteckningar: Lasvarde<readonly Anteckningsrad[]>, idag: string,
): Raw {
  const p = l.uppdrag;
  return html`<div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Läget</h1>
      <p class="lede">Uppdrag ${String(p.number)} · ${entityLink(companyId, 'project', p.project_id, p.name)}${
        p.customer_name ? html` · ${entityLink(companyId, 'customer', p.customer_id, p.customer_name)}` : ''}.
        Var står vi — utan att någon behöver fråga.</p></div>
      <div class="actions">${p.status === 'active' ? chip('Aktivt', 'ok') : chip('Stängt', 'muted')}
        <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/uppdrag/lista">← Uppdragen</a></div></div>
    ${subnav(companyId, p.project_id, 'laget')}
    ${felNotis(req)}
    ${/* Story 6.2: FR-18:s femte del, frågorna som kräver Davids mandat, står
          överst och ritas av undantagsvyns fil ur samma läsvärde som MCP läser. */ ''}
    ${mandatdel(companyId, l.varden.mandatfragor, idag)}
    ${/* Fyra kort, alltid alla fyra, i FR-18:s ordning. Rutnätet ligger i en
          inline-stil och inte i en ny klass: överlämningen namnger `.farskhet`
          och `.subnav` som de enda nya, och husets `.panel` bär korten. */ ''}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(298px,1fr));gap:14px;align-items:start">
      ${kortForbrukning(companyId, l, idag)}
      ${kortLeverabler(companyId, l, idag)}
      ${kortBedomning(companyId, l, idag)}
      ${kortSignaler(companyId, l, idag)}
    </div>
    ${ovrigtpanelen(companyId, l, anteckningar, idag)}
    ${beslutspanelen(companyId, l, idag)}
    ${/* Story 2.6: scopelinjen sist, en panel per avtal — samma panel som på
          Kontraktet, med sin egen färskhetsrad. Gränsen läses när en signal
          ska avgöras; den är inget av FR-18:s fem kort. */ ''}
    ${l.avtal.map((a) => scopelinjepanel(companyId, p.project_id, a.contract_id, a.scopelinje, a.scopelinje_lage,
      l.avtal.length > 1 ? a.contract_name : undefined,
      farskhetsrad([direktFarskhet(l.farskhet.scopelinje, idag)])))}
    ${/* Story 2.3: uppföljningen och rytmen sist, en panel per avtal med sin
          egen färskhetsrad. Måtten och rytmen läses ur avtalet; panelen har
          inget formulär, och ankaret sätts på Bedömning. */ ''}
    ${l.avtal.map((a) => uppfoljningspanel(companyId, p.project_id, a.contract_id, a.matt, a.rytm, idag,
      { status: p.status, avtal: l.avtal.map((x) => x.contract_id) },
      l.avtal.length > 1 ? a.contract_name : undefined,
      farskhetsrad([direktFarskhet(l.farskhet.matt, idag)])))}`;
}

viewRouter.get('/c/:companyId/projects/:projectId/laget', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const idag = new Date().toLocaleDateString('sv-SE');
  const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const lage = await lasUppdragslage(client, companyId, { project_id: projectId });
    // Anteckningarna hör till uppdragets avtal, och avtalen slås upp ur
    // uppdragsläget som rutten redan läst — ingen egen avtalsfråga här.
    // Story 6.1: de bär sin källa och lästid till panelens färskhetsrad.
    const anteckningar = last(await listaUppdragsanteckningar(
      client, companyId, lage.avtal.map((a) => a.contract_id),
    ), KALLA_REDOVISNING, new Date().toISOString());
    return { name: company.name, body: lagessida(req, companyId, lage, anteckningar, idag) };
  });
  res.type('html').send(layout({
    title: 'Läget', companyId, companyName: name, active: 'projects', objekt: 'Läget',
    ...uppdragsmarkering(true), body: traffytan(true, body),
  }).value);
}));

/**
 * Story 1.10: en begäran som redan väntade skapades inte igen. Svaret säger det
 * med `befintlig`, och sidan säger det i notisen — annars hade en omladdad sida
 * sett ut som att en ny begäran skrevs (”Inga tysta utfall”).
 */
function begaransAvvikelse(result: ActionResult): string | undefined {
  if (result.status !== 'ok') return undefined;
  const b = result.result as Begaransvar;
  if (!b.befintlig) return undefined;
  return `En begäran om ny bedömning väntar redan sedan ${b.begard_nar.slice(0, 10)}. Ingen ny begäran skapades.`;
}

/**
 * Övrigt: en rad läggs till (överlämning #268).
 *
 * Samma väg som AI:t skulle ha tagit om den fick — den får inte:
 * `skriv_uppdragsanteckning` bär `kravManniska`, och här är actor 'human'
 * (lärdom 5). Tillbaka till Läget utan kvittotext: den nya raden ÄR kvittot.
 */
viewRouter.post('/c/:companyId/projects/:projectId/laget', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const kropp = req.body as Record<string, unknown>;
  const tillbaka = `/app/c/${companyId}/projects/${projectId}/laget`;
  // Story 1.10: begäran om ny bedömning går genom samma rutt, med fältet
  // `handling` — en ny rutt hade krävt en synk av navigationskontraktet.
  // `begar_ny_bedomning` bär `kravManniska`, och här är actor 'human'.
  if (kropp.handling === 'begar_bedomning') {
    const kommentar = typeof kropp.kommentar === 'string' ? kropp.kommentar.trim() : '';
    await runViewAction(req, res, companyId, 'begar_ny_bedomning', {
      contract_id: typeof kropp.contract_id === 'string' ? kropp.contract_id.trim() : '',
      // Ett tomt valfritt fält utelämnas i stället för att skickas som "".
      ...(kommentar ? { kommentar } : {}),
    }, tillbaka, begaransAvvikelse);
    return;
  }
  // Story 7.1: eskaleringen av en tänd signal, utan motivering (FR-7), genom
  // samma rutt. `eskalera_scopesignal` bär `kravManniska`, och här är actor 'human'.
  if (kropp.handling === 'eskalera') {
    await runViewAction(req, res, companyId, 'eskalera_scopesignal', {
      signal_id: typeof kropp.signal_id === 'string' ? kropp.signal_id.trim() : '',
    }, tillbaka);
    return;
  }
  // Story 8.1: avslutsförslaget avgörs där hela registret visas (B-3).
  if (kropp.handling === 'avsluta') {
    await runViewAction(req, res, companyId, 'avsluta_uppdrag', { project_id: projectId },
      `/app/c/${companyId}/projects/${projectId}`, undefined, undefined, undefined, `/app/c/${companyId}/uppdrag`);
    return;
  }
  // Texten skickas OTRIMMAD med flit: en blank ruta ska mötas av tjänstens egna
  // ord ("anteckningen är tom …"), inte av den generella formulärtexten som ett
  // tomt fält hade gett. Tomheten fälls ändå — i tjänsten och i 0073:s CHECK.
  const text = typeof kropp.text === 'string' ? kropp.text : '';
  const contractId = typeof kropp.contract_id === 'string' ? kropp.contract_id.trim() : '';
  await runViewAction(req, res, companyId, 'skriv_uppdragsanteckning', {
    contract_id: contractId,
    text,
    ...(kropp.utanfor_avtal === 'ja' ? { utanfor_avtal: true } : {}),
  }, tillbaka);
}));

// --- Uppdragslistan ---------------------------------------------------------

/** En rad i uppdragslistan: ett uppdrag, dess läge och dess färskhet. */
interface Uppdragslistrad {
  projectId: string;
  namn: string;
  kundId: string | null;
  kund: string | null;
  avtal: number;
  bedomning: Bedomningsrad | null;
  farskhet: Farskhet | null;
}

/**
 * Uppdragen: projekt med minst ett avtal, ur `listContracts`.
 * Ett projekt utan avtal är ett projekt,
 * inte ett uppdrag, och listan hittar aldrig på ett avtal åt det.
 */
async function uppdragslista(client: PoolClient, companyId: string): Promise<Uppdragslistrad[]> {
  const per = new Map<string, { rad: Uppdragslistrad; avtalIds: string[] }>();
  for (const a of await listContracts(client, companyId, {})) {
    const projectId = a.project_id as string;
    const post = per.get(projectId) ?? {
      rad: {
        projectId,
        namn: String(a.project_name ?? ''),
        kundId: (a.customer_id as string | null) ?? null,
        kund: (a.customer_name as string | null) ?? null,
        avtal: 0,
        bedomning: null,
        farskhet: null,
      },
      avtalIds: [],
    };
    post.rad.avtal += 1;
    post.avtalIds.push(a.id as string);
    per.set(projectId, post);
  }
  const rader: Uppdragslistrad[] = [];
  for (const post of per.values()) {
    for (const contractId of post.avtalIds) {
      for (const b of await listaBedomningar(client, companyId, contractId)) {
        // Den senaste satta bedömningen över uppdragets alla avtal. `created_at`
        // och inte perioden: läget är det man SA sist, inte det som gällde sist.
        if (post.rad.bedomning === null || b.created_at > post.rad.bedomning.created_at) post.rad.bedomning = b;
      }
    }
    post.rad.farskhet = await lasSvepfarskhet(client, companyId, post.avtalIds);
    rader.push(post.rad);
  }
  return rader.sort((a, b) => a.namn.localeCompare(b.namn, 'sv'));
}

// --- Undantagsvyn: modulens ingång (Story 1.11) ---------------------------

/**
 * Story 1.11 (FR-21, NFR-8): kortformen för den destination som kontraktet
 * anger som ägare till GET /c/:companyId/uppdrag. Undantagsvyn och listan
 * markerar den i menyn. Före generatorns synk är det projects_list
 * ('projects'), efter den ingångens egen destination ('uppdrag', K-a, K-e).
 * Ingen kortform skrivs in här: menyn och ägarskapet kommer ur kontraktet.
 * Saknas ägaren är kontraktet trasigt, och då faller tjänsten hellre än att
 * visa en meny utan markering (samma skäl som las() i kontrakt.ts).
 */
function ingangen(): string {
  const u = ruttensAgare('GET', '/c/:companyId/uppdrag')?.canonical_url;
  const bas = '/app/c/:companyId/';
  if (u?.kind !== 'company' || !u.template.startsWith(bas)) {
    throw new Error('navigationskontraktet saknar en ägare med bolagsadress till GET /c/:companyId/uppdrag — kör generatorn');
  }
  return u.template.slice(bas.length);
}
const INGANGEN = ingangen();

// Undantagsvyn ur läsvägen, orörd: ingen egen SQL och inget eget filter (B-3).
// Sidan saknar objekt och får `page` också utan valet; valet står här för att
// uppdragsytans sidor sätter det (AC 2).
viewRouter.get('/c/:companyId/uppdrag', pageFor(INGANGEN, 'Uppdrag', async (client, companyId, req) =>
  undantagssida(companyId, await lasUndantag(client, companyId), {
    notis: felNotis(req), idag: new Date().toLocaleDateString('sv-SE') }), { markering: 'page' }));

/** Det en gren i undantagsvyns POST får: begäran, svaret, vem, bolaget, formuläret och vägen tillbaka. */
interface Undantagssvar {
  req: Request;
  res: import('express').Response;
  userId: string;
  companyId: string;
  kropp: Record<string, unknown>;
  tillbaka: string;
}

/** `?fel=<text>` på undantagsvyn. */
const undantagsfel = (tillbaka: string, text: string): string => `${tillbaka}?fel=${encodeURIComponent(text)}`;

/**
 * Köpostens id och dess plats på Läget. Rutten verkställer bara köposter som
 * `beslutsplats` känner som mandatförslag: en annan köpost (en bokföring, ett
 * bokslut) avgörs aldrig härifrån, och då anropas ingenting.
 */
async function mandatforslag(s: Undantagssvar): Promise<{ approvalId: string; plats: string } | null> {
  const approvalId = parseApprovalId(s.kropp.approval_id);
  const plats = await withTenantTransaction(s.userId, s.companyId, (c) => beslutsplats(c, s.companyId, approvalId));
  if (plats === null) {
    s.res.redirect(undantagsfel(s.tillbaka, 'Förslaget hör inte till uppdragens mandatfrågor.'));
    return null;
  }
  return { approvalId, plats };
}

/**
 * Platsen på Läget för ett avgörande på ett avtal: projektet slås upp ur
 * avtalet, och ankaret är kortet där avgörandet syns. Hittas inget avtal leder
 * svaret tillbaka till vyn.
 */
async function lagetsPlats(userId: string, companyId: string, contractId: string, ankare: string): Promise<string> {
  const avtal = await withTenantTransaction(userId, companyId, async (c) =>
    (await listContracts(c, companyId, { contract_id: contractId }))[0]);
  return avtal ? `/app/c/${companyId}/projects/${avtal.project_id as string}/laget#${ankare}` : `/app/c/${companyId}/uppdrag`;
}

/** Ett valfritt formulärfält som sträng, eller tomt. Schemat prövar värdet. */
const formfalt = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Undantagsvyns tillåtelselista (B-3:s tabell): `handling` väljer en gren här
 * och bara här. Text i posten styr aldrig vilken åtgärd som körs, och nyckeln
 * prövas med `Object.hasOwn` (lärdom 9).
 */
const UNDANTAGSHANDLINGAR = {
  // Ja: den befintliga godkännandevägen, samma kärna som Att göra-sidans
  // godkänn. Ett upprepat ja (not_pending) leder tyst till beslutets plats.
  ja: async (s: Undantagssvar): Promise<void> => {
    const forslag = await mandatforslag(s);
    if (forslag === null) return;
    const { approvalId, plats } = forslag;
    await decideApproval(s.tillbaka, s.res, () =>
      approveAction({ companyId: s.companyId, approverId: s.userId, approverActor: 'human', approvalId }),
    async () => plats, plats);
  },
  // Nej: skälet prövas FÖRE varje anrop, så att ett tomt skäl aldrig rör
  // databasen. Därefter `avboj_beslutsforslag` (Story 1.7), genom
  // `decideApproval` så att ett upprepat nej leder till beslutets plats.
  nej: async (s: Undantagssvar): Promise<void> => {
    parseApprovalId(s.kropp.approval_id);
    const skal = typeof s.kropp.skal === 'string' ? s.kropp.skal.trim() : '';
    if (skal === '') {
      s.res.redirect(undantagsfel(s.tillbaka, 'Skriv skälet till ditt nej — det sparas med beslutet.'));
      return;
    }
    if (!safeText(300).safeParse(skal).success) {
      s.res.redirect(undantagsfel(s.tillbaka, 'Skälet kunde inte läsas — högst 300 tecken, utan styrtecken.'));
      return;
    }
    const forslag = await mandatforslag(s);
    if (forslag === null) return;
    const { approvalId, plats } = forslag;
    await decideApproval(s.tillbaka, s.res, () => executeAction({
      companyId: s.companyId, userId: s.userId, actor: 'human', actionName: 'avboj_beslutsforslag',
      input: { approval_id: approvalId, skal },
    }), async () => plats, plats);
  },
  // Scope: `avgor_scopesignal` med signalens id (Story 1.9). Ingen köpost och
  // inget tillägg härifrån; ett fel eller en konflikt blir ?fel= på vyn.
  scope: async (s: Undantagssvar): Promise<void> => {
    await runViewAction(s.req, s.res, s.companyId, 'avgor_scopesignal', {
      signal_id: formfalt(s.kropp.signal_id), avgjord: formfalt(s.kropp.avgjord),
    }, s.tillbaka, undefined, async (r) =>
      lagetsPlats(s.userId, s.companyId, (r.result as AvgorSignalSvar).contract_id, 'kort-signaler'));
  },
  // Bedömning: `satt_bedomning` med begärans id (Story 1.10), så att just den
  // begäran besvaras. En tom kommentar utelämnas i stället för att skickas som "".
  bedomning: async (s: Undantagssvar): Promise<void> => {
    const kommentar = formfalt(s.kropp.kommentar).trim();
    await runViewAction(s.req, s.res, s.companyId, 'satt_bedomning', {
      contract_id: formfalt(s.kropp.contract_id),
      period_start: formfalt(s.kropp.period_start),
      period_slut: formfalt(s.kropp.period_slut),
      lage: formfalt(s.kropp.lage),
      begaran_id: formfalt(s.kropp.begaran_id),
      ...(kommentar ? { kommentar } : {}),
    }, s.tillbaka, undefined, async (r) =>
      lagetsPlats(s.userId, s.companyId, (r.result as Bedomningsrad).contract_id, 'kort-bedomning'));
  },
  // Komplettera: Davids timmar till `komplettera_beslutsforslag` (Story 1.15). Samma
  // regler som `decideApproval`: not_pending är tyst (en dubbelklickning eller en
  // gammal flik), andra verksamhetsfel blir ?fel=, och resten kastas. Svaret leder
  // tillbaka till vyn och ersättarens post, eftersom kompletteringen inget beslut är.
  komplettera: async (s: Undantagssvar): Promise<void> => {
    const approvalId = parseApprovalId(s.kropp.approval_id);
    const timmar = TimmarSchema.safeParse(Number(formfalt(s.kropp.timmar).trim().replace(',', '.')));
    if (!timmar.success) {
      s.res.redirect(undantagsfel(s.tillbaka, 'Ange timmarna som ett tal större än noll, med högst två decimaler, till exempel 7,5.'));
      return;
    }
    let svar: ActionResult;
    try {
      svar = await executeAction({ companyId: s.companyId, userId: s.userId, actor: 'human',
        actionName: 'komplettera_beslutsforslag', input: { approval_id: approvalId, timmar: timmar.data } });
    } catch (err) {
      if (err instanceof ConflictError && err.code === 'not_pending') { s.res.redirect(s.tillbaka); return; }
      if (err instanceof BadRequestError || err instanceof ConflictError) {
        s.res.redirect(undantagsfel(s.tillbaka, `Kunde inte räknas om: ${err.message}`));
        return;
      }
      throw err;
    }
    const ersattare = (svar as Extract<ActionResult, { status: 'ok' }>).result as { ersatt_av: string };
    s.res.redirect(`${s.tillbaka}#post-${ersattare.ersatt_av}`);
  },
};

/**
 * Undantagsvyns enda POST (Story 1.11, FR-23). Ordningen är spärrarnas:
 * ursprunget, medlemskapet och sedan grenen ur tillåtelselistan. Varje gren går
 * till sin åtgärd som människa, och svaret leder till beslutets plats på Läget.
 */
viewRouter.post('/c/:companyId/uppdrag', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  // Medlemskapet först: ett grannbolag får 404 vad formuläret än innehåller.
  await withTenantTransaction(userId, companyId, (c) => loadCompany(c, companyId));
  const kropp = (req.body ?? {}) as Record<string, unknown>;
  const tillbaka = `/app/c/${companyId}/uppdrag`;
  const handling = typeof kropp.handling === 'string' && Object.hasOwn(UNDANTAGSHANDLINGAR, kropp.handling)
    ? UNDANTAGSHANDLINGAR[kropp.handling as keyof typeof UNDANTAGSHANDLINGAR] : null;
  if (handling === null) {
    res.redirect(undantagsfel(tillbaka, 'Valet gick inte att läsa. Ladda om sidan och försök igen.'));
    return;
  }
  await handling({ req, res, userId, companyId, kropp, tillbaka });
}));

viewRouter.get('/c/:companyId/uppdrag/lista', pageFor(INGANGEN, 'Uppdragens läge', async (client, companyId) => {
  const rader = await uppdragslista(client, companyId);
  const idag = new Date().toLocaleDateString('sv-SE');
  // Story 1.11: `data-traffyta` ger listans länkar och knappar 44 px (NFR-8).
  return html`<div data-traffyta><div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Uppdragen</h1>
      <p class="lede">Ett uppdrag är ett projekt med minst ett avtal. Läget kommer ur den senaste
        bedömningen — en människas omdöme, aldrig en uträkning.</p></div></div>
    ${
      rader.length === 0
        ? verifieratTomt('uppdragslistan_inga_uppdrag', {
          mening: 'Inga uppdrag ännu.',
          forklaring: 'Ett projekt blir ett uppdrag när det får ett avtal med tak, leverabler och scopelinje — utan '
            + 'avtal finns varken ram eller leverans att följa.',
          vag: { mal: 'projekten', bolag: companyId, text: 'Projekten' },
        }, 'sida')
        : html`<div class="table-wrap"><table>
            <thead><tr><th>Uppdrag</th><th>Kund</th><th class="num">Avtal</th><th>Läge</th><th>Färskhet</th><th></th></tr></thead>
            <tbody>${rader.map((r) => html`<tr>
              <td>${entityLink(companyId, 'project', r.projectId, r.namn)}</td>
              <td>${entityLink(companyId, 'customer', r.kundId, r.kund)}</td>
              <td class="num">${String(r.avtal)}</td>
              ${/* Saknas bedömningen står det att ingen är satt — aldrig en grön
                    förvald etikett. Ett läge ingen satt är inte ett bra läge. */ ''}
              <td>${r.bedomning === null
                ? bedomningsmarke(null)
                : html`${bedomningsmarke(r.bedomning.lage)}
                    <span class="muted" style="font-size:12.5px">${r.bedomning.created_at.slice(0, 10)}</span>`}</td>
              ${/* Färskheten är svepets, inte sidans: har svepet aldrig kört står
                    det, i stället för ett tomt fält som ser ut som "nyss". */ ''}
              <td>${r.farskhet === null
                ? html`<span class="muted" style="font-size:12.5px">Svepet har inte kört</span>`
                : html`<span class="code">${farskhetstid(r.farskhet.last_nar, idag)}</span>`}</td>
              <td><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/projects/${r.projectId}/laget">Läget</a></td>
            </tr>`)}
            </tbody></table></div>`
    }</div>`;
}, { objekt: 'Uppdragens läge', markering: 'page' }));

// ---------------------------------------------------------------------------
// Uppdragsytan S10.3, våg 6: LEVERANSERNA — brädan och tabellen (FR-12, FR-37,
// FR-39)
//
// Registret fick sin läsväg i S3.1 och sin ålder i S3.3, men bara som svaret på
// en åtgärd. Frågan *vad ska levereras, var står varje leverabel, och hur länge
// har den stått där?* gick alltså att STÄLLA men inte att se. Sju beslut styr
// sidan:
//
//  1. **Två lägen, ETT svar.** Brädan och tabellen renderas ur samma
//     `lasLeverabelregister`-svar per avtal (FR-23). Kolumnen är radens egen
//     `status`, åldern radens egen `dagar_i_laget` — vyn räknar ingenting och
//     härleder ingenting. Två lägen som räknade var för sig hade kunnat säga
//     emot varandra, och då vet ingen vilket som gäller.
//  2. Samma fält i båda lägena, ur LEVERABELFALT genom faltinnehall;
//     tabellen är den som läses upp och skrivs ut. Skärmläsarens väg är en
//     egen adress med hela registret.
//  3. **Växeln är en serverlänk.** `?lage=tabell` är en adress man kan bokmärka,
//     skicka vidare och skriva ut, och sidan är JS-fri i båda lägena. Utan
//     parametern — eller med ett värde ingen känner igen — visas brädan: en
//     felskriven parameter ska aldrig ge en tom sida.
//  4. **Färg, form och ord, alltid alla tre.** Lägena bärs av husets
//     `statusChip`: färgen i `chip--*`, formen i glyfen, ordet i etiketten.
//     Ingen ny etikett och ingen ny färg uppfanns här — en bräda som bara
//     färgkodar är obrukbar i svartvitt och för den som inte skiljer färgerna.
//  5. **En tom kolumn står kvar.** "Ingen leverabel står här" är ett svar; en
//     kolumn som försvinner lär läsaren att brädan är ofullständig — och gör
//     dessutom kolumnernas ordning olika för varje avtal. Ett TOMT register är
//     något annat: då säger sidan varför det är tomt och var det fylls.
//  6. Brädans kort bär de tre människospärrade handgreppen. Inget läge
//     ändras genom drag; varje registrering går genom samma action-lager.
//  7. **Ingen ny klass.** Husets paneler, chip och tabellgrammatik bär ytan.
//     Kortets definitionslista har inline-stil med kontraktsytans tokens och
//     textstorlek, med tätare marginaler för brädans kolumner.
// ---------------------------------------------------------------------------

/** Ett avtal med sitt register — exakt tjänstens rader, i tjänstens ordning. */
interface Leveransavtal {
  contractId: string;
  namn: string;
  rader: Registerrad[];
  parter: LastaKontraktsparter;
  /** Story 6.3: varför registret är tomt, eller null när det har rader — samma värde som Läget. */
  tomhet: Registertomhet | null;
  klausuler: Klausulvag[];
}

interface Leveransunderlag {
  projekt: { id: string; number: number; name: string };
  avtal: Leveransavtal[];
  epost: string;
  avslut: Lasvarde<Avslutsunderlag> | null;
}

/**
 * Uppdragets avtal, vart och ett läst genom SAMMA tjänstefunktion som
 * `las_leverabelregister` (FR-23) — samma mönster som kontraktsytan. Vyn har
 * alltså ingen egen fråga mot databasen och kan inte visa något åtgärden inte
 * svarar.
 */
async function leveransunderlag(
  client: PoolClient, companyId: string, projectId: string, userId: string,
): Promise<Leveransunderlag> {
  const projekt = await getProject(client, companyId, projectId) as { id: string; number: number; name: string };
  const avtal: Leveransavtal[] = [];
  for (const a of await listContracts(client, companyId, { project_id: projectId })) {
    const contractId = a.id as string;
    avtal.push({
      contractId,
      namn: String(a.name ?? ''),
      rader: await lasLeverabelregister(client, companyId, { contract_id: contractId }),
      parter: await lasKontraktsparter(client, companyId, contractId),
      tomhet: null,
      klausuler: [],
    });
  }
  // Story 6.3: orsaken läses av samma funktion som Lägets läsväg, en gång för alla avtal.
  const tomheter = await lasRegistertomhet(client, companyId, avtal.map((a) => a.contractId));
  const dokument = await lasKontraktsdokument(client, companyId, avtal.map((a) => a.contractId));
  for (const a of avtal) {
    a.tomhet = tomheter.get(a.contractId) ?? null;
    a.klausuler = klausulvagar(a.rader, dokument.get(a.contractId)?.versioner ?? []);
  }
  // Avslutet läses separat från registerraderna och bär därför sin egen
  // lästid, även för ett tomt register. Ett läsfel får fortsätta till felvyn.
  const underlag = avtal.length > 0 ? await lasAvslutsunderlag(client, companyId, projectId) : null;
  const avslut = underlag === null ? null : last(underlag, KALLA_REDOVISNING, new Date().toISOString());
  return { projekt, avtal, epost: (await getProfile(client, userId)).email, avslut };
}

/**
 * Åldern i klartext (FR-37). Noll dagar skrivs som "mindre än ett dygn" och
 * aldrig som "bytte läge nyss": en nyimporterad leverabel har ingen händelse
 * alls, och räknas från sin `created_at` — den har inte bytt något.
 */
function dagarILaget(dagar: number): string {
  if (dagar === 0) return 'Mindre än ett dygn i läget';
  return dagar === 1 ? '1 dag i läget' : `${String(dagar)} dagar i läget`;
}

/** Ett fält kontraktstexten inte angav. Redovisas som saknat, aldrig ifyllt. */
const saknatFalt = (vad: string): Raw => html`<span class="muted">${vad}</span>`;

/** Enda vägen från en registerrad till en cell i båda lägena (FR-39). */
function faltinnehall(rad: Leverabelrad, falt: Leverabelfalt, klausul?: Klausulvag): Raw {
  const v = faltvarde(rad, falt);
  if (v.lage === 'saknas') return saknatFalt(v.text);
  if (falt === 'klausul' && klausul !== undefined) return klausullank(klausul);
  if (falt === 'kod') return html`<strong class="code">${v.varde}</strong>`;
  if (falt === 'status') return statusChip(String(v.varde));
  if (falt === 'dagar_i_laget') return html`${dagarILaget(Number(v.varde))}`;
  return html`${String(v.varde)}`;
}

/**
 * Raderna PLACERADE i sina kolumner — aldrig ett urval.
 *
 * De fem lägena skapas FÖRE raderna läggs in, så en tom kolumn står kvar i
 * brädan. Ett läge utanför skalan (0068:s CHECK tillåter det inte i dag, men en
 * kolumn får aldrig kunna svälja en rad i tysthet) hamnar sist i stället för att
 * försvinna; `statusChip` renderar då värdet som sig självt.
 */
function grupperaPerLage<R extends Leverabelrad>(rader: readonly R[]): Map<string, R[]> {
  const karta = new Map<string, R[]>(
    LEVERABELLAGEN.map((lage): [string, R[]] => [lage, []]),
  );
  for (const r of rader) {
    const kolumn = karta.get(r.status);
    if (kolumn) kolumn.push(r);
    else karta.set(r.status, [r]);
  }
  return karta;
}

/**
 * Ett kort i brädan (1D:s `.leverabelkort`, S10.7). Chipet står PÅ kortet och
 * inte bara i kolumnhuvudet: ett kort ska gå att läsa, citera och skriva ut
 * utan sin kolumn. Skiljelinjen utelämnas på det första kortet — panelhuvudets
 * egen linje ligger redan där — men det avgörs nu av CSS:ens syskonväljare i
 * stället för av ett villkor här: ett kort ska inte behöva veta var i kolumnen
 * det står för att se rätt ut.
 */
function leverabelkort(bas: string, contractId: string, r: Leverabelrad, parter: LastaKontraktsparter, epost: string,
  klausul: Klausulvag | undefined): Raw {
  return html`<li class="leverabelkort">
    <dl style="margin:0">${LEVERABELFALT.map(({ falt, rubrik }) => html`
      <dt style="font-size:12.5px;color:var(--ink-3);margin-top:6px">${rubrik}</dt>
      <dd style="margin:1px 0 0;overflow-wrap:anywhere">${faltinnehall(r, falt, klausul)}</dd>`)}</dl>
    ${leverabelhandgrepp(bas, contractId, r, parter, epost)}
  </li>`;
}

/** Kanalerna som ord — registrets värden är nycklar, aldrig etiketter. */
const KANALORD: Record<Godkannandekanal, string> = {
  telefon: 'Telefon', mejl: 'Mejl', mote: 'Möte', protokoll: 'Protokoll',
};

/**
 * Handgreppet på kortet (S10.9): det ENDA steg leverabeln kan ta härifrån.
 *
 * Fyra beslut styr formuläret:
 *
 *  1. Läget avgör handgreppen: ej påbörjad får Påbörja; pågår får
 *     Registrera överlämning och Retur; levererad får Godkänn. Godkänd och
 *     avvisad får inget handgrepp. Varje steg görs där David utför handlingen.
 *  2. **Kanalen är synlig och obligatorisk för godkännandet.** HUR beskedet kom
 *     är hela dess bevisvärde (0072:s CHECK), så den kan inte bo i en hopfälld
 *     `details`: ett obligatoriskt fält som webbläsaren inte kan fokusera
 *     stoppar hela formuläret. Förstavalet är tomt — ett förvalt "Telefon"
 *     hade skrivit ett påstående ingen gjort.
 *  3. **Datum och notering är hopfällda.** Normalfallet är "det hände nu, och
 *     det finns inget mer att säga": utelämnad `nar` betyder just nu i
 *     tjänsten. Två öppna fält per kort i en 190 px-kolumn hade dessutom gjort
 *     brädan oläsbar som bräda.
 *  4. **Knappen sist i formuläret.** Fälten fylls före de skickas — både för
 *     ögat och för tangentbordets ordning. Knappens namn bär koden
 *     (`aria-label`), för sex likadana "Påbörja" i en kolumn är sex knappar
 *     utan urskiljbart namn (WCAG 2.4.6).
 */
function leverabelhandgrepp(bas: string, contractId: string, r: Leverabelrad, parter: LastaKontraktsparter, epost: string): Raw | '' {
  if (r.status === 'pagar') {
    const mottagare = parter.godkannare?.trim();
    const eskalering = parter.godkannare_eskalering?.trim();
    const hjalpId = `overlamning-mottagare-${contractId}-${r.kod}`;
    return html`<form method="post" action="${bas}/statusforslag" style="margin:8px 0 0">
      <input type="hidden" name="contract_id" value="${contractId}">
      <input type="hidden" name="leverabel_kod" value="${r.kod}">
      <input type="hidden" name="utfall" value="bekraftad">
      <label class="field" style="margin:0 0 7px"><span>Handlingen är</span>
        <select name="handling_sort">
          <option value="mejl">Ett mejl</option>
          <option value="drive">Ett dokument i Drive</option>
        </select></label>
      <label class="field" style="margin:0 0 7px"><span>Message-ID eller Drive-id</span>
        <input type="text" name="handling_id" maxlength="200" required></label>
      <label class="field" style="margin:0 0 7px"><span>Mottagare</span>
        <input type="text" name="mottagare" maxlength="200" value="${mottagare ?? ''}" aria-describedby="${hjalpId}"></label>
      <p class="muted" id="${hjalpId}" style="margin:0 0 7px;font-size:12.5px">${mottagare
        ? html`Förifylld ur kontraktets mottagarpart${eskalering ? html`, eskalering ${eskalering}` : ''}. Ändra om du lämnar över till någon annan.`
        : html`${LUCKTEXT.mottagarpart.vad}. Skriv mottagaren själv.`}</p>
      <details style="margin-bottom:8px">
        <summary class="muted" style="cursor:pointer;font-size:12.5px;padding:2px 0"
          aria-label="Källa för överlämningen av leverabel ${r.kod}">Källa</summary>
        <label class="field" style="margin:7px 0 0"><span>Läst ur</span>
          <input type="text" name="handling_kalla" maxlength="200" value="${epost}"></label>
      </details>
      <p class="muted" style="margin:0 0 7px;font-size:12.5px">Överlämningsdatumet hämtas ur handlingen när Hermes läst den,
        och revisionen räknas upp av systemet. Posten går inte att ändra efteråt.</p>
      <button class="btn btn--ghost btn--sm" type="submit"
        aria-label="Registrera överlämning av leverabel ${r.kod}">Registrera överlämning</button>
    </form>
    <form method="post" action="${bas}/statusforslag" style="margin:8px 0 0">
      <input type="hidden" name="contract_id" value="${contractId}">
      <input type="hidden" name="leverabel_kod" value="${r.kod}">
      <input type="hidden" name="utfall" value="retur">
      <button class="btn btn--ghost btn--sm" type="submit"
        aria-label="Registrera retur för leverabel ${r.kod}">Retur</button>
    </form>`;
  }
  const steg = r.status === 'ej_paborjad' ? 'paborja' : r.status === 'levererad' ? 'godkann' : null;
  if (steg === null) return '';
  const etikett = steg === 'paborja' ? 'Påbörja' : 'Godkänn';
  return html`<form method="post" action="${bas}/leverabel/${steg}" style="margin:8px 0 0">
    <input type="hidden" name="contract_id" value="${contractId}">
    <input type="hidden" name="leverabel_kod" value="${r.kod}">
    ${steg === 'godkann'
      ? html`<p class="muted" style="margin:0 0 7px;font-size:12.5px">${parter.godkannare?.trim()
          ? html`Godkänns av ${parter.godkannare}${parter.godkannare_eskalering?.trim() ? html`, eskalering ${parter.godkannare_eskalering}` : ''}.`
          : LUCKTEXT.mottagarpart.vad} ${godkannandeformtext(parter.godkannandeform)}</p>
          <label class="field" style="margin:0 0 7px"><span>Beskedet kom via</span>
          <select name="kanal" required>
            <option value="">Välj kanal…</option>
            ${GODKANNANDEKANALER.map((k) => html`<option value="${k}">${KANALORD[k]}</option>`)}
          </select></label>`
      : ''}
    <details style="margin-bottom:8px">
      ${/* Samma skäl som knappens `aria-label`: en kolumn med sex likadana
            "Datum och notering" är sex knappar den som lyssnar inte kan skilja
            åt. Den synliga texten hålls kort — kolumnen är 190 px. */ ''}
      <summary class="muted" style="cursor:pointer;font-size:12.5px;padding:2px 0"
        aria-label="Datum och notering för leverabel ${r.kod}">Datum och notering</summary>
      <label class="field" style="margin:7px 0 0"><span>Skedde den</span>
        <input type="date" name="nar"></label>
      <label class="field" style="margin:7px 0 0"><span>Notering</span>
        <input type="text" name="notering" maxlength="500"></label>
      <p class="muted" style="margin:6px 0 0;font-size:12px">Lämnas datumet tomt antecknas steget som skett nu.
        Det går att backa inom fönstret mellan avtalets signering och i dag — aldrig framåt.</p>
    </details>
    <button class="btn btn--ghost btn--sm" type="submit"
      aria-label="${etikett} leverabel ${r.kod}">${etikett}</button>
  </form>`;
}

/** En statuskolumn: läget i huvudet, leverablerna som kort under det. */
function bradkolumn(
  bas: string, contractId: string, lage: string, rader: readonly Registerrad[], parter: LastaKontraktsparter, epost: string,
  idag: string, klausuler: readonly Klausulvag[],
): Raw {
  const id = `kol-${lage}-${contractId}`;
  // Story 6.1: alla rader i ett svar har samma källa och lästid, så kolumnen
  // bär en färskhetsrad — efter listan, aldrig som ett kort i den.
  return html`<div class="brada__kol"><section class="panel" aria-labelledby="${id}">
    <div class="panel__head"><h2 id="${id}">${statusChip(lage)}</h2>
      ${rader.length === 0 ? '' : html`<span class="muted" style="font-size:12.5px">${String(rader.length)} st</span>`}</div>
    <div class="panel__body">
      ${rader.length === 0
        ? html`<p class="muted" style="margin:10px 14px 12px;font-size:13px">Ingen leverabel står här.</p>`
        : html`<ul style="list-style:none;margin:0;padding:2px 14px 12px">
            ${rader.map((r) => leverabelkort(bas, contractId, r, parter, epost, klausuler.find((k) => k.kod === r.kod)))}
          </ul>
          ${lasvardesFarskhet(rader[0]!, 'registret', idag)}`}
    </div>
  </section></div>`;
}

/**
 * Brädan: en kolumn per läge, i FR-12:s ordning (1D:s `.brada`, S10.7).
 *
 * Rutnätet bryter av sig självt, och regeln bor sedan S10.7 i `.brada` i
 * html.ts i stället för i en inline-stil här: brädan är en komponent i
 * designkontraktet, och en komponent som bara finns som en attributsträng går
 * varken att peka på eller mäta.
 */
function bradlage(bas: string, a: Leveransavtal, epost: string, idag: string): Raw {
  return html`<div class="brada">
    ${[...grupperaPerLage(a.rader)].map(([lage, rader]) => bradkolumn(bas, a.contractId, lage, rader, a.parter, epost, idag, a.klausuler))}
  </div>`;
}

/**
 * Tabellen: en rad per leverabel med SAMTLIGA fält ur tjänstesvaret.
 *
 * Bar `.table-wrap`, inte en tabell inuti en panel: ramen runt ramen tillför
 * ingenting när sidans rubrik redan säger vad tabellen är, och på smal skärm
 * staplas raderna av husets egen tabellregel (`staplabaraTabeller`) — då blir
 * varje ruta sitt eget fält med sin egen etikett, utan att något hamnar utanför
 * skärmen.
 */
function tabellage(a: Leveransavtal, idag: string): Raw {
  return html`<div class="table-wrap" style="margin-top:14px"><table>
      <thead><tr>${LEVERABELFALT.map(({ rubrik }) => html`<th>${rubrik}</th>`)}</tr></thead>
      ${/* Saknastexten kommer ur lib i båda lägena, aldrig en tom ruta. */ ''}
      <tbody>${a.rader.map((r) => html`<tr>${LEVERABELFALT.map(({ falt }) =>
        falt === 'dagar_i_laget'
          ? html`<td class="num">${faltinnehall(r, falt, a.klausuler.find((k) => k.kod === r.kod))}</td>`
          : html`<td>${faltinnehall(r, falt, a.klausuler.find((k) => k.kod === r.kod))}</td>`)}</tr>`)}
      </tbody></table>${a.rader[0] === undefined ? '' : lasvardesFarskhet(a.rader[0], 'registret', idag)}</div>
    <p class="muted" style="margin:8px 2px 14px;font-size:12.5px">Namn, klausul, acceptanskriterium,
      uppföljningsmått och läsväg läses ur leveranskontraktet. Revision och mottagare läses ur den senaste
      registrerade överlämningen och överlämningsdatumet ur överlämningshandlingen. Inget av fälten skrivs här,
      och ett fält som saknas står som saknat. Åldern räknas ur registrets historik och säger hur länge
      leverabeln stått i sitt nuvarande läge — inte hur nära den är att bli klar.</p>`;
}

/**
 * Växeln: ett chip som säger vilket läge man står i, och en vanlig länk till det
 * andra. Adressen ÄR läget, så den går att bokmärka, skicka vidare och skriva
 * ut — och ingen av vägarna behöver JavaScript.
 */
function lagesvaxel(bas: string, tabell: boolean): Raw {
  return html`${chip(tabell ? 'Tabellen' : 'Brädan', 'info', tabell ? '▤' : '▦')}
    <a class="btn btn--ghost btn--sm" href="${bas}/leveranserna${tabell ? '' : '?lage=tabell'}">${
      tabell ? 'Visa brädan' : 'Visa tabellen'}</a>`;
}

/** Avslutspanelens formspråk; endast tjänstens regel väljer läge och öppna rader. */
function avslutsblock(companyId: string, u: Leveransunderlag, idag: string): Raw | '' {
  const lasta = u.avslut;
  if (lasta === null || lasta.varde === null) return '';
  const a = lasta.varde;
  const flera = u.avtal.length > 1;
  const lageord = (status: string): string => Object.hasOwn(LEVERABELORD, status) ? LEVERABELORD[status]! : 'okänt läge';
  return html`<section class="panel" style="margin-top:18px" aria-labelledby="avslut-rubrik">
    <div class="panel__head"><h2 id="avslut-rubrik">Avslut</h2></div>
    <div class="panel__body" style="overflow-wrap:anywhere">
      ${a.projektstatus === 'closed'
        ? html`<p style="margin:8px 16px;font-size:13px">Uppdraget är avslutat. Historiken är läsbar men skrivskyddad.</p>`
        : html`${a.regel.oppna.length > 0
          ? html`<p style="margin:8px 16px;font-size:13px">Leverablerna nedan är inte godkända. Avslutet fryser dem som öppna i uppdragets historik, stänger uppdraget och gör hela historiken läsbar men skrivskyddad. Förslaget går till Uppdrag, där du godkänner det med registret framför dig.</p>
            ${/* Kodmarkeringarna tillhör registret ovan; här är koden en hänvisning i sammanfattningen. */ ''}
            <ul style="margin:6px 16px 14px;padding-left:20px">${a.regel.oppna.map((l) => html`<li>${flera ? html`${l.contract_name}: ` : ''}<strong>${l.kod}</strong>${l.namn === null ? '' : html` · ${l.namn}`} · ${lageord(l.status)}</li>`)}</ul>`
          : html`<p style="margin:8px 16px;font-size:13px">Alla leverabler är godkända. Avslutet stänger uppdraget och gör hela historiken läsbar men skrivskyddad. Förslaget går till Uppdrag, där du godkänner det med registret framför dig.</p>`}
          ${a.regel.tillatet ? html`<form method="post" action="/app/c/${companyId}/projects/${u.projekt.id}/laget" style="margin:8px 16px 14px">
              <input type="hidden" name="handling" value="avsluta">
              <button class="btn btn--ghost btn--sm" type="submit">Föreslå avslut</button>
            </form>` : ''}`}
      ${lasvardesFarskhet(lasta, 'avslutsunderlaget', idag)}
    </div>
  </section>`;
}

function leveransersida(companyId: string, u: Leveransunderlag, tabell: boolean, idag: string): Raw {
  const bas = `/app/c/${companyId}/projects/${u.projekt.id}`;
  const flera = u.avtal.length > 1;
  const totalt = u.avtal.reduce((n, a) => n + a.rader.length, 0);
  return html`<div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Leveranserna</h1>
      <p class="lede">Uppdrag ${String(u.projekt.number)} · ${entityLink(companyId, 'project', u.projekt.id, u.projekt.name)}.
        Vad ska levereras, var står varje leverabel — och hur länge har den stått där?</p></div>
      <div class="actions">
        ${totalt === 0 ? chip('Inget register', 'warn', '!') : chip(`${String(totalt)} leverabler`, 'muted')}
        ${lagesvaxel(bas, tabell)}
        <a class="btn btn--ghost btn--sm" href="${bas}">← Uppdraget</a></div></div>
    ${subnav(companyId, u.projekt.id, 'leveranserna')}
    ${u.avtal.length === 0
      ? saknasIUnderlaget('inget_avtal', {
        mening: 'Uppdraget har inget avtal ännu.',
        forklaring: 'Leverablerna står i leveranskontraktet — utan avtal finns inget register att visa.',
        vag: { mal: 'sida', bas, sida: 'avtal', text: 'Läs in avtalet' },
      }, 'sida')
      : html`<p class="muted" style="margin:0 0 4px;font-size:13px">${
          tabell
            ? html`Tabellen bär samma rader och samma fält som brädan, en rad per leverabel. Tabellen är den som läses upp av skärmläsare och skrivs ut.`
            : html`Brädan visar en kolumn per läge — där en leverabel står, står den. Korten och tabellen bär samma fält. Tabellen är den som läses upp av skärmläsare och skrivs ut.`}
          Påbörja, Registrera överlämning, Retur och Godkänn görs på brädans kort, där du själv utför handlingen.
          Överlämningen registreras ur handlingen — mejlet eller dokumentet — och dess datum läses ur handlingen.</p>
        ${u.avtal.map((a) => html`${flera ? html`<h2 style="margin:22px 0 0">${a.namn}</h2>` : ''}
          ${/* Story 6.3 (KRAV-8): varför registret är tomt, med samma mening i brädan och tabellen. */ ''}
          ${a.tomhet !== null ? registretsTomlage(a.tomhet, { bas, bolag: companyId }, 'sida') : html`
            <p class="muted" id="mottagarpart-${a.contractId}">${mottagarpartlage(a.parter, a.parter.lage !== 'ej_inlast').text}</p>
            ${tabell ? tabellage(a, idag) : bradlage(bas, a, u.epost, idag)}`}`)}`}
    ${avslutsblock(companyId, u, idag)}`;
}

// ---------------------------------------------------------------------------
// Uppdragsytan S10.9: handgreppen Påbörja och Godkänn (beslut #188, LOC-419).
//
// S3.4 byggde åtgärderna, men båda bär `kravManniska`: en agent fälls med 403
// `human_required` före varje skrivning. Utan knappar i vyn kunde alltså INGEN
// utföra dem — de två stegen fanns bara på papperet.
//
// Rutterna är transport och ingenting annat: samma `runViewAction` som resten
// av vyn, samma `assertSameOrigin`, samma zod-strict-scheman i registret. Ingen
// egen SQL, ingen egen felhantering — tjänstens `saknad_mottagare`,
// `leverabel_ej_ej_paborjad`, `leverabel_ej_levererad`, `framtida_datum` och
// `fore_avtalet` kommer tillbaka som `?fel=` och visas av `felNotis` på
// uppdragets förstasida, som är dit båda leder (Leveranserna bär ingen notis).
//
// Ett tomt valfritt formulärfält UTELÄMNAS ur indatat i stället för att skickas
// som tom sträng: en tom ruta är inget svar, och `nar: ''` hade fällts av
// `IsoDateSchema` som om användaren skrivit ett felaktigt datum.
// ---------------------------------------------------------------------------

viewRouter.post('/c/:companyId/projects/:projectId/leverabel/paborja', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const kropp = req.body as Record<string, unknown>;
  const falt = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const nar = falt(kropp.nar);
  const notering = falt(kropp.notering);
  await runViewAction(req, res, companyId, 'paborja_leverabel', {
    contract_id: falt(kropp.contract_id),
    leverabel_kod: falt(kropp.leverabel_kod),
    ...(nar ? { nar } : {}),
    ...(notering ? { notering } : {}),
  }, `/app/c/${companyId}/projects/${projectId}`);
}));

viewRouter.post('/c/:companyId/projects/:projectId/leverabel/godkann', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const projectId = parseApprovalId(req.params.projectId);
  const kropp = req.body as Record<string, unknown>;
  const falt = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const nar = falt(kropp.nar);
  const notering = falt(kropp.notering);
  // `kanal` är INTE valfri och utelämnas därför aldrig: ett tomt val ska fällas
  // av åtgärdens enum, inte tystas till ett godkännande utan form. Mottagaren
  // skickas inte alls — den läses ur avtalets godkännare (FR-13).
  await runViewAction(req, res, companyId, 'godkann_leverabel', {
    contract_id: falt(kropp.contract_id),
    leverabel_kod: falt(kropp.leverabel_kod),
    kanal: falt(kropp.kanal),
    ...(nar ? { nar } : {}),
    ...(notering ? { notering } : {}),
  }, `/app/c/${companyId}/projects/${projectId}`);
}));

viewRouter.get('/c/:companyId/projects/:projectId/leveranserna', pageFor('projects', 'Leveranserna',
  async (client, companyId, req) => {
    const projectId = parseApprovalId(req.params.projectId);
    // Okänt värde ger brädan. En parameter någon skrivit fel ska landa i
    // default-läget, aldrig i en tom sida.
    const tabell = req.query.lage === 'tabell';
    const idag = new Date().toLocaleDateString('sv-SE');
    return leveransersida(companyId, await leveransunderlag(client, companyId, projectId, getUserId(req)), tabell, idag);
  }, uppdragsmarkering(true)));

// ---------------------------------------------------------------------------
// Uppdragsytan S10.4, våg 6: PENGARNA (FR-3, FR-5, FR-33, NFR-11)
//
// 1D:s fråga är en enda: *hur ligger vi mot ram — i timmar, kronor och enskilda
// kostnader?* Sju beslut styr sidan:
//
//  1. **Allt är LÄST, ingenting räknat här.** Talen och taket kommer ur husets
//     enda takberäkning genom `lasUppdragspengar`, prognosens läge och
//     tröskellarmet ur svepets cache, beloppen ur redovisningen.
//     Vyn har inte en enda egen jämförelse — kan sidan visa något tjänsten inte
//     svarar har en av dem fel, och då vet ingen vilken.
//  2. **Ingen procent, ingen progressbar (NFR-11).** Två tal bredvid varandra —
//     förbrukat och tak — säger vilket av dem som rörde sig. "72 % klart" säger
//     det aldrig, och en `<progress>` säger dessutom att någon VET hur långt
//     kvar det är. Det är precis vad prognosen vägrar påstå.
//  3. **Inget prognosdatum och ingen kurva innan regeln är införd (Story 5.4).**
//     Platsens regel i lib säger i stället varför inget slutdatum står: ingen
//     bokad framtid, ett underlag som inte kunde läsas, eller prognosregelns
//     läge. Ramdatumen i cachen läses aldrig av läsvägen. En kurva som slutade
//     i ett datum utan beslutad regel hade varit en gissning som ser ut som ett
//     svar.
//  4. **Kurvan väntar på regeln.** Kurvfunktionen i html-modulen står kvar utan
//     anropare tills Story 5.6 ritar kurvan och de två meningarna enligt den
//     beslutade regeln. Då gäller det som gällde förut: heldraget är mätning,
//     streckat är prognos, och bilden är aldrig ensam bärare (WCAG 1.1.1).
//  5. **Färskhet per källa (FR-35).** Prognosen och tröskeln är SVEPTA värden
//     och bär svepets lästidpunkt, inte sidans. Har svepet aldrig kört säger
//     raden DET — ett tomt larm ser annars ut som lugn. Platsen bär sin källa
//     och tid i meningen och lägger ingen egen färskhetsrad till.
//  6. **Kostnaden är bunden eller föreslagen, aldrig hittad här.** Bindningen
//     kvitto → avtalsdel görs bara genom kön (S6.1, Story 1.8); här läses den.
//     Ett föreslaget men obundet kvitto står som Obunden utan avtalsdel,
//     eftersom sidan aldrig påstår att ett förslag är beslutat.
//     `Oplanerad` är samma chip och
//     samma förklaringsrad som kvittolistan bär — en märkning som ser olika ut
//     på två sidor är två märkningar.
//  7. **Ren läsvy.** Inget formulär, ingen knapp, inget skript: allt som ändrar
//     pengar går genom Att göra.
// ---------------------------------------------------------------------------

/**
 * En ram som den ska läsas: seriens tal i ramens egen enhet, mot ramens tak.
 * Serien, taket och bildtexten väntar på kurvan i Story 5.6; till dess läser
 * blocket bara rubriken och etiketterna.
 */
interface Rambild {
  rubrik: string;
  serie: { datum: string; varde: number }[];
  tak: number | null;
  /** Taket i klartext — husets egna format, aldrig ett eget talformat. */
  takEtikett: string | null;
  /** Seriens sista tal i klartext: "här står vi". */
  forbrukatEtikett: string | null;
  ariaLabel: string;
}

/** Timramen och kronramen ur SAMMA tjänstesvar — två enheter, ett underlag. */
function rambilder(a: Avtalspengar): Rambild[] {
  const sista = a.serie[a.serie.length - 1] ?? null;
  return [
    {
      rubrik: 'Timmarna',
      serie: a.serie.map((p) => ({ datum: p.work_date, varde: p.kum_minuter })),
      tak: a.ram.tak_minuter,
      takEtikett: a.ram.tak_minuter === null ? null : hhmm(a.ram.tak_minuter),
      forbrukatEtikett: sista === null ? null : hhmm(sista.kum_minuter),
      ariaLabel: 'Kumulativ registrerad tid mot timramen',
    },
    {
      rubrik: 'Kronorna',
      serie: a.serie.map((p) => ({ datum: p.work_date, varde: p.kum_oren })),
      tak: a.ram.tak_ore,
      // `money` är husets egen plaintextform av ett örebelopp — SVG-text kan
      // inte bära `kronor()`:s markup, och ett eget talformat hade varit ett
      // andra sätt att skriva samma belopp.
      takEtikett: a.ram.tak_ore === null ? null : `${money(a.ram.tak_ore)} kr`,
      forbrukatEtikett: sista === null ? null : `${money(sista.kum_oren)} kr`,
      ariaLabel: 'Kumulativt belopp mot kronramen',
    },
  ];
}

/**
 * Ett ramblock: rubriken och talen i klartext. Ingen kurva och inget ramdatum
 * innan prognosregeln är införd (Story 5.4); platsen under blocken säger varför.
 */
function ramblock(b: Rambild): Raw {
  return html`<div style="padding:12px 16px 4px">
    <h3 style="margin:0">${b.rubrik}</h3>
    <p style="margin:4px 0 0;font-size:13px">${
      b.forbrukatEtikett === null
        ? html`<span class="muted">Ingen förbrukande tid är registrerad på avtalet ännu.</span>`
        : html`Registrerat på avtalsdelarna <strong>${b.forbrukatEtikett}</strong> av ${
          b.takEtikett === null ? html`<span class="muted">${TAK_INTE_LAST}</span>` : b.takEtikett}`}</p>
  </div>`;
}

/** Ramarna, prognosens plats och svepets färskhet, sist. */
function rampanel(a: Avtalspengar, bas: string, idag: string): Raw {
  const id = `ram-${a.contract_id}`;
  return html`<section class="panel" aria-labelledby="${id}" style="margin-top:14px">
    <div class="panel__head"><h2 id="${id}">Mot ramen</h2>${takstatusChipYta(a.ram.tak_status)}</div>
    <div class="panel__body">
      ${rambilder(a).map((b) => ramblock(b))}
      <div style="padding:4px 16px 4px">${prognosplatsHtml(a.prognos, { bas, contractId: a.contract_id, idag })}</div>
      ${/* Story 6.1: båda delarna följer läget, aldrig bara lästiden — en
            oläst kalender sägs oläst, med svepets tid (FR-22). */ ''}
      ${farskhetsrad([
        lasvardesdel(a.ramvarde, 'ramen', idag),
        svepvardesFarskhet(a.prognos, 'prognosen', idag, null),
      ])}
    </div>
  </section>`;
}

/**
 * Tröskellarmet ur cachen — samma larmtext som Läget, aldrig omräknat.
 * Story 6.1: panelen läser tröskelns läsvärde, så att ett svep som inte har
 * kört och en rad som inte bär aldrig blir samma sak, och bara ett läst värde
 * ritas som ett utfall (FR-22).
 */
function troskelpanel(a: Avtalspengar, idag: string): Raw {
  const id = `troskel-${a.contract_id}`;
  const t = a.troskel;
  const utfall = t.lage === 'last' ? t.varde : null;
  const larm = utfall?.larm ?? [];
  return html`<section class="panel" aria-labelledby="${id}">
    <div class="panel__head"><h2 id="${id}">Tröskeln</h2>${
      utfall === null
        ? chip('Inte läst', 'muted', '○')
        : (larm.length === 0
          ? chip('Ingen tröskel passerad', 'ok', '✓')
          : chip(larm.length === 1 ? '1 tröskel passerad' : `${String(larm.length)} trösklar passerade`, 'warn', '!'))}</div>
    <div class="panel__body">
      ${utfall === null
        ? (t.last_nar === null
          // Story 6.3: ett svep som inte kört är en oläst källa, aldrig "inga larm".
          ? ofullstandigtUnderlag('troskel_ej_svept', {
            mening: 'Svepet har inte kört för uppdraget, så inget tröskellarm är läst.',
            forklaring: 'Tomt betyder här ”vi vet inte” — inte ”ingen tröskel passerad”.',
            kalla: 'svepet', senast: null, idag,
            vag: { mal: 'ankare', id: `niva-${a.contract_id}`, text: 'Förbrukning per nivå' },
          }, 'kort')
          : html`<p class="tomt" data-falt="olast" style="margin:10px 16px 2px;padding:.6rem .8rem;font-size:13px">Svepets
              tröskelrad kunde inte läsas, så inget tröskellarm visas. Att inget larm står här betyder "vi vet
              inte", inte att avtalet ligger under sina trösklar.</p>`)
        : (larm.length === 0
          ? verifieratTomt('troskel_inga_larm', {
            mening: 'Ingen av avtalets trösklar är passerad.',
            forklaring: 'Trösklarna är avtalets egna och prövas av svepet, aldrig av den här sidan.',
            vag: { mal: 'ankare', id: `niva-${a.contract_id}`, text: 'Förbrukning per nivå' },
          }, 'kort')
          : html`<ul style="margin:10px 16px 2px;padding-left:20px;font-size:13px">
              ${larm.map((l) => html`<li style="margin-bottom:3px">${larmtext(l, utfall.trosklar)}</li>`)}
            </ul>`)}
      ${utfall === null
        ? ''
        : html`${troskelregel(utfall.trosklar)}${utanEgenRamLista(utfall.utan_egen_ram)}`}
      ${farskhetsrad([troskelnsFarskhet(t, idag, null)])}
    </div>
  </section>`;
}

/**
 * Kostnaderna: de bundna och de föreslagna men obundna (Story 1.8).
 *
 * Beloppet är redovisningens eget (`amount`); ett obokfört kvitto står som
 * ej bokförd i stället för ett tal. Ett förslag visar aldrig en beslutad del.
 */
function beloppForKostnad(k: { status: string; total_ore: number }): Raw {
  return k.status === 'booked' ? amount(k.total_ore) : html`<span class="muted">ej bokförd</span>`;
}

function kostnadspanel(companyId: string, a: Avtalspengar, idag: string): Raw {
  const obundna = a.obundna_kostnader.varde ?? [];
  const bundna = a.kostnader.varde ?? [];
  // Story 6.1: läget avgör, aldrig bara lästiden (FR-22).
  const lastText = (v: Lasvarde<unknown>): string => (v.lage !== 'last'
    ? 'kunde inte läsas'
    : (v.last_nar === null ? 'lästid saknas' : direktFarskhet({ kalla: v.kalla, last_nar: v.last_nar }, idag)));
  if (bundna.length === 0 && obundna.length === 0) {
    return verifieratTomt('kostnader_inga', {
      mening: 'Ingen kostnad är bunden till avtalet.',
      forklaring: 'En kostnad hamnar här när ett bokfört kvitto binds till en avtalsdel. Bindningen görs genom kön, '
        + 'efter ditt godkännande — aldrig på den här sidan.',
      vag: { mal: 'kvittona', bolag: companyId, text: 'Öppna kvittona' },
    }, 'sida');
  }
  const total = a.kostnadstotal.varde;
  const id = `kostnader-${a.contract_id}`;
  // Story 6.1: allt panelen ritar står i ett värdeblock, i samma form som
  // Kontraktets paneler. Färskhetsraderna fanns redan, en per källa.
  return html`<section class="panel" aria-labelledby="${id}" style="margin-top:14px">
    <div class="panel__head"><h2 id="${id}">Kostnaderna</h2></div>
    <div class="panel__body">
    <div class="table-wrap" style="margin:10px 0 4px"><table>
      <thead><tr><th>Datum</th><th>Leverantör</th><th>Avtalsdel</th><th class="num">Belopp</th><th>Läst</th></tr></thead>
      <tbody>${bundna.map((k) => html`<tr class="pengarad">
        <td class="code">${k.datum}</td>
        <td>${k.leverantor ?? saknatFalt('Ingen leverantör')}</td>
        <td><span class="code">${k.kod}</span>${k.oplanerad ? html` ${chip('Oplanerad', 'warn', '!')}` : ''}</td>
        <td class="num">${beloppForKostnad(k)}</td><td>${lastText(a.kostnader)}</td></tr>`)}
      ${obundna.map((k) => html`<tr class="pengarad">
        <td class="code">${k.datum}</td>
        <td>${k.leverantor ?? saknatFalt('Ingen leverantör')}</td>
        <td>${chip('Obunden', 'muted', '○')}</td>
        <td class="num">${beloppForKostnad(k)}</td><td>${lastText(a.obundna_kostnader)}</td></tr>`)}
      </tbody></table></div>
    ${bundna.length > 0 ? lasvardesFarskhet(a.kostnader, 'bundna kostnader', idag) : ''}
    ${total ? html`<p style="margin:8px 16px">Kostnader totalt, bokfört: ${amount(total.bokfort_ore)}, varav obundet ${amount(total.varav_obundet_ore)}.
      ${total.ej_bokforda > 0 ? `${total.ej_bokforda} ${total.ej_bokforda === 1 ? 'kostnad är' : 'kostnader är'} ej bokförd${total.ej_bokforda === 1 ? '' : 'a'} och ingår inte i summan.` : ''}
      ${lasvardesdel(a.kostnadstotal, 'kostnadstotalen', idag)}.</p>` : html`<p style="margin:8px 16px">Kostnadstotalen kunde inte läsas.</p>`}
    ${bundna.some((k) => k.oplanerad)
      // Samma mening som kvittolistan bär: en chip ingen kan tyda är ingen
      // märkning, och två olika förklaringar vore två olika märkningar.
      ? html`<p class="muted" style="font-size:12.5px;margin:8px 16px 0">Oplanerad = kostnaden fanns inte i uppdragets avtalade omfattning när den bands till avtalsdelen. Den räknas separat, aldrig som planerad.</p>`
      : ''}
    ${obundna.length > 0
      ? html`<p class="muted" style="font-size:12.5px;margin:8px 16px 0">Obunden = kostnaden är föreslagen för uppdraget, men ingen bindning till en avtalsdel är godkänd. Den ingår i uppdragets kostnader utan avtalsdel.</p>
        ${lasvardesFarskhet(a.obundna_kostnader, 'obundna kostnader', idag)}`
      : ''}
    </div>
  </section>`;
}

function pengasida(companyId: string, u: Uppdragspengar, idag: string): Raw {
  const p = u.uppdrag;
  const bas = `/app/c/${companyId}/projects/${p.project_id}`;
  const flera = u.avtal.length > 1;
  return html`<div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Pengarna</h1>
      <p class="lede">Uppdrag ${String(p.number)} · ${entityLink(companyId, 'project', p.project_id, p.name)}${
        p.customer_name ? html` · ${entityLink(companyId, 'customer', p.customer_id, p.customer_name)}` : ''}.
        Hur ligger vi mot ram — i timmar, kronor och enskilda kostnader?</p></div>
      <div class="actions">${p.status === 'active' ? chip('Aktivt', 'ok') : chip('Stängt', 'muted')}
        <a class="btn btn--ghost btn--sm" href="${bas}/laget">← Läget</a></div></div>
    ${subnav(companyId, p.project_id, 'pengarna')}
    <p class="muted" style="margin:0 0 4px;font-size:13px">Varje tal på sidan är LÄST: taket ur husets
      takberäkning, prognosens läge ur svepets cache, beloppen ur redovisningen. Sidan visar inget
      prognosdatum och ingen kurva innan prognosregeln är införd, och räknar ingen egen takt, ingen egen
      prognos och ingen färdigställandegrad.</p>
    ${flera ? ofordeladUppdrag(u.ofordelad, idag) : ''}
    ${u.avtal.map((a) => html`${flera ? html`<h2 style="margin:22px 0 0">${a.contract_name}</h2>` : ''}
      ${rampanel(a, bas, idag)}
      ${nivapanel(a, idag)}
      ${troskelpanel(a, idag)}
      ${kostnadspanel(companyId, a, idag)}`)}`;
}

viewRouter.get('/c/:companyId/projects/:projectId/pengarna', pageFor('projects', 'Pengarna',
  async (client, companyId, req) => {
    const projectId = parseApprovalId(req.params.projectId);
    const idag = new Date().toLocaleDateString('sv-SE');
    return pengasida(companyId, await lasUppdragspengar(client, companyId, { project_id: projectId }), idag);
  }, uppdragsmarkering(true)));

// ---------------------------------------------------------------------------
// Uppdragsytan S10.5, våg 7: RAPPORTERNA (FR-17, FR-20; 1E Del 5)
//
// Bedömningarna fanns redan — men bara som en tabell under formuläret som sätter
// nästa. Historien om ett uppdrag lästes alltså på den sida där man ändrar den,
// i sex kolumner som är byggda för att jämföras rad mot rad. Rapporterna ger
// samma rader en egen läsyta där varje bedömning är en POST man kan stanna vid.
// Fem beslut styr sidan:
//
//  1. **En läsväg, inte två.** Posterna kommer ur `bedomningshistorik` — exakt
//     den funktion Bedömningssidan läser — och de frysta talen renderas av
//     `frystCell`, exakt samma komponent. Ingen egen fråga, ingen egen sortering
//     och ingen andra frysningslogik: de två hemmen KAN inte glida isär, för det
//     finns bara en kod att glida med.
//  2. **Bedömningssidans historiktabell står kvar.** Att flytta hit den vore en
//     ändring utöver överlämningen (Davids svarsregel 1). Dubbleringen hanteras
//     alltså av delad kod, inte av att den ena ytan tas bort.
//  3. **Post, inte tabellrad.** Perioden står i husets `.log-when`-kolumn — en
//     mono-axel ögat kan löpa nedför — och omdömet till höger: läget först,
//     människans egna ord näst, de frysta talen under dem och tidpunkten sist.
//     En tabell tvingar fram jämförelse mellan rader; här läses en bedömning i
//     taget, vilket är hur ett omdöme faktiskt läses. `.log` är husets egen
//     kronologikomponent (revisionsloggen, notiserna) — ingen ny klass.
//  4. **Talen är radens, aldrig dagens (FR-20).** `frystCell` rör aldrig
//     källorna: NULL säger *Satt innan underlaget frystes* i stället för att en
//     nolla ska se ut som ett underlag.
//  5. **Ren läsvy.** Inget formulär och ingen knapp: bedömningen sätts där den
//     alltid satts, och friktionen mellan de tre lägena (FR-17) är därmed
//     oförändrad — samma klick, samma storlek, ingen bekräftelseruta på rött som
//     saknas på grönt.
// ---------------------------------------------------------------------------

/**
 * En bedömning som en post. Ordningen är läsningens: VAD sa vi (läget), VARFÖR
 * (kommentaren), på vilket underlag (de frysta talen) — och när.
 */
function bedomningspost(b: Bedomningsrad & { avtalsnamn: string }, flera: boolean): Raw {
  return html`<div class="log-row" style="align-items:start">
    ${/* Perioden bryts på två rader: 168px mono rymmer ett datum, inte två. */ ''}
    <div class="log-when">${b.period_start}<br>– ${b.period_slut}</div>
    <div>
      <div class="log-what">${bedomningsmarke(b.lage)}
        ${flera ? html`<span class="muted" style="font-size:12.5px">${b.avtalsnamn}</span>` : ''}</div>
      ${/* Människans egna ord är postens huvudtext — allt annat är omständigheter. */ ''}
      <p style="margin:7px 0 0;font-size:14px">${b.kommentar
        ?? html`<span class="muted">Ingen kommentar skrevs — bara läget sattes.</span>`}</p>
      <div style="margin-top:7px">${frystCell(b)}</div>
      <p class="muted" style="margin:7px 0 0;font-size:12px">Satt <span class="code">${b.created_at.slice(0, 16)}</span>
        ${b.satt_av_manniska ? '' : html` ${chip('Ej satt av människa', 'warn', '!')}`}</p>
    </div>
  </div>`;
}

function rapportersida(companyId: string, u: Bedomningshistorik, idag: string): Raw {
  const bas = `/app/c/${companyId}/projects/${u.projekt.id}`;
  const flera = u.avtal.length > 1;
  const senaste = u.historik[u.historik.length - 1];
  return html`<div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Rapporterna</h1>
      <p class="lede">Uppdrag ${String(u.projekt.number)} · ${entityLink(companyId, 'project', u.projekt.id, u.projekt.name)}.
        Vad har vi sagt om uppdraget, när sa vi det — och vilka tal vilade omdömet på?</p></div>
      <div class="actions">${bedomningsmarke(senaste?.lage ?? null)}
        <a class="btn btn--ghost btn--sm" href="${bas}/laget">← Läget</a></div></div>
    ${subnav(companyId, u.projekt.id, 'rapporterna')}
    ${
      u.avtal.length === 0
        ? saknasIUnderlaget('inget_avtal', {
          mening: 'Uppdraget har inget avtal ännu.',
          forklaring: 'Bedömningen sätts mot avtalet — det är där det står vad som lovats, och utan det finns ingen '
            + 'rapport att läsa.',
          vag: { mal: 'sida', bas, sida: 'avtal', text: 'Läs in avtalet' },
        }, 'sida')
        : u.historik.length === 0
          ? verifieratTomt('rapporterna_ingen_bedomning', {
            mening: 'Ingen bedömning satt ännu.',
            forklaring: 'Tomheten betyder att ingen ännu svarat på om uppdraget håller — inte att det gör det. Den '
              + 'första bedömningen blir uppdragets utgångsläge och står här efteråt.',
            vag: { mal: 'sida', bas, sida: 'bedomning', text: 'Bedömning' },
          }, 'sida')
          : html`<p class="muted" style="margin:0 0 10px;font-size:13px">Äldst först — listan läses som en berättelse
              om uppdraget. Talen i varje post är de som frystes när bedömningen sattes; de räknas aldrig om, hur mycket
              källorna än ändras efteråt. Raderna går bara att lägga till: databasen ger varken ändra eller ta bort på
              dem. En ny bedömning sätts på <a href="${bas}/bedomning">Bedömning</a>.</p>
            <section class="log" aria-label="Bedömningar i kronologisk ordning">
              ${/* Story 6.1: färskheten FÖRST i loggen, före den första posten:
                    sist hade den hamnat i den sista postens utsnitt, med en
                    lästid som byter minut mellan två renderingar. */ ''}
              ${lasvardesFarskhet(u.varde, 'bedömningarna', idag)}
              ${u.historik.map((b) => bedomningspost(b, flera))}
            </section>`
    }`;
}

viewRouter.get('/c/:companyId/projects/:projectId/rapporterna', pageFor('projects', 'Rapporterna',
  async (client, companyId, req) => {
    const projectId = parseApprovalId(req.params.projectId);
    const idag = new Date().toLocaleDateString('sv-SE');
    return rapportersida(companyId, await bedomningshistorik(client, companyId, projectId), idag);
  }, uppdragsmarkering(true)));

// ---------------------------------------------------------------------------
// Uppdragsytan S10.10, beslut #189: DOKUMENTEN (FR-43, FR-22, FR-23, FR-35)
//
// Davids ord 28/9: senaste versionen av varje underlag ska vara direkt
// tillgänglig ur projektytan, och all dokumentation som inte är raderad ska gå
// att se. I dag hittas den genom att leta i Drive. Sex beslut styr sidan:
//
//  1. **Sidan räknar och grupperar INGENTING.** Familjerna, ordningen och
//     mapparna kommer ur `lasDokumentforteckning`, alltså ur samma svar som MCP
//     och REST läser (FR-23). Kunde sidan gruppera själv hade den kunnat visa
//     något åtgärden inte svarar — och då vet ingen vilken av dem som har rätt.
//  2. **Senaste versionen är RADEN, tidigare versioner är ett veck.** Det man
//     kommer hit för är att öppna det senaste underlaget med ett klick; historien
//     är svaret på en annan, ovanligare fråga. Därför ligger den i en hopfälld
//     `<details>` och inte i en andra kolumn: progressiv disclosure är husets
//     mönster (CSP `script-src 'none'`, alltså noll JavaScript), och en lista där
//     varje version är en likvärdig rad hade gjort "vilken är senaste?" till en
//     läsuppgift igen.
//  3. **Mappen är källsystemets indelning och behålls.** En platt lista hade varit
//     kortare men ljugit: samma filnamn i två mappar ÄR två underlag, och var en
//     handling ligger är en del av vad den är. Roten heter "Mappens rot" — inte
//     ett tomt rubrikled.
//  4. **Färskhet per källa, aldrig en sidstämpel (FR-35).** `.farskhet`-raden bär
//     förteckningens lästidpunkt — inte renderingens — med datumet framför när
//     den inte är i dag. Har förteckningen aldrig lästs säger sidan det, i stället
//     för att låta en tom mapp se ut som ett svar (lärdom 7). Valvets avsnitt bär
//     sin egen rad, "läst ur valvet": dess rader är lästa ur valvet och inte ur
//     Drive, och panelens rad hade annars sagt fel källa om dem (Story 9.1).
//     Saknat manifest visar i stället valvets orsak och lästid, aldrig en Drive-läsning (Story 9.2).
//  5. **Talet överst stämmer med sidans egna rubriker.** "N dokument i M mappar"
//     räknar valvet som EN plats, för det är en plats på sidan: den som misstror
//     talet kan räkna `<h2>`-rubrikerna och få samma svar.
//  6. **Ingen ny klass och ingen ny komponent.** Husets `.panel`, `.log`,
//     `.log-when`, `.log-what`, `.chip`, `.muted` och `.farskhet` bär hela ytan —
//     en egen "dokumentlista" hade blivit ett andra formspråk i samma hus.
//     `designparitet.py` räknar klasser; igenkänningen är hela poängen.
// ---------------------------------------------------------------------------

interface Dokumentunderlag {
  projekt: { id: string; number: number; name: string };
  forteckning: Dokumentforteckning;
}

/**
 * Förteckningen läst genom SAMMA tjänstefunktion som `las_dokumentforteckning`
 * (FR-23) — samma mönster som kontrakts- och leveransytan. Vyn har alltså ingen
 * egen fråga mot databasen.
 */
async function dokumentunderlag(
  client: PoolClient, companyId: string, projectId: string,
): Promise<Dokumentunderlag> {
  const projekt = await getProject(client, companyId, projectId) as { id: string; number: number; name: string };
  return {
    projekt,
    forteckning: await lasDokumentforteckning(client, companyId, { project_id: projectId }),
  };
}

/** Källans datum, i `sv-SE`. Saknas det står det som saknat — aldrig som i dag. */
const dokumentdatum = (r: Dokumentrad): Raw =>
  r.andrad === null
    ? saknatFalt('Utan datum')
    : html`${new Date(r.andrad).toLocaleDateString('sv-SE')}`;

/**
 * En dokumentrad: datumet till vänster, handlingen som länk till höger.
 *
 * `target="_blank" rel="noopener"` — handlingen bor i sitt källsystem (ADR-4) och
 * ska öppnas där utan att lämna ytan man letade från. `noopener` är inte pynt:
 * utan det får den öppnade sidan en referens tillbaka till vårt fönster.
 */
function dokumentrad(r: Dokumentrad, veck: Raw = html``): Raw {
  return html`<div class="log-row" style="align-items:start">
    <div class="log-when">${dokumentdatum(r)}</div>
    ${/* `min-width:0` + `overflow-wrap` är inte pynt: ett filnamn utan mellanslag
          (och de finns i Drive) spränger annars rutnätets andra kolumn på telefon. */ ''}
    <div style="min-width:0;overflow-wrap:anywhere"><div class="log-what"><a href="${r.lank}" target="_blank" rel="noopener">${r.namn}</a></div>${veck}</div>
  </div>`;
}

/** "2 tidigare versioner" — och "1 tidigare version" när det är en. */
const tidigareEtikett = (n: number): string =>
  `${String(n)} tidigare version${n === 1 ? '' : 'er'}`;

/** En familj: senaste versionen som rad, historien som ett veck under den. */
const familjerad = (f: Dokumentfamilj): Raw =>
  dokumentrad(f.senaste, f.tidigare.length === 0 ? html`` : html`<details style="margin-top:2px">
      <summary class="muted" style="font-size:12.5px;cursor:pointer;padding:2px 0">${tidigareEtikett(f.tidigare.length)}</summary>
      ${f.tidigare.map((r) => dokumentrad(r))}
    </details>`);

/**
 * En mapp med sina familjer. Roten har ett namn, inte ett tomt rubrikled.
 * `sist` ritas efter listan — valvets färskhetsrad, när avsnittet har en egen
 * källa.
 */
function mappavsnitt(rubrik: string, id: string, familjer: readonly Dokumentfamilj[], sist: Raw = html``): Raw {
  return html`<section aria-labelledby="${id}">
    ${/* Mappvägen kan vara lång (`01_Kunder/ILT - Education/Fas 2`) — den bryts
          i stället för att skjuta ut sidan. Typskalan är kanons, aldrig egen. */ ''}
    <h2 id="${id}" style="margin:22px 0 8px;overflow-wrap:anywhere">${rubrik}</h2>
    <div class="log">${familjer.map(familjerad)}</div>
    ${sist}
  </section>`;
}

/**
 * Talet överst. Valvet räknas som en plats — se beslut 5: räkningen ska stämma
 * med de rubriker sidan faktiskt ritar.
 */
function forteckningsrubrik(f: Dokumentforteckning): string {
  const platser = f.mappar.length + (f.valv.length > 0 ? 1 : 0);
  return `${String(f.antal)} dokument i ${String(platser)} ${platser === 1 ? 'mapp' : 'mappar'}`;
}

function dokumentsida(companyId: string, u: Dokumentunderlag, idag: string): Raw {
  const bas = `/app/c/${companyId}/projects/${u.projekt.id}`;
  const f = u.forteckning;
  const manifestSaknas = f.orsak === 'manifest_saknas';
  const aldrigLast = f.last_nar === null && f.antal === 0;
  return html`<div class="page-head"><div>${eyebrow('Uppdrag')}<h1>Dokumenten</h1>
      <p class="lede">Uppdrag ${String(u.projekt.number)} · ${entityLink(companyId, 'project', u.projekt.id, u.projekt.name)}.
        Vilka underlag hör till uppdraget, var ligger de — och vilken är senaste versionen?</p></div>
      <div class="actions">${
        manifestSaknas ? chip('Manifest saknas', 'warn', '○')
          : aldrigLast ? chip('Inte läst än', 'warn', '○')
          : f.antal === 0 ? chip('Tom mapp', 'muted', '○')
            : chip(`${String(f.antal)} dokument`, 'muted')}
        <a class="btn btn--ghost btn--sm" href="${bas}">← Uppdraget</a></div></div>
    ${subnav(companyId, u.projekt.id, 'dokumenten')}
    <section class="panel" aria-labelledby="dok-oversikt">
      <div class="panel__head"><h2 id="dok-oversikt">${
        f.antal === 0 ? 'Projektets dokument' : forteckningsrubrik(f)}</h2>
        ${f.rot === null
          ? ''
          : html`<a class="btn btn--ghost btn--sm" href="${f.rot.lank}" target="_blank" rel="noopener">Öppna mappen i Drive</a>`}</div>
      <div class="panel__body">
        ${/* Tomhetens grammatik (FR-22): "vi vet inte" och "det finns inget" är
              två olika besked, och en gemensam nolla hade sagt det senare om det
              första. */ ''}
        ${manifestSaknas
          ? ofullstandigtUnderlag('dokumenten_manifest_saknas', {
            mening: 'Förteckningen visas inte: manifest saknas — förteckningen räknas inte om.',
            forklaring: 'Uppdraget finns i redovisningen men har inget manifest i valvet, så Hermes vet inte vilken mapp som är uppdragets. Det är ett driftfel, inte en uppgift för dig.',
            kalla: 'valvet', senast: f.last_nar, idag,
            vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Kontraktet' },
          }, 'kort')
          : aldrigLast
          ? ofullstandigtUnderlag('dokumenten_aldrig_last', {
            mening: 'Förteckningen har inte lästs än — Hermes läser projektets mappar varje timme.',
            kalla: 'Drive', senast: null, idag,
            vag: { mal: 'sida', bas, sida: 'kontraktet', text: 'Kontraktet' },
          }, 'kort')
          : f.antal === 0
            ? verifieratTomt('dokumenten_tom_mapp', {
              mening: 'Mappen är tom i Drive.',
              vag: f.rot === null
                ? { mal: 'sida', bas, sida: 'kontraktet', text: 'Kontraktet' }
                : { mal: 'drive', lank: f.rot.lank, text: 'Öppna mappen i Drive' },
            }, 'kort')
            : html`<p class="muted" style="margin:10px 16px 4px;font-size:13px">Senaste versionen står som rad;
                äldre versioner av samma underlag ligger hopfällda under den. Länkarna öppnar handlingen i sitt
                källsystem i en ny flik — appen visar aldrig innehållet, bara var det finns.</p>`}
        ${manifestSaknas || f.last_nar === null ? '' : farskhetsrad([`läst ur Drive ${farskhetstid(f.last_nar, idag)}`])}
      </div>
    </section>
    ${f.mappar.map((m, i) => mappavsnitt(m.sokvag === '' ? 'Mappens rot' : m.sokvag, `mapp-${String(i)}`, m.familjer))}
    ${f.valv.length === 0 ? '' : mappavsnitt('I valvet', 'mapp-valv', f.valv,
      f.last_nar === null ? html`` : farskhetsrad([`läst ur valvet ${farskhetstid(f.last_nar, idag)}`]))}`;
}

viewRouter.get('/c/:companyId/projects/:projectId/dokumenten', pageFor('projects', 'Dokumenten',
  async (client, companyId, req) => {
    const projectId = parseApprovalId(req.params.projectId);
    // Samma form som `.farskhet`-raden jämför mot: datumet står framför tiden
    // bara när lästidpunkten INTE är i dag (FR-35).
    const idag = new Date().toLocaleDateString('sv-SE');
    return dokumentsida(companyId, await dokumentunderlag(client, companyId, projectId), idag);
  }, uppdragsmarkering(true)));

// ---------------------------------------------------------------------------
// Tid (PRD_TIDSRAPPORTERING story 4): ofakturerad godkänd tid, stillastående
// uppdrag och avtalsförbrukning — samma tjänstefunktioner som de tre actionsen.
//
// Sidan finns därför att juli- och augustifelet inte gick att SE. Talen fanns i
// databasen hela tiden; det som saknades var en yta där de står utan att någon
// ställt frågan. Därför leder sidan med två tal och inte med fyra: hur mycket
// ligger ofakturerat, och hur länge har det legat. Åldern är det som gör
// beloppet till ett problem.
//
// Tabellen är EN tabell i tre nivåer (kund → uppdrag → avtalsdel) och inte tre
// tabeller: sammanhanget mellan kunden, uppdraget och avtalsdelen ÄR svaret.
// Betalningskolumnerna hänger på kundraden, och på nivåerna under står de som
// tankstreck — samma märke som resten av huset använder för "inget värde här",
// aldrig en nolla som ser ut som ett mätvärde.
// ---------------------------------------------------------------------------

/** Hela dagar mellan två ISO-datum. Rapporten räknar ålder mot sitt skärdatum. */
const dagarMellan = (fran: string, till: string): number =>
  Math.round((Date.parse(till) - Date.parse(fran)) / 86_400_000);

/** Åldern på den äldsta ofakturerade posten. Färgen är hela poängen. */
function alderChip(dagar: number): Raw {
  if (dagar >= 60) return chip(`${dagar} dagar`, 'neg', '!');
  if (dagar >= 30) return chip(`${dagar} dagar`, 'warn', '!');
  return chip(`${dagar} dagar`, 'muted');
}

const takstatusChip = (status: CapStatusLabel): Raw =>
  status === 'över tak' ? chip('Över tak', 'neg', '!')
    : status === '80–100 %' ? chip('80–100 %', 'warn', '!')
    : status === 'under 80 %' ? chip('Under 80 %', 'ok', '✓')
    : chip('Vet ej', 'muted');

// ---------------------------------------------------------------------------
// Snabbregistrering och redigering av tid (story 5, PRD §4 F1 + §9.5).
//
// Rapporterna i story 4 gjorde tiden SYNLIG. Det som fortfarande saknades var
// vägen att skriva och rätta den utan AI: en tidpost gick att registrera bara
// via en action, och en felskriven post gick inte att laga någonstans i vyn.
// En vy som visar men inte kan rätta är ingen reserv — det är en rapport.
//
// Tre beslut styr ytan:
//
//  1. **Formuläret ligger överst, före talen.** Registreringen är det man
//     kommer hit för flera gånger om dagen; rapporten läser man en gång i
//     veckan. Det som görs ofta ska stå först och vara en rad högt.
//  2. **Regeln står utskriven vid fältet.** "1,5 = 1 h 30 min · 45 = 45 min"
//     är villkoret för att parserregeln (< 10 = timmar) fick gälla: en tolkning
//     som användaren inte kan förutsäga är en fälla, inte en genväg. Kvittot
//     efter registreringen visar dessutom den TOLKADE tiden i hh:mm, så en
//     feltolkning syns på sekunden i stället för på fakturan.
//  3. **Ingen ny komponent.** Husets `.field`-rad, `.panel`, `.log` och
//     `.chip` bär hela ytan. En egen "snabbregistreringsvidget" hade blivit ett
//     andra formspråk i samma hus — och det är just igenkänningen som gör att
//     handgreppet tar tio sekunder.
// ---------------------------------------------------------------------------

/** En valbar avtalsdel i formulären: den GÄLLANDE versionens id, som tjänsten kräver. */
interface Delval { part_id: string; project_id: string; project_name: string; label: string }

interface Snabbunderlag {
  projekt: { id: string; number: number; name: string }[];
  delar: Delval[];
  /** Förvalt uppdrag (projektsidan) — null på /tid, där man väljer i listan. */
  valtProjekt: string | null;
  idag: string;
}

/**
 * Det formuläret behöver veta. Avtalsdelarna hämtas ur `listContracts` och inte
 * ur en egen fråga: det är samma lista, med samma "gällande version"-regel, som
 * `log_time` validerar emot. En egen SELECT här hade kunnat erbjuda ett id som
 * tjänsten sedan vägrar.
 */
async function snabbunderlag(
  client: PoolClient, companyId: string, projectId: string | null,
): Promise<Snabbunderlag> {
  const projekt = (await listProjects(client, companyId, { status: 'active' })) as unknown as
    { id: string; number: number; name: string }[];
  const avtal = (await listContracts(client, companyId, projectId ? { project_id: projectId } : {})) as unknown as {
    project_id: string; project_name: string;
    parts: { part_id: string; code: string; name: string; active: boolean }[];
  }[];
  const delar = avtal.flatMap((a) => a.parts
    .filter((d) => d.active)
    .map((d) => ({
      part_id: d.part_id, project_id: a.project_id, project_name: a.project_name,
      label: `${d.code} · ${d.name}`,
    })));
  return { projekt, delar, valtProjekt: projectId, idag: new Date().toISOString().slice(0, 10) };
}

/**
 * Tidsfältet med sin regel. Hjälptexten är kopplad med `aria-describedby` och
 * inte bara placerad under fältet — en skärmläsare ska höra regeln när fältet
 * får fokus, annars gäller den bara för den som ser.
 */
function tidsfalt(
  id: string, namn: string, etikett: string, varde: string,
  opts: { required?: boolean; bredd?: string; hjalpId?: string } = {},
): Raw {
  // Hjälptexten skrivs EN gång per formulär; båda tidsfälten pekar på den. En
  // aria-describedby som pekar på ett id som inte finns är tyst för alla.
  return html`<label class="field" style="margin:0;flex:0 1 ${opts.bredd ?? '132px'}"><span>${etikett}</span>
    <input type="text" name="${namn}" id="${id}" value="${varde}" maxlength="20" placeholder="1,5"
      autocomplete="off" aria-describedby="${opts.hjalpId ?? id}-hjalp"${opts.required ? html` required` : ''}></label>`;
}

const tidsregeln = (id: string): Raw =>
  html`<p id="${id}-hjalp" class="muted" style="flex:1 1 100%;margin:0;font-size:12px">${TIDSHJALP}</p>`;

/** Avtalsdelsväljaren. Grupperad per uppdrag när flera uppdrag kan väljas. */
function avtalsdelsvaljare(u: Snabbunderlag, valt: string | null, kravs: boolean): Raw {
  const option = (d: Delval): Raw =>
    html`<option value="${d.part_id}"${valt === d.part_id ? html` selected` : ''}>${d.label}</option>`;
  const grupper = [...new Set(u.delar.map((d) => d.project_id))];
  // Uppdraget står i optgroup-etiketten när flera kan väljas: delen MÅSTE höra
  // till uppdraget (annars 400 contract_part_project_mismatch), och det ska gå
  // att se i listan i stället för att upptäckas efter klicket.
  return html`<label class="field" style="margin:0;flex:1 1 190px"><span>Avtalsdel${
      kravs ? '' : html` <span class="muted" style="font-weight:400">· ${u.valtProjekt === null ? 'ur samma uppdrag' : 'om avtalet har en'}</span>`
    }</span>
    <select name="contract_part_id"${kravs ? html` required` : ''}>
      ${kravs ? html`<option value="">Välj avtalsdel …</option>` : html`<option value="">Ingen avtalsdel</option>`}
      ${u.valtProjekt !== null || grupper.length <= 1
        ? u.delar.map(option)
        : grupper.map((pid) => html`<optgroup label="${u.delar.find((d) => d.project_id === pid)!.project_name}">
            ${u.delar.filter((d) => d.project_id === pid).map(option)}</optgroup>`)}
    </select></label>`;
}

/**
 * Snabbformuläret: en rad, en knapp. Uppdraget är förvalt (och dolt) på
 * projektsidan — där är frågan aldrig VILKET uppdrag.
 */
function snabbformular(companyId: string, back: string, u: Snabbunderlag): Raw {
  if (u.projekt.length === 0 && u.valtProjekt === null) {
    return html`<div class="empty" style="margin:16px 0"><div class="big">Inget aktivt uppdrag att skriva tid på</div>
      <a href="/app/c/${companyId}/projects">Skapa ett uppdrag</a> först — tid hör alltid till ett uppdrag.</div>`;
  }
  // Avtalsdelen är obligatorisk exakt när uppdraget HAR aktiva delar. På /tid
  // kan olika uppdrag ha olika svar, så kravet ställs där det vet: i tjänsten
  // (400 contract_part_required). Att markera fältet required i webbläsaren när
  // det bara ibland är sant hade hindrat en giltig registrering.
  const delKravs = u.valtProjekt !== null && u.delar.length > 0;
  return html`<h2 style="margin:18px 0 8px">Registrera tid</h2>
    <form method="post" action="/app/c/${companyId}/tid/registrera"
      style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin:0 0 6px">
      <input type="hidden" name="back" value="${back}">
      ${u.valtProjekt !== null
        ? html`<input type="hidden" name="project_id" value="${u.valtProjekt}">`
        : html`<label class="field" style="margin:0;flex:1 1 190px"><span>Uppdrag</span>
            <select name="project_id" required>
              ${u.projekt.map((p) => html`<option value="${p.id}">${p.number} · ${p.name}</option>`)}
            </select></label>`}
      ${u.delar.length > 0 ? avtalsdelsvaljare(u, null, delKravs) : ''}
      ${tidsfalt('snabbtid', 'duration', 'Tid', '', { required: true })}
      <label class="field" style="margin:0;flex:2 1 220px"><span>Beskrivning</span>
        <input type="text" name="description" required maxlength="300" placeholder="T.ex. Genomgång av testfall"></label>
      <label class="field" style="margin:0;flex:0 1 150px"><span>Datum</span>
        <input type="date" name="work_date" required value="${u.idag}"></label>
      <button class="btn btn--primary" type="submit" style="flex:0 0 auto">Registrera tid</button>
      ${tidsregeln('snabbtid')}
    </form>`;
}

/** Kvittot efter en registrering eller rättelse: tolkad tid, och takets besked. */
function tidsnotiser(req: Request): Raw {
  const varning = req.query.varning;
  return html`${felNotis(req)}${klarNotis(req)}${
    typeof varning === 'string' && varning
      ? html`<p class="notice" style="background:var(--ai-weak);color:var(--ink);border-color:var(--ai-line)">
          ${chip('Avtalstak', 'warn', '!')} ${varning}</p>`
      : ''
  }`;
}

/** Taket som text: avtalet kan skriva det i timmar, i kronor eller i båda. */
function takText(capHours: number | null, capAmountOre: number | null): Raw {
  const delar: Raw[] = [];
  if (capHours !== null) delar.push(html`${String(capHours).replace('.', ',')} h`);
  if (capAmountOre !== null) delar.push(html`${amount(capAmountOre, { unit: false })}`);
  if (delar.length === 0) return amount(null);
  return html`${delar.map((d, i) => html`${i > 0 ? ' · ' : ''}${d}`)}`;
}

viewRouter.get('/c/:companyId/tid', pageFor('tid', 'Tid', async (client, companyId, req) => {
  const rapport = await unbilledTimeReport(client, companyId, {});
  const avtal = await contractUsageReport(client, companyId);
  const snabb = await snabbunderlag(client, companyId, null);
  const t = rapport.totals;
  const alder = t.oldest_work_date === null ? null : dagarMellan(t.oldest_work_date, rapport.to);
  // Betalningskolumnerna finns inte på uppdrags- och avtalsdelsnivå: de mäts
  // per kund. Tankstrecket säger det; en nolla hade ljugit.
  const utanVarde = html`<td class="num">${amount(null)}</td><td class="num">${amount(null)}</td>`;

  return html`<div class="page-head"><div>${eyebrow('Tid')}<h1>Ofakturerad tid</h1>
      <p class="lede">Godkänd och justerad tid som ännu inte ligger på någon faktura, per kund, uppdrag och avtalsdel — värderad med avtalets taxa (post → avtalsdel → avtal → uppdrag), t.o.m. <span class="code">${rapport.to}</span>.
      Kunder utan ofakturerad tid står inte här; deras obetalda fakturor finns i <a href="/app/c/${companyId}/receivables">kundreskontran</a>.</p></div></div>
    ${tidsnotiser(req)}
    ${snabbformular(companyId, `/app/c/${companyId}/tid`, snabb)}
    <div class="kpi-grid">
      ${kpiCell('Ofakturerat', amount(t.amount_ore))}
      ${kpiCell('Äldsta posten', alder === null
        ? html`<span class="muted">—</span>`
        : html`<span class="code">${t.oldest_work_date!}</span> ${alderChip(alder)}`)}
      ${kpiCell('Fakturerat, obetalt', amount(t.invoiced_unpaid_ore))}
      ${kpiCell(`Betalt sedan ${rapport.period_from}`, amount(t.paid_in_period_ore))}
    </div>
    ${
      alder !== null && alder >= 30
        ? html`<p class="lede" style="margin-top:12px">${chip('Ligger och väntar', 'neg', '!')}
            <span class="muted">Den äldsta ofakturerade posten är från ${t.oldest_work_date!} — ${alder} dagar sedan. Utfört arbete som inte fakturerats är inte en försening, det är en intäkt som ännu inte finns.</span></p>`
        : ''
    }

    <h2 style="margin-top:22px">Ofakturerad tid per kund</h2>
    ${
      rapport.customers.length === 0
        ? html`<div class="empty"><div class="big">Ingen ofakturerad tid</div>All godkänd tid t.o.m. ${rapport.to} ligger på en faktura. Nya poster dyker upp här så fort de godkänts.</div>`
        : html`<div class="table-wrap" tabindex="0" role="region" aria-label="Ofakturerad tid per kund"><table>
            <thead><tr><th>Kund, uppdrag och avtalsdel</th><th class="num">Poster</th><th class="num">Registrerat</th>
              <th class="num">Debiterbart</th><th class="num">Ofakturerat</th><th class="num">Fakturerat, obetalt</th>
              <th class="num">Betalt i perioden</th><th>Äldsta</th></tr></thead>
            <tbody>
              ${rapport.customers.map((k) => html`
                <tr>
                  <td><strong>${entityLink(companyId, 'customer', k.customer_id, k.customer_name)}</strong></td>
                  <td class="num">${k.entries}</td>
                  <td class="num">${hhmm(k.minutes)}</td>
                  <td class="num">${hhmm(k.billable_minutes)}</td>
                  <td class="num"><strong>${amount(k.unbilled_ore, { unit: false })}</strong></td>
                  <td class="num">${amount(k.invoiced_unpaid_ore, { unit: false })}${
                    k.invoiced_unpaid_buckets.d90_plus_ore > 0
                      ? html`<br>${chip('mer än 90 d förfallet', 'neg', '!')}`
                      : ''
                  }</td>
                  <td class="num">${amount(k.paid_in_period_ore, { unit: false })}</td>
                  <td class="code">${k.oldest_work_date ?? ''}</td>
                </tr>
                ${k.projects.map((p) => html`
                  <tr>
                    <td style="padding-left:34px">Uppdrag ${p.project_number} · ${entityLink(companyId, 'project', p.project_id, p.project_name)}</td>
                    <td class="num">${p.entries}</td>
                    <td class="num">${hhmm(p.minutes)}</td>
                    <td class="num">${hhmm(p.billable_minutes)}</td>
                    <td class="num">${amount(p.amount_ore, { unit: false })}</td>
                    ${utanVarde}
                    <td class="code">${p.oldest_work_date ?? ''}</td>
                  </tr>
                  ${p.parts.map((d) => html`
                    <tr>
                      <td style="padding-left:58px" class="muted">${d.code ? html`Avtalsdel ${d.code} · ${d.name ?? ''}` : 'Tid utan avtalsdel'}</td>
                      <td class="num">${d.entries}</td>
                      <td class="num">${hhmm(d.minutes)}</td>
                      <td class="num">${hhmm(d.billable_minutes)}</td>
                      <td class="num">${amount(d.amount_ore, { unit: false })}</td>
                      ${utanVarde}
                      <td class="code">${d.oldest_work_date ?? ''}</td>
                    </tr>`)}
                  ${p.proposal_entries > 0
                    ? html`<tr><td colspan="8" style="padding-left:34px">${chip(`${p.proposal_entries} förslag väntar`, 'ai')}
                        <a href="/app/c/${companyId}/projects/${p.project_id}">Granska i ${p.project_name}</a>
                        <span class="muted">— ett förslag räknas som antal, aldrig i beloppet.</span></td></tr>`
                    : ''}`)}`)}
              <tr class="subtot">
                <td>Summa</td>
                <td class="num">${t.entries}</td>
                <td class="num">${hhmm(t.minutes)}</td>
                <td class="num">${hhmm(t.billable_minutes)}</td>
                <td class="num">${amount(t.amount_ore, { unit: false })}</td>
                <td class="num">${amount(t.invoiced_unpaid_ore, { unit: false })}</td>
                <td class="num">${amount(t.paid_in_period_ore, { unit: false })}</td>
                <td class="code">${t.oldest_work_date ?? ''}</td>
              </tr>
            </tbody></table></div>`
    }

    <h2 style="margin-top:22px">Uppdrag som ligger still</h2>
    <p class="lede">Aktiva uppdrag utan en enda tidpost de senaste sju dagarna. Sidan säger ATT det ligger still — aldrig varför; det vet bara den som arbetar där.</p>
    ${
      rapport.idle.length === 0
        ? html`<div class="empty"><div class="big">Ingenting ligger still</div>Varje aktivt uppdrag har fått tid rapporterad den senaste veckan.</div>`
        : html`<div class="table-wrap" tabindex="0" role="region" aria-label="Uppdrag som ligger still"><table>
            <thead><tr><th>Uppdrag</th><th>Kund</th><th>Senaste tidpost</th><th>Stilla</th></tr></thead>
            <tbody>${rapport.idle.map((p) => html`<tr>
              <td>${entityLink(companyId, 'project', p.project_id, p.project_name)} <span class="code">${p.project_number}</span></td>
              <td>${entityLink(companyId, 'customer', p.customer_id, p.customer_name ?? '—')}</td>
              <td class="code">${p.last_work_date ?? ''}</td>
              <td>${p.last_work_date === null || p.days_idle === null
                ? chip('Ingen tid rapporterad', 'neg', '!')
                : alderChip(p.days_idle)}</td></tr>`)}
            </tbody></table></div>`
    }

    <h2 style="margin-top:22px">Avtalsförbrukning mot tak</h2>
    <p class="lede">Förbrukad tid per avtalsdel (godkänd, justerad och fakturerad) mot det tak som gäller i dag. Ett tak ingen bekräftat i avtalshandlingen redovisas som <em>vet ej</em> med förbrukningen bredvid — och varnar aldrig.</p>
    ${
      avtal.length === 0
        ? html`<div class="empty"><div class="big">Inga avtal registrerade</div>Lägg upp avtalet och dess faser (<span class="code">create_contract</span>, <span class="code">upsert_contract_part</span>) så står taken och förbrukningen här.</div>`
        : html`<div class="table-wrap" tabindex="0" role="region" aria-label="Avtalsförbrukning mot tak"><table>
            <thead><tr><th>Avtal och avtalsdel</th><th class="num">Förbrukat</th><th class="num">Belopp</th>
              <th class="num">Tak</th><th class="num">Andel</th><th>Status</th><th class="num">Ofakturerat i delen</th></tr></thead>
            <tbody>${avtal.map((d, i) => html`
              ${i === 0 || avtal[i - 1]!.contract_id !== d.contract_id
                ? html`<tr><td colspan="7"><strong>${d.contract_name}</strong>
                    <span class="muted">· ${entityLink(companyId, 'project', d.project_id, d.project_name)}${
                      d.customer_id ? html` · ${entityLink(companyId, 'customer', d.customer_id, d.customer_name)}` : ''
                    }</span></td></tr>`
                : ''}
              <tr>
                <td style="padding-left:${d.parent_code === null ? '34' : '58'}px">${d.code} · ${d.name}</td>
                <td class="num">${String(d.used_hours).replace('.', ',')} h</td>
                <td class="num">${amount(d.amount_ore, { unit: false })}</td>
                <td class="num">${takText(d.cap_hours, d.cap_amount_ore)}${d.cap_derived ? html` <span class="muted">(ur delarna)</span>` : ''}</td>
                <td class="num">${d.share === null ? amount(null) : html`${Math.round(d.share * 100)} %`}</td>
                <td>${takstatusChip(d.status)}</td>
                <td class="num">${amount(d.unbilled_amount_ore, { unit: false })}</td>
              </tr>`)}
            </tbody></table></div>`
    }
    <p class="muted" style="font-size:12.5px;margin-top:12px">Samma tal som <span class="code">unbilled_time_report</span>, <span class="code">idle_projects_report</span> och <span class="code">contract_usage_report</span> svarar — sidan och AI:n läser ur exakt samma funktioner, och styrvyns "ofakturerad tid" räknas numera likadant.</p>`;
}));

// ---------------------------------------------------------------------------
// Tidpostens egen sida: rättelse, underlag och historik.
// ---------------------------------------------------------------------------

/** Auditloggens handlingar med människans ord. Samma läsning som /audit. */
const TIDPOST_HANDELSE: Record<string, string> = {
  'time_entry.created': 'Registrerad',
  'time_entry.updated': 'Ändrad',
  'time_entry.link_attached': 'Underlag kopplat',
  'time_entry.link_removed': 'Underlag borttaget',
  'time_entry.contract_part_assigned': 'Klassad på avtalsdel',
  'time_entry.migrated_0062': 'Rättad av migrationen (0062)',
};

interface Tidhandelse {
  occurred_at: string;
  action: string;
  user_name: string | null;
  details: Record<string, unknown>;
}

/**
 * Historiken (F7). Samma tabell och samma läsning som revisionsloggens sida,
 * men filtrerad på posten — frågan "vem ändrade det här, och när?" ska besvaras
 * DÄR den ställs, inte genom att man letar i 200 rader på en annan sida.
 */
async function tidposthistorik(
  client: PoolClient, companyId: string, entryId: string,
): Promise<Tidhandelse[]> {
  const res = await client.query<Tidhandelse>(
    `SELECT a.occurred_at::text, a.action, a.details, u.name AS user_name
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.user_id
      WHERE a.company_id = $1 AND a.entity_type = 'time_entry' AND a.entity_id = $2
      ORDER BY a.id DESC LIMIT 100`,
    [companyId, entryId],
  );
  return res.rows;
}

/** Vad som faktiskt ändrades, ur auditradens details. Tomt när inget mätbart står där. */
function handelseDetalj(h: Tidhandelse): Raw | '' {
  const d = h.details;
  const tal = (k: string): number | null => (typeof d[k] === 'number' ? d[k] as number : null);
  const bitar: Raw[] = [];
  const franStatus = typeof d.fran_status === 'string' ? d.fran_status : null;
  const tillStatus = typeof d.till_status === 'string' ? d.till_status : null;
  if (franStatus && tillStatus && franStatus !== tillStatus) {
    bitar.push(html`${statusChip(franStatus)} → ${statusChip(tillStatus)}`);
  }
  const franMin = tal('fran_minuter');
  const tillMin = tal('till_minuter');
  if (franMin !== null && tillMin !== null && franMin !== tillMin) {
    bitar.push(html`tid ${tidHhMm(franMin)} → ${tidHhMm(tillMin)}`);
  }
  const franDeb = tal('fran_debiterbara');
  const tillDeb = tal('till_debiterbara');
  if (franDeb !== null && tillDeb !== null && franDeb !== tillDeb) {
    bitar.push(html`debiterbart ${tidHhMm(franDeb)} → ${tidHhMm(tillDeb)}`);
  }
  if (typeof d.url === 'string') bitar.push(html`${d.url}`);
  if (typeof d.skal === 'string') bitar.push(html`skäl: ${d.skal}`);
  if (bitar.length === 0) return '';
  return html`<span class="muted">${bitar.map((b, i) => html`${i > 0 ? ' · ' : ''}${b}`)}</span>`;
}

/** Underlagslistan. Länken är klickbar; borttagningen finns bara när posten är olåst. */
function underlagslista(companyId: string, entryId: string, lankar: TimeEntryLink[], last: boolean): Raw {
  if (lankar.length === 0) {
    return html`<p class="muted" style="margin:0">Inget underlag kopplat.
      ${last ? '' : 'Klistra in adressen till anteckningen, ärendet eller dokumentet — vi sparar länken, aldrig en kopia.'}</p>`;
  }
  return html`<ul class="kvitton" style="margin:0">${lankar.map((l) => html`<li class="kvitto">
    <span class="kvitto__vad">${/* rel: en extern adress ska inte bära med sig var vi kom ifrån */ ''}
      <a href="${l.url}" target="_blank" rel="noopener noreferrer nofollow">${l.label ?? l.url}</a>
      ${l.label ? html`<br><span class="muted" style="font-size:12px">${l.url}</span>` : ''}</span>
    ${last ? '' : html`<form method="post" action="/app/c/${companyId}/tid/${entryId}/lank/ta-bort">
      <input type="hidden" name="link_id" value="${l.id}">
      <button class="btn btn--ghost btn--sm" type="submit">Ta bort</button></form>`}
  </li>`)}</ul>`;
}

// ---------------------------------------------------------------------------
// Förslagskön: /tid/forslag (story 7, PRD §4 F4–F5).
//
// Vad sidan är till för: en dag ska klaras på under 30 sekunder. Allt annat på
// ytan följer av det.
//
//  1. **Ingen ny komponent.** Ett tidsförslag är samma sorts sak som ett
//     förslag i Att göra — en maskin påstår något, en människa avgör — så den
//     bär husets `.ai-card` med `aiMarkning()` (AI-förordningen art. 50 är ett
//     KRAV på maskinskapat innehåll, inte dekor), `.andring` för registrerat →
//     debiterbart, `.ai-raw` för motiveringen och `.ai-actions` för knapparna.
//     Igenkänningen är det som gör handgreppet snabbt; en egen "förslagsvidget"
//     hade blivit ett andra formspråk i samma hus. Noll ny CSS.
//  2. **En rad = ett formulär, fyra knappar.** Uppdrag, avtalsdel, debiterbar
//     tid och orsak ligger i SAMMA formulär som knapparna, så att ett byte och
//     ett godkännande blir ETT anrop (KRAV-7: `project_id` i samma anrop
//     flyttar och godkänner). Knapparna är namngivna submit-knappar — ren
//     HTML, ingen JavaScript, inget sidbyte däremellan.
//  3. **Kön grindar aldrig fakturan** (rådslaget 1/9) och förfaller aldrig:
//     äldre dagar ligger kvar längst ned, nyaste dagen överst. Ingen
//     ålderströskel — ett förslag som försvinner av sig självt är arbete som
//     försvinner av sig självt.
//  4. **Det som INTE går att godkänna säger varför, på raden.** En post i
//     Osorterat, en post utan avtalsdel på ett uppdrag som kräver en, en
//     0-minuters mailmarkering: alla tre skulle mötas av ett fel efter
//     klicket. I stället står villkoret före klicket och dagsknappen räknar
//     bara de poster som verkligen går igenom — och SÄGER hur många den hoppar
//     över. En knapp som lovar något systemet kommer att neka är en fälla.
// ---------------------------------------------------------------------------

interface Forslagsrad {
  id: string; project_id: string; project_number: number; project_name: string;
  work_date: string; description: string; minutes: number; billable_minutes: number;
  status: string; contract_part_id: string | null; source: string; source_ref: string | null;
  uncertainty: string | null; reasoning: string | null; overlaps_manual: boolean;
  duration_hhmm: string; billable_duration_hhmm: string;
}

const FORSLAGSKALLA: Record<string, string> = {
  kalender: 'Kalender', mail: 'Mail', harledd: 'Härledd', manuell: 'Manuell',
};

/**
 * Osäkerheten som chip. `hog` osäkerhet är det som ska dra blicken — inte
 * `lag`, som bara är ett förslag som fungerar. Ikonen bär samma besked som
 * färgen, för den som inte ser färgen.
 */
function osakerhetChip(v: string | null): Raw | '' {
  if (v === 'hog') return chip('Osäkert förslag', 'neg', '!');
  if (v === 'medel') return chip('Viss osäkerhet', 'warn', '?');
  if (v === 'lag') return chip('Säkert förslag', 'ok', '✓');
  return '';
}

/** Dagen som människan säger den: "torsdag 3 september". */
function dagrubrik(iso: string): string {
  return new Intl.DateTimeFormat('sv-SE', {
    weekday: 'long', day: 'numeric', month: 'long',
  }).format(new Date(`${iso}T12:00:00Z`));
}

viewRouter.get('/c/:companyId/tid/forslag', pageFor('tid/forslag', 'Tidsförslag', async (client, companyId, req) => {
  const rader = (await listTimeEntries(client, companyId, { status: 'forslag' })) as unknown as Forslagsrad[];
  const snabb = await snabbunderlag(client, companyId, null);
  const back = `/app/c/${companyId}/tid/forslag`;

  // Dagarna i den ordning listTimeEntries gav dem: work_date DESC. Nyaste
  // dagen överst, äldre ligger kvar under — de förfaller aldrig.
  const dagar: { dag: string; rader: Forslagsrad[] }[] = [];
  for (const r of rader) {
    const sist = dagar[dagar.length - 1];
    if (sist && sist.dag === r.work_date) sist.rader.push(r);
    else dagar.push({ dag: r.work_date, rader: [r] });
  }

  const delarFor = (projectId: string) => snabb.delar.filter((d) => d.project_id === projectId);
  const iOsorterat = (r: Forslagsrad) => r.project_name.toLowerCase() === OSORTERAT.toLowerCase();
  /** Varför raden inte kan godkännas som den står — eller null när den kan. */
  const hinder = (r: Forslagsrad): string | null => {
    if (iOsorterat(r)) return 'Ligger i Osorterat — välj uppdrag i listan innan du godkänner.';
    if (r.minutes <= 0) return 'Saknar tid — mailspår säger att något hände, inte hur länge.';
    if (r.contract_part_id === null && delarFor(r.project_id).length > 0) {
      return 'Uppdraget har avtalsdelar — välj den som arbetet hör till.';
    }
    return null;
  };

  const projektval = (r: Forslagsrad): Raw => {
    const finns = snabb.projekt.some((p) => p.id === r.project_id);
    return html`<label class="field" style="margin:0;flex:1 1 190px"><span>Uppdrag</span>
      <select name="project_id">
        ${finns ? '' : html`<option value="${r.project_id}" selected>${r.project_number} · ${r.project_name}</option>`}
        ${snabb.projekt.map((p) => html`<option value="${p.id}"${p.id === r.project_id ? html` selected` : ''}>${p.number} · ${p.name}</option>`)}
      </select></label>`;
  };

  const delval = (r: Forslagsrad): Raw => {
    const delar = delarFor(r.project_id);
    if (delar.length === 0) {
      return html`<p class="muted" style="margin:0;flex:1 1 190px;font-size:12.5px;align-self:center">Uppdraget har inga avtalsdelar.</p>`;
    }
    return html`<label class="field" style="margin:0;flex:1 1 190px"><span>Avtalsdel</span>
      <select name="contract_part_id">
        <option value="">Välj avtalsdel …</option>
        ${delar.map((d) => html`<option value="${d.part_id}"${d.part_id === r.contract_part_id ? html` selected` : ''}>${d.label}</option>`)}
      </select></label>`;
  };

  return html`<div class="page-head"><div>${eyebrow('Tid')}<h1>Tidsförslag</h1>
      <p class="lede">${
        rader.length === 0
          ? html`Kalendern och mailen föreslår tid här. Ingenting en maskin skrivit blir fakturerbar tid utan att du sagt ja.`
          : html`<strong>${String(dagar.length)} ${dagar.length === 1 ? 'obehandlad dag' : 'obehandlade dagar'}</strong>
              · ${String(rader.length)} ${rader.length === 1 ? 'förslag' : 'förslag'}. Nyaste dagen överst; äldre ligger kvar tills du tagit ställning — ett förslag förfaller aldrig.
              Kön hindrar aldrig en faktura: det som inte är godkänt räknas helt enkelt inte med.`
      }</p></div>
      <div class="actions"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/tid">Ofakturerad tid →</a></div></div>
    ${tidsnotiser(req)}
    ${
      dagar.length === 0
        ? html`<div class="empty"><div class="big">Inga förslag väntar</div>Allt som föreslagits är avgjort. Nya förslag från kalendern och mailen dyker upp här, grupperade per dag.</div>`
        : dagar.map(({ dag, rader: dagensRader }) => {
            const klara = dagensRader.filter((r) => hinder(r) === null);
            const stoppade = dagensRader.length - klara.length;
            return html`
              <h2 style="margin:24px 0 4px">${dagrubrik(dag)} <span class="code" style="font-size:13px;font-weight:400">${dag}</span>
                <span class="muted" style="font-size:13.5px;font-weight:400">· ${String(dagensRader.length)} ${dagensRader.length === 1 ? 'förslag' : 'förslag'}</span></h2>
              ${/* Hela dagen: aldrig förvald, alltid ett eget bekräftande klick.
                   Följden står skriven FÖRE klicket, och antalet är de poster
                   som verkligen går igenom — inte dagens rader. */ ''}
              ${klara.length === 0
                ? html`<p class="muted" style="margin:0 0 10px;font-size:13px">Ingen av dagens poster kan godkännas som den står — se raderna nedan.</p>`
                : html`<details class="loftesform" style="margin:0 0 10px">
                    <summary>Godkänn hela dagen (${String(klara.length)} ${klara.length === 1 ? 'post' : 'poster'}) …</summary>
                    <form method="post" action="/app/c/${companyId}/tid/forslag/dag">
                      <input type="hidden" name="back" value="${back}">
                      <input type="hidden" name="ids" value="${klara.map((r) => r.id).join(',')}">
                      <p class="hint" style="margin:0">Alla ${String(klara.length)} godkänns med den tid som står — de blir fakturerbar tid direkt.${
                        stoppade > 0
                          ? html` ${String(stoppade)} ${stoppade === 1 ? 'post' : 'poster'} lämnas kvar: ${stoppade === 1 ? 'den' : 'de'} behöver uppdrag, avtalsdel eller tid först.`
                          : ''
                      }</p>
                      <button class="btn btn--primary btn--sm" type="submit">✓ Godkänn ${String(klara.length)} ${klara.length === 1 ? 'post' : 'poster'}</button>
                    </form>
                  </details>`}
              ${dagensRader.map((r) => {
                const spar = hinder(r);
                const justerad = r.billable_minutes !== r.minutes;
                return html`<article class="ai-card" aria-labelledby="f-${r.id}">
                  <div class="ai-card__head">
                    ${aiMarkning()}
                    <span class="ai-card__title">Uppdrag ${r.project_number} · ${entityLink(companyId, 'project', r.project_id, r.project_name)}</span>
                    ${osakerhetChip(r.uncertainty)}
                    ${r.overlaps_manual ? chip('Redan registrerad?', 'neg', '!') : ''}
                    <span class="code" style="margin-left:auto">${Object.hasOwn(FORSLAGSKALLA, r.source) ? FORSLAGSKALLA[r.source]! : r.source}</span>
                  </div>
                  <div class="ai-card__subject" id="f-${r.id}"><strong>${r.description}</strong></div>
                  ${/* Registrerat → debiterbart, samma komponent som Att göra
                       använder för före → efter. Skiljer de sig är det just det
                       man behöver se innan man säger ja. */ ''}
                  <div class="andring">
                    <span class="${justerad ? 'andring__f' : 'andring__t'}">${tidHhMm(r.minutes)} registrerat</span>
                    ${justerad
                      ? html`<span class="andring__p" aria-hidden="true">→</span>
                          <span class="andring__t">${tidHhMm(r.billable_minutes)} debiterbart</span>`
                      : ''}
                    ${r.overlaps_manual
                      ? html`<span class="muted" style="font-size:12.5px">Det finns redan manuellt registrerad tid på uppdraget den här dagen — kontrollera att det inte är samma arbete.</span>`
                      : ''}
                  </div>
                  ${spar ? html`<div class="ai-card__why" style="color:var(--neg)">${spar}</div>` : ''}
                  ${r.reasoning || r.source_ref
                    ? html`<details class="ai-raw">
                        <summary>Varför föreslogs den här?</summary>
                        <div class="ai-fields">
                          ${r.reasoning ? html`<div class="ai-field"><span class="l">Motivering</span><span class="v">${r.reasoning}</span></div>` : ''}
                          ${r.source_ref ? html`<div class="ai-field"><span class="l">Källa</span><span class="v code">${r.source_ref}</span></div>` : ''}
                        </div>
                      </details>`
                    : ''}
                  <form method="post" action="/app/c/${companyId}/tid/forslag/rad" style="margin:0">
                    <input type="hidden" name="back" value="${back}">
                    <input type="hidden" name="id" value="${r.id}">
                    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;padding:6px 16px 10px">
                      ${projektval(r)}
                      ${delval(r)}
                      ${tidsfalt(`deb-${r.id}`, 'billable_duration', 'Debiterbar tid', r.billable_duration_hhmm, { bredd: '150px', hjalpId: `deb-${r.id}` })}
                      <label class="field" style="margin:0;flex:2 1 220px"><span>Orsak
                          <span class="muted" style="font-weight:400">${arMarktForslag(r)
                            ? '· krävs för justera — inte för Faktureras ej, förslaget är märkt'
                            : '· krävs för justera och faktureras ej'}</span></span>
                        <input type="text" name="adjustment_reason" maxlength="300"
                          placeholder="T.ex. 30 min var intern administration"></label>
                      ${tidsregeln(`deb-${r.id}`)}
                    </div>
                    <div class="ai-actions">
                      ${spar === null
                        ? html`<button class="btn btn--primary btn--sm" type="submit" name="atgard" value="godkann">✓ Godkänn</button>
                            <button class="btn btn--sm" type="submit" name="atgard" value="justera">± Justera</button>`
                        : r.minutes <= 0
                          ? html`<a class="btn btn--sm" href="/app/c/${companyId}/tid/${r.id}">Sätt tid →</a>`
                          : html`<button class="btn btn--primary btn--sm" type="submit" name="atgard" value="godkann">✓ Godkänn</button>
                            <button class="btn btn--sm" type="submit" name="atgard" value="justera">± Justera</button>`}
                      <button class="btn btn--ghost btn--sm" type="submit" name="atgard" value="ignorera">Faktureras ej</button>
                      <button class="btn btn--ghost btn--sm" type="submit" name="atgard" value="del">Byt avtalsdel</button>
                      <a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/tid/${r.id}">Öppna posten →</a>
                      <span class="hint">Du bestämmer — varje beslut loggas i revisionsloggen.</span>
                    </div>
                  </form>
                </article>`;
              })}`;
          })
    }`;
}));

/**
 * Debiterbar tid ur ett tidsfält. Noll är den ENDA giltiga nollan (en post som
 * inte ska faktureras) och parsern tar avsiktligt inte emot den, så den sägs ut
 * här — på ett ställe, för både rättelsesidan och förslagskön.
 */
function debiterbaraUrText(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  return /^0+([:.,]0+)?$/.test(text) ? 0 : parseDuration(text);
}

viewRouter.post('/c/:companyId/tid/forslag/rad', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const id = UuidSchema.parse(b.id);
  const back = backToCrm(req, companyId, 'tid/forslag');
  const atgard = fritext(b, 'atgard');
  const del = fritext(b, 'contract_part_id');
  const projekt = fritext(b, 'project_id');
  let skal = fritext(b, 'adjustment_reason');

  // Story 10.6 (FR-44): ett förslag som Hermes märkt som möjlig dubblett eller
  // felroutning ignoreras med ett klick. Märkningen läses ur bolagets egna
  // tabeller (company_id ur medlemskapet), aldrig ur ett formulärfält, och den
  // fasta orsaken fylls bara i här. updateTimeEntry kräver orsaken som förut.
  if (atgard === 'ignorera' && !skal) {
    const rader = await withTenantTransaction(getUserId(req), companyId, (client) =>
      listTimeEntries(client, companyId, { time_entry_id: id }));
    const rad = rader[0] as undefined | { status: string; uncertainty: string | null; reasoning: string | null };
    if (rad && arMarktForslag(rad)) skal = MARKERAD_ORSAK;
  }

  // "Byt avtalsdel" ändrar bara klassificeringen och lämnar posten som
  // förslag — den går därför genom update_time_entry, inte genom
  // godkännandet. Att låta den passera approve_time_entries hade betytt att
  // ett byte i tysthet också blev ett ja.
  if (atgard === 'del') {
    await runViewAction(req, res, companyId, 'update_time_entry', {
      time_entry_id: id, ...(del ? { contract_part_id: del } : {}),
    }, back);
    return;
  }

  let debiterbara: number | undefined;
  try {
    debiterbara = atgard === 'justera' ? debiterbaraUrText(fritext(b, 'billable_duration')) : undefined;
  } catch (err) {
    if (err instanceof BadRequestError) {
      res.redirect(`${back}?fel=${encodeURIComponent(`Debiterbar tid: ${err.message}`)}`);
      return;
    }
    throw err;
  }

  const status = atgard === 'ignorera' ? 'ignorerad' : atgard === 'justera' ? 'justerad' : 'godkand';
  await korTidsAction(req, res, companyId, 'approve_time_entries', {
    ids: [id],
    per_id: [{
      id, status,
      ...(debiterbara === undefined ? {} : { billable_minutes: debiterbara }),
      ...(skal ? { adjustment_reason: skal } : {}),
      ...(del ? { contract_part_id: del } : {}),
      ...(projekt ? { project_id: projekt } : {}),
    }],
  }, back, (svar) => (svar.ignorerad === 1
    ? 'Posten faktureras inte — den ligger kvar som nedlagd tid.'
    : svar.justerad === 1
      ? 'Justerat och godkänt — den debiterbara tiden är den du skrev.'
      : `Godkänt${svar.moved === 1 ? ' och flyttat till rätt uppdrag' : ''} — posten är nu fakturerbar tid.`));
}));

viewRouter.post('/c/:companyId/tid/forslag/dag', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const back = backToCrm(req, companyId, 'tid/forslag');
  const ids = String(b.ids ?? '').split(',').filter(Boolean);
  if (ids.length === 0) {
    res.redirect(`${back}?fel=${encodeURIComponent('Ingen post att godkänna — dagen kan ha hanterats i ett annat fönster.')}`);
    return;
  }
  await korTidsAction(req, res, companyId, 'approve_time_entries', {
    ids: ids.map((v) => UuidSchema.parse(v)), status: 'godkand',
  }, back, (svar) => `Godkände ${String(svar.godkand ?? 0)} poster — de är nu fakturerbar tid.`);
}));

viewRouter.get('/c/:companyId/tid/:entryId', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const entryId = parseApprovalId(req.params.entryId);
  const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const rader = await listTimeEntries(client, companyId, { time_entry_id: entryId });
    const post = rader[0] as undefined | {
      id: string; project_id: string; project_number: number; project_name: string;
      work_date: string; description: string; minutes: number; billable_minutes: number;
      status: TimeEntryStatus; invoice_id: string | null; adjustment_reason: string | null;
      contract_part_id: string | null; performed_by: string | null; approved_at: string | null;
      duration_hhmm: string; billable_duration_hhmm: string; links: TimeEntryLink[];
    };
    if (!post) throw new NotFoundError('time_entry');
    const last = post.status === 'fakturerad';
    const underlag = await snabbunderlag(client, companyId, post.project_id);
    const historik = await tidposthistorik(client, companyId, entryId);
    const back = `/app/c/${companyId}/tid/${entryId}`;
    // Bara de byten TILLATNA_BYTEN släpper igenom står i listan — hämtade ur
    // tjänstens egen tabell, inte ur en kopia här. En select som erbjuder ett
    // otillåtet byte lovar något systemet kommer att neka.
    const statusval: TimeEntryStatus[] = [post.status, ...TILLATNA_BYTEN[post.status]];

    const b = html`<div class="page-head"><div>${eyebrow('Tidpost')}<h1>${post.work_date}</h1>
        <p class="lede">Uppdrag ${post.project_number} · ${entityLink(companyId, 'project', post.project_id, post.project_name)}
          · ${post.performed_by ?? 'Okänd utförare'} · <a href="/app/c/${companyId}/tid">← Tid</a></p></div>
        <div class="actions">${statusChip(post.status)}</div></div>
      ${tidsnotiser(req)}
      ${last
        ? html`<p class="notice">${chip('Låst', 'neg', '!')} Posten ligger på
            ${post.invoice_id
              ? html`<a href="/app/c/${companyId}/invoices/${post.invoice_id}">en skickad faktura</a>`
              : 'en faktura'}
            och kan inte ändras (409 <span class="code">time_entry_locked</span>). En fakturerad tidpost rättas med
            kreditering av fakturan — inte genom att underlaget skrivs om i efterhand.</p>`
        : ''}

      <div class="kpi-grid" style="margin-top:14px">
        ${kpiCell('Registrerad tid', html`${tidHhMm(post.minutes)}`)}
        ${kpiCell('Debiterbar tid', html`${tidHhMm(post.billable_minutes)}`)}
        ${kpiCell('Underlag', html`${String(post.links.length)} st`)}
      </div>

      ${last
        ? html`<div class="panel" style="margin-top:18px;max-width:720px">
            <div class="panel__head"><h2>Så här står posten</h2></div>
            <div class="panel__body" style="padding:16px">
              <p style="margin:0 0 8px">${post.description}</p>
              <p class="muted" style="margin:0">${post.adjustment_reason ? html`Justeringsorsak: ${post.adjustment_reason}` : 'Ingen justeringsorsak.'}</p>
            </div></div>`
        : html`<div class="panel" style="margin-top:18px;max-width:720px">
            <div class="panel__head"><h2>Rätta tidposten</h2></div>
            <div class="panel__body" style="padding:16px">
              <form method="post" action="/app/c/${companyId}/tid/${entryId}/spara"
                style="display:flex;flex-direction:column;gap:12px">
                <input type="hidden" name="back" value="${back}">
                <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end">
                  <label class="field" style="margin:0;flex:0 1 150px"><span>Datum</span>
                    <input type="date" name="work_date" required value="${post.work_date}"></label>
                  ${tidsfalt('tid', 'duration', 'Registrerad tid', post.duration_hhmm, { required: true })}
                  ${tidsfalt('debtid', 'billable_duration', 'Debiterbar tid', post.billable_duration_hhmm, { bredd: '150px', hjalpId: 'tid' })}
                  ${tidsregeln('tid')}
                </div>
                <label class="field" style="margin:0"><span>Beskrivning</span>
                  <input type="text" name="description" required maxlength="300" value="${post.description}"></label>
                <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end">
                  ${/* Har uppdraget aktiva delar KRÄVER tjänsten en — då ska
                        fältet inte erbjuda "ingen", för det valet finns inte. */ ''}
                  ${underlag.delar.length > 0 ? avtalsdelsvaljare(underlag, post.contract_part_id, true) : ''}
                  <label class="field" style="margin:0;flex:1 1 190px"><span>Status</span>
                    <select name="status">
                      ${statusval.map((s) => html`<option value="${s}"${s === post.status ? html` selected` : ''}>${TIDSTATUS_TEXT[s]}</option>`)}
                    </select></label>
                </div>
                <label class="field" style="margin:0"><span>Justeringsorsak
                    <span class="muted" style="font-weight:400">· krävs för justerad och faktureras ej</span></span>
                  <input type="text" name="adjustment_reason" maxlength="300" value="${post.adjustment_reason ?? ''}"
                    placeholder="T.ex. 30 min var intern administration"></label>
                <p class="muted" style="margin:0;font-size:12px">Debiterbar tid följer aldrig med automatiskt när den registrerade ändras — skiljer de sig måste posten vara <em>justerad</em> med skäl. Det som hände och det kunden betalar är två olika tal.</p>
                <button class="btn btn--primary" type="submit" style="align-self:flex-start">Spara ändringen</button>
              </form>
            </div></div>`}

      <div class="panel" style="margin-top:14px;max-width:720px">
        <div class="panel__head"><h2>Underlag</h2>
          <span class="muted" style="font-size:12.5px">länkar, aldrig filkopior</span></div>
        <div class="panel__body" style="padding:16px">
          ${underlagslista(companyId, entryId, post.links, last)}
          ${last
            ? html`<p class="muted" style="margin:10px 0 0;font-size:12.5px">Underlaget till en fakturerad post ändras inte — det ska se likadant ut i efterhand som när fakturan skickades.</p>`
            : html`<form method="post" action="/app/c/${companyId}/tid/${entryId}/lank"
                style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin-top:14px">
                <input type="hidden" name="back" value="${back}">
                <label class="field" style="margin:0;flex:2 1 260px"><span>Adress (https)</span>
                  <input type="url" name="url" required maxlength="2000" placeholder="https://…"
                    pattern="https://.*" title="Adressen måste börja med https://"></label>
                <label class="field" style="margin:0;flex:1 1 180px"><span>Etikett (valfri)</span>
                  <input type="text" name="label" maxlength="200" placeholder="T.ex. Mötesanteckning"></label>
                <button class="btn" type="submit" style="flex:0 0 auto">Koppla underlag</button>
              </form>`}
        </div>
      </div>

      <h2 style="margin-top:22px">Historik</h2>
      <p class="lede">Vem gjorde vad, och när. Raderna kommer ur den oföränderliga revisionsloggen — de kan inte ändras eller tas bort, inte heller av den som skrev dem.</p>
      ${historik.length === 0
        ? html`<div class="empty"><div class="big">Ingen historik</div>Posten har inte ändrats sedan den registrerades.</div>`
        : html`<div class="log">${historik.map((h) => html`<div class="log-row">
            <div class="log-when">${h.occurred_at.replace('T', ' ').slice(0, 19)}</div>
            ${/* Object.hasOwn, aldrig `in` eller en rå indexering (lärdom 9). */ ''}
            <div class="log-what"><span>${Object.hasOwn(TIDPOST_HANDELSE, h.action) ? TIDPOST_HANDELSE[h.action]! : h.action}</span>
              <span class="muted">${h.user_name ?? 'Systemet'}</span>
              ${handelseDetalj(h)}</div></div>`)}</div>`}`;
    return { name: company.name, body: b };
  });
  res.type('html').send(layout({ title: 'Tidpost', companyId, companyName: name, active: 'tid', objekt: 'Tidpost', body }).value);
}));

/** Statusens namn i en select — samma ord som chippen använder. */
const TIDSTATUS_TEXT: Record<TimeEntryStatus, string> = {
  forslag: 'AI-förslag (väntar på dig)',
  godkand: 'Godkänd',
  justerad: 'Justerad (annan tid än registrerad)',
  ignorerad: 'Faktureras ej',
  fakturerad: 'Fakturerad (låst)',
};

/**
 * Kör en tidsaction och tar med sig SVARET tillbaka: den tolkade tiden i hh:mm
 * (villkoret för parserregeln) och takets besked, som är en varning och aldrig
 * en spärr. `runViewAction` räcker inte här — den kastar bort resultatet, och
 * då hade "1,5" registrerats utan att någon fick veta hur det tolkades.
 */
async function korTidsAction(
  req: Request, res: import('express').Response, companyId: string,
  actionName: string, input: Record<string, unknown>, back: string, kvitto: (svar: Record<string, unknown>) => string,
): Promise<void> {
  const userId = getUserId(req);
  const skiljetecken = back.includes('?') ? '&' : '?';
  let result;
  try {
    result = await executeAction({ companyId, userId, actor: 'human', actionName, input });
  } catch (err) {
    if (err instanceof z.ZodError) { res.redirect(`${back}${skiljetecken}fel=${encodeURIComponent(FORM_FEL)}`); return; }
    if (err instanceof BadRequestError || err instanceof ConflictError) {
      res.redirect(`${back}${skiljetecken}fel=${encodeURIComponent(err.message)}`); return;
    }
    throw err;
  }
  const svar = (result.status === 'ok' ? result.result : {}) as Record<string, unknown>;
  const varning = svar.warning as { message?: string } | undefined;
  res.redirect(`${back}${skiljetecken}ok=${encodeURIComponent(kvitto(svar))}`
    + (varning?.message ? `&varning=${encodeURIComponent(varning.message)}` : ''));
}

/** Fritext ur ett formulär: trimmad, eller undefined när fältet lämnats tomt. */
function fritext(body: unknown, nyckel: string): string | undefined {
  const v = (body as Record<string, unknown>)[nyckel];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

viewRouter.post('/c/:companyId/tid/registrera', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const back = backToCrm(req, companyId, 'tid');
  await korTidsAction(req, res, companyId, 'log_time', {
    project_id: fritext(b, 'project_id'),
    work_date: fritext(b, 'work_date'),
    // Texten går orörd till actionen: tolkningen sker i tjänstelagret, med
    // samma parser som AI-vägen. Vyn tolkar aldrig tiden på egen hand.
    duration: fritext(b, 'duration'),
    description: fritext(b, 'description'),
    ...(fritext(b, 'contract_part_id') ? { contract_part_id: fritext(b, 'contract_part_id') } : {}),
  }, back, (svar) => `Registrerat ${String(svar.duration_hhmm ?? '')} — ${svar.status === 'forslag' ? 'som förslag' : 'godkänd tid'}.`);
}));

viewRouter.post('/c/:companyId/tid/:entryId/spara', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const entryId = UuidSchema.parse(req.params.entryId);
  const b = req.body as Record<string, unknown>;
  const back = backToCrm(req, companyId, `tid/${entryId}`);
  const status = fritext(b, 'status');
  // Debiterbar tid skrivs i samma språk som den registrerade — två tidsfält där
  // det ena tar "1,5" och det andra kräver "90" hade varit en fälla. Tolkningen
  // (inklusive nollan) bor i debiterbaraUrText, som förslagskön använder likaså.
  let billable: number | undefined;
  try {
    billable = status === 'ignorerad' ? undefined : debiterbaraUrText(fritext(b, 'billable_duration'));
  } catch (err) {
    if (err instanceof BadRequestError) {
      res.redirect(`${back}?fel=${encodeURIComponent(`Debiterbar tid: ${err.message}`)}`);
      return;
    }
    throw err;
  }
  await korTidsAction(req, res, companyId, 'update_time_entry', {
    time_entry_id: entryId,
    work_date: fritext(b, 'work_date'),
    duration: fritext(b, 'duration'),
    description: fritext(b, 'description'),
    ...(billable === undefined ? {} : { billable_minutes: billable }),
    ...(status ? { status } : {}),
    ...(fritext(b, 'contract_part_id') ? { contract_part_id: fritext(b, 'contract_part_id') } : {}),
    ...(fritext(b, 'adjustment_reason') ? { adjustment_reason: fritext(b, 'adjustment_reason') } : {}),
  }, back, (svar) => `Sparat — ${String(svar.duration_hhmm ?? '')} registrerat, ${String(svar.billable_duration_hhmm ?? '')} debiterbart.`);
}));

viewRouter.post('/c/:companyId/tid/:entryId/lank', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const entryId = UuidSchema.parse(req.params.entryId);
  const b = req.body as Record<string, unknown>;
  await runViewAction(req, res, companyId, 'attach_time_entry_link', {
    time_entry_id: entryId,
    url: fritext(b, 'url'),
    ...(fritext(b, 'label') ? { label: fritext(b, 'label') } : {}),
  }, backToCrm(req, companyId, `tid/${entryId}`));
}));

viewRouter.post('/c/:companyId/tid/:entryId/lank/ta-bort', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const entryId = UuidSchema.parse(req.params.entryId);
  const linkId = UuidSchema.parse((req.body as { link_id?: unknown }).link_id);
  await runViewAction(req, res, companyId, 'remove_time_entry_link', { link_id: linkId },
    backToCrm(req, companyId, `tid/${entryId}`));
}));

// ---------------------------------------------------------------------------
// CRM E5 + E6: relationsvy, åtagandevy och ekonomisk styrvy.
//
// Kontrollytetestet ur briefen: kan beställaren se läget UTAN att fråga? En
// siffra han måste be en agent om är en konversation, inte en kontrollyta.
// Därför ligger allt här i den befintliga serverrenderade vyn — JS-fri, tål att
// laddas om, fungerar i telefonens webbläsare.
//
// Ingenting på de här sidorna skickar något till en kund. De föreslår.
// ---------------------------------------------------------------------------

/**
 * Datumdelen av en tidpunkt. pg ger timestamptz som Date-objekt, inte sträng —
 * en rå .slice(0,10) på det ger antingen ett typfel eller "Mon Aug 10". Här
 * finns EN plats som vet det, i stället för fyra callsites som råkar ha rätt.
 */
const dayOf = (v: unknown): string =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10);

/**
 * En radhandling: ett formulär, en knapp, ett klick. Ingen AI, inga tokens.
 * `back` följer med så att man landar där man stod, inte på en standardsida.
 */
function rowAction(
  action: string, label: string, opts: { primary?: boolean; fields?: Record<string, string>; back: string } ,
): Raw {
  return html`<form method="post" action="${action}">
    <input type="hidden" name="back" value="${opts.back}">
    ${Object.entries(opts.fields ?? {}).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
    <button class="btn ${opts.primary ? 'btn--primary' : 'btn--ghost'} btn--sm" type="submit">${label}</button>
  </form>`;
}

/**
 * Överflödsmenyn under ⋯. Bygger på HTML:s popover — noll JavaScript, baseline
 * sedan 2025. Allt som ligger här är sekundärt: de handgrepp man behöver
 * dagligen står som egna knappar på raden, aldrig gömda bakom tre prickar.
 */
function rowMenu(id: string, items: Raw[]): Raw {
  return html`<span class="rowmenu">
    <button class="btn btn--ghost btn--sm rowmenu__btn" popovertarget="${id}" aria-label="Fler val">⋯</button>
    <div class="rowmenu__pop" popover id="${id}">${items}</div>
  </span>`;
}

function menuAction(
  action: string, label: string, opts: { fields?: Record<string, string>; back: string; neg?: boolean },
): Raw {
  return html`<form method="post" action="${action}">
    <input type="hidden" name="back" value="${opts.back}">
    ${Object.entries(opts.fields ?? {}).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
    <button class="rowmenu__item ${opts.neg ? 'rowmenu__item--neg' : ''}" type="submit">${label}</button>
  </form>`;
}

/** Trådens händelsemärke. Färgen bär typen: pengar in är grönt, ett förfallet
 *  löfte rött, kontakt neutralt. Formen gör kronologin läsbar utan att man
 *  behöver läsa varje rad. */
function threadChip(e: ThreadEvent): Raw {
  switch (e.kind) {
    case 'payment': return html`${chip('Betald', 'ok', '✓')} `;
    case 'invoice': return html`${chip('Faktura', 'info')} `;
    case 'commitment':
      return html`${chip(e.tag === 'we_owe' ? 'Vi lovade' : 'De lovade', 'warn')} `;
    case 'commitment_closed':
      return html`${chip(e.tag === 'done' ? 'Löfte klart' : 'Avskrivet', e.tag === 'done' ? 'ok' : 'muted', e.tag === 'done' ? '✓' : undefined)} `;
    default:
      return e.tag ? html`${chip(kanalNamn(e.tag), 'muted')} ` : html``;
  }
}

/** Trådens läsväg under listan (FR-17, UX K6, story 4.1): länkarna i en nav som
 *  bara finns när den har en länk, så sidan aldrig får ett tomt landmärke;
 *  intervallet som text; och på en sida nådd bakåt utan något äldre, att det
 *  här är början. Början och spärren läses ur `harAldre`, aldrig ur att
 *  markören saknas: en äldre rad vars tidpunkt markören inte bär (år före 1
 *  eller efter 9999) ger ingen länk, och då säger sidan det i stället för att
 *  tiga eller påstå att det är början. Varje href byggs av `lageHref`, så att
 *  en vald person följer med åt båda hållen (story 4.3). */
function tradensSidor(
  back: string, filter: ThreadFilter, personId: string | null,
  lage: { harFore: boolean; harAldre: boolean; nastaMarkor: string | null }, rader: readonly ThreadEvent[],
): Raw {
  const { harFore, harAldre, nastaMarkor } = lage;
  const nyasteHref = lageHref(back, filter, personId);
  const aldreHref = nastaMarkor === null ? null : lageHref(back, filter, personId, nastaMarkor);
  const nyast = rader[0];
  const aldst = rader.at(-1);
  // .actions saknar egen marginal; utan avståndet ligger knapparna mot trådens ram.
  return html`<div style="margin-top:12px">${
    harFore || aldreHref !== null
      ? html`<nav class="actions" aria-label="Trådens sidor">${
          harFore ? html`<a class="btn btn--ghost btn--sm" href="${nyasteHref}">← Nyaste</a>` : ''
        }${aldreHref !== null ? html`<a class="btn btn--ghost btn--sm" href="${aldreHref}">Äldre händelser →</a>` : ''}</nav>`
      : ''
  }${
    nyast && aldst
      ? html`<p class="muted">Visar ${rader.length} ${rader.length === 1 ? 'händelse' : 'händelser'}, från ${dayOf(aldst.at)} till ${dayOf(nyast.at)}.</p>`
      : ''
  }${
    harAldre
      ? aldreHref === null
        ? html`<p class="muted">Det finns äldre händelser, men läsvägen når dem inte: den äldsta visade händelsen har en tidpunkt utanför åren 1–9999. Rätta tidpunkten för att bläddra vidare.</p>`
        : ''
      : harFore && rader.length > 0
      ? html`<p class="muted">Det här är relationens första registrerade händelse.</p>`
      : ''
  }</div>`;
}

/**
 * Relationssidans adress i ett läge (A-7, «Tillstånd som adresser», story 4.3):
 * alltid `?visa=` först, sedan `&person=` när en person är vald och sist
 * `&fore=`. Utan person och markör är strängen exakt den flikarna och läsvägen
 * skrev före personläget. Den byggs som en hel sträng och interpoleras som ett
 * värde, så att mallen skriver `&` som `&amp;`.
 */
function lageHref(back: string, filter: ThreadFilter, personId: string | null, fore?: string): string {
  return `${back}?visa=${filter}${personId === null ? '' : `&person=${encodeURIComponent(personId)}`}${
    fore === undefined ? '' : `&fore=${encodeURIComponent(fore)}`}`;
}

/** Personhuvudets tre uppgifter, i UX K4:s ordning. */
const PERSONHUVUDFALT = [
  ['Roll', 'role_title'],
  ['E-post', 'email'],
  ['Telefon', 'phone'],
] as const;

/**
 * Personhuvudet (FR-40, UX K4, story 4.3): en region vars rubrik är personens
 * namn, så att skärmläsaren och ögat vet vems tråd som följer. Roll, e-post och
 * telefon bär 1.3:s ursprungsregel; senaste kontakt härleds ur personens egna
 * kontaktpunkter och säger i ord när det inte finns någon. Huvudet står först i
 * trådkolumnen och har inga inre sektioner.
 *
 * Roller i uppdrag (story 9.1, FR-42, UX K4): en rad per koppling, «{uppdrag} ·
 * {roll}», med Ta bort, och ett hopfällt formulär för att koppla. Formulären går
 * till relationens befintliga rättningsrutt med två nya handgrepp, så ingen ny
 * rutt kommer in i navigationskontraktet. En privat person och ett bolag utan
 * uppdrag får en förklaring i stället för formuläret: ingen knapp visas som bara
 * kan ge ett fel.
 */
function personhuvud(
  companyId: string, orgId: string, back: string, filter: ThreadFilter,
  person: {
    id: string; name: string; role_title: string | null; email: string | null; phone: string | null;
    sfar: string; provenance: Record<string, ProvenanceView>;
  },
  senasteKontakt: unknown,
  roller: PersonContractRole[],
  uppdragsval: ContractChoice[],
): Raw {
  const har = lageHref(back, filter, person.id);
  const dag = senasteKontakt ? dayOf(senasteKontakt) : null;
  const dagar = dag === null ? null : daysSince(dag, new Date().toISOString().slice(0, 10));
  return html`<section class="factcard" aria-labelledby="personhuvud-rubrik">
    <h2 class="factcard__head" id="personhuvud-rubrik" style="margin:0">${person.name}</h2>
    ${PERSONHUVUDFALT.map(([etikett, field]) => html`<div class="uppgift"><span class="k">${etikett}</span>${ursprungsfalt({
      klass: 'v', varde: html`${person[field] ?? '—'}`, harVarde: Boolean(person[field]), p: person.provenance?.[field],
      action: `/app/c/${companyId}/relations/${orgId}/confirm`, dolt: { namn: 'person_id', id: person.id }, field, back: har,
    })}</div>`)}
    <div class="uppgift"><span class="k">Senaste kontakt</span><span class="v">${
      dag === null
        ? `Ingen registrerad kontakt med ${person.name} ännu.`
        : dagar === null ? dag : `${dag} · ${String(dagar)} d sedan`
    }</span></div>
    ${/* Rättelsen bär personens id, så att uppslaget aldrig görs på ett namn
         som just ändras. E-posten är personens nyckel och rättas inte här. */ ''}
    <details class="rattaform"><summary>Rätta personen</summary><form method="post" action="/app/c/${companyId}/relations/${orgId}/edit?handgrepp=person">
      <input type="hidden" name="back" value="${har}">
      <input type="hidden" name="person_id" value="${person.id}">
      <label>Namn<input type="text" name="name" maxlength="150" value="${person.name}"></label>
      <input type="hidden" name="fore_name" value="${person.name}">
      <label>Roll<input type="text" name="role_title" maxlength="150" value="${person.role_title ?? ''}"></label>
      <input type="hidden" name="fore_role_title" value="${person.role_title ?? ''}">
      <label>Telefon<input type="text" name="phone" maxlength="40" value="${person.phone ?? ''}"></label>
      <input type="hidden" name="fore_phone" value="${person.phone ?? ''}">
      <button class="btn btn--primary btn--sm" type="submit">Spara</button>
      <p class="hint">Det du sparar här räknas som ditt beslut. Fält du inte ändrar fortsätter följa källan. Ett tomt fält lämnas oförändrat.</p>
    </form></details>
    <h3 class="factcard__head" id="personroller-rubrik" style="margin:14px 0 0">Roller i uppdrag</h3>
    ${roller.map((r) => html`<div class="uppgift"><span class="v">${r.contract_name} · ${statusEtikett(r.role)}</span>${rowAction(
      `/app/c/${companyId}/relations/${orgId}/edit?handgrepp=uppdragsroll_bort`, 'Ta bort',
      { fields: { person_id: person.id, contract_id: r.contract_id, role: r.role }, back: har },
    )}</div>`)}
    ${/* Listorna saknar required: ett obligatoriskt fält i en hopfälld details
         går inte att fokusera. Servern prövar valet. */ ''}
    <details class="rattaform"><summary>Koppla till uppdrag</summary>${
      person.sfar === 'privat'
        ? html`<p class="hint">Personen är privat och kopplas inte till uppdrag.</p>`
        : uppdragsval.length === 0
          ? html`<p class="hint">Det finns inga uppdrag i bolaget ännu.</p>`
          : html`<form method="post" action="/app/c/${companyId}/relations/${orgId}/edit?handgrepp=uppdragsroll">
      <input type="hidden" name="back" value="${har}">
      <input type="hidden" name="person_id" value="${person.id}">
      <label>Uppdrag<select name="contract_id"><option value="">Välj uppdrag…</option>${
        uppdragsval.map((u) => html`<option value="${u.id}">${u.name} (${u.project_name})</option>`)
      }</select></label>
      <label>Roll<select name="role"><option value="">Välj roll…</option>${
        CONTRACT_ROLES.map((kod) => html`<option value="${kod}">${statusEtikett(kod)}</option>`)
      }</select></label>
      <button class="btn btn--primary btn--sm" type="submit">Koppla</button>
      <p class="hint">Rollen är ditt omdöme: bara du kan koppla och ta bort, inte AI-assistenten. Byt roll genom att ta bort och koppla igen.</p>
    </form>`
    }</details>
    <p style="margin:10px 0 0"><a href="${lageHref(back, filter, null)}">← Hela relationen</a></p>
  </section>`;
}

/** Källsystemet med versal, som ett namn och inte som en nyckel. */
const kanalKalla = (s: string): string => (Object.hasOwn(KALLNAMN, s) ? KALLNAMN[s] : undefined) ?? 'För hand';

const kanalNamn = (c: string): string =>
  c === 'email' ? 'Mail' : c === 'call' ? 'Samtal' : c === 'meeting' ? 'Möte'
    : c === 'issue' ? 'Ärende' : 'Anteckning';

/** Källsystemens namn: en sluten tabell över CHECK-villkorets fyra värden
 *  (0052). Ärendeplattformen heter Ärende, som i ytan i övrigt (story 4.2). */
const KALLNAMN: Readonly<Record<string, string>> = {
  gmail: 'Gmail', linear: 'Ärende', calendar: 'Kalender', manual: 'För hand',
};

/**
 * Gmail-adressen till ett meddelande, på ett enda ställe (FR-17, UX K5).
 * `#all/` öppnar meddelandet oavsett etikett, och `/u/0/` är webbläsarens
 * första inloggade konto. Leder mallen fel för ett annat konto står nyckeln
 * kvar i maskinstil och går att söka på, och då ändras bara den här funktionen.
 * Mallen provas mot ett verkligt meddelande efter driftsättningen. Servern läser
 * aldrig Gmail: adressen är bara en sträng i en länk som läsarens webbläsare öppnar.
 */
function gmailAdress(id: string): string {
  return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(id)}`;
}

/**
 * Kalenderadressen till ett möte, på ett enda ställe (FR-17, UX K5). Nyckeln
 * bär `eid` ordagrant ur händelsens egen adress hos Hermes (3.9), och adressen
 * är den utan de andra parametrarna. Leder mallen fel står nyckeln kvar i
 * maskinstil och går att söka på, och då ändras bara den här funktionen. Mallen
 * provas mot en verklig händelse efter driftsättningen. Servern läser aldrig
 * kalendern: adressen är bara en sträng i en länk som läsarens webbläsare öppnar.
 */
function kalenderAdress(eid: string): string {
  return `https://www.google.com/calendar/event?eid=${encodeURIComponent(eid)}`;
}

/**
 * Tillåtelselistan för källans länk: en fullständig grammatik per länkbart
 * källsystem, prövad mot hela nyckeln (`<system>:<id>`, med ett valfritt suffix
 * efter `#`). Bara det fångade id:t går in i en adress, aldrig prefixet eller
 * suffixet, och en nyckel utan formen visas som text. Kalendern har sin länk
 * sedan story 5.9: `eid` är base64url utan utfyllnad, 1–291 tecken, samma
 * tillåtelselista som Hermes avsändare, så att varje nyckel den kan skicka får
 * en länk och inget annat; 291 är vad `source_ref` rymmer efter prefixet.
 * Handvägen har ingen extern källa. Inga flaggor: `g` och `y` gör en prövning
 * beroende av den förra.
 */
const KALLNYCKEL: Readonly<Record<string, RegExp>> = {
  gmail: /^gmail:([0-9a-fA-F]{1,64})(?:#[A-Za-z0-9._-]{1,100})?$/,
  linear: /^linear:([A-Z][A-Z0-9]{1,9}-[0-9]{1,7})(?:#[A-Za-z0-9._-]{1,100})?$/,
  calendar: /^calendar:([A-Za-z0-9_-]{1,291})(?:#[A-Za-z0-9._-]{1,100})?$/,
};

/** Källan bakom en rad: en händelse med källsystem och nyckel, eller trådens
 *  pengarad med fakturans id. Fälten är okända, eftersom åtagandevyn och Idag
 *  läser otypade rader; de smalnas här och inte på ytorna. */
type Kalla =
  | { sort: 'handelse'; source_system: unknown; source_ref: unknown }
  | { sort: 'invoice' | 'payment'; invoice_id: unknown };

/** Länken till källan, eller null. Fem slutna sorter med var sin etikett. */
function kallLank(companyId: string, kalla: Kalla): { href: string; etikett: string } | null {
  if (kalla.sort !== 'handelse') {
    if (typeof kalla.invoice_id !== 'string' || !kalla.invoice_id) return null;
    return {
      href: `/app/c/${encodeURIComponent(companyId)}/invoices/${encodeURIComponent(kalla.invoice_id)}`,
      etikett: kalla.sort === 'invoice' ? 'Öppna fakturan (ny flik)' : 'Öppna fakturan som betalningen gäller (ny flik)',
    };
  }
  const system = kalla.source_system;
  const nyckel = kalla.source_ref;
  if (typeof system !== 'string' || typeof nyckel !== 'string' || !Object.hasOwn(KALLNYCKEL, system)) return null;
  const id = KALLNYCKEL[system]?.exec(nyckel)?.[1];
  if (!id) return null;
  switch (system) {
    case 'gmail': return { href: gmailAdress(id), etikett: 'Öppna mailet i Gmail (ny flik)' };
    case 'linear': return { href: `/vy/arende/${encodeURIComponent(id)}`, etikett: 'Öppna ärendet i ärendeplattformen (ny flik)' };
    case 'calendar': return { href: kalenderAdress(id), etikett: 'Öppna mötet i Google Kalender (ny flik)' };
    default: return null;
  }
}

/**
 * Källraden, samma form på tråden, åtagandevyns kolumn Källa och Idags
 * löfteskort (FR-17, FR-31): namnet ur en sluten tabell, aldrig systemets
 * nyckel; nyckeln i maskinstil som säker identifierare; «Öppna ↗» bara när
 * nyckeln har källsystemets form; tillägget när en människa rättat en
 * källhändelse. Ytorna lägger bara sin omgivning runt fragmentet.
 */
function kallrad(companyId: string, kalla: Kalla, rattad: boolean): Raw {
  const namn = kalla.sort === 'handelse'
    ? kanalKalla(typeof kalla.source_system === 'string' ? kalla.source_system : '')
    : kalla.sort === 'invoice' ? 'Faktura' : 'Betalning';
  const nyckel = kalla.sort === 'handelse' && typeof kalla.source_ref === 'string' && kalla.source_ref
    ? kalla.source_ref : null;
  const lank = kallLank(companyId, kalla);
  return html`${namn}${nyckel ? html` · <span class="thread__ref">${nyckel}</span>` : ''}${lank ? html` · <a href="${lank.href}" target="_blank" rel="noopener" aria-label="${lank.etikett}">Öppna ↗</a>` : ''}${rattad ? ' · rättad av dig' : ''}`;
}

/**
 * Löftets tre tider har tre namn (FR-31, UX «Siffror, datum och tid»): Lovat är
 * löftestiden, Senast förfallodatumet och registrerat registreringstiden. Tre
 * tider som heter «datum» blandas ihop, och då går löftet inte att styrka.
 * Åtagandevyn, trådens löftesrad, gissningsraden och Idags löfteskort skriver
 * namnen härifrån. Formulären Rätta och Lova något, kundkortets panel och Min
 * sida läser inte konstanten.
 */
const LOFTETS_TIDER = Object.freeze({ lovat: 'Lovat', senast: 'Senast', registrerat: 'registrerat' } as const);

/**
 * Löftesdagen, och efter den märket «ärendet skapat» när dagen är ärendets
 * skapad-datum. Davids besked 2026-10-16 (FR-2, PRD fråga 9): ärendet bär ingen
 * egen tid för när löftet gavs, och skapad-datumet godtas som löftestid, märkt
 * «ärendet skapat». Märket påstår var dagen kom ifrån, så det läser
 * löftesdagens eget ursprung och inte radens: källsystemet är `linear` och
 * löftesdagen är synkens eller saknar ursprungsrad (från innan ursprunget
 * sparades). En dag med ett annat ursprung, till exempel en som David rättat
 * eller som AI:t skrivit, är inte ärendets och får inget märke.
 * Åtagandevyns cell, trådens rad och Idags löfteskort delar funktionen.
 */
function lovatVarde(occurredAt: unknown, sourceSystem: unknown, p: ProvenanceView | undefined): Raw {
  const arendetsDag = sourceSystem === 'linear' && (!p || p.source === 'sync');
  return html`${dayOf(occurredAt)}${arendetsDag ? html` <span class="muted">ärendet skapat</span>` : ''}`;
}

/**
 * Registreringsdagen som andra rad under löftesdagen, bara när den är en annan
 * UTC-dag än löftesdagen: ett löfte som registrerades samma dag som det gavs
 * behöver ingen andra tid. Tom när registreringstiden saknas.
 */
function registreratRad(occurredAt: unknown, createdAt: unknown): Raw {
  if (createdAt === null || createdAt === undefined) return html``;
  const registrerad = dayOf(createdAt);
  if (!registrerad || registrerad === dayOf(occurredAt)) return html``;
  return html`<br><span class="muted">${LOFTETS_TIDER.registrerat} ${registrerad}</span>`;
}

/**
 * «Ärendet {id} stängdes» när det var källan och inte David som stängde löftet
 * (FR-36): sedan 3.3 skriver intaget statusen med ursprunget sync, och utan
 * texten ser ett sådant löfte under Klara ut som Davids eget handgrepp. Texten
 * ges bara när alla fyra villkoren håller — löftet är klart eller avskrivet,
 * statusens ursprungsrad är synkens, dess källsystem är `linear` och dess
 * nyckel har ärendets form enligt `KALLNYCKEL.linear`, som id:t tas ur. Allt
 * annat ger ingen text: en människas stängning, en stängd status utan
 * ursprungsrad (från före A-2) och en annan källa.
 */
function stangdAvKallan(status: unknown, p: ProvenanceView | undefined): string | null {
  if (status !== 'done' && status !== 'dropped') return null;
  if (!p || p.source !== 'sync' || p.source_system !== 'linear' || typeof p.source_ref !== 'string') return null;
  const id = KALLNYCKEL.linear?.exec(p.source_ref)?.[1];
  return id ? `Ärendet ${id} stängdes` : null;
}

/**
 * Personens namn som väg in till personläget (FR-31, FR-40, UX K9, story 4.3),
 * samma form på åtagandevyn, sökningen och Idag. Samma regel som `entityLink`,
 * som inte kan bära en fråga: en länk bara när både personen och hennes
 * organisation finns, annars text — aldrig en länk till ingenstans. Raderna är
 * otypade, så fälten smalnas här och inte på ytorna.
 */
function personLank(
  companyId: string, personId: unknown, organizationId: unknown, namn: unknown, opts: { class?: string } = {},
): Raw {
  const text = String(namn ?? '').trim() || '—';
  if (typeof personId !== 'string' || !personId || typeof organizationId !== 'string' || !organizationId) {
    return opts.class ? html`<span class="${opts.class}">${text}</span>` : html`${text}`;
  }
  const href = `/app/c/${encodeURIComponent(companyId)}/relations/${encodeURIComponent(organizationId)}?person=${encodeURIComponent(personId)}`;
  // href före class, som entityLink: sökvägen är det som granskas.
  return html`<a href="${href}" class="${opts.class ? `${opts.class} entity` : 'entity'}">${text}</a>`;
}

/** Tystnad i dagar som läsbar chip: ju längre tyst, desto varmare färg. */
function silenceChip(days: number | null): Raw {
  if (days === null) return chip('Ingen kontakt', 'neg', '!');
  if (days >= 90) return chip(`${days} dagar`, 'neg', '!');
  if (days >= 30) return chip(`${days} dagar`, 'warn', '!');
  return chip(`${days} dagar`, 'ok', '✓');
}

const orgStatusText = (status: string): string =>
  status === 'customer' ? 'Kund' : status === 'prospect' ? 'Prospekt'
    : status === 'partner' ? 'Partner' : status === 'former' ? 'Tidigare' : 'Arkiverad';

const orgStatusChip = (status: string): Raw =>
  status === 'customer' ? chip('Kund', 'ok')
    : status === 'prospect' ? chip('Prospekt', 'info')
    : status === 'partner' ? chip('Partner', 'muted')
    : chip(orgStatusText(status), 'muted');

// ---------------------------------------------------------------------------
// F4: ursprunget, utskrivet.
//
// När AI:t är den huvudsakliga inmatningen blir "vem påstod det här?" en av de
// viktigaste sakerna på skärmen. Tre sorters påstående ser i dag identiska ut:
// ett faktum ur bokföringen, ett beslut av en människa och en gissning ur en
// mailsignatur. Märkningen skiljer dem åt — och den är TYST för det som en
// människa bestämt: den vanliga, säkra uppgiften ska inte bära dekoration.
// Bara det osäkra kostar uppmärksamhet.
// ---------------------------------------------------------------------------
interface ProvenanceView {
  source: ProvenanceSource; reason: string | null; source_system: string | null; source_ref: string | null;
}

function ursprungsMark(p: ProvenanceView | undefined, utanRad: 'tomt' | 'okant' = 'tomt'): Raw {
  if (!p) {
    return utanRad === 'okant'
      ? html` <span class="prov prov--fact" title="Skrevs innan ursprung började sparas — inte bekräftat av dig">ursprung okänt</span>`
      : html``;
  }
  switch (p.source) {
    case 'human': return html``;
    case 'accounting':
      return html` <span class="prov prov--fact" title="Härlett ur bokföringen${p.reason ? ` · ${p.reason}` : ''}">ur bokföringen</span>`;
    case 'sync':
    case 'ai':
    case 'import': break;
    default: {
      // En ny typvariant ska fälla bygget; oväntade lagrade värden får ändå ✦.
      const uttommande: never = p.source;
      void uttommande;
    }
  }
  const varifran = p.source_system
    ? `${kanalKalla(p.source_system)}${p.source_ref ? ` · ${p.source_ref}` : ''}`
    : p.reason || (p.source === 'ai' ? 'AI:ts tolkning' : p.source === 'import' ? 'importen' : 'synken');
  return html` <span class="prov prov--guess" role="img" aria-label="Inte bekräftad av dig" title="Inte bekräftad av dig · ${varifran}">✦</span>`;
}

/** Behöver uppgiften bekräftas? Ett faktum ur bokföringen gör det inte — det är
 *  redan verifierbart mot kundregistret. En gissning gör det. */
const behoverBekraftas = (p: ProvenanceView | undefined): boolean =>
  !p || (p.source !== 'human' && p.source !== 'accounting');

/** Samma form för varje uppgift: bara ett befintligt värde kan bekräftas.
 *  Formuläret följer spannet, eftersom form inte får ligga inuti span. */
function ursprungsfalt(f: {
  klass: string; varde: Raw; harVarde: boolean; p: ProvenanceView | undefined;
  action: string; dolt?: { namn: 'person_id' | 'interaction_id' | 'commitment_id'; id: string }; field: string; back: string;
}): Raw {
  if (!f.harVarde) return html`<span class="${f.klass}">${f.varde}</span>`;
  return html`<span class="${f.klass}">${f.varde}${ursprungsMark(f.p, 'okant')}</span>${behoverBekraftas(f.p)
    ? html`<form method="post" action="${f.action}">
        <input type="hidden" name="back" value="${f.back}">
        <input type="hidden" name="field" value="${f.field}">
        ${f.dolt ? html`<input type="hidden" name="${f.dolt.namn}" value="${f.dolt.id}">` : ''}
        <button class="btn btn--ghost btn--sm" type="submit" title="Bekräfta uppgiften — då skriver ingen synk över den">Stämmer</button>
      </form>`
    : ''}`;
}

type Handelsemal = {
  action: string; dolt?: { namn: 'interaction_id' | 'commitment_id'; id: string };
};

/** Källspeglingar och äldre händelser kräver inget rutinmässigt Stämmer. */
function handelsenBehoverBekraftas(p: ProvenanceView | undefined): boolean {
  if (!p) return false;
  switch (p.source) {
    case 'ai':
    case 'import': return true;
    case 'human':
    case 'sync':
    case 'accounting': return false;
    default: {
      const uttommande: never = p.source;
      return uttommande;
    }
  }
}

/** Varje gissning bär sitt eget mål, även ett uttryckligen borttaget datum. */
function handelsensGissningar(
  sort: 'interaction' | 'commitment', falt: EventFields | undefined, mal: Handelsemal, back: string,
): Raw {
  if (!falt) return html``;
  const lista: Array<[string, string, Raw]> = sort === 'interaction'
    ? [
      ['summary', 'Vad hände', html`${falt.summary ?? '—'}`],
      ['channel', 'Kanal', html`${falt.channel ? kanalNamn(falt.channel) : '—'}`],
      ['direction', 'Riktning', html`${falt.direction === 'inbound' ? 'Inkommande' : falt.direction === 'outbound' ? 'Utgående' : 'Intern'}`],
      ['occurred_at', 'Datum', html`${dayOf(falt.occurred_at)}`],
    ]
    : [
      ['body', 'Vad', html`${falt.body ?? '—'}`],
      ['direction', 'Vem lovar', html`${falt.direction === 'we_owe' ? 'Vi lovade' : 'De lovade'}`],
      // Löftets tider heter som överallt annars (FR-31); formuläret Rätta behåller Lovades.
      ['due_date', LOFTETS_TIDER.senast, html`${falt.due_date ?? '—'}`],
      ['status', 'Status', statusChip(falt.status ?? '')],
      ['occurred_at', LOFTETS_TIDER.lovat, html`${dayOf(falt.occurred_at)}`],
    ];
  return html`${lista.map(([field, etikett, varde]) => handelsenBehoverBekraftas(falt.provenance[field])
    ? html`<div class="uppgift"><span class="k">${etikett}</span>${ursprungsfalt({
      klass: 'v', varde, harVarde: true, p: falt.provenance[field], ...mal, field, back,
    })}</div>` : '')}`;
}

/** En människas ändring av en källhändelse syns utan att handvägen får dekoration. */
function rattadAvDig(sourceSystem: string, provenance: EventFields['provenance']): boolean {
  return sourceSystem !== 'manual' && Object.values(provenance).some((p) => p.source === 'human');
}

/** Samma hopfällda rättelseform på båda ytorna; utan relation finns inget formulärmål. */
function rattaHandelse(
  sort: ThreadKind, falt: EventFields | undefined, mal: Handelsemal | undefined, back: string, idag: string,
): Raw {
  let innehall: Raw;
  if (!falt || !mal) return html``;
  const fore = (field: string, value: string) => html`<input type="hidden" name="fore_${field}" value="${value}">`;
  const val = (value: string, label: string, current: string) =>
    html`<option value="${value}"${value === current ? html` selected` : ''}>${label}</option>`;
  switch (sort) {
    case 'interaction':
      innehall = html`<label>Vad hände<input type="text" name="summary" maxlength="2000" value="${falt.summary ?? ''}"></label>${fore('summary', falt.summary ?? '')}
        <label>Kanal<select name="channel">${['email', 'meeting', 'call', 'issue', 'note'].map((channel) => val(channel, kanalNamn(channel), falt.channel ?? ''))}</select></label>${fore('channel', falt.channel ?? '')}
        <label>Riktning<select name="direction">${[['inbound', 'Inkommande'], ['outbound', 'Utgående'], ['internal', 'Intern']].map(([value, label]) => val(value!, label!, falt.direction))}</select></label>${fore('direction', falt.direction)}
        <label>Datum<input type="date" name="occurred_at" value="${dayOf(falt.occurred_at)}"></label>${fore('occurred_at', dayOf(falt.occurred_at))}`;
      break;
    case 'commitment':
      innehall = html`<label>Vad<input type="text" name="body" maxlength="2000" value="${falt.body ?? ''}"></label>${fore('body', falt.body ?? '')}
        <label>Vem lovar<select name="direction">${val('we_owe', 'Vi lovade', falt.direction)}${val('they_owe', 'De lovade', falt.direction)}</select></label>${fore('direction', falt.direction)}
        <label>Senast<input type="date" name="due_date" value="${falt.due_date ?? ''}"></label>${fore('due_date', falt.due_date ?? '')}
        <label style="flex-direction:row;gap:9px;align-items:flex-start"><input type="checkbox" name="inget_forfallodatum" value="ja" style="width:auto;margin-top:2px"> Inget förfallodatum</label>
        <label>Lovades<input type="date" name="occurred_at" max="${idag}" value="${dayOf(falt.occurred_at)}"></label>${fore('occurred_at', dayOf(falt.occurred_at))}`;
      break;
    case 'commitment_closed':
    case 'invoice':
    case 'payment': return html``;
    default: {
      const uttommande: never = sort;
      return uttommande;
    }
  }
  return html`<details class="rattaform"><summary>Rätta</summary><form method="post" action="${mal.action}">
    <input type="hidden" name="back" value="${back}">
    ${mal.dolt ? html`<input type="hidden" name="${mal.dolt.namn}" value="${mal.dolt.id}">` : ''}
    ${innehall}
    <button class="btn btn--primary btn--sm" type="submit">Spara</button>
    <p class="hint">Det du sparar här räknas som ditt beslut. Fält du inte ändrar fortsätter följa källan.</p>
  </form></details>`;
}

// Fast fältordning håller namn, roll och kontaktvägar under samma ursprungsregel.
const PERSONFALT = [
  ['name', 'person__n'],
  ['role_title', 'person__r'],
  ['email', 'person__e'],
  ['phone', 'person__e'],
] as const;

// ---------------------------------------------------------------------------
// Dagsytan (F2). Landningen för relationsdelen.
//
// Designens viktigaste beslut sitter här: listan är KAPAD och visar aldrig
// totalen. "412 kontakter försenade" förvandlar verktyget från assistent till
// anklagelse; en lista som kan nå noll skapar ett arbetspass med slut.
// Varje kort bär sitt skäl, och skälet är både rangordningen och
// öppningsrepliken.
// ---------------------------------------------------------------------------
viewRouter.get('/c/:companyId/idag', pageFor('idag', 'Idag', async (client, companyId, req) => {
  const t = await todayView(client, companyId, { include_unconfirmed_ai: INCLUDE_UNCONFIRMED_AI_COMMITMENTS });
  // Kortets källrad bär samma tillägg som tråden och åtagandevyn, ur samma fält
  // lästa i en samlad fråga över dagens löften. Samma fält bär löftesdagens
  // ursprung till märket efter Lovat, som på de två andra ytorna.
  const lofteFalt = await getEventFields(client, companyId, {
    interaction_ids: [], commitment_ids: t.commitments.map((c) => c.id as string),
  });
  const rattade = new Set(Object.values(lofteFalt.commitments)
    .filter((falt) => rattadAvDig(falt.source_system, falt.provenance)).map((falt) => falt.id));
  // FR-39, Davids besked 2026-10-16: ett obekräftat AI-löfte syns direkt på Idag,
  // märkt ✦ och med Stämmer på kortet. Obekräftat betyder att textens ursprung
  // är `ai` — samma definition som UNCONFIRMED_AI_COMMITMENT_SQL, så att kortet
  // och listans `unconfirmed_ai` aldrig säger olika om samma rad. Övriga fält
  // bekräftas i tråden och åtagandevyn.
  const textensUrsprung = (id: string) => lofteFalt.commitments[id]?.provenance.body;
  const obekraftatAi = (id: string): boolean => textensUrsprung(id)?.source === 'ai';
  const back = `/app/c/${companyId}/idag`;
  const antal = t.relations.length + t.commitments.length;

  return html`<div class="page-head"><div>${eyebrow('Idag')}<h1>Vad som behöver dig nu</h1>
      <p class="lede">${
        t.quiet
          ? 'Inget väntar. Nya rader dyker upp när något förfaller eller när det blir tyst för länge.'
          : html`${String(antal)} ${antal === 1 ? 'sak' : 'saker'} — dagens lista, inte alla relationer.`
      }</p></div>
      <div class="actions"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/relations">Alla relationer →</a></div></div>
    ${felNotis(req)}
    ${
      t.quiet
        ? html`<div class="empty"><div class="big">Avbetat för i dag 🎉</div>
            Loggade kontakter och stängda löften försvinner härifrån. ${CAPTURE_TEXTS.todayQuiet}</div>`
        : ''
    }
    ${
      t.relations.length > 0
        ? html`<h2 style="margin-top:6px">Att höra av sig till</h2>
            <div class="today">${t.relations.map((s) => html`<article class="today__card">
              <div class="today__head">
                ${entityLink(companyId, 'relation', s.organization_id, s.organization, { class: 'today__who' })}
                ${s.overdue_commitments > 0 ? chip(`${s.overdue_commitments} förfallet löfte`, 'neg', '!') : ''}
                ${s.status === 'prospect' && s.sfar !== 'privat' ? chip('Prospekt', 'info') : ''}
                ${(s.revenue_share_permille ?? 0) >= 200 ? chip(`${pct(s.revenue_share_permille)} av omsättningen`, 'muted') : ''}
                ${s.revenue_12m_ore > 0 ? html`<span class="today__amt">${kronor(s.revenue_12m_ore)}</span>` : ''}
              </div>
              <p class="today__why">${s.reasons.join(' · ')}${
                s.person ? html` <span class="muted">— kontakt: ${personLank(companyId, s.person.id, s.organization_id, s.person.name)}${s.person.email ? html` · ${s.person.email}` : ''}</span>` : ''
              }</p>
              <div class="quick">
                ${rowAction(`/app/c/${companyId}/relations/${s.organization_id}/log`, 'Hörde av mig', { primary: true, back })}
                ${rowAction(`/app/c/${companyId}/relations/${s.organization_id}/snooze`, 'Skjut upp', { fields: { days: '14' }, back })}
                ${rowMenu(`t-${s.organization_id}`, [
                  menuAction(`/app/c/${companyId}/relations/${s.organization_id}/snooze`, 'Skjut upp 3 dagar', { fields: { days: '3' }, back }),
                  menuAction(`/app/c/${companyId}/relations/${s.organization_id}/snooze`, 'Skjut upp 3 månader', { fields: { days: '90' }, back }),
                  html`<div class="rowmenu__sep"></div>`,
                  menuAction(`/app/c/${companyId}/relations/${s.organization_id}/mute`, 'Föreslå aldrig', { fields: { muted: 'true' }, back, neg: true }),
                ])}
              </div>
            </article>`)}</div>`
        : ''
    }
    ${
      t.commitments.length > 0
        ? html`<h2 style="margin-top:18px">Löften som förfaller</h2>
            <div class="today">${t.commitments.map((c) => html`<article class="today__card">
              <div class="today__head">
                ${c.direction === 'we_owe' ? chip('Vi lovade', 'warn') : chip('De lovade', 'info')}
                ${c.overdue ? chip('Förfallet', 'neg', '!') : chip(`${LOFTETS_TIDER.senast} ${c.due_date as string}`, 'muted')}
                ${/* Har löftet en organisation går namnet dit. Saknas den går
                      personens namn till hennes personläge i hennes relation
                      (story 4.3). Har inte heller hon någon relation finns ingen
                      sida att gå till, och namnet står som text hellre än som en
                      länk till ingenstans. */ ''}
                ${c.organization_id
                  ? entityLink(companyId, 'relation', c.organization_id as string, c.organization_name, { class: 'today__who' })
                  : personLank(companyId, c.person_id, c.person_organization_id, c.person_name ?? '—', { class: 'today__who' })}
              </div>
              <p class="today__why">${c.body as string}${obekraftatAi(c.id as string) ? ursprungsMark(textensUrsprung(c.id as string)) : ''}<span class="muted"> · ${LOFTETS_TIDER.lovat} ${lovatVarde(c.occurred_at, c.source_system, lofteFalt.commitments[c.id as string]?.provenance.occurred_at)} via ${kallrad(companyId, { sort: 'handelse', source_system: c.source_system, source_ref: c.source_ref }, rattade.has(c.id as string))}</span></p>
              <div class="quick">
                ${rowAction(`/app/c/${companyId}/commitments/${c.id as string}/done`, 'Klar', { primary: true, back })}
                ${rowAction(`/app/c/${companyId}/commitments/${c.id as string}/snooze`, 'Skjut upp', { fields: { days: '7' }, back })}
                ${obekraftatAi(c.id as string)
                  ? rowAction(`/app/c/${companyId}/commitments/${c.id as string}/confirm`, 'Stämmer', { fields: { field: 'body' }, back })
                  : ''}
                ${rowMenu(`tc-${c.id as string}`, [
                  menuAction(`/app/c/${companyId}/commitments/${c.id as string}/snooze`, 'Skjut upp 1 dag', { fields: { days: '1' }, back }),
                  menuAction(`/app/c/${companyId}/commitments/${c.id as string}/snooze`, 'Skjut upp 30 dagar', { fields: { days: '30' }, back }),
                  html`<div class="rowmenu__sep"></div>`,
                  menuAction(`/app/c/${companyId}/commitments/${c.id as string}/drop`, 'Avskriv löftet', { back, neg: true }),
                ])}
              </div>
            </article>`)}</div>`
        : ''
    }
    ${
      t.quiet ? '' : html`<p class="muted" style="font-size:12.5px;margin-top:16px">Systemet föreslår — du skriver och skickar. Ingenting går härifrån ut till en kund.</p>`
    }`;
}));

// F5: sökning över fyra register på en gång.
//
// Poängen är inte fulltext utan att man slipper VETA var något ligger. Samma
// bolag kan finnas som prospekt i relationen och som kund i redovisningen; en
// person kan bo i kundregistrets kontakter eller i relationen. Att kräva att
// användaren håller reda på vilket innan hen får söka är att lägga systemets
// struktur på användaren.
viewRouter.get('/c/:companyId/sok', pageFor('sok', 'Sök', async (client, companyId, req) => {
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '';
  const hits = q.trim().length >= 2 ? await searchCrm(client, companyId, q) : [];
  // En person öppnas i sitt personläge i sin RELATION (story 4.3) — det är där
  // hennes historik finns. Saknar hon organisation finns ingen sida att gå
  // till, och namnet står som text: en länk till en ofiltrerad lista hade sett
  // ut som en väg till personen utan att vara det (UX K4).
  const traff = (h: { kind: string; href_id: string; organization_id: string | null; title: string }): Raw =>
    h.kind === 'organization' ? entityLink(companyId, 'relation', h.href_id, h.title, { class: 'sok__t' })
      : h.kind === 'customer' ? entityLink(companyId, 'customer', h.href_id, h.title, { class: 'sok__t' })
      : h.kind === 'supplier' ? entityLink(companyId, 'supplier', h.href_id, h.title, { class: 'sok__t' })
      : personLank(companyId, h.href_id, h.organization_id, h.title, { class: 'sok__t' });
  const märke = (kind: string): Raw =>
    kind === 'organization' ? chip('Relation', 'info') : kind === 'person' ? chip('Person', 'muted')
      : kind === 'customer' ? chip('Kund', 'ok') : chip('Leverantör', 'muted');

  return html`<div class="page-head"><div>${eyebrow('Sök')}<h1>Hitta ett bolag eller en person</h1>
      <p class="lede">Söker i relationer, personer, kundregistret och leverantörsregistret på en gång — du ska slippa veta var något ligger.</p></div></div>
    <form class="soksida" method="get" action="/app/c/${companyId}/sok" role="search">
      <input type="search" name="q" value="${q}" placeholder="Namn, org.nr eller e-post" aria-label="Sök" maxlength="120" autofocus>
      <button class="btn btn--primary btn--sm" type="submit">Sök</button>
    </form>
    ${
      q.trim().length < 2
        ? html`<div class="empty"><div class="big">Skriv minst två tecken</div>
            Namn, organisationsnummer eller e-postadress. Exakta träffar hamnar överst.</div>`
        : hits.length === 0
          ? html`<div class="empty"><div class="big">Inget matchade "${q}"</div>
              Prova en del av namnet. En relation som aldrig fått en kontaktpunkt syns fortfarande under <a href="/app/c/${companyId}/relations">Relationer</a>.</div>`
          : html`<ol class="sok">${hits.map((h) => html`<li class="sok__rad">
              ${märke(h.kind)}
              ${traff(h)}
              ${h.subtitle ? html`<span class="sok__u">${h.subtitle}</span>` : ''}
            </li>`)}</ol>`
    }`;
}));

viewRouter.get('/c/:companyId/relations', pageFor('relations', 'Relationer', async (client, companyId, req) => {
  const state = await relationState(client, companyId);
  // Förslagen räknas ur samma resultat — inte ur en andra körning av samma fråga.
  const suggestions = await contactSuggestions(client, companyId, { rows: state });
  const policy = await getRetention(client, companyId);
  return html`<div class="page-head"><div>${eyebrow('Relationer')}<h1>Vem vi pratar med</h1>
      <p class="lede">${CAPTURE_TEXTS.relationsLede}</p></div>
      <div class="actions"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/relations/privata-forslag">Förslag: privata poster →</a></div></div>
    ${/* Utan notisen försvinner varje fel från handgreppen som landar här —
         formuläret ser ut att inte ha gjort någonting alls. Exakt den tystnad
         som gjorde de tidigare felen svåra att upptäcka. */ ''}
    ${felNotis(req)}
    ${
      suggestions.suggestions.length > 0
        ? html`<div class="panel"><div class="panel__head"><h2>Att höra av sig till</h2></div>
            <div class="panel__body">
              <div class="table-wrap"><table><thead><tr><th>Vem</th><th>Kontaktperson</th><th>Varför</th></tr></thead><tbody>
                ${suggestions.suggestions.slice(0, 8).map((s) => html`<tr>
                  <td>${entityLink(companyId, 'relation', s.organization_id, s.organization)}</td>
                  <td>${s.person ? html`${s.person.name}${s.person.email ? html` <span class="muted">${s.person.email}</span>` : ''}` : '—'}</td>
                  <td>${s.reasons.map((r, i) => html`${i > 0 ? ' · ' : ''}${r}`)}</td></tr>`)}
                </tbody></table></div>
              <p class="muted" style="font-size:12.5px;margin:10px 14px 0">Förslag, inget utskick. Systemet skickar aldrig något till en kund — du skriver och skickar själv.</p>
            </div></div>`
        : ''
    }
    <h2 style="margin-top:18px">Alla relationer</h2>
    ${
      state.length === 0
        ? html`<div class="empty"><div class="big">Inga relationer ännu</div>
            ${CAPTURE_TEXTS.relationsEmpty}
            Vill du börja nu lägger du upp den första nedan — det tar tio sekunder och kräver ingen AI.</div>`
        : html`<div class="table-wrap"><table>
            <thead><tr><th>Organisation</th><th>Läge</th><th>Senaste kontakt</th><th class="num">Öppna löften</th><th class="num">Omsättning 12 mån</th><th class="num">Andel</th><th></th></tr></thead>
            <tbody>${state.map((r) => html`<tr>
              <td>${entityLink(companyId, 'relation', r.organization_id, r.name)}</td>
              <td>${orgStatusChip(r.status)}${
                /* Utan koppling till kundregistret hämtas ingen omsättning, och
                   raden skulle visa 0 kr utan att säga varför. Gör det synligt. */
                r.customer_id ? '' : html` ${chip('Ej i kundregistret', 'warn', '!')}`
              }</td>
              <td>${silenceChip(r.days_silent)}</td>
              <td class="num">${r.open_commitments}${r.overdue_commitments > 0 ? html` ${chip(`${r.overdue_commitments} förfallna`, 'neg', '!')}` : ''}</td>
              <td class="num">${amount(r.revenue_12m_ore, { unit: false })}</td>
              <td class="num">${pct(r.revenue_share_permille)}</td>
              <td><div class="quick">${
                rowAction(`/app/c/${companyId}/relations/${r.organization_id}/log`, 'Hörde av mig',
                  { primary: true, back: `/app/c/${companyId}/relations` })
              }${rowMenu(`r-${r.organization_id}`, [
                menuAction(`/app/c/${companyId}/relations/${r.organization_id}/snooze`, 'Skjut upp 2 veckor',
                  { fields: { days: '14' }, back: `/app/c/${companyId}/relations` }),
                menuAction(`/app/c/${companyId}/relations/${r.organization_id}/snooze`, 'Skjut upp 3 månader',
                  { fields: { days: '90' }, back: `/app/c/${companyId}/relations` }),
                html`<div class="rowmenu__sep"></div>`,
                menuAction(`/app/c/${companyId}/relations/${r.organization_id}/mute`, 'Föreslå aldrig',
                  { fields: { muted: 'true' }, back: `/app/c/${companyId}/relations`, neg: true }),
              ])}</div></td></tr>`)}
            </tbody></table></div>`
    }
    ${/* F6: ett tomt tillstånd utan nästa steg är en återvändsgränd. Formuläret
         står här av samma skäl som på kund- och fakturasidorna: den som vill
         börja för hand ska kunna det, utan AI och utan API-kontraktet. */ ''}
    <div class="panel" style="margin-top:22px;max-width:560px">
      <div class="panel__head"><h2>Ny relation</h2></div>
      <div class="panel__body" style="padding:16px">
        <form method="post" action="/app/c/${companyId}/relations/create" style="display:flex;flex-direction:column;gap:12px">
          <label class="field" style="margin:0"><span>Namn</span><input type="text" name="name" required maxlength="200" placeholder="Nordic Vision Retail AB"></label>
          <label class="field" style="margin:0"><span>Org.nr (valfritt)</span><input type="text" name="org_number" maxlength="20"></label>
          <button class="btn btn--primary" type="submit" style="align-self:flex-start">Skapa relation</button>
          <p class="hint" style="margin:0">Finns bolaget redan i kundregistret kopplas det ihop automatiskt, och omsättningen räknas fram direkt.</p>
        </form>
      </div>
    </div>

    ${/* Gallringen är den enda inställning som styr att relationsdata FÖRSVINNER,
         och den gick tidigare bara att sätta via AI eller API. Det är samma
         strukturella brist som resten av ombyggnaden handlat om: ett handgrepp
         utan knapp. Den bor här, hos datan den gallrar, och inte under System —
         beslutet hör ihop med det man ser på sidan. */ ''}
    <div class="panel" style="margin-top:18px;max-width:560px">
      <div class="panel__head"><h2>Gallring av relationsdata</h2></div>
      <div class="panel__body" style="padding:16px">
        <p class="lede" style="margin-top:0">Kontaktpunkter och stängda löften raderas när de blivit äldre än perioden. ${
          policy.retention_months === null
            ? html`${chip('Ingen period satt', 'warn', '!')} Gallring körs aldrig på en gissad period — den måste anges.`
            : html`${chip(retentionPeriodText(policy.retention_months), 'ok', '✓')} är satt.`
        }</p>
        <form method="post" action="/app/c/${companyId}/relations/retention" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
          <label class="field" style="margin:0"><span>Spara i (månader)</span>
            <input type="number" name="retention_months" min="1" max="240" inputmode="numeric" style="width:120px"
              value="${policy.retention_months === null ? '' : String(policy.retention_months)}" placeholder="84"></label>
          <button class="btn btn--primary btn--sm" type="submit">Spara period</button>
        </form>
        <p class="hint" style="margin:10px 0 0">
          12 = 1 år · 36 = 3 år · 84 = 7 år. Tomt fält stänger av gallringen helt.
          Relationsdata är <strong>inte</strong> räkenskapsinformation: bokföringens sjuårskrav
          gäller verifikaten, inte mailhistoriken. Perioden är därför ditt val, inte lagens.
        </p>
        <div class="quick" style="margin-top:12px">
          <form method="post" action="/app/c/${companyId}/relations/purge" style="margin:0">
            <button class="btn btn--ghost btn--sm" type="submit" ${
              policy.retention_months === null ? html`disabled` : ''
            }>Gallra nu…</button>
          </form>
          <span class="hint">Raderingen går inte att ångra, så den läggs som förslag i <a href="/app/c/${companyId}/approvals">Att göra</a> — inget försvinner förrän du godkänt det där.</span>
        </div>
      </div>
    </div>`;
}));

// Gallringsperioden. Tomt fält = stäng av gallringen (null), vilket är något
// ANNAT än ett ogiltigt tal — det senare skickas vidare och avvisas av schemat
// så att notisen syns, i stället för att tyst tolkas som "stäng av".
viewRouter.post('/c/:companyId/relations/retention', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const raw = String((req.body as { retention_months?: unknown }).retention_months ?? '').trim();
  await runViewAction(req, res, companyId, 'set_crm_retention',
    { retention_months: raw === '' ? null : Number(raw) }, `/app/c/${companyId}/relations`);
}));

// Gallringen själv är känslig och hamnar i Att göra. Perioden läses ur bolagets
// policy vid POST:en och fryses i förslaget, så att godkännandet kör på den
// period David såg — inte på en period som ändrats medan förslaget låg i kön.
// Utan policy köas inget. Formulärets fält läses aldrig (A-3, FR-34).
viewRouter.post('/c/:companyId/relations/purge', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const { retention_months: months } = await withTenantTransaction(getUserId(req), companyId, (client) =>
    getRetention(client, companyId));
  if (months === null) {
    res.redirect(`/app/c/${companyId}/relations?fel=${encodeURIComponent(RETENTION_MISSING_ERROR)}`);
    return;
  }
  await runViewAction(req, res, companyId, 'purge_crm_data', { older_than_months: months }, `/app/c/${companyId}/relations`);
}));

// F6: skapa en relation för hand. Samma action som AI:t använder — men eftersom
// en människa kör den blir ursprunget 'human' (F4) och skyddat mot nästa synk.
viewRouter.post('/c/:companyId/relations/create', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const text = (k: string): string | undefined => {
    const v = b[k];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  await runViewAction(req, res, companyId, 'upsert_crm_organization', {
    name: text('name') ?? '',
    ...(text('org_number') ? { org_number: text('org_number') } : {}),
  }, `/app/c/${companyId}/relations`);
}));

// ---------------------------------------------------------------------------
// Förslag: privata poster (steg 3, D; beställningen 9/11, krav 8).
//
// "David godkänner listan innan något flyttas." Sidan LÄSER förslaget (samma
// funktion som list_crm_privata_forslag) och skriver ingenting, inte ens
// «Privat (<förnamn>)». Två POST-vägar skriver: flytten och ångra. Båda kräver
// samma ursprung, en cookie-session (en agent når aldrig vyns POST-vägar,
// auth.ts) och ägarrollen i bolaget, och ingen åtgärd anropar dem. Vägarna står
// före /relations/:orgId, som annars hade fångat "privata-forslag" som ett id.
// ---------------------------------------------------------------------------

/** Ägaren i en människas session. Underkonsult, medlem och administratör får se men inte flytta. */
function assertAgarensSession(req: Request, role: string): void {
  if (req.auth?.actor !== 'human') throw new ForbiddenError('human_required', 'Flytten görs av en människa i webbläsaren.');
  if (role !== 'owner') throw new ForbiddenError('only_owner', 'Bara bolagets ägare kan flytta poster till Privat.');
}

// Rättningsvarv 3b: ingen fritext i adressen. Felet går till sidan som sin kod och
// radens nyckel (slag:id); sidan ritar texten ur crmPrivat och namnet ur
// databasen. Ett namn eller ett åtagandes text i adressen hamnar annars i
// åtkomstloggar och i webbläsarens historik. Allt annat i ?fel= ritas inte.
const FELKOD = /^[a-z_]{1,64}$/;

/** Omdirigeringen efter ett fel: bara koden, och radens nyckel när den är känd. */
function privatFelAdress(tillbaka: string, err: BadRequestError | ConflictError, rad: unknown): string {
  const kod = FELKOD.test(err.code) ? err.code : 'okant_fel';
  return `${tillbaka}?fel=${kod}${typeof rad === 'string' && FLYTT_NYCKEL.test(rad) ? `&rad=${rad}` : ''}`;
}

/** Felkoden och radnyckeln ur adressen, eller null. */
function privatFelKod(req: Request): { kod: string; nyckel: string | null; slag: 'organisation' | 'atagande' | null } | null {
  const kod = req.query.fel;
  if (typeof kod !== 'string' || !FELKOD.test(kod)) return null;
  const rad = typeof req.query.rad === 'string' ? FLYTT_NYCKEL.exec(req.query.rad) : null;
  return { kod, nyckel: rad ? rad[0] : null, slag: rad ? rad[1] as 'organisation' | 'atagande' : null };
}

viewRouter.get('/c/:companyId/relations/privata-forslag', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const { name, body } = await withTenantTransaction(userId, companyId, async (client, role) => {
    const company = await loadCompany(client, companyId);
    const f = await privataForslag(client, companyId);
    const agare = role === 'owner' && req.auth?.actor === 'human';
    const fel = privatFelKod(req);
    const b = html`<div class="page-head"><div>${eyebrow('Relationer')}<h1>Förslag: privata poster</h1>
        <p class="lede">Poster som ser privata ut, och varför. Ingenting flyttas förrän du kryssar i och trycker på knappen.
          <a href="/app/c/${companyId}/relations">← Relationer</a></p></div></div>
      ${fel ? html`<p class="notice">${flyttFelText(fel.kod, f, fel.nyckel)}</p>` : ''}
      ${
        f.rader.length === 0
          ? html`<div class="empty"><div class="big">Inga förslag</div>
              Inget ser privat ut just nu. Svealands Elbolag, organisationer som anteckningen markerar som privata och
              privata ärenden under den interna organisationen dyker upp här.</div>`
          : html`<form method="post" action="/app/c/${companyId}/relations/privata-forslag/flytta">
              <div class="table-wrap"><table>
                <thead><tr><th>Flytta</th><th>Post</th><th>Varför den ser privat ut</th><th>Förslag</th></tr></thead>
                <tbody>${f.rader.map((r, i) => html`<tr>
                  <td><input type="checkbox" name="val" value="${r.nyckel}" id="pf-${String(i)}"${
                    r.forkryssad ? html` checked` : ''}${r.hinder || !agare ? html` disabled` : ''}></td>
                  <td><label for="pf-${String(i)}">${r.slag === 'organisation' ? chip('Organisation', 'info') : chip('Åtagande', 'muted')}
                    ${r.slag === 'organisation'
                      ? entityLink(companyId, 'relation', r.id, r.namn)
                      : html`${minRubrik(r.namn)}`}</label>${
                    r.organisation ? html` <span class="muted">· ${r.organisation}</span>` : ''}</td>
                  <td>${r.skal}</td>
                  <td>${r.forslag}${r.hinder ? html`<div class="hint">${chip('Går inte', 'warn', '!')} ${r.hinder}.</div>` : ''}</td>
                </tr>`)}</tbody>
              </table></div>
              ${agare
                ? html`<div class="quick" style="margin-top:14px">
                    <button class="btn btn--primary" type="submit">Flytta de valda till Privat</button></div>`
                : html`<p class="notice">Bara bolagets ägare kan flytta poster till Privat.</p>`}
              <p class="hint">Allt du kryssat i flyttas i en och samma omgång, och ingenting annat. Efteråt får du ett kvitto
                med vad som flyttades och en ångra-länk per rad. Klara och avskrivna åtaganden rörs inte.</p>
            </form>`
      }`;
    return { name: company.name, body: b };
  });
  res.type('html').send(layout({ title: 'Förslag: privata poster', companyId, companyName: name, active: 'relations', body }).value);
}));

viewRouter.post('/c/:companyId/relations/privata-forslag/flytta', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const raw = (req.body as { val?: unknown }).val;
  const valda = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).filter((v): v is string => typeof v === 'string');
  const tillbaka = `/app/c/${companyId}/relations/privata-forslag`;
  try {
    const utfall = await withTenantTransaction(userId, companyId, async (client, role) => {
      assertAgarensSession(req, role);
      return flyttaTillPrivat(client, companyId, userId, valda);
    });
    res.redirect(303, `${tillbaka}/kvitto/${utfall.flytt_id}`);
  } catch (err) {
    if (err instanceof BadRequestError || err instanceof ConflictError) {
      res.redirect(303, privatFelAdress(tillbaka, err, (err.details as { nyckel?: unknown } | undefined)?.nyckel));
      return;
    }
    throw err;
  }
}));

/** En rad i kvittot, i ord. */
function flyttRadText(r: FlyttRad): Raw {
  if (r.slag === 'organisation') {
    const roll = (r.fran.roll ?? null) !== (r.till.roll ?? null)
      ? html`, roll ${r.fran.roll ? rollText(r.fran.roll) : '—'} → ${r.till.roll ? rollText(r.till.roll) : '—'}` : '';
    return html`${r.namn ?? 'Organisationen finns inte längre'}: ${sfarEtikett(r.fran.sfar)} → ${sfarEtikett(r.till.sfar)}${roll}${
      r.foljde_med > 0 ? html` · ${r.foljde_med === 1 ? '1 öppet åtagande' : `${String(r.foljde_med)} öppna åtaganden`} följde med` : ''}`;
  }
  return html`${r.namn ? minRubrik(r.namn) : 'Åtagandet finns inte längre'}: ${r.fran.organisation ?? '—'} → ${
    r.till.organisation ?? '—'}, ${sfarEtikett(r.fran.sfar)} → ${sfarEtikett(r.till.sfar)}`;
}

viewRouter.get('/c/:companyId/relations/privata-forslag/kvitto/:flyttId', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const flyttId = parseApprovalId(req.params.flyttId); // UUID-validering (404 vid ogiltigt)
  const { name, body } = await withTenantTransaction(userId, companyId, async (client, role) => {
    const company = await loadCompany(client, companyId);
    const k = await lasPrivatFlytt(client, companyId, flyttId);
    const agare = role === 'owner' && req.auth?.actor === 'human';
    const angrad = typeof req.query.angrad === 'string';
    const fel = privatFelKod(req);
    const b = html`<div class="page-head"><div>${eyebrow('Relationer')}<h1>Kvitto: flyttat till Privat</h1>
        <p class="lede">${String(k.rader.length)} ${k.rader.length === 1 ? 'rad flyttades' : 'rader flyttades'} ${k.nar.slice(0, 10)}.
          <a href="/app/c/${companyId}/relations/privata-forslag">← Förslagen</a></p></div></div>
      ${fel ? html`<p class="notice">${angraFelText(fel.kod, fel.slag)}</p>` : ''}
      ${angrad ? html`<p class="notice" style="${KLAR_STIL}">Raden är ångrad.</p>` : ''}
      <div class="table-wrap"><table>
        <thead><tr><th>Vad som flyttades</th><th></th></tr></thead>
        <tbody>${k.rader.map((r) => html`<tr>
          <td>${r.slag === 'organisation' ? chip('Organisation', 'info') : chip('Åtagande', 'muted')} ${flyttRadText(r)}</td>
          <td>${r.angrad
            ? chip('Ångrad', 'muted')
            : agare
              ? html`<form method="post" action="/app/c/${companyId}/relations/privata-forslag/angra" style="margin:0">
                  <input type="hidden" name="flytt_id" value="${k.flytt_id}">
                  <input type="hidden" name="nyckel" value="${r.nyckel}">
                  <button class="btn btn--ghost btn--sm" type="submit">Ångra</button></form>`
              : ''}</td>
        </tr>`)}</tbody>
      </table></div>
      <p class="hint">Ångra sätter tillbaka sfär, roll och organisation som de stod före flytten — om ingen har ändrat posten sedan dess.</p>`;
    return { name: company.name, body: b };
  });
  res.type('html').send(layout({ title: 'Kvitto: flyttat till Privat', companyId, companyName: name, active: 'relations', body }).value);
}));

viewRouter.post('/c/:companyId/relations/privata-forslag/angra', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const flyttId = parseApprovalId(b.flytt_id); // UUID-validering (404 vid ogiltigt)
  const nyckel = typeof b.nyckel === 'string' ? b.nyckel : '';
  const kvitto = `/app/c/${companyId}/relations/privata-forslag/kvitto/${flyttId}`;
  try {
    await withTenantTransaction(userId, companyId, async (client, role) => {
      assertAgarensSession(req, role);
      return angraPrivatFlytt(client, companyId, userId, flyttId, nyckel);
    });
    res.redirect(303, `${kvitto}?angrad=1`);
  } catch (err) {
    if (err instanceof BadRequestError || err instanceof ConflictError) {
      res.redirect(303, privatFelAdress(kvitto, err, nyckel));
      return;
    }
    throw err;
  }
}));

viewRouter.get('/c/:companyId/relations/:orgId', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const orgId = parseApprovalId(req.params.orgId);
  const filter: ThreadFilter = isThreadFilter(req.query.visa) ? req.query.visa : 'allt';
  // Läspositionen prövas före transaktionen (A-7): en ogiltig adress får husets
  // 400-sida med en fast text i stället för page():s "Något gick fel.", och
  // ingen fråga körs med den. Tom eller upprepad fore är också ogiltig.
  const harFore = req.query.fore !== undefined;
  const fore = harFore ? parseThreadCursor(req.query.fore) : null;
  if (harFore && fore === null) {
    res.status(400).type('html').send(errorPage(400, THREAD_CURSOR_ERROR).value);
    return;
  }
  // Personen prövas likadant (story 4.3): en tom, upprepad eller handskriven
  // ?person= får husets 400-sida med en fast text, och ingen fråga körs med den.
  const harPerson = req.query.person !== undefined;
  const personId = harPerson ? parsePersonParam(req.query.person) : null;
  if (harPerson && personId === null) {
    res.status(400).type('html').send(errorPage(400, PERSON_PARAM_ERROR).value);
    return;
  }
  const oppetFormular = parseOpenForm(req.query.oppna);
  const { name, objekt: objektnamn, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const o = await getOrganization(client, companyId, orgId) as {
      id: string; name: string; status: string; customer_id: string | null; customer_name: string | null;
      org_number: string | null; website: string | null; source: string | null; notes: string | null;
      sfar: string; roll: string | null;
      people: Array<{
        id: string; name: string; email: string | null; phone: string | null; role_title: string | null;
        sfar: string; provenance: Record<string, ProvenanceView>;
      }>;
      commitments: Array<{ id: string; direction: string; body: string; due_date: string | null; status: string; sfar: string }>;
      last_contact_at: string | null;
      provenance: Record<string, ProvenanceView>;
      name_aliases: Array<{ name: string }>;
    };
    const kundval = (await listCustomers(client, companyId, { includeInactive: true }) as Array<{
      id: string; customer_number: number; name: string; is_active: boolean;
    }>).filter((c) => c.is_active || c.id === o.customer_id);
    const kund = o.customer_id ? await getCustomer(client, companyId, o.customer_id) as KundkortetsUppgifter : null;
    // EN rad, inte hela bolagets aggregering — och arkiverade relationer får
    // visa sina egna tal på det kort man uttryckligen öppnat.
    const [state] = await relationState(client, companyId, { organization_id: orgId });
    const affarer = (await openDeals(client, companyId)).deals.filter((d) => d.organization_id === o.id);
    // Kandidater för sammanslagning: alla ANDRA relationer, arkiverade
    // inräknade (en arkiverad dubblett är fortfarande en dubblett). Ingen
    // automatisk dubblettgissning — att avgöra att två rader är samma bolag är
    // ett omdöme, och ett felaktigt förslag som ser auktoritativt ut är
    // farligare än inget.
    // Jämför hämtade id:n; adressens UUID kan ha ett annat skiftläge.
    const andra = (await listOrganizations(client, companyId))
      .filter((r) => r.id !== o.id) as Array<{ id: string; name: string }>;
    const krockId = mergeCandidate(req.query.krock, andra.map((a) => a.id));
    const krock = andra.find((a) => a.id === krockId);
    const forval = oppetFormular === 'slaihop'
      ? mergeCandidate(req.query.med, andra.map((a) => a.id)) : null;
    // Bara relationens egna personer kan väljas; en annan relations person eller
    // en okänd uuid ger 404 före tråden (A-7). Senaste kontakt är personens
    // egen, ur hennes kontaktpunkter.
    const vald = personId === null ? undefined : o.people.find((p) => p.id === personId);
    if (personId !== null && !vald) throw new NotFoundError('person');
    const valdId = vald?.id ?? null;
    const senasteKontakt = vald
      ? (await listPeople(client, companyId, { organization_id: o.id })).find((p) => p.id === vald.id)?.last_contact_at ?? null
      : null;
    // Roller i uppdrag (story 9.1): läses bara när en person är vald.
    const roller = vald ? await listPersonContractRoles(client, companyId, vald.id) : [];
    const uppdragsval = vald ? await listContractChoices(client, companyId) : [];
    // En rad extra avgör om det finns något äldre; bara de 60 första visas.
    const rader = await relationThread(client, companyId, orgId, {
      filter, limit: THREAD_PAGE_SIZE + 1, before: fore ?? undefined, person_id: vald?.id,
    });
    const harAldre = rader.length > THREAD_PAGE_SIZE;
    const thread = rader.slice(0, THREAD_PAGE_SIZE);
    const sistaVisade = thread.at(-1);
    const nastaMarkor = harAldre && sistaVisade ? formatThreadCursor(sistaVisade) : null;
    const eventFields = await getEventFields(client, companyId, {
      interaction_ids: thread.filter((e) => e.kind === 'interaction' && e.ref_id).map((e) => e.ref_id!),
      commitment_ids: thread.filter((e) => e.kind === 'commitment' && e.ref_id).map((e) => e.ref_id!),
    });
    const back = `/app/c/${companyId}/relations/${o.id}`;
    const oppna = o.commitments.filter((c) => c.status === 'open').length;

    // Fem uppgifter som kan komma varsomifrån — därför bär de sitt ursprung.
    const uppgifter: Array<{ field: string; label: string; value: Raw; harVarde: boolean }> = [
      { field: 'name', label: 'Namn', value: html`${o.name}`, harVarde: true },
      { field: 'org_number', label: 'Org.nr', value: html`${o.org_number ?? '—'}`, harVarde: Boolean(o.org_number) },
      { field: 'website', label: 'Webbplats', value: html`${o.website ?? '—'}`, harVarde: Boolean(o.website) },
      { field: 'status', label: 'Status', value: orgStatusChip(o.status), harVarde: true },
      {
        field: 'customer_id',
        label: 'Kund i registret',
        value: entityLink(companyId, 'customer', o.customer_id, o.customer_name ?? (o.customer_id ? 'Kundkortet' : '—')),
        harVarde: Boolean(o.customer_id),
      },
    ];

    // Sex nyckeltal, inte fler. Attio kapar sina "highlights" vid sex av samma
    // skäl: en ruta till kostar ingenting att lägga till och allt att läsa.
    // Alla sex är HÄRLEDDA ur bokföringen — ingen skriver in dem.
    const b = html`<div class="page-head"><div>${eyebrow('Relation')}<h1>${o.name}</h1>
        <p class="lede">${o.customer_id ? html`Kund i registret · ${entityLink(companyId, 'customer', o.customer_id, o.customer_name ?? 'Kundkortet')} · ` : ''}<a href="/app/c/${companyId}/relations">← Relationer</a></p></div>
        <div class="actions">${orgStatusChip(o.status)}${
          o.customer_id ? '' : html` <a href="/app/c/${companyId}/relations/${o.id}?oppna=uppgifter">${chip('Ej i kundregistret', 'warn', '!')}</a>`
        }</div></div>
      ${krock ? html`<p class="notice">Namnet bärs redan av <a href="/app/c/${companyId}/relations/${krock.id}">${krock.name}</a>. Två rader för samma bolag slås ihop i stället för att döpas om. <a class="btn btn--ghost btn--sm" href="${back}?oppna=slaihop&med=${krock.id}">Slå ihop ${krock.name} hit…</a></p>` : felNotis(req)}

      <div class="relation">
        <aside class="relation__facts">
          <div class="factcard">
            ${/* Sex tal, och ALLA sex härledda ur bokföringen — ingen skriver in
                 dem. Två av dem är hela skälet till att den här ytan finns:
                 obetalt och ofakturerad tid är fakta här och gissningar i varje
                 renodlat CRM. Attio måste fråga vad affären är värd; vi vet.
                 Därför får de plats framför "antal personer", som ändå står i
                 kortet nedanför. De sex står alltid där. Raderna Öppen affär
                 sist i kortet är inga nyckeltal: de kommer ur ärendeplattformen
                 genom affärscachen och står bara där när en färsk
                 ögonblicksbild har en öppen affär för relationen. */ ''}
            <div class="fact"><span class="k">Senaste kontakt</span><span class="v">${
              state?.last_contact_at
                ? html`${dayOf(state.last_contact_at)}${
                    state.days_silent === null ? '' : html` <span class="fact__sub">${String(state.days_silent)} d sedan</span>`
                  }`
                : '—'
            }</span></div>
            <div class="fact"><span class="k">Omsättning 12 mån</span><span class="v">${kronor(state?.revenue_12m_ore ?? 0)}</span></div>
            <div class="fact"><span class="k">Andel</span><span class="v">${pct(state?.revenue_share_permille ?? null)}</span></div>
            <div class="fact"><span class="k">Obetalt</span><span class="v">${
              (state?.open_receivable_ore ?? 0) > 0
                ? html`<a href="/app/c/${companyId}/receivables">${kronor(state!.open_receivable_ore)}</a>`
                : kronor(0)
            }</span></div>
            <div class="fact"><span class="k">Ofakturerad tid</span><span class="v">${
              (state?.unbilled_time_ore ?? 0) > 0
                ? html`<a href="/app/c/${companyId}/projects">${kronor(state!.unbilled_time_ore)}</a>`
                : kronor(0)
            }</span></div>
            <div class="fact"><span class="k">Öppna löften</span><span class="v">${String(oppna)}${
              (state?.overdue_commitments ?? 0) > 0 ? html` ${chip(`${state!.overdue_commitments} förfallna`, 'neg', '!')}` : ''
            }</span></div>${affarsfakta(companyId, affarer)}
          </div>

          ${/* F4: uppgifterna om bolaget — med sitt ursprung. Här, och inte i
               nyckeltalen ovanför, för att nyckeltalen ALLTID är härledda ur
               bokföringen; de här fem, statusen inräknad, kan komma varsomifrån. */ ''}
          <div class="factcard">
            <div class="factcard__head">Uppgifter</div>
            ${uppgifter.map((u) => kund && u.field === 'org_number'
              ? html`<div class="uppgift"><span class="k">Org.nr</span><span class="v">${kund.org_number ?? '—'} <span class="fact__sub">Sparas i kundregistret</span></span></div>`
              : html`<div class="uppgift">
              <span class="k">${u.label}</span>
              ${ursprungsfalt({ klass: 'v', varde: u.value, harVarde: u.harVarde, p: o.provenance[u.field],
                action: `/app/c/${companyId}/relations/${o.id}/confirm`, field: u.field, back })}
            </div>`)}
            ${/* Sfär och roll (steg 3). Utan "Stämmer": bekräftelsen gäller
                 kortets fem uppgifter: confirm_crm_value tar inte sfär eller roll. */ ''}
            <div class="uppgift"><span class="k">Sfär</span><span class="v">${sfarMarke(o.sfar)}${ursprungsMark(o.provenance.sfar)}</span></div>
            <div class="uppgift"><span class="k">Roll</span><span class="v">${o.roll ? rollText(o.roll) : '—'}${ursprungsMark(o.provenance.roll)}</span></div>
            <details class="rattaform"${oppetFormular === 'uppgifter' ? html` open` : ''}>
              <summary>Rätta uppgifter</summary>
              <form method="post" action="/app/c/${companyId}/relations/${o.id}/edit">
                <input type="hidden" name="back" value="${back}">
                <label>Namn<input type="text" name="name" maxlength="200" value="${o.name}"></label>
                <input type="hidden" name="fore_name" value="${o.name}">
                ${kund ? '' : html`<label>Org.nr<input type="text" name="org_number" maxlength="20" value="${o.org_number ?? ''}"></label>
                <input type="hidden" name="fore_org_number" value="${o.org_number ?? ''}">`}
                <label>Webbplats<input type="text" name="website" maxlength="200" value="${o.website ?? ''}"></label>
                <input type="hidden" name="fore_website" value="${o.website ?? ''}">
                <label>Status<select name="status">${(['prospect', 'customer', 'partner', 'former', 'archived'] as const).map((s) => html`<option value="${s}"${s === o.status ? html` selected` : ''}>${orgStatusText(s)}</option>`)}</select></label>
                <input type="hidden" name="fore_status" value="${o.status}">
                <label>Kund i registret<select name="customer_id">${o.customer_id ? '' : html`<option value="" selected>Ingen koppling</option>`}${kundval.map((c) => html`<option value="${c.id}"${c.id === o.customer_id ? html` selected` : ''}>${c.customer_number} · ${c.name}${c.is_active ? '' : ' (inaktiv)'}</option>`)}</select></label>
                <input type="hidden" name="fore_customer_id" value="${o.customer_id ?? ''}">
                <label>Roll<select name="roll">
                  <option value=""${o.roll ? '' : html` selected`}>— inte angiven —</option>
                  ${ORG_ROLLER.map((r) => html`<option value="${r}"${r === o.roll ? html` selected` : ''}>${rollText(r)}</option>`)}
                </select></label>
                <input type="hidden" name="fore_roll" value="${o.roll ?? ''}">
                <button class="btn btn--primary btn--sm" type="submit">Spara</button>
                <p class="hint">Det du sparar här räknas som ditt beslut. Fält du inte ändrar fortsätter följa källan.</p>
              </form>
              ${kund ? html`<form method="post" action="/app/c/${companyId}/relations/${o.id}/edit?handgrepp=kundkort">
                <input type="hidden" name="back" value="${back}">
                <input type="hidden" name="fore_customer_id" value="${kund.id}">
                <label>Org.nr<input type="text" name="org_number" maxlength="20" value="${kund.org_number ?? ''}"></label>
                <input type="hidden" name="fore_org_number" value="${kund.org_number ?? ''}">
                <button class="btn btn--primary btn--sm" type="submit">Spara org.nr</button>
                <p class="hint">Org.nr sparas på kundkortet i kundregistret och gäller för relationen. Ett tomt fält lämnas oförändrat.</p>
              </form>` : ''}
              ${/* B (leads beslut 18/11): sfären byts med set_crm_sfar. De öppna
                   åtagandena följer med bara när rutan är ikryssad, och klara och
                   avskrivna rörs aldrig. */ ''}
              <form method="post" action="/app/c/${companyId}/relations/${o.id}/sfar">
                <input type="hidden" name="back" value="${back}">
                <input type="hidden" name="mal" value="organisation">
                <label>Sfär<select name="sfar">
                  ${(['foretag', 'privat'] as const).map((s) => html`<option value="${s}"${s === o.sfar ? html` selected` : ''}>${sfarEtikett(s)}</option>`)}
                </select></label>
                <label><input type="checkbox" name="cascade" value="1"> De öppna åtagandena följer med</label>
                <button class="btn btn--ghost btn--sm" type="submit">Byt sfär</button>
                <p class="hint">Klara och avskrivna åtaganden stannar i sin sfär. En privat organisation kan inte vara kopplad till kundregistret.</p>
              </form>
              ${o.people.length === 0 && !o.commitments.some((c) => c.status === 'open') ? '' : html`<div class="sfarbyten">
                <p class="hint">Sfär per person och per öppet åtagande:</p>
                ${o.people.map((p) => sfarByteRad(companyId, o.id, back, 'person', p.id, p.name, p.sfar))}
                ${o.commitments.filter((c) => c.status === 'open').map((c) =>
                  sfarByteRad(companyId, o.id, back, 'atagande', c.id, minRubrik(c.body), c.sfar))}
              </div>`}
            </details>
          </div>

          ${kund ? kundkortetsFaktakort(companyId, o.id, back, kund) : ''}

          <div class="factcard">
            <div class="factcard__head">Personer</div>
            ${
              o.people.length === 0
                ? html`<p class="muted" style="font-size:13px;margin:0">Inga personer ännu. De läggs upp av synken när ett mail kommer in.</p>`
                : o.people.map((p) => html`<div class="person">
                    ${PERSONFALT.map(([field, klass]) => p[field] ? ursprungsfalt({
                      // Namnet väljer personen (UX K4); den valda bär flikarnas valform.
                      klass, varde: field !== 'name' ? html`${p[field]}`
                        : p.id === valdId
                          ? html`<a href="${lageHref(back, filter, p.id)}" class="threadtab is-active" aria-current="true">${p.name}</a>`
                          : html`<a href="${lageHref(back, filter, p.id)}">${p.name}</a>`,
                      harVarde: true, p: p.provenance?.[field],
                      action: `/app/c/${companyId}/relations/${o.id}/confirm`, dolt: { namn: 'person_id', id: p.id }, field, back,
                    }) : '')}</div>`)
            }
          </div>

          <div class="factcard">
            <div class="factcard__head">Kadens &amp; dämpning</div>
            ${/* F5: en kund på månadsretainer och en kund vartannat år kan inte
                 dela tystnadsgräns. Med en gemensam gräns fylls dagsytan med
                 namn som inte borde ligga där — och en lista med brus i lär
                 användaren att ignorera den. */ ''}
            <form method="post" action="/app/c/${companyId}/relations/${o.id}/cadence" class="kadens">
              <input type="hidden" name="back" value="${back}">
              <label for="kadens-${o.id}">Hör av mig var</label>
              <input id="kadens-${o.id}" type="number" name="cadence_days" min="1" max="3650"
                value="${state?.cadence_days === null || state?.cadence_days === undefined ? '' : String(state.cadence_days)}"
                placeholder="${String(DEFAULT_SILENCE_DAYS)}" inputmode="numeric">
              <span class="kadens__enhet">dagar</span>
              <button class="btn btn--ghost btn--sm" type="submit">Spara</button>
              <p class="hint">Tomt = bolagets standard (${String(DEFAULT_SILENCE_DAYS)} dagar). Klockan nollställs av kontakt, aldrig av inställningen.</p>
            </form>
            ${/* Dämpningen måste gå att ÅNGRA. En knapp som bara kan sättas är
                 en återvändsgränd: klickar man fel på en rad i dagsytan är
                 relationen tyst för alltid, och enda vägen tillbaka vore ett
                 API-anrop. Läget står utskrivet, och knappen växlar. */ ''}
            ${state?.muted || (state?.snoozed_until && state.snoozed_until >= new Date().toISOString().slice(0, 10))
              ? html`<p class="hint" style="margin:0">${state?.muted
                  ? html`${chip('Tystad', 'muted', '○')} Föreslås aldrig i dagsytan.`
                  : html`${chip('Uppskjuten', 'muted')} Tillbaka ${state!.snoozed_until}.`}</p>`
              : ''}
            <div class="quick">
              ${rowAction(`/app/c/${companyId}/relations/${o.id}/snooze`, 'Skjut upp 2 v', { fields: { days: '14' }, back })}
              ${state?.muted
                ? rowAction(`/app/c/${companyId}/relations/${o.id}/mute`, 'Föreslå igen', { primary: true, fields: { muted: 'false' }, back })
                : rowAction(`/app/c/${companyId}/relations/${o.id}/mute`, 'Föreslå aldrig', { fields: { muted: 'true' }, back })}
            </div>
          </div>

          ${/* F5: dubbletter är ingen bugg i synken utan en följd av att data
               kommer från flera håll. Utan sammanslagning delas historiken i
               två, och kortet ser komplett ut fast hälften saknas. */ ''}
          ${andra.length === 0 ? '' : html`<div class="factcard">
            <div class="factcard__head">Dubblett?</div>
            <details class="rattaform"${oppetFormular === 'slaihop' ? html` open` : ''}>
              <summary>Slå ihop en annan relation hit</summary>
              <form method="post" action="/app/c/${companyId}/relations/${o.id}/merge">
                <input type="hidden" name="back" value="${back}">
                <label>Den här försvinner<select name="merge_id" required>
                  <option value="">Välj relation…</option>
                  ${andra.map((a) => html`<option value="${a.id}"${a.id === forval ? html` selected` : ''}>${a.name}</option>`)}
                </select></label>
                <button class="btn btn--ghost btn--sm" type="submit">Slå ihop</button>
                <p class="hint">Kontakter, löften och personer flyttas hit. Tomma uppgifter fylls i. Vad som händer med statusen står på kortet i <a href="/app/c/${companyId}/approvals">Att göra</a>, och sammanslagningen går inte att ångra.</p>
              </form>
            </details>
          </div>`}

          ${/* Gravstenen efter en sammanslagning. Den syns här därför att den
               annars bara märks som något som INTE händer: synken slutar skapa
               en rad med det gamla namnet. Blir samma namn ett riktigt bolag
               längre fram måste man kunna se aliaset innan man tar bort det —
               en spärr man inte kan läsa går inte att ångra. */ ''}
          ${o.name_aliases.length === 0 ? '' : html`<div class="factcard">
            <div class="factcard__head">Tidigare namn</div>
            ${o.name_aliases.map((a) => html`<div class="uppgift">
              <span class="k">${a.name}</span>
              <span class="v">styrs hit</span>
              ${rowAction(`/app/c/${companyId}/relations/${o.id}/alias/remove`, 'Ta bort', { fields: { name: a.name }, back })}
            </div>`)}
            <p class="hint">Synken skapar ingen ny relation för de här namnen — de landar här i stället. Blir ett av dem ett eget bolag: ta bort det, så får det en egen rad vid nästa körning.</p>
          </div>`}
        </aside>

        <div class="relation__thread">
          ${vald ? personhuvud(companyId, o.id, back, filter, vald, senasteKontakt, roller, uppdragsval) : ''}
          ${/* Snabbregistrering överst i tråden: post-it-testet. Ett fält, en
               kanal, ett klick — och tystnadsklockan nollställs. Ingen AI. */ ''}
          <form method="post" action="/app/c/${companyId}/relations/${o.id}/log" class="quickcapture">
            <input type="hidden" name="back" value="${back}">
            <input type="text" name="summary" maxlength="2000" placeholder="Vad hände?">
            <select name="channel" aria-label="Kanal">
              <option value="note">Anteckning</option>
              <option value="email">Mail</option>
              <option value="call">Samtal</option>
              <option value="meeting">Möte</option>
            </select>
            <button class="btn btn--primary btn--sm" type="submit">Logga kontakt</button>
          </form>

          ${/* "Lova något". Man kunde markera löften klara, skjuta upp och
               avskriva — men inte skapa ett. Samma felklass som hela
               ombyggnaden handlade om: ett handgrepp utan knapp, så det enda
               sättet att registrera ett löfte som sades i ett samtal var att be
               AI:t om det. Lovades är valfritt och tomt betyder nu (FR-32);
               max är UTC-dagen som i Rätta, och servern är spärren. */ ''}
          <details class="loftesform">
            <summary>Lova något</summary>
            <form method="post" action="/app/c/${companyId}/relations/${o.id}/commit">
              <input type="hidden" name="back" value="${back}">
              <label>Vad<input type="text" name="body" maxlength="2000" required placeholder="Skicka tidplan för fas 2."></label>
              <div class="loftesform__rad">
                <label>Vem lovar<select name="direction">
                  <option value="we_owe">Vi lovade</option>
                  <option value="they_owe">De lovade</option>
                </select></label>
                <label>Senast<input type="date" name="due_date"></label>
                <label>Lovades<input type="date" name="occurred_at" max="${new Date().toISOString().slice(0, 10)}"></label>
              </div>
              <button class="btn btn--primary btn--sm" type="submit">Spara löftet</button>
              <p class="hint">${CAPTURE_TEXTS.promiseFormHint}</p>
            </form>
          </details>

          <div class="threadtabs">
            ${(['allt', 'kontakt', 'pengar', 'loften'] as const).map((f) => html`<a
              class="threadtab ${f === filter ? 'is-active' : ''}"
              href="${lageHref(back, f, valdId)}"${f === filter ? html` aria-current="page"` : ''}>${
                f === 'allt' ? 'Allt' : f === 'kontakt' ? 'Kontakt' : f === 'pengar' ? 'Pengar' : 'Löften'
              }</a>`)}
          </div>

          ${
            thread.length === 0 && vald && filter === 'pengar'
              // Personläget har inga pengar (A-7): sagt i ord, inte som en tom
              // lista som ser ut som en relation utan fakturor.
              ? html`<div class="empty"><div class="big">Pengar hör till relationen och inte till en person.</div>Fakturor och betalningar visas i hela relationens tråd.</div>`
              : thread.length === 0 && harFore
              // En gammal eller handskriven läsposition: relationen har
              // händelser, bara inga äldre — inte samma läge som en tom tråd.
              ? html`<div class="empty"><div class="big">Inga äldre händelser före den här positionen.</div></div>${
                  tradensSidor(back, filter, valdId, { harFore, harAldre, nastaMarkor }, thread)}`
              : thread.length === 0 && vald
              ? html`<div class="empty"><div class="big">Inget registrerat med ${vald.name} under den här fliken ännu.</div></div>`
              : thread.length === 0
              ? html`<div class="empty"><div class="big">Inget har hänt ännu</div>
                  Logga en kontakt ovan, eller vänta på att synken hittar ett mail. Fakturor och betalningar dyker upp här av sig själva.</div>`
              : html`<ol class="thread">${thread.map((e) => {
                  const falt = e.ref_id ? e.kind === 'interaction' ? eventFields.interactions[e.ref_id]
                    : e.kind === 'commitment' ? eventFields.commitments[e.ref_id] : undefined : undefined;
                  const kalla: Kalla | null = e.kind === 'invoice' || e.kind === 'payment'
                    ? { sort: e.kind, invoice_id: e.invoice_id }
                    : e.source_system ? { sort: 'handelse', source_system: e.source_system, source_ref: e.source_ref } : null;
                  return html`<li class="thread__ev">
                  <time class="thread__when" datetime="${String(e.at)}">${dayOf(e.at)}</time>
                  <div class="thread__what">
                    <div class="thread__title">${threadChip(e)}${e.title}${
                      e.amount_ore !== null ? html` <span class="thread__amt">${amount(e.amount_ore)}</span>` : ''
                    }</div>
                    ${/* Löftestiden med sitt namn (FR-31): radens <time> är
                         händelsens tid, för ett löfte samma dag, men bara
                         namnet säger vilken av löftets tre tider det är.
                         Märket läser löftesdagens eget ursprung, som i
                         åtagandevyn. Stängningsraden får ingen. */ ''}
                    ${e.kind === 'commitment'
                      ? html`<p class="muted" style="margin:2px 0 0;font-size:12px">${LOFTETS_TIDER.lovat} ${lovatVarde(e.at, e.source_system, falt?.provenance.occurred_at)}</p>`
                      : ''}
                    ${/* Källan, utskriven och öppningsbar (FR-17, UX K5): det
                         ska gå att styrka var något sades med ett klick. Länken
                         byggs ur nyckelns id med en mall på ett ställe, och bara
                         när nyckeln har källsystemets form. Nyckeln står kvar i
                         maskinstil som säker identifierare — leder mallen fel
                         för ett annat Gmail-konto går nyckeln ändå att söka på.
                         Fakturan och betalningen leder till fakturans sida. */ ''}
                    ${
                      e.who || kalla
                        ? html`<div class="thread__src">${e.who ? html`${e.who}` : ''}${e.who && kalla ? ' · ' : ''}${
                            kalla ? kallrad(companyId, kalla, falt !== undefined && rattadAvDig(falt.source_system, falt.provenance)) : ''
                          }</div>`
                        : ''
                    }
                    ${falt && (e.kind === 'interaction' || e.kind === 'commitment')
                      ? handelsensGissningar(e.kind, falt, {
                        action: `${back}/confirm`, dolt: { namn: e.kind === 'interaction' ? 'interaction_id' : 'commitment_id', id: e.ref_id! },
                      }, lageHref(back, filter, valdId)) : ''}
                    ${rattaHandelse(e.kind, falt, {
                      action: `${back}/edit`, dolt: { namn: e.kind === 'interaction' ? 'interaction_id' : 'commitment_id', id: e.ref_id ?? '' },
                    }, lageHref(back, filter, valdId), new Date().toISOString().slice(0, 10))}
                  </div></li>`; })}</ol>${tradensSidor(back, filter, valdId, { harFore, harAldre, nastaMarkor }, thread)}`
          }
        </div>
      </div>`;
    return { name: company.name, objekt: o.name, body: b };
  });
  res.type('html').send(layout({ title: name, companyId, companyName: name, active: 'relations', objekt: objektnamn, body }).value);
}));

/**
 * Lästidpunkten i ett `<time>`: den exakta tiden i attributet, så att den går
 * att jämföra oberoende av serverns tidszon, och husets färskhetstext synligt.
 */
function lastTid(iso: string, idag: string): Raw {
  return html`<time datetime="${iso}">${farskhetstid(iso, idag)}</time>`;
}

/** *okänt* för ett fält som affären saknar: aldrig en tom cell och aldrig `—`. */
const AFFAR_OKANT = html`<span class="muted">okänt</span>`;

/**
 * Den enda vägen för affärens tre nullbara fält (skede, värde, nästa steg):
 * `null` blir *okänt*, allt annat visas genom sin egen hjälpare. `kronor` ger
 * `—` för null och används därför aldrig för ett saknat värde.
 */
function okantOm<T>(varde: T | null, visa: (v: T) => Raw | string): Raw | string {
  return varde === null ? AFFAR_OKANT : visa(varde);
}

/**
 * Länken till affärens ärende, byggd av källradens grammatik (`kallLank` med
 * källsystemet `linear`): bara det fångade id:t går in i adressen, och en
 * nyckel utan formen ger ingen länk. Skiljetecknet hör till länken, så en rad
 * utan länk slutar utan ` · `.
 */
function affarsLank(companyId: string, sourceRef: string): Raw | string {
  const lank = kallLank(companyId, { sort: 'handelse', source_system: 'linear', source_ref: sourceRef });
  return lank ? html` · <a href="${lank.href}" target="_blank" rel="noopener" aria-label="${lank.etikett}">Öppna ↗</a>` : '';
}

/**
 * En cell i affärstabellen, med hela innehållet i husets omslag (samma form som
 * `underlagsval` och `dokumentrad`). `min-width:0` + `overflow-wrap:anywhere`
 * är inte pynt: den staplade cellen är en flexrad, och ett ord utan blanksteg
 * (en titel, ett relationsnamn eller ett nästa steg som är en adress, upp till
 * 200 tecken) spränger annars cellen och sidan på telefonen. Omslaget håller
 * också titeln och dess länk i ett stycke, i stället för två flexelement.
 */
function affarscell(innehall: Raw | string, num = false): Raw {
  return html`<td${num ? html` class="num"` : ''}><span style="min-width:0;overflow-wrap:anywhere">${innehall}</span></td>`;
}

/**
 * En rad i affärstabellen, i läsningens ordning. Titeln kapas synligt (en
 * skanningslista; hela titeln står i ärendet), nästa steg aldrig: det är ett
 * av de fyra svar sidan finns för (FR-25).
 */
function affarsrad(companyId: string, d: OpenDeal): Raw {
  return html`<tr>
          ${affarscell(html`${kapaOrd(d.title)}${affarsLank(companyId, d.source_ref)}`)}
          ${affarscell(entityLink(companyId, 'relation', d.organization_id, d.organization_name))}
          ${affarscell(okantOm(d.stage, statusChip))}
          ${affarscell(okantOm(d.value_ore, kronor), true)}
          ${affarscell(okantOm(d.next_step, (t) => t))}
          ${affarscell(`${String(d.idle_days)} dagar`, true)}
        </tr>`;
}

/**
 * Relationssidans rader för öppna affärer (FR-25), en per affär i läsningens
 * ordning, sist i det första faktakortet. Etiketten leder till sidan Affärer;
 * skedet, värdet och ärendelänken skrivs som i affärstabellen. En tom lista
 * ger ingenting, så en relation utan färsk affär ser ut som förut.
 */
function affarsfakta(companyId: string, affarer: readonly OpenDeal[]): Raw {
  return html`${affarer.map((d) => html`
            <div class="fact"><span class="k"><a href="/app/c/${companyId}/affarer">Öppen affär</a></span><span class="v">${okantOm(d.stage, statusChip)} · ${okantOm(d.value_ore, kronor)}${affarsLank(companyId, d.source_ref)}</span></div>`)}`;
}

/**
 * Sidan Affärer (FR-25, UX K12): sidhuvudet och ett av läsningens tre lägen.
 * Läget kommer bara ur `status` i `openDeals`, och vyn räknar aldrig ålder
 * själv, så okänt visas aldrig som tomt och en gammal ögonblicksbild aldrig
 * som aktuell. Okänt bär avvikelsens form (`notice`), tomt tomlägets (`empty`)
 * med instruktionen. Plattformen äger affären: sidan har inga handgrepp.
 */
function affarsvyn(companyId: string, l: OpenDeals, idag: string): Raw {
  const huvud = html`<div class="page-head"><div>${eyebrow('Affärer')}<h1>Öppna affärer</h1>
      <p class="lede">Affärer bor i ärendeplattformen med affärsetiketten. Här ser du dem tillsammans med relationen — ändra dem i ärendet.</p></div></div>`;
  const aldrigLast = html`${huvud}
    <p class="notice">Okänt — affärerna har aldrig lästs.</p>`;
  const lastRad = (iso: string): Raw => html`<p class="farskhet"><span>Läst ${lastTid(iso, idag)}</span></p>`;
  switch (l.status) {
    case 'unknown':
      return l.observed_at === null ? aldrigLast : html`${huvud}
    <p class="notice">Okänt — affärerna har inte lästs sedan ${lastTid(l.observed_at, idag)}.</p>`;
    case 'empty': {
      // Uppstår inte med openDeals, men vyn hittar aldrig på en tidpunkt.
      if (l.observed_at === null || l.received === null) return aldrigLast;
      const d = destination('cases_all');
      const adress = d ? destinationsAdress(d, null) : null;
      return html`${huvud}
    <div class="empty"><div class="big">Inga öppna affärer med affärsetiketten.</div>
      <p>Ett ärende blir en affär när det har etiketten <code>Affär</code>, en skedeetikett (<code>Skede: Idé</code>, <code>Skede: Dialog</code>, <code>Skede: Offert</code> eller <code>Skede: Förhandling</code>) och raderna <code>**Värde:**</code> och <code>**Nästa steg:**</code> i beskrivningen, till exempel <code>**Värde:** 120 000 kr</code> och <code>**Nästa steg:** Skicka offerten</code>.</p>
      <p>${adress ? html`<a href="${adress}">Till ärendeplattformen →</a>` : 'Affärerna ändras i ärendeplattformen.'}</p></div>
    ${lastRad(l.observed_at)}`;
    }
    case 'ok': {
      if (l.observed_at === null || l.received === null) return aldrigLast;
      // Hermes skickade affärer men varje rad hoppades över (7.1 O5): en tom
      // tabell vore ett tomt fält, och «inga öppna affärer» vore fel.
      if (l.deals.length === 0) {
        return html`${huvud}
    <p class="muted">Den senaste ögonblicksbilden bar ${String(l.received)} ${l.received === 1 ? 'affär' : 'affärer'}, men ingen gick att knyta till en relation.</p>
    ${lastRad(l.observed_at)}`;
      }
      // Ordningen är läsningens (längst stillestånd först); vyn sorterar aldrig om.
      return html`${huvud}
    <div class="table-wrap"><table>
      <thead><tr><th>Affär</th><th>Relation</th><th>Skede</th><th class="num">Värde</th><th>Nästa steg</th><th class="num">Stilla</th></tr></thead>
      <tbody>${l.deals.map((d) => affarsrad(companyId, d))}</tbody>
    </table></div>
    ${lastRad(l.observed_at)}`;
    }
    default: {
      // Ett fjärde läge ger ett typfel här, aldrig en tom sida.
      const okantLage: never = l.status;
      throw new Error(`affärsläsningen gav ett okänt läge: ${String(okantLage)}`);
    }
  }
}

viewRouter.get('/c/:companyId/affarer', pageFor('affarer', 'Affärer', async (client, companyId) =>
  affarsvyn(companyId, await openDeals(client, companyId), new Date().toLocaleDateString('sv-SE'))));

viewRouter.get('/c/:companyId/commitments', pageFor('commitments', 'Åtaganden', async (client, companyId, req) => {
  const filter = typeof req.query.status === 'string' && ['open', 'done', 'dropped'].includes(req.query.status)
    ? req.query.status as 'open' | 'done' | 'dropped'
    : 'open';
  const sfar = sfarFilterFran(req.query.sfar);
  // K-6: ett obekräftat AI-löfte syns här med ✦ oavsett beskedet för Idag och kön.
  const rows = await listCommitments(client, companyId, { status: filter, sfar, include_unconfirmed_ai: true });
  const eventFields = await getEventFields(client, companyId, { interaction_ids: [], commitment_ids: rows.map((c) => c.id as string) });
  const today = new Date().toISOString().slice(0, 10);
  // Varje länk bär båda filtren, så att ett byte av det ena inte nollställer det andra.
  const lank = (status: string, s: SfarFilter) =>
    `/app/c/${companyId}/commitments?status=${status}${s === 'alla' ? '' : `&sfar=${s}`}`;
  const back = lank(filter, sfar);
  return html`<div class="page-head"><div>${eyebrow('Åtaganden')}<h1>Vem har lovat vad</h1>
      <p class="lede">Löften åt båda håll, med datum och källa — så att det går att styrka var något sades, inte bara att det sades.</p></div>
      <div class="actions">
        <span class="actions" role="group" aria-label="Status">
          ${filterKnapp(lank('open', sfar), 'Öppna', filter === 'open')}
          ${filterKnapp(lank('done', sfar), 'Klara', filter === 'done')}
          ${filterKnapp(lank('dropped', sfar), 'Avskrivna', filter === 'dropped')}
        </span>
        <span class="actions" role="group" aria-label="Sfär">
          ${SFARVAL.map(([s, label]) => filterKnapp(lank(filter, s), label, s === sfar))}
        </span>
      </div></div>
    ${felNotis(req)}
    ${
      // En tom lista säger bara att inget står här, aldrig att den är avbetad
      // (FR-31): fångstmeningen kommer ur CAPTURE_TEXTS och bara Öppna bär den.
      rows.length === 0
        ? filter === 'open'
          ? html`<div class="empty"><div class="big">Inga öppna löften.</div>
              ${CAPTURE_TEXTS.commitmentsOpenEmpty}
              Se <a href="${lank('done', sfar)}">klara löften</a> eller gå till <a href="/app/c/${companyId}/idag">Idag</a>.</div>`
          : html`<div class="empty"><div class="big">${filter === 'done' ? 'Inga klara löften.' : 'Inga avskrivna löften.'}</div>
              Gå tillbaka till <a href="${lank('open', sfar)}">de öppna</a>.</div>`
        : html`<div class="table-wrap"><table>
            <thead><tr><th>Riktning</th><th>Sfär</th><th>Vad</th><th>Vem</th><th>${LOFTETS_TIDER.lovat}</th><th>${LOFTETS_TIDER.senast}</th><th>Källa</th><th></th></tr></thead>
            <tbody>${rows.map((c) => {
              const id = c.id as string;
              const falt = eventFields.commitments[id];
              // Texten läggs efter källraden, aldrig i kallrad: källraden är
              // densamma i tråden och på Idag (KL12).
              const stangd = stangdAvKallan(c.status, falt?.provenance.status);
              const mal: Handelsemal = falt?.relation_id
                ? { action: `/app/c/${companyId}/relations/${falt.relation_id}/confirm`, dolt: { namn: 'commitment_id', id } }
                : { action: `/app/c/${companyId}/commitments/${id}/confirm` };
              return html`<tr>
              <td>${c.direction === 'we_owe' ? chip('Vi lovade', 'warn') : chip('De lovade', 'info')}</td>
              <td>${sfarMarke(c.sfar)}</td>
              <td>${c.body as string}${handelsensGissningar('commitment', falt, mal, back)}</td>
              ${/* "Vem" var tidigare en död sträng — personens namn om det fanns,
                    annars bolagets. Personen har ingen egen sida; hon nås i
                    sitt personläge i sin relation (story 4.3), och saknar hon
                    relation står namnet som text. BOLAGET blir en väg vidare i
                    stället för att raden slutar här. */ ''}
              <td>${c.person_name ? personLank(companyId, c.person_id, c.person_organization_id, c.person_name) : ''}${
                c.organization_id
                  ? html`${c.person_name ? html` <span class="muted">·</span> ` : ''}${
                      entityLink(companyId, 'relation', c.organization_id as string, c.organization_name)}`
                  : c.person_name ? '' : '—'
              }</td>
              ${/* Lovat: löftesdagen, märket och registreringsdagen (FR-31, FR-2).
                    Klassen är code, aldrig muted: 4.2:s prov hittar cellen
                    Källa som radens enda muted-cell. div:en håller ihop dagen
                    och raderna under som ett barn när cellen staplas. */ ''}
              <td class="code"><div>${lovatVarde(c.occurred_at, c.source_system, falt?.provenance.occurred_at)}${registreratRad(c.occurred_at, c.created_at)}</div></td>
              <td class="code">${(c.due_date as string) ?? '—'}${
                c.status === 'open' && c.due_date && (c.due_date as string) < today ? html` ${chip('Förfallet', 'neg', '!')}` : ''
              }${
                c.snoozed_until ? html` ${chip(`Uppskjutet t.o.m. ${c.snoozed_until as string}`, 'muted')}` : ''
              }</td>
              <td class="muted">${kallrad(companyId, { sort: 'handelse', source_system: c.source_system, source_ref: c.source_ref }, falt !== undefined && rattadAvDig(falt.source_system, falt.provenance))}${
                stangd ? html` · ${stangd}` : ''
              }</td>
              <td><div class="quick">${
                c.status === 'open'
                  ? html`${rowAction(`/app/c/${companyId}/commitments/${id}/done`, 'Klar', { primary: true, back })}
                      ${rowAction(`/app/c/${companyId}/commitments/${id}/snooze`, 'Skjut upp', { fields: { days: '7' }, back })}
                      ${rowMenu(`m-${id}`, [
                        menuAction(`/app/c/${companyId}/commitments/${id}/snooze`, 'Skjut upp 1 dag', { fields: { days: '1' }, back }),
                        menuAction(`/app/c/${companyId}/commitments/${id}/snooze`, 'Skjut upp 30 dagar', { fields: { days: '30' }, back }),
                        html`<div class="rowmenu__sep"></div>`,
                        menuAction(`/app/c/${companyId}/commitments/${id}/drop`, 'Avskriv löftet', { back, neg: true }),
                      ])}`
                  : rowAction(`/app/c/${companyId}/commitments/${id}/reopen`, 'Öppna igen', { back })
              }</div>${rattaHandelse('commitment', falt, falt?.relation_id
                ? { action: `/app/c/${companyId}/relations/${falt.relation_id}/edit`, dolt: { namn: 'commitment_id', id } }
                : undefined, back, today)}</td></tr>`;
            })}
            </tbody></table></div>`
    }`;
}));

/**
 * En filterknapp. Den valda är ifylld och bär aria-current, så att valet både
 * syns och läses upp. Davids fel 18/11: «när jag väljer mellan öppna klara och
 * avskrivna så ser jag inte att ett filter har valts, den behöver bli ifylld när
 * filtret är valt.» Samma mönster som årsväljaren på årsredovisningen.
 */
function filterKnapp(href: string, label: string, vald: boolean): Raw {
  return html`<a class="btn ${vald ? 'btn--primary' : 'btn--ghost'} btn--sm" href="${href}"${
    vald ? html` aria-current="page"` : ''}>${label}</a>`;
}

/** Sfärfiltrets knappar, i ordningen Alla, Företag, Privat (beställning 9/11, krav 6). */
const SFARVAL: readonly (readonly [SfarFilter, string])[] = [['alla', 'Alla'], ['foretag', 'Företag'], ['privat', 'Privat']];

/** ?sfar= ur adressen. Allt annat än ett känt värde är 'alla', standardläget. */
function sfarFilterFran(v: unknown): SfarFilter {
  return typeof v === 'string' && (SFARFILTER as readonly string[]).includes(v) ? v as SfarFilter : 'alla';
}

/** Märket på varje åtagande. Orden bär skillnaden, inte en ny färg. */
function sfarEtikett(sfar: unknown): string {
  return sfar === 'privat' ? 'Privat' : 'Företag';
}
function sfarMarke(sfar: unknown): Raw {
  return chip(sfarEtikett(sfar), 'muted');
}

/** Rollen som den heter för en människa (0087: kund, leverantor, partner, myndighet, intern). */
function rollText(roll: string): string {
  return roll === 'kund' ? 'Kund' : roll === 'leverantor' ? 'Leverantör' : roll === 'partner' ? 'Partner'
    : roll === 'myndighet' ? 'Myndighet' : roll === 'intern' ? 'Intern' : roll;
}

/**
 * En rad under «Rätta uppgifter» som byter sfär på en person eller ett öppet
 * åtagande (steg 3, B). Formuläret bär målvärdet, inte "växla": ett dubbelklick
 * vrider inte tillbaka det man just gjorde.
 */
function sfarByteRad(
  companyId: string, orgId: string, back: string, mal: 'person' | 'atagande', id: string, namn: string, sfar: string,
): Raw {
  const till = sfar === 'privat' ? 'foretag' : 'privat';
  return html`<form method="post" action="/app/c/${companyId}/relations/${orgId}/sfar" class="uppgift">
    <input type="hidden" name="back" value="${back}">
    <input type="hidden" name="mal" value="${mal}">
    <input type="hidden" name="mal_id" value="${id}">
    <input type="hidden" name="sfar" value="${till}">
    <span class="k">${mal === 'person' ? 'Person' : 'Åtagande'}</span>
    <span class="v">${namn} ${sfarMarke(sfar)}</span>
    <button class="btn btn--ghost btn--sm" type="submit">Gör ${sfarEtikett(till).toLowerCase()}</button>
  </form>`;
}

type KundkortetsUppgifter = {
  id: string; customer_number: number; org_number: string | null; email: string | null; phone: string | null;
  address: string | null; postal_code: string | null; city: string | null;
  vat_number: string | null; payment_terms: number | null;
};

/** Delarna som finns får plats även när en kund saknar postadress. */
function kundAdress(kund: KundkortetsUppgifter): string {
  const ort = [kund.postal_code, kund.city].filter(Boolean).join(' ');
  return [kund.address, ort].filter(Boolean).join(', ') || '—';
}

/** Saknat villkor är inte samma sak som fakturans standard. */
function betalningsvillkorText(dagar: number | null): string {
  return dagar === null ? '—' : `${dagar} ${dagar === 1 ? 'dag' : 'dagar'}`;
}

/** Kunduppgifter läses ur registret, utan relationens ursprung eller dubbellagring. */
function kundkortetsFaktakort(companyId: string, orgId: string, back: string, kund: KundkortetsUppgifter): Raw {
  return html`<div class="factcard">
    <div class="factcard__head">Kundkortet</div>
    <div class="uppgift"><span class="k">Kundnummer</span><span class="v">${kund.customer_number}</span></div>
    <div class="uppgift"><span class="k">Fakturamejl</span><span class="v">${kund.email || '—'}</span></div>
    <div class="uppgift"><span class="k">Adress</span><span class="v">${kundAdress(kund)}</span></div>
    <div class="uppgift"><span class="k">Momsreg.nr</span><span class="v">${kund.vat_number || '—'}</span></div>
    <div class="uppgift"><span class="k">Betalningsvillkor</span><span class="v">${betalningsvillkorText(kund.payment_terms)}</span></div>
    <div class="uppgift"><span class="k">Telefon</span><span class="v">${kund.phone || '—'}</span></div>
    <p class="hint">Sparas i kundregistret — samma uppgifter som på fakturan.</p>
    <details class="rattaform"><summary>Rätta fakturauppgifter</summary>
      <form method="post" action="/app/c/${companyId}/relations/${orgId}/edit?handgrepp=kundkort">
        <input type="hidden" name="back" value="${back}">
        <input type="hidden" name="fore_customer_id" value="${kund.id}">
        <label>Kundnummer<input type="number" name="customer_number" min="1" max="2147483645" value="${kund.customer_number}"></label>
        <input type="hidden" name="fore_customer_number" value="${kund.customer_number}">
        <label>Fakturamejl<input type="text" name="email" maxlength="254" value="${kund.email ?? ''}"></label>
        <input type="hidden" name="fore_email" value="${kund.email ?? ''}">
        <label>Telefon<input type="text" name="phone" maxlength="50" value="${kund.phone ?? ''}"></label>
        <input type="hidden" name="fore_phone" value="${kund.phone ?? ''}">
        <label>Adress<input type="text" name="address" maxlength="200" value="${kund.address ?? ''}"></label>
        <input type="hidden" name="fore_address" value="${kund.address ?? ''}">
        <label>Postnummer<input type="text" name="postal_code" maxlength="20" value="${kund.postal_code ?? ''}"></label>
        <input type="hidden" name="fore_postal_code" value="${kund.postal_code ?? ''}">
        <label>Ort<input type="text" name="city" maxlength="100" value="${kund.city ?? ''}"></label>
        <input type="hidden" name="fore_city" value="${kund.city ?? ''}">
        <label>Momsreg.nr<input type="text" name="vat_number" maxlength="20" value="${kund.vat_number ?? ''}"></label>
        <input type="hidden" name="fore_vat_number" value="${kund.vat_number ?? ''}">
        <label>Betalningsvillkor i dagar<input type="number" name="payment_terms" min="0" max="365" value="${kund.payment_terms ?? ''}"></label>
        <input type="hidden" name="fore_payment_terms" value="${kund.payment_terms ?? ''}">
        <button class="btn btn--primary btn--sm" type="submit">Spara</button>
        <p class="hint">Ett tomt fält lämnas oförändrat — det raderar ingenting.</p>
        <p class="hint">Ett nytt kundnummer måste vara ledigt i bolaget. Fakturor som redan är ställda ändras inte.</p>
      </form>
    </details>
    <p class="hint"><a href="/app/c/${companyId}/customers/${kund.id}">Öppna kundkortet →</a></p>
  </div>`;
}

// ---------------------------------------------------------------------------
// Handgreppen (F1). Vyn hade 47 POST-rutter för fakturor och lön men NOLL för
// relationer — varje handgrepp, även "markera klar", krävde AI eller API. Det
// är den strukturella orsaken till att ytan kändes död. Allt nedan går via
// runViewAction, alltså samma validering, godkännandelogik och auditlogg som
// AI-vägen; skillnaden är bara att det tar ett klick och noll tokens.
// ---------------------------------------------------------------------------

/** Tillbaka dit man kom ifrån, så att en åtgärd inte kastar ut en ur flödet. */
function backToCrm(req: Request, companyId: string, fallback: string): string {
  const raw = typeof req.body === 'object' && req.body !== null
    ? (req.body as { back?: unknown }).back : undefined;
  // Endast egna, relativa sökvägar — aldrig en öppen omdirigering ur indata.
  return typeof raw === 'string' && /^\/app\/c\/[0-9a-f-]+\/[a-z0-9/?=&-]*$/i.test(raw)
    ? raw
    : `/app/c/${companyId}/${fallback}`;
}

viewRouter.post('/c/:companyId/commitments/:id/done', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  await runViewAction(req, res, companyId, 'set_crm_commitment_status',
    { commitment_id: id, status: 'done' }, backToCrm(req, companyId, 'commitments'));
}));

viewRouter.post('/c/:companyId/commitments/:id/drop', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  await runViewAction(req, res, companyId, 'set_crm_commitment_status',
    { commitment_id: id, status: 'dropped' }, backToCrm(req, companyId, 'commitments'));
}));

viewRouter.post('/c/:companyId/commitments/:id/reopen', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  await runViewAction(req, res, companyId, 'set_crm_commitment_status',
    { commitment_id: id, status: 'open' }, backToCrm(req, companyId, 'commitments'));
}));

viewRouter.post('/c/:companyId/commitments/:id/snooze', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const days = Number((req.body as { days?: unknown }).days);
  await runViewAction(req, res, companyId, 'snooze_crm_commitment',
    { commitment_id: id, days: Number.isInteger(days) && days > 0 ? days : 7 },
    backToCrm(req, companyId, 'commitments'));
}));

// Relationslösa löften behöver en egen adress för Stämmer, utan en påhittad relation.
viewRouter.post('/c/:companyId/commitments/:id/confirm', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.safeParse(req.params.id);
  if (!id.success) throw new NotFoundError('commitment');
  const field = String((req.body as { field?: unknown }).field ?? '');
  await runViewAction(req, res, companyId, 'confirm_crm_value',
    { commitment_id: id.data, field }, backToCrm(req, companyId, 'commitments'));
}));

viewRouter.post('/c/:companyId/relations/:id/log', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const body = req.body as { channel?: unknown; summary?: unknown };
  const channel = typeof body.channel === 'string' && ['email', 'meeting', 'call', 'note'].includes(body.channel)
    ? body.channel : 'note';
  const summary = typeof body.summary === 'string' && body.summary.trim() ? body.summary.trim() : undefined;
  await runViewAction(req, res, companyId, 'log_contact',
    { organization_id: id, channel, ...(summary ? { summary } : {}) },
    backToCrm(req, companyId, `relations/${id}`));
}));

viewRouter.post('/c/:companyId/relations/:id/snooze', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const days = Number((req.body as { days?: unknown }).days);
  await runViewAction(req, res, companyId, 'set_crm_relation_nudge',
    { organization_id: id, snooze_days: Number.isInteger(days) && days > 0 ? days : 14 },
    backToCrm(req, companyId, 'relations'));
}));

viewRouter.post('/c/:companyId/relations/:id/mute', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const muted = String((req.body as { muted?: unknown }).muted) !== 'false';
  await runViewAction(req, res, companyId, 'set_crm_relation_nudge',
    { organization_id: id, muted }, backToCrm(req, companyId, 'relations'));
}));

// Ett löfte som sades i ett samtal. Går genom samma action som synken använder,
// så raden är omöjlig att skilja från en synkad i tråden — vilket är meningen:
// ett löfte är ett löfte oavsett var det sades.
viewRouter.post('/c/:companyId/relations/:id/commit', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const b = req.body as Record<string, unknown>;
  const back = backToCrm(req, companyId, `relations/${id}`);
  // FR-32: löftestiden är den David anger i Lovades, så att ett löfte som skrivs
  // in dagen efter samtalet får dagen det gavs; tomt betyder anropstillfället.
  // Ett datum i framtiden avvisas här, innan någon åtgärd körs och något skrivs.
  const lovades = promisedAtFromForm(b.occurred_at, new Date());
  if (!lovades.ok) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent(lovades.message)}`);
    return;
  }
  const text = (k: string): string | undefined => {
    const v = b[k];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  await runViewAction(req, res, companyId, 'record_crm_commitment', {
    organization_id: id,
    direction: text('direction') === 'they_owe' ? 'they_owe' : 'we_owe',
    body: text('body') ?? '',
    ...(text('due_date') ? { due_date: text('due_date') } : {}),
    occurred_at: lovades.occurred_at,
    source_system: 'manual',
  }, back);
}));

// F5: kadensen. Tomt fält = återgå till bolagets standard, vilket är något
// ANNAT än "rör inte" — därför skickas null uttryckligen.
viewRouter.post('/c/:companyId/relations/:id/cadence', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const raw = String((req.body as { cadence_days?: unknown }).cadence_days ?? '').trim();
  // Ett OGILTIGT tal skickas vidare som det är, inte tyst om till null. Att
  // tolka "5000" som "återgå till standard" hade raderat den kadens användaren
  // redan hade, som svar på att hen bad om en längre — schemat avvisar det i
  // stället, och notisen syns på sidan.
  const cadence = raw === '' ? null : Number(raw);
  await runViewAction(req, res, companyId, 'set_crm_relation_nudge',
    { organization_id: id, cadence_days: cadence }, backToCrm(req, companyId, `relations/${id}`));
}));

// F5: sammanslagning. Åtgärden är känslig (går inte att ångra), så den hamnar i
// Att göra för en andra titt — samma väg som en betalning tar.
viewRouter.post('/c/:companyId/relations/:id/merge', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const mergeId = UuidSchema.parse((req.body as { merge_id?: unknown }).merge_id);
  await runViewAction(req, res, companyId, 'merge_crm_organizations',
    { keep_id: id, merge_id: mergeId }, backToCrm(req, companyId, `relations/${id}`));
}));

// F5: ta bort ett tidigare namn. Motsatsen till sammanslagningen: ingenting
// flyttas och ingenting förstörs, namnet öppnas bara för en egen relation igen.
// Därför ingen godkännandekö — en ångerknapp bakom en kö är ingen ångerknapp.
viewRouter.post('/c/:companyId/relations/:id/alias/remove', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const name = String((req.body as { name?: unknown }).name ?? '').trim();
  await runViewAction(req, res, companyId, 'remove_crm_name_alias',
    { name }, backToCrm(req, companyId, `relations/${id}`));
}));

// F4: "stämmer" — ett klick som gör en gissning till ett beslut. Fältnamnet
// valideras av actionens enum, så indata kan inte peka ut en godtycklig kolumn.
viewRouter.post('/c/:companyId/relations/:id/confirm', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const field = String((req.body as { field?: unknown }).field ?? '');
  const body = req.body as Record<string, unknown>;
  const targets = ['person_id', 'interaction_id', 'commitment_id'].filter((key) => Object.hasOwn(body, key));
  if (targets.length > 1) {
    await runViewAction(req, res, companyId, 'confirm_crm_value',
      { ...Object.fromEntries(targets.map((key) => [key, body[key]])), field }, backToCrm(req, companyId, `relations/${id}`));
    return;
  }
  const key = targets[0];
  if (key === 'interaction_id' || key === 'commitment_id') {
    const handelseId = UuidSchema.safeParse(body[key]);
    if (!handelseId.success) throw new NotFoundError(key === 'interaction_id' ? 'interaction' : 'commitment');
    const target = key === 'interaction_id' ? { interaction_id: handelseId.data } : { commitment_id: handelseId.data };
    // Prövningen läser relationen separat; åtgärdens egen transaktion prövar alltid bolaget igen.
    await withTenantTransaction(getUserId(req), companyId, (client) => assertEventInOrganization(client, companyId, id, target));
    await runViewAction(req, res, companyId, 'confirm_crm_value',
      { ...target, field }, backToCrm(req, companyId, `relations/${id}`));
    return;
  }
  if (Object.hasOwn(body, 'person_id')) {
    const personId = UuidSchema.safeParse(body.person_id);
    if (!personId.success) throw new NotFoundError('person');
    // Åtgärdens personmål bär inte relationen; vyn prövar därför adressens
    // tillhörighet före åtgärden utan att ändra MCP-kontraktet.
    await withTenantTransaction(getUserId(req), companyId, (client) =>
      assertPersonInOrganization(client, companyId, id, personId.data));
    await runViewAction(req, res, companyId, 'confirm_crm_value',
      { person_id: personId.data, field }, backToCrm(req, companyId, `relations/${id}`));
    return;
  }
  await runViewAction(req, res, companyId, 'confirm_crm_value',
    { organization_id: id, field }, backToCrm(req, companyId, `relations/${id}`));
}));

// Bara ändrade fält skickas, jämförda mot det visade värdet. En samtidig synk
// ska inte göra orörda fält till människobeslut. Tomt betyder oförändrat.
viewRouter.post('/c/:companyId/relations/:id/edit', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const body = req.body as Record<string, unknown>;
  const targets = ['interaction_id', 'commitment_id'].filter((key) => Object.hasOwn(body, key));
  const back = backToCrm(req, companyId, `relations/${id}`);
  const handgrepp = parseEditTarget(req.query.handgrepp);
  if (handgrepp === null) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent(FORM_FEL)}`);
    return;
  }
  if (handgrepp === 'kundkort') {
    await rattaKundkortet(req, res, companyId, id, body, back);
    return;
  }
  if (handgrepp === 'person') {
    await rattaPersonen(req, res, companyId, id, body, back);
    return;
  }
  if (handgrepp === 'uppdragsroll' || handgrepp === 'uppdragsroll_bort') {
    await rattaUppdragsroll(req, res, companyId, id, body, back, handgrepp === 'uppdragsroll_bort');
    return;
  }
  if (targets.length > 1) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent(FORM_FEL)}`);
    return;
  }
  const key = targets[0];
  if (key === 'interaction_id' || key === 'commitment_id') {
    const handelseId = UuidSchema.safeParse(body[key]);
    if (!handelseId.success) throw new NotFoundError(key === 'interaction_id' ? 'interaction' : 'commitment');
    const target = key === 'interaction_id' ? { interaction_id: handelseId.data } : { commitment_id: handelseId.data };
    // Åtgärden öppnar sin transaktion och prövar bolaget igen; här prövas bara relationens läsväg.
    await withTenantTransaction(getUserId(req), companyId, (client) => assertEventInOrganization(client, companyId, id, target));
    await runViewAction(req, res, companyId, key === 'interaction_id' ? 'update_crm_interaction' : 'update_crm_commitment',
      { ...correctedEventFields(key === 'interaction_id' ? 'interaction' : 'commitment', body, new Date()), ...target }, back);
    return;
  }
  await runViewAction(req, res, companyId, 'upsert_crm_organization', {
    ...correctedOrganizationFields(body), organization_id: id,
  }, back, undefined, undefined, (err) => {
    const krockId = nameTakenOrganization(err);
    return krockId ? { krock: krockId } : undefined;
  });
}));

/** Målet läses ur relationen; före-id:t skyddar bara en gammal flik mot omkoppling. */
async function rattaKundkortet(
  req: Request, res: import('express').Response, companyId: string, id: string,
  body: Record<string, unknown>, back: string,
): Promise<void> {
  const relation = await withTenantTransaction(getUserId(req), companyId, (client) => getOrganization(client, companyId, id));
  const customerId = typeof relation.customer_id === 'string' ? relation.customer_id : null;
  if (!customerId) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent('Relationen är inte kopplad till någon kund i registret. Välj kunden under Rätta uppgifter först. Inget sparades.')}`);
    return;
  }
  if (typeof body.fore_customer_id !== 'string' || body.fore_customer_id !== customerId) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent('Kundkopplingen har ändrats sedan sidan laddades. Ladda om sidan och försök igen. Inget sparades.')}`);
    return;
  }
  const result = correctedCustomerFields(body);
  if (!result.ok) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent(result.error)}`);
    return;
  }
  if (Object.keys(result.fields).length === 0) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent('Inget att rätta: inget fält ändrades.')}`);
    return;
  }
  await runViewAction(req, res, companyId, 'update_customer', { ...result.fields, customer_id: customerId }, back);
}

/**
 * Personhuvudets rättelse (story 4.3). Personen slås upp på id, och bara i den
 * relation adressen pekar på: åtgärdens personmål bär inte relationen, så vyn
 * prövar tillhörigheten först, som bekräftelserutten. Ett saknat eller ogiltigt
 * id ger 404, och tomt eller oförändrat skriver ingenting.
 */
async function rattaPersonen(
  req: Request, res: import('express').Response, companyId: string, id: string,
  body: Record<string, unknown>, back: string,
): Promise<void> {
  const personId = UuidSchema.safeParse(Object.hasOwn(body, 'person_id') ? body.person_id : undefined);
  if (!personId.success) throw new NotFoundError('person');
  await withTenantTransaction(getUserId(req), companyId, (client) =>
    assertPersonInOrganization(client, companyId, id, personId.data));
  const falt = correctedPersonFields(body);
  if (Object.keys(falt).length === 0) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent('Inget att rätta: inget fält ändrades.')}`);
    return;
  }
  await runViewAction(req, res, companyId, 'upsert_crm_person', { ...falt, person_id: personId.data }, back);
}

/** Svaret när personhuvudets formulär skickas utan uppdrag eller roll. */
const TOMT_UPPDRAGSVAL = 'Välj ett uppdrag och en roll. Inget sparades.';

/**
 * Personhuvudets Roller i uppdrag (story 9.1). Personen prövas mot relationen
 * adressen pekar på, som i rättelsen: åtgärdens personmål bär inte relationen.
 * Ett tomt val sparar ingenting och säger det. Åtgärden prövar resten: en roll
 * utanför listan ger formulärfelet, ett uppdrag i ett annat bolag 404, och
 * bokföringsgränsen sitt skäl. En koppling som redan fanns eller redan var borta
 * står i notisen, så att dubbelklicket syns.
 */
async function rattaUppdragsroll(
  req: Request, res: import('express').Response, companyId: string, id: string,
  body: Record<string, unknown>, back: string, bort: boolean,
): Promise<void> {
  const personId = UuidSchema.safeParse(Object.hasOwn(body, 'person_id') ? body.person_id : undefined);
  if (!personId.success) throw new NotFoundError('person');
  await withTenantTransaction(getUserId(req), companyId, (client) =>
    assertPersonInOrganization(client, companyId, id, personId.data));
  const contractId = Object.hasOwn(body, 'contract_id') && typeof body.contract_id === 'string' ? body.contract_id.trim() : '';
  const role = Object.hasOwn(body, 'role') && typeof body.role === 'string' ? body.role.trim() : '';
  if (contractId === '' || role === '') {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent(TOMT_UPPDRAGSVAL)}`);
    return;
  }
  await runViewAction(req, res, companyId, bort ? 'unlink_crm_person_contract' : 'link_crm_person_contract',
    { person_id: personId.data, contract_id: contractId, role }, back, (result) => {
      if (result.status !== 'ok') return undefined;
      const utfall = result.result as { created?: boolean; removed?: boolean };
      if (!bort && utfall.created === false) return 'Personen har redan den rollen i uppdraget. Inget nytt sparades.';
      if (bort && utfall.removed === false) return 'Kopplingen fanns inte längre. Inget togs bort.';
      return undefined;
    });
}

// Steg 3 (B): byt sfär på organisationen, en av dess personer eller ett av dess
// öppna åtaganden. Samma åtgärd som AI:t använder (set_crm_sfar), som människa.
// De öppna åtagandena följer med bara när rutan är ikryssad.
viewRouter.post('/c/:companyId/relations/:id/sfar', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const id = UuidSchema.parse(req.params.id);
  const b = req.body as Record<string, unknown>;
  const sfar = typeof b.sfar === 'string' ? b.sfar : '';
  const malId = typeof b.mal_id === 'string' ? b.mal_id : '';
  const input = b.mal === 'person' ? { person_id: malId, sfar }
    : b.mal === 'atagande' ? { commitment_id: malId, sfar }
      : { organization_id: id, sfar, ...(b.cascade === '1' ? { cascade_open_commitments: true } : {}) };
  await runViewAction(req, res, companyId, 'set_crm_sfar', input, backToCrm(req, companyId, `relations/${id}`));
}));

// ---------------------------------------------------------------------------
// Städytan för personerna i relationen.
//
// Den finns för att en fråga nådde beställaren i en beslutskö — "vilka av
// raderna i crm.people är samma person?" — om data han inte kunde se någonstans
// i systemet, med en åtgärd han inte kunde utföra någonstans i systemet. Kunder
// har en vy med skrivväg; personerna hade ingen vy alls.
//
// Första utförandet föll på sitt eget prov. Beställarens dom, ordagrant: "jag
// vet inte vad som ska kopplas om det är namnet som ska ändra på personen med
// fel mailadress, eller om namnet ska ändras eller vad det är som förväntas
// kopplas samman." Sidan VISADE felen men sade inte per rad vad som var fel,
// vad handgreppet gjorde eller vad som förväntades — och formulären låg i ett
// eget block under tabellen, frånkopplade från raderna de gällde.
//
// Därför gäller fyra regler, och de tre sista är svaret på domen:
//
//   1. Talen räknas fram ur tabellen vid varje sidladdning — aldrig ur frågan.
//   2. VARJE rad bär sin egen åtgärd, PÅ raden, med en klartextrad om exakt
//      vad den gör: "Namnet byts — adressen, kontaktpunkterna och historiken
//      behålls." respektive "Raderna slås ihop till den du behåller …".
//      Ingen åtgärd utan sin innebörd bredvid, i ord.
//   3. Där adressen redan stavar svaret STÅR svaret FÖRIFYLLT: namnfältet bär
//      förslaget härlett ur adressens lokaldel ("alexandra.blomberg@…" →
//      "Alexandra Blomberg"), märkt "Förslag ur adressen — bekräfta eller
//      rätta". Härledningen är ett förslag i ett redigerbart fält som
//      människan bekräftar — aldrig en automatisk skrivning.
//   4. En grupp där raderna bär OLIKA adresser är inte en dubblett utan samma
//      felaktiga namn på flera personer. Då sägs det per rad — "Adressen
//      tillhör troligen X — namnet pekar på fel person" — i stället för att
//      lämna användaren med en varningsflagga utan handling.
// ---------------------------------------------------------------------------

/** Svensk pluralis utan bibliotek — två former räcker för de tal som står här. */
function st(n: number, ental: string, flertal: string): string {
  return `${String(n)} ${n === 1 ? ental : flertal}`;
}

/** Fältnamnen som de heter för en människa, inte som de heter i tabellen. */
const FALTNAMN: Record<string, string> = {
  email: 'e-post', phone: 'telefon', role_title: 'roll',
  external_ref: 'personkort', notes: 'anteckning', organization_id: 'organisation',
};

// Kvittot efter ett lyckat grepp. Samma plats och form som felnotisen, motsatt
// innebörd — annars ser en genomförd sammanslagning ut som att ingenting hände,
// vilket är särskilt illa när greppet inte går att ångra.
const KLAR_STIL = 'background:var(--pos-weak);color:var(--pos);'
  + 'border-color:color-mix(in oklch, var(--pos) 30%, transparent)';

function klarNotis(req: Request): Raw | '' {
  const ok = req.query.ok;
  if (typeof ok !== 'string' || !ok) return '';
  return html`<p class="notice" style="${KLAR_STIL}">${ok}</p>`;
}

/**
 * Vad ihopslagningsknappen gör, i ord och siffror, FÖRE klicket. Texten är
 * beslutsunderlaget — den ska kunna läsas högt och stämma efteråt. Därav den
 * uttryckliga formen "tomma fält fylls från raden som försvinner: e-post":
 * att den behållna raden ärver adressen ska stå, inte anas.
 */
function utfallstext(u: Utfall): Raw {
  if (u.merge_ids.length === 0) return html`<span class="muted">Ingen annan rad kan slås in här.</span>`;
  const falt = u.filled_fields.length === 0
    ? 'inga tomma fält fylls'
    : `tomma fält fylls från raden som försvinner: ${u.filled_fields.map((f) => FALTNAMN[f] ?? f).join(', ')}`;
  const flyttas = `${st(u.interactions, 'kontaktpunkt', 'kontaktpunkter')} och `
    + `${st(u.commitments, 'åtagande', 'åtaganden')} flyttas hit`;
  return html`<strong>Raderna slås ihop till den du behåller.</strong>
    ${st(u.merge_ids.length, 'rad försvinner', 'rader försvinner')} · ${flyttas} · ${falt}.
    <strong>Det går inte att ångra.</strong>`;
}

viewRouter.get('/c/:companyId/crm/personer', pageFor('crm/personer', 'Personer', async (client, companyId, req) => {
  const bild = await stadbild(client, companyId);
  const iGrupper = bild.grupper.reduce((s, g) => s + g.rader.length, 0);
  const back = `/app/c/${companyId}/crm/personer`;
  const orgCell = (p: StadPerson): Raw => (p.organization_id
    ? entityLink(companyId, 'relation', p.organization_id, p.organization_name ?? 'Relationen')
    : html`<span class="muted">ingen</span>`);
  const epostCell = (p: StadPerson): Raw =>
    (p.email ? html`${p.email}` : html`<span class="muted">saknas</span>`);

  // Namnrättningen som den ser ut PÅ raden. Fältet är ALLTID förifyllt — med
  // förslaget ur adressen när namnet är en adress eller motsäger den, annars
  // med det nuvarande namnet — så att "vad förväntas av mig?" alltid har ett
  // läsbart svar: bekräfta det som står, eller rätta det. Klartextraden om vad
  // som händer ligger INUTI formuläret, så att kopplingen är markup, inte
  // närhet.
  const namnAtgard = (p: StadPerson, diagnos: Raw | ''): Raw => {
    const kalla = p.email ?? (arEpostnamn(p.name) ? p.name : null);
    const forslag = kalla ? namnforslag(kalla) : null;
    const anvandForslag = forslag !== null && (arEpostnamn(p.name) || namnetAvviker(p.name, p.email));
    const foljd = p.email === null && arEpostnamn(p.name)
      ? 'Namnet byts och adressen flyttas till e-postfältet — ingenting går förlorat.'
      : 'Namnet byts — adressen, kontaktpunkterna och historiken behålls.';
    return html`${diagnos}<form method="post" action="${back}/namn"
        style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin:0">
      <input type="hidden" name="person_id" value="${p.id}">
      <input type="hidden" name="back" value="${back}">
      <label class="field" style="margin:0;flex:1;min-width:220px">
        <span>${anvandForslag ? 'Förslag ur adressen — bekräfta eller rätta' : 'Rätta namnet'}</span>
        <input type="text" name="name" maxlength="150" required value="${anvandForslag ? forslag : p.name}"></label>
      <button class="btn ${anvandForslag ? 'btn--primary' : 'btn--ghost'} btn--sm" type="submit">Spara namnet</button>
      <span class="muted" style="font-size:12px;flex-basis:100%">${foljd}</span>
      ${anvandForslag
        ? html`<span class="muted" style="font-size:12px;flex-basis:100%">Adresser kan inte stava å, ä eller ö —
            rätta förslaget om namnet gör det.</span>`
        : ''}
    </form>`;
  };
  // Diagnosen i en namngrupp: adressen pekar ut en annan människa än namnet.
  const gruppdiagnos = (p: StadPerson): Raw | '' => {
    const forslag = p.email ? namnforslag(p.email) : null;
    return forslag !== null && (namnetAvviker(p.name, p.email) || arEpostnamn(p.name))
      ? html`<p style="margin:0 0 8px;font-size:13px">Adressen tillhör troligen <strong>${forslag}</strong> —
          namnet pekar på fel person. Bekräfta eller rätta.</p>`
      : '';
  };
  // Diagnosen i rätta-högen: säg VAD som är fel innan formuläret säger vad
  // som förväntas.
  const rattadiagnos = (p: StadPerson): Raw => (arEpostnamn(p.name)
    ? html`<p style="margin:0 0 8px;font-size:13px">En e-postadress står där namnet ska stå.</p>`
    : html`<p style="margin:0 0 8px;font-size:13px">Adressen stavar ett annat namn än det som står.</p>`);

  return html`<div class="page-head"><div>${eyebrow('Relationer')}<h1>Personer</h1>
      <p class="lede">Relationens personregister — raderna som mail, möten och ärenden fyller på av sig själva.
        Varje rad som behöver något säger vad som är fel, vad knappen gör och vad som förväntas av dig.</p></div></div>
    ${felNotis(req)}${klarNotis(req)}
    <div class="kpi-grid">
      ${kpiCell('Rader totalt', html`${String(bild.totalt)}`)}
      ${kpiCell('I delade namn', html`${String(iGrupper)}`)}
      ${kpiCell('Namn att rätta', html`${String(bild.attRatta.length)}`)}
      ${kpiCell('Ser hela ut', html`${String(bild.ovriga.length)}`)}
    </div>
    <p class="muted" style="font-size:12.5px;max-width:58ch">Talen räknas fram ur tabellen varje gång sidan laddas.
      De följer inte med i en fråga och kan därför inte bli gamla.</p>

    <h2 style="margin-top:22px">Delade namn</h2>
    ${bild.grupper.length === 0
      ? html`<div class="empty"><div class="big">Inga delade namn</div>
          Ingen rad delar namn med en annan. Dyker en upp hamnar den här.</div>`
      : bild.grupper.map((g) => html`<div class="panel" style="margin-top:14px">
          <div class="panel__head"><h2>${g.visningsnamn}</h2>
            <span class="muted" style="font-size:12.5px">${st(g.rader.length, 'rad', 'rader')} ·
              ${st(g.interactions, 'kontaktpunkt', 'kontaktpunkter')} ·
              ${st(g.commitments, 'åtagande', 'åtaganden')}</span></div>
          <div class="panel__body">
            ${g.inga_dubbletter
              ? html`<p class="lede" style="margin:12px 14px 0">${chip('Inte en dubblett', 'warn', '!')}
                  De här ${String(g.rader.length)} raderna bär samma namn men <strong>olika e-postadresser</strong> —
                  samma felaktiga namn på ${String(g.rader.length)} olika människor. Ingenting ska slås ihop, och
                  systemet vägrar det också. Gör så här: namnet som adressen stavar står redan ifyllt på varje rad —
                  <strong>bekräfta eller rätta, och spara</strong>. Det du sparar här är en människas
                  beslut och skrivs inte över av nästa synk.</p>`
              : html`<p class="lede" style="margin:12px 14px 0">Två rader, sannolikt samma person. Välj raden som
                  ska <strong>överleva</strong> genom att trycka på dess knapp — vad som flyttas står vid knappen,
                  och det går inte att ångra. Är det i själva verket två olika personer: säg det längst ned, så
                  försvinner gruppen härifrån utan att något ändras.</p>`}
            <div class="table-wrap" style="border:0;box-shadow:none"><table>
              <thead><tr><th>Rad</th><th>E-post</th><th>Organisation</th><th class="num">Kontaktpunkter</th>
                <th class="num">Åtaganden</th><th>Skapad</th><th>Det här kan du göra med raden</th></tr></thead>
              <tbody>${g.rader.map((p, i) => html`<tr>
                <td>${p.name}<br><span class="muted code">${p.id.slice(0, 8)}</span></td>
                <td>${epostCell(p)}</td>
                <td>${orgCell(p)}</td>
                <td class="num">${String(p.interactions)}</td>
                <td class="num">${String(p.commitments)}</td>
                <td class="code">${p.created_at}</td>
                <td style="min-width:300px">
                  ${g.inga_dubbletter
                    ? ''
                    : html`<p style="margin:0 0 8px;font-size:13px">${utfallstext(g.utfall[i]!)}</p>
                      ${g.utfall[i]!.merge_ids.length > 0
                        ? html`<form method="post" action="${back}/slaihop" style="margin:0 0 10px">
                            <input type="hidden" name="back" value="${back}">
                            <input type="hidden" name="keep_id" value="${p.id}">
                            ${g.utfall[i]!.merge_ids.map((m) => html`<input type="hidden" name="merge_id" value="${m}">`)}
                            <button class="btn btn--primary btn--sm" type="submit">Behåll denna</button></form>`
                        : ''}
                      ${g.utfall[i]!.hindrade.map((h) => html`<div class="muted" style="font-size:12px;margin:0 0 8px">
                        Raden ${h.id.slice(0, 8)} ${h.skal}.</div>`)}
                      <div style="border-top:1px solid var(--line);padding-top:8px"></div>`}
                  ${namnAtgard(p, gruppdiagnos(p))}</td></tr>`)}
              </tbody></table></div>
            <div style="padding:4px 14px 14px;border-top:1px solid var(--line);margin-top:10px">
              <form method="post" action="${back}/olika"
                  style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:0">
                <input type="hidden" name="back" value="${back}">
                ${g.rader.map((p) => html`<input type="hidden" name="person_id" value="${p.id}">`)}
                <button class="btn btn--ghost btn--sm" type="submit">Det här är olika personer</button>
                <span class="muted" style="font-size:12.5px">Ingenting flyttas och ingenting raderas — gruppen
                  slutar bara dyka upp här. Kommer en ny rad med samma namn syns den igen.</span>
              </form>
            </div>
          </div></div>`)}

    <h2 style="margin-top:26px">Namn som inte stämmer med adressen</h2>
    ${bild.attRatta.length === 0
      ? html`<div class="empty"><div class="big">Inga sådana rader</div>
          Inget namn är en e-postadress, och inget motsäger sin adress.</div>`
      : html`<p class="lede" style="max-width:66ch">${st(bild.attRatta.length, 'rad', 'rader')} där namnet är en
          e-postadress eller stavar något annat än adressen gör. Namnet som adressen stavar står redan ifyllt —
          <strong>bekräfta eller rätta, och spara</strong>. Adressen försvinner aldrig: står den där namnet ska stå
          flyttas den till e-postfältet i samma grepp. Det du sparar här är en människas beslut och skrivs
          inte över av nästa synk.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Står som namn i dag</th><th>E-post</th><th>Organisation</th><th class="num">Kontaktpunkter</th>
            <th class="num">Åtaganden</th><th>Det här förväntas av dig</th></tr></thead>
          <tbody>${bild.attRatta.map((p) => html`<tr>
            <td class="${arEpostnamn(p.name) ? 'code' : ''}">${p.name}</td>
            <td>${p.email ? html`${p.email}` : html`<span class="muted">tomt — adressen flyttas hit</span>`}</td>
            <td>${orgCell(p)}</td>
            <td class="num">${String(p.interactions)}</td>
            <td class="num">${String(p.commitments)}</td>
            <td style="min-width:300px">${namnAtgard(p, rattadiagnos(p))}</td></tr>`)}
          </tbody></table></div>`}

    <h2 style="margin-top:26px">Alla andra personer</h2>
    <p class="lede" style="max-width:62ch">${st(bild.ovriga.length, 'rad', 'rader')} utan känt fel. De står här för
      att helheten ska synas — annars går det inte att veta hur mycket som är kvar.</p>
    ${bild.ovriga.length === 0
      ? html`<div class="empty"><div class="big">Tomt</div>Alla rader ligger i en av högarna ovan.</div>`
      : html`<div class="table-wrap"><table>
          <thead><tr><th>Namn</th><th>E-post</th><th>Organisation</th><th>Roll</th>
            <th class="num">Kontaktpunkter</th><th class="num">Åtaganden</th><th>Senaste kontakt</th></tr></thead>
          <tbody>${bild.ovriga.map((p) => html`<tr>
            <td>${p.name}</td>
            <td>${epostCell(p)}</td>
            <td>${orgCell(p)}</td>
            <td>${p.role_title ?? ''}</td>
            <td class="num">${String(p.interactions)}</td>
            <td class="num">${String(p.commitments)}</td>
            <td class="code">${p.last_contact_at ?? '—'}</td></tr>`)}
          </tbody></table></div>`}`;
}));

// Formulär utan JavaScript skickar upprepade fält som en lista; ett ensamt
// fält kommer som en sträng. Normalisera FÖRE valideringen, annars faller
// gruppen med exakt en rad på fel ställe och med fel text.
function idLista(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : [v];
  return z.array(UuidSchema).min(1).max(60).parse(raw.filter((x) => typeof x === 'string'));
}

/**
 * Kvitto eller notis, alltid tillbaka till städytan. 303 med flit: greppen är
 * POST, och utan See Other lägger en omladdning greppet igen — på en åtgärd som
 * inte går att ångra vore det den dyraste möjliga formen av dubbelklick.
 */
function stadTillbaka(
  res: import('express').Response, tillbaka: string, nyckel: 'ok' | 'fel', text: string,
): void {
  res.redirect(303, `${tillbaka}${tillbaka.includes('?') ? '&' : '?'}${nyckel}=${encodeURIComponent(text)}`);
}

// Verksamhetsfelen översätts till det de BETYDER. email_conflict är inte ett
// tekniskt fel — det är tjänsten som säger "de här är sannolikt inte samma
// person", vilket är själva svaret på frågan städytan finns för. Visas det som
// "bad_request" har ytan lärt användaren att ignorera sina egna spärrar.
const STAD_FEL: Record<string, string> = {
  email_conflict: 'De två har olika e-postadresser — det är sannolikt två personer. Ingenting slogs ihop.',
};

function stadFel(err: unknown): string | null {
  if (!(err instanceof BadRequestError) && !(err instanceof ConflictError)) return null;
  return STAD_FEL[err.code] ?? err.message;
}

// Sammanslagningen. Körs direkt i stället för att köas som organisationernas
// gör, och det är ett avvägt val: hela poängen med sidan är att spärren
// email_conflict ska landa HÄR, framför den som tryckte, med raderna kvar på
// skärmen. Läggs greppet i kön kommer avslaget i stället upp på en annan sida,
// vid en annan tidpunkt, utan raderna — vilket är precis den formen av svar utan
// sammanhang som gjorde att den här ytan behövde byggas.
//
// Det som gör det försvarbart är att följden redan STÅR på raden man tryckte på:
// antal rader, antal kontaktpunkter, antal åtaganden och vilka fält som fylls.
// En andra titt som bara upprepar det man nyss läste är en klickskatt, inte ett
// skydd. Spåret blir detsamma — mergePeople skriver crm.audit_log per rad.
viewRouter.post('/c/:companyId/crm/personer/slaihop', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const tillbaka = backToCrm(req, companyId, 'crm/personer');
  const b = req.body as { keep_id?: unknown; merge_id?: unknown };
  const keepId = UuidSchema.parse(b.keep_id);
  const mergeIds = idLista(b.merge_id);
  try {
    const r = await withTenantTransaction(userId, companyId, (client) =>
      slaIhopPersoner(client, companyId, userId, keepId, mergeIds));
    const falt = r.filled_fields.map((f) => FALTNAMN[f] ?? f);
    stadTillbaka(res, tillbaka, 'ok',
      `Klart: ${st(r.merged, 'rad', 'rader')} slogs ihop. `
      + `${st(r.interactions, 'kontaktpunkt', 'kontaktpunkter')} och `
      + `${st(r.commitments, 'åtagande', 'åtaganden')} flyttades. `
      + (falt.length ? `Ifyllda fält: ${falt.join(', ')}.` : 'Inga tomma fält behövde fyllas.'));
  } catch (err) {
    const text = stadFel(err);
    if (text === null) throw err;
    stadTillbaka(res, tillbaka, 'fel', text);
  }
}));

// "Det här är olika personer." Ingen godkännandekö: ingenting flyttas och
// ingenting raderas, så det finns inget att ångra utom beslutet självt — och
// det tas tillbaka med en DELETE. Samma resonemang som för namnaliaset (F5).
viewRouter.post('/c/:companyId/crm/personer/olika', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const tillbaka = backToCrm(req, companyId, 'crm/personer');
  const ids = idLista((req.body as { person_id?: unknown }).person_id);
  try {
    const r = await withTenantTransaction(userId, companyId, (client) =>
      markeraOlikaPersoner(client, companyId, userId, ids));
    stadTillbaka(res, tillbaka, 'ok',
      `Noterat: ${st(r.people, 'rad är', 'rader är')} olika personer. Gruppen visas inte längre.`);
  } catch (err) {
    const text = stadFel(err);
    if (text === null) throw err;
    stadTillbaka(res, tillbaka, 'fel', text);
  }
}));

// Namnrättningen. Går INTE via upsert_crm_person: den actionen slår upp raden på
// e-post eller namn och kan därför inte peka ut EN bestämd rad — och i en grupp
// där tolv rader delar namn är "en bestämd rad" hela poängen. Spåret blir
// detsamma (crm.audit_log + fältursprung 'human'), det är uppslaget som skiljer.
viewRouter.post('/c/:companyId/crm/personer/namn', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const tillbaka = backToCrm(req, companyId, 'crm/personer');
  const b = req.body as { person_id?: unknown; name?: unknown };
  const personId = UuidSchema.parse(b.person_id);
  const namn = z.string().min(1).max(150).parse(typeof b.name === 'string' ? b.name.trim() : '');
  try {
    const r = await withTenantTransaction(userId, companyId, (client) =>
      rattaPersonnamn(client, companyId, userId, personId, namn));
    stadTillbaka(res, tillbaka, 'ok', r.moved_email
      ? 'Namnet är rättat. E-postadressen flyttades till e-postfältet — ingenting gick förlorat.'
      : 'Namnet är rättat. E-postfältet rördes inte.');
  } catch (err) {
    const text = stadFel(err);
    if (text === null) throw err;
    stadTillbaka(res, tillbaka, 'fel', text);
  }
}));

viewRouter.get('/c/:companyId/steering', pageFor('steering', 'Styrning', async (client, companyId) => {
  const s = await steeringOverview(client, companyId);
  const l = await liquidityByMonth(client, companyId, s.as_of);
  const top = s.concentration.customers[0];
  const risk = (s.concentration.top_share_permille ?? 0) >= 500;
  return html`<div class="page-head"><div>${eyebrow('Styrning')}<h1>Hur vi ligger till</h1>
      <p class="lede">Intäktstakt, kundkoncentration och kostnadstäckningen som schablon — räknat ur bokförda verifikat, obetalda fakturor, abonnemang och ofakturerad tid.</p></div>
      <div class="actions"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/affarer">Affärer →</a></div></div>
    <div class="kpi-grid">
      ${kpiCell('Intäkt 12 mån', amount(s.revenue.total_12m_ore))}
      ${kpiCell('Takt per månad', amount(s.revenue.avg_month_ore))}
      ${kpiCell('Senaste 3 mån (snitt)', amount(s.revenue.last3_avg_ore))}
      ${kpiCell('Kostnad per månad', amount(s.cost.avg_month_ore))}
    </div>
    ${
      risk && top
        ? html`<div class="empty" style="text-align:left;padding:12px 14px;margin-top:14px">${chip('Koncentrationsrisk', 'neg', '!')}
            <span class="muted"><strong>${entityLink(companyId, 'customer', top.customer_id, top.name)}</strong> står för ${pct(top.share_permille)} av omsättningen senaste 12 månaderna.
            Tappas den kunden faller intäkten med lika mycket — det är den enskilt största risken i bolaget, och den ska synas här, inte i en bilaga.</span></div>`
        : ''
    }
    <h2 style="margin-top:18px">Kundkoncentration (12 mån)</h2>
    ${
      s.concentration.customers.length === 0
        ? html`<p class="muted">Inga bokförda kundfakturor de senaste 12 månaderna.</p>`
        : html`<div class="table-wrap"><table><thead><tr><th>Kund</th><th class="num">Omsättning</th><th class="num">Andel</th></tr></thead><tbody>
            ${s.concentration.customers.map((c) => html`<tr>
              <td>${entityLink(companyId, 'customer', c.customer_id, c.name)}</td>
              <td class="num">${amount(c.net_ore, { unit: false })}</td>
              <td class="num">${pct(c.share_permille)}${c.share_permille >= 500 ? html` ${chip('Stor andel', 'neg', '!')}` : ''}</td></tr>`)}
            </tbody></table></div>`
    }
    ${kostnadstackning(s)}
    ${pipen(companyId, s.pipeline, new Date().toLocaleDateString('sv-SE'))}
    ${likviditet(companyId, l)}`;
}));

// Avancerad analys: nyckeltal, toppkunder och kostnadsfördelning för perioden.
const pct = (permille: number | null): string => permille === null ? '–' : `${(permille / 10).toLocaleString('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
viewRouter.get('/c/:companyId/analytics', pageFor('analytics', 'Analys', async (client, companyId) => {
  const p = await reportingPeriod(client, companyId);
  const ratios = await keyRatios(client, companyId, p.from, p.to);
  const top = await topCustomers(client, companyId, p.from, p.to, 10);
  const exp = await expenseBreakdown(client, companyId, p.from, p.to);
  return html`<div class="page-head"><div>${eyebrow('Analys')}<h1>Avancerad analys</h1>
      <p class="lede">Nyckeltal och nedbrytningar för perioden ${p.from} – ${p.to}.</p></div></div>
    <div class="kpi-grid">
      ${kpiCell('Nettomarginal', html`${pct(ratios.net_margin_permille)}`)}
      ${kpiCell('Soliditet', html`${pct(ratios.equity_ratio_permille)}`)}
      ${kpiCell('Balanslikviditet', html`${pct(ratios.current_ratio_permille)}`)}
      ${kpiCell('Resultat', amount(ratios.result_ore))}
    </div>
    <h2 style="margin-top:20px">Toppkunder</h2>
    ${
      top.length === 0
        ? html`<p class="muted">Inga bokförda fakturor i perioden.</p>`
        : html`<div class="table-wrap"><table><thead><tr><th>Kund</th><th class="num">Antal fakturor</th><th class="num">Nettoomsättning</th></tr></thead><tbody>
            ${top.map((c) => html`<tr><td>${entityLink(companyId, 'customer', c.customer_id, c.customer_name)}</td>
              <td class="num">${String(c.invoice_count)}</td><td class="num">${amount(c.net_ore, { unit: false })}</td></tr>`)}
          </tbody></table></div>`
    }
    <h2 style="margin-top:20px">Kostnadsfördelning</h2>
    ${
      exp.slices.length === 0
        ? html`<p class="muted">Inga bokförda kostnader i perioden.</p>`
        : html`<div class="table-wrap"><table><thead><tr><th>Konto</th><th>Benämning</th><th class="num">Belopp</th><th class="num">Andel</th><th></th></tr></thead><tbody>
            ${exp.slices.map((s) => html`<tr><td class="code">${String(s.account_number)}</td><td>${s.name}</td>
              <td class="num">${amount(s.amount_ore, { unit: false })}</td><td class="num">${pct(s.share_permille)}</td>
              <td><span style="display:inline-block;height:9px;width:${Math.round((s.share_permille ?? 0) / 1000 * 120)}px;background:var(--accent, #4f6bed);border-radius:2px"></span></td></tr>`)}
            <tr class="subtot"><td colspan="2"><strong>Summa kostnader</strong></td><td class="num"><strong>${amount(exp.total_ore, { unit: false })}</strong></td><td></td><td></td></tr>
          </tbody></table></div>`
    }`;
}));

// Anläggningsregister: tillgångar med planenlig avskrivning och bokfört värde.
viewRouter.get('/c/:companyId/assets', pageFor('assets', 'Anläggningar', async (client, companyId) => {
  const assets = await listFixedAssets(client, companyId, {});
  const totalCost = assets.reduce((s, a) => s + (a.acquisition_cost_ore as number), 0);
  const totalAcc = assets.reduce((s, a) => s + (a.accumulated_depreciation_ore as number), 0);
  return html`<div class="page-head"><div>${eyebrow('Anläggningar')}<h1>Anläggningsregister</h1>
      <p class="lede">Anläggningstillgångar med planenlig (linjär) avskrivning ned till restvärdet. Bokförda avskrivningar syns i huvudboken.</p></div></div>
    <div class="kpi-grid">
      ${kpiCell('Anskaffningsvärde', amount(totalCost))}
      ${kpiCell('Ackumulerad avskrivning', amount(totalAcc))}
      ${kpiCell('Bokfört värde', amount(totalCost - totalAcc))}
      ${kpiCell('Antal', html`<span class="num">${String(assets.length)}</span>`)}
    </div>
    ${
      assets.length === 0
        ? html`<div class="empty" style="margin-top:14px"><div class="big">Inga anläggningstillgångar</div>Lägg till via AI-assistenten eller <span class="code">create_fixed_asset</span>.</div>`
        : html`<div class="table-wrap" style="margin-top:14px"><table><thead><tr><th>Tillgång</th><th>Anskaffad</th><th class="num">Anskaffning</th><th class="num">Ack. avskrivning</th><th class="num">Bokfört värde</th><th>Avskriven t.o.m.</th><th>Status</th></tr></thead><tbody>
            ${assets.map((a) => html`<tr>
              <td>${a.name as string}</td><td class="code">${a.acquisition_date as string}</td>
              <td class="num">${amount(a.acquisition_cost_ore as number, { unit: false })}</td>
              <td class="num">${amount(a.accumulated_depreciation_ore as number, { unit: false })}</td>
              <td class="num"><strong>${amount(a.net_book_value_ore as number, { unit: false })}</strong></td>
              <td class="code">${(a.depreciated_through as string) ?? '—'}</td>
              <td>${a.status === 'active' ? chip('Aktiv', 'ok') : chip('Avyttrad', 'muted')}</td></tr>`)}
          </tbody></table></div>`
    }`;
}));

// Skatt: skatteskuld (moms, AGI, uppskattad bolagsskatt) + vägledande deadlines.
const VAT_PERIOD_SV: Record<string, string> = { monthly: 'Månad', quarterly: 'Kvartal', yearly: 'Helår' };
viewRouter.get('/c/:companyId/tax', pageFor('tax', 'Skatt', async (client, companyId) => {
  const t = await taxOverview(client, companyId);
  const L = t.liability;
  const next = t.deadlines[0];
  const latestFy = await client.query<{ id: string }>('SELECT id FROM fiscal_years WHERE company_id = $1 ORDER BY start_date DESC LIMIT 1', [companyId]);
  const plan = latestFy.rows[0] ? await taxPlanning(client, companyId, latestFy.rows[0].id) : null;
  return html`<div class="page-head"><div>${eyebrow('Skatt')}<h1>Skatt & skattekonto</h1>
      <p class="lede">Vad bolaget är skyldigt Skatteverket, beräknat ur bokföringen per ${t.as_of}. Deadlines är vägledande.</p></div></div>
    <div class="empty" style="text-align:left;padding:12px 14px">${chip('Vägledande underlag', 'warn', '!')} <span class="muted">Beloppen kommer ur din bokföring och bolagsskatten är en uppskattning (20,6 % av positivt resultat före skattemässiga justeringar). Detta är inte Skatteverkets skattekonto och ersätter inte din revisor.</span></div>
    <div class="kpi-grid">
      ${kpiCell('Moms att betala', amount(L.vat_payable_ore))}
      ${kpiCell('AGI (skatt + avgifter)', amount(L.agi_total_ore))}
      ${kpiCell('Uppskattad bolagsskatt', amount(L.estimated_corporate_tax_ore))}
      ${kpiCell('Summa (vägledande)', amount(L.total_ore))}
    </div>
    <h2 style="margin-top:18px">Skatteskuld i detalj</h2>
    <div class="table-wrap"><table><tbody>
      <tr><td>Utgående − ingående moms</td><td class="num">${amount(L.vat_payable_ore, { unit: false })}</td></tr>
      <tr><td>Personalens källskatt (2710)</td><td class="num">${amount(L.employee_tax_ore, { unit: false })}</td></tr>
      <tr><td>Arbetsgivaravgifter (2730)</td><td class="num">${amount(L.employer_contribution_ore, { unit: false })}</td></tr>
      <tr><td>Resultat före skatt (räkenskapsåret)</td><td class="num">${amount(L.result_before_tax_ore, { unit: false })}</td></tr>
      <tr class="subtot"><td><strong>Uppskattad bolagsskatt (20,6 %)</strong></td><td class="num"><strong>${amount(L.estimated_corporate_tax_ore, { unit: false })}</strong></td></tr>
    </tbody></table></div>

    <h2 style="margin-top:20px">Momsredovisningsperiod</h2>
    <form method="post" action="/app/c/${companyId}/tax/vat-period" style="display:flex;gap:8px;align-items:center">
      <select name="vat_period" class="input">${(['monthly', 'quarterly', 'yearly'] as const).map((p) => html`<option value="${p}"${p === t.vat_period ? html` selected` : ''}>${VAT_PERIOD_SV[p]}</option>`)}</select>
      <button class="btn btn--ghost btn--sm" type="submit">Spara</button>
      <span class="muted" style="font-size:12.5px">Nuvarande: ${VAT_PERIOD_SV[t.vat_period]}</span></form>

    ${
      plan
        ? html`<h2 style="margin-top:22px">Skattestöd — sänk skatten lagligt (${plan.fiscal_year.label})</h2>
          <div class="empty" style="text-align:left;padding:12px 14px">${chip('Beslutsstöd, ej rådgivning', 'warn', '!')} <span class="muted">Förenklad uppskattning ur bokföringen — skattemässiga justeringar (t.ex. ej avdragsgilla kostnader) ingår inte. Stäm av med din revisor innan du agerar.</span></div>
          <div class="kpi-grid">
            ${kpiCell('Skatt utan optimering', amount(plan.baseline_tax_ore))}
            ${kpiCell('Skatt optimerad', amount(plan.optimized.tax_ore))}
            ${kpiCell('Möjlig besparing', amount(plan.estimated_saving_ore))}
            ${kpiCell('Tillgängligt underskott', amount(plan.loss_carryforward_ore))}
          </div>
          <div class="table-wrap" style="margin-top:12px"><table><tbody>
            <tr><td>Resultat före skatt</td><td class="num">${amount(plan.result_before_tax_ore, { unit: false })}</td></tr>
            <tr><td>Föreslagen avsättning periodiseringsfond (25 %)</td><td class="num">${amount(plan.optimized.periodiseringsfond_avsattning_ore, { unit: false })}</td></tr>
            <tr><td>Utnyttjat underskottsavdrag</td><td class="num">${amount(plan.optimized.loss_used_ore, { unit: false })}</td></tr>
            <tr class="subtot"><td><strong>Skattemässigt resultat (optimerat)</strong></td><td class="num"><strong>${amount(plan.optimized.taxable_income_ore, { unit: false })}</strong></td></tr>
            <tr><td>Befintliga periodiseringsfonder</td><td class="num">${amount(plan.existing_periodiseringsfond_ore, { unit: false })}</td></tr>
          </tbody></table></div>
          <p class="lede" style="margin-top:12px"><strong>Momsavdrag-genomgång:</strong> ingående moms i år ${money(plan.vat_review.input_vat_ore)} kr. ${plan.vat_review.expense_vouchers_without_vat ? chip(`${plan.vat_review.expense_vouchers_without_vat} kostnadsverifikat utan ingående moms — kontrollera avdragsrätt`, 'warn', '!') : chip('Inga kostnadsverifikat saknar ingående moms', 'ok', '✓')}</p>
          <h3 style="margin-top:14px">Avdragschecklista & aktivitetsförslag</h3>
          <ul>${plan.suggestions.map((s) => html`<li class="muted">${s}</li>`)}</ul>
          <form method="post" action="/app/c/${companyId}/tax/opening-loss" style="display:flex;gap:8px;align-items:flex-end;margin-top:8px">
            <label class="field" style="margin:0"><span>Ingående skattemässigt underskott (kr)</span><input type="number" name="opening_loss_kr" min="0" step="1" value="${String(Math.round(plan.loss_carryforward_ore / 100))}"></label>
            <button class="btn btn--ghost btn--sm" type="submit">Spara underskott</button></form>`
        : ''
    }

    <h2 style="margin-top:22px">Kommande deadlines (vägledande)</h2>
    <p class="muted" style="font-size:12.5px">Påminnelser skapas som notiser till ägare/admin${emailEnabled() ? ' och skickas som e-post' : ' (e-post kräver SMTP-konfiguration)'}. Automatisk avfyrning kräver en extern schemaläggare som regelbundet anropar <span class="code">run_tax_reminders</span>.</p>
    <form method="post" action="/app/c/${companyId}/tax/reminders" style="margin-bottom:10px"><button class="btn btn--ghost btn--sm" type="submit">Skapa påminnelser för deadlines inom 14 dagar</button></form>
    ${next ? html`<p class="lede">Nästa: <strong>${next.label}</strong> — ${next.due_date} (${next.period_label})</p>` : ''}
    <div class="table-wrap"><table><thead><tr><th>Förfaller</th><th>Deklaration</th><th>Period</th><th></th></tr></thead><tbody>
      ${t.deadlines.map((d) => html`<tr><td class="code">${d.due_date}</td><td>${d.label}</td><td>${d.period_label}</td><td class="muted" style="font-size:12px">${d.note}</td></tr>`)}
    </tbody></table></div>`;
}));

viewRouter.post('/c/:companyId/tax/reminders', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  await withTenantTransaction(userId, companyId, (client) => runTaxReminders(client, companyId, userId, {}));
  res.redirect(`/app/c/${companyId}/tax`);
}));

viewRouter.post('/c/:companyId/tax/opening-loss', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const kr = z.coerce.number().int().min(0).max(1_000_000_000).parse((req.body as { opening_loss_kr?: unknown }).opening_loss_kr);
  await withTenantTransaction(userId, companyId, (client) => setOpeningTaxLoss(client, companyId, userId, kr * 100));
  res.redirect(`/app/c/${companyId}/tax`);
}));

viewRouter.post('/c/:companyId/tax/vat-period', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const vatPeriod = z.enum(['monthly', 'quarterly', 'yearly']).parse((req.body as { vat_period?: unknown }).vat_period);
  await withTenantTransaction(userId, companyId, (client) => setVatPeriod(client, companyId, userId, vatPeriod));
  res.redirect(`/app/c/${companyId}/tax`);
}));

// Fas C5: momsdeklaration — alla rutor 05–49 för en momsperiod. Beräknat underlag.
viewRouter.get('/c/:companyId/vat', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const q = req.query as { from?: unknown; to?: unknown };
  const fromQ = typeof q.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.from) ? q.from : null;
  const toQ = typeof q.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.to) ? q.to : null;
  const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    // Standardperiod: senaste räkenskapsårets omfång om inget valts.
    const fy = await client.query<{ start_date: string; end_date: string }>(
      'SELECT start_date::text, end_date::text FROM fiscal_years WHERE company_id = $1 ORDER BY start_date DESC LIMIT 1', [companyId],
    );
    const from = fromQ ?? fy.rows[0]?.start_date ?? '2000-01-01';
    const to = toQ ?? fy.rows[0]?.end_date ?? '2000-12-31';
    const d = await vatDeclaration(client, companyId, from, to);
    return { name: company.name, body: vatDeclarationBody(companyId, d) };
  });
  res.type('html').send(layout({ title: 'Momsdeklaration', companyId, companyName: name, active: 'vat', body }).value);
}));

// Fas D4: periodisk sammanställning (EU-moms). EU-försäljning per köpare + SKV574008-fil.
viewRouter.get('/c/:companyId/ec-sales', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const q = req.query as { from?: unknown; to?: unknown };
  const fromQ = typeof q.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.from) ? q.from : null;
  const toQ = typeof q.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.to) ? q.to : null;
  const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const fy = await client.query<{ start_date: string; end_date: string }>(
      'SELECT start_date::text, end_date::text FROM fiscal_years WHERE company_id = $1 ORDER BY start_date DESC LIMIT 1', [companyId],
    );
    const from = fromQ ?? fy.rows[0]?.start_date ?? '2000-01-01';
    const to = toQ ?? fy.rows[0]?.end_date ?? '2000-12-31';
    const list = await ecSalesList(client, companyId, from, to);
    return { name: company.name, body: ecSalesBody(companyId, list) };
  });
  res.type('html').send(layout({ title: 'Periodisk sammanställning', companyId, companyName: name, active: 'ec-sales', body }).value);
}));

viewRouter.post('/c/:companyId/ec-sales/file', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$/).parse(b.period);
  const contactName = z.string().min(1).max(35).parse(b.contact_name).replace(/[\r\n\t;]/g, ' ');
  const contactPhone = z.string().min(1).max(17).parse(b.contact_phone).replace(/[\r\n\t;]/g, ' ');
  const contactEmail = typeof b.contact_email === 'string' && b.contact_email ? b.contact_email.replace(/[\r\n\t;]/g, '') : undefined;
  const out = await withTenantTransaction(userId, companyId, async (client) => {
    await loadCompany(client, companyId);
    return generateEcSalesFile(client, companyId, period, { name: contactName, phone: contactPhone, email: contactEmail });
  });
  res.type('text/plain; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="${out.filename}"`)
    .send(out.csv);
}));

// Fas C4: INK2 deklarationsunderlag — INK2R räkenskapsschema + INK2S skattemässiga
// justeringar. Beräknat underlag; ingen digital inlämning i denna fas.
viewRouter.get('/c/:companyId/ink2', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const fyParam = typeof req.query.fy === 'string' ? req.query.fy : null;
  const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const fys = await client.query<{ id: string; label: string }>(
      'SELECT id, label FROM fiscal_years WHERE company_id = $1 ORDER BY start_date DESC', [companyId],
    );
    if (fys.rows.length === 0) {
      return { name: company.name, body: html`<div class="page-head"><div>${eyebrow('Deklaration')}<h1>Inkomstdeklaration 2</h1></div></div><div class="empty"><div class="big">Inget räkenskapsår</div>Skapa ett räkenskapsår först.</div>` };
    }
    const chosen = fyParam && fys.rows.some((f) => f.id === fyParam) ? fyParam : fys.rows[0]!.id;
    const r = await ink2rReport(client, companyId, chosen);
    const s = await ink2sReport(client, companyId, chosen);
    const picker = html`<div class="page-head" style="padding-bottom:0"><div>${eyebrow('Välj räkenskapsår')}</div>
      <div class="actions">${fys.rows.map((f) => html`<a class="btn ${f.id === chosen ? 'btn--primary' : 'btn--ghost'} btn--sm" href="/app/c/${companyId}/ink2?fy=${f.id}">${f.label}</a> `)}</div></div>`;
    return { name: company.name, body: html`${picker}${ink2Body(companyId, chosen, r, s)}` };
  });
  res.type('html').send(layout({ title: 'Inkomstdeklaration 2', companyId, companyName: name, active: 'ink2', body }).value);
}));

viewRouter.post('/c/:companyId/ink2/adjustment', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const fy = z.string().uuid().parse((req.body as { fy?: unknown }).fy);
  const kind = z.enum(['non_deductible', 'non_taxable']).parse((req.body as { kind?: unknown }).kind);
  const label = z.string().min(1).max(200).parse((req.body as { label?: unknown }).label)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const kr = z.coerce.number().int().min(1).max(1_000_000_000).parse((req.body as { amount_kr?: unknown }).amount_kr);
  await withTenantTransaction(userId, companyId, (client) => addTaxAdjustment(client, companyId, userId, fy, kind, label, kr * 100));
  res.redirect(`/app/c/${companyId}/ink2?fy=${fy}`);
}));

viewRouter.post('/c/:companyId/ink2/adjustment/delete', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const fy = z.string().uuid().parse((req.body as { fy?: unknown }).fy);
  const id = z.string().uuid().parse((req.body as { id?: unknown }).id);
  await withTenantTransaction(userId, companyId, (client) => deleteTaxAdjustment(client, companyId, userId, id));
  res.redirect(`/app/c/${companyId}/ink2?fy=${fy}`);
}));

// Fas C6: SRU-filnedladdning för INK2. Två filer (info.sru + blanketter.sru) som
// användaren själv laddar upp i Skatteverkets e-tjänst. Beräknat underlag.
async function sruFile(req: Request, res: import('express').Response, which: 'info' | 'blanketter'): Promise<void> {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const fyId = z.string().uuid().parse(req.query.fy);
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const time = now.toISOString().slice(11, 19);
  const out = await withTenantTransaction(userId, companyId, async (client) => {
    await loadCompany(client, companyId);
    return generateInk2Sru(client, companyId, fyId, date, time);
  });
  const filename = which === 'info' ? 'info.sru' : 'blanketter.sru';
  res.type('text/plain; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="${filename}"`)
    .send(which === 'info' ? out.info_sru : out.blanketter_sru);
}
viewRouter.get('/c/:companyId/ink2/info.sru', page((req, res) => sruFile(req, res, 'info')));
viewRouter.get('/c/:companyId/ink2/blanketter.sru', page((req, res) => sruFile(req, res, 'blanketter')));

// Fas D2: K10 (3:12) — gränsbeloppskalkyl för delägare i fåmansföretag + SRU-blankett.
const K10_NUM = z.coerce.number().int().min(0).max(1_000_000_000);
function k10InputFromQuery(q: Record<string, unknown>): { fy: string; input: import('../../services/k10.js').K10Input } | null {
  const fy = typeof q.fy === 'string' && /^[0-9a-f-]{36}$/.test(q.fy) ? q.fy : null;
  if (!fy) return null;
  // Tillägg 2: rule bara när formuläret skickar den (≤2025); 2026+ saknar
  // Regel-dropdown och beräknas enligt grundbeloppsmodellen.
  const rule = q.rule === 'huvudregel' ? 'huvudregel' as const : q.rule === 'forenkling' ? 'forenkling' as const : undefined;
  // Saknat fält → default 100 %. Ett ANGIVET men ogiltigt värde (0, NaN) klampas till 1
  // (minsta giltiga) i stället för att tyst bli 1000 — `|| 1000` konflaterade 0 med saknas.
  const ownRaw = q.ownership_permille;
  const ownership = ownRaw === undefined || ownRaw === '' ? 1000 : Math.min(1000, Math.max(1, Math.round(Number(ownRaw) || 1)));
  return {
    fy,
    input: {
      ownership_permille: ownership,
      omkostnadsbelopp_ore: (K10_NUM.safeParse(q.omkostnad_kr).success ? Number(q.omkostnad_kr) : 0) * 100,
      saved_allowance_ore: (K10_NUM.safeParse(q.saved_kr).success ? Number(q.saved_kr) : 0) * 100,
      owner_salary_ore: (K10_NUM.safeParse(q.salary_kr).success ? Number(q.salary_kr) : 0) * 100,
      dividend_ore: (K10_NUM.safeParse(q.dividend_kr).success ? Number(q.dividend_kr) : 0) * 100,
      ...(rule ? { rule } : {}),
      ...(K10_NUM.safeParse(q.spouse_salary_kr).success && Number(q.spouse_salary_kr) > 0
        ? { spouse_salary_ore: Number(q.spouse_salary_kr) * 100 } : {}),
    },
  };
}

viewRouter.get('/c/:companyId/k10', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const q = req.query as Record<string, unknown>;
  const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
    const company = await loadCompany(client, companyId);
    const fysQ = await client.query<{ id: string; label: string; year: string }>(
      "SELECT id, label, date_part('year', end_date)::text AS year FROM fiscal_years WHERE company_id = $1 ORDER BY start_date DESC", [companyId],
    );
    const fys = fysQ.rows.map((f) => ({ id: f.id, label: f.label, year: Number(f.year) }));
    const parsed = k10InputFromQuery(q);
    const selectedFy = parsed && fys.some((f) => f.id === parsed.fy) ? parsed.fy : (fys[0]?.id ?? null);
    // T2.4: autofyll ur systemdata (redigerbart; källa visas vid fältet).
    let prefill: import('../../services/k10Store.js').K10Prefill | null = null;
    if (selectedFy) {
      try { prefill = await k10Prefill(client, companyId, selectedFy); } catch { prefill = null; }
    }
    let result: K10Result | null = null;
    let error: string | null = null;
    if (parsed && fys.some((f) => f.id === parsed.fy)) {
      try { result = await k10Computation(client, companyId, parsed.fy, parsed.input); }
      catch (e) { error = e instanceof Error ? e.message : 'fel'; }
    }
    return { name: company.name, body: k10Body(companyId, fys, selectedFy, parsed, prefill, result, error, q.sparad === '1') };
  });
  res.type('html').send(layout({ title: 'K10 (3:12)', companyId, companyName: name, active: 'k10', body }).value);
}));

viewRouter.post('/c/:companyId/k10/sru', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const parsed = k10InputFromQuery(b);
  if (!parsed) throw new BadRequestError('invalid_input', 'räkenskapsår krävs');
  const ownerName = z.string().min(1).max(100).parse(b.owner_name).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const ownerPnr = z.string().regex(/^\d{6,8}-?\d{4}$/).parse(b.owner_personnummer);
  const which = b.file === 'info' ? 'info' : 'blanketter';
  const now = new Date();
  const out = await withTenantTransaction(userId, companyId, async (client) => {
    await loadCompany(client, companyId);
    return generateK10Sru(client, companyId, parsed.fy, { ...parsed.input, owner_name: ownerName, owner_personnummer: ownerPnr }, now.toISOString().slice(0, 10), now.toISOString().slice(11, 19));
  });
  res.type('text/plain; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="${which === 'info' ? 'info.sru' : 'blanketter.sru'}"`)
    .send(which === 'info' ? out.info_sru : out.blanketter_sru);
}));

// Tillägg 2 (T2.3): spara årets K10-beräkning så nästa års "sparat utrymme
// f.å." autofylls. Går genom action-lagret (actor human) — audit som allt annat.
viewRouter.post('/c/:companyId/k10/save', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const parsed = k10InputFromQuery(b);
  if (!parsed) throw new BadRequestError('invalid_input', 'räkenskapsår krävs');
  const back = `/app/c/${companyId}/k10`;
  try {
    await executeAction({
      companyId, userId, actor: 'human', actionName: 'save_k10_computation',
      input: { fiscal_year_id: parsed.fy, ...parsed.input },
    });
  } catch (err) {
    if (err instanceof BadRequestError || err instanceof ConflictError) {
      res.redirect(`${back}?fel=${encodeURIComponent(err.message)}`);
      return;
    }
    throw err;
  }
  res.redirect(`${back}?sparad=1`);
}));

// Fas C7: iXBRL-årsredovisning (K2) för Bolagsverket. Ett XHTML-dokument, både
// maskin- och mänskligt läsbart. Beräknat underlag; ingen digital inlämning.
viewRouter.get('/c/:companyId/annual/arsredovisning.xhtml', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const fyId = z.string().uuid().parse(req.query.fy);
  const out = await withTenantTransaction(userId, companyId, async (client) => {
    await loadCompany(client, companyId);
    return generateK2Ixbrl(client, companyId, fyId);
  });
  res.type('application/xhtml+xml; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="arsredovisning-${out.fiscal_year.label}.xhtml"`)
    .send(out.ixbrl);
}));

// Kassaflöde & likviditet: månadsvis kassarörelse på 19xx + enkel likviditetsprognos.
viewRouter.get('/c/:companyId/cashflow', pageFor('cashflow', 'Kassaflöde', async (client, companyId) => {
  const cf = await cashFlow(client, companyId);
  const liq = await liquidityForecast(client, companyId);
  const maxAbs = Math.max(1, ...cf.months.map((m) => Math.max(m.inflow_ore, m.outflow_ore)));
  return html`<div class="page-head"><div>${eyebrow('Kassaflöde')}<h1>Kassaflöde & likviditet</h1>
      <p class="lede">Kassarörelser på likvida konton (19xx) per månad och en enkel likviditetsprognos utifrån öppna kundfakturors, leverantörsfakturors och de statutära skuldernas (moms, arbetsgivardeklaration) förfallodagar. Prognosen är en indikation, inte en utfästelse. Källredovisningen under prognosen visar VARJE känd källa — även de som är tomma eller medvetet inte ligger i någon period.</p></div></div>
    <div class="kpi-grid">
      ${kpiCell('Kassa nu', amount(liq.cash_ore))}
      ${kpiCell('Ingående (12 mån sedan)', amount(cf.opening_ore))}
      ${kpiCell('Utgående kassa', amount(cf.months.at(-1)?.closing_ore ?? cf.opening_ore))}
      ${kpiCell('Prognos slutsaldo', amount(liq.buckets.at(-1)?.projected_ore ?? liq.cash_ore))}
    </div>
    <h2 style="margin-top:18px">Kassaflöde per månad</h2>
    <div class="table-wrap"><table><thead><tr><th>Månad</th><th class="num">In</th><th class="num">Ut</th><th class="num">Netto</th><th class="num">Utgående</th><th>Flöde</th></tr></thead><tbody>
      ${cf.months.map((m) => html`<tr>
        <td class="code">${m.ym}</td>
        <td class="num">${m.inflow_ore ? amount(m.inflow_ore, { unit: false }) : ''}</td>
        <td class="num">${m.outflow_ore ? amount(m.outflow_ore, { unit: false }) : ''}</td>
        <td class="num">${m.net_ore ? amount(m.net_ore, { unit: false }) : ''}</td>
        <td class="num"><strong>${amount(m.closing_ore, { unit: false })}</strong></td>
        <td><span class="flowbar" style="display:inline-block;height:9px;width:${Math.round((m.inflow_ore / maxAbs) * 90)}px;background:var(--pos, #2f9e6b);border-radius:2px" title="In"></span><span class="flowbar" style="display:inline-block;height:9px;width:${Math.round((m.outflow_ore / maxAbs) * 90)}px;background:var(--neg, #d0454c);border-radius:2px;margin-left:2px" title="Ut"></span></td></tr>`)}
    </tbody></table></div>
    <h2 style="margin-top:20px">Likviditetsprognos</h2>
    <div class="table-wrap"><table><thead><tr><th>Period</th><th class="num">Väntade inbetalningar</th><th class="num">Väntade utbetalningar</th><th class="num">Netto</th><th class="num">Projicerad kassa</th></tr></thead><tbody>
      <tr><td>Kassa idag</td><td class="num"></td><td class="num"></td><td class="num"></td><td class="num"><strong>${amount(liq.cash_ore, { unit: false })}</strong></td></tr>
      ${liq.buckets.map((b) => html`<tr>
        <td>${b.label}</td>
        <td class="num">${b.inflow_ore ? amount(b.inflow_ore, { unit: false }) : ''}</td>
        <td class="num">${b.outflow_ore ? amount(b.outflow_ore, { unit: false }) : ''}</td>
        <td class="num">${b.net_ore ? amount(b.net_ore, { unit: false }) : ''}</td>
        <td class="num"><strong>${amount(b.projected_ore, { unit: false })}</strong></td></tr>`)}
    </tbody></table></div>
    ${liq.buckets.some((b) => b.projected_ore < 0) ? html`<p class="lede">${chip('Prognosen visar negativ kassa i någon period — se över in-/utbetalningar', 'neg', '!')}</p>` : ''}
    <h2 style="margin-top:20px">Källredovisning</h2>
    <p class="lede">Varje känd in- och utflödeskälla och om den ingår i prognosen ovan. En nolla i en period betyder inte alltid "inget att betala" — här står skälet. Rader som inte är modellerade är märkta i raden.</p>
    <div class="table-wrap"><table><thead><tr><th>Källa</th><th>Sida</th><th class="num">Belopp</th><th>Förfaller</th><th>Status</th><th>Skäl</th></tr></thead><tbody>
      ${liq.sources.map((s) => html`<tr>
        <td>${sourceLabel(s.id)}<br><span class="code" style="font-size:.85em;opacity:.7">${s.id}</span></td>
        <td>${s.side === 'in' ? 'In' : 'Ut'}</td>
        <td class="num">${s.amount_ore === null ? '' : amount(s.amount_ore, { unit: false })}</td>
        <td class="code">${s.due_date ?? '—'}</td>
        <td>${sourceStatusChip(s.status)}</td>
        <td>${s.note}</td></tr>`)}
    </tbody></table></div>`;
}));

// Källredovisningens etiketter och statusmärken (KRAV-1/KRAV-11): märkningen står
// i SJÄLVA raden — inte i en tooltip, inte bakom en länk — så att en obevakad
// eller odaterad källa aldrig kan läsas som en nolla att lita på.
const LIQUIDITY_SOURCE_LABELS: Record<string, string> = {
  kundfakturor: 'Kundfakturor (öppna)',
  leverantorsfakturor: 'Leverantörsfakturor (öppna)',
  moms: 'Moms att betala',
  agi: 'Arbetsgivardeklaration (skatt + avgifter)',
  bolagsskatt: 'Bolagsskatt (uppskattad)',
  semesterloner_2920: 'Upplupna semesterlöner (2920)',
  ovriga_kortfristiga_2890: 'Övriga kortfristiga skulder (289x)',
  skattekonto_2510: 'Skattekonto (2510)',
  skatteskuld_jamforelse: 'Skatteskuld — del som inte ligger i någon period',
};
// Object.hasOwn, aldrig `in` (lärdom 9 i STATUS.md).
const sourceLabel = (id: string): string => (Object.hasOwn(LIQUIDITY_SOURCE_LABELS, id) ? LIQUIDITY_SOURCE_LABELS[id]! : id);

const LIQUIDITY_STATUS_CHIPS: Record<LiquiditySourceStatus, { text: string; kind: 'ok' | 'warn' | 'neg' | 'muted'; icon: string }> = {
  MODELLERAD: { text: 'INGÅR I PROGNOSEN', kind: 'ok', icon: '✓' },
  TOM: { text: 'TOM — INGEN DATA', kind: 'muted', icon: '○' },
  KAND_EJ_MODELLERAD: { text: 'EJ MODELLERAD', kind: 'warn', icon: '!' },
  KAND_EJ_DATERAD: { text: 'ODATERAD', kind: 'warn', icon: '?' },
  AVVIKELSE: { text: 'AVVIKELSE', kind: 'neg', icon: '!' },
};
function sourceStatusChip(status: LiquiditySourceStatus): Raw {
  const c = Object.hasOwn(LIQUIDITY_STATUS_CHIPS, status) ? LIQUIDITY_STATUS_CHIPS[status] : undefined;
  return c ? chip(c.text, c.kind, c.icon) : chip(String(status), 'warn', '!');
}

// CSV-export av rapporter (revisor/Excel). Läser rapporten inom tenant-gränsen
// och skickar en nedladdning. BOM (﻿) så svensk Excel läser åäö rätt.
function csvDownload(filename: string, build: (client: PoolClient, companyId: string) => Promise<string>) {
  return page(async (req, res) => {
    const userId = getUserId(req);
    const companyId = parseCompanyId(req.params.companyId);
    const csv = await withTenantTransaction(userId, companyId, async (client) => {
      await loadCompany(client, companyId); // verifierar existens + medlemskap
      return build(client, companyId);
    });
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.type('text/csv; charset=utf-8').send('﻿' + csv);
  });
}

viewRouter.get('/c/:companyId/reports/export/income.csv', csvDownload('resultatrakning.csv', async (client, companyId) => {
  const p = await reportingPeriod(client, companyId);
  const is = await incomeStatement(client, companyId, p.from, p.to);
  const rows: (string | number)[][] = [['Resultaträkning', `${p.from} – ${p.to}`], ['Typ', 'Konto', 'Namn', 'Belopp (kr)']];
  for (const r of is.revenue) rows.push(['Intäkt', r.account_number, r.name, csvKronor(r.balance_ore)]);
  for (const r of is.expense) rows.push(['Kostnad', r.account_number, r.name, csvKronor(r.balance_ore)]);
  rows.push([], ['Summa intäkter', '', '', csvKronor(is.total_revenue_ore)], ['Summa kostnader', '', '', csvKronor(is.total_expense_ore)], ['Resultat', '', '', csvKronor(is.result_ore)]);
  return toCsv(rows);
}));

viewRouter.get('/c/:companyId/reports/export/balance.csv', csvDownload('balansrakning.csv', async (client, companyId) => {
  const p = await reportingPeriod(client, companyId);
  const bs = await balanceSheet(client, companyId, p.to);
  const rows: (string | number)[][] = [['Balansräkning', `per ${bs.as_of}`], ['Typ', 'Konto', 'Namn', 'Belopp (kr)']];
  for (const r of bs.assets) rows.push(['Tillgång', r.account_number, r.name, csvKronor(r.balance_ore)]);
  for (const r of bs.liabilities) rows.push(['Skuld', r.account_number, r.name, csvKronor(r.balance_ore)]);
  for (const r of bs.equity) rows.push(['Eget kapital', r.account_number, r.name, csvKronor(r.balance_ore)]);
  rows.push([], ['Summa tillgångar', '', '', csvKronor(bs.total_assets_ore)], ['Summa skulder + EK + resultat', '', '', csvKronor(bs.total_liabilities_ore + bs.total_equity_ore + bs.result_ore)]);
  return toCsv(rows);
}));

viewRouter.get('/c/:companyId/reports/export/vat.csv', csvDownload('momsrapport.csv', async (client, companyId) => {
  const p = await reportingPeriod(client, companyId);
  const vat = await vatReport(client, companyId, p.from, p.to);
  return toCsv([
    ['Momsrapport', `${p.from} – ${p.to}`], ['Post', 'Belopp (kr)'],
    ['Utgående moms', csvKronor(vat.output_vat_ore)],
    ['Ingående moms', csvKronor(vat.input_vat_ore)],
    ['Att betala', csvKronor(vat.net_to_pay_ore)],
  ]);
}));

viewRouter.get('/c/:companyId/reports/export/ledger.csv', csvDownload('huvudbok.csv', async (client, companyId) => {
  const vouchers = await generalLedger(client, companyId, { limit: null }); // hela huvudboken — ingen tyst trunkering
  const rows: (string | number)[][] = [['Verifikat', 'Datum', 'Beskrivning', 'Konto', 'Radtext', 'Debet (kr)', 'Kredit (kr)']];
  for (const v of vouchers) {
    for (const l of v.lines) {
      rows.push([`${v.series}${v.number}`, v.voucher_date, v.description, l.account_number, l.description ?? '',
        l.debit_ore ? csvKronor(l.debit_ore) : '', l.credit_ore ? csvKronor(l.credit_ore) : '']);
    }
  }
  return toCsv(rows);
}));

viewRouter.get('/c/:companyId/receivables/export.csv', csvDownload('kundreskontra.csv', async (client, companyId) => {
  const aging = await accountsReceivableAging(client, companyId);
  const rows: (string | number)[][] = [['Kundreskontra', `per ${aging.as_of}`],
    ['Kund', 'Ej förfallet', '1-30 d', '31-60 d', '61-90 d', '>90 d', 'Totalt (kr)']];
  for (const r of aging.rows) rows.push([r.customer_name, csvKronor(r.not_due_ore), csvKronor(r.d1_30_ore), csvKronor(r.d31_60_ore), csvKronor(r.d61_90_ore), csvKronor(r.d90_plus_ore), csvKronor(r.total_ore)]);
  const t = aging.totals;
  rows.push(['Summa', csvKronor(t.not_due_ore), csvKronor(t.d1_30_ore), csvKronor(t.d31_60_ore), csvKronor(t.d61_90_ore), csvKronor(t.d90_plus_ore), csvKronor(t.total_ore)]);
  return toCsv(rows);
}));

viewRouter.get('/c/:companyId/payables/export.csv', csvDownload('leverantorsreskontra.csv', async (client, companyId) => {
  const aging = await accountsPayableAging(client, companyId);
  const rows: (string | number)[][] = [['Leverantörsreskontra', `per ${aging.as_of}`],
    ['Leverantör', 'Ej förfallet', '1-30 d', '31-60 d', '61-90 d', '>90 d', 'Totalt (kr)']];
  for (const r of aging.rows) rows.push([r.supplier_name, csvKronor(r.not_due_ore), csvKronor(r.d1_30_ore), csvKronor(r.d31_60_ore), csvKronor(r.d61_90_ore), csvKronor(r.d90_plus_ore), csvKronor(r.total_ore)]);
  const t = aging.totals;
  rows.push(['Summa', csvKronor(t.not_due_ore), csvKronor(t.d1_30_ore), csvKronor(t.d31_60_ore), csvKronor(t.d61_90_ore), csvKronor(t.d90_plus_ore), csvKronor(t.total_ore)]);
  return toCsv(rows);
}));

// Register
function registerCell(key: string, value: unknown): Raw {
  if (key.endsWith('_ore')) return html`<span class="num">${amount(value as number)}</span>`;
  if (value === true) return chip('Aktiv', 'ok', '✓');
  if (value === false) return chip('Inaktiv', 'muted', '○');
  if (key.endsWith('_number') || key === 'org_number' || key === 'bankgiro' || key === 'vat_rate') {
    return html`<span class="code">${(value as string) ?? ''}</span>`;
  }
  return html`${(value as string) ?? ''}`;
}
function registerPage(active: string, title: string, lede: string, load: (c: PoolClient, id: string) => Promise<Record<string, unknown>[]>, cols: [string, string][], detailKind?: EntityKind, createForm?: (companyId: string) => Raw) {
  return pageFor(active, title, async (client, companyId, req) => {
    const rows = await load(client, companyId);
    const cell = (key: string, r: Record<string, unknown>): Raw =>
      // Artikelregistret har ingen egen sida (detailKind saknas) — då är namnet
      // text. Kund och leverantör har det, och går alltid genom entityLink.
      key === 'name' && detailKind
        ? entityLink(companyId, detailKind, r.id as string | null, r[key])
        : registerCell(key, r[key]);
    return html`<div class="page-head"><div>${eyebrow('Register')}<h1>${title}</h1>
        <p class="lede">${lede}</p></div></div>
      ${felNotis(req)}
      ${
        rows.length === 0
          ? html`<div class="empty"><div class="big">Inga poster ännu</div>Här samlas dina ${title.toLowerCase()}.</div>`
          : html`<div class="table-wrap"><table><thead><tr>${cols.map(([key, label]) => html`<th class="${key.endsWith('_ore') ? 'num' : ''}">${label}</th>`)}</tr></thead><tbody>
              ${rows.map((r) => html`<tr>${cols.map(([key]) => html`<td class="${key.endsWith('_ore') ? 'num' : ''}">${cell(key, r)}</td>`)}</tr>`)}
              </tbody></table></div>`
      }
      ${createForm ? createForm(companyId) : ''}`;
  });
}

/**
 * Bakåtreferenserna på en partsida (KRAV-3).
 *
 * Kundkortet visste tidigare vem kunden VAR men ingenting om vad vi gjort med
 * henne: fakturorna låg i fakturalistan, det obetalda i reskontran, tiden i
 * projekten och löftena i åtagandena — fyra sidor man måste veta om och söka
 * sig till. Sidan var en isolerad händelse. Här hämtas de tillbaka dit frågan
 * ställs, och varje rad är en väg vidare i stället för en uppgift att läsa.
 *
 * Alla frågor är parametriserade och filtrerar på company_id inom den öppna
 * tenant-transaktionen (RLS) — en bakåtreferens kan aldrig visa en post ur ett
 * annat bolag.
 */
interface PartyInvoiceRow {
  id: string; label: string; invoice_date: string; due_date: string | null;
  status: string; total_ore: number; voucher_id: string | null;
}
interface PartyOpenRow {
  id: string; label: string; due_date: string | null;
  outstanding_ore: number; voucher_id: string | null;
}

/** Fakturahistoriken är kapad — reskontran är det ALDRIG. Se partyBackrefs. */
const BACKREF_INVOICE_LIMIT = 100;

/** Tidposterna kapas som fakturorna. Summan i projektpanelen räknas i SQL över
 *  alla poster, så kapningen döljer aldrig tid — bara rader. */
const BACKREF_TIME_LIMIT = 100;

/** Ett projekt på ett kundkort, med tiden som hänger på det. */
interface PartyProjectRow {
  id: string; number: number; name: string; status: string;
  total_minutes: number; billable_minutes: number; uninvoiced_minutes: number;
}

/** En tidpost på ett kundkort. Projektet är vägen vidare; någon faktura att
 *  peka på finns inte i data — se fakturalankSaknas. */
interface PartyTimeRow {
  id: string; work_date: string; minutes: number; description: string;
  billable: boolean; invoiced: boolean;
  project_id: string; project_number: number; project_name: string;
  performed_by: string | null;
}

/**
 * Max ~15 ord synliga per rad — NN/g:s 28-procentsregel via djupanalysen §5.
 *
 * Mätt 2026-08-24: 4 av 63 kvittobeskrivningar ligger över, längst 150 tecken.
 * `.table-wrap` wrappar inte utan scrollar (`overflow-x: auto`, tabellen
 * `min-width: 480px`), så en lång beskrivning trycker BELOPPET och STATUS
 * utanför skärmen på en telefon. Det man kom för hamnar bakom en sidledsscroll.
 *
 * Gäller SKANNINGSLISTOR — listor där raden finns för att man ska hitta rätt
 * rad. Aldrig i ett dokument: verifikatrader, fakturarader och fakturabilagan
 * behåller sin text oavkortad, för där ÄR texten uppgiften. Aldrig heller där
 * texten är radens hela poäng (likviditetsprognosens "Skäl"-kolumn).
 *
 * Kapningen är SYNLIG (ellips) — tyst kapning är samma fel som överallt annars.
 * Ingen tooltip: en telefon har ingen hover, så `title` hade dolt texten helt
 * för halva användningen. Hela texten står på radens egen sida.
 */
function kapaOrd(text: string, ord = 15): string {
  const delar = (text ?? '').trim().split(/\s+/);
  if (delar.length <= ord) return text ?? '';
  return delar.slice(0, ord).join(' ') + '…';
}

/** Story 4.4, FR-12: läst underlag ur registret, ingen faktura, inga belopp eller formulär. */
function faktureringsunderlagsblock(u: Faktureringsunderlag, idag: string): Raw {
  return html`<section aria-labelledby="faktureringsunderlag" data-faktureringsunderlag style="margin-top:18px">
    <h2 id="faktureringsunderlag">${FAKTURA_TEXT.rubrik}</h2>
    <p class="muted" style="font-size:13px">${u.regel} ${u.ingen_faktura}</p>
    ${u.avtal.map((a) => html`
      ${u.avtal.length > 1 ? html`<p style="margin:10px 0 4px;font-weight:550">${a.namn}</p>` : ''}
      ${!a.underlag.varde || a.underlag.varde.length === 0
        ? html`<p class="tomt" style="padding:.6rem .8rem">${FAKTURA_TEXT.inga}</p>`
        : html`<div class="table-wrap" tabindex="0" role="region" aria-label="${FAKTURA_TEXT.rubrik}"><table>
            <thead><tr><th scope="col">Id</th><th scope="col">Namn</th><th scope="col">Acceptanskriterium</th>
              <th scope="col">Revision</th><th scope="col">Överlämnad</th><th scope="col">Godkännande</th><th scope="col">Källa</th></tr></thead>
            <tbody>${a.underlag.varde.map((r) => html`<tr><td class="code">${r.kod}</td>
              <td>${r.namn.text}</td><td>${r.acceptanskriterium.text}</td><td>${r.revision.text}</td>
              <td>${r.overlamnad.text}</td><td>${r.godkannande.dag === null
                ? chip(FAKTURA_TEXT.godkannande_saknas, 'warn') : r.godkannande.text}</td><td>${FAKTURA_TEXT.kalla}</td></tr>`)}</tbody>
          </table></div>`}
      ${a.underlag.last_nar === null ? '' : farskhetsrad([
        direktFarskhet({ kalla: a.underlag.kalla, last_nar: a.underlag.last_nar }, idag),
      ])}`)}
  </section>`;
}

/**
 * Kedjan slutar vid tidposten, och vyn ska SÄGA det i stället för att antyda
 * något annat med en tom kolumn.
 *
 * Mätt 2026-08-25 mot databasen: invoices bär customer_id (NOT NULL) och har
 * ingen project_id. invoice_lines har varken project_id eller time_entry_id.
 * invoice_appendix_rows bär invoice_id men ingen hänvisning tillbaka till den
 * tidpost raden kopierades ur. appendixFromTimeEntries sätter
 * time_entries.invoiced = true utan att spara VILKEN faktura det blev.
 *
 * Alltså: kund → projekt → tidpost går att visa, tidpost → faktura gör det
 * inte. Att härleda den ändå — på kund och datum, eller ur revisionsspåret —
 * hade gett en länk som stämmer nästan alltid och tiger när den har fel.
 */
function fakturalankSaknas(): Raw {
  return html`<p class="muted" style="padding:10px 12px;font-size:12.5px">
    Fakturerad betyder att timmarna har tagits med på en fakturas tidsbilaga.
    <strong>Vilken</strong> faktura står inte i databasen: en faktura bär kund, aldrig
    projekt, och bilagans rader är kopior utan väg tillbaka till tidposten.
    Kopplingen tidpost → faktura visas därför inte här — den skulle behöva gissas fram.</p>`;
}

/** En kvittorad pa ett leverantorskort. Kvittot har ingen egen sida; numret
 *  gar till verifikatet nar det ar bokfort. */
type PartyReceiptRow = {
  id: string;
  receipt_number: number;
  receipt_date: string;
  description: string;
  total_ore: number;
  status: string;
  voucher_id: string | null;
};

async function partyBackrefs(
  client: PoolClient, companyId: string, partyType: PartyType, partyId: string,
): Promise<Raw> {
  const isCustomer = partyType === 'customer';

  // Fakturahistoriken kapas till de senaste 100 — en lista är en lista. Hämtar
  // en rad extra, för det är skillnaden mellan "kunden har 100 fakturor" och
  // "vi visar de 100 senaste", och bara det senare får skrivas ut som sådant.
  const inv = isCustomer
    ? await client.query<PartyInvoiceRow>(
        `SELECT i.id,
                COALESCE(i.effective_invoice_number, i.invoice_number)::text AS label,
                i.invoice_date::text, i.due_date::text, i.status, i.total_ore,
                i.voucher_id
         FROM invoices i
         WHERE i.company_id = $1 AND i.customer_id = $2
         ORDER BY i.invoice_date DESC, i.invoice_number DESC
         LIMIT $3`,
        [companyId, partyId, BACKREF_INVOICE_LIMIT + 1],
      )
    : await client.query<PartyInvoiceRow>(
        `SELECT si.id, si.number::text AS label,
                si.invoice_date::text, si.due_date::text, si.status, si.total_ore,
                si.voucher_id
         FROM supplier_invoices si
         WHERE si.company_id = $1 AND si.supplier_id = $2
         ORDER BY si.invoice_date DESC, si.number DESC
         LIMIT $3`,
        [companyId, partyId, BACKREF_INVOICE_LIMIT + 1],
      );
  const kapad = inv.rows.length > BACKREF_INVOICE_LIMIT;
  const invoices = inv.rows.slice(0, BACKREF_INVOICE_LIMIT)
    .map((r) => ({ ...r, total_ore: Number(r.total_ore) }));

  // Öppna poster får INTE härledas ur listan ovan. En obetald faktura som är
  // äldre än de 100 senaste hade då försvunnit tyst ur reskontran, och tomheten
  // hade lästs som "inget utestående" — det farligaste svaret en reskontra kan
  // ge. Egen fråga, utan LIMIT (öppna poster är naturligt få), med EXAKT samma
  // villkor och beloppsformel som accountsReceivableAging/accountsPayableAging:
  // bokförd, ej annullerad, kvar att betala. Vid ROT/RUT är kundens skuld
  // total − skattereduktion — resten är fordran på Skatteverket, inte på kunden.
  const op = isCustomer
    ? await client.query<PartyOpenRow>(
        `SELECT i.id,
                COALESCE(i.effective_invoice_number, i.invoice_number)::text AS label,
                i.due_date::text,
                (i.total_ore - i.housework_reduction_ore - i.paid_amount_ore) AS outstanding_ore,
                i.voucher_id
         FROM invoices i
         WHERE i.company_id = $1 AND i.customer_id = $2
           AND i.voucher_id IS NOT NULL AND i.status <> 'cancelled'
           AND (i.total_ore - i.housework_reduction_ore) > i.paid_amount_ore
         ORDER BY i.invoice_date DESC, i.invoice_number DESC`,
        [companyId, partyId],
      )
    : await client.query<PartyOpenRow>(
        `SELECT si.id, si.number::text AS label, si.due_date::text,
                (si.total_ore - si.paid_amount_ore) AS outstanding_ore,
                si.voucher_id
         FROM supplier_invoices si
         WHERE si.company_id = $1 AND si.supplier_id = $2
           AND si.voucher_id IS NOT NULL AND si.status <> 'cancelled'
           AND si.total_ore > si.paid_amount_ore
         ORDER BY si.invoice_date DESC, si.number DESC`,
        [companyId, partyId],
      );
  const open = op.rows.map((r) => ({ ...r, outstanding_ore: Number(r.outstanding_ore) }));

  // Åtaganden bor i relationen, och relationen kopplas till KUNDREGISTRET
  // (crm.organizations.customer_id). En leverantör har ingen sådan koppling —
  // sektionen står kvar och säger det, i stället för att tyst utebli.
  const comm = isCustomer
    ? (await client.query<{ id: string; direction: string; body: string; due_date: string | null; organization_id: string; organization_name: string }>(
        `SELECT c.id, c.direction, c.body, c.due_date::text, o.id AS organization_id, o.name AS organization_name
         FROM crm.commitments c
         JOIN crm.organizations o ON o.id = c.organization_id AND o.company_id = c.company_id
         WHERE c.company_id = $1 AND o.customer_id = $2 AND c.status = 'open'
         ORDER BY c.due_date NULLS LAST, c.occurred_at DESC`,
        [companyId, partyId],
      )).rows
    : [];

  // Tiden hänger på projektet och projektet på kunden — det är hela kedjan som
  // FINNS i databasen. Summorna räknas i SQL över ALLA poster, aldrig över den
  // kapade listan nedan: ett projekt med 400 timmar ska visa 400 även när
  // tidpostlistan slutar vid 100 rader.
  const projects = isCustomer
    ? (await client.query<PartyProjectRow>(
        `SELECT p.id, p.number, p.name, p.status,
                COALESCE(SUM(t.minutes), 0)::int AS total_minutes,
                COALESCE(SUM(t.minutes) FILTER (WHERE t.billable), 0)::int AS billable_minutes,
                COALESCE(SUM(t.minutes) FILTER (WHERE t.billable AND NOT t.invoiced), 0)::int AS uninvoiced_minutes
         FROM projects p
         LEFT JOIN time_entries t ON t.project_id = p.id AND t.company_id = p.company_id
         WHERE p.company_id = $1 AND p.customer_id = $2
         GROUP BY p.id, p.number, p.name, p.status
         ORDER BY p.status ASC, p.number DESC`,
        [companyId, partyId],
      )).rows
    : [];
  const projektMinuter = projects.reduce((s, p) => s + p.total_minutes, 0);

  // Tidposterna själva, tvärs kundens alla projekt. Kopplingen är hård hela
  // vägen — time_entries.project_id är NOT NULL och projects.customer_id bär
  // kunden — så ingenting härleds på namn eller datum. Samma kapningsdisciplin
  // som fakturorna: en rad extra hämtas, så att "senaste N" bara skrivs ut när
  // listan faktiskt ÄR kapad.
  const tid = isCustomer
    ? await client.query<PartyTimeRow>(
        `SELECT t.id, t.work_date::text, t.minutes, t.description, t.billable, t.invoiced,
                p.id AS project_id, p.number AS project_number, p.name AS project_name,
                a.name AS performed_by
         FROM time_entries t
         JOIN projects p ON p.id = t.project_id AND p.company_id = t.company_id
         LEFT JOIN work_actors a ON a.id = t.performed_by_actor_id AND a.company_id = t.company_id
         WHERE t.company_id = $1 AND p.customer_id = $2
         ORDER BY t.work_date DESC, t.created_at DESC
         LIMIT $3`,
        [companyId, partyId, BACKREF_TIME_LIMIT + 1],
      )
    : { rows: [] as PartyTimeRow[] };
  const tidKapad = tid.rows.length > BACKREF_TIME_LIMIT;
  const tidposter = tid.rows.slice(0, BACKREF_TIME_LIMIT);

  // Kvitton hör till LEVERANTÖREN. `receipts.supplier_id` har funnits sedan
  // migration 0010 och är ifylld på varenda rad — men ingen vy har frågat
  // efter den. För det här bolaget är kvittot inte ett undantag utan
  // leverantörsdokumentet: molntjänster, telefoni, resor, representation.
  //
  // Utan panelen säger ett leverantörskort "Inga leverantörsfakturor … ännu"
  // och inget mer, vilket i praktiken läses som "vi har inget med dem att
  // göra". Det är inte tomt — det är fel.
  //
  // Samma kapningsdisciplin som fakturorna: en rad extra hämtas, så att
  // "senaste N" bara skrivs ut när listan faktiskt är kapad.
  const rec = isCustomer
    ? { rows: [] as PartyReceiptRow[] }
    : await client.query<PartyReceiptRow>(
        `SELECT r.id, r.receipt_number, r.receipt_date::text, r.description,
                r.total_ore, r.status, r.voucher_id
         FROM receipts r
         WHERE r.company_id = $1 AND r.supplier_id = $2
         ORDER BY r.receipt_date DESC, r.receipt_number DESC
         LIMIT $3`,
        [companyId, partyId, BACKREF_INVOICE_LIMIT + 1],
      );
  const recKapad = rec.rows.length > BACKREF_INVOICE_LIMIT;
  const receipts = rec.rows.slice(0, BACKREF_INVOICE_LIMIT)
    .map((r) => ({ ...r, total_ore: Number(r.total_ore) }));
  // Summan räknas på det som VISAS, och sägs ut som sådan när listan är kapad.
  // Ett totalbelopp som tyst gäller ett urval är ett tal som ljuger.
  const recSumma = receipts.reduce((s, r) => s + r.total_ore, 0);

  // Tomt är ett svar, inte ett fel: den kompakta .empty-rutan (samma som
  // EU-momsen och ROT/RUT-noten använder) säger VARFÖR listan är tom.
  const tomt = (text: string): Raw =>
    html`<div class="empty" style="text-align:left;padding:12px 14px;margin:6px 8px">${text}</div>`;
  const panel = (title: string, meta: Raw | string, body: Raw): Raw =>
    html`<div class="panel" style="margin-top:14px">
      <div class="panel__head"><h2>${title}</h2>${meta}</div>
      <div class="panel__body">${body}</div></div>`;
  const meta = (text: string): Raw => html`<span class="muted" style="font-size:12.5px">${text}</span>`;
  const antal = (n: number): Raw => meta(`${String(n)} st`);
  // Kundfakturan har en egen sida; leverantörsfakturan har det inte — då går
  // numret till verifikatet i huvudboken när den är bokförd.
  const invRef = (r: { id: string; label: string; voucher_id: string | null }): Raw =>
    isCustomer
      ? html`<a href="/app/c/${companyId}/invoices/${r.id}">${r.label}</a>`
      : r.voucher_id
        ? html`<a href="/app/c/${companyId}/ledger#v-${r.voucher_id}">${r.label}</a>`
        : html`${r.label}`;
  // Kvittot har ingen egen sida. Bokfört går numret till verifikatet, precis
  // som leverantörsfakturan; obokfört står det som text. Att länsa en trasig
  // länk vore sämre än ingen länk alls.
  const recRef = (r: PartyReceiptRow): Raw =>
    r.voucher_id
      ? html`<a href="/app/c/${companyId}/ledger#v-${r.voucher_id}">#${String(r.receipt_number)}</a>`
      : html`#${String(r.receipt_number)}`;

  return html`
    ${panel(
      isCustomer ? 'Fakturor' : 'Leverantörsfakturor',
      // "100 st" läses som en total. Står det inte hela sanningen ska det stå
      // vad det faktiskt är — och bara då.
      kapad ? meta(`senaste ${String(BACKREF_INVOICE_LIMIT)}`) : antal(invoices.length),
      invoices.length === 0
        ? tomt(isCustomer
            ? 'Inga fakturor till den här kunden ännu.'
            : 'Inga leverantörsfakturor från den här leverantören ännu.')
        : html`<div class="table-wrap" style="border:0;box-shadow:none"><table>
            <thead><tr><th>Nr</th><th>Datum</th><th class="num">Totalt</th><th>Status</th></tr></thead><tbody>
            ${invoices.map((r) => html`<tr>
              <td class="code">${invRef(r)}</td>
              <td class="code">${r.invoice_date}</td>
              <td class="num">${amount(r.total_ore)}</td>
              <td>${statusChip(r.status)}</td></tr>`)}
            </tbody></table></div>`,
    )}
    ${panel(
      isCustomer ? 'Öppna poster (kundreskontra)' : 'Öppna poster (leverantörsreskontra)',
      html`<a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/${isCustomer ? 'receivables' : 'payables'}">Hela reskontran →</a>`,
      open.length === 0
        ? tomt('Inget utestående — alla bokförda fakturor är betalda.')
        : html`<div class="table-wrap" style="border:0;box-shadow:none"><table>
            <thead><tr><th>Nr</th><th>Förfaller</th><th class="num">Kvar att betala</th></tr></thead><tbody>
            ${open.map((r) => html`<tr>
              <td class="code">${invRef(r)}</td>
              <td class="code">${r.due_date ?? '—'}</td>
              <td class="num">${amount(r.outstanding_ore)}</td></tr>`)}
            </tbody></table></div>`,
    )}
    ${isCustomer
      ? ''
      : panel(
          'Kvitton',
          // Frågan man har på ett leverantörskort är inte "hur många kvitton"
          // utan "vad kostar de här oss". Den besvaras här, där den ställs.
          receipts.length === 0
            ? antal(0)
            : html`${meta(recKapad
                ? `senaste ${String(BACKREF_INVOICE_LIMIT)} · ${money(recSumma)} kr av dessa`
                : `${String(receipts.length)} st · ${money(recSumma)} kr totalt`)}
              <a class="btn btn--ghost btn--sm" style="margin-left:10px" href="/app/c/${companyId}/receipts">Alla kvitton →</a>`,
          receipts.length === 0
            ? tomt('Inga kvitton från den här leverantören ännu. Kvitton bokförs som utlägg eller direktköp och kopplas till leverantören när de registreras.')
            : html`<div class="table-wrap" style="border:0;box-shadow:none"><table>
                <thead><tr><th>Nr</th><th>Datum</th><th>Vad</th><th class="num">Totalt</th><th>Status</th></tr></thead><tbody>
                ${receipts.map((r) => html`<tr>
                  <td class="code">${recRef(r)}</td>
                  <td class="code">${r.receipt_date}</td>
                  <td>${kapaOrd(r.description)}</td>
                  <td class="num">${amount(r.total_ore)}</td>
                  <td>${statusChip(r.status)}</td></tr>`)}
                </tbody></table></div>`,
        )}
    ${panel(
      'Åtaganden',
      antal(comm.length),
      comm.length === 0
        ? tomt(isCustomer
            ? CAPTURE_TEXTS.customerCardEmpty
            : 'Löften hör till relationsregistret, och en relation kopplas till kundregistret — inte till leverantörsregistret. Därför kan det aldrig stå något här.')
        : html`<div class="table-wrap" style="border:0;box-shadow:none"><table>
            <thead><tr><th>Riktning</th><th>Vad</th><th>Senast</th><th>Relation</th></tr></thead><tbody>
            ${comm.map((c) => html`<tr>
              <td>${c.direction === 'we_owe' ? chip('Vi lovade', 'warn') : chip('De lovade', 'info')}</td>
              <td>${c.body}</td>
              <td class="code">${c.due_date ?? '—'}</td>
              <td>${entityLink(companyId, 'relation', c.organization_id, c.organization_name)}</td></tr>`)}
            </tbody></table></div>`,
    )}
    ${isCustomer
      ? panel(
          'Projekt',
          projects.length === 0
            ? antal(0)
            : html`${meta(`${String(projects.length)} st · ${hhmm(projektMinuter)} totalt`)}
              <a class="btn btn--ghost btn--sm" style="margin-left:10px" href="/app/c/${companyId}/projects">Alla projekt →</a>`,
          projects.length === 0
            ? tomt('Inga projekt för den här kunden ännu.')
            : html`<div class="table-wrap" style="border:0;box-shadow:none"><table>
                <thead><tr><th>Nr</th><th>Projekt</th><th>Status</th><th class="num">Tid</th><th class="num">Fakturerbar</th><th class="num">Ofakturerad</th></tr></thead><tbody>
                ${projects.map((p) => html`<tr>
                  <td class="code">${String(p.number)}</td>
                  <td>${entityLink(companyId, 'project', p.id, p.name)}</td>
                  <td>${p.status === 'active' ? chip('Aktivt', 'ok') : chip('Stängt', 'muted')}</td>
                  <td class="num">${hhmm(p.total_minutes)}</td>
                  <td class="num">${hhmm(p.billable_minutes)}</td>
                  <td class="num">${hhmm(p.uninvoiced_minutes)}</td></tr>`)}
                </tbody></table></div>`,
        )
      : ''}
    ${isCustomer
      ? panel(
          'Tidposter',
          tidposter.length === 0
            ? antal(0)
            : meta(tidKapad
                ? `senaste ${String(BACKREF_TIME_LIMIT)} raderna · ${hhmm(projektMinuter)} totalt`
                : `${String(tidposter.length)} st · ${hhmm(projektMinuter)} totalt`),
          tidposter.length === 0
            ? tomt(projects.length === 0
                ? 'Inga tidposter. En tidpost hör alltid till ett projekt, och den här kunden har inga projekt ännu.'
                : 'Inga tidposter på kundens projekt ännu.')
            : html`<div class="table-wrap" style="border:0;box-shadow:none"><table>
                <thead><tr><th>Datum</th><th>Projekt</th><th>Vad</th><th>Utförd av</th><th class="num">Tid</th><th>Fakturerad</th></tr></thead><tbody>
                ${tidposter.map((t) => html`<tr>
                  <td class="code">${t.work_date}</td>
                  <td>${entityLink(companyId, 'project', t.project_id, t.project_name)}</td>
                  <td>${kapaOrd(String(t.description ?? ''))}</td>
                  <td>${t.performed_by ?? '—'}</td>
                  <td class="num">${hhmm(t.minutes)}</td>
                  <td>${t.invoiced ? chip('Ja', 'info') : t.billable ? chip('Nej', 'warn') : chip('Ej fakturerbar', 'muted')}</td></tr>`)}
                </tbody></table></div>${fakturalankSaknas()}`,
        )
      : ''}`;
}

// Detaljvy för en part (kund/leverantör) med taggar, kontaktpersoner och anteckningar.
function partyDetailPage(active: string, partyType: PartyType, load: (c: PoolClient, id: string, partyId: string) => Promise<Record<string, unknown>>) {
  return page(async (req, res) => {
    const userId = getUserId(req);
    const companyId = parseCompanyId(req.params.companyId);
    const partyId = parseApprovalId(req.params.partyId); // UUID-validering (kastar 404 vid ogiltigt)
    const { name, body } = await withTenantTransaction(userId, companyId, async (client) => {
      const company = await loadCompany(client, companyId);
      const party = await load(client, companyId, partyId);
      const crm = await getPartyCrm(client, companyId, partyType, partyId);
      // Personerna som kommit in via API-kontraktet bor i relationen, inte i
      // kundregistret. De ska synas HÄR, där man naturligt letar efter dem.
      const rel = partyType === 'customer' ? await customerRelationSummary(client, companyId, partyId) : null;
      // Steg 3 (A): en kund som raderats enligt GDPR erbjuds inte Aktivera.
      const raderad = partyType === 'customer' && await arGdprRaderad(client, companyId, 'customer', partyId);
      const backrefs = await partyBackrefs(client, companyId, partyType, partyId);
      const backLabel = partyType === 'customer' ? 'Kunder' : 'Leverantörer';
      // Affären först, kartoteket sedan. Den som öppnar ett kundkort frågar i
      // regel "vad har vi gjort, och vad är utestående" — taggar och
      // kontaktuppgifter är svaret på en annan, ovanligare fråga.
      const b = html`<div class="page-head"><div>${eyebrow(backLabel)}<h1>${party.name as string}</h1>
          <p class="lede">${(party.org_number as string) ? html`Org.nr ${party.org_number as string} · ` : ''}<a href="/app/c/${companyId}/${active}">← ${backLabel}</a></p></div>
          ${partyType === 'customer' ? kundAktivForm(companyId, partyId, party.is_active === true, raderad) : ''}</div>
        ${felNotis(req)}
        ${backrefs}
        <div class="panel" style="margin-top:14px"><div class="panel__head"><h2>Taggar</h2></div><div class="panel__body" style="padding:14px 16px">
          ${crm.tags.length ? crm.tags.map((t) => html`${chip(t, 'info')} `) : html`<span class="muted">Inga taggar.</span>`}</div></div>
        <div class="panel" style="margin-top:14px"><div class="panel__head"><h2>Kontaktpersoner</h2><span class="muted" style="font-size:12.5px">${String(crm.contacts.length + (rel?.people.length ?? 0))} st</span></div>
          <div class="panel__body" style="padding:6px 4px">${
            crm.contacts.length === 0 && !(rel?.people.length)
              ? html`<p class="muted" style="padding:10px 12px">Inga kontaktpersoner.</p>`
              : html`<div class="table-wrap" style="border:0;box-shadow:none"><table><thead><tr><th>Namn</th><th>Roll</th><th>E-post</th><th>Telefon</th><th></th></tr></thead><tbody>
                ${crm.contacts.map((c) => html`<tr><td>${c.name}</td><td>${c.role ?? ''}</td><td>${c.email ?? ''}</td><td>${c.phone ?? ''}</td><td>${c.is_primary ? chip('Primär', 'ok', '★') : ''}</td></tr>`)}
                ${/* Personerna från relationen hålls ÅTSKILDA från registret ovan:
                      de har olika ursprung och olika gallring (relationsdata får
                      raderas, kundregistret styrs av bokföringslagen). Att slå
                      ihop dem hade dolt var en uppgift kommer ifrån. */ ''}
                ${(rel?.people ?? []).map((p) => html`<tr>
                  <td>${p.name as string}</td><td>${(p.role_title as string) ?? ''}</td>
                  <td>${(p.email as string) ?? ''}</td><td>${(p.phone as string) ?? ''}</td>
                  <td>${chip('Från relationen', 'info')}</td></tr>`)}
                </tbody></table></div>`
          }${
            rel
              ? html`<p class="muted" style="padding:10px 12px;font-size:12.5px">
                  ${rel.people.length > 0 ? 'Personer märkta “Från relationen” kommer ur mail, möten och ärenden via API-kontraktet — de fylls i utan att någon matar in dem. ' : ''}
                  ${rel.last_contact_at ? html`Senaste kontakt ${dayOf(rel.last_contact_at)}. ` : ''}
                  ${rel.open_commitments > 0 ? html`${String(rel.open_commitments)} öppet åtagande. ` : ''}
                  <a href="/app/c/${companyId}/relations/${rel.organization_id}">Öppna relationen →</a></p>`
              : ''
          }</div></div>
        <div class="panel" style="margin-top:14px"><div class="panel__head"><h2>Rätta uppgifter</h2>
            <span class="muted" style="font-size:12.5px">ändras direkt · loggas i revisionsspåret</span></div>
          <div class="panel__body" style="padding:14px 16px">
            <form method="post" action="/app/c/${companyId}/${active}/${partyId}/update" style="display:flex;flex-direction:column;gap:12px;max-width:620px">
              <label class="field" style="margin:0"><span>Namn</span>
                <input type="text" name="name" value="${(party.name as string) ?? ''}"></label>
              <div style="display:flex;gap:12px;flex-wrap:wrap">
                <label class="field" style="margin:0;flex:1;min-width:160px"><span>Org.nr</span>
                  <input type="text" name="org_number" value="${(party.org_number as string) ?? ''}"></label>
                <label class="field" style="margin:0;flex:1;min-width:160px"><span>E-post</span>
                  <input type="text" name="email" value="${(party.email as string) ?? ''}"></label>
                <label class="field" style="margin:0;flex:1;min-width:160px"><span>Telefon</span>
                  <input type="text" name="phone" value="${(party.phone as string) ?? ''}"></label>
              </div>
              ${partyType === 'customer'
                ? html`<div style="display:flex;gap:12px;flex-wrap:wrap">
                    <label class="field" style="margin:0;flex:2;min-width:200px"><span>Adress</span>
                      <input type="text" name="address" value="${(party.address as string) ?? ''}"></label>
                    <label class="field" style="margin:0;flex:1;min-width:110px"><span>Postnr</span>
                      <input type="text" name="postal_code" value="${(party.postal_code as string) ?? ''}"></label>
                    <label class="field" style="margin:0;flex:1;min-width:140px"><span>Ort</span>
                      <input type="text" name="city" value="${(party.city as string) ?? ''}"></label>
                  </div>`
                : ''}
              <p class="muted" style="margin:0;font-size:12.5px">Ett tomt fält lämnas oförändrat — det raderar ingenting.</p>
              <div><button type="submit" class="btn">Spara</button></div>
            </form>
          </div></div>
        ${partyType === 'supplier'
          ? html`<div class="panel" style="margin-top:14px;border-color:var(--warn,#b8860b)">
              <div class="panel__head"><h2>Betalningsmottagare</h2>
                <span class="muted" style="font-size:12.5px">kräver godkännande</span></div>
              <div class="panel__body" style="padding:14px 16px">
                <p class="lede" style="margin-top:0">Bankgiro och plusgiro styr <strong>vart pengarna går</strong>. En ändrad
                  betalningsmottagare är vektorn i leverantörsbedrägeri, och den upptäcks annars först när fakturan
                  är betald till fel konto. Därför verkställs den inte direkt — den läggs i
                  <a href="/app/c/${companyId}/approvals">Att göra</a> och kräver ditt godkännande i ett andra steg.</p>
                <form method="post" action="/app/c/${companyId}/suppliers/${partyId}/payment" style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin:0">
                  <label class="field" style="margin:0;flex:1;min-width:170px"><span>Bankgiro</span>
                    <input type="text" name="bankgiro" value="${(party.bankgiro as string) ?? ''}"></label>
                  <label class="field" style="margin:0;flex:1;min-width:170px"><span>Plusgiro</span>
                    <input type="text" name="plusgiro" value="${(party.plusgiro as string) ?? ''}"></label>
                  <button type="submit" class="btn btn--ghost">Begär ändring</button>
                </form>
              </div></div>`
          : ''}
        <div class="panel" style="margin-top:14px"><div class="panel__head"><h2>Anteckningar</h2></div>
          <div class="panel__body" style="padding:6px 4px">${
            crm.notes.length === 0 ? html`<p class="muted" style="padding:10px 12px">Inga anteckningar.</p>`
              : html`<div class="log">${crm.notes.map((nt) => html`<div class="log-row"><div class="log-when">${nt.created_at.replace('T', ' ').slice(0, 16)}</div><div class="log-what">${nt.body}</div></div>`)}</div>`
          }</div></div>
        <div class="panel" style="margin-top:14px"><div class="panel__head"><h2>Dataskydd (GDPR)</h2></div>
          <div class="panel__body" style="padding:14px 16px">
            <p class="lede" style="margin-top:0">Anonymisera personuppgifter på begäran (rätten till radering, art. 17). Kontaktpersoner, anteckningar, taggar och kontaktuppgifter tas bort — liksom relationens personer, kontaktpunkter och åtaganden; obokförda fakturors PDF och aktiva återkommande fakturor rensas. Om parten har <strong>bokförda</strong> affärshändelser behålls namn och org.nr — bokföringslagen kräver att verifikatets motpart kan identifieras och sparas i 7 år.</p>
            <p class="muted" style="font-size:12.5px">Kontrollen bygger på strukturerade dokumentkopplingar (fakturor, kvitton). Förekommer parten i <strong>manuella verifikat</strong> upptäcks det inte automatiskt — kontrollera det innan du raderar namn/org.nr. Åtgärden är oåterkallelig och kräver mänskligt godkännande — den läggs i <a href="/app/c/${companyId}/approvals">Att göra</a>.</p>
            <form method="post" action="/app/c/${companyId}/${active}/${partyId}/gdpr-anonymize" style="margin:0">
              <button type="submit" class="btn btn--ghost" style="color:var(--neg);border-color:var(--neg)">Begär anonymisering</button>
            </form>
          </div></div>`;
      return { name: company.name, body: b };
    });
    res.type('html').send(layout({ title: name, companyId, companyName: name, active, body }).value);
  });
}

viewRouter.get('/c/:companyId/customers/:partyId', partyDetailPage('customers', 'customer', (c, id, pid) => getCustomer(c, id, pid)));
viewRouter.get('/c/:companyId/suppliers/:partyId', partyDetailPage('suppliers', 'supplier', (c, id, pid) => getSupplier(c, id, pid)));

// GDPR: begär anonymisering av en part. Känslig → hamnar i godkännandekön (människa-i-loopen).
function gdprAnonymizeRoute(section: 'customers' | 'suppliers', partyType: PartyType) {
  return page(async (req, res) => {
    assertSameOrigin(req);
    const userId = getUserId(req);
    const companyId = parseCompanyId(req.params.companyId);
    const partyId = parseApprovalId(req.params.partyId); // UUID-validering
    await executeAction({ companyId, userId, actor: 'human', actionName: 'anonymize_party', input: { party_type: partyType, party_id: partyId } });
    res.redirect(303, `/app/c/${companyId}/approvals`);
  });
}
viewRouter.post('/c/:companyId/customers/:partyId/gdpr-anonymize', gdprAnonymizeRoute('customers', 'customer'));
viewRouter.post('/c/:companyId/suppliers/:partyId/gdpr-anonymize', gdprAnonymizeRoute('suppliers', 'supplier'));

// Skapa-formulär: körs genom SAMMA action-lager som AI:t (create_customer/create_supplier).
function createPartyForm(kind: 'customers' | 'suppliers'): (companyId: string) => Raw {
  const isCustomer = kind === 'customers';
  return (companyId) => html`<div class="panel" style="margin-top:22px;max-width:560px">
    <div class="panel__head"><h2>${isCustomer ? 'Ny kund' : 'Ny leverantör'}</h2></div>
    <div class="panel__body" style="padding:16px">
      <form method="post" action="/app/c/${companyId}/${kind}/create" style="display:flex;flex-direction:column;gap:12px">
        <label class="field" style="margin:0"><span>Namn</span><input type="text" name="name" required placeholder="${isCustomer ? 'Kund AB' : 'Leverantör AB'}"></label>
        <div style="display:flex;gap:12px">
          <label class="field" style="margin:0;flex:1"><span>Org.nr (valfritt)</span><input type="text" name="org_number"></label>
          ${isCustomer
            ? html`<label class="field" style="margin:0;flex:1"><span>E-post (valfritt)</span><input type="email" name="email"></label>`
            : html`<label class="field" style="margin:0;flex:1"><span>Bankgiro (valfritt)</span><input type="text" name="bankgiro"></label>`}
        </div>
        <button class="btn btn--primary" type="submit" style="align-self:flex-start">${isCustomer ? 'Skapa kund' : 'Skapa leverantör'}</button>
      </form>
    </div>
  </div>`;
}

viewRouter.get('/c/:companyId/customers', registerPage('customers', 'Kunder', 'Personer och företag du fakturerar. Klicka på namnet för kontakter, anteckningar och taggar.',
  (c, id) => listCustomers(c, id, { includeInactive: true }),
  [['customer_number', 'Nr'], ['name', 'Namn'], ['org_number', 'Org.nr'], ['email', 'E-post'], ['is_active', 'Status']], 'customer', createPartyForm('customers')));

// En POST-handler för båda parttyperna — enda skillnaden är actionnamn + det
// valfria extrafältet (kund: email, leverantör: bankgiro).
function createPartyRoute(kind: 'customers' | 'suppliers') {
  const action = kind === 'customers' ? 'create_customer' : 'create_supplier';
  const extraField = kind === 'customers' ? 'email' : 'bankgiro';
  return page(async (req: Request, res: import('express').Response) => {
    assertSameOrigin(req);
    const companyId = parseCompanyId(req.params.companyId);
    const b = req.body as Record<string, unknown>;
    const input: Record<string, unknown> = { name: b.name };
    if (typeof b.org_number === 'string' && b.org_number.trim()) input.org_number = b.org_number.trim();
    if (typeof b[extraField] === 'string' && (b[extraField] as string).trim()) input[extraField] = (b[extraField] as string).trim();
    await runViewAction(req, res, companyId, action, input, `/app/c/${companyId}/${kind}`);
  });
}

viewRouter.post('/c/:companyId/customers/create', createPartyRoute('customers'));

// Rattning av en part. Gar genom SAMMA action-lager som AI:t - samma
// allowlista, samma revisionsspar, samma validering. Vyn ar en klient, inte en
// genvag forbi reglerna.
function updatePartyRoute(kind: 'customers' | 'suppliers') {
  const action = kind === 'customers' ? 'update_customer' : 'update_supplier';
  const nyckel = kind === 'customers' ? 'customer_id' : 'supplier_id';
  // Falten som far rattas direkt. bankgiro/plusgiro star INTE har - de har en
  // egen rutt och en egen action med sensitivity 'sensitive'.
  const falt = kind === 'customers'
    ? ['name', 'org_number', 'vat_number', 'email', 'phone', 'address', 'postal_code', 'city']
    : ['name', 'org_number', 'email', 'phone'];
  return page(async (req: Request, res: import('express').Response) => {
    assertSameOrigin(req);
    const companyId = parseCompanyId(req.params.companyId);
    const partyId = parseApprovalId(req.params.partyId);
    const b = req.body as Record<string, unknown>;
    const input: Record<string, unknown> = { [nyckel]: partyId };
    for (const f of falt) {
      const v = b[f];
      // Ett tomt falt betyder "lamna som det ar", inte "sudda". Att tolka
      // tomhet som radering hade gjort varje rattning till en risk for de falt
      // man inte rorde.
      if (typeof v === 'string' && v.trim()) input[f] = v.trim();
    }
    if (typeof b.payment_terms === 'string' && b.payment_terms.trim()) {
      const n = Number(b.payment_terms.trim());
      if (Number.isInteger(n)) input.payment_terms = n;
    }
    await runViewAction(req, res, companyId, action, input,
      `/app/c/${companyId}/${kind}/${partyId}`);
  });
}
viewRouter.post('/c/:companyId/customers/:partyId/update', updatePartyRoute('customers'));
viewRouter.post('/c/:companyId/suppliers/:partyId/update', updatePartyRoute('suppliers'));

/**
 * Inaktivera eller aktivera en kund från kundkortet (Davids fråga 18/11: «kan
 * jag inaktivera en kund själv?» — tidigare gick det bara via agenten).
 *
 * Formuläret bär målvärdet, inte "växla": ett dubbelklick eller en gammal flik
 * ska inte vrida tillbaka det man just gjorde. Vägen är samma action som AI:t
 * använder (update_customer), alltså samma allowlista, behörighet och
 * revisionsspår ('customer.updated').
 */
function kundAktivForm(companyId: string, customerId: string, aktiv: boolean, gdprRaderad: boolean): Raw {
  // Steg 3 (A): en kund som raderats enligt GDPR aktiveras inte igen, och
  // knappen visas inte. Åtgärden vägrar också (parties.ts), så en gammal flik
  // eller ett handbyggt anrop går inte förbi.
  if (gdprRaderad && !aktiv) {
    return html`<div class="actions">${registerCell('is_active', aktiv)}
      <span class="hint" style="margin:0">Raderad enligt GDPR — kan inte aktiveras. Lägg upp en ny kund om relationen återupptas.</span></div>`;
  }
  return html`<div class="actions">
    ${registerCell('is_active', aktiv)}
    <form method="post" action="/app/c/${companyId}/customers/${customerId}/aktiv" style="margin:0">
      <input type="hidden" name="is_active" value="${aktiv ? 'false' : 'true'}">
      <button class="btn btn--ghost btn--sm" type="submit"
        title="En inaktiv kund erbjuds inte när du skapar en faktura eller ett projekt. Fakturor, bokföring och rapporter påverkas inte.">${
          aktiv ? 'Inaktivera kund' : 'Aktivera kund'}</button>
    </form></div>`;
}

viewRouter.post('/c/:companyId/customers/:partyId/aktiv', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const partyId = parseApprovalId(req.params.partyId);
  const v = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>).is_active : undefined;
  const tillbaka = `/app/c/${companyId}/customers/${partyId}`;
  if (v !== 'true' && v !== 'false') {
    res.redirect(`${tillbaka}?fel=1`);
    return;
  }
  await runViewAction(req, res, companyId, 'update_customer', { customer_id: partyId, is_active: v === 'true' }, tillbaka);
}));

// Betalningsmottagare: egen rutt, egen action, sensitivity 'sensitive'.
// Landar i godkannandekon precis som GDPR-anonymiseringen - manniska i loopen
// innan pengarna kan bytas riktning. Ett fel visas pa leverantorskortet, inte
// pa Att gora (UX «Inga tysta utfall», Story 1.4); ett koat forslag gar dit.
viewRouter.post('/c/:companyId/suppliers/:partyId/payment', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const partyId = parseApprovalId(req.params.partyId);
  const b = req.body as Record<string, unknown>;
  const input: Record<string, unknown> = { supplier_id: partyId };
  for (const f of ['bankgiro', 'plusgiro']) {
    const v = b[f];
    if (typeof v === 'string' && v.trim()) input[f] = v.trim();
  }
  await runViewAction(req, res, companyId, 'update_supplier_payment_details', input,
    `/app/c/${companyId}/suppliers/${partyId}`);
}));

viewRouter.get('/c/:companyId/suppliers', registerPage('suppliers', 'Leverantörer', 'Företag du köper av och betalar.',
  (c, id) => listSuppliers(c, id, { includeInactive: true }),
  [['supplier_number', 'Nr'], ['name', 'Namn'], ['org_number', 'Org.nr'], ['bankgiro', 'Bankgiro'], ['is_active', 'Status']], 'supplier', createPartyForm('suppliers')));

viewRouter.post('/c/:companyId/suppliers/create', createPartyRoute('suppliers'));

viewRouter.get('/c/:companyId/articles', registerPage('articles', 'Artiklar', 'Varor och tjänster du säljer.',
  (c, id) => listArticles(c, id, { includeInactive: true }),
  [['article_number', 'Nr'], ['name', 'Namn'], ['unit_price_ore', 'À-pris'], ['vat_rate', 'Moms%'], ['is_active', 'Status']]));

// Momssats-väljaren delas mellan faktura- och kvittoformuläret (samma satser).
const vatSelect = (name: string): Raw => html`<select name="${name}"><option value="25">25 %</option><option value="12">12 %</option><option value="6">6 %</option><option value="0">0 %</option></select>`;

viewRouter.get('/c/:companyId/invoices', pageFor('invoices', 'Fakturor', async (client, companyId, req) => {
  const rows = await listInvoices(client, companyId, {});
  const customers = await listCustomers(client, companyId, {});
  const fyId = await hasFiscalYear(client, companyId);
  const today = new Date().toISOString().slice(0, 10);
  // Radknappar: Bokför (utkast) och Registrera betalning (bokförd/delbetald) går via
  // godkännandekön (sensitive) — knappen skapar förslaget, du bekräftar under Att göra.
  const rowActions = (r: Record<string, unknown>): Raw => {
    const status = String(r.status);
    if (!fyId || status === 'cancelled') return html``;
    // voucher_id avgör om fakturan är bokförd (status 'sent' sätts vid bokföring).
    if (!r.voucher_id) {
      return html`<form method="post" action="/app/c/${companyId}/invoices/${r.id as string}/book" style="display:inline">
        <button class="btn btn--ghost btn--sm" type="submit">Bokför…</button></form>`;
    }
    if (status !== 'paid') {
      return html`<form method="post" action="/app/c/${companyId}/invoices/${r.id as string}/pay" style="display:inline">
        <input type="hidden" name="payment_date" value="${today}">
        <button class="btn btn--ghost btn--sm" type="submit">Registrera betalning…</button></form>`;
    }
    return html``;
  };
  return html`<div class="page-head"><div>${eyebrow('Fakturor')}<h1>Fakturor</h1>
      <p class="lede">Det du fakturerat dina kunder. Bokförda fakturor syns i huvudboken. Bokföring och betalning bekräftas under <a href="/app/c/${companyId}/approvals">Att göra</a>.</p></div></div>
    ${felNotis(req)}
    ${
      rows.length === 0
        ? html`<div class="empty"><div class="big">Inga fakturor ännu</div>Skapa din första faktura nedan.</div>`
        : html`<div class="table-wrap"><table><thead><tr><th>Nr</th><th>Datum</th><th>Kund</th><th>Status</th><th class="num">Totalt</th><th></th></tr></thead><tbody>
            ${rows.map((r) => html`<tr><td class="code"><a href="/app/c/${companyId}/invoices/${r.id as string}">${r.effective_invoice_number ?? r.invoice_number}</a></td><td>${r.invoice_date}</td>
              ${/* Kundnamnet gick tidigare till FAKTURAN — samma mål som numret
                    bredvid och knappen till höger. Tre länkar till ett och samma
                    ställe, och kunden gick inte att nå. Namnet går dit namnet
                    hör hemma; fakturan nås via numret och "Öppna". */ ''}
              <td>${entityLink(companyId, 'customer', r.customer_id as string, r.customer_name)}${r.reverse_charge ? html` ${chip('Omvänd moms', 'info')}` : ''}${r.housework_type ? html` ${chip(String(r.housework_type).toUpperCase(), 'ok')}` : ''}</td>
              <td>${statusChip(String(r.status))}</td><td class="num">${amount(r.total_ore as number)}</td>
              <td><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/invoices/${r.id as string}">Öppna</a> ${rowActions(r as Record<string, unknown>)}</td></tr>`)}
            </tbody></table></div>`
    }
    ${typeof req.query.raderad === 'string' ? html`<p class="lede" style="margin-top:10px">${chip(`Fakturautkast ${req.query.raderad} raderat`, 'ok', '✓')}</p>` : ''}${
      rows.some((r) => r.housework_type)
        ? html`<div class="empty" style="text-align:left;padding:12px 14px;margin-top:12px">${chip('ROT/RUT — beräknat underlag', 'warn', '!')} <span class="muted">${HOUSEWORK_DISCLAIMER}</span></div>`
        : ''
    }
    ${
      customers.length === 0
        ? html`<div class="empty" style="margin-top:22px"><div class="big">Skapa en kund först</div>Fakturor ställs ut till en kund — <a href="/app/c/${companyId}/customers">lägg upp din första kund</a>.</div>`
        : html`<div class="panel" style="margin-top:22px;max-width:720px">
            <div class="panel__head"><h2>Ny faktura</h2></div>
            <div class="panel__body" style="padding:16px">
              <form method="post" action="/app/c/${companyId}/invoices/create" style="display:flex;flex-direction:column;gap:12px">
                <div style="display:flex;gap:12px;flex-wrap:wrap">
                  <label class="field" style="margin:0;flex:2;min-width:220px"><span>Kund</span>
                    <select name="customer_id" required>${customers.map((c) => html`<option value="${c.id as string}">${c.name as string}</option>`)}</select></label>
                  <label class="field" style="margin:0;flex:1;min-width:150px"><span>Fakturadatum</span><input type="date" name="invoice_date" required value="${today}"></label>
                  <label class="field" style="margin:0;flex:1;min-width:150px"><span>Förfallodatum (valfritt)</span><input type="date" name="due_date"></label>
                </div>
                ${[1, 2, 3].map((n) => html`<div style="display:flex;gap:12px;flex-wrap:wrap">
                  <label class="field" style="margin:0;flex:3;min-width:200px"><span>Rad ${String(n)} — beskrivning${n === 1 ? '' : ' (valfri)'}</span><input type="text" name="desc_${String(n)}" ${n === 1 ? html`required` : ''}></label>
                  <label class="field" style="margin:0;flex:1;min-width:90px"><span>Antal</span><input type="text" name="qty_${String(n)}" value="1"></label>
                  <label class="field" style="margin:0;flex:1;min-width:120px"><span>À-pris (kr exkl. moms)</span><input type="text" name="price_${String(n)}" placeholder="1000,00"></label>
                  <label class="field" style="margin:0;flex:1;min-width:90px"><span>Moms</span>${vatSelect(`vat_${String(n)}`)}</label>
                </div>`)}
                <button class="btn btn--primary" type="submit" style="align-self:flex-start">Skapa fakturautkast</button>
              </form>
            </div>
          </div>`
    }`;
}));

viewRouter.post('/c/:companyId/invoices/create', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const back = `/app/c/${companyId}/invoices`;
  const lines: Record<string, unknown>[] = [];
  for (const n of [1, 2, 3]) {
    const desc = typeof b[`desc_${n}`] === 'string' ? (b[`desc_${n}`] as string).trim() : '';
    const priceRaw = typeof b[`price_${n}`] === 'string' ? (b[`price_${n}`] as string).trim() : '';
    if (!desc && !priceRaw) continue; // tom rad hoppas över
    const price = kronorTillOre(priceRaw);
    const qty = Number(String(b[`qty_${n}`] ?? '1').replace(',', '.'));
    if (price === null || !Number.isFinite(qty) || qty <= 0) { res.redirect(`${back}?fel=1`); return; }
    lines.push({ description: desc, quantity: qty, unit_price_ore: price, vat_rate: Number(b[`vat_${n}`] ?? 25) });
  }
  if (lines.length === 0) { res.redirect(`${back}?fel=1`); return; }
  const input: Record<string, unknown> = { customer_id: b.customer_id, invoice_date: b.invoice_date, lines };
  if (typeof b.due_date === 'string' && b.due_date) input.due_date = b.due_date;
  await runViewAction(req, res, companyId, 'create_invoice', input, back);
}));

const INGET_AR_FEL = (datum: string) =>
  `Inget räkenskapsår täcker ${datum} — skapa räkenskapsåret först (kom-igång-kortet på översikten).`;

viewRouter.post('/c/:companyId/invoices/:invoiceId/book', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const invoiceId = UuidSchema.parse(req.params.invoiceId);
  const back = `/app/c/${companyId}/invoices`;
  // Fakturans EGET datum avgör räkenskapsåret — en 2024-faktura bokförs i 2024
  // även om 2025 är öppnat (verifikationsdatum utanför året avvisas av kärnan).
  const found = await withTenantTransaction(userId, companyId, async (c) => {
    const inv = await c.query<{ invoice_date: string }>(
      'SELECT invoice_date::text FROM invoices WHERE id = $1 AND company_id = $2', [invoiceId, companyId]);
    const date = inv.rows[0]?.invoice_date;
    if (!date) return null;
    return { date, fyId: await fiscalYearForDate(c, companyId, date) };
  });
  if (!found) { res.redirect(back); return; }
  if (!found.fyId) { res.redirect(`${back}?fel=${encodeURIComponent(INGET_AR_FEL(found.date))}`); return; }
  await runViewAction(req, res, companyId, 'book_invoice', { invoice_id: invoiceId, fiscal_year_id: found.fyId }, back);
}));

viewRouter.post('/c/:companyId/invoices/:invoiceId/pay', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const invoiceId = UuidSchema.parse(req.params.invoiceId);
  const back = `/app/c/${companyId}/invoices`;
  // Betalningen bokförs på betalningsdagen → det datumets räkenskapsår gäller.
  const rawDate = (req.body as { payment_date?: unknown }).payment_date;
  const payDate = typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? rawDate
    : new Date().toISOString().slice(0, 10);
  const fyId = await withTenantTransaction(userId, companyId, (c) => fiscalYearForDate(c, companyId, payDate));
  if (!fyId) { res.redirect(`${back}?fel=${encodeURIComponent(INGET_AR_FEL(payDate))}`); return; }
  await runViewAction(req, res, companyId, 'register_invoice_payment',
    { invoice_id: invoiceId, fiscal_year_id: fyId, payment_date: payDate }, back);
}));

// Fakturadetalj: se utkastet/fakturan i sin helhet, ladda ner PDF:en (för att
// maila kunden) och radera ett obokat utkast (K7 delete_draft_invoice via
// action-lagret). Bokförda fakturor kan aldrig raderas — rättelse via
// rättelseverifikat.
viewRouter.get('/c/:companyId/invoices/:invoiceId', pageFor('invoices', 'Faktura', async (client, companyId, req) => {
  const invoiceId = UuidSchema.parse(req.params.invoiceId);
  const inv = await getInvoice(client, companyId, invoiceId);
  const appendix = await getInvoiceAppendix(client, companyId, invoiceId);
  const docs = await listDocuments(client, companyId, { entityType: 'invoice', entityId: invoiceId });
  const fyId = await hasFiscalYear(client, companyId);
  const today = new Date().toISOString().slice(0, 10);
  const isDraft = !inv.voucher_id && inv.status === 'draft';
  // FR-41: ett utkast som en gång baklänkats kan aldrig raderas — ingen knapp
  // som bara kan ge 409. Frågan körs bara för utkast.
  const everLinked = isDraft && await hasBeenVoucherLinked(client, companyId, 'invoice', invoiceId);
  const deletable = isDraft && !everLinked;
  const lines = inv.lines as { line_no: number; description: string | null; quantity: string; unit: string | null; unit_price_ore: number; vat_rate: number; line_net_ore: number }[];
  return html`<div class="page-head"><div>${eyebrow('Fakturor')}<h1>Faktura ${String(inv.effective_invoice_number ?? inv.invoice_number)} — ${entityLink(companyId, 'customer', inv.customer_id as string, inv.customer_name)}</h1>
      <p class="lede"><a href="/app/c/${companyId}/invoices">← Alla fakturor</a></p></div></div>
    ${felNotis(req)}
    ${req.query.pdfny === '1' ? html`<p class="lede" style="margin-top:10px">${chip('PDF:en är omgenererad med senaste mallen — ladda ner den på nytt nedan', 'ok', '✓')}</p>` : ''}
    <div class="kpi-grid">
      ${kpiCell('Status', html`${statusChip(String(inv.status))}`)}
      ${kpiCell('Totalt inkl. moms', amount(inv.total_ore as number))}
      ${kpiCell('Fakturadatum', html`${inv.invoice_date as string}`)}
      ${kpiCell('Förfallodatum', html`${(inv.due_date as string) ?? '—'}`)}
    </div>
    <div class="table-wrap" style="margin-top:12px"><table><tbody>
      <tr><td>OCR-nummer</td><td class="code">${(inv.ocr as string) ?? '—'}</td></tr>
      ${inv.external_invoice_number ? html`<tr><td>Internt nummer</td><td class="code">${String(inv.invoice_number)} <span class="muted">· kunden ser ${String(inv.external_invoice_number)}</span></td></tr>` : ''}
      ${inv.our_reference ? html`<tr><td>Vår referens</td><td>${inv.our_reference as string}</td></tr>` : ''}
      <tr><td>Er referens</td><td>${(inv.reference as string) ?? '—'}</td></tr>
      ${inv.delivery_period ? html`<tr><td>Leveranstidpunkt</td><td>${inv.delivery_period as string}</td></tr>` : ''}
      ${inv.reverse_charge ? html`<tr><td>Moms</td><td>${chip('Omvänd skattskyldighet', 'info')}</td></tr>` : ''}
      ${inv.housework_type ? html`<tr><td>Husavdrag</td><td>${chip(String(inv.housework_type).toUpperCase(), 'ok')} ${amount(inv.housework_reduction_ore as number)}</td></tr>` : ''}
      ${/* Verifikatets id var ren text: bokföringen fanns, men vägen dit gick
            genom huvudboken och ögat. Fragmentet tar en till RÄTT verifikat. */ ''}
      ${inv.voucher_id ? html`<tr><td>Verifikat</td><td class="code"><a href="/app/c/${companyId}/ledger#v-${inv.voucher_id as string}">${inv.voucher_id as string}</a></td></tr>` : ''}
    </tbody></table></div>
    <h2 style="margin-top:18px">Rader</h2>
    <div class="table-wrap"><table><thead><tr><th>Beskrivning</th><th class="num">Antal</th><th class="num">À-pris</th><th class="num">Moms</th><th class="num">Netto</th></tr></thead><tbody>
      ${lines.map((l) => html`<tr><td>${l.description ?? ''}</td><td class="num">${l.quantity} ${l.unit ?? ''}</td>
        <td class="num">${amount(l.unit_price_ore, { unit: false })}</td><td class="num">${String(l.vat_rate)} %</td>
        <td class="num">${amount(l.line_net_ore, { unit: false })}</td></tr>`)}
      <tr class="subtot"><td colspan="4"><strong>Delsumma exkl. moms</strong></td><td class="num"><strong>${amount(inv.subtotal_ore as number, { unit: false })}</strong></td></tr>
      <tr><td colspan="4">Moms</td><td class="num">${amount(inv.vat_ore as number, { unit: false })}</td></tr>
      <tr class="subtot"><td colspan="4"><strong>Att betala</strong></td><td class="num"><strong>${amount(inv.total_ore as number, { unit: false })}</strong></td></tr>
    </tbody></table></div>
    ${appendix.kind ? (() => {
      // Kategoribilagan har ingen datumkolumn — den svarar på vad arbetet
      // gällde, inte vilken dag. Vyn måste därför räkna kolumnerna själv,
      // annars hamnar summaraden fel när datumkolumnen faller bort.
      const kind = appendix.kind as 'time' | 'expense' | 'category';
      const kategori = kind === 'category';
      const tid = kind === 'time' || kategori;
      const rader = appendix.rows as { row_no: number; entry_date: string | null; description: string; minutes: number | null; amount_ore: number | null }[];
      const belopp = kategori && rader.some((r) => r.amount_ore !== null);
      const sortnamn = kategori ? 'kategorispecifikation' : tid ? 'tidsspecifikation' : 'utläggsspecifikation';
      const summanamn = kategori ? 'Summa exkl. moms' : tid ? 'Summa fakturerbar tid' : 'Summa utlägg exkl. moms';
      const spann = kategori ? 1 : 2;
      return html`<h2 style="margin-top:18px">Bilaga (sida 2 i PDF:en) — ${sortnamn}</h2>
      <div class="table-wrap"><table><thead><tr>${kategori ? '' : html`<th>Datum</th>`}<th>${kategori ? 'Kategori' : 'Beskrivning'}</th><th class="num">${tid ? 'Timmar' : 'SEK'}</th>${belopp ? html`<th class="num">Belopp, SEK</th>` : ''}</tr></thead><tbody>
        ${rader.map((r) => html`<tr>
          ${kategori ? '' : html`<td class="code">${r.entry_date ?? ''}</td>`}<td>${r.description}</td>
          <td class="num">${tid ? timmar(r.minutes ?? 0) : amount(r.amount_ore ?? 0, { unit: false })}</td>
          ${belopp ? html`<td class="num">${r.amount_ore !== null ? amount(r.amount_ore, { unit: false }) : ''}</td>` : ''}</tr>`)}
        <tr class="subtot"><td colspan="${spann}"><strong>${summanamn}</strong></td>
          <td class="num"><strong>${tid ? `${timmar(appendix.total_minutes as number)} h` : amount(appendix.total_amount_ore as number, { unit: false })}</strong></td>
          ${belopp ? html`<td class="num"><strong>${amount(appendix.total_amount_ore as number, { unit: false })}</strong></td>` : ''}</tr>
      </tbody></table></div>`;
    })() : ''}
    ${docs.length ? html`<h2 style="margin-top:18px">Bilagda dokument</h2>
      <div class="actions">${docs.map((d) => html`<a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/documents/${d.file_id}/download">📎 ${d.original_name}</a> `)}</div>` : ''}
    <h2 style="margin-top:18px">Åtgärder</h2>
    <div class="actions" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <a class="btn btn--primary btn--sm" href="/app/c/${companyId}/invoices/${invoiceId}/pdf">Ladda ner PDF (för mail till kund)</a>
      ${isDraft && fyId ? html`<form method="post" action="/app/c/${companyId}/invoices/${invoiceId}/book" style="display:inline">
        <button class="btn btn--ghost btn--sm" type="submit">Bokför…</button></form>` : ''}
      ${inv.voucher_id && inv.status !== 'paid' ? html`<form method="post" action="/app/c/${companyId}/invoices/${invoiceId}/pay" style="display:inline">
        <input type="hidden" name="payment_date" value="${today}">
        <button class="btn btn--ghost btn--sm" type="submit">Registrera betalning…</button></form>` : ''}
      ${inv.pdf_file_id ? html`<form method="post" action="/app/c/${companyId}/invoices/${invoiceId}/pdf/regenerate" style="display:inline">
        <button class="btn btn--ghost btn--sm" type="submit">Generera om PDF (senaste mallen)</button></form>` : ''}
      ${deletable ? html`<form method="post" action="/app/c/${companyId}/invoices/${invoiceId}/delete" style="display:inline">
        <button class="btn btn--ghost btn--sm" type="submit" style="color:#b91c1c">Radera utkastet</button></form>` : ''}
    </div>
    ${deletable ? html`<p class="muted" style="font-size:12.5px;margin-top:8px">Ett utkast kan raderas (auditloggas med innehållet). En bokförd faktura kan aldrig raderas — rättelse sker via rättelseverifikat.</p>` : ''}
    ${everLinked ? html`<p class="muted" style="font-size:12.5px;margin-top:8px">Utkastet har varit kopplat till ett bokfört verifikat och kan aldrig raderas — rättelse sker via rättelseverifikat.</p>` : ''}`;
}));

// PDF-nedladdning: återanvänder redan genererad PDF (fakturor är oföränderliga
// efter skapandet); annars genereras och arkiveras den första gången.
viewRouter.get('/c/:companyId/invoices/:invoiceId/pdf', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const invoiceId = UuidSchema.parse(req.params.invoiceId);
  const existing = await withTenantTransaction(userId, companyId, async (client) => {
    const inv = await getInvoice(client, companyId, invoiceId);
    if (!inv.pdf_file_id) return { number: (inv.effective_invoice_number ?? inv.invoice_number) as number, stored: null as string | null };
    const f = await client.query<{ stored_name: string }>(
      'SELECT stored_name FROM files WHERE id = $1 AND company_id = $2', [inv.pdf_file_id as string, companyId],
    );
    return { number: (inv.effective_invoice_number ?? inv.invoice_number) as number, stored: f.rows[0]?.stored_name ?? null };
  });
  res.type('application/pdf').attachment(`Faktura-${existing.number}.pdf`);
  if (existing.stored) {
    res.sendFile(resolveStoredPath(companyId, existing.stored), (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
    return;
  }
  const { buffer } = await generateInvoicePdfFile(companyId, userId, invoiceId);
  res.send(buffer);
}));

// Generera om PDF:en med den senaste mallen (t.ex. efter mallporten eller ny
// logotyp): en NY fil arkiveras och blir fakturans pdf_file_id — den gamla
// filen finns kvar i arkivet (historik raderas aldrig).
viewRouter.post('/c/:companyId/invoices/:invoiceId/pdf/regenerate', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const invoiceId = UuidSchema.parse(req.params.invoiceId);
  await generateInvoicePdfFile(companyId, userId, invoiceId);
  res.redirect(`/app/c/${companyId}/invoices/${invoiceId}?pdfny=1`);
}));

// Radera ett obokat fakturautkast — via action-lagret (delete_draft_invoice,
// K7): RLS-policyn garanterar att bokfört aldrig kan raderas, auditloggas med
// snapshot av raden.
viewRouter.post('/c/:companyId/invoices/:invoiceId/delete', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const invoiceId = UuidSchema.parse(req.params.invoiceId);
  const back = `/app/c/${companyId}/invoices`;
  const number = await withTenantTransaction(userId, companyId, async (client) => {
    const inv = await getInvoice(client, companyId, invoiceId);
    return (inv.effective_invoice_number ?? inv.invoice_number) as number;
  }).catch(() => null);
  try {
    await executeAction({
      companyId, userId, actor: 'human', actionName: 'delete_draft_invoice',
      input: { invoice_id: invoiceId },
    });
  } catch (err) {
    if (err instanceof BadRequestError || err instanceof ConflictError || err instanceof NotFoundError) {
      res.redirect(`/app/c/${companyId}/invoices/${invoiceId}?fel=${encodeURIComponent(err.message)}`);
      return;
    }
    throw err;
  }
  res.redirect(`${back}?raderad=${number ?? ''}`);
}));

viewRouter.get('/c/:companyId/receipts', pageFor('receipts', 'Kvitton', async (client, companyId, req) => {
  const rows = await listReceipts(client, companyId, {});
  const fyId = await hasFiscalYear(client, companyId);
  const today = new Date().toISOString().slice(0, 10);
  const bookBtn = (r: Record<string, unknown>): Raw =>
    fyId && String(r.status) === 'registered'
      ? html`<form method="post" action="/app/c/${companyId}/receipts/${r.id as string}/book" style="display:inline">
          <button class="btn btn--ghost btn--sm" type="submit">Bokför…</button></form>`
      : html``;
  return html`<div class="page-head"><div>${eyebrow('Kvitton')}<h1>Kvitton</h1>
      <p class="lede">Registrera utlägg och inköp — bifoga gärna foto/PDF på kvittot. Bokföringen bekräftas under <a href="/app/c/${companyId}/approvals">Att göra</a>.</p></div></div>
    ${felNotis(req)}
    ${
      rows.length === 0
        ? html`<div class="empty"><div class="big">Inga kvitton ännu</div>Registrera ditt första kvitto nedan.</div>`
        : html`<div class="table-wrap"><table><thead><tr><th>Nr</th><th>Datum</th><th>Beskrivning</th><th class="num">Netto</th><th class="num">Moms</th><th>Status</th><th>Underlag</th><th></th></tr></thead><tbody>
            ${rows.map((r) => html`<tr><td class="code">${r.receipt_number}</td><td>${r.receipt_date}</td><td>${kapaOrd(String(r.description ?? ''))}</td>
              <td class="num">${amount(r.net_ore as number)}</td><td class="num">${amount(r.vat_ore as number)}</td>
              <td>${statusChip(String(r.status))}${r.oplanerad ? html` ${chip('Oplanerad', 'warn', '!')}` : html``}</td>
              <td>${r.file_id ? html`<a href="/app/c/${companyId}/documents/${r.file_id as string}/download">📎 Visa</a>` : html`<span class="muted">—</span>`}</td>
              <td>${bookBtn(r as Record<string, unknown>)}</td></tr>`)}
            </tbody></table></div>
          ${
            rows.some((r) => Boolean(r.oplanerad))
              // Märkningen bär sitt eget svar: en chip ingen kan tyda är ingen
              // märkning. Raden syns bara när något faktiskt är märkt.
              ? html`<p class="muted" style="font-size:12.5px;margin-top:8px">Oplanerad = kostnaden fanns inte i uppdragets avtalade omfattning när den bands till avtalsdelen. Den räknas separat, aldrig som planerad.</p>`
              : ''
          }`
    }
    <div class="panel" style="margin-top:22px;max-width:720px">
      <div class="panel__head"><h2>Nytt kvitto</h2></div>
      <div class="panel__body" style="padding:16px">
        <form method="post" action="/app/c/${companyId}/receipts/create" enctype="multipart/form-data" style="display:flex;flex-direction:column;gap:12px">
          <div style="display:flex;gap:12px;flex-wrap:wrap">
            <label class="field" style="margin:0;flex:1;min-width:150px"><span>Datum</span><input type="date" name="receipt_date" required value="${today}"></label>
            <label class="field" style="margin:0;flex:2;min-width:220px"><span>Beskrivning</span><input type="text" name="description" required placeholder="T.ex. Drivmedel"></label>
          </div>
          <div style="display:flex;gap:12px;flex-wrap:wrap">
            <label class="field" style="margin:0;flex:1;min-width:130px"><span>Netto (kr exkl. moms)</span><input type="text" name="net" required placeholder="800,00"></label>
            <label class="field" style="margin:0;flex:1;min-width:90px"><span>Moms</span>${vatSelect('vat_rate')}</label>
            <label class="field" style="margin:0;flex:1;min-width:140px"><span>Kostnadskonto</span><input type="text" name="expense_account" required value="4000" title="T.ex. 4000 varor, 5611 drivmedel, 6071 representation"></label>
            <label class="field" style="margin:0;flex:1;min-width:140px"><span>Betalkonto</span><input type="text" name="payment_account" required value="1930" title="1930 företagskonto, 2893 egna utlägg"></label>
          </div>
          <label class="field" style="margin:0"><span>Kvittobild eller PDF (valfritt)</span>
            <input type="file" name="file" accept="image/jpeg,image/png,image/webp,image/heic,.pdf,application/pdf"></label>
          <span class="muted" style="font-size:12.5px">Vanliga kostnadskonton: 4000 varor/material · 5611 drivmedel · 5410 förbrukningsinventarier · 6071 representation · 6110 kontorsmateriel. Betalkonto: 1930 företagskonto · 2893 egna utlägg.</span>
          <button class="btn btn--primary" type="submit" style="align-self:flex-start">Skapa kvittoutkast</button>
        </form>
      </div>
    </div>`;
}));

// Multer-fel (för stor fil, trasig multipart) ska bli en vänlig notis — inte
// API:ts JSON-felhanterare. Kör uppladdningen och översätt fel till redirect.
function receiptUpload(req: Request, res: import('express').Response, next: import('express').NextFunction): void {
  singleFileUpload()(req, res, (err?: unknown) => {
    if (err) {
      let companyId = '';
      try { companyId = parseCompanyId(req.params.companyId); } catch { res.status(404).end(); return; }
      res.redirect(`/app/c/${companyId}/receipts?fel=${encodeURIComponent('Filen kunde inte tas emot — max 10 MB, bild eller PDF.')}`);
      return;
    }
    next();
  });
}

viewRouter.post('/c/:companyId/receipts/create', receiptUpload, page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = req.body as Record<string, unknown>;
  const back = `/app/c/${companyId}/receipts`;
  const net = kronorTillOre(typeof b.net === 'string' ? b.net.trim() : null);
  // Kontonummer är exakt fyra siffror (BAS) — Number('') vore 0 och sluppe igenom.
  const expenseRaw = String(b.expense_account ?? '').trim();
  const paymentRaw = String(b.payment_account ?? '').trim();
  if (net === null || net <= 0 || !/^\d{4}$/.test(expenseRaw) || !/^\d{4}$/.test(paymentRaw)) { res.redirect(`${back}?fel=1`); return; }
  const expense = Number(expenseRaw);
  const payment = Number(paymentRaw);
  let result;
  try {
    result = await executeAction({
      companyId, userId, actor: 'human', actionName: 'create_receipt',
      input: {
        receipt_date: b.receipt_date, description: b.description, net_ore: net,
        vat_rate: Number(b.vat_rate ?? 25), expense_account: expense, payment_account: payment,
      },
    });
  } catch (err) {
    if (err instanceof z.ZodError) { res.redirect(`${back}?fel=1`); return; }
    if (err instanceof BadRequestError || err instanceof ConflictError) {
      res.redirect(`${back}?fel=${encodeURIComponent(err.message)}`); return;
    }
    throw err;
  }
  // Bifoga kvittofoto/PDF om ett skickades med (samma tjänst som REST-API:t —
  // validering av filtyp/innehåll + dokumentarkiv + audit).
  if (result.status === 'ok' && req.file) {
    const receiptId = (result.result as { id?: string }).id;
    if (receiptId) {
      try {
        await attachReceiptFile(companyId, userId, receiptId, req.file.originalname, req.file.buffer);
      } catch (err) {
        if (err instanceof BadRequestError) {
          res.redirect(`${back}?fel=${encodeURIComponent(`Kvittot skapades men filen avvisades: ${err.message}`)}`);
          return;
        }
        throw err;
      }
    }
  }
  res.redirect(back);
}));

viewRouter.post('/c/:companyId/receipts/:receiptId/book', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const receiptId = UuidSchema.parse(req.params.receiptId);
  const back = `/app/c/${companyId}/receipts`;
  // Kvittots eget datum avgör räkenskapsåret (samma princip som fakturor).
  const found = await withTenantTransaction(userId, companyId, async (c) => {
    const rec = await c.query<{ receipt_date: string }>(
      'SELECT receipt_date::text FROM receipts WHERE id = $1 AND company_id = $2', [receiptId, companyId]);
    const date = rec.rows[0]?.receipt_date;
    if (!date) return null;
    return { date, fyId: await fiscalYearForDate(c, companyId, date) };
  });
  if (!found) { res.redirect(back); return; }
  if (!found.fyId) { res.redirect(`${back}?fel=${encodeURIComponent(INGET_AR_FEL(found.date))}`); return; }
  await runViewAction(req, res, companyId, 'book_receipt', { receipt_id: receiptId, fiscal_year_id: found.fyId }, back);
}));

// Dokumentarkiv. K3: filer kan kopplas till registerposter (lönebesked, faktura,
// kvitto, leverantörsfaktura, verifikat) — kopplingen visas i listan, och den
// manuella uppladdningen kan ange en koppling direkt.
const DOC_ENTITY_LABELS: Record<string, string> = {
  payslip: 'Lönebesked', invoice: 'Faktura', receipt: 'Kvitto',
  supplier_invoice: 'Leverantörsfaktura', voucher: 'Verifikat',
};
viewRouter.get('/c/:companyId/documents', pageFor('documents', 'Dokument', async (client, companyId, req) => {
  const rows = await client.query<{ id: string; original_name: string; mime_type: string; size_bytes: number; created_at: string; links: string | null }>(
    `SELECT f.id, f.original_name, f.mime_type, f.size_bytes, f.created_at::text,
            string_agg(d.entity_type, ', ' ORDER BY d.created_at) AS links
     FROM files f LEFT JOIN documents d ON d.file_id = f.id
     WHERE f.company_id = $1
     GROUP BY f.id ORDER BY f.created_at DESC LIMIT 200`,
    [companyId],
  );
  const kind = (mime: string) => (mime.includes('pdf') ? 'PDF' : mime.startsWith('image/') ? 'Bild' : mime);
  const linkLabel = (links: string | null) =>
    links ? links.split(', ').map((t) => DOC_ENTITY_LABELS[t] ?? t).join(', ') : null;
  return html`<div class="page-head"><div>${eyebrow('Dokument')}<h1>Dokumentarkiv</h1>
      <p class="lede">Underlag och genererade PDF:er. Endast bolagets medlemmar kan öppna filerna.</p></div></div>
    ${felNotis(req)}
    ${
      rows.rows.length === 0
        ? html`<div class="empty"><div class="big">Inga dokument ännu</div>Fakturor och kvittounderlag hamnar här.</div>`
        : html`<div class="table-wrap"><table><thead><tr><th>Filnamn</th><th>Typ</th><th>Kopplad till</th><th class="num">Storlek</th><th>Skapad</th></tr></thead><tbody>
            ${rows.rows.map((f) => html`<tr>
              <td><a href="/app/c/${companyId}/documents/${f.id}/download">${f.original_name}</a></td>
              <td>${chip(kind(f.mime_type), 'muted')}</td>
              <td>${linkLabel(f.links) ?? html`<span class="muted">—</span>`}</td>
              <td class="num"><span class="num">${Math.round(Number(f.size_bytes) / 1024)} kB</span></td><td>${f.created_at.slice(0, 10)}</td></tr>`)}
            </tbody></table></div>`
    }
    <div class="panel" style="margin-top:22px;max-width:720px">
      <div class="panel__head"><h2>Ladda upp dokument</h2></div>
      <div class="panel__body" style="padding:16px">
        <form method="post" action="/app/c/${companyId}/documents/upload" enctype="multipart/form-data" style="display:flex;flex-direction:column;gap:12px">
          <label class="field" style="margin:0"><span>Fil (PDF, PNG eller JPG)</span>
            <input type="file" name="file" required accept="image/jpeg,image/png,.pdf,application/pdf"></label>
          <div style="display:flex;gap:12px;flex-wrap:wrap">
            <label class="field" style="margin:0;flex:1;min-width:170px"><span>Koppla till (valfritt)</span>
              <select name="entity_type"><option value="">Ingen koppling</option>
                ${Object.entries(DOC_ENTITY_LABELS).map(([v, l]) => html`<option value="${v}">${l}</option>`)}
              </select></label>
            <label class="field" style="margin:0;flex:2;min-width:260px"><span>Postens ID (UUID)</span>
              <input type="text" name="entity_id" placeholder="t.ex. lönebeskedets id"></label>
          </div>
          <button class="btn btn--primary" type="submit" style="align-self:flex-start">Ladda upp</button>
        </form>
      </div>
    </div>`;
}));

// Multer-fel vid dokumentuppladdning → vänlig notis (samma mönster som kvitton).
function documentUpload(req: Request, res: import('express').Response, next: import('express').NextFunction): void {
  singleFileUpload()(req, res, (err?: unknown) => {
    if (err) {
      let companyId = '';
      try { companyId = parseCompanyId(req.params.companyId); } catch { res.status(404).end(); return; }
      res.redirect(`/app/c/${companyId}/documents?fel=${encodeURIComponent('Filen kunde inte tas emot — max 10 MB, PDF eller bild.')}`);
      return;
    }
    next();
  });
}

viewRouter.post('/c/:companyId/documents/upload', documentUpload, page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const back = `/app/c/${companyId}/documents`;
  if (!req.file) { res.redirect(`${back}?fel=${encodeURIComponent('Ingen fil bifogad.')}`); return; }
  const b = req.body as Record<string, unknown>;
  const entityTypeRaw = typeof b.entity_type === 'string' ? b.entity_type.trim() : '';
  const entityIdRaw = typeof b.entity_id === 'string' ? b.entity_id.trim() : '';
  if ((entityTypeRaw === '') !== (entityIdRaw === '')) {
    res.redirect(`${back}?fel=${encodeURIComponent('Ange både typ och ID för att koppla dokumentet — eller inget av dem.')}`);
    return;
  }
  const contentBase64 = req.file.buffer.toString('base64');
  try {
    if (entityTypeRaw) {
      const entityType = z.enum(['payslip', 'invoice', 'receipt', 'supplier_invoice', 'voucher']).parse(entityTypeRaw);
      const entityId = UuidSchema.parse(entityIdRaw);
      await executeAction({
        companyId, userId, actor: 'human', actionName: 'attach_document',
        input: { entity_type: entityType, entity_id: entityId, filename: req.file.originalname, content_base64: contentBase64 },
      });
    } else {
      // Utan koppling: lagra i arkivet (samma validering som REST-uppladdningen).
      const validated = validateUpload(req.file.originalname, req.file.buffer);
      await writeStoredFile(companyId, validated.storedName, req.file.buffer);
      try {
        await withTenantTransaction(userId, companyId, async (client) => {
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO files (company_id, original_name, stored_name, mime_type, size_bytes, sha256, uploaded_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
            [companyId, req.file!.originalname, validated.storedName, validated.mimeType, req.file!.size, validated.sha256, userId],
          );
          await writeAudit(client, {
            companyId, userId, action: 'file.uploaded', entityType: 'file', entityId: inserted.rows[0]!.id,
            details: { original_name: req.file!.originalname, size_bytes: req.file!.size, sha256: validated.sha256 },
          });
        });
      } catch (err) {
        await removeStoredFile(companyId, validated.storedName);
        throw err;
      }
    }
  } catch (err) {
    if (err instanceof z.ZodError) { res.redirect(`${back}?fel=${encodeURIComponent('Ogiltig koppling — kontrollera typ och ID.')}`); return; }
    if (err instanceof BadRequestError || err instanceof ConflictError || err instanceof NotFoundError) {
      res.redirect(`${back}?fel=${encodeURIComponent(`Filen avvisades: ${err.message}`)}`);
      return;
    }
    throw err;
  }
  res.redirect(back);
}));

// Att göra: AI-/agentförslag som väntar på mänskligt godkännande (read-only vy).
viewRouter.get('/c/:companyId/approvals', pageFor('approvals', 'Att göra', async (client, companyId, req) => {
  const pendingRaw = await listApprovals(client, companyId, 'pending');
  const visade = new Set(pendingRaw.map((a) => a.id));
  // Import länkar till hela den väntande SIE-kön (AC 6), också äldre kort.
  // Samma läskälla som Import; komplettera utan att dubblera listfönstrets kort.
  for (const a of await listaVantandeKoposter(client, companyId, ['import_sie'])) {
    if (!visade.has(a.id)) {
      pendingRaw.push(a);
      visade.add(a.id);
    }
  }
  pendingRaw.sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || b.id.localeCompare(a.id));
  // K4: annotera varje förslag med sitt (färskt beräknade) beroende så att
  // ordningen syns i kön — "godkänn Bokför faktura X först" — i stället för
  // ett rött fel först vid godkännandeklicket.
  // Sekventiellt, inte Promise.all: alla anrop här delar EN anslutning, och pg
  // kan inte köra dem parallellt — den köar dem och varnar (borttaget i pg@9).
  // Samma regel som i crmRelations och crm.ts.
  const pending = [];
  for (const a of pendingRaw) {
    const def = getAction(a.action);
    let dep = await checkApprovalDependency(client, companyId, a.action, a.input);
    // Ett beroende kan peka utanför de 200 senaste. Ta med just dess kort
    // innan länken ritas, en gång per id, utan att ändra API-köns listfönster.
    if (dep?.pending_approval_id && !visade.has(dep.pending_approval_id)) {
      const mal = await getApproval(client, companyId, dep.pending_approval_id).catch((err: unknown) => {
        if (err instanceof NotFoundError) return null;
        throw err;
      });
      if (mal?.status === 'pending') {
        pendingRaw.push(mal);
        visade.add(mal.id);
      } else {
        // Posten kan ha avgjorts sedan beroendet lästes. Ingen länk utan mål.
        dep = { ...dep, pending_approval_id: undefined };
      }
    }
    const kort = await forslagskort(client, companyId, a, {
      title: def?.title,
      dependency: dep,
      dependencyTitle: dep?.depends_on_action ? getAction(dep.depends_on_action)?.title : undefined,
      base: `/app/c/${companyId}`,
    });
    pending.push({ kort, tvafas: def?.tvafas });
  }
  // Kvittoraden har samma textgräns som de väntande korten.
  const decidedRaw = await listRecentDecisions(client, companyId, 5);
  const decided = [];
  for (const d of decidedRaw) {
    decided.push({ ...d, rad: await avgjordRad(client, companyId, d, getAction(d.action)?.title) });
  }
  return html`<div class="page-head"><div>${eyebrow('Att göra')}<h1>Väntar på din granskning</h1>
      <p class="lede">AI:t föreslår — du bestämmer. Känsliga åtgärder (bokföra, låsa period) bokförs aldrig automatiskt.</p></div></div>
    ${felNotis(req, utanUuid)}
    ${
      pending.length === 0
        ? html`<div class="empty"><div class="big">Inget väntar 🎉</div>Alla AI-förslag är hanterade. Nya förslag dyker upp här.</div>`
        : pending.map(({ kort, tvafas }) => {
            return html`<article class="ai-card">
              <div class="ai-card__head">
                ${kort.franAgent ? aiMarkning() : chip('Förslag', 'info', '•')}
                <span class="ai-card__title" id="forslag-${kort.id}" tabindex="-1" role="heading" aria-level="2">${kort.titel}</span>
              </div>
              ${kort.postbeteckning ? html`<div class="ai-card__subject"><strong>${kort.postbeteckning}</strong></div>` : ''}
              ${/* Före → efter. Det enda som gör ett godkännande till ett
                   beslut i stället för ett medgivande: man ser vad som faktiskt
                   händer, inte bara vad åtgärden heter. */ ''}
              ${kort.andringar.map((andring) => html`<div class="andring">
                    <span class="andring__f">${andring.fore}</span>
                    <span class="andring__p" aria-hidden="true">→</span>
                    <span class="andring__t">${andring.efter}</span>
                  </div>`)}
              ${/* Läget har ändrats sedan förslaget lades (A-3). Raden står där
                   ögat landar efter före → efter, och Godkänn står kvar: posten
                   gör fortfarande precis det kortet säger. */ ''}
              ${kort.varning
                ? html`<div class="ai-card__why">${chip(kort.varning.chip, 'warn', '!')} ${kort.varning.text}</div>`
                : ''}
              <div class="ai-card__why">${
                kort.varfor ?? html`Föreslagen ${kort.franAgent ? 'av AI-assistenten' : 'av en användare'} · kräver mänskligt godkännande innan den utförs.`
              }</div>
              ${kort.varfor
                ? html`<div class="ai-card__why muted">Föreslagen ${kort.franAgent ? 'av AI-assistenten' : 'av en användare'}.</div>`
                : ''}
              ${kort.beroende
                ? html`<div class="ai-card__beroende">${kort.beroende.text}${kort.beroende.first
                    ? html` <a href="#forslag-${kort.beroende.first.approvalId}">${kort.beroende.first.linkText}</a>` : ''}</div>`
                : ''}
              ${/* Fältlistan är kvar, men hopfälld: den är underlaget man vill
                   se när något ser fel ut, inte det man läser varje gång. Utan
                   beskrivning fälls den ut direkt — då är den allt som finns. */ ''}
              <details class="ai-raw"${kort.andringar.length ? '' : html` open`}>
                <summary>Visa fälten som skickas</summary>
                <div class="ai-fields">
                  ${kort.falt.map((r) => html`<div class="ai-field"><span class="l">${r.label}</span><span class="v">${
                    r.value.kind === 'amount' ? amount(r.value.ore)
                    : r.value.kind === 'link' ? entityLink(companyId, r.value.link.kind, r.value.link.id, r.value.text)
                    : r.value.text
                  }</span></div>`)}
                  <div class="ai-field"><span class="l">Teknisk åtgärd</span><span class="v"><span class="code">${kort.atgard}</span></span></div>
                </div>
              </details>
              <div class="ai-actions">
                ${kort.beroende === null
                  ? html`<form method="post" action="/app/c/${companyId}/approvals/${kort.id}/approve" style="margin:0">
                      <button class="btn btn--primary btn--sm" type="submit">✓ Godkänn &amp; utför</button>
                    </form>`
                  : kort.beroende.first
                    ? html`<a class="btn btn--ghost btn--sm" href="#forslag-${kort.beroende.first.approvalId}">Godkänn ${kort.beroende.first.title} först ↑</a>`
                    : ''}
                <form method="post" action="/app/c/${companyId}/approvals/${kort.id}/reject" style="margin:0">
                  ${tvafas
                    ? html`<label class="field" style="margin:0"><span>Skäl till nej
                        <span class="muted" style="font-weight:400">· sparas med beslutet</span></span>
                        <textarea name="skal" rows="2" maxlength="300" required></textarea></label>`
                    : ''}
                  <button class="btn btn--ghost btn--sm" type="submit">Avvisa</button>
                </form>
                ${kort.kalla
                  ? html`<a class="btn btn--ghost btn--sm" href="${kort.kalla.href}">${kort.kalla.text} →</a>`
                  : ''}
                <span class="hint">Du bestämmer — varje beslut loggas i revisionsloggen.</span>
              </div>
            </article>`;
          })
    }
    ${
      /* F4, kvittot. Ett godkänt förslag försvann tidigare spårlöst: man
         klickade, sidan laddades om, raden var borta. Det är samma tystnad som
         gjorde de andra felen svåra att se — ingenting sa om det gick vägen,
         bara att det inte längre väntade. Listan är kort med flit: en
         bekräftelse, inte ett arkiv (hela historiken ligger i revisionsloggen). */
      decided.length === 0 ? '' : html`<h2 class="kvitton__rubrik">Nyss avgjort</h2>
        <ol class="kvitton">${decided.map((d) => html`<li class="kvitto">
          ${d.status === 'rejected'
            ? chip('Avvisad', 'muted', '×')
            : d.status === 'approved' ? chip('Mottaget', 'info', '•')
            : d.status === 'failed' ? chip('Misslyckades', 'neg', '!')
            : d.status === 'executed' ? chip('Utförd', 'ok', '✓') : chip('Väntar', 'info', '•')}
          <span class="kvitto__vad">${d.rad.titel}${
            d.rad.postbeteckning ? html` · <span class="muted">${d.rad.postbeteckning}</span>` : ''
          }</span>
          <time class="kvitto__nar" datetime="${d.decided_at ? new Date(d.decided_at).toISOString() : ''}">${
            d.decided_at ? dayOf(d.decided_at) : ''
          }</time>
        </li>`)}</ol>
        <p class="hint">Allt som hänt finns kvar i <a href="/app/c/${companyId}/audit">revisionsloggen</a>.</p>`
    }`;
}));

// Filhämtning via cookie-auth (webbläsaren har ingen Bearer-token).
viewRouter.get(
  '/c/:companyId/documents/:fileId/download',
  page(async (req, res) => {
    const userId = getUserId(req);
    const companyId = parseCompanyId(req.params.companyId);
    const parsedFile = UuidSchema.safeParse(req.params.fileId);
    if (!parsedFile.success) throw new NotFoundError('file');
    const fileId = parsedFile.data;
    const file = await withTenantTransaction(userId, companyId, async (client) => {
      const r = await client.query<{ original_name: string; stored_name: string; mime_type: string }>(
        'SELECT original_name, stored_name, mime_type FROM files WHERE id = $1 AND company_id = $2',
        [fileId, companyId],
      );
      if (!r.rows[0]) throw new NotFoundError('file');
      return r.rows[0];
    });
    res.attachment(file.original_name);
    res.type(file.mime_type);
    res.sendFile(resolveStoredPath(companyId, file.stored_name), (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  }),
);

// Människa-i-loopen: en inloggad människa godkänner/avvisar ett AI-/agentförslag
// direkt i vyn. actor är ALLTID 'human' här (viewAuth sätter så), och
// approveAction/rejectApproval härleder tenant från medlemskap + kräver human.
// Cookien är SameSite=Lax + Path=/app → korsande sajt kan inte utlösa POST:en.
function parseApprovalId(value: unknown): string {
  const parsed = UuidSchema.safeParse(value);
  if (!parsed.success) throw new NotFoundError('approval');
  return parsed.data;
}

// Extra CSRF-lager utöver SameSite=Lax-cookien för de pengaflyttande POST-rutterna:
// om webbläsaren skickar en Origin-header måste den matcha värden. Saknas Origin
// (vissa samma-ursprungs-POST:ar) faller vi tillbaka på SameSite-skyddet.
function assertSameOrigin(req: Request): void {
  const origin = req.get('origin');
  if (!origin) return;
  let originHost: string;
  try { originHost = new URL(origin).host; } catch { throw new ForbiddenError('cross_origin', 'ogiltig origin'); }
  if (originHost !== req.get('host')) throw new ForbiddenError('cross_origin', 'korsande ursprung nekas');
}

// Ett redan avgjort förslag (dubbelklick/gammal flik) ger ConflictError — det ska
// inte visa en felsida, åtgärden är idempotent ur människans synvinkel, så vi
// omdirigerar tillbaka. Verksamhetsfel vid utförandet (BadRequest, t.ex.
// "verifikationsdatum utanför räkenskapsåret") visas som notis på Att göra-sidan
// i stället för en naken felsida — förslaget ligger kvar och kan avvisas.
// ReferenceNotFoundError är ett verksamhetsfel som visas som notis.
// NotFoundError (t.ex. en icke-medlem, RLS döljer raden) sväljs INTE — det ska
// förbli ett 404 så åtkomstgränsen syns.
// `lyckat` (valfri, Story 1.11): vart ett lyckat beslut leder, när det inte är
// samma plats som felen — undantagsvyn leder till beslutets plats på Läget.
async function decideApproval(redirectTo: string, res: import('express').Response, run: () => Promise<unknown>, redanAvgjord?: () => Promise<string | null>, lyckat?: string): Promise<void> {
  try {
    await run();
  } catch (err) {
    // Endast "redan avgjort" (not_pending, dubbelklick/gammal flik) är tyst
    // idempotent. ALLA andra verksamhetsfel — även konflikter som "fakturan
    // måste vara bokförd först" eller "redan betald" — måste synas, annars ser
    // Godkänn-knappen död ut och förslaget ligger kvar utan förklaring.
    if (err instanceof BadRequestError || (err instanceof ConflictError && err.code !== 'not_pending') || err instanceof ReferenceNotFoundError) {
      res.redirect(`${redirectTo}?fel=${encodeURIComponent(`Kunde inte utföras: ${err.message}`)}`);
      return;
    }
    if (!(err instanceof ConflictError)) throw err;
    res.redirect((await redanAvgjord?.()) ?? redirectTo);
    return;
  }
  res.redirect(lyckat ?? redirectTo);
}

viewRouter.post('/c/:companyId/approvals/:id/approve', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const approvalId = parseApprovalId(req.params.id);
  await decideApproval(`/app/c/${companyId}/approvals`, res, () =>
    approveAction({ companyId, approverId: userId, approverActor: 'human', approvalId }),
    () => withTenantTransaction(userId, companyId, (c) => beslutsplats(c, companyId, approvalId)));
}));

viewRouter.post('/c/:companyId/approvals/:id/reject', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const approvalId = parseApprovalId(req.params.id);
  const skal = safeText(300).optional().safeParse((req.body as { skal?: unknown } | undefined)?.skal || undefined);
  if (!skal.success) {
    res.redirect(`/app/c/${companyId}/approvals?fel=${encodeURIComponent('Skälet kunde inte läsas — högst 300 tecken, utan styrtecken.')}`);
    return;
  }
  await decideApproval(`/app/c/${companyId}/approvals`, res, () =>
    rejectApproval({ companyId, approverId: userId, approverActor: 'human', approvalId, skal: skal.data }),
    () => withTenantTransaction(userId, companyId, (c) => beslutsplats(c, companyId, approvalId)));
}));

// Team & roller. Alla medlemmar ser rostern; ägare/admin ser hanteringskontroller.
const roleOptions = (current: string): Raw => html`${(['admin', 'member', 'contractor'] as const).map((r) => html`<option value="${r}"${r === current ? html` selected` : ''}>${roleLabel(r)}</option>`)}`;
viewRouter.get('/c/:companyId/team', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const { name, body } = await withTenantTransaction(userId, companyId, async (client, role) => {
    const company = await loadCompany(client, companyId);
    const members = await listMembers(client, companyId, userId);
    const canManage = role === 'owner' || role === 'admin';
    const b = html`<div class="page-head"><div>${eyebrow('Team')}<h1>Medlemmar & roller</h1>
        <p class="lede">Vem har åtkomst till ${company.name} och med vilken roll. ${canManage ? 'Du kan bjuda in, ändra roll och ta bort medlemmar.' : 'Kontakta en ägare eller admin för att ändra åtkomst.'}</p></div></div>
      <div class="table-wrap"><table><thead><tr><th>Namn</th><th>E-post</th><th>Roll</th>${canManage ? html`<th></th>` : ''}</tr></thead><tbody>
        ${members.map((m) => html`<tr>
          <td>${m.name}${m.is_you ? html` ${chip('Du', 'info')}` : ''}</td>
          <td>${m.email}</td>
          <td>${m.role === 'owner' ? chip('Ägare', 'info') : m.role === 'admin' ? chip('Administratör', 'ok') : m.role === 'contractor' ? chip('Underkonsult', 'warn') : chip('Medlem', 'muted')}</td>
          ${
            canManage
              ? html`<td class="actions">${
                  m.role === 'owner' || m.is_you
                    ? html`<span class="muted" style="font-size:12.5px">—</span>`
                    : html`<form method="post" action="/app/c/${companyId}/team/role" style="display:inline-flex;gap:6px;align-items:center">
                        <input type="hidden" name="user_id" value="${m.user_id}">
                        <select name="role" class="input input--sm">${roleOptions(m.role)}</select>
                        <button class="btn btn--ghost btn--sm" type="submit">Spara</button></form>
                      <form method="post" action="/app/c/${companyId}/team/remove" style="display:inline" onsubmit="">
                        <input type="hidden" name="user_id" value="${m.user_id}">
                        <button class="btn btn--ghost btn--sm" type="submit">Ta bort</button></form>`
                }</td>`
              : ''
          }</tr>`)}
        </tbody></table></div>
      ${
        canManage
          ? html`<div class="panel" style="margin-top:16px"><div class="panel__head"><h2>Bjud in medlem</h2></div>
              <div class="panel__body" style="padding:14px 16px">
                <p class="muted" style="font-size:12.5px;margin-bottom:10px">Användaren måste redan ha ett konto. Inbjudan via e-postlänk till nya användare kräver e-postutskick (byggs i e-post/notiser-fasen). <strong>Underkonsult</strong> ser bara de projekt hen tilldelats — aldrig fakturor, löner eller bokföring.</p>
                <form method="post" action="/app/c/${companyId}/team/invite" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                  <input class="input" type="email" name="email" placeholder="namn@exempel.se" required style="min-width:240px">
                  <select name="role" class="input">${roleOptions('member')}</select>
                  <button class="btn btn--primary" type="submit">Bjud in</button></form></div></div>`
          : ''
      }`;
    return { name: company.name, body: b };
  });
  res.type('html').send(layout({ title: 'Team', companyId, companyName: name, active: 'team', body }).value);
}));

const TeamActionSchema = z.object({ user_id: UuidSchema, role: z.enum(['admin', 'member', 'contractor']).optional() });
function teamRedirect(companyId: string, res: import('express').Response, run: () => Promise<unknown>): Promise<void> {
  // Konflikter (sista ägaren, redan medlem) är begripliga tillstånd → tillbaka till
  // teamsidan snarare än felsida. Behörighetsfel (403/404) bubblar upp.
  return run().then(() => { res.redirect(`/app/c/${companyId}/team`); }, (err) => {
    if (err instanceof ConflictError || err instanceof BadRequestError) { res.redirect(`/app/c/${companyId}/team`); return; }
    throw err;
  });
}

viewRouter.post('/c/:companyId/team/invite', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const email = z.string().email().max(254).parse((req.body as { email?: unknown }).email);
  const role = z.enum(['admin', 'member', 'contractor']).parse((req.body as { role?: unknown }).role);
  await teamRedirect(companyId, res, () =>
    withTenantTransaction(userId, companyId, (client, actorRole) => inviteMember(client, companyId, actorRole, userId, email, role)));
}));

viewRouter.post('/c/:companyId/team/role', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const input = TeamActionSchema.parse(req.body);
  await teamRedirect(companyId, res, () =>
    withTenantTransaction(userId, companyId, (client, actorRole) => setMemberRole(client, companyId, actorRole, userId, input.user_id, input.role ?? 'member')));
}));

viewRouter.post('/c/:companyId/team/remove', page(async (req, res) => {
  assertSameOrigin(req);
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const input = TeamActionSchema.parse(req.body);
  await teamRedirect(companyId, res, () =>
    withTenantTransaction(userId, companyId, (client, actorRole) => removeMember(client, companyId, actorRole, userId, input.user_id)));
}));

// Lön & HR: anställda och lönebesked. Ingen arbetsgivardeklaration (AGI) till
// Skatteverket — det är utanför scope; systemet beräknar och bokför lönen.
viewRouter.get('/c/:companyId/payroll', pageFor('payroll', 'Lön', async (client, companyId) => {
  const employees = await listEmployees(client, companyId, {});
  const payslips = await listPayslips(client, companyId, {});
  // K3: bilagda dokument (lönespec-PDF m.m.) per lönebesked.
  const docs = await listDocuments(client, companyId, { entityType: 'payslip' });
  const docsBySlip = new Map<string, typeof docs>();
  for (const d of docs) {
    const list = docsBySlip.get(d.entity_id) ?? [];
    list.push(d);
    docsBySlip.set(d.entity_id, list);
  }
  // Redovisningsperioder med lönebesked (för AGI-generering), nyast först.
  const periods = [...new Set(payslips.map((p) => p.period as string))].sort().reverse();
  const agi = periods[0] ? await agiDeclaration(client, companyId, periods[0]) : null;
  return html`<div class="page-head"><div>${eyebrow('Lön')}<h1>Lön & personal</h1>
      <p class="lede">Anställda och lönebesked. Systemet beräknar brutto, preliminärskatt och arbetsgivaravgift och bokför lönen. Arbetsgivardeklaration (AGI) genereras som fil för egen uppladdning till Skatteverket.</p></div></div>
    <h2>Anställda</h2>
    ${
      employees.length === 0
        ? html`<p class="muted">Inga anställda ännu. Lägg till via AI-assistenten eller <span class="code">create_employee</span>.</p>`
        : html`<div class="table-wrap"><table><thead><tr><th>Namn</th><th>E-post</th><th class="num">Månadslön</th><th class="num">Skatt</th><th>Anställning</th><th>Status</th></tr></thead><tbody>
            ${employees.map((e) => html`<tr><td>${e.name as string}</td><td>${(e.email as string) ?? ''}</td>
              <td class="num">${amount(e.monthly_salary_ore as number)}</td><td class="num">${String(e.tax_rate)} %</td>
              <td>${e.employment_type as string}</td><td>${e.active ? chip('Aktiv', 'ok') : chip('Avslutad', 'muted')}</td></tr>`)}
          </tbody></table></div>`
    }
    <h2 style="margin-top:20px">Lönebesked</h2>
    ${
      payslips.length === 0
        ? html`<p class="muted">Inga lönebesked ännu.</p>`
        : html`<div class="table-wrap"><table><thead><tr><th>Period</th><th>Anställd</th><th>Utbet.datum</th><th class="num">Brutto</th><th class="num">Skatt</th><th>Skattekälla</th><th class="num">Netto</th><th class="num">Arb.avgift</th><th>Status</th><th>Dokument</th></tr></thead><tbody>
            ${payslips.map((p) => html`<tr><td class="code">${p.period as string}</td><td>${p.employee_name as string}</td>
              <td class="code">${(p.payment_date as string) ?? ''}</td>
              <td class="num">${amount(p.gross_ore as number, { unit: false })}</td>
              <td class="num">${amount(p.tax_ore as number, { unit: false })}</td>
              <td>${p.tax_source === 'table30' ? 'Tabell 30' : p.tax_source === 'manual' ? 'Jämkning' : p.tax_source === 'historical' ? 'Historiskt avdrag' : 'Platt sats'}</td>
              <td class="num">${amount(p.net_ore as number, { unit: false })}</td>
              <td class="num">${amount(p.employer_contribution_ore as number, { unit: false })}</td>
              <td>${statusChip(String(p.status))}</td>
              <td>${(docsBySlip.get(p.id as string) ?? []).map((d) => html`<a href="/app/c/${companyId}/documents/${d.file_id}/download" title="${d.original_name}">📎 PDF</a> `)}
                ${docsBySlip.has(p.id as string) ? '' : html`<span class="muted">—</span>`}</td></tr>`)}
          </tbody></table></div>`
    }
    ${agi ? html`<h2 style="margin-top:22px">Arbetsgivardeklaration (AGI)</h2>
      <div class="empty" style="text-align:left;padding:12px 14px">${chip('Beräknat underlag — ingen digital inlämning', 'warn', '!')} <span class="muted">${agi.disclaimer}</span></div>
      <div class="kpi-grid">
        ${kpiCell('Period', html`${agi.period}`)}
        ${kpiCell('Avdragen skatt', amount(agi.summary.employee_tax_total_ore))}
        ${kpiCell('Arbetsgivaravgifter', amount(agi.summary.employer_contribution_total_ore))}
        ${kpiCell('Att betala', amount(agi.summary.to_pay_total_ore))}
      </div>
      <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>Spec.nr</th><th>Anställd</th><th class="num">Kontant ersättning</th><th class="num">Avdragen skatt</th></tr></thead><tbody>
        ${agi.individuals.map((i) => html`<tr><td class="code">${String(i.spec_no).padStart(3, '0')}</td><td>${i.employee_name}</td>
          <td class="num">${amount(i.gross_ore, { unit: false })}</td><td class="num">${amount(i.tax_ore, { unit: false })}</td></tr>`)}
      </tbody></table></div>
      <h3 style="margin-top:14px">Ladda ner AGI-fil (XML) per period</h3>
      <div class="actions">${periods.map((per) => html`<a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/payroll/agi.xml?period=${per}">AGI ${per}</a> `)}</div>
      <h3 style="margin-top:16px">KU10 kontrolluppgifter (årsvis)</h3>
      <p class="muted" style="font-size:12.5px">KU10 används i vissa fall (t.ex. utländsk arbetsgivare med socialavgiftsavtal) — för vanliga anställda lämnas löneuppgifter månadsvis via AGI ovan. KU10 innehåller inte avdragen skatt.</p>
      <div class="actions">${[...new Set(periods.map((p) => p.slice(0, 4)))].map((y) => html`<a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/payroll/ku10.xml?year=${y}">KU10 ${y}</a> `)}</div>` : ''}`;
}));

// Fas D1: AGI-filnedladdning (XML) för en period. Beräknat underlag; ingen digital inlämning.
viewRouter.get('/c/:companyId/payroll/agi.xml', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).parse(req.query.period);
  const now = new Date();
  const out = await withTenantTransaction(userId, companyId, async (client) => {
    await loadCompany(client, companyId);
    return generateAgiXml(client, companyId, period, { createdIso: now.toISOString().slice(0, 19) });
  });
  res.type('application/xml; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="${out.filename}"`)
    .send(out.xml);
}));

// Fas D3: KU10-filnedladdning (XML) för ett inkomstår. Beräknat underlag.
viewRouter.get('/c/:companyId/payroll/ku10.xml', page(async (req, res) => {
  const userId = getUserId(req);
  const companyId = parseCompanyId(req.params.companyId);
  const year = z.coerce.number().int().min(2000).max(2100).parse(req.query.year);
  const now = new Date();
  const out = await withTenantTransaction(userId, companyId, async (client) => {
    await loadCompany(client, companyId);
    return generateKu10Xml(client, companyId, year, { createdIso: now.toISOString().slice(0, 19) });
  });
  res.type('application/xml; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="${out.filename}"`)
    .send(out.xml);
}));

// Migration/import: SIE-fil (konton + verifikat) och bank-CSV. Live bankkoppling
// (PSD2) är utanför scope — detta är manuell filimport.
viewRouter.get('/c/:companyId/import', pageFor('import', 'Import', async (client, companyId, req) => {
  const fys = await client.query<{ id: string; label: string }>(
    'SELECT id, label FROM fiscal_years WHERE company_id = $1 ORDER BY start_date DESC', [companyId],
  );
  const fyParam = typeof req.query.fy === 'string' ? req.query.fy : null;
  const valtAr = fyParam && fys.rows.some((f) => f.id === fyParam) ? fyParam : fys.rows[0]?.id;
  const koposter = await listaVantandeKoposter(client, companyId, ['import_sie']);
  const vantande = koposter.find((post) => Object.hasOwn(post.input, 'fiscal_year_id') && post.input.fiscal_year_id === valtAr);
  const locked = (await listFiscalYears(client, companyId)).find((f) => f.id === valtAr)?.is_locked;
  const txns = await listBankTransactions(client, companyId, {});
  return html`${felNotis(req)}<div class="page-head"><div>${eyebrow('Import')}<h1>Migration & import</h1>
      <p class="lede">Flytta in bokföring från ett annat system (SIE) eller läs in kontohändelser från en bank-CSV. En live bankkoppling (PSD2) ingår inte — detta är filimport.</p></div></div>
    <div class="panel"><div class="panel__head"><h2>SIE-import</h2><span class="muted" style="font-size:12.5px">kräver godkännande</span></div><div class="panel__body" style="padding:14px 16px">
      <div class="page-head" style="padding-bottom:0"><div>${eyebrow('Välj räkenskapsår')}</div>
        <div class="actions">${fys.rows.map((f) => html`<a class="btn ${f.id === valtAr ? 'btn--primary' : 'btn--ghost'} btn--sm" href="/app/c/${companyId}/import?fy=${f.id}">${f.label}</a> `)}</div></div>
      <p class="muted" style="font-size:12.5px;margin-bottom:8px">Klistra in innehållet i en SIE4-fil. Importen läggs som ett förslag i Att göra. När du godkänt det skapas kontona, och verifikaten importeras med färska nummer i importserien I (originalnumret bevaras i texten). Debet=kredit krävs.</p>
      ${
        fys.rows.length === 0
          ? html`<p class="muted">Skapa ett räkenskapsår först.</p>`
          : vantande
            ? html`<a href="/app/c/${companyId}/approvals#forslag-${vantande.id}">${statusChip('pending')}</a>`
            : locked
              ? chip('Räkenskapsåret är låst', 'ok', '🔒')
              : html`<form method="post" action="/app/c/${companyId}/import/sie" style="display:grid;gap:10px">
              <input type="hidden" name="fiscal_year_id" value="${valtAr}">
              <label class="field" style="margin:0"><span>SIE-innehåll</span><textarea name="sie_content" rows="8" required style="width:100%;font-family:monospace;font-size:12.5px"></textarea></label>
              <div><button class="btn btn--primary" type="submit">Importera SIE…</button></div></form>`
      }</div></div>
    <div class="panel" id="bank-csv" style="margin-top:14px"><div class="panel__head"><h2>Bank-CSV</h2></div><div class="panel__body" style="padding:14px 16px">
      <p class="muted" style="font-size:12.5px;margin-bottom:8px">Klistra in en CSV med kolumnerna datum, text, belopp (och valfritt saldo). Dubbletter hoppas automatiskt.</p>
      <form method="post" action="/app/c/${companyId}/import/bank" style="display:grid;gap:10px">
        <label class="field" style="margin:0"><span>CSV-innehåll</span><textarea name="csv_content" rows="6" required style="width:100%;font-family:monospace;font-size:12.5px"></textarea></label>
        <div><button class="btn btn--primary" type="submit">Importera bank-CSV</button></div></form></div></div>
    <h2 style="margin-top:18px">Importerade banktransaktioner</h2>
    ${
      txns.length === 0
        ? html`<p class="muted">Inga importerade transaktioner ännu.</p>`
        : html`<div class="table-wrap"><table><thead><tr><th>Datum</th><th>Text</th><th class="num">Belopp</th><th>Avstämd</th></tr></thead><tbody>
            ${txns.map((t) => html`<tr><td class="code">${t.booking_date as string}</td><td>${kapaOrd(t.text as string)}</td>
              <td class="num">${amount(t.amount_ore as number, { unit: false })}</td>
              <td>${
                t.reconciled
                  ? chip('Ja', 'ok')
                  : html`<form method="post" action="/app/c/${companyId}/import/reconcile" style="display:inline"><input type="hidden" name="transaction_id" value="${t.id as string}"><button class="btn btn--ghost btn--sm" type="submit">Markera avstämd</button></form>`
              }</td></tr>`)}
          </tbody></table></div>`
    }`;
}));

// Inga tysta utfall (AD-1, UX K2): formulär- och affärsfel syns på Import.
async function importRedirect(
  req: Request, res: import('express').Response, companyId: string,
  run: (backTo: string) => Promise<void>,
): Promise<void> {
  const fy = UuidSchema.safeParse((req.body as { fiscal_year_id?: unknown } | undefined)?.fiscal_year_id);
  const backTo = `/app/c/${companyId}/import${fy.success ? `?fy=${fy.data}` : ''}`;
  try {
    await run(backTo);
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.redirect(`${backTo}${backTo.includes('?') ? '&' : '?'}fel=${encodeURIComponent(FORM_FEL)}`);
      return;
    }
    if (err instanceof BadRequestError || err instanceof ConflictError) {
      res.redirect(`${backTo}${backTo.includes('?') ? '&' : '?'}fel=${encodeURIComponent(err.message)}`);
      return;
    }
    throw err;
  }
}

viewRouter.post('/c/:companyId/import/sie', urlencoded({ extended: false, limit: '5mb' }), page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  await importRedirect(req, res, companyId, async (backTo) => {
    const b = z.object({ fiscal_year_id: UuidSchema, sie_content: z.string().min(1).max(4_000_000) }).parse(req.body);
    await kontrolleraBokslutsar(getUserId(req), companyId, b.fiscal_year_id);
    kontrolleraSieInnehall(b.sie_content);
    await runViewAction(req, res, companyId, 'import_sie', {
      fiscal_year_id: b.fiscal_year_id, sie_content: b.sie_content,
    }, backTo);
  });
}));

viewRouter.post('/c/:companyId/import/bank', urlencoded({ extended: false, limit: '5mb' }), page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  await importRedirect(req, res, companyId, async (backTo) => {
    const b = z.object({ csv_content: z.string().min(1).max(4_000_000) }).parse(req.body);
    await runViewAction(req, res, companyId, 'import_bank_csv', {
      csv_content: b.csv_content,
    }, backTo);
  });
}));

viewRouter.post('/c/:companyId/import/reconcile', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  await importRedirect(req, res, companyId, async (backTo) => {
    const id = z.string().uuid().parse((req.body as { transaction_id?: unknown } | undefined)?.transaction_id);
    await runViewAction(req, res, companyId, 'reconcile_bank_transaction', {
      transaction_id: id, reconciled: true,
    }, backTo);
  });
}));

// Hela revisionsloggen (keyset-paginerad).
viewRouter.get('/c/:companyId/audit', pageFor('audit', 'Revisionslogg', async (client, companyId) => {
  const rows = await client.query<{ occurred_at: string; user_id: string | null; action: string; entity_type: string | null; entity_id: string | null }>(
    `SELECT occurred_at::text, user_id, action, entity_type, entity_id FROM audit_log
     WHERE company_id = $1 ORDER BY id DESC LIMIT 200`,
    [companyId],
  );
  return html`<div class="page-head"><div>${eyebrow('Revisionslogg')}<h1>Revisionslogg</h1>
      <p class="lede">Senaste 200 händelserna. Loggen är oföränderlig (append-only) — den kan bara skrivas till, aldrig ändras.</p></div></div>
    ${
      rows.rows.length === 0
        ? html`<div class="empty"><div class="big">Tom logg</div>Åtgärder loggas här allteftersom de sker.</div>`
        : html`<div class="log">${rows.rows.map((e) => html`<div class="log-row">
            <div class="log-when">${e.occurred_at.replace('T', ' ').slice(0, 19)}</div>
            <div class="log-what"><span class="code">${e.action}</span>${
              e.entity_type ? html`<span class="muted">${e.entity_type} ${(e.entity_id ?? '').slice(0, 8)}</span>` : ''
            }</div></div>`)}</div>`
    }`;
}));

// ---------------------------------------------------------------------------
// Min sida (beställning 9/11: "Min sida byggs nu och ersätter Påminnelser").
//
// Davids att-göra-yta. EN källa: CRM-åtagandena. Sidan läser dem, och
// avbockning går genom samma handgrepp som Åtaganden-sidan
// (set_crm_commitment_status via runViewAction) — ingen synk, inget andra
// system. Mobil först: kort, stora knappar, inga skript (CSP script-src 'none').
//
// Grupperna är räknade, inte lagrade: Idag = förfallet + i dag, sedan veckan,
// senare, utan datum. Uppskjutet (snoozed_until > i dag) ligger utanför Idag
// tills dagen kommer. Väntar på = det andra lovat oss (they_owe).
// ---------------------------------------------------------------------------

/** Första meningen, högst 140 tecken — kortets rubrik. Resten finns under "Mer". */
function minRubrik(body: string): string {
  const ren = body.replace(/\\"/g, '"').replace(/\s+/g, ' ').trim();
  const forsta = ren.split(/(?<=[.!?])\s/)[0] ?? ren;
  const kort = forsta.length > 140 ? `${forsta.slice(0, 137).trimEnd()}…` : forsta;
  return kort.replace(/[.:]$/, '');
}

/** Länkar till underlaget: mejltråden ur source_ref och webbadresser i texten. */
function minUnderlag(c: Record<string, unknown>): { href: string; label: string }[] {
  const ut: { href: string; label: string }[] = [];
  const ref = typeof c.source_ref === 'string' ? c.source_ref : '';
  const gm = /^gmail:([0-9a-f]+)/i.exec(ref);
  // Gruppen är obligatorisk i uttrycket, så en träff bär alltid id:t.
  if (gm) ut.push({ href: gmailAdress(gm[1]!), label: 'Mejltråden' });
  const body = typeof c.body === 'string' ? c.body : '';
  const sett = new Set<string>();
  for (const m of body.matchAll(/https:\/\/[^\s)"'<>\]]+/g)) {
    const u = m[0].replace(/[.,;]+$/, '');
    if (sett.has(u)) continue;
    sett.add(u);
    const label = u.includes('docs.google.com/document') ? 'Dokument'
      : u.includes('docs.google.com/spreadsheets') ? 'Kalkylark'
        : u.includes('docs.google.com/presentation') ? 'Presentation'
          : u.includes('mail.google.com') ? 'Mejl'
            : u.includes('calendar.google.com') ? 'Kalender'
              : u.includes('claude.ai/') ? 'Underlag (Claude)'
                : 'Länk';
    ut.push({ href: u, label });
    if (ut.length >= 4) break;
  }
  return ut;
}

const MIN_KORTID = (id: string): string => id.slice(0, 8);

/** Snabbrutans val för «Privat (<förnamn>)» innan den finns. Ett ord, aldrig ett id. */
const PRIVAT_INTERN_VAL = 'privat-intern';

/**
 * Krav 9 (beställningen 9/11): privata ärenden med ekonomisk koppling, som
 * elavtalet, kan länka till hushållets budget på /privat — men ingen
 * dubbelregistrering. Kopplingen här är rollen: ett privat ärende hos en
 * organisation som är leverantör till dig. Ytan /privat ligger i Hermes, på
 * samma ingång som vyn (märket i sidhuvudet länkar till /), och ingenting kopieras
 * dit eller därifrån: länken är hela kopplingen.
 */
function harHushallskoppling(c: Record<string, unknown>): boolean {
  return c.sfar === 'privat' && c.organization_roll === 'leverantor';
}

function minKort(companyId: string, c: Record<string, unknown>, idag: string, back: string): Raw {
  const id = c.id as string;
  const body = (c.body as string) ?? '';
  const due = (c.due_date as string | null) ?? null;
  const forfallet = due !== null && due < idag;
  const uppskjutet = typeof c.snoozed_until === 'string' && (c.snoozed_until as string) > idag;
  const lankar = minUnderlag(c);
  const vantar = c.direction === 'they_owe';
  return html`<article class="ms-kort${forfallet ? ' ms-kort--sen' : ''}" id="k-${MIN_KORTID(id)}">
    <div class="ms-kort__topp">
      ${vantar ? '' : html`<form method="post" action="/app/c/${companyId}/commitments/${id}/done" class="ms-bock">
        <input type="hidden" name="back" value="${back}">
        <button type="submit" class="ms-bock__knapp" aria-label="Klar" title="Klar — stänger åtagandet i CRM">✓</button>
      </form>`}
      <div class="ms-kort__text">
        <div class="ms-kort__rubrik">${minRubrik(body)}</div>
        <div class="ms-kort__meta">
          <span class="ms-tagg ms-tagg--sfar">${sfarEtikett(c.sfar)}</span>
          ${c.organization_name ? html`<span class="ms-tagg">${c.organization_name as string}</span>` : ''}
          ${due ? html`<span class="ms-tagg${forfallet ? ' ms-tagg--sen' : ''}">${forfallet ? 'förföll ' : ''}${due}</span>` : ''}
          ${uppskjutet ? html`<span class="ms-tagg">uppskjutet t.o.m. ${c.snoozed_until as string}</span>` : ''}
          <span class="ms-id">#${MIN_KORTID(id)}</span>
        </div>
      </div>
    </div>
    <details class="ms-mer"><summary>Mer</summary>
      <p class="ms-body">${body.replace(/\\"/g, '"')}</p>
      <p class="ms-lankar">
        ${lankar.map((l) => html`<a href="${l.href}" target="_blank" rel="noopener">${l.label} ↗</a>`)}
        ${harHushallskoppling(c) ? html`<a href="/privat" target="_blank" rel="noopener">Hushållets budget ↗</a>` : ''}
        ${c.organization_id ? html`<a href="/app/c/${companyId}/relations/${c.organization_id as string}">${(c.organization_name as string) ?? 'Relationen'} →</a>` : ''}
        <span class="muted">${c.source_ref ? String(c.source_ref) : ''}</span>
      </p>
      <div class="ms-knappar">
        ${vantar ? rowAction(`/app/c/${companyId}/commitments/${id}/done`, 'Har kommit', { primary: true, back }) : ''}
        ${rowAction(`/app/c/${companyId}/commitments/${id}/snooze`, 'I morgon', { fields: { days: '1' }, back })}
        ${rowAction(`/app/c/${companyId}/commitments/${id}/snooze`, 'Nästa vecka', { fields: { days: '7' }, back })}
        ${rowAction(`/app/c/${companyId}/commitments/${id}/drop`, 'Stryk', { back })}
      </div>
    </details>
  </article>`;
}

const MIN_STIL = html`<style>
  .ms { max-width: 760px; margin: 0 auto; }
  .ms-ny { display: flex; gap: 8px; flex-wrap: wrap; margin: 10px 0 18px; }
  .ms-ny input[type=text] { flex: 1 1 260px; min-height: 44px; font-size: 16px; padding: 8px 12px; }
  .ms-ny input[type=date], .ms-ny input[type=time], .ms-ny select { min-height: 44px; font-size: 16px; }
  .ms-ny button { min-height: 44px; }
  .ms-sok { display: flex; gap: 8px; margin-bottom: 12px; }
  .ms-sok input { flex: 1; min-height: 40px; font-size: 16px; padding: 6px 10px; }
  .ms-filter { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; }
  .ms-filter a { font-size: 13px; padding: 4px 10px; border: 1px solid var(--line, #ddd); border-radius: 999px; text-decoration: none; color: inherit; }
  .ms-filter a.on { background: var(--ink, #222); color: var(--paper, #fff); }
  .ms-grupp { margin: 18px 0 6px; font-size: 13px; letter-spacing: .06em; text-transform: uppercase; opacity: .7; }
  .ms-kort { border: 1px solid var(--line, #e3e3e3); border-radius: 12px; padding: 10px 12px; margin: 8px 0; background: var(--card, transparent); }
  .ms-kort--sen { border-left: 4px solid #c0392b; }
  .ms-kort__topp { display: flex; gap: 12px; align-items: flex-start; }
  .ms-bock { margin: 0; }
  .ms-bock__knapp { width: 44px; height: 44px; border-radius: 50%; border: 2px solid currentColor; background: transparent; font-size: 20px; cursor: pointer; opacity: .55; }
  .ms-bock__knapp:hover, .ms-bock__knapp:focus { opacity: 1; }
  .ms-kort__text { flex: 1; min-width: 0; }
  .ms-kort__rubrik { font-size: 16px; line-height: 1.35; }
  .ms-kort__meta { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; align-items: center; }
  .ms-tagg { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: rgba(127,127,127,.14); }
  .ms-tagg--sfar { font-weight: 600; }
  .ms-tagg--sen { background: rgba(192,57,43,.15); color: #c0392b; }
  .ms-id { font-size: 12px; opacity: .55; font-family: ui-monospace, monospace; }
  .ms-mer summary { cursor: pointer; font-size: 13px; opacity: .7; margin-top: 6px; }
  .ms-body { white-space: pre-wrap; font-size: 14px; }
  .ms-lankar { display: flex; gap: 12px; flex-wrap: wrap; font-size: 14px; }
  .ms-knappar { display: flex; gap: 6px; flex-wrap: wrap; }
  .ms-knappar form { margin: 0; }
  .ms-knappar .btn { min-height: 40px; }
  details.ms-sektion > summary { cursor: pointer; }
</style>`;

viewRouter.get('/c/:companyId/min-sida', pageFor('min-sida', 'Min sida', async (client, companyId, req) => {
  const idag = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
  const vecka = new Date(Date.now() + 7 * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().replace(/^#/, '') : '';
  const org = typeof req.query.org === 'string' ? req.query.org : '';
  // Krav 7 i beställningen 9/11: privat och företag i EN lista, filtret gäller
  // samma lista. Standard är alla.
  const sfar = sfarFilterFran(req.query.sfar);
  // En arbetslista över alla öppna löften, som åtagandevyn: brytaren för
  // obekräftade AI-löften (FR-39, fråga 13 b) gäller Idag och kön.
  const oppna = await listCommitments(client, companyId, { status: 'open', include_unconfirmed_ai: true });
  const alla = sfar === 'alla' ? oppna : oppna.filter((c) => c.sfar === sfar);
  const orgerI = (lista: Record<string, unknown>[]) => [...new Map(lista
    .filter((c) => c.organization_id && c.direction === 'we_owe')
    .map((c) => [c.organization_id as string, (c.organization_name as string) ?? '—'])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1], 'sv'));
  // Snabbrutans "Hör till" erbjuder alla organisationer, oavsett sfärfilter.
  // Filterraden visar bara dem som har något i den valda sfären — och den valda
  // organisationen, så att valet aldrig försvinner ur raden.
  const allaOrgs = orgerI(oppna);
  const orgs = orgerI(alla);
  if (org && !orgs.some(([id]) => id === org)) {
    const vald = allaOrgs.find(([id]) => id === org);
    if (vald) orgs.push(vald);
  }
  const rader = alla.filter((c) => {
    if (org && c.organization_id !== org) return false;
    if (!q) return true;
    return (c.id as string).startsWith(q) || String(c.body ?? '').toLowerCase().includes(q)
      || String(c.organization_name ?? '').toLowerCase().includes(q);
  });
  const vi = rader.filter((c) => c.direction === 'we_owe');
  const de = rader.filter((c) => c.direction === 'they_owe');
  const uppskj = (c: Record<string, unknown>) => typeof c.snoozed_until === 'string' && (c.snoozed_until as string) > idag;
  const due = (c: Record<string, unknown>) => (c.due_date as string | null) ?? null;
  const idagLista = vi.filter((c) => !uppskj(c) && due(c) !== null && due(c)! <= idag);
  // Prioritering v1, samma som morgonnotisen (min_sida_morgon.py): det som
  // förfaller i dag först, sedan det senast förfallna överst.
  idagLista.sort((a, b) => (due(a) === idag ? 0 : 1) - (due(b) === idag ? 0 : 1) || due(b)!.localeCompare(due(a)!));
  const veckan = vi.filter((c) => !uppskj(c) && due(c) !== null && due(c)! > idag && due(c)! <= vecka);
  const senare = vi.filter((c) => !uppskj(c) && due(c) !== null && due(c)! > vecka);
  const utan = vi.filter((c) => !uppskj(c) && due(c) === null);
  const skjutna = vi.filter(uppskj);
  const qs = new URLSearchParams();
  // backToCrm släpper bara igenom [a-z0-9/?=&-]; en fritextsökning med
  // mellanslag följer därför inte med tillbaka efter en avbockning.
  if (q && /^[a-z0-9-]+$/.test(q)) qs.set('q', q);
  if (org) qs.set('org', org);
  if (sfar !== 'alla') qs.set('sfar', sfar);
  const back = `/app/c/${companyId}/min-sida${qs.toString() ? `?${qs.toString()}` : ''}`;
  // Filterlänkarna behåller de andra filtren: sfären följer med vid byte av
  // organisation, och organisationen och sökningen vid byte av sfär. Ett byte av
  // organisation nollställer sökningen, som förut.
  const minLank = (andra: { org?: string; sfar?: SfarFilter }) => {
    const p = new URLSearchParams();
    if (andra.org === undefined && q && /^[a-z0-9-]+$/.test(q)) p.set('q', q);
    const o = andra.org ?? org;
    if (o) p.set('org', o);
    const s = andra.sfar ?? sfar;
    if (s !== 'alla') p.set('sfar', s);
    return `/app/c/${companyId}/min-sida${p.toString() ? `?${p.toString()}` : ''}`;
  };
  const kort = (l: Record<string, unknown>[]) => l.map((c) => minKort(companyId, c, idag, back));
  const internt = allaOrgs.find(([, n]) => /locollabs/i.test(n))?.[0] ?? allaOrgs[0]?.[0] ?? '';
  // Steg 3 (C, krav 5): i Privat-läget är «Privat (<förnamn>)» förvald. Sidan
  // skriver ingenting: finns raden inte än står den som ett val med namnet den
  // får, och snabbrutan skapar den när något läggs där (POST nedan).
  const privatIntern = await lasPrivatIntern(client, companyId);
  const horTill: [string, string][] = [...allaOrgs];
  if (privatIntern.id && !horTill.some(([id]) => id === privatIntern.id)) horTill.push([privatIntern.id, privatIntern.namn]);
  if (!privatIntern.id) horTill.push([PRIVAT_INTERN_VAL, privatIntern.namn]);
  const forval = org || (sfar === 'privat' ? (privatIntern.id ?? PRIVAT_INTERN_VAL) : internt);

  return html`${MIN_STIL}<div class="ms">
    <div class="page-head"><div>${eyebrow('Min sida')}<h1>Det du ska göra</h1>
      <p class="lede">${String(idagLista.length)} i dag · ${String(veckan.length)} i veckan · ${String(de.length)} väntar på andra. Bocka av här, så är det klart i CRM.</p></div>
      <div class="actions"><a class="btn btn--ghost btn--sm" href="/app/c/${companyId}/relations/privata-forslag">Förslag: privata poster →</a></div></div>
    ${felNotis(req)}
    <form method="post" action="/app/c/${companyId}/min-sida/ny" class="ms-ny">
      <input type="hidden" name="back" value="${back}">
      <input type="text" name="text" required maxlength="2000" placeholder="Ny sak att göra…" autocomplete="off">
      <input type="date" name="datum" value="${idag}" aria-label="Datum">
      <input type="time" name="klockslag" aria-label="Klockslag">
      <select name="org" aria-label="Hör till">
        ${horTill.map(([id, n]) => html`<option value="${id}" ${id === forval ? 'selected' : ''}>${n}</option>`)}
      </select>
      <button class="btn btn--primary" type="submit">Lägg till</button>
    </form>
    <form method="get" action="/app/c/${companyId}/min-sida" class="ms-sok">
      ${org ? html`<input type="hidden" name="org" value="${org}">` : ''}
      ${sfar !== 'alla' ? html`<input type="hidden" name="sfar" value="${sfar}">` : ''}
      <input type="search" name="q" value="${q}" placeholder="Sök på ord eller #id">
      <button class="btn btn--ghost btn--sm" type="submit">Sök</button>
    </form>
    ${/* Två filterrader, samma regel som på Åtaganden: det valda är ifyllt
         (.on) och bär aria-current. */ ''}
    <nav class="ms-filter" aria-label="Sfär">
      ${SFARVAL.map(([s, label]) => html`<a href="${minLank({ sfar: s })}" class="${s === sfar ? 'on' : ''}"${
        s === sfar ? html` aria-current="page"` : ''}>${label}</a>`)}
    </nav>
    <nav class="ms-filter" aria-label="Organisation">
      <a href="${minLank({ org: '' })}" class="${org ? '' : 'on'}"${org ? '' : html` aria-current="page"`}>Allt</a>
      ${orgs.map(([id, n]) => html`<a href="${minLank({ org: id })}" class="${id === org ? 'on' : ''}"${
        id === org ? html` aria-current="page"` : ''}>${n}</a>`)}
    </nav>
    <h2 class="ms-grupp">Idag${idagLista.some((c) => due(c)! < idag) ? ' · inkl. förfallet' : ''} (${String(idagLista.length)})</h2>
    ${idagLista.length ? kort(idagLista) : html`<p class="muted">Inget förfaller i dag.</p>`}
    <h2 class="ms-grupp">Den här veckan (${String(veckan.length)})</h2>
    ${veckan.length ? kort(veckan) : html`<p class="muted">Inget mer den här veckan.</p>`}
    ${senare.length ? html`<h2 class="ms-grupp">Senare (${String(senare.length)})</h2>${kort(senare)}` : ''}
    <details class="ms-sektion"><summary class="ms-grupp">Utan datum — någon gång (${String(utan.length)})</summary>${kort(utan)}</details>
    <details class="ms-sektion"><summary class="ms-grupp">Väntar på andra (${String(de.length)})</summary>${kort(de)}</details>
    ${skjutna.length ? html`<details class="ms-sektion"><summary class="ms-grupp">Uppskjutet (${String(skjutna.length)})</summary>${kort(skjutna)}</details>` : ''}
  </div>`;
}));

viewRouter.post('/c/:companyId/min-sida/ny', page(async (req, res) => {
  assertSameOrigin(req);
  const companyId = parseCompanyId(req.params.companyId);
  const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  const datum = typeof b.datum === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.datum) ? b.datum : undefined;
  const privatIntern = b.org === PRIVAT_INTERN_VAL;
  const orgId = typeof b.org === 'string' && /^[0-9a-f-]{36}$/i.test(b.org) ? b.org : undefined;
  const back = backToCrm(req, companyId, 'min-sida');
  if (!text || (!orgId && !privatIntern)) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent('Skriv vad som ska göras och välj vad det hör till.')}`);
    return;
  }
  // Story 10.6: ett klockslag är väggtid i Stockholm och skickas som due_at, så
  // att åtgärden och tjänsten sätter datumet ur det. Tomt klockslag sparar raden
  // som förut; ett utan datum, med fel form eller som inte finns vägras.
  const klockslag = typeof b.klockslag === 'string' ? b.klockslag.trim() : '';
  const dueAt = klockslag && datum ? dueAtFromLocal(datum, klockslag) : undefined;
  if (klockslag && !dueAt) {
    res.redirect(`${back}${back.includes('?') ? '&' : '?'}fel=${encodeURIComponent('Klockslaget kräver ett datum och anges som TT:MM.')}`);
    return;
  }
  // «Privat (<förnamn>)» skapas första gången något läggs där (steg 3, C), av
  // samma åtgärd och i samma transaktion som åtagandet (privat_intern).
  await runViewAction(req, res, companyId, 'record_crm_commitment', {
    ...(privatIntern ? { privat_intern: true } : { organization_id: orgId }),
    direction: 'we_owe',
    body: text,
    ...(dueAt ? { due_at: dueAt } : datum ? { due_date: datum } : {}),
    occurred_at: new Date().toISOString(),
    source_system: 'manual',
    source_ref: `min-sida:${randomUUID()}`,
  }, back);
}));
