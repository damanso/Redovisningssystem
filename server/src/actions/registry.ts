import { KontraktsmanifestSchema } from '../lib/kontraktsluckor.js';
import { BASELINEKOLUMNER } from '../lib/baselinekolumner.js';
import { TILLAGGSORSAK_MAX } from '../lib/scopeavgorande.js';
import type { PoolClient } from 'pg';
import type { CompanyRole } from '../db/tx.js';
import type { Actor } from '../http/middleware/authenticate.js';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { AccountNumberSchema, BankgiroSchema, CustomerNumberSchema, EmailSchema, IsoDateSchema, IsoDateTimeSchema, OreSchema, safeText, UuidSchema, VatRateSchema } from '../lib/validation.js';
import {
  confirmCrmValue, getOrganization, getRetention, listCommitments, listOrganizations, listPeople, logContact,
  purgeCrmData, recordCommitment, recordInteraction, updateInteraction, updateCommitment, setCommitmentStatus, setRelationNudge, setRetention,
  snoozeCommitment, upsertOrganization, upsertPerson,
} from '../services/crmRelations.js';
import { sourceForActor } from '../services/crmProvenance.js';
import { acceptNameVariant, rejectNameVariant, mergeOrganizations, mergePeople, removeOrganizationNameAlias, searchCrm } from '../services/crmMerge.js';
import { CONTRACT_ROLES, linkPersonContract, unlinkPersonContract } from '../services/crmContractRoles.js';
import { contactSuggestions, INCLUDE_UNCONFIRMED_AI_COMMITMENTS, relationState, silenceReport, todayView } from '../services/crmDerivations.js';
import { ingestCrmEvents } from '../services/crmIngest.js';
import { openDeals, syncDealSnapshot, DEAL_STAGES, type DealSnapshotInput } from '../services/crmDeals.js';
import { isThreadFilter, isThreadTime, relationThread, type ThreadKind } from '../services/crmThread.js';
import { addContact, addNote, getPartyCrm, listContacts, listNotes, setTags, upsertContact } from '../services/crm.js';
import { ORG_ROLLER, SFARER, SFARFILTER, type SfarFilter } from '../services/crmSfar.js';
import { setCrmSfar } from '../services/crmSfarByte.js';
import { privataForslag, sakerstallPrivatIntern } from '../services/crmPrivat.js';
const PartyTypeSchema = z.enum(['customer', 'supplier']);
// Privat och företag i samma CRM (beställning 9/11). Skrivverktygen tar en sfär,
// läsverktygen ett filter där 'alla' är standard: utelämnat ger samma svar som förr.
const SfarSchema = z.enum(SFARER);
const SfarFilterSchema = z.enum(SFARFILTER);
const OrgRollSchema = z.enum(ORG_ROLLER);
// Story 9.1 (FR-42): en persons roll i ett uppdrag. Samma indata för att koppla
// och ta bort: kopplingen identifieras av sina tre värden.
const ContractRoleInputSchema = z.object({
  person_id: UuidSchema, contract_id: UuidSchema, role: z.enum(CONTRACT_ROLES),
}).strict();
import { createCustomer, createSupplier, getCustomer, getSupplier, listCustomers, listSuppliers, updateCustomer, updateSupplier } from '../services/parties.js';
import { createInvoice, bookInvoice, getInvoice, listInvoices, recordInvoicePayment } from '../services/invoices.js';
import { bookReceipt, createReceipt, listReceipts } from '../services/receipts.js';
import {
  bekraftaBilaga, hamtaBilagelank, skapaUppladdningsLank,
  MAX_BILAGA_BYTES, TILLATNA_BILAGE_MIME, type BilageMime,
} from '../services/receiptFiles.js';
import { getVoucher, listVouchers, postVoucher, reverseVoucher } from '../services/accounting/vouchers.js';
import { listFiscalYears, setFiscalYearLock } from '../services/accounting/fiscalYears.js';
import { vatReport } from '../services/accounting/vatReport.js';
import { accountsPayableAging, accountsReceivableAging, cashFlow, dashboard, latestFiscalPeriod, liquidityByMonth, liquidityForecast, monthlyRevenue } from '../services/reports.js';
import { bookSupplierInvoice, createSupplierInvoice, listSupplierInvoices, recordSupplierPayment } from '../services/supplierInvoices.js';
import { createRecurringInvoice, listRecurringInvoices, runDueRecurringInvoices, setRecurringActive } from '../services/recurringInvoices.js';
import {
  attachTimeEntryLink, createProject, createTimeEntry, getProject, listProjects, listTimeEntries,
  removeTimeEntryLink, setProjectStatus, updateTimeEntry, TIME_ENTRY_STATUSES,
} from '../services/projects.js';
import {
  arRenBekraftelse, assignContractPart, createContract, getContractUsage, listContracts, skrivBaselineversion, updateContract, upsertContractPart,
} from '../services/contracts.js';
import {
  ContractDraftSchema, createContractFromDraft, extractContractDraftFromFile,
} from '../services/contractExtraction.js';
import { KontraktsdokumentindataSchema, importeraLeveranskontrakt, sattBaseline, skapaUppdrag } from '../services/uppdragImport.js';
import { begarNyBedomning, sattBedomning, sattBedomningsankare, BEDOMNINGSLAGEN } from '../services/uppdragBedomning.js';
import { kopplaGodkannare, lasLeverabelregisterMedGodkannare } from '../services/uppdragGodkannare.js';
import { lasKontraktsyta } from '../services/uppdragKontrakt.js';
import { lasUppdragslage } from '../services/uppdragLage.js';
import { registreraJa, registreraNej, avbojForslag, kompletteraForslag } from '../services/uppdragBeslut.js';
import { TimmarSchema } from '../lib/beslutsunderlag.js';
import {
  AndraBaselineSchema, AvtalsdelFalt, BindaKostnadSchema, DatePrecisionSchema, OrsakSchema, RegistreraUppdragsbeslutSchema,
  kravAndraBaselineForLeverabeldatum, kravPrecisionVidDatum,
} from '../lib/avtalsdelsfalt.js';
import { provaOvrigtKalla, registreraRyms } from '../services/uppdragOvrigt.js';
import { lasUndantag } from '../services/uppdragUndantag.js';
import { skrivUppdragsanteckning } from '../services/uppdragAnteckning.js';
import {
  avgorSignal, eskaleraSignal, lankaTillaggetTillSignal, tandSignal, SIGNALAVGORANDEN, UNDERLAGSSORTER,
} from '../services/uppdragSignal.js';
import { DriveRapportSchema, hamtaDriveKo, rapporteraDriveKopia } from '../services/uppdragReferens.js';
import { bindaKostnad } from '../services/uppdragKostnad.js';
import { SvepIndataSchema, korUppdragssvep } from '../services/uppdragSvep.js';
import {
  DokumentforteckningSchema, lasDokumentforteckning, skrivDokumentforteckning,
} from '../services/uppdragDokument.js';
import {
  GODKANNANDEKANALER, STATUSUTFALL, bekraftaStatusbyte, OVERLAMNINGSHANDLINGAR, godkannLeverabel, paborjaLeverabel,
  registreraRutinstatus, RutinforslagSchema, verkstallRutinforslag,
} from '../services/uppdragStatus.js';
import { kanonisktReferensId, referensFormFel } from '../lib/referens.js';
import { avslutaUppdrag } from '../services/uppdragAvslut.js';
import { contractUsageReport, idleProjectsReport, unbilledTimeReport } from '../services/timeReports.js';
import {
  approveTimeEntries, proposeTimeEntries, APPROVAL_STATUSES, PROPOSAL_SOURCES, PROPOSAL_UNCERTAINTIES,
} from '../services/timeProposals.js';
import { listWorkActors, setWorkActorUser, upsertWorkActor } from '../services/workActors.js';
import { assignProjectActor, listProjectAssignments, unassignProjectActor } from '../services/projectAssignments.js';
import { expenseBreakdown, keyRatios, topCustomers } from '../services/analytics.js';
import { listMembers } from '../services/team.js';
import { listNotifications } from '../services/notifications.js';
import { importSie, parseSie } from '../services/sieImport.js';
import { importBankCsv, listBankTransactions, setBankTransactionReconciled } from '../services/bankImport.js';
import { bookPayrollTax, bookPayslip, createEmployee, createPayslip, listEmployees, listPayslips, payrollYearSummary, recalculateDraftPayslips, setEmployeeActive } from '../services/payroll.js';
import { k2AnnualReport, k2ManagementReport } from '../services/k2.js';
import { runTaxReminders, setOpeningTaxLoss, setVatPeriod, taxOverview } from '../services/taxes.js';
import { taxPlanning } from '../services/taxPlanning.js';
import { bookDepreciation, createFixedAsset, getFixedAsset, listFixedAssets } from '../services/fixedAssets.js';
import { bookCorporateTax, bookPeriodiseringsfond, bookYearResult } from '../services/bokslut.js';
import { addTaxAdjustment, deleteTaxAdjustment, ink2rReport, ink2sReport, listTaxAdjustments, setAccountNonDeductible } from '../services/ink2.js';
import { MAPPABLE_VAT_BOX_CODES, setVatBoxAccounts, vatDeclaration, type VatBoxAccount } from '../services/vatDeclaration.js';
import { generateInk2Sru } from '../services/sruExport.js';
import { generateK2Ixbrl } from '../services/ixbrlExport.js';
import { agiDeclaration, generateAgiXml } from '../services/agi.js';
import { k10Computation, generateK10Sru } from '../services/k10.js';
import { k10Prefill, listK10Computations, saveK10Computation, setK10OpeningAllowance } from '../services/k10Store.js';
import { ecSalesList, generateEcSalesFile } from '../services/ecSalesList.js';
import { ku10Report, generateKu10Xml } from '../services/ku10.js';
import { anonymizeParty } from '../services/gdpr.js';
import { attachDocument, getDocument, listDocuments, type DocumentEntityType } from '../services/documents.js';
import { setCompanyLogo, updateCompanySettings } from '../services/companyLogo.js';
import { getInvoiceNumberSeries, setExternalInvoiceNumbers, setInvoiceNumberSeries } from '../services/invoiceNumbering.js';
import {
  appendixFromTimeEntries, getInvoiceAppendix, setInvoiceAppendixManually,
  type AppendixKind, type AppendixRowInput,
} from '../services/invoiceAppendix.js';
import { APPENDIX_LAYOUTS, createInvoiceFromTime, lasFaktureringsunderlag, type AppendixLayout } from '../services/invoiceFromTime.js';
import { generateAndAttachPayslipPdf } from '../services/payslipPdf.js';
import { deleteDraftInvoice, deleteDraftPayslip, deleteDraftReceipt, deleteDraftSupplierInvoice } from '../services/draftDelete.js';
import { linkVoucher, unlinkVoucher, rejectPaymentMark, suggestVoucherLinks, type LinkableEntityType } from '../services/voucherLinks.js';
import { writeAudit } from '../services/auditService.js';

const LinkableEntityTypeSchema = z.enum(['invoice', 'receipt', 'supplier_invoice', 'payslip']);

const DocumentEntityTypeSchema = z.enum(['payslip', 'invoice', 'receipt', 'supplier_invoice', 'voucher']);

export interface ActionContext {
  client: PoolClient;
  companyId: string;
  // userId = den som faktiskt AUKTORISERAR körningen (begäraren för icke-känsliga,
  // godkännaren för känsliga). Auditloggen kopplas till denna.
  userId: string;
  // Rollen kommer ur medlemskapet i SAMMA transaktion — aldrig ur indata. Bara
  // actions som verkligen skiljer på ägare/admin och medlem läser den.
  role: CompanyRole;
  // Vem som faktiskt skriver: en människa eller AI:t. Avgör INTE behörigheten
  // (den sitter i medlemskapet) utan sanningsanspråket — ett fält som AI:t satt
  // är en gissning, ett fält en människa satt är ett beslut. Se crmProvenance.
  actor: Actor;
  // Köpostens id när ett godkänt förslag verkställs. Valfritt så att
  // befintliga handlers är opåverkade; beslutsspåret kan knytas till mandatet.
  approvalId?: string;
}

// read      = ingen mutation. write = skapar utkast/register (ej pengaflyttande).
// sensitive = pengaflyttande (bokför) eller periodlåsande → kräver mänskligt
//             godkännande innan körning.
export type Sensitivity = 'read' | 'write' | 'sensitive';

export interface ActionDef<I = unknown> {
  name: string;
  title: string;
  // K-6: säger agenten NÄR åtgärden ska anropas. Titeln förblir kort, eftersom
  // vyerna visar den; beskrivningen går bara till manifestet och MCP-verktyget.
  description?: string;
  sensitivity: Sensitivity;
  inputSchema: z.ZodType<I>;
  handler: (ctx: ActionContext, input: I) => Promise<unknown>;
  // Åtgärden får bara köras av en människa: ett agent-anrop avvisas i
  // executeAction innan något skrivs (ingen godkännandepost heller). Skilt från
  // `sensitive`, som köar för godkännande, och från transportlagrets
  // requireHuman — två mekanismer på två lager ska inte heta samma sak.
  kravManniska?: boolean;
  // B-7: baselinefält avvisas med 409 kraver_ny_version före kön och utan
  // mutation. Deklarativt som kravManniska; den gemensamma listan står i lib/.
  kraverNyVersion?: readonly string[];
  // Förslaget räknas av servern och köas bara av svepet: `executeAction` avvisar
  // det med 409 `koas_av_svepet` före kön och utan mutation (Story 1.14).
  // Deklarativt som `kraverNyVersion`.
  koasAvSvepet?: (input: I) => boolean;
  // Rättningsvarv 3b (krav 8): agentens anrop köas för en människas beslut när
  // tjänsten kastar KraverGodkannandeError (före första skrivningen). executeAction
  // rullar då tillbaka och skapar en köpost; en människas anrop körs direkt.
  koasForAgent?: boolean;
  // För sensitive: committa människans beslut före verkställigheten så att
  // ett tekniskt fel aldrig kräver en ny kvittens (B-2, FR-41 punkt 4).
  tvafas?: boolean;
  // Verkställer ett mottaget nej i en egen transaktion, med människans
  // sparade skäl. Anropas aldrig för ett obesvarat eller tekniskt avslut.
  vidAvslag?: (ctx: ActionContext, input: I, skal: string) => Promise<unknown>;
}

function def<I>(d: ActionDef<I>): ActionDef<I> {
  return d;
}

const VAT = VatRateSchema;
const ORE = OreSchema;
const ACCOUNT = AccountNumberSchema;

const InvoiceLine = z
  .object({
    article_id: UuidSchema.optional(),
    description: safeText(300).optional(),
    quantity: z.number().positive().max(1_000_000),
    unit: safeText(20).optional(),
    unit_price_ore: ORE.optional(),
    vat_rate: VAT.optional(),
    revenue_account: ACCOUNT.optional(),
  })
  .strict();

const VoucherLine = z
  .object({
    account_number: ACCOUNT,
    debit_ore: ORE.optional(),
    credit_ore: ORE.optional(),
    description: safeText(200).optional(),
  })
  .strict();

// Avtalsdelens fält (`AvtalsdelFalt`, `DatePrecisionSchema`, `OrsakSchema`) och
// indataschemana för Övrigt-förslagen står i `lib/avtalsdelsfalt.ts` (Story
// 1.14), så att läsvägen och svepets tjänst prövar mot samma schemaobjekt.

/**
 * Orsaken till ett tillägg ur ett scopeavgörande (Story 1.9). Tjänsten lägger
 * prefixet `Tillägg: ` framför (`tillaggsorsak`), och gränsen är så satt att
 * summan alltid ryms i `OrsakSchema` — också när köposten valideras om vid
 * godkännandet.
 */
const TillaggsorsakSchema = safeText(TILLAGGSORSAK_MAX).refine((v) => v.trim().length >= 5, {
  message: 'ange varför baselinen ändras (minst fem tecken)',
});

/**
 * Källhändelsens handling i `registrera_rutinstatus` (Story 14.1): mejlet eller
 * dokumentet, aldrig en adress. Formen prövas redan i schemat, så att en url
 * eller sökväg ger 400 också när regeln hade fällt källhändelsen. Förfiningen
 * sitter här och inte på en variant: `z.discriminatedUnion` tar bara rena
 * objekt som varianter.
 */
const RutinhandlingSchema = z
  .object({
    sort: z.enum(OVERLAMNINGSHANDLINGAR),
    extern_id: safeText(200),
    extern_kalla: safeText(200),
  })
  .strict()
  .superRefine((h, ctx) => {
    const fel = referensFormFel(h.sort, kanonisktReferensId(h.sort, h.extern_id));
    if (fel) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['extern_id'], message: fel });
  });

/**
 * Story 9.2 (FR-42): avtalets godkännare är en person eller styrgruppen, aldrig
 * båda och aldrig ingen. MCP kräver type:"object" på toppnivån, därför ETT
 * objekt med superRefine i stället för z.union (samma form som confirm_crm_value).
 */
const KopplaGodkannareSchema = z
  .object({
    contract_id: UuidSchema,
    godkannare_person_id: UuidSchema.optional(),
    godkannare_ar_styrgruppen: z.literal(true).optional(),
    godkannare_eskalering_person_id: UuidSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ([v.godkannare_person_id !== undefined, v.godkannare_ar_styrgruppen === true].filter(Boolean).length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'ange exakt ett av godkannare_person_id och godkannare_ar_styrgruppen: true',
        path: ['godkannare_person_id'],
      });
    }
  });

// Registret. Varje action är en väldefinierad, schemavaliderad ingång mot
// KÄRNANS tjänster — samma serverpåtvingade regler (RLS, tenant, oföränderlighet)
// som via HTTP-API:t. En AI-agent kan bara det som står här.
// Rättelser får aldrig göra en blank text till ett beslut.
const correctionText = () => safeText(2000).refine((value) => value.trim().length > 0, 'texten får inte vara tom');

export const ACTIONS: readonly ActionDef<never>[] = [
  def({
    name: 'list_customers',
    title: 'Lista kunder',
    sensitivity: 'read',
    inputSchema: z.object({ include_inactive: z.boolean().optional() }).strict(),
    handler: (ctx, i: { include_inactive?: boolean }) =>
      listCustomers(ctx.client, ctx.companyId, { includeInactive: i.include_inactive }),
  }),
  def({
    name: 'list_suppliers',
    title: 'Lista leverantörer',
    sensitivity: 'read',
    inputSchema: z.object({ include_inactive: z.boolean().optional() }).strict(),
    handler: (ctx, i: { include_inactive?: boolean }) =>
      listSuppliers(ctx.client, ctx.companyId, { includeInactive: i.include_inactive }),
  }),
  def({
    name: 'list_invoices',
    title: 'Lista fakturor',
    sensitivity: 'read',
    inputSchema: z.object({ status: safeText(20).optional() }).strict(),
    handler: (ctx, i: { status?: string }) => listInvoices(ctx.client, ctx.companyId, { status: i.status }),
  }),
  def({
    name: 'list_receipts',
    title: 'Lista kvitton',
    sensitivity: 'read',
    inputSchema: z.object({ status: safeText(20).optional() }).strict(),
    handler: (ctx, i: { status?: string }) => listReceipts(ctx.client, ctx.companyId, { status: i.status }),
  }),
  def({
    name: 'get_invoice',
    title: 'Hämta faktura',
    sensitivity: 'read',
    inputSchema: z.object({ invoice_id: UuidSchema }).strict(),
    handler: (ctx, i: { invoice_id: string }) => getInvoice(ctx.client, ctx.companyId, i.invoice_id),
  }),
  def({
    name: 'list_fiscal_years',
    title: 'Lista räkenskapsår',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => listFiscalYears(ctx.client, ctx.companyId),
  }),
  def({
    name: 'list_vouchers',
    title: 'Lista verifikat',
    sensitivity: 'read',
    inputSchema: z.object({
      fiscal_year_id: UuidSchema.optional(), from: IsoDateSchema.optional(), to: IsoDateSchema.optional(),
      source_type: safeText(40).optional(), limit: z.number().int().min(1).max(1000).optional(),
    }).strict(),
    handler: (ctx, i: { fiscal_year_id?: string; from?: string; to?: string; source_type?: string; limit?: number }) =>
      listVouchers(ctx.client, ctx.companyId, { fiscalYearId: i.fiscal_year_id, from: i.from, to: i.to, sourceType: i.source_type, limit: i.limit }),
  }),
  def({
    name: 'link_voucher',
    title: 'Koppla registerpost till befintligt verifikat (baklänkning)',
    sensitivity: 'write',
    // K6: bokför INGENTING nytt — kopplar en importerad/okopplad post till sitt
    // redan bokförda verifikat så reskontran visar rätt bokförd-status.
    // Betalmarkering sker genom link_voucher_and_mark_paid (K5, FR-35).
    inputSchema: z.object({
      entity_type: LinkableEntityTypeSchema,
      entity_id: UuidSchema,
      voucher_id: UuidSchema,
      mark_paid: z.boolean().optional(),
    }).strict(),
    handler: async (ctx, i: { entity_type: LinkableEntityType; entity_id: string; voucher_id: string; mark_paid?: boolean }) => {
      rejectPaymentMark(i.mark_paid);
      return linkVoucher(ctx.client, ctx.companyId, ctx.userId, { entityType: i.entity_type, entityId: i.entity_id, voucherId: i.voucher_id, markPaid: false });
    },
  }),
  def({
    name: 'unlink_voucher',
    title: 'Ta bort baklänkning (motsatsen till link_voucher)',
    sensitivity: 'write',
    // K6: ångrar ENBART kopplingar gjorda via link_voucher (verifieras mot
    // auditloggen). Bokför/raderar inget — posten återgår till utkastläge.
    inputSchema: z.object({
      entity_type: LinkableEntityTypeSchema,
      entity_id: UuidSchema,
    }).strict(),
    handler: (ctx, i: { entity_type: LinkableEntityType; entity_id: string }) =>
      unlinkVoucher(ctx.client, ctx.companyId, ctx.userId, { entityType: i.entity_type, entityId: i.entity_id, resetPayment: false }),
  }),
  // K5 och FR-35: betalfakta via baklänkning går genom kön. Känsligheten
  // är fast per åtgärd (AD-2), som book_invoice_and_register_payment.
  def({
    name: 'link_voucher_and_mark_paid',
    title: 'Koppla faktura till befintligt verifikat och markera betald',
    sensitivity: 'sensitive',
    inputSchema: z.object({
      entity_type: z.enum(['invoice', 'supplier_invoice']),
      entity_id: UuidSchema,
      voucher_id: UuidSchema,
    }).strict(),
    handler: (ctx, i: { entity_type: 'invoice' | 'supplier_invoice'; entity_id: string; voucher_id: string }) =>
      linkVoucher(ctx.client, ctx.companyId, ctx.userId, { entityType: i.entity_type, entityId: i.entity_id, voucherId: i.voucher_id, markPaid: true }),
  }),
  def({
    name: 'unlink_voucher_and_reset_payment',
    title: 'Ta bort baklänkning och betalmarkering från faktura',
    sensitivity: 'sensitive',
    inputSchema: z.object({
      entity_type: z.enum(['invoice', 'supplier_invoice']),
      entity_id: UuidSchema,
    }).strict(),
    handler: (ctx, i: { entity_type: 'invoice' | 'supplier_invoice'; entity_id: string }) =>
      unlinkVoucher(ctx.client, ctx.companyId, ctx.userId, { entityType: i.entity_type, entityId: i.entity_id, resetPayment: true }),
  }),
  def({
    name: 'suggest_voucher_links',
    title: 'Föreslå verifikatkopplingar för okopplade registerposter',
    sensitivity: 'read',
    inputSchema: z.object({
      entity_type: LinkableEntityTypeSchema.optional(),
      from: IsoDateSchema.optional(),
      to: IsoDateSchema.optional(),
    }).strict(),
    handler: (ctx, i: { entity_type?: LinkableEntityType; from?: string; to?: string }) =>
      suggestVoucherLinks(ctx.client, ctx.companyId, { entityType: i.entity_type, from: i.from, to: i.to }),
  }),
  def({
    name: 'set_vat_method',
    title: 'Ställ in momsmetod (faktura-/kontantmetod)',
    sensitivity: 'write',
    inputSchema: z.object({ vat_method: z.enum(['invoice', 'cash']) }).strict(),
    handler: async (ctx, i: { vat_method: 'invoice' | 'cash' }) => {
      await ctx.client.query('UPDATE companies SET vat_method = $2 WHERE id = $1', [ctx.companyId, i.vat_method]);
      await writeAudit(ctx.client, { companyId: ctx.companyId, userId: ctx.userId, action: 'tax.vat_method_set', entityType: 'company', entityId: ctx.companyId, details: { vat_method: i.vat_method } });
      return { vat_method: i.vat_method };
    },
  }),
  def({
    name: 'delete_draft_invoice',
    title: 'Radera fakturautkast (obokat)',
    sensitivity: 'write',
    // K7: oföränderligheten gäller BOKFÖRDA verifikat — ett utkast som aldrig
    // nått huvudboken får raderas (t.ex. registrerat på fel kund). Bokförda
    // poster avvisas (409) och rättas via rättelseverifikat. Auditloggas med
    // snapshot av raden.
    inputSchema: z.object({ invoice_id: UuidSchema }).strict(),
    handler: (ctx, i: { invoice_id: string }) => deleteDraftInvoice(ctx.client, ctx.companyId, ctx.userId, i.invoice_id),
  }),
  def({
    name: 'delete_draft_receipt',
    title: 'Radera kvittoutkast (obokat)',
    sensitivity: 'write',
    inputSchema: z.object({ receipt_id: UuidSchema }).strict(),
    handler: (ctx, i: { receipt_id: string }) => deleteDraftReceipt(ctx.client, ctx.companyId, ctx.userId, i.receipt_id),
  }),
  def({
    name: 'delete_draft_supplier_invoice',
    title: 'Radera leverantörsfakturautkast (obokat)',
    sensitivity: 'write',
    inputSchema: z.object({ supplier_invoice_id: UuidSchema }).strict(),
    handler: (ctx, i: { supplier_invoice_id: string }) => deleteDraftSupplierInvoice(ctx.client, ctx.companyId, ctx.userId, i.supplier_invoice_id),
  }),
  def({
    name: 'delete_draft_payslip',
    title: 'Radera lönebeskedsutkast (obokat)',
    sensitivity: 'write',
    inputSchema: z.object({ payslip_id: UuidSchema }).strict(),
    handler: (ctx, i: { payslip_id: string }) => deleteDraftPayslip(ctx.client, ctx.companyId, ctx.userId, i.payslip_id),
  }),
  def({
    name: 'update_company_settings',
    title: 'Uppdatera bolagsuppgifter (adress, kontakt, betalinfo)',
    sensitivity: 'write',
    // Fälten som faktura-PDF:en använder. Kolumnnamn via allowlist i
    // services/companyLogo.ts — aldrig från indata. Namn/org.nr ingår inte.
    inputSchema: z.object({
      address: safeText(200).optional(), postal_code: safeText(20).optional(), city: safeText(100).optional(),
      email: safeText(200).optional(), phone: safeText(50).optional(), vat_number: safeText(30).optional(),
      bankgiro: safeText(20).optional(), plusgiro: safeText(20).optional(), bank_account: safeText(50).optional(),
      iban: safeText(50).optional(), bic: safeText(20).optional(), website: safeText(200).optional(),
      approved_for_f_tax: z.boolean().optional(),
    }).strict(),
    handler: (ctx, i) => updateCompanySettings(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'get_invoice_number_series',
    title: 'Visa fakturaräknaren (nästa nummer + högsta utställda)',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => getInvoiceNumberSeries(ctx.client, ctx.companyId),
  }),
  def({
    name: 'set_invoice_number_series',
    title: 'Flytta fakturaräknaren framåt (synka med kundserien)',
    // LOC-263: påverkar vilket nummer kundens nästa faktura får — en
    // bokföringsintegritetsåtgärd, därför mänskligt godkännande. Endast framåt.
    sensitivity: 'sensitive',
    inputSchema: z.object({ next_invoice_number: z.number().int().min(1).max(1_000_000) }).strict(),
    handler: (ctx, i: { next_invoice_number: number }) =>
      setInvoiceNumberSeries(ctx.client, ctx.companyId, ctx.userId, i.next_invoice_number),
  }),
  def({
    name: 'set_external_invoice_numbers',
    title: 'Registrera kundens fakturanummer på befintliga fakturor',
    // LOC-263: ändrar numret kunden ser på fakturan — samma vikt som ovan.
    sensitivity: 'sensitive',
    inputSchema: z.object({
      assignments: z.array(z.object({
        invoice_id: UuidSchema,
        external_invoice_number: z.number().int().min(1).max(1_000_000),
      }).strict()).min(1).max(200),
    }).strict(),
    handler: (ctx, i: { assignments: { invoice_id: string; external_invoice_number: number }[] }) =>
      setExternalInvoiceNumbers(ctx.client, ctx.companyId, ctx.userId,
        i.assignments.map((a) => ({ invoiceId: a.invoice_id, externalNumber: a.external_invoice_number }))),
  }),
  def({
    name: 'set_invoice_appendix',
    title: 'Sätt fakturans bilaga (tids-, utläggs- eller kategorispecifikation, sida 2)',
    sensitivity: 'write',
    // Tid som heltal minuter, utlägg som heltal ören — aldrig flyttal.
    // 'category' = kategoribilaga UTAN datum, med timmar och valfritt belopp
    // per rad. entry_date är därför valfritt här; vilken sort som kräver
    // respektive förbjuder datum avgörs i setInvoiceAppendix().
    // En HANDSKRIVEN tidsbilaga går förbi tidrapporteringen och låser ingen
    // tidpost — samma timmar kan faktureras igen i morgon. Den vägen kräver
    // därför ett uttalat undantag med skäl (409 use_create_invoice_from_time);
    // normalvägen är create_invoice_from_time. 'expense'/'category' är orörda.
    inputSchema: z.object({
      invoice_id: UuidSchema,
      kind: z.enum(['time', 'expense', 'category']),
      title: safeText(150).optional(),
      preamble: safeText(400).optional(),
      notes: safeText(800).optional(),
      bypass_time_entries: z.boolean().optional(),
      reason: safeText(300).optional(),
      rows: z.array(z.object({
        entry_date: IsoDateSchema.optional(),
        description: safeText(300),
        minutes: z.number().int().positive().max(100_000).optional(),
        amount_ore: z.number().int().nonnegative().safe().optional(),
      }).strict()).min(1).max(500),
    }).strict(),
    handler: (ctx, i) => setInvoiceAppendixManually(ctx.client, ctx.companyId, ctx.userId, {
      invoiceId: (i as { invoice_id: string }).invoice_id,
      kind: (i as { kind: AppendixKind }).kind,
      title: (i as { title?: string }).title,
      preamble: (i as { preamble?: string }).preamble,
      notes: (i as { notes?: string }).notes,
      rows: (i as { rows: AppendixRowInput[] }).rows,
      bypassTimeEntries: (i as { bypass_time_entries?: boolean }).bypass_time_entries,
      reason: (i as { reason?: string }).reason,
    }),
  }),
  def({
    name: 'get_invoice_appendix',
    title: 'Hämta fakturans bilaga',
    sensitivity: 'read',
    inputSchema: z.object({ invoice_id: UuidSchema }).strict(),
    handler: (ctx, i: { invoice_id: string }) => getInvoiceAppendix(ctx.client, ctx.companyId, i.invoice_id),
  }),
  def({
    name: 'invoice_appendix_from_time_entries',
    title: 'Fyll tidsbilagan ur systemets tidrapportering',
    sensitivity: 'write',
    // Markerar de använda tidsposterna som fakturerade (kan inte dubbelfaktureras).
    inputSchema: z.object({
      invoice_id: UuidSchema,
      project_id: UuidSchema.optional(),
      from: IsoDateSchema,
      to: IsoDateSchema,
      title: safeText(150).optional(),
      preamble: safeText(400).optional(),
    }).strict(),
    handler: (ctx, i: { invoice_id: string; project_id?: string; from: string; to: string; title?: string; preamble?: string }) =>
      appendixFromTimeEntries(ctx.client, ctx.companyId, ctx.userId, {
        invoiceId: i.invoice_id, projectId: i.project_id, from: i.from, to: i.to,
        title: i.title, preamble: i.preamble,
      }),
  }),
  def({
    name: 'create_invoice_from_time',
    title: 'Skapa faktura ur godkänd tid (rader, bilaga och låsning i en transaktion)',
    sensitivity: 'write',
    // Story 2: fakturan, tidsbilagan och låsningen av posterna sker i EN
    // transaktion. Faller något steg blir det ingen faktura alls — en faktura
    // med olåsta tidposter (julifelet) går inte längre att skapa.
    inputSchema: z.object({
      customer_id: UuidSchema,
      project_id: UuidSchema,
      from: IsoDateSchema,
      to: IsoDateSchema,
      invoice_date: IsoDateSchema,
      due_date: IsoDateSchema.optional(),
      reference: safeText(200).optional(),
      our_reference: safeText(200).optional(),
      // Poster människan tagit undan ur just den här faktureringen; de rörs
      // inte alls och ligger kvar som godkänd, ofakturerad tid.
      exclude_entry_ids: z.array(UuidSchema).max(500).optional(),
      title: safeText(150).optional(),
      preamble: safeText(400).optional(),
      // Utelämnad = 'per_datum' (formatet kunderna fått, faktura 0000027).
      // 'per_avtalsdel' ger kategoribilagan ur 0063: en rad per avtalsdel,
      // utan datum.
      appendix_layout: z.enum(APPENDIX_LAYOUTS).optional(),
      // Uttalat ja till att fakturera förbi ett BEKRÄFTAT avtalstak. Utan det
      // svarar faktureringen 409 cap_exceeded; med det skrivs forceringen i
      // auditloggen. Ett obekräftat eller saknat tak spärrar aldrig.
      confirm_over_cap: z.boolean().optional(),
    }).strict(),
    handler: (ctx, i: {
      customer_id: string; project_id: string; from: string; to: string; invoice_date: string;
      due_date?: string; reference?: string; our_reference?: string; exclude_entry_ids?: string[];
      title?: string; preamble?: string; appendix_layout?: AppendixLayout; confirm_over_cap?: boolean;
    }) => createInvoiceFromTime(ctx.client, ctx.companyId, ctx.userId, {
      customerId: i.customer_id, projectId: i.project_id, from: i.from, to: i.to,
      invoiceDate: i.invoice_date, dueDate: i.due_date, reference: i.reference,
      ourReference: i.our_reference, excludeEntryIds: i.exclude_entry_ids,
      title: i.title, preamble: i.preamble, appendixLayout: i.appendix_layout,
      confirmOverCap: i.confirm_over_cap,
    }),
  }),
  def({
    name: 'las_faktureringsunderlag',
    title: 'Faktureringsunderlaget för ett uppdrag: godkända leverabler ur registret',
    sensitivity: 'read',
    // Uppdragsytan Story 4.4 (FR-12): läsning före fakturan; bara godkänd
    // är underlag, inga belopp. Modulen fakturerar aldrig; fakturan skapas
    // med create_invoice_from_time och betalning går genom kön (K5).
    inputSchema: z.object({ project_id: UuidSchema }).strict(),
    handler: (ctx, i: { project_id: string }) => lasFaktureringsunderlag(ctx.client, ctx.companyId, i.project_id),
  }),
  def({
    name: 'set_account_non_deductible',
    title: 'Flagga konto som ej avdragsgillt (räknas med i INK2S 4.3 c)',
    sensitivity: 'write',
    // Kostnader på flaggade konton härleds automatiskt till INK2S ruta 4.3 c —
    // ingen manuell justering behövs. 6072 och 6992 är flaggade från start.
    inputSchema: z.object({
      account_number: z.number().int().min(1000).max(9999),
      non_deductible: z.boolean(),
    }).strict(),
    handler: (ctx, i: { account_number: number; non_deductible: boolean }) =>
      setAccountNonDeductible(ctx.client, ctx.companyId, ctx.userId, i.account_number, i.non_deductible),
  }),
  def({
    name: 'set_company_logo',
    title: 'Sätt bolagets logotyp (visas på faktura-PDF:en)',
    sensitivity: 'write',
    // Bild (png/jpg) som base64 — samma validering som all uppladdning.
    // Komposit-FK:n i 0045 garanterar att logotypen alltid är bolagets egen fil.
    inputSchema: z.object({
      filename: safeText(200),
      content_base64: z.string().min(1).max(15_000_000),
    }).strict(),
    handler: (ctx, i: { filename: string; content_base64: string }) =>
      setCompanyLogo(ctx.client, ctx.companyId, ctx.userId, { filename: i.filename, contentBase64: i.content_base64 }),
  }),
  def({
    name: 'attach_document',
    title: 'Bilägg dokument till en registerpost',
    sensitivity: 'write',
    // Filinnehåll som base64 (pdf/png/jpg, max 10 MB) — valideras mot ändelse
    // OCH magic bytes, lagras med UUID-namn utanför webroten (fileStorage).
    inputSchema: z.object({
      entity_type: DocumentEntityTypeSchema,
      entity_id: UuidSchema,
      filename: safeText(200),
      content_base64: z.string().min(1).max(15_000_000),
      title: safeText(200).optional(),
    }).strict(),
    handler: (ctx, i: { entity_type: DocumentEntityType; entity_id: string; filename: string; content_base64: string; title?: string }) =>
      attachDocument(ctx.client, ctx.companyId, ctx.userId, {
        entityType: i.entity_type, entityId: i.entity_id, filename: i.filename,
        contentBase64: i.content_base64, title: i.title,
      }),
  }),
  def({
    name: 'list_documents',
    title: 'Lista bilagda dokument',
    sensitivity: 'read',
    inputSchema: z.object({ entity_type: DocumentEntityTypeSchema.optional(), entity_id: UuidSchema.optional() }).strict(),
    handler: (ctx, i: { entity_type?: DocumentEntityType; entity_id?: string }) =>
      listDocuments(ctx.client, ctx.companyId, { entityType: i.entity_type, entityId: i.entity_id }),
  }),
  def({
    name: 'get_document',
    title: 'Hämta bilagt dokument (metadata + ev. innehåll)',
    sensitivity: 'read',
    inputSchema: z.object({ document_id: UuidSchema, include_content: z.boolean().optional() }).strict(),
    handler: (ctx, i: { document_id: string; include_content?: boolean }) =>
      getDocument(ctx.client, ctx.companyId, i.document_id, { includeContent: i.include_content }),
  }),
  def({
    name: 'generate_payslip_pdf',
    title: 'Generera lönespecifikation (PDF) och bilägg på lönebeskedet',
    sensitivity: 'write',
    inputSchema: z.object({ payslip_id: UuidSchema }).strict(),
    handler: (ctx, i: { payslip_id: string }) =>
      generateAndAttachPayslipPdf(ctx.client, ctx.companyId, ctx.userId, i.payslip_id, new Date().toISOString().slice(0, 10)),
  }),
  def({
    name: 'get_voucher',
    title: 'Hämta verifikat med rader',
    sensitivity: 'read',
    inputSchema: z.object({ voucher_id: UuidSchema }).strict(),
    handler: (ctx, i: { voucher_id: string }) => getVoucher(ctx.client, ctx.companyId, i.voucher_id),
  }),
  def({
    name: 'vat_report',
    title: 'Momsrapport',
    sensitivity: 'read',
    inputSchema: z.object({ from: IsoDateSchema, to: IsoDateSchema }).strict(),
    handler: (ctx, i: { from: string; to: string }) => vatReport(ctx.client, ctx.companyId, i.from, i.to),
  }),
  def({
    name: 'accounts_receivable_aging',
    title: 'Kundreskontra (åldersanalys)',
    sensitivity: 'read',
    inputSchema: z.object({ as_of: IsoDateSchema.optional() }).strict(),
    handler: (ctx, i: { as_of?: string }) => accountsReceivableAging(ctx.client, ctx.companyId, i.as_of),
  }),
  def({
    name: 'monthly_revenue',
    title: 'Intäkter och kostnader per månad (12 mån)',
    sensitivity: 'read',
    inputSchema: z.object({ as_of: IsoDateSchema.optional() }).strict(),
    // EN OBSERVATIONSTID FÖLJER MED. Serien räknas ur verifikaten i samma
    // stund som frågan ställs, fram till `as_of` (default i dag). Läsaren
    // (Hem) fick förut ingen tid alls och satte sista månadens etikett som
    // observationstid — en periodetikett är inte en tidpunkt. Formen är nu
    // { as_of, months }, samma mönster som reskontrorna och prognosen.
    handler: async (ctx, i: { as_of?: string }) => ({
      as_of: i.as_of ?? new Date().toISOString().slice(0, 10),
      scope: 'bokförda verifikat: kreditsaldo på intäktskonton och debetsaldo på kostnadskonton per verifikationsmånad, de tolv månaderna t.o.m. as_of',
      months: await monthlyRevenue(ctx.client, ctx.companyId, i.as_of),
    }),
  }),
  def({
    // ÖVERSIKTENS TAL, SOM HANDLING. Samma beräkning som /app/c/:id visar —
    // inte en variant av den. Hermes-ytan (Hem) läser den här i stället för
    // att sätta ihop en egen bild ur andra rapporter: "ett korrekt namngivet
    // annat tal är fortfarande ett annat tal" (Astra, 2026-09-13).
    //
    // `scope` säger VAD varje tal omfattar, med producentens egna ord. Utan
    // det måste läsaren gissa om kassan är 1910–1940 (Översikten) eller
    // 1900–1999 (likviditetsprognosen) — och de två är inte samma sak.
    name: 'dashboard',
    title: 'Översiktens tal (samma som /app/c/:id)',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: async (ctx) => {
      const period = await latestFiscalPeriod(ctx.client, ctx.companyId);
      const d = await dashboard(ctx.client, ctx.companyId, period);
      return {
        as_of: d.bank_as_of,
        period,
        scope: {
          receivables_ore: 'bokfört saldo på konto 1510 (kundfordringar), alla verifikationsdatum',
          payables_ore: 'bokfört kreditsaldo på konto 2440 (leverantörsskulder), alla verifikationsdatum, visat positivt',
          bank_ore: 'bokfört saldo på bankkonton 1910, 1920, 1930 och 1940, verifikat daterade till och med bank_as_of (dagens datum i Sverige) — bokföringens tal, inte bankens',
          bank_future_ore: 'bokfört på 1910–1940 med verifikationsdatum efter bank_as_of; ingår inte i bank_ore',
          bank_statement_ore: 'bankens saldo enligt den senast importerade kontoutdragsraden med saldo (bank_statement_date); null utan bankimport med saldo',
          bank_diff_ore: 'bokfört på 1910–1940 per bank_statement_date minus bank_statement_ore; null när banken inte är inläst',
          result_ore: 'bokförda intäkter minus bokförda kostnader — verifikat inom räkenskapsårets period (period ovan)',
          pending_approvals: 'bolagets AI-förslag i kön action_approvals med status pending — kön har ingen utpekad mottagare; den som har tillgång till bolaget avgör',
        },
        ...d,
      };
    },
  }),
  def({
    name: 'list_notifications',
    title: 'Lista dina notiser',
    sensitivity: 'read',
    inputSchema: z.object({ unread_only: z.boolean().optional() }).strict(),
    handler: (ctx, i: { unread_only?: boolean }) => listNotifications(ctx.client, ctx.userId, { unreadOnly: i.unread_only }),
  }),
  def({
    name: 'list_team_members',
    title: 'Lista teammedlemmar och roller',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => listMembers(ctx.client, ctx.companyId, ctx.userId),
  }),
  def({
    name: 'list_fixed_assets',
    title: 'Lista anläggningstillgångar',
    sensitivity: 'read',
    inputSchema: z.object({ status: z.enum(['active', 'disposed']).optional() }).strict(),
    handler: (ctx, i: { status?: 'active' | 'disposed' }) => listFixedAssets(ctx.client, ctx.companyId, { status: i.status }),
  }),
  def({
    name: 'get_fixed_asset',
    title: 'Hämta anläggningstillgång',
    sensitivity: 'read',
    inputSchema: z.object({ fixed_asset_id: UuidSchema }).strict(),
    handler: (ctx, i: { fixed_asset_id: string }) => getFixedAsset(ctx.client, ctx.companyId, i.fixed_asset_id),
  }),
  def({
    name: 'create_fixed_asset',
    title: 'Lägg till anläggningstillgång',
    sensitivity: 'write',
    inputSchema: z.object({
      name: safeText(200), acquisition_date: IsoDateSchema, acquisition_cost_ore: OreSchema,
      useful_life_months: z.number().int().min(1).max(1200), residual_value_ore: OreSchema.optional(),
      asset_account: AccountNumberSchema.optional(), accumulated_depr_account: AccountNumberSchema.optional(),
      depreciation_expense_account: AccountNumberSchema.optional(), notes: safeText(500).optional(),
    }).strict(),
    handler: (ctx, i) => createFixedAsset(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'book_depreciation',
    title: 'Bokför planenlig avskrivning',
    sensitivity: 'sensitive',
    inputSchema: z.object({ fixed_asset_id: UuidSchema, through_date: IsoDateSchema, fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fixed_asset_id: string; through_date: string; fiscal_year_id: string }) =>
      bookDepreciation(ctx.client, ctx.companyId, ctx.userId, i.fixed_asset_id, i.through_date, i.fiscal_year_id),
  }),
  def({
    name: 'book_periodiseringsfond',
    title: 'Bokför avsättning/återföring av periodiseringsfond',
    sensitivity: 'sensitive',
    inputSchema: z.object({ fiscal_year_id: UuidSchema, type: z.enum(['avsattning', 'aterforing']), amount_ore: OreSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string; type: 'avsattning' | 'aterforing'; amount_ore: number }) =>
      bookPeriodiseringsfond(ctx.client, ctx.companyId, ctx.userId, i.fiscal_year_id, i.type, i.amount_ore),
  }),
  def({
    name: 'book_corporate_tax',
    title: 'Bokför årets skatt',
    sensitivity: 'sensitive',
    inputSchema: z.object({ fiscal_year_id: UuidSchema, amount_ore: OreSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string; amount_ore: number }) =>
      bookCorporateTax(ctx.client, ctx.companyId, ctx.userId, i.fiscal_year_id, i.amount_ore),
  }),
  def({
    name: 'book_year_result',
    title: 'Överför årets resultat till eget kapital',
    sensitivity: 'sensitive',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => bookYearResult(ctx.client, ctx.companyId, ctx.userId, i.fiscal_year_id),
  }),
  def({
    name: 'tax_overview',
    title: 'Skatteöversikt (skuld + vägledande deadlines)',
    sensitivity: 'read',
    inputSchema: z.object({ as_of: IsoDateSchema.optional() }).strict(),
    handler: (ctx, i: { as_of?: string }) => taxOverview(ctx.client, ctx.companyId, i.as_of),
  }),
  def({
    name: 'tax_planning',
    title: 'Skattestöd (underskott, periodiseringsfond, optimerad skatt)',
    sensitivity: 'read',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => taxPlanning(ctx.client, ctx.companyId, i.fiscal_year_id),
  }),
  def({
    name: 'set_opening_tax_loss',
    title: 'Ange ingående skattemässigt underskott',
    sensitivity: 'write',
    inputSchema: z.object({ opening_tax_loss_ore: OreSchema }).strict(),
    handler: async (ctx, i: { opening_tax_loss_ore: number }) => {
      await setOpeningTaxLoss(ctx.client, ctx.companyId, ctx.userId, i.opening_tax_loss_ore);
      return { opening_tax_loss_ore: i.opening_tax_loss_ore };
    },
  }),
  def({
    name: 'run_tax_reminders',
    title: 'Skapa skattepåminnelser för kommande deadlines',
    sensitivity: 'write',
    inputSchema: z.object({ as_of: IsoDateSchema.optional(), lead_days: z.number().int().min(1).max(90).optional() }).strict(),
    handler: (ctx, i: { as_of?: string; lead_days?: number }) =>
      runTaxReminders(ctx.client, ctx.companyId, ctx.userId, { asOf: i.as_of, leadDays: i.lead_days }),
  }),
  def({
    name: 'set_vat_period',
    title: 'Ställ in momsredovisningsperiod',
    sensitivity: 'write',
    inputSchema: z.object({ vat_period: z.enum(['monthly', 'quarterly', 'yearly']) }).strict(),
    handler: async (ctx, i: { vat_period: 'monthly' | 'quarterly' | 'yearly' }) => {
      await setVatPeriod(ctx.client, ctx.companyId, ctx.userId, i.vat_period);
      return { vat_period: i.vat_period };
    },
  }),
  def({
    name: 'k2_annual_report',
    title: 'K2-årsredovisning (resultat + balans + noter)',
    sensitivity: 'read',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => k2AnnualReport(ctx.client, ctx.companyId, i.fiscal_year_id),
  }),
  def({
    name: 'k2_management_report',
    title: 'Förvaltningsberättelse (flerårsöversikt, EK, resultatdisposition)',
    sensitivity: 'read',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => k2ManagementReport(ctx.client, ctx.companyId, i.fiscal_year_id),
  }),
  def({
    name: 'vat_declaration',
    title: 'Momsdeklaration (alla rutor 05–49)',
    sensitivity: 'read',
    inputSchema: z.object({ from: IsoDateSchema, to: IsoDateSchema }).strict(),
    handler: (ctx, i: { from: string; to: string }) => vatDeclaration(ctx.client, ctx.companyId, i.from, i.to),
  }),
  def({
    name: 'set_vat_box_accounts',
    title: 'Ställ in konton för momsdeklarationens rutor',
    // Känslig enligt Davids svar 2026-10-16 (FR-19): listan styr vad filen till
    // Skatteverket innehåller, och David godkänner den en gång i Att göra.
    sensitivity: 'sensitive',
    // MCP-spec kräver type:"object" på toppnivån i tools/list — därför ETT objekt
    // med superRefine. Kontonumret är husets AccountNumberSchema och tillåtelselistan
    // för rutorna kommer ur tjänsten, så att ingen regel står i en egen kopia här.
    inputSchema: z
      .object({
        accounts: z.array(z.object({
          account_number: AccountNumberSchema,
          box: z.enum(MAPPABLE_VAT_BOX_CODES),
        }).strict()).max(100),
      })
      .strict()
      .superRefine((v, ctx) => {
        const sedda = new Set<number>();
        for (const a of v.accounts) {
          if (sedda.has(a.account_number)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `konto ${a.account_number} står mer än en gång; ett konto räknas i exakt en ruta`,
              path: ['accounts'],
            });
          }
          sedda.add(a.account_number);
          // Momskontona bär rutorna 10–12, 30–32 och 48 genom sina intervall.
          if (a.account_number >= 2600 && a.account_number <= 2699) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `konto ${a.account_number} är ett momskonto och kan inte stå i kontolistan`,
              path: ['accounts'],
            });
          }
        }
      }),
    handler: (ctx, i: { accounts: VatBoxAccount[] }) =>
      setVatBoxAccounts(ctx.client, ctx.companyId, ctx.userId, i.accounts),
  }),
  def({
    name: 'ink2r_schema',
    title: 'INK2R räkenskapsschema (resultat + balans i deklarationsfält)',
    sensitivity: 'read',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => ink2rReport(ctx.client, ctx.companyId, i.fiscal_year_id),
  }),
  def({
    name: 'agi_declaration',
    title: 'Arbetsgivardeklaration på individnivå (AGI) för en period',
    sensitivity: 'read',
    inputSchema: z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "period anges som 'YYYY-MM'") }).strict(),
    handler: (ctx, i: { period: string }) => agiDeclaration(ctx.client, ctx.companyId, i.period),
  }),
  def({
    name: 'anonymize_party',
    title: 'GDPR: anonymisera personuppgifter på en part (kund/leverantör)',
    sensitivity: 'sensitive',
    inputSchema: z.object({ party_type: PartyTypeSchema, party_id: UuidSchema }).strict(),
    handler: (ctx, i: { party_type: 'customer' | 'supplier'; party_id: string }) =>
      anonymizeParty(ctx.client, ctx.companyId, ctx.userId, i.party_type, i.party_id),
  }),
  def({
    name: 'ku10_report',
    title: 'KU10 kontrolluppgifter (tjänsteinkomst per anställd, inkomstår)',
    sensitivity: 'read',
    inputSchema: z.object({ income_year: z.number().int().min(2000).max(2100) }).strict(),
    handler: (ctx, i: { income_year: number }) => ku10Report(ctx.client, ctx.companyId, i.income_year),
  }),
  def({
    name: 'generate_ku10_file',
    title: 'Generera KU10-fil (XML) för Skatteverket',
    sensitivity: 'read',
    inputSchema: z.object({ income_year: z.number().int().min(2000).max(2100), social_avgiftsavtal: z.boolean().optional() }).strict(),
    handler: (ctx, i: { income_year: number; social_avgiftsavtal?: boolean }) => {
      const now = new Date();
      return generateKu10Xml(ctx.client, ctx.companyId, i.income_year, { createdIso: now.toISOString().slice(0, 19), socialAvgiftsavtal: i.social_avgiftsavtal });
    },
  }),
  def({
    name: 'ec_sales_list',
    title: 'Periodisk sammanställning (EU-försäljning per köpare)',
    sensitivity: 'read',
    inputSchema: z.object({ from: IsoDateSchema, to: IsoDateSchema }).strict(),
    handler: (ctx, i: { from: string; to: string }) => ecSalesList(ctx.client, ctx.companyId, i.from, i.to),
  }),
  def({
    name: 'generate_ec_sales_file',
    title: 'Generera periodisk sammanställning som fil (SKV574008)',
    sensitivity: 'read',
    inputSchema: z.object({
      period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$/, "period 'YYYY-MM' eller 'YYYY-Qn'"),
      contact_name: safeText(35),
      contact_phone: safeText(17),
      contact_email: safeText(254).optional(),
    }).strict(),
    handler: (ctx, i: { period: string; contact_name: string; contact_phone: string; contact_email?: string }) =>
      generateEcSalesFile(ctx.client, ctx.companyId, i.period, { name: i.contact_name, phone: i.contact_phone, email: i.contact_email }),
  }),
  def({
    name: 'k10_computation',
    title: 'K10 — gränsbelopp (3:12) för delägare i fåmansföretag',
    sensitivity: 'read',
    // Tillägg 2: rule krävs för inkomstår ≤ 2025; för 2026+ gäller nya
    // grundbeloppsmodellen (rule ignoreras). spouse_salary_ore = makes/makas
    // kontanta lön (ingår i 50×-taket, makar beräknar gemensamt).
    inputSchema: z.object({
      fiscal_year_id: UuidSchema,
      ownership_permille: z.number().int().min(1).max(1000),
      omkostnadsbelopp_ore: OreSchema,
      saved_allowance_ore: OreSchema,
      owner_salary_ore: OreSchema,
      dividend_ore: OreSchema,
      rule: z.enum(['forenkling', 'huvudregel']).optional(),
      spouse_salary_ore: OreSchema.optional(),
    }).strict(),
    handler: (ctx, i: { fiscal_year_id: string; ownership_permille: number; omkostnadsbelopp_ore: number; saved_allowance_ore: number; owner_salary_ore: number; dividend_ore: number; rule?: 'forenkling' | 'huvudregel'; spouse_salary_ore?: number }) =>
      k10Computation(ctx.client, ctx.companyId, i.fiscal_year_id, i),
  }),
  def({
    name: 'save_k10_computation',
    title: 'Spara K10-beräkning för inkomståret (autofyller nästa års sparade utrymme)',
    sensitivity: 'write',
    inputSchema: z.object({
      fiscal_year_id: UuidSchema,
      ownership_permille: z.number().int().min(1).max(1000),
      omkostnadsbelopp_ore: OreSchema,
      saved_allowance_ore: OreSchema,
      owner_salary_ore: OreSchema,
      dividend_ore: OreSchema,
      rule: z.enum(['forenkling', 'huvudregel']).optional(),
      spouse_salary_ore: OreSchema.optional(),
    }).strict(),
    handler: (ctx, i: { fiscal_year_id: string; ownership_permille: number; omkostnadsbelopp_ore: number; saved_allowance_ore: number; owner_salary_ore: number; dividend_ore: number; rule?: 'forenkling' | 'huvudregel'; spouse_salary_ore?: number }) =>
      saveK10Computation(ctx.client, ctx.companyId, ctx.userId, i.fiscal_year_id, i),
  }),
  def({
    name: 'set_k10_opening_allowance',
    title: 'Mata in historiskt sparat utdelningsutrymme (engångsmigrering, per 2025-12-31)',
    sensitivity: 'write',
    inputSchema: z.object({
      income_year: z.number().int().min(2000).max(2100).optional(),
      saved_to_next_year_ore: OreSchema,
    }).strict(),
    handler: (ctx, i: { income_year?: number; saved_to_next_year_ore: number }) =>
      setK10OpeningAllowance(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'list_k10_computations',
    title: 'Lista sparade K10-beräkningar',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => listK10Computations(ctx.client, ctx.companyId),
  }),
  def({
    name: 'k10_prefill',
    title: 'Autofyll K10-fälten ur systemdata (redigerbara förslag med källa)',
    sensitivity: 'read',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => k10Prefill(ctx.client, ctx.companyId, i.fiscal_year_id),
  }),
  def({
    name: 'generate_k10_sru',
    title: 'Generera K10 SRU-blankett (förenklingsregeln)',
    sensitivity: 'read',
    inputSchema: z.object({
      fiscal_year_id: UuidSchema,
      ownership_permille: z.number().int().min(1).max(1000),
      omkostnadsbelopp_ore: OreSchema,
      saved_allowance_ore: OreSchema,
      owner_salary_ore: OreSchema,
      dividend_ore: OreSchema,
      rule: z.enum(['forenkling', 'huvudregel']),
      owner_name: safeText(100),
      owner_personnummer: z.string().regex(/^\d{6,8}-?\d{4}$/, 'personnummer NNNNNN-NNNN eller NNNNNNNN-NNNN'),
    }).strict(),
    handler: (ctx, i: { fiscal_year_id: string; ownership_permille: number; omkostnadsbelopp_ore: number; saved_allowance_ore: number; owner_salary_ore: number; dividend_ore: number; rule: 'forenkling' | 'huvudregel'; owner_name: string; owner_personnummer: string }) => {
      const now = new Date();
      return generateK10Sru(ctx.client, ctx.companyId, i.fiscal_year_id, i, now.toISOString().slice(0, 10), now.toISOString().slice(11, 19));
    },
  }),
  def({
    name: 'generate_agi_file',
    title: 'Generera AGI-fil (XML) för Skatteverket',
    sensitivity: 'read',
    inputSchema: z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "period anges som 'YYYY-MM'") }).strict(),
    handler: (ctx, i: { period: string }) => {
      const now = new Date();
      return generateAgiXml(ctx.client, ctx.companyId, i.period, { createdIso: now.toISOString().slice(0, 19) });
    },
  }),
  def({
    name: 'generate_k2_ixbrl',
    title: 'Generera iXBRL-årsredovisning (K2) för Bolagsverket',
    sensitivity: 'read',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => generateK2Ixbrl(ctx.client, ctx.companyId, i.fiscal_year_id),
  }),
  def({
    name: 'generate_ink2_sru',
    title: 'Generera SRU-filer för INK2 (INFO.SRU + BLANKETTER.SRU)',
    sensitivity: 'read',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => {
      const now = new Date();
      const date = now.toISOString().slice(0, 10);
      const time = now.toISOString().slice(11, 19);
      return generateInk2Sru(ctx.client, ctx.companyId, i.fiscal_year_id, date, time);
    },
  }),
  def({
    name: 'ink2s_adjustments',
    title: 'INK2S skattemässiga justeringar (bokfört → beskattningsbart)',
    sensitivity: 'read',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => ink2sReport(ctx.client, ctx.companyId, i.fiscal_year_id),
  }),
  def({
    name: 'list_tax_adjustments',
    title: 'Lista manuella skattemässiga justeringar',
    sensitivity: 'read',
    inputSchema: z.object({ fiscal_year_id: UuidSchema }).strict(),
    handler: (ctx, i: { fiscal_year_id: string }) => listTaxAdjustments(ctx.client, ctx.companyId, i.fiscal_year_id),
  }),
  def({
    name: 'add_tax_adjustment',
    title: 'Lägg till skattemässig justering (ej avdragsgill/ej skattepliktig)',
    sensitivity: 'write',
    inputSchema: z.object({
      fiscal_year_id: UuidSchema,
      kind: z.enum(['non_deductible', 'non_taxable']),
      label: safeText(200),
      amount_ore: OreSchema,
    }).strict(),
    handler: (ctx, i: { fiscal_year_id: string; kind: 'non_deductible' | 'non_taxable'; label: string; amount_ore: number }) =>
      addTaxAdjustment(ctx.client, ctx.companyId, ctx.userId, i.fiscal_year_id, i.kind, i.label, i.amount_ore),
  }),
  def({
    name: 'delete_tax_adjustment',
    title: 'Ta bort skattemässig justering',
    sensitivity: 'write',
    inputSchema: z.object({ id: UuidSchema }).strict(),
    handler: (ctx, i: { id: string }) => deleteTaxAdjustment(ctx.client, ctx.companyId, ctx.userId, i.id),
  }),
  def({
    name: 'set_business_description',
    title: 'Sätt verksamhetsbeskrivning (förvaltningsberättelse)',
    sensitivity: 'write',
    // null tömmer beskrivningen (vyns formulär med tomt fält går hit, FR-3).
    inputSchema: z.object({ business_description: safeText(4000).nullable() }).strict(),
    handler: async (ctx, i: { business_description: string | null }) => {
      await ctx.client.query('UPDATE companies SET business_description = $2 WHERE id = $1', [ctx.companyId, i.business_description]);
      return { business_description: i.business_description };
    },
  }),
  def({
    name: 'key_ratios',
    title: 'Nyckeltal (marginal, soliditet, likviditet)',
    sensitivity: 'read',
    inputSchema: z.object({ from: IsoDateSchema, to: IsoDateSchema }).strict(),
    handler: (ctx, i: { from: string; to: string }) => keyRatios(ctx.client, ctx.companyId, i.from, i.to),
  }),
  def({
    name: 'top_customers',
    title: 'Toppkunder efter omsättning',
    sensitivity: 'read',
    inputSchema: z.object({ from: IsoDateSchema, to: IsoDateSchema, limit: z.number().int().min(1).max(100).optional() }).strict(),
    handler: (ctx, i: { from: string; to: string; limit?: number }) => topCustomers(ctx.client, ctx.companyId, i.from, i.to, i.limit),
  }),
  def({
    name: 'expense_breakdown',
    title: 'Kostnadsfördelning per konto',
    sensitivity: 'read',
    inputSchema: z.object({ from: IsoDateSchema, to: IsoDateSchema }).strict(),
    handler: (ctx, i: { from: string; to: string }) => expenseBreakdown(ctx.client, ctx.companyId, i.from, i.to),
  }),
  def({
    name: 'cash_flow',
    title: 'Kassaflöde per månad (12 mån)',
    sensitivity: 'read',
    inputSchema: z.object({ as_of: IsoDateSchema.optional() }).strict(),
    handler: (ctx, i: { as_of?: string }) => cashFlow(ctx.client, ctx.companyId, i.as_of),
  }),
  def({
    name: 'liquidity_forecast',
    title: 'Likviditetsprognos',
    sensitivity: 'read',
    inputSchema: z.object({ as_of: IsoDateSchema.optional() }).strict(),
    handler: (ctx, i: { as_of?: string }) => liquidityForecast(ctx.client, ctx.companyId, i.as_of),
  }),
  def({
    name: 'liquidity_by_month',
    title: 'Likviditet per kalendermånad',
    sensitivity: 'read',
    inputSchema: z.object({ as_of: IsoDateSchema.optional() }).strict(),
    handler: (ctx, i: { as_of?: string }) => liquidityByMonth(ctx.client, ctx.companyId, i.as_of),
  }),
  def({
    name: 'accounts_payable_aging',
    title: 'Leverantörsreskontra (åldersanalys)',
    sensitivity: 'read',
    inputSchema: z.object({ as_of: IsoDateSchema.optional() }).strict(),
    handler: (ctx, i: { as_of?: string }) => accountsPayableAging(ctx.client, ctx.companyId, i.as_of),
  }),
  def({
    name: 'list_supplier_invoices',
    title: 'Lista leverantörsfakturor',
    sensitivity: 'read',
    inputSchema: z.object({ status: z.enum(['draft', 'booked', 'paid', 'cancelled']).optional() }).strict(),
    handler: (ctx, i: { status?: string }) => listSupplierInvoices(ctx.client, ctx.companyId, { status: i.status }),
  }),
  def({
    name: 'create_supplier_invoice',
    title: 'Skapa leverantörsfaktura',
    sensitivity: 'write',
    inputSchema: z.object({
      supplier_id: UuidSchema, supplier_ref: safeText(60).optional(),
      invoice_date: IsoDateSchema, due_date: IsoDateSchema,
      net_ore: OreSchema, vat_rate: VatRateSchema, expense_account: AccountNumberSchema, notes: safeText(300).optional(),
    }).strict(),
    handler: (ctx, i: { supplier_id: string; supplier_ref?: string; invoice_date: string; due_date: string; net_ore: number; vat_rate: 0 | 6 | 12 | 25; expense_account: number; notes?: string }) =>
      createSupplierInvoice(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'book_supplier_invoice',
    title: 'Bokför leverantörsfaktura',
    sensitivity: 'sensitive',
    inputSchema: z.object({ supplier_invoice_id: UuidSchema, fiscal_year_id: UuidSchema.optional() }).strict(),
    handler: (ctx, i: { supplier_invoice_id: string; fiscal_year_id?: string }) =>
      bookSupplierInvoice(ctx.client, ctx.companyId, ctx.userId, i.supplier_invoice_id, i.fiscal_year_id),
  }),
  def({
    name: 'register_supplier_payment',
    title: 'Registrera betalning på leverantörsfaktura',
    sensitivity: 'sensitive',
    // fiscal_year_id kan utelämnas — härleds ur payment_date (olåst år krävs).
    inputSchema: z.object({
      supplier_invoice_id: UuidSchema, fiscal_year_id: UuidSchema.optional(), payment_date: IsoDateSchema,
      amount_ore: OreSchema.optional(), bank_account: AccountNumberSchema.optional(),
    }).strict(),
    handler: (ctx, i: { supplier_invoice_id: string; fiscal_year_id?: string; payment_date: string; amount_ore?: number; bank_account?: number }) =>
      recordSupplierPayment(ctx.client, ctx.companyId, ctx.userId, { supplierInvoiceId: i.supplier_invoice_id, fiscalYearId: i.fiscal_year_id, paymentDate: i.payment_date, amountOre: i.amount_ore, bankAccount: i.bank_account }),
  }),

  def({
    name: 'create_customer',
    title: 'Skapa kund',
    sensitivity: 'write',
    inputSchema: z
      .object({
        name: safeText(200),
        org_number: safeText(20).optional(),
        vat_number: safeText(20).optional(),
        email: safeText(254).optional(),
        phone: safeText(50).optional(),
        payment_terms: z.number().int().min(0).max(365).optional(),
      })
      .strict(),
    handler: (ctx, i) => createCustomer(ctx.client, ctx.companyId, ctx.userId, i as Record<string, unknown>),
  }),
  def({
    name: 'create_supplier',
    title: 'Skapa leverantör',
    sensitivity: 'write',
    inputSchema: z
      .object({
        name: safeText(200),
        org_number: safeText(20).optional(),
        // R-3: bankgiro kontrollerades inte här, bara längdbegränsades, så
        // ett nummer med fel kontrollsiffra kunde skrivas in redan vid
        // skapandet och upptäcktes först när betalningen gick fel.
        bankgiro: BankgiroSchema.optional(),
      })
      .strict(),
    handler: (ctx, i) => createSupplier(ctx.client, ctx.companyId, ctx.userId, i as Record<string, unknown>),
  }),
  def({
    name: 'update_customer',
    title: 'Rätta uppgifter på en kund',
    sensitivity: 'write',
    // En kund har ingen betalningsmottagare hos oss — payment_terms är ett
    // VILLKOR, inte ett konto. Därför är hela kunden rättningsbar direkt.
    inputSchema: z
      .object({
        customer_id: UuidSchema,
        customer_number: CustomerNumberSchema.optional(),
        name: safeText(200).optional(),
        org_number: safeText(20).optional(),
        vat_number: safeText(20).optional(),
        email: safeText(254).optional(),
        phone: safeText(50).optional(),
        address: safeText(200).optional(),
        postal_code: safeText(20).optional(),
        city: safeText(100).optional(),
        payment_terms: z.number().int().min(0).max(365).optional(),
        is_active: z.boolean().optional(),
      })
      .strict(),
    handler: (ctx, i) => {
      const { customer_id, ...falt } = i as Record<string, unknown> & { customer_id: string };
      return updateCustomer(ctx.client, ctx.companyId, ctx.userId, customer_id, falt);
    },
  }),
  def({
    name: 'update_supplier',
    title: 'Rätta uppgifter på en leverantör (ej betalningsmottagare)',
    sensitivity: 'write',
    // bankgiro och plusgiro saknas här MED FLIT. `.strict()` gör utelämnandet
    // till en spärr och inte en konvention: skickas de hit avvisas anropet.
    // De hör till update_supplier_payment_details, som kräver godkännande.
    inputSchema: z
      .object({
        supplier_id: UuidSchema,
        name: safeText(200).optional(),
        org_number: safeText(20).optional(),
        email: safeText(254).optional(),
        phone: safeText(50).optional(),
        is_active: z.boolean().optional(),
      })
      .strict(),
    handler: (ctx, i) => {
      const { supplier_id, ...falt } = i as Record<string, unknown> & { supplier_id: string };
      return updateSupplier(ctx.client, ctx.companyId, ctx.userId, supplier_id, falt);
    },
  }),
  def({
    name: 'update_supplier_payment_details',
    title: 'Ändra betalningsmottagare (bankgiro/plusgiro) för en leverantör',
    // SENSITIVE, och skälet är inte formellt: den som ändrar ett bankgiro
    // flyttar vart pengarna går. Det är vektorn i leverantörsbedrägeri, och
    // den upptäcks annars först när fakturan är betald till fel konto.
    //
    // Åtgärden har ett eget namn för att godkännandekön ska säga VAD som står
    // på spel. "Ändra betalningsmottagare för X" går att bedöma på en rad;
    // "update_supplier" gör det inte.
    sensitivity: 'sensitive',
    inputSchema: z
      .object({
        supplier_id: UuidSchema,
        bankgiro: safeText(20).optional(),
        plusgiro: safeText(20).optional(),
      })
      .strict()
      // Ett tomt anrop hade gått igenom godkännandekön och ändrat ingenting -
      // en godkänd åtgärd som inte gjorde något är värre än ett fel, för den
      // lär läsaren att kön innehåller brus.
      .refine((i) => i.bankgiro !== undefined || i.plusgiro !== undefined, {
        message: 'ange bankgiro eller plusgiro — annars finns ingenting att ändra',
      }),
    handler: (ctx, i) => {
      const { supplier_id, ...falt } = i as Record<string, unknown> & { supplier_id: string };
      return updateSupplier(ctx.client, ctx.companyId, ctx.userId, supplier_id, falt);
    },
  }),
  def({
    name: 'create_invoice',
    title: 'Skapa fakturautkast',
    sensitivity: 'write',
    inputSchema: z
      .object({
        customer_id: UuidSchema,
        invoice_date: IsoDateSchema,
        due_date: IsoDateSchema.optional(),
        reference: safeText(200).optional(),
        // Mallens "Vår referens" resp. "Leveranstidpunkt" (reference är "Er referens").
        our_reference: safeText(200).optional(),
        delivery_period: safeText(100).optional(),
        reverse_charge: z.boolean().optional(),
        housework_type: z.enum(['rot', 'rut']).optional(),
        labor_cost_ore: z.number().int().nonnegative().safe().optional(),
        buyer_personnummer: safeText(13).optional(),
        property_designation: safeText(100).optional(),
        lines: z.array(InvoiceLine).min(1),
      })
      .strict(),
    handler: (ctx, i) => createInvoice(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'list_recurring_invoices',
    title: 'Lista återkommande fakturor',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => listRecurringInvoices(ctx.client, ctx.companyId),
  }),
  def({
    name: 'create_recurring_invoice',
    title: 'Skapa mall för återkommande faktura',
    sensitivity: 'write',
    inputSchema: z
      .object({
        customer_id: UuidSchema,
        title: safeText(150),
        interval: z.enum(['monthly', 'quarterly', 'yearly']),
        next_run_date: IsoDateSchema,
        end_date: IsoDateSchema.optional(),
        payment_terms: z.number().int().min(0).max(365).optional(),
        reference: safeText(200).optional(),
        notes: safeText(300).optional(),
        lines: z.array(InvoiceLine).min(1),
      })
      .strict(),
    handler: (ctx, i) => createRecurringInvoice(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'set_recurring_active',
    title: 'Aktivera/pausa återkommande faktura',
    sensitivity: 'write',
    inputSchema: z.object({ recurring_id: UuidSchema, active: z.boolean() }).strict(),
    handler: (ctx, i: { recurring_id: string; active: boolean }) =>
      setRecurringActive(ctx.client, ctx.companyId, ctx.userId, i.recurring_id, i.active),
  }),
  def({
    name: 'run_recurring_invoices',
    title: 'Generera förfallna återkommande fakturor',
    sensitivity: 'sensitive',
    inputSchema: z.object({ as_of: IsoDateSchema }).strict(),
    handler: (ctx, i: { as_of: string }) =>
      runDueRecurringInvoices(ctx.client, ctx.companyId, ctx.userId, i.as_of),
  }),
  def({
    name: 'list_projects',
    title: 'Lista projekt',
    sensitivity: 'read',
    inputSchema: z.object({ status: z.enum(['active', 'closed']).optional() }).strict(),
    handler: (ctx, i: { status?: 'active' | 'closed' }) => listProjects(ctx.client, ctx.companyId, { status: i.status }),
  }),
  def({
    name: 'get_project',
    title: 'Hämta projekt med tidsammanställning',
    sensitivity: 'read',
    inputSchema: z.object({ project_id: UuidSchema }).strict(),
    handler: (ctx, i: { project_id: string }) => getProject(ctx.client, ctx.companyId, i.project_id),
  }),
  def({
    name: 'create_project',
    title: 'Skapa projekt',
    sensitivity: 'write',
    inputSchema: z
      .object({
        name: safeText(150),
        customer_id: UuidSchema.optional(),
        hourly_rate_ore: OreSchema.optional(),
        budget_ore: OreSchema.optional(),
        notes: safeText(500).optional(),
      })
      .strict(),
    handler: (ctx, i) => createProject(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'set_project_status',
    title: 'Öppna/stäng projekt',
    sensitivity: 'write',
    // S0.1: ett uppdragsavslut stänger ALL skrivning mot uppdraget (0068:s
    // `vagrar_skrivning_pa_avslutat()`), och det beslutet får en agent inte
    // fatta — inte ens som ett förslag i kön. Därför `kravManniska` och inte
    // `sensitive`: en människa gör det direkt, en agent avvisas helt.
    kravManniska: true,
    inputSchema: z.object({ project_id: UuidSchema, status: z.enum(['active', 'closed']) }).strict(),
    handler: (ctx, i: { project_id: string; status: 'active' | 'closed' }) =>
      setProjectStatus(ctx.client, ctx.companyId, ctx.userId, i.project_id, i.status),
  }),
  def({
    name: 'log_time',
    title: 'Registrera tidpost',
    sensitivity: 'write',
    inputSchema: z
      .object({
        project_id: UuidSchema,
        work_date: IsoDateSchema,
        // Tiden anges som TAL (minuter) eller som TEXT (duration). Exakt ett av
        // dem — tjänsten avvisar båda och ingendera med 400 `minutes_or_duration`,
        // och texten tolkas av samma parser som vyns formulär använder.
        minutes: z.number().int().min(1).max(1440).optional(),
        duration: safeText(20).optional(),
        description: safeText(300),
        // Pris mot kund. Utelämnat = projektets taxa.
        hourly_rate_ore: OreSchema.optional(),
        billable: z.boolean().optional(),
        // Vem som UTFÖRDE arbetet. Utelämnat = den inloggade användarens aktör,
        // som skapas automatiskt. Ingen behöver komma ihåg att fylla i det.
        performed_by_actor_id: UuidSchema.optional(),
        // Vad timmen kostar OSS. Utelämnat = aktörens standardtaxa, fryst nu.
        cost_rate_ore: OreSchema.optional(),
        // Vad kunden betalar. Utelämnat = de registrerade minuterna. Skiljer de
        // sig KRÄVS ett skäl — skillnaden ska gå att läsa i efterhand.
        billable_minutes: z.number().int().min(0).max(1440).optional(),
        adjustment_reason: safeText(300).optional(),
        // Avtalsdelen arbetet hör till (story 3). KRÄVS när uppdraget har
        // aktiva avtalsdelar (400 contract_part_required) — annars förbrukar
        // posten inget tak, och ett tak som inte förbrukas varnar aldrig.
        contract_part_id: UuidSchema.optional(),
      })
      .strict(),
    // ctx.actor avgör statusen: en människas post är godkänd, AI:ts är ett
    // förslag tills någon läst det. Se createTimeEntry.
    handler: (ctx, i) => createTimeEntry(ctx.client, ctx.companyId, ctx.userId, ctx.actor, i as never),
  }),
  def({
    name: 'update_time_entry',
    title: 'Ändra eller omklassa tidpost',
    // write, inte sensitive: posten är ett underlag, inte pengar. Det som
    // flyttar pengar är faktureringen, och en fakturerad post är låst här.
    // Ingen `kravManniska`: Hermes kompletterar sina förslag här (Story 10.2).
    // Men ctx.actor går till tjänsten, som ger en agent 403 `human_required`
    // för varje statusbyte och varje post som inte är ett förslag (Davids
    // beslut 26/11, samma skäl som på approve_time_entries).
    sensitivity: 'write',
    inputSchema: z
      .object({
        time_entry_id: UuidSchema,
        work_date: IsoDateSchema.optional(),
        minutes: z.number().int().min(1).max(1440).optional(),
        /** Samma parser som vyn: '1,5', '45', '90m', '1h30'. Aldrig med minutes. */
        duration: safeText(20).optional(),
        billable_minutes: z.number().int().min(0).max(1440).optional(),
        description: safeText(300).optional(),
        // 'fakturerad' tas emot av schemat men avvisas av tjänsten med ett
        // begripligt 409: låset sätts av faktureringen, aldrig för hand.
        status: z.enum(TIME_ENTRY_STATUSES).optional(),
        adjustment_reason: safeText(300).optional(),
        contract_part_id: UuidSchema.optional(),
        // Story 10.5: de fyra värden anroparen LÄSTE på posten. Skiljer sig
        // något från den låsta raden svarar tjänsten 409 time_entry_changed och
        // skriver ingenting. Alla fyra krävs, inga andra; null är ett eget värde.
        // minutes 0–1440: ett förslag kan stå på 0 minuter (0066).
        expected: z
          .object({
            minutes: z.number().int().min(0).max(1440),
            billable_minutes: z.number().int().min(0).max(1440),
            adjustment_reason: safeText(300).nullable(),
            status: z.enum(TIME_ENTRY_STATUSES),
          })
          .strict()
          .optional(),
      })
      .strict(),
    handler: (ctx, i) => updateTimeEntry(ctx.client, ctx.companyId, ctx.userId, ctx.actor, i as never),
  }),
  def({
    name: 'list_time_entries',
    title: 'Lista tidposter med status',
    sensitivity: 'read',
    inputSchema: z
      .object({
        project_id: UuidSchema.optional(),
        status: z.enum(TIME_ENTRY_STATUSES).optional(),
        from: IsoDateSchema.optional(),
        to: IsoDateSchema.optional(),
        // Aktören som UTFÖRDE arbetet (work_actors.id).
        actor: UuidSchema.optional(),
      })
      .strict(),
    handler: (ctx, i) => listTimeEntries(ctx.client, ctx.companyId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Underlag som länkar (story 5). Rådslagets beslut 1/9: aldrig filkopior —
  // länken säger var underlaget finns, den är inte underlaget. Därför inga
  // uppladdningar här och ingen beröring med files/multer.
  // -------------------------------------------------------------------------
  def({
    name: 'attach_time_entry_link',
    title: 'Koppla underlag (länk) till tidpost',
    sensitivity: 'write',
    inputSchema: z
      .object({
        time_entry_id: UuidSchema,
        // Längden ryms i schemats CHECK (0065). https:// prövas i tjänsten.
        url: safeText(2000),
        label: safeText(200).optional(),
      })
      .strict(),
    handler: (ctx, i) => attachTimeEntryLink(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'remove_time_entry_link',
    title: 'Ta bort underlagslänk från tidpost',
    sensitivity: 'write',
    inputSchema: z.object({ link_id: UuidSchema }).strict(),
    handler: (ctx, i: { link_id: string }) =>
      removeTimeEntryLink(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  // -------------------------------------------------------------------------
  // Tidsförslag (story 7). Mottagarsidan för det Hermes-skillen i story 8 ska
  // skriva: ett batchintag som tål att köras om, och ett batchgodkännande som
  // gör en dag klar på under 30 sekunder. Kontraktet står först och skillen
  // rättar sig efter det — ett intag vars form uppfinns av avsändaren ändras
  // varje gång avsändaren ändrar sig.
  //
  // Båda är `write`: ett förslag är ett utkast, inte pengar, och spärren mot
  // att det blir pengar sitter i statusen (`forslag` kan aldrig faktureras) och
  // i att godkännandet kräver en människa (beslut 26/11). Att lägga dem i
  // godkännandekön hade betytt att varje natt-batch krävde ett klick för att
  // ens få SYNAS i kön — en kö framför kön.
  // -------------------------------------------------------------------------
  def({
    name: 'propose_time_entries',
    title: 'Ta emot AI-föreslagen tid (batch)',
    sensitivity: 'write',
    inputSchema: z
      .object({
        events: z
          .array(
            z.object({
              // Uppdraget som vårt id ELLER som en naturlig nyckel. Ingen träff
              // på hinten betyder Osorterat, aldrig ett avvisande: arbetet ska
              // inte försvinna för att systemet inte kände igen ett kundnamn.
              project_id: UuidSchema.optional(),
              project_hint: safeText(200).optional(),
              contract_part_id: UuidSchema.optional(),
              part_hint: safeText(200).optional(),
              work_date: IsoDateSchema,
              // 0 tillåtet (rådslaget 1/9): ett mailspår säger ATT något hände,
              // inte hur länge. Nollan kan aldrig godkännas — se KRAV-6.
              minutes: z.number().int().min(0).max(1440),
              description: safeText(300),
              source: z.enum(PROPOSAL_SOURCES),
              // Formellt frivillig, i praktiken det som gör intaget körbart om.
              source_ref: safeText(300).optional(),
              uncertainty: z.enum(PROPOSAL_UNCERTAINTIES).optional(),
              // EN mening om varför. ALDRIG ordagrann mailtext eller tredje
              // parts namn — avsändarregeln står i docs/crm/API_KONTRAKT.md.
              reasoning: safeText(500).optional(),
            }).strict(),
          )
          .min(1)
          .max(500),
      })
      .strict(),
    handler: (ctx, i) =>
      proposeTimeEntries(ctx.client, ctx.companyId, ctx.userId, (i as { events: never[] }).events),
  }),
  def({
    name: 'approve_time_entries',
    title: 'Godkänn, justera eller ignorera tidsförslag (batch)',
    // `write` + `kravManniska` (Davids beslut 26/11): godkänd tid är det som
    // faktureras, så det ja:et får bara en människa ge. Hermes föreslår tid
    // (`propose_time_entries`, ingen spärr) men godkänner den inte: ett
    // agentanrop avvisas i executeAction med 403 `human_required`, före varje
    // skrivning. Den andra vägen, statusbyte med update_time_entry, stängs i
    // updateTimeEntry. Vyns knappar kör som actor 'human' och går igenom som förut.
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        ids: z.array(UuidSchema).min(1).max(500),
        // Gäller alla id:n som inte har en egen post i `per_id`.
        status: z.enum(APPROVAL_STATUSES).optional(),
        adjustment_reason: safeText(300).optional(),
        // Per id, för raderna som avviker från batchen. Bara `id` krävs.
        per_id: z
          .array(
            z.object({
              id: UuidSchema,
              status: z.enum(APPROVAL_STATUSES).optional(),
              billable_minutes: z.number().int().min(0).max(1440).optional(),
              adjustment_reason: safeText(300).optional(),
              contract_part_id: UuidSchema.optional(),
              // Flyttar posten till rätt uppdrag FÖRE godkännandet. Det är den
              // enda vägen ut ur Osorterat (409 unsorted_project annars).
              project_id: UuidSchema.optional(),
            }).strict(),
          )
          .max(500)
          .optional(),
      })
      .strict(),
    handler: (ctx, i) => approveTimeEntries(ctx.client, ctx.companyId, ctx.userId, ctx.actor, i as never),
  }),
  // -------------------------------------------------------------------------
  // Avtal och avtalsdelar (story 3). Avtalet är det kunden känner igen: faser
  // med egna tak. Uppdraget (projects) är vårt eget arbetsbegrepp och kan inte
  // bära "Fas 2A: 32 h / 35 200 kr" — det var därför taket kunde passeras utan
  // att någon sa något (PRD §1 rad 6).
  // -------------------------------------------------------------------------
  def({
    name: 'create_contract',
    title: 'Skapa avtal på ett uppdrag',
    sensitivity: 'write',
    inputSchema: z
      .object({
        project_id: UuidSchema,
        // Utelämnad = uppdragets kund. Avtalet är kundens, och att skriva in
        // den två gånger är att be om två olika svar.
        customer_id: UuidSchema.optional(),
        name: safeText(200),
        signed_date: IsoDateSchema.optional(),
        payment_terms_days: z.number().int().min(0).max(365).optional(),
        hourly_rate_ore: OreSchema.optional(),
        // Avtalshandlingen. Extraktionen ur den byggs senare (story 6).
        source_file_id: UuidSchema.optional(),
        notes: safeText(2000).optional(),
      })
      .strict(),
    handler: (ctx, i) => createContract(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'update_contract',
    title: 'Ändra avtal',
    // S0.1: `sensitive` av samma skäl som `andra_baseline`. Avtalets timtaxa och
    // betalningsvillkor är vad kunden har lovats — ändras de utan att någon läst
    // ändringen är baselinespärren en dörr med gångjärn på utsidan.
    sensitivity: 'sensitive',
    kraverNyVersion: BASELINEKOLUMNER,
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        name: safeText(200).optional(),
        customer_id: UuidSchema.optional(),
        signed_date: IsoDateSchema.optional(),
        payment_terms_days: z.number().int().min(0).max(365).optional(),
        hourly_rate_ore: OreSchema.optional(),
        source_file_id: UuidSchema.optional(),
        notes: safeText(2000).optional(),
      })
      .strict(),
    tvafas: true,
    handler: (ctx, i) => registreraJa(ctx.client, ctx.companyId, ctx, 'update_contract', i,
      () => updateContract(ctx.client, ctx.companyId, ctx.userId, i as never)),
    vidAvslag: (ctx, i, skal) => registreraNej(ctx.client, ctx.companyId, ctx, 'update_contract', i, skal),
  }),
  def({
    name: 'upsert_contract_part',
    title: 'Skapa eller ändra avtalsdel (fas med tak)',
    // S0.1: `sensitive`. `andra_baseline` var köad från dag ett, men taket gick
    // att flytta HÄR utan att någon godkänt — och en spärr som har en väg runt
    // sig är ingen spärr. Nu köas båda vägarna till baselinen.
    sensitivity: 'sensitive',
    // B-7/FR-2: samma nyckel ger version_finns vid godkännandet. Allt utom
    // ren bekräftelse är en ny version med orsak, också den första av en kod.
    // FR-1 (Story 2.2): ett leverabeldatum sätts bara genom `andra_baseline`,
    // så en leverabelkod med datumfält fälls här, före kön.
    inputSchema: z.object(AvtalsdelFalt).strict().superRefine((v, ctx) => {
      kravPrecisionVidDatum(v, ctx);
      kravAndraBaselineForLeverabeldatum(v, ctx);
      if (arRenBekraftelse(v)) return;
      if (!OrsakSchema.safeParse(v.change_reason ?? '').success) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['change_reason'],
          message: 'ange varför baselinen ändras (minst fem tecken)' });
      }
    }),
    tvafas: true,
    handler: (ctx, i) => registreraJa(ctx.client, ctx.companyId, ctx, 'upsert_contract_part', i,
      () => upsertContractPart(ctx.client, ctx.companyId, ctx.userId, i as never)),
    vidAvslag: (ctx, i, skal) => registreraNej(ctx.client, ctx.companyId, ctx, 'upsert_contract_part', i, skal),
  }),
  def({
    name: 'andra_baseline',
    title: 'Ny baselineversion av en avtalsdel, med orsak',
    // Uppdragsytan, första modulåtgärden. `sensitive` av samma skäl som
    // `book_invoice`: en ändrad baseline flyttar vad kunden har lovats, och
    // det beslutet ska en människa fatta. Åtgärden körs alltså aldrig direkt —
    // den köas i Att göra och exekveras först vid godkännandet.
    //
    // Skillnaden mot `upsert_contract_part` är enbart vad som KRÄVS: orsaken
    // och startdatumet. En "ny version" utan eget `valid_from` vore en
    // överskrivning av den befintliga raden, och en utan skäl vore en tyst
    // sådan. Handlern använder samma tjänstefunktion som upsert_contract_part
    // använder för en ny version, med samma audit och triggrar.
    sensitivity: 'sensitive',
    // Schemat står i `lib/avtalsdelsfalt.ts`: källan är signalen (Story 1.9)
    // eller Övrigt-raden (Story 1.14), och underlaget är det frysta förslaget.
    inputSchema: AndraBaselineSchema,
    koasAvSvepet: (i) => i.kalla?.typ === 'anteckning',
    // Skrivvägen är oförändrad: tjänstefunktionen först, länken efter — och
    // BÅDA i verkställighetens transaktion efter mottagandet. Länkningen ligger i tjänsten
    // (`uppdragSignal.ts`), inte här: registret bär ingen SQL.
    tvafas: true,
    handler: (ctx, i) => registreraJa(ctx.client, ctx.companyId, ctx, 'andra_baseline', i, async () => {
      // Story 1.14: ett tillägg ur Övrigt-raden prövar raden, som ryms gör.
      if (i.kalla?.typ === 'anteckning') await provaOvrigtKalla(ctx.client, ctx.companyId, i.contract_id, i.kalla.id);
      const utfall = await skrivBaselineversion(ctx.client, ctx.companyId, ctx.userId, i as never);
      await lankaTillaggetTillSignal(ctx.client, ctx.companyId, i as never);
      return utfall;
    }),
    vidAvslag: (ctx, i, skal) => registreraNej(ctx.client, ctx.companyId, ctx, 'andra_baseline', i, skal),
  }),
  def({
    name: 'registrera_uppdragsbeslut',
    title: 'Registrera att en förfrågan ur Övrigt ryms i avtalet',
    // `sensitive` (architecture.md, åtgärdstabellen): ett ja är Davids mandat.
    // Svepet köar förslaget med actor 'agent' och prövat underlag (Story 1.14);
    // verkställigheten registrerar beslutet och ändrar ingen avtalsdel.
    sensitivity: 'sensitive',
    inputSchema: RegistreraUppdragsbeslutSchema,
    koasAvSvepet: () => true,
    tvafas: true,
    handler: (ctx, i) => registreraJa(ctx.client, ctx.companyId, ctx, 'registrera_uppdragsbeslut', i,
      () => registreraRyms(ctx.client, ctx.companyId, i as never)),
    vidAvslag: (ctx, i, skal) => registreraNej(ctx.client, ctx.companyId, ctx, 'registrera_uppdragsbeslut', i, skal),
  }),
  def({
    name: 'list_contracts',
    title: 'Lista avtal med delar och förbrukning',
    sensitivity: 'read',
    inputSchema: z.object({ project_id: UuidSchema.optional(), contract_id: UuidSchema.optional() }).strict(),
    handler: (ctx, i) => listContracts(ctx.client, ctx.companyId, i as never),
  }),
  def({
    name: 'get_contract_usage',
    title: 'Förbrukning mot avtalets tak, per del',
    sensitivity: 'read',
    inputSchema: z.object({ contract_id: UuidSchema }).strict(),
    handler: (ctx, i: { contract_id: string }) => getContractUsage(ctx.client, ctx.companyId, i.contract_id),
  }),
  def({
    name: 'assign_contract_part',
    title: 'Klassa tidpost på avtalsdel',
    // write, och tillåten även på en FAKTURERAD post: klassificeringen ändrar
    // varken belopp, minuter eller låset till fakturan. Allt annat på en
    // fakturerad post är fortsatt låst (update_time_entry ger 409). Utan
    // undantaget hade juliposterna aldrig gått att hänföra till en avtalsdel,
    // och takbevakningen börjat räkna från noll mitt i ett avtal.
    sensitivity: 'write',
    inputSchema: z.object({ time_entry_id: UuidSchema, contract_part_id: UuidSchema }).strict(),
    handler: (ctx, i) => assignContractPart(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdraget skapas på ett befintligt projekt. Importen förhandsvisar texten
  // och köar den frysta baselinen; skrivningen kräver mänskligt godkännande.
  // -------------------------------------------------------------------------
  def({
    name: 'skapa_uppdrag',
    title: 'Skapa uppdrag: avtal på ett befintligt projekt, med rotdelen UPPDRAG',
    sensitivity: 'write',
    inputSchema: z
      .object({
        project_id: UuidSchema,
        name: safeText(200),
        // Med undertecknandedatum föds avtalet FRYST (0069: att signera är att
        // frysa). Utan det är avtalet ett utkast — och då finns inget att
        // härleda rotdelens `valid_from` ur, så åtgärden svarar 400
        // `valid_from_required` i stället för att gissa ett startdatum.
        signed_date: IsoDateSchema.optional(),
      })
      .strict(),
    handler: (ctx, i) => skapaUppdrag(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'importera_leveranskontrakt',
    title: 'Läs leveranskontraktet och föreslå baseline',
    sensitivity: 'write',
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        // Kontraktstexten som markdown. Åtgärden läser ALDRIG Drive eller en
        // fil själv (ADR-4/NFR-1) — den som har texten skickar in den, och
        // tolkningen sker i den rena parsern `lib/leveranskontrakt.ts`.
        kontraktstext: safeText(200_000),
        manifest: KontraktsmanifestSchema.optional(),
        dokument: KontraktsdokumentindataSchema.optional(),
      })
      .strict(),
    handler: (ctx, i) => importeraLeveranskontrakt(ctx.client, ctx.companyId, ctx.userId, ctx.actor, i as never),
  }),
  def({
    name: 'satt_baseline',
    title: 'Sätt baseline ur det frysta leveranskontraktet',
    sensitivity: 'sensitive',
    inputSchema: z.object({ contract_id: UuidSchema, kontraktstext: safeText(200_000), manifest: KontraktsmanifestSchema.optional() }).strict(),
    tvafas: true,
    handler: (ctx, i) => registreraJa(ctx.client, ctx.companyId, ctx, 'satt_baseline', i,
      () => sattBaseline(ctx.client, ctx.companyId, ctx.userId, i as never)),
    vidAvslag: (ctx, i, skal) => registreraNej(ctx.client, ctx.companyId, ctx, 'satt_baseline', i, skal),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S4.1: bedömningen. Uppdragets enda subjektiva tal — och det
  // enda som en maskin aldrig får sätta.
  // -------------------------------------------------------------------------
  def({
    name: 'satt_bedomning',
    title: 'Sätt bedömningen för en period (på spår / risk / ur spår)',
    // `write` + `kravManniska`, inte `sensitive`: kön finns för beslut som ska
    // LÄSAS av en människa innan de gäller. Här är människan redan den som
    // beslutar — att köa hennes egen bedömning för hennes eget godkännande vore
    // ett handgrepp utan innehåll (1E Del 4: ett handgrepp). Spärren är i
    // stället att ingen ANNAN kan sätta den: ett agentanrop avvisas i
    // executeAction med 403 `human_required`, före varje skrivning (FR-15).
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        period_start: IsoDateSchema,
        period_slut: IsoDateSchema,
        // Exakt CHECK-villkorets tre värden i 0068. Ett fjärde läge fälls här
        // (400 `validation_error`), och av villkoret om det ändå nådde fram.
        lage: z.enum(BEDOMNINGSLAGEN),
        // Valfri: en bedömning utan motivering är fortfarande en bedömning, och
        // ett obligatoriskt fält hade lärt den som har bråttom att skriva ".".
        kommentar: safeText(2000).optional(),
        // Story 1.10: begäran som bedömningen besvarar. En bedömning utan fältet
        // besvarar avtalets öppna begäran, om det finns en — samma bedömning
        // ska aldrig kräva två handlingar (FR-16).
        begaran_id: UuidSchema.optional(),
      })
      .strict(),
    // `satt_av_manniska` är INTE ett fält i schemat, och inte heller `satt_av`
    // (0082): den härleds ur den inloggade användaren. Kolumnen är svaret på
    // "satte en människa den?" och sätts av tjänsten till true; ett indatafält
    // hade återinfört exakt den lögn kolumnen finns för att utesluta.
    //
    // Samma sak gäller `frysta_siffror` och `handelse_ref_ids` (S4.2): servern
    // räknar om underlaget i insert-transaktionen och fryser det där. Ett
    // medskickat underlag fälls av `.strict()` — ett underlag som anroparen
    // skriver själv är inget underlag (FR-16/FR-26).
    handler: (ctx, i) => sattBedomning(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // Story 1.10 (B-3, FR-40): David begär en ny bedömning, och frågan står i
  // undantagsvyn tills en mänsklig bedömning besvarar den.
  def({
    name: 'begar_ny_bedomning',
    title: 'Begär en ny bedömning av ett avtal',
    // `write` + `kravManniska` av samma skäl som `satt_bedomning`: människan som
    // begär är den som sedan bedömer, och ett köat godkännande av hennes egen
    // fråga vore ett handgrepp utan innehåll. Spärren är att ingen ANNAN kan
    // begära: 403 `human_required` i executeAction, före varje skrivning (FR-15).
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        // Frivillig (FR-16). En kommentar av bara blanktecken fälls med 400,
        // eftersom `min(1)` släpper igenom den (samma form som `OrsakSchema`).
        // Den som inte vill skriva något utelämnar fältet.
        kommentar: safeText(2000).refine((v) => v.trim().length > 0, { message: 'kommentaren är tom' }).optional(),
      })
      .strict(),
    // `begard_av` är INTE ett fält: det härleds ur den inloggade användaren, av
    // samma skäl som `tand_av` — ett indatafält hade gjort spåret till ett
    // påstående anroparen skriver om sig själv.
    handler: (ctx, i) => begarNyBedomning(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // Story 2.3 (FR-14, B-14): rytmen kommer ur kontraktets del 4, men inget
  // ankardatum står där. David sätter det, en gång per avtal och med sin källa.
  def({
    name: 'satt_bedomningsankare',
    title: 'Sätt ankardatumet för avtalets bedömningsrytm (en gång per avtal)',
    // `write` + `kravManniska`, som `satt_bedomning`: ankaret är Davids egen
    // uppgift, och ett köat godkännande av den vore ett handgrepp utan innehåll.
    // En agent får 403 `human_required` i executeAction, före varje skrivning.
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        ankare: IsoDateSchema,
        // Källan är obligatorisk och har ingen standard: Davids uppgift med
        // datumet han lämnade den, eller en kalenderreferens ur avtalets egna.
        // Ett datum utan källa är exakt det gissade ankare FR-14 förbjuder.
        kalla: z.discriminatedUnion('typ', [
          z.object({ typ: z.literal('davids_uppgift'), datum: IsoDateSchema }).strict(),
          z.object({ typ: z.literal('kalender'), referens_id: UuidSchema }).strict(),
        ]),
      })
      .strict(),
    // Ett satt ankare skrivs aldrig över här (409 `ankare_redan_satt`); det
    // ändras bara genom en baselineändring med orsak.
    handler: (ctx, i) => sattBedomningsankare(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S3.1: leverabelregistret läses. Importen (S1.2) fyllde
  // `uppdrag_leverabel`, men ingen ingång kunde läsa den. Läsningen bär också
  // godkännaren ur pekarna (crm 9.2), så att «vem godkänner leverabel X»
  // besvaras ur systemet; vyn och registerkopian läser tjänsten utan den.
  // -------------------------------------------------------------------------
  def({
    name: 'las_leverabelregister',
    title: 'Leverabelregistret för ett avtal, med klausul, acceptanskriterium och läsväg',
    // `read` och ingen `kravManniska` (1E Del 4): registret är kontraktets egen
    // text tillbakaläst, ingenting flyttas och ingenting beslutas.
    sensitivity: 'read',
    inputSchema: z.object({ contract_id: UuidSchema }).strict(),
    handler: (ctx, i) => lasLeverabelregisterMedGodkannare(ctx.client, ctx.companyId, i as never),
  }),
  // Story 9.2 (FR-42, A-6): vem som godkänner är ett omdöme om avtalet, därför
  // kravManniska och inte sensitive. En kö hade låtit en agent föreslå omdömet;
  // spärren sitter i executeAction, så REST, MCP och vyn omfattas alla tre.
  // Rollregeln prövas i tjänsten. Importen skriver bara texten och nollar
  // pekarna när texten ändras.
  def({
    name: 'koppla_godkannare',
    title: 'Koppla uppdragets godkännare till personer med en roll i uppdraget',
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: KopplaGodkannareSchema,
    handler: (ctx, i) => kopplaGodkannare(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S5.1: scopesignalen. Kontraktets egna fraser lyssnade efter i
  // verkligheten — och tre handgrepp på ytan (Tänd, Innanför, Utanför), exakt
  // som 1E Del 4:s tabell anger. Båda åtgärderna är `write` + `kravManniska`:
  // det finns ingen kodväg där en signal tänds eller avgörs utan människa.
  // -------------------------------------------------------------------------
  def({
    name: 'tand_scopesignal',
    title: 'Tänd en scopesignal ur kontraktets fraser',
    // `write` + `kravManniska`, inte `sensitive` — samma skäl som
    // `satt_bedomning`: kön finns för beslut som ska LÄSAS av en människa innan
    // de gäller, och här ÄR människan den som lyssnade och tände. Spärren är att
    // ingen ANNAN kan tända: 403 `human_required` i executeAction, före varje
    // skrivning (FR-6).
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        // Frasen som faktiskt sades. Vyn förifyller den ur `uppdrag_scopelinje`
        // (sort 'fras'), men fältet är fri text: det som sägs i verkligheten
        // följer sällan avtalets stavning på tecknet.
        fras: safeText(500),
        klausul: safeText(100).optional(),
        // Utan motiv med flit (FR-7). Ett obligatoriskt motiv gör tröskeln till
        // det som INTE eskaleras; stämpeln `eskalerad_nar` (0070) är spåret.
        eskalera: z.boolean().optional(),
        // Underlaget blir en REFERENS, aldrig en kopia: Message-ID eller
        // event-uid ur källsystemet. Formprövningen (aldrig en url, aldrig en
        // sökväg) sitter i `skapaReferens` (S7.1) och görs inte om här — två
        // kopior av samma spärr hinner divergera.
        underlag: z
          .object({
            sort: z.enum(UNDERLAGSSORTER),
            extern_id: safeText(200),
            extern_nyckel: safeText(200),
            extern_kalla: safeText(200),
          })
          .strict()
          .optional(),
        // Story 7.1 (FR-26): underlaget som en av uppdragets länkade
        // referenser, valt i vyn. Tjänsten godtar id:t bara genom
        // `kravUnderlagsreferens`; `underlag` står kvar för API-anropare.
        underlag_ref_id: UuidSchema.optional(),
      })
      .strict()
      .superRefine((v, ctx) => {
        if (v.underlag && v.underlag_ref_id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'ange underlaget antingen som vald referens eller som id, inte båda',
            path: ['underlag_ref_id'],
          });
        }
      }),
    // `tand_av` är INTE ett fält: det härleds ur den inloggade användaren. Ett
    // indatafält hade gjort spåret till ett påstående anroparen skriver om sig
    // själv — samma lögnmöjlighet som `satt_av_manniska` finns för att utesluta.
    handler: (ctx, i) => tandSignal(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'avgor_scopesignal',
    title: 'Avgör en tänd scopesignal: innanför eller utanför uppdraget',
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        signal_id: UuidSchema,
        // Exakt CHECK-villkorets två värden i 0068. Ett tredje fälls här (400
        // `validation_error`), och av villkoret om det ändå nådde fram. NULL —
        // tystnaden — går inte att skicka in: att avgöra är att svara.
        avgjord: z.enum(SIGNALAVGORANDEN),
        // S5.2, våg 4: tillägget som följde av ett "utanför" (FR-2/FR-4).
        // SAMMA fält som `andra_baseline` — det ÄR den åtgärdens indata, och
        // köposten valideras om mot just det schemat vid godkännandet; köposten
        // bär alltid en orsak. Valfritt: alla utanför-signaler blir inte
        // tillägg, och ett gissat tak vore ett fabricerat förslag.
        // Story 1.9: orsaken får prefixet `Tillägg: ` i tjänsten, och därför
        // är gränsen här 2000 minus prefixet. Story 2.2: en utelämnad orsak
        // ger orsaken ur signalens fras i tjänsten (`signalorsak`); en angiven
        // orsak prövas som förut.
        tillagg: z
          .object({ ...AvtalsdelFalt, change_reason: TillaggsorsakSchema.optional(), valid_from: IsoDateSchema })
          .strict()
          .optional(),
        // Story 7.1: underlaget avgörandet vilar på, valt bland uppdragets
        // länkade referenser. Utelämnat = signalens eget underlag, som förut.
        underlag_ref_id: UuidSchema.optional(),
      })
      .strict()
      // Ett tillägg till ett "innanför" är en självmotsägelse: låg det innanför
      // uppdraget finns det inget att lägga till avtalet. Fälls här, före varje
      // skrivning, i stället för att köa en post ingen kan förklara.
      .superRefine((v, ctx) => {
        if (v.tillagg) kravPrecisionVidDatum(v.tillagg, ctx, ['tillagg']);
        if (v.tillagg && v.avgjord !== 'utanfor') {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "ett tillägg kan bara följa av avgörandet 'utanfor'",
            path: ['tillagg'],
          });
        }
      }),
    // Köningen sker inuti handlern, i avgörandets egen transaktion — aldrig via
    // ett nytt `executeAction`-anrop (1E Del 4). `actor` följer med in i
    // köposten så att kön visar vem som bad om ändringen, precis som annars.
    handler: (ctx, i) => avgorSignal(ctx.client, ctx.companyId, ctx.userId, ctx.actor, i as never),
  }),
  def({
    name: 'eskalera_scopesignal',
    title: 'Eskalera en tänd scopesignal till styrgruppen',
    // Story 7.1: samma spärr som att tända. En eskalering är en människas
    // omdöme och ingen köburen post, så den står inte i `MANDATATGARDER`.
    sensitivity: 'write',
    kravManniska: true,
    // Inget motivfält, med flit (FR-7): ett obligatoriskt motiv gör tröskeln
    // till det som INTE eskaleras. Eskaleringen fryser ett utkast till
    // styrgruppen som David själv läser och skickar; redovisningen skickar
    // det aldrig (FR-42).
    inputSchema: z.object({ signal_id: UuidSchema }).strict(),
    handler: (ctx, i) => eskaleraSignal(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S7.2: Drive-kön för registrets frysta kopia. Registret ändras
  // här, kopian köas här, och Hermes (S7.5) tömmer kön — repot ringer aldrig ut
  // (ADR-4), precis som `ingest_crm_events` bara tar emot.
  //
  // INGEN `kravManniska` på någon av dem: kön ska kunna tömmas utan
  // handpåläggning (FR-11), och en kö som kräver att David trycker på en knapp
  // per fil är en kö som står full. Handgreppet som kräver en människa är att
  // ÄNDRA registret — och det ligger i skrivvägen (S0.1/S1.2), före kön.
  // -------------------------------------------------------------------------
  def({
    name: 'hamta_drive_ko',
    title: 'Hämta öppna kopior att skriva till Drive (köade och felade)',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => hamtaDriveKo(ctx.client, ctx.companyId),
  }),
  def({
    name: 'rapportera_drive_kopia',
    title: 'Rapportera utfallet av en köad registerkopia (skriven eller fel)',
    // `write` och inte `sensitive`: rapporten flyttar ingenting i bokföringen och
    // beslutar ingenting — den skriver ned vad som redan hänt i ett annat system.
    // Att köa den för godkännande hade betytt att kön aldrig töms av sig själv.
    sensitivity: 'write',
    // Schemat bor i tjänsten (`uppdragReferens.ts`) — det är samma union som
    // funktionen parsar, och två kopior av ett tillståndsbyte hinner divergera.
    // `skriven` bär Drive-id:t, `fel` bär källsystemets egna ord.
    inputSchema: DriveRapportSchema,
    handler: (ctx, i) => rapporteraDriveKopia(ctx.client, ctx.companyId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S7.3: svepet. Vyerna får aldrig ringa ett grannsystem under
  // rendering (NFR-6), så någon måste ha läst källsystemen innan sidan öppnas.
  // Det är den här åtgärden — en vanlig `write` utan `kravManniska` (1E Del 4):
  // svepet härleder och cachar, det beslutar ingenting. Förslagen det skriver
  // är cache som en människa bekräftar i S3.2/S6.1.
  //
  // Schemaläggningen och indatabygget bor hos Hermes (S7.5) — repot har ingen
  // scheduler och ringer aldrig ut (ADR-4). Anropet går åt två håll: indatat är
  // förra arbetslistans resultat, svaret är nästa arbetslista.
  // -------------------------------------------------------------------------
  def({
    name: 'kor_uppdragssvep',
    title: 'Kör uppdragssvepet: verifiera referenser, kontrollera spärrmappen, räkna prognosen',
    sensitivity: 'write',
    // Schemat bor i tjänsten (prejudikat: `DriveRapportSchema`) — det är samma
    // strikta form som funktionen parsar, och två kopior hinner divergera.
    inputSchema: SvepIndataSchema,
    // `userId` följer med: bindningssteget (S6.1, Story 1.8) köar `binda_kostnad`
    // inuti svepets egen transaktion med anroparen som `requested_by`. Aktören på
    // köposten är alltid 'agent', eftersom förslaget är svepets.
    handler: async (ctx, i) => {
      const { verkstallMottagnaBeslut } = await import('./execute.js');
      return korUppdragssvep(ctx.client, ctx.companyId, ctx.userId, ctx.actor, i as never,
        (client) => verkstallMottagnaBeslut(client, ctx.companyId, 'svep'));
    },
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S10.10: dokumentförteckningen (FR-43, beslut #189). Samma
  // hållning som svepet: Hermes läser Drive och valvet och pushar in hela
  // projektets förteckning; appen lagrar den som CACHE (0076) och ritar den.
  // Repot öppnar aldrig ett grannsystem själv (ADR-4).
  // -------------------------------------------------------------------------
  def({
    name: 'skriv_dokumentforteckning',
    title: 'Skriv projektets dokumentförteckning (ersätter hela förteckningen)',
    // `write` och INTE `kravManniska` — samma skäl som `kor_uppdragssvep`: det är
    // källsystemets fakta om vilka filer som finns, inte ett omdöme. En människa
    // i vägen hade betytt att förteckningen aldrig uppdaterades av sig själv.
    sensitivity: 'write',
    // Schemat bor i tjänsten (prejudikat: `SvepIndataSchema`) — det är samma
    // strikta form som funktionen parsar, och två kopior hinner divergera.
    inputSchema: DokumentforteckningSchema,
    handler: (ctx, i) => skrivDokumentforteckning(ctx.client, ctx.companyId, i),
  }),
  def({
    name: 'las_dokumentforteckning',
    title: 'Projektets dokument grupperade per mapp, senaste versionen först',
    // `read`: grupperingen görs i tjänsten, så vyn, REST och MCP får exakt samma
    // familjer i samma ordning (FR-23).
    sensitivity: 'read',
    inputSchema: z.object({ project_id: UuidSchema }).strict(),
    handler: (ctx, i) => lasDokumentforteckning(ctx.client, ctx.companyId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S6.1 och Story 1.8 (B-6): kostnaden binds till avtalsdelen
  // (FR-33). Svepet köar den här åtgärden för varje kostnadsförslag — till
  // leverabeln när den har en aktiv avtalsdel, annars till strömmen eller
  // rotdelen. Ingen kodväg binder utan ett mottaget ja (`services/uppdragKostnad.ts`).
  // -------------------------------------------------------------------------
  def({
    name: 'binda_kostnad',
    title: 'Bind ett kvitto till en avtalsdel',
    // `sensitive`, inte `write` + `kravManniska`: förslaget kommer utifrån
    // (svepet), och då är kön det som gör att en människa LÄSER det innan det
    // gäller. Samma skäl som `andra_baseline`. Skillnaden mot
    // `assign_contract_part` (write) är vem som föreslår: där är människan redan
    // den som klassar sin egen tidpost.
    sensitivity: 'sensitive',
    // `contract_part_id` är OBLIGATORISKT: kvitton har inget `project_id`, så
    // delen är kvittots enda bindning till uppdraget. En kostnad binds aldrig
    // "till uppdraget" i största allmänhet.
    inputSchema: BindaKostnadSchema,
    koasAvSvepet: (i) => i.forslagsunderlag !== undefined,
    tvafas: true,
    handler: (ctx, i) => registreraJa(ctx.client, ctx.companyId, ctx, 'binda_kostnad', i,
      () => bindaKostnad(ctx.client, ctx.companyId, ctx.userId, i as never)),
    vidAvslag: (ctx, i, skal) => registreraNej(ctx.client, ctx.companyId, ctx, 'binda_kostnad', i, skal),
  }),
  // -------------------------------------------------------------------------
  // Story 4.2: människan registrerar överlämningen ur handlingen, eller returen.
  // Handling är valfri i schemat men krävs i tjänsten för överlämningen:
  // schemat körs före människospärren, som även måste fälla äldre agentanrop.
  // Mottagaren förifylls ur avtalet och kan anges där överlämningen utförs.
  // -------------------------------------------------------------------------
  def({
    name: 'bekrafta_statusbyte',
    title: 'Registrera en överlämning ur handlingen, eller en retur',
    // `write` + `kravManniska`, inte `sensitive` — samma skäl som
    // `satt_bedomning` och `tand_scopesignal`: kön finns för beslut som ska
    // LÄSAS av en människa innan de gäller, och här ÄR människan den som
    // beslutar. Spärren är att ingen ANNAN kan flytta statusen: ett agentanrop
    // fälls i executeAction med 403 `human_required`, före varje skrivning.
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        // Leverabelns kod ur registret (`uppdrag_leverabel_kod_uk`), aldrig ett
        // radsurrogat: det är koden som står i kontraktstexten och i svepets
        // förslagsnyckel.
        leverabel_kod: safeText(50),
        utfall: z.enum(STATUSUTFALL),
        handling: z.object({
          sort: z.enum(OVERLAMNINGSHANDLINGAR),
          extern_id: safeText(200),
          extern_kalla: safeText(200),
        }).strict().optional(),
        mottagare: safeText(200).refine((v) => v.trim().length > 0, 'texten får inte vara blank').optional(),
      })
      .strict().superRefine((v, ctx) => {
        if (v.utfall === 'retur' && v.mottagare !== undefined) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['mottagare'], message: 'en retur har ingen mottagare' });
        }
      }),
    // Målstatusen härleds ur `utfall` inne i tjänsten. Ett fritt statusfält i
    // indatat hade varit en ANDRA skrivväg — då kunde vilken status som helst
    // sättas på vilken leverabel som helst, och handgreppet hade bara varit ett
    // klick framför den. `bekraftat_av` härleds likaså ur den inloggade
    // användaren, aldrig ur indatat.
    handler: (ctx, i) => bekraftaStatusbyte(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S2.1, våg 1: skalans två saknade övergångar (FR-12).
  // `bekrafta_statusbyte` flyttar bara `pagar` vidare, så `ej_paborjad → pagar`
  // och `levererad → godkand` hade ingen skrivväg alls — och utan den sista
  // kunde ingen leverabel bli `godkand`, alltså kunde inget uppdrag avslutas med
  // en TOM öppna-lista (FR-8). Hela flödet är därmed:
  //
  //   ej_paborjad → pagar → levererad → godkand   (+ retur: pagar → avvisad)
  //
  // Båda är `write` + `kravManniska` av samma skäl som `bekrafta_statusbyte`:
  // ett agentanrop fälls i executeAction med 403 `human_required` FÖRE varje
  // skrivning. Ingen tid, inget svep och ingen Drive-observation flyttar en
  // status — de här stegen har ingen maskinell iakttagelse bakom sig alls, det
  // är en människa som gjorde eller fick något.
  // -------------------------------------------------------------------------
  def({
    name: 'paborja_leverabel',
    title: 'Påbörja en leverabel (ej påbörjad → pågår)',
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        // Koden ur registret (`uppdrag_leverabel_kod_uk`), aldrig ett
        // radsurrogat — samma nyckel som kontraktstexten och svepet använder.
        leverabel_kod: safeText(50),
        // Bakåtdatering inom ett fönster: aldrig i framtiden (400
        // `framtida_datum`), aldrig före avtalets `signed_date` (400
        // `fore_avtalet`). Utelämnad = nu.
        nar: IsoDateSchema.optional(),
        // Valfri med flit: ett tvingande fält lär den som har bråttom att
        // skriva "." — samma skäl som `kommentar` i `satt_bedomning`.
        notering: safeText(500).optional(),
      })
      .strict(),
    // Ingen `kanal` och ingen `mottagare`: ett påbörjande är ingen överlämning,
    // och ett tomt kanalfält i en append-only historik hade sett ut som en
    // överlämning som saknade sin form. Målstatusen härleds i tjänsten —
    // ett fritt statusfält vore en andra skrivväg.
    handler: (ctx, i) => paborjaLeverabel(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'godkann_leverabel',
    title: 'Godkänn en levererad leverabel (levererad → godkänd)',
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        leverabel_kod: safeText(50),
        nar: IsoDateSchema.optional(),
        notering: safeText(500).optional(),
        // Exakt 0072:s CHECK-villkor. HUR beskedet kom är hela dess bevisvärde
        // den dag någon frågar — obligatorisk därför, till skillnad från
        // noteringen. Ett femte värde fälls här (400 `validation_error`), och av
        // villkoret om det ändå nådde fram.
        kanal: z.enum(GODKANNANDEKANALER),
      })
      .strict(),
    // `mottagare` är INTE ett fält: den läses ur avtalets `godkannare`, och
    // saknas den skrivs ingenting alls (409 `saknad_mottagare`, FR-13). En
    // mottagare anroparen skriver in själv är ett påstående, inte ett spår —
    // samma regel som `bekraftat_av`, `satt_av_manniska` och `tand_av`.
    handler: (ctx, i) => godkannLeverabel(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Story 14.1 (FR-13): rutinvägen, den fjärde skrivvägen. Regeln är Davids
  // svar 2026-10-07 och bor i `lib/rutinregel.ts`. Åtgärden tar aldrig emot ett
  // målläge: målet läses ur regelns steg för källhändelsens typ. Det fällda
  // ändrar inget läge och blir aldrig ett tyst byte: med förslagsbara skäl köas
  // ett beslutsförslag till David (Story 14.4, `foreslagen`), annars svarar det
  // `falld` med skälen. De tre människospärrade åtgärderna ovan står kvar
  // oförändrade. Den här är `write` utan människospärr: regeln beslutar, inte
  // anroparen, och förslaget avgörs bara av David.
  // -------------------------------------------------------------------------
  def({
    name: 'registrera_rutinstatus',
    title: 'Registrera ett rutinmässigt statusbyte ur sin källhändelse',
    description: 'Anropas av Hermes med en källhändelse: ett överlämningsmejl eller överlämningsdokument, '
      + 'eller ett godkännande från avtalets godkännare. Registrerar bara det rutinregeln medger, '
      + 'svarar falld med skälen annars och tar aldrig emot ett läge.',
    sensitivity: 'write',
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        leverabel_kod: safeText(50),
        kallhandelse: z.discriminatedUnion('typ', [
          z.object({ typ: z.literal('transmittal'), handling: RutinhandlingSchema, handelse_datum: IsoDateSchema }).strict(),
          z.object({
            typ: z.literal('godkannande'),
            handling: RutinhandlingSchema,
            handelse_datum: IsoDateSchema,
            // Avsändaren som källan anger den. Den prövas mot avtalets parter i
            // regeln och blir en källuppgift, aldrig en signatur.
            godkand_av: safeText(200).refine((v) => v.trim().length > 0, 'texten får inte vara blank'),
            kanal: z.enum(GODKANNANDEKANALER),
          }).strict(),
        ]),
      })
      .strict(),
    // Anroparen blir bara köpostens begärare när det fällda köas, och tillskrivs
    // aldrig en händelse: rutinvägens rad registreras av systemet.
    handler: (ctx, i) => registreraRutinstatus(ctx.client, ctx.companyId, i as never, { userId: ctx.userId, actor: ctx.actor }),
  }),
  // -------------------------------------------------------------------------
  // Story 14.4 (FR-13, FR-40, FR-41): det fällda rutinbytet som mandatförslag.
  // Köposten skapas bara av rutinvägens fällda gren; ett direkt anrop fälls med
  // 409 `koas_av_svepet` före kön, från människa och agent. Ja och nej går genom
  // husets mottagande och verkställighet och lämnar en rad i `uppdrag_beslut`
  // med källan `koforslag`. Jaet skrivs genom rutinvägens skrivfunktion med
  // Davids id i `bekraftat_av`; nejet ändrar inget läge.
  // -------------------------------------------------------------------------
  def({
    name: 'registrera_fallt_rutinbyte',
    title: 'Registrera ett fällt rutinbyte efter Davids ja',
    description: 'Ett statusbyte som rutinregeln höll tillbaka. Köas bara av registrera_rutinstatus. '
      + 'Ja registrerar bytet med handlingen som referens och David som bekräftare; '
      + 'nej registreras med skäl och ändrar inget läge.',
    sensitivity: 'sensitive',
    inputSchema: RutinforslagSchema,
    koasAvSvepet: () => true,
    tvafas: true,
    handler: (ctx, i) => registreraJa(ctx.client, ctx.companyId, ctx, 'registrera_fallt_rutinbyte', i,
      () => verkstallRutinforslag(ctx.client, ctx.companyId, ctx.userId, i as never)),
    vidAvslag: (ctx, i, skal) => registreraNej(ctx.client, ctx.companyId, ctx, 'registrera_fallt_rutinbyte', i, skal),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S8.1, våg 4: uppdraget avslutas — med det öppna utskrivet
  // (FR-8). Avslutet stänger all skrivning mot uppdraget (0068:s trigger), så
  // det som inte skrivs ner FÖRE stängningen går aldrig att skriva ner.
  // -------------------------------------------------------------------------
  def({
    name: 'avsluta_uppdrag',
    title: 'Avsluta uppdraget och frys listan över det som stod öppet',
    // `sensitive` utan `kravManniska` (1E Del 4): förslaget får köas av vem som
    // helst, men bara en människa godkänner — och listan räknas då i
    // VERKSTÄLLIGHETSTRANSAKTIONEN efter mottagandet, inte när förslaget lades. En
    // leverabel som hinner bli godkänd däremellan står alltså inte i listan.
    sensitivity: 'sensitive',
    inputSchema: z.object({ project_id: UuidSchema }).strict(),
    // Handlern anropar ENBART tjänstefunktionen — aldrig `executeAction(
    // 'set_project_status')`. Samma regel som `andra_baseline`:
    // `set_project_status` behåller sin `kravManniska` orörd, och stängningen
    // sker genom `setProjectStatus` inuti den här enda transaktionen.
    tvafas: true,
    handler: (ctx, i: { project_id: string }) => registreraJa(ctx.client, ctx.companyId, ctx, 'avsluta_uppdrag', i,
      () => avslutaUppdrag(ctx.client, ctx.companyId, ctx.userId, i.project_id)),
    vidAvslag: (ctx, i, skal) => registreraNej(ctx.client, ctx.companyId, ctx, 'avsluta_uppdrag', i, skal),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S10.6, våg 5: kontraktsytan läses (FR-38). Var ligger
  // dokumentet, vad gäller nu, vilka tillägg har gjorts och varför, vad ingår?
  // Delarna fanns i fyra tabeller; det som saknades var EN definition som
  // svarar på hela frågan — samma svar till REST, MCP och vyn (FR-23).
  // -------------------------------------------------------------------------
  def({
    name: 'las_kontraktsyta',
    title: 'Kontraktsytan för ett avtal: dokumentets väg, det som gäller, tilläggen och scopelinjen',
    // `read` och ingen `kravManniska` (1E Del 4): ytan är avtalets eget läge
    // tillbakaläst — ingenting flyttas, ingenting beslutas, inget handgrepp.
    // Svaret bär REFERENSER till handlingen (`source_file_id`, Drive-id) och
    // aldrig dess innehåll: den som vill ha handlingen tar `get_document`, och
    // den vägen byggs inte om här (FR-38, NFR-12).
    sensitivity: 'read',
    inputSchema: z.object({ contract_id: UuidSchema }).strict(),
    handler: (ctx, i) => lasKontraktsyta(ctx.client, ctx.companyId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan S10.1, våg 6: LÄGET läses (FR-18). Kontrollytetestet — kan
  // David se läget utan att fråga? — bärs av EN läsväg, inte av fem. Vyn och
  // MCP läser samma svar, så de kan aldrig svara olika (FR-23).
  // -------------------------------------------------------------------------
  def({
    name: 'las_uppdragslage',
    title: 'Läget för ett uppdrag: förbrukning mot ram, leverabler per läge, senaste bedömning, signaler och köposter',
    // `read` och ingen `kravManniska` (1E Del 4:s tabell, rad `las_uppdragslage`):
    // läget är uppdragets egna tal tillbakalästa — ingenting flyttas, ingenting
    // beslutas, inget handgrepp. Ingen del räknas om här (FR-25): förbrukningen
    // kommer ur `get_contract_usage` och tidsunderlaget ur `list_time_entries`,
    // alltså ur husets enda takberäkning.
    sensitivity: 'read',
    inputSchema: z.object({ project_id: UuidSchema }).strict(),
    handler: (ctx, i) => lasUppdragslage(ctx.client, ctx.companyId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan Story 1.6 (B-3): en läsväg för mandatfrågor över uppdragen.
  // REST, MCP och den kommande vyn läser samma svar (FR-23, FR-40).
  // -------------------------------------------------------------------------
  def({
    name: 'las_undantag',
    title: 'Det som kräver Davids mandat över uppdragen, med täckning och färskhet',
    // Läsningen beslutar ingenting. Agentnyckeln får läsa samma underlag;
    // det tomma schemat tillåter inget beloppsfilter eller tak (FR-4).
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => lasUndantag(ctx.client, ctx.companyId),
  }),
  // -------------------------------------------------------------------------
  // Story 1.7: mänskligt nej genom kärnans enda mottagande och verkställighet.
  // -------------------------------------------------------------------------
  def({
    name: 'avboj_beslutsforslag',
    title: 'Säg nej till ett beslutsförslag i uppdraget',
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z.object({ approval_id: UuidSchema, skal: safeText(300) }).strict(),
    handler: async (ctx, i) => {
      const { rejectApproval } = await import('./execute.js');
      return avbojForslag(ctx.client, ctx.companyId, ctx, i, rejectApproval);
    },
  }),
  def({
    name: 'komplettera_beslutsforslag',
    title: 'Fyll i timmar i en fråga ur Övrigt och få förslaget omräknat',
    // `write` + `kravManniska` (architecture.md, åtgärdstabellen): David fyller i
    // timmar i sin egen fråga. Kompletteringen är varken ja eller nej. Den gamla
    // köposten ersätts och är inget mottaget beslut (B-2, IR-13, Story 1.15).
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z.object({ approval_id: UuidSchema, timmar: TimmarSchema }).strict(),
    handler: (ctx, i) => kompletteraForslag(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Uppdragsytan, överlämning #268: anteckningsloggen under Övrigt på Läget.
  // Småuppdragen (ILT) lever annars i mejl och i huvudet — och det som inte har
  // en plats i systemet finns inte den dag ett tillägg ska skrivas.
  // -------------------------------------------------------------------------
  def({
    name: 'skriv_uppdragsanteckning',
    title: 'Skriv en rad i uppdragets anteckningslogg (append-only)',
    // `write` + `kravManniska`, inte `sensitive` — samma skäl som
    // `satt_bedomning`: kön finns för beslut som ska LÄSAS av en människa innan
    // de gäller, och här ÄR människan den som skriver. Spärren är att ingen
    // ANNAN kan skriva: ett agentanrop fälls i executeAction med 403
    // `human_required`, före varje skrivning. Raden är människans egna ord
    // (0072:s princip) — en AI-skriven anteckning i en append-only logg är en
    // gissning som inte går att ta tillbaka.
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: z
      .object({
        contract_id: UuidSchema,
        // Samma tak som bedömningens kommentar: en anteckning, inte ett
        // dokument. Blanktecken passerar `min(1)` och fälls i tjänsten (400
        // `tom_anteckning`) — en tyst tom rad ser i listan ut som att något
        // skrevs.
        text: safeText(2000),
        // Utelämnad = innanför avtalet. Bocken är en människas markering att
        // läsa, aldrig en trigger: ingen automatik gör raden till ett tillägg
        // eller en scopesignal.
        utanfor_avtal: z.boolean().optional(),
      })
      .strict(),
    // `skriven_av` är INTE ett fält: avsändaren läses ur den inloggade
    // användaren. Ett indatafält hade gjort spåret till ett påstående anroparen
    // skriver om sig själv — samma lögnmöjlighet som `satt_av_manniska`,
    // `tand_av` och `bekraftat_av` finns för att utesluta.
    handler: (ctx, i) => skrivUppdragsanteckning(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Avtalet läses in ur sin egen handling (story 6). Två steg med flit: det
  // första LÄSER och skapar ingenting, det andra skriver — och mellan dem står
  // Davids formulär. Inget extraherat värde kan nå faktureringen utan att ha
  // passerat det.
  // -------------------------------------------------------------------------
  def({
    name: 'extract_contract_draft',
    title: 'Läs in avtal (PDF/bild) och föreslå avtal med faser',
    // write: filen lagras i dokumentarkivet. Men INGET avtal skapas — svaret är
    // ett utkast som kräver mänsklig granskning (requires_human_review).
    sensitivity: 'write',
    inputSchema: z
      .object({
        // Samma form som attach_document: filinnehåll som base64 (pdf/png/jpg),
        // validerat mot ändelse OCH magic bytes i fileStorage. DOCX avvisas med
        // unsupported_media — ett zip-/docx-bibliotek vore ett nytt beroende.
        filename: safeText(200),
        content_base64: z.string().min(1).max(15_000_000),
      })
      .strict(),
    handler: (ctx, i: { filename: string; content_base64: string }) =>
      extractContractDraftFromFile(ctx.client, ctx.companyId, ctx.userId, {
        filename: i.filename, contentBase64: i.content_base64,
      }),
  }),
  def({
    name: 'create_contract_from_draft',
    title: 'Skapa avtal ur utkast (avtal + alla avtalsdelar i en transaktion)',
    sensitivity: 'write',
    inputSchema: z
      .object({
        project_id: UuidSchema,
        // Utelämnad = kunden ur utkastets kundpart (org.nr, annars exakt namn),
        // och utan träff ärvs uppdragets kund av createContract.
        customer_id: UuidSchema.optional(),
        // Avtalshandlingen från extract_contract_draft.
        source_file_id: UuidSchema.optional(),
        name: safeText(200),
        signed_date: IsoDateSchema.optional(),
        payment_terms_days: z.number().int().min(0).max(365).optional(),
        hourly_rate_ore: ORE.optional(),
        notes: safeText(2000).optional(),
        parts: z
          .array(
            z.object({
              code: safeText(40),
              name: safeText(200),
              description: safeText(2000).optional(),
              // Fasens överordnade fas, angiven med KOD — utkastet känner inga
              // uuid:n, och delarna skapas i samma anrop.
              parent_code: safeText(40).optional(),
              cap_hours: z.number().nonnegative().max(999_999.99).optional(),
              cap_amount_ore: ORE.optional(),
              cap_confirmed: z.boolean().optional(),
            }).strict(),
          )
          .max(100)
          .optional(),
        // Utkastet som formuläret fylldes ur. Jämförelsen mot de inskickade
        // värdena avgör var `manually_edited` sätts, och den görs i tjänsten.
        // Schemat STRIPPAR okända fält i stället för att avvisa: det är samma
        // maskinsvar som extraktionen redan rensat en gång.
        draft: ContractDraftSchema.extend({
          requires_human_review: z.literal(true).optional(),
          model: z.string().max(200).optional(),
        }).optional(),
      })
      .strict(),
    handler: (ctx, i) => createContractFromDraft(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  // -------------------------------------------------------------------------
  // Rapporterna (story 4). Juli- och augustifelet var inte att någon räknade
  // fel — det var att godkänd, ofakturerad tid inte syntes någonstans om ingen
  // frågade. Tre lässvar, samma tjänstefunktioner som vysidan /tid, och EN
  // definition av ofakturerad tid (styrytans äldre formel är borttagen).
  // -------------------------------------------------------------------------
  def({
    name: 'unbilled_time_report',
    title: 'Ofakturerad godkänd tid per kund',
    sensitivity: 'read',
    inputSchema: z
      .object({
        customer_id: UuidSchema.optional(),
        project_id: UuidSchema.optional(),
        // Skärdatum, default idag. Styr också betalningsperioden: första dagen
        // i datumets kalendermånad t.o.m. datumet.
        to: IsoDateSchema.optional(),
      })
      .strict(),
    handler: (ctx, i) => unbilledTimeReport(ctx.client, ctx.companyId, i as never),
  }),
  def({
    name: 'idle_projects_report',
    title: 'Uppdrag som ligger still',
    sensitivity: 'read',
    inputSchema: z.object({ days: z.number().int().min(1).max(3650).optional() }).strict(),
    handler: (ctx, i) => idleProjectsReport(ctx.client, ctx.companyId, i as never),
  }),
  def({
    name: 'contract_usage_report',
    title: 'Avtalsförbrukning mot tak (alla avtal)',
    sensitivity: 'read',
    // Utan indata: listContracts bär redan hela svaret, och ett filter som
    // ingen bett om är ett sätt att missa den del som spruckit.
    inputSchema: z.object({}).strict(),
    handler: (ctx) => contractUsageReport(ctx.client, ctx.companyId),
  }),
  def({
    name: 'set_work_actor_user',
    title: 'Koppla aktör till användarkonto',
    // KÄNSLIG: kopplingen aktör→konto är det RLS läser för att avgöra vem som
    // får se ett projekt och dess tid (0053). En AI som kunde ändra den utan
    // godkännande kunde flytta åtkomst — samma sorts konsekvens som att flytta
    // pengar. Ägare/admin krävs dessutom, och målanvändaren måste vara medlem.
    sensitivity: 'sensitive',
    inputSchema: z.object({ actor_id: UuidSchema, user_id: UuidSchema.nullable() }).strict(),
    handler: (ctx, i: { actor_id: string; user_id: string | null }) =>
      setWorkActorUser(ctx.client, ctx.companyId, ctx.userId, ctx.role, i.actor_id, i.user_id),
  }),
  def({
    name: 'assign_project_actor',
    title: 'Tilldela aktör till projekt',
    // KÄNSLIG av samma skäl som set_work_actor_user: tilldelningen ÄR
    // behörigheten. Ägare/admin kontrolleras både i tjänstelagret och i policyn.
    sensitivity: 'sensitive',
    inputSchema: z.object({ project_id: UuidSchema, actor_id: UuidSchema }).strict(),
    handler: (ctx, i: { project_id: string; actor_id: string }) =>
      assignProjectActor(ctx.client, ctx.companyId, ctx.userId, ctx.role, i.project_id, i.actor_id),
  }),
  def({
    name: 'unassign_project_actor',
    title: 'Ta bort aktör från projekt',
    // Känslig som sin motsats: att dra tillbaka åtkomst ska också synas i kön.
    sensitivity: 'sensitive',
    inputSchema: z.object({ project_id: UuidSchema, actor_id: UuidSchema }).strict(),
    handler: (ctx, i: { project_id: string; actor_id: string }) =>
      unassignProjectActor(ctx.client, ctx.companyId, ctx.userId, ctx.role, i.project_id, i.actor_id),
  }),
  def({
    name: 'list_project_assignments',
    title: 'Lista uppdragstilldelningar',
    sensitivity: 'read',
    inputSchema: z.object({ project_id: UuidSchema.optional() }).strict(),
    handler: (ctx, i: { project_id?: string }) =>
      listProjectAssignments(ctx.client, ctx.companyId, { project_id: i.project_id }),
  }),
  def({
    name: 'list_work_actors',
    title: 'Lista aktörer (vem som utför arbete)',
    sensitivity: 'read',
    inputSchema: z.object({ active: z.boolean().optional() }).strict(),
    handler: (ctx, i: { active?: boolean }) => listWorkActors(ctx.client, ctx.companyId, { active: i.active }),
  }),
  def({
    name: 'upsert_work_actor',
    title: 'Lägg upp/uppdatera aktör med inköpskostnad',
    sensitivity: 'write',
    inputSchema: z
      .object({
        name: safeText(150),
        kind: z.enum(['internal', 'subcontractor']).optional(),
        employee_id: UuidSchema.optional(),
        supplier_id: UuidSchema.optional(),
        // INKÖPSKOSTNAD per timme — inte priset mot kund. Marginal = pris − kostnad.
        cost_rate_ore: OreSchema.optional(),
        active: z.boolean().optional(),
        notes: safeText(500).optional(),
      })
      .strict(),
    handler: (ctx, i) => upsertWorkActor(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'import_sie',
    title: 'Importera SIE-fil (konton + verifikat)',
    sensitivity: 'sensitive',
    inputSchema: z.object({ fiscal_year_id: UuidSchema, sie_content: z.string().min(1).max(4_000_000) }).strict(),
    handler: (ctx, i: { fiscal_year_id: string; sie_content: string }) =>
      importSie(ctx.client, ctx.companyId, ctx.userId, i.fiscal_year_id, parseSie(i.sie_content)),
  }),
  def({
    name: 'import_bank_csv',
    title: 'Importera bank-CSV',
    sensitivity: 'write',
    inputSchema: z.object({ csv_content: z.string().min(1).max(4_000_000) }).strict(),
    handler: (ctx, i: { csv_content: string }) => importBankCsv(ctx.client, ctx.companyId, ctx.userId, i.csv_content),
  }),
  def({
    name: 'list_bank_transactions',
    title: 'Lista importerade banktransaktioner',
    sensitivity: 'read',
    inputSchema: z.object({ reconciled: z.boolean().optional() }).strict(),
    handler: (ctx, i: { reconciled?: boolean }) => listBankTransactions(ctx.client, ctx.companyId, { reconciled: i.reconciled }),
  }),
  def({
    name: 'reconcile_bank_transaction',
    title: 'Markera banktransaktion som avstämd',
    sensitivity: 'write',
    inputSchema: z.object({ transaction_id: UuidSchema, reconciled: z.boolean() }).strict(),
    handler: (ctx, i: { transaction_id: string; reconciled: boolean }) =>
      setBankTransactionReconciled(ctx.client, ctx.companyId, ctx.userId, i.transaction_id, i.reconciled),
  }),
  def({
    name: 'list_employees',
    title: 'Lista anställda',
    sensitivity: 'read',
    inputSchema: z.object({ active: z.boolean().optional() }).strict(),
    handler: (ctx, i: { active?: boolean }) => listEmployees(ctx.client, ctx.companyId, { active: i.active }),
  }),
  def({
    name: 'create_employee',
    title: 'Lägg till anställd',
    sensitivity: 'write',
    inputSchema: z.object({
      name: safeText(200), personnummer: safeText(20).optional(), email: EmailSchema.optional(),
      monthly_salary_ore: OreSchema, tax_rate: z.number().int().min(0).max(100).optional(),
      employment_type: safeText(40).optional(),
    }).strict(),
    handler: (ctx, i) => createEmployee(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),
  def({
    name: 'set_employee_active',
    title: 'Aktivera/avsluta anställd',
    sensitivity: 'write',
    inputSchema: z.object({ employee_id: UuidSchema, active: z.boolean() }).strict(),
    handler: (ctx, i: { employee_id: string; active: boolean }) => setEmployeeActive(ctx.client, ctx.companyId, ctx.userId, i.employee_id, i.active),
  }),
  def({
    name: 'list_payslips',
    title: 'Lista lönebesked',
    sensitivity: 'read',
    inputSchema: z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }).strict(),
    handler: (ctx, i: { period?: string }) => listPayslips(ctx.client, ctx.companyId, { period: i.period }),
  }),
  def({
    name: 'create_payslip',
    title: 'Skapa lönebesked (utkast)',
    sensitivity: 'write',
    // tax_ore = manuell jämkning; utelämnad slås skatten upp i tabell 30 för
    // utbetalningsårets tabell (platt tax_rate som fallback utanför intervallet).
    // payment_date default: den 25:e i perioden med svensk bankdagsregel.
    // Semesterersättning: include_vacation_pay → 12 %, vacation_pay_ore → eget belopp.
    inputSchema: z.object({
      employee_id: UuidSchema, period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      gross_ore: OreSchema.optional(), tax_ore: OreSchema.optional(),
      payment_date: IsoDateSchema.optional(),
      vacation_pay_ore: OreSchema.optional(), include_vacation_pay: z.boolean().optional(),
    }).strict(),
    handler: (ctx, i: { employee_id: string; period: string; gross_ore?: number; tax_ore?: number; payment_date?: string; vacation_pay_ore?: number; include_vacation_pay?: boolean }) =>
      createPayslip(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'payroll_year_summary',
    title: 'Ackumulerad lön per kalenderår (brutto/skatt/netto/arbetsgivaravgift)',
    sensitivity: 'read',
    inputSchema: z.object({ year: z.number().int().min(2000).max(2100), employee_id: UuidSchema.optional() }).strict(),
    handler: (ctx, i: { year: number; employee_id?: string }) =>
      payrollYearSummary(ctx.client, ctx.companyId, i.year, { employee_id: i.employee_id }),
  }),
  def({
    name: 'recalculate_draft_payslips',
    title: 'Räkna om skatten på obokade lönebesked (tabell 30)',
    sensitivity: 'write',
    inputSchema: z.object({
      from_period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
      to_period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
    }).strict(),
    handler: (ctx, i: { from_period?: string; to_period?: string }) =>
      recalculateDraftPayslips(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'book_payslip',
    title: 'Bokför lönebesked (bruttometod fr.o.m. 2026-09: 7010 D brutto + 7510 D avgift / 2710 K skatt + 2731 K avgift + 1930 K netto)',
    sensitivity: 'sensitive',
    // payment_date default: lönebeskedets utbetalningsdatum. fiscal_year_id
    // utelämnad härleds ur datumet (kräver olåst räkenskapsår).
    inputSchema: z.object({ payslip_id: UuidSchema, fiscal_year_id: UuidSchema.optional(), payment_date: IsoDateSchema.optional() }).strict(),
    handler: (ctx, i: { payslip_id: string; fiscal_year_id?: string; payment_date?: string }) =>
      bookPayslip(ctx.client, ctx.companyId, ctx.userId, i.payslip_id, i.fiscal_year_id, i.payment_date),
  }),
  def({
    name: 'book_payroll_tax',
    title: 'Bokför skattekontobetalning för lön (bruttometod fr.o.m. 2026-09: 2710 D skatt + 2731 D avgift / 1930 K betalt, öresdiff 3740)',
    sensitivity: 'sensitive',
    // Beloppet föreslås ur periodens lönebesked (avrundat till hela kronor);
    // payment_date default: den 12:e månaden efter med bankdagsregeln.
    inputSchema: z.object({
      period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      fiscal_year_id: UuidSchema.optional(),
      payment_date: IsoDateSchema.optional(),
      amount_ore: OreSchema.optional(),
    }).strict(),
    handler: (ctx, i: { period: string; fiscal_year_id?: string; payment_date?: string; amount_ore?: number }) =>
      bookPayrollTax(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'create_receipt',
    title: 'Skapa kvittoutkast',
    sensitivity: 'write',
    inputSchema: z
      .object({
        supplier_id: UuidSchema.optional(),
        receipt_date: IsoDateSchema,
        description: safeText(300),
        net_ore: z.number().int().positive().safe(),
        vat_rate: VAT,
        expense_account: ACCOUNT,
        payment_account: ACCOUNT.optional(),
      })
      .strict(),
    handler: (ctx, i) => createReceipt(ctx.client, ctx.companyId, ctx.userId, i as never),
  }),

  // Kvittobilagorna (beslut #178). Tre steg, och steg 2 är INTE ett MCP-anrop:
  // en kvittobild ryms inte som verktygsargument (1,3 MB blir ~1,7 M tecken
  // base64), så bara metadata går genom MCP och bytesen går direkt till API:t.
  // Alla tre är `write`: de skapar underlag, de flyttar inga pengar — precis
  // som create_receipt körs de direkt utan godkännande.
  def({
    name: 'create_receipt_upload_url',
    title:
      'Steg 1 av 3 — begär en uppladdningslänk för en kvittobilaga (returnerar upload_url, file_id, expires_at). ' +
      'Steg 2 sker UTANFÖR MCP: gör en HTTP PUT med filens råa bytes mot upload_url (engångs, giltig 15 minuter). ' +
      'Steg 3 är confirm_receipt_file(file_id). Tillåtet: image/jpeg, image/png, image/heic, application/pdf, högst 25 MB',
    sensitivity: 'write',
    inputSchema: z.object({
      receipt_id: UuidSchema,
      filename: safeText(300),
      mime_type: z.enum(TILLATNA_BILAGE_MIME),
      size_bytes: z.number().int().positive().max(MAX_BILAGA_BYTES),
    }).strict(),
    handler: (ctx, i: { receipt_id: string; filename: string; mime_type: BilageMime; size_bytes: number }) =>
      skapaUppladdningsLank(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'confirm_receipt_file',
    title:
      'Steg 3 av 3 — bekräfta en uppladdad kvittobilaga: servern läser objektet, sparar sha256 och aktiverar bilagan. ' +
      'Körs efter PUT:en mot upload_url. Bilagor får bifogas både före och efter book_receipt; på ett bokfört kvitto ' +
      'är bilagan oföränderlig, och en felaktig bilaga rättas genom att ladda upp rätt och ange ersatter_file_id',
    sensitivity: 'write',
    inputSchema: z.object({
      file_id: UuidSchema,
      ersatter_file_id: UuidSchema.optional(),
    }).strict(),
    handler: (ctx, i: { file_id: string; ersatter_file_id?: string }) =>
      bekraftaBilaga(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'get_receipt_file_url',
    title:
      'Hämta en kortlivad nedladdningslänk (signerad GET, 5 minuter) till en bekräftad kvittobilaga, ' +
      'med filnamn, mime-typ, storlek och sha256. Nedladdningen sker utanför MCP',
    sensitivity: 'write',
    inputSchema: z.object({ file_id: UuidSchema }).strict(),
    handler: (ctx, i: { file_id: string }) =>
      hamtaBilagelank(ctx.client, ctx.companyId, ctx.userId, i.file_id),
  }),

  def({
    name: 'add_contact',
    title: 'Lägg till kontaktperson',
    sensitivity: 'write',
    inputSchema: z.object({
      party_type: PartyTypeSchema, party_id: UuidSchema, name: safeText(150),
      email: EmailSchema.optional(), phone: safeText(40).optional(), role: safeText(80).optional(), is_primary: z.boolean().optional(),
    }).strict(),
    handler: (ctx, i: { party_type: 'customer' | 'supplier'; party_id: string; name: string; email?: string; phone?: string; role?: string; is_primary?: boolean }) =>
      addContact(ctx.client, ctx.companyId, ctx.userId, { partyType: i.party_type, partyId: i.party_id, name: i.name, email: i.email, phone: i.phone, role: i.role, isPrimary: i.is_primary }),
  }),
  def({
    name: 'upsert_contact',
    title: 'Skapa eller uppdatera kontaktperson (idempotent)',
    sensitivity: 'write',
    // CRM E1: körs en synk om ska den UPPDATERA, inte lägga en dubblett.
    // Nyckel: e-post när den finns, annars namnet inom samma part.
    inputSchema: z.object({
      party_type: PartyTypeSchema, party_id: UuidSchema, name: safeText(150),
      email: EmailSchema.optional(), phone: safeText(40).optional(),
      role: safeText(80).optional(), is_primary: z.boolean().optional(),
    }).strict(),
    handler: (ctx, i: { party_type: 'customer' | 'supplier'; party_id: string; name: string; email?: string; phone?: string; role?: string; is_primary?: boolean }) =>
      upsertContact(ctx.client, ctx.companyId, ctx.userId, {
        partyType: i.party_type, partyId: i.party_id, name: i.name,
        email: i.email, phone: i.phone, role: i.role, isPrimary: i.is_primary,
      }),
  }),
  def({
    name: 'list_contacts',
    title: 'Lista kontaktpersoner på en part',
    sensitivity: 'read',
    // CRM E1: utan denna kan agenten skriva kontakter men aldrig läsa tillbaka
    // dem — och därmed inte veta om den redan skrivit dem.
    inputSchema: z.object({ party_type: PartyTypeSchema, party_id: UuidSchema }).strict(),
    handler: (ctx, i: { party_type: 'customer' | 'supplier'; party_id: string }) =>
      listContacts(ctx.client, ctx.companyId, i.party_type, i.party_id),
  }),
  def({
    name: 'list_notes',
    title: 'Lista anteckningar på en part',
    sensitivity: 'read',
    inputSchema: z.object({ party_type: PartyTypeSchema, party_id: UuidSchema }).strict(),
    handler: (ctx, i: { party_type: 'customer' | 'supplier'; party_id: string }) =>
      listNotes(ctx.client, ctx.companyId, i.party_type, i.party_id),
  }),
  def({
    name: 'get_party_crm',
    title: 'Hämta partens CRM-bild (kontakter, anteckningar, taggar)',
    sensitivity: 'read',
    // Parten finns i bokföringen och är alltid 'foretag'; 'privat' ger tomma listor.
    inputSchema: z.object({ party_type: PartyTypeSchema, party_id: UuidSchema, sfar: SfarFilterSchema.optional() }).strict(),
    handler: (ctx, i: { party_type: 'customer' | 'supplier'; party_id: string; sfar?: SfarFilter }) =>
      getPartyCrm(ctx.client, ctx.companyId, i.party_type, i.party_id, { sfar: i.sfar }),
  }),
  def({
    name: 'get_customer',
    title: 'Hämta en kund',
    sensitivity: 'read',
    inputSchema: z.object({ customer_id: UuidSchema }).strict(),
    handler: (ctx, i: { customer_id: string }) => getCustomer(ctx.client, ctx.companyId, i.customer_id),
  }),
  def({
    name: 'get_supplier',
    title: 'Hämta en leverantör',
    sensitivity: 'read',
    inputSchema: z.object({ supplier_id: UuidSchema }).strict(),
    handler: (ctx, i: { supplier_id: string }) => getSupplier(ctx.client, ctx.companyId, i.supplier_id),
  }),

  // --- CRM E2: relationsdata i schemat `crm` ---------------------------------
  // Skilt från kund-/leverantörsregistret ovan: ett prospekt får inte läggas
  // som kund innan affären är vunnen, och relationsdata är inte
  // räkenskapsinformation (egen gallring, aldrig med i SIE eller revisorsvy).
  def({
    name: 'upsert_crm_organization',
    title: 'Lägg upp/uppdatera organisation (prospekt eller kund)',
    sensitivity: 'write',
    inputSchema: z
      .object({
        // Anges när raden redan är känd (rättning i vyn). Utan den matchas namnet.
        organization_id: UuidSchema.optional(),
        // Med organization_id får namnet utelämnas (oförändrat); annars kräver tjänsten det.
        name: safeText(200).optional(),
        org_number: safeText(20).optional(),
        website: safeText(200).optional(),
        // Sätts när prospektet blivit kund. Kunduppgifterna kopieras inte hit.
        customer_id: UuidSchema.optional(),
        status: z.enum(['prospect', 'customer', 'partner', 'former', 'archived']).optional(),
        source: safeText(200).optional(),
        notes: safeText(2000).optional(),
        // Utelämnad: ny rad blir 'foretag', befintlig behåller sin. En privat
        // organisation kräver bara namn och kopplas aldrig till kundregistret.
        sfar: SfarSchema.optional(),
        // Vad organisationen är för oss, skild från status.
        roll: OrgRollSchema.optional(),
      })
      .strict(),
    handler: (ctx, i) => upsertOrganization(ctx.client, ctx.companyId, ctx.userId, i as never,
      { source: sourceForActor(ctx.actor) }),
  }),
  def({
    name: 'list_crm_organizations',
    title: 'Lista organisationer med senaste kontakt',
    sensitivity: 'read',
    inputSchema: z.object({
      status: z.enum(['prospect', 'customer', 'partner', 'former', 'archived']).optional(),
      sfar: SfarFilterSchema.optional(),
    }).strict(),
    handler: (ctx, i: { status?: 'prospect' | 'customer' | 'partner' | 'former' | 'archived'; sfar?: SfarFilter }) =>
      listOrganizations(ctx.client, ctx.companyId, { status: i.status, sfar: i.sfar }),
  }),
  def({
    name: 'get_crm_organization',
    title: 'Hämta organisationens relation (personer, kontakter, åtaganden)',
    sensitivity: 'read',
    inputSchema: z.object({ organization_id: UuidSchema }).strict(),
    handler: (ctx, i: { organization_id: string }) => getOrganization(ctx.client, ctx.companyId, i.organization_id),
  }),
  // F4: "stämmer". Det billigaste handgreppet i hela ytan — en människa intygar
  // ett värde AI:t gissat, utan att ändra det. Därefter kan ingen synk skriva
  // över det. Fältnamnet kommer ur en enum, aldrig ur fri text: en skrivning som
  // pekar ut en kolumn byggs på allowlist.
  def({
    name: 'confirm_crm_value',
    title: 'Bekräfta en uppgift (gissning blir beslut)',
    sensitivity: 'write',
    // MCP-spec kräver type:"object" på toppnivån i tools/list — därför ETT objekt
    // med superRefine i stället för z.union (som ger anyOf utan type).
    inputSchema: z
      .object({
        organization_id: UuidSchema.optional(),
        person_id: UuidSchema.optional(),
        interaction_id: UuidSchema.optional(),
        commitment_id: UuidSchema.optional(),
        field: z.enum([
          'name', 'org_number', 'website', 'customer_id', 'status', 'notes',
          'email', 'phone', 'role_title', 'organization_id',
          'occurred_at', 'channel', 'direction', 'summary', 'body', 'due_date',
        ]),
      })
      .strict()
      .superRefine((v, ctx) => {
        const orgFields = ['name', 'org_number', 'website', 'customer_id', 'status', 'notes'];
        const personFields = ['name', 'email', 'phone', 'role_title', 'organization_id'];
        const interactionFields = ['occurred_at', 'channel', 'direction', 'summary'];
        const commitmentFields = ['direction', 'body', 'due_date', 'status', 'occurred_at'];
        if ([v.organization_id, v.person_id, v.interaction_id, v.commitment_id].filter(Boolean).length !== 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'ange exakt ett av organization_id, person_id, interaction_id och commitment_id',
            path: ['organization_id'],
          });
          return;
        }
        const allowed = v.organization_id ? orgFields : v.person_id ? personFields : v.interaction_id ? interactionFields : commitmentFields;
        if (!allowed.includes(v.field)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `field '${v.field}' är inte giltigt för det valda målet`,
            path: ['field'],
          });
        }
      }),
    handler: (ctx, i: { organization_id?: string; person_id?: string; interaction_id?: string; commitment_id?: string; field: string }) =>
      confirmCrmValue(ctx.client, ctx.companyId, ctx.userId, ctx.actor,
        Object.hasOwn(i, 'organization_id') ? { organization_id: i.organization_id! }
          : Object.hasOwn(i, 'person_id') ? { person_id: i.person_id! }
          : Object.hasOwn(i, 'interaction_id') ? { interaction_id: i.interaction_id! }
          : { commitment_id: i.commitment_id! }, i.field),
  }),
  def({
    name: 'upsert_crm_person',
    title: 'Lägg upp/uppdatera person',
    sensitivity: 'write',
    // Ett objekt med superRefine, inte z.union: MCP kräver type:"object" överst.
    inputSchema: z
      .object({
        // Anges när personen redan är känd (rättning i vyn, story 4.3): uppslaget
        // görs då på id och aldrig på namn eller e-post, och namnet får utelämnas.
        person_id: UuidSchema.optional(),
        name: safeText(150).optional(),
        email: EmailSchema.optional(),
        phone: safeText(40).optional(),
        role_title: safeText(150).optional(),
        organization_id: UuidSchema.optional(),
        // Personkortet i brain-vaulten. CRM:et äger inte omdömet — det pekar på det.
        external_ref: safeText(300).optional(),
        notes: safeText(2000).optional(),
        // Utelämnad: ny person blir 'foretag', befintlig behåller sin.
        sfar: SfarSchema.optional(),
      })
      .strict()
      .superRefine((v, ctx) => {
        // Utan id är namnet nyckeln.
        if (v.person_id === undefined && v.name === undefined) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'name krävs utan person_id', path: ['name'] });
        }
      }),
    handler: (ctx, i) => upsertPerson(ctx.client, ctx.companyId, ctx.userId, i as never,
      { source: sourceForActor(ctx.actor) }),
  }),
  def({
    name: 'list_crm_people',
    title: 'Lista personer med senaste kontakt',
    sensitivity: 'read',
    inputSchema: z.object({ organization_id: UuidSchema.optional() }).strict(),
    handler: (ctx, i: { organization_id?: string }) =>
      listPeople(ctx.client, ctx.companyId, { organization_id: i.organization_id }),
  }),
  def({
    name: 'record_crm_interaction',
    title: 'Registrera kontaktpunkt (mail, möte, samtal, ärende)',
    sensitivity: 'write',
    inputSchema: z
      .object({
        person_id: UuidSchema.optional(),
        organization_id: UuidSchema.optional(),
        occurred_at: IsoDateTimeSchema,
        channel: z.enum(['email', 'meeting', 'call', 'issue', 'note']),
        direction: z.enum(['inbound', 'outbound', 'internal']).optional(),
        summary: safeText(2000),
        // Tidrapportering är medvetet ingen giltig källa — se migration 0052.
        source_system: z.enum(['gmail', 'calendar', 'linear', 'manual']),
        source_ref: safeText(300).optional(),
      })
      .strict(),
    handler: (ctx, i) => recordInteraction(ctx.client, ctx.companyId, ctx.userId, i as never, { source: sourceForActor(ctx.actor) }),
  }),
  def({
    name: 'record_crm_commitment',
    title: 'Registrera åtagande (vem lovade vad, var det sades)',
    description: 'Anropa när David i samtalet nämner ett löfte han gett eller fått. '
      + 'Löftestiden (occurred_at) är den tid han anger, annars samtalets tidpunkt. '
      + 'Källan (source_system) är manual.',
    sensitivity: 'write',
    inputSchema: z
      .object({
        person_id: UuidSchema.optional(),
        organization_id: UuidSchema.optional(),
        direction: z.enum(['we_owe', 'they_owe']),
        body: safeText(2000),
        due_date: IsoDateSchema.optional(),
        occurred_at: IsoDateTimeSchema,
        source_system: z.enum(['gmail', 'calendar', 'linear', 'manual']),
        source_ref: safeText(300).optional(),
        // Utelämnad: ärvs från organisationen, annars personen, annars 'foretag'.
        sfar: SfarSchema.optional(),
        // Steg 3 (krav 5): lägg åtagandet på «Privat (<förnamn>)», bolagets privata
        // intern-organisation, för ett privat ärende utan motpart. Den skapas i
        // samma transaktion första gången den behövs. I stället för organization_id.
        privat_intern: z.literal(true).optional(),
      })
      .strict()
      .superRefine((v, ctx) => {
        if (v.privat_intern && v.organization_id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'ange privat_intern eller organization_id, inte båda',
            path: ['privat_intern'],
          });
        }
      }),
    handler: async (ctx, i) => {
      const { privat_intern: privatIntern, ...atagande } = i as { privat_intern?: true } & Record<string, unknown>;
      const org = privatIntern
        ? (await sakerstallPrivatIntern(ctx.client, ctx.companyId, ctx.userId, sourceForActor(ctx.actor))).id
        : undefined;
      return recordCommitment(ctx.client, ctx.companyId, ctx.userId,
        { ...atagande, ...(org ? { organization_id: org } : {}) } as never, { source: sourceForActor(ctx.actor) });
    },
  }),
  def({
    name: 'update_crm_interaction',
    title: 'Rätta en kontaktpunkt (bara fälten du skickar)',
    sensitivity: 'write',
    inputSchema: z.object({
      interaction_id: UuidSchema,
      summary: correctionText().optional(),
      channel: z.enum(['email', 'meeting', 'call', 'issue', 'note']).optional(),
      direction: z.enum(['inbound', 'outbound', 'internal']).optional(),
      occurred_at: IsoDateTimeSchema.optional(),
    }).strict(),
    handler: (ctx, i) => updateInteraction(ctx.client, ctx.companyId, ctx.userId, i as never, { source: sourceForActor(ctx.actor) }),
  }),
  def({
    name: 'update_crm_commitment',
    title: 'Rätta ett åtagande (bara fälten du skickar)',
    sensitivity: 'write',
    inputSchema: z.object({
      commitment_id: UuidSchema,
      body: correctionText().optional(),
      direction: z.enum(['we_owe', 'they_owe']).optional(),
      due_date: IsoDateSchema.nullable().optional(),
      occurred_at: IsoDateTimeSchema.optional(),
    }).strict(),
    handler: (ctx, i) => updateCommitment(ctx.client, ctx.companyId, ctx.userId, i as never, { source: sourceForActor(ctx.actor) }),
  }),
  def({
    name: 'set_crm_commitment_status',
    title: 'Markera åtagande som klart/avskrivet',
    sensitivity: 'write',
    inputSchema: z.object({ commitment_id: UuidSchema, status: z.enum(['open', 'done', 'dropped']) }).strict(),
    handler: (ctx, i: { commitment_id: string; status: 'open' | 'done' | 'dropped' }) =>
      setCommitmentStatus(ctx.client, ctx.companyId, ctx.userId, i.commitment_id, i.status, ctx.actor),
  }),
  def({
    name: 'log_contact',
    title: 'Logga kontakt (snabbregistrering)',
    // Handgreppet som INTE ska kräva AI: fem sekunder, ett klick, klockan
    // nollställd. Går det inte snabbare än en papperslapp används det inte.
    sensitivity: 'write',
    inputSchema: z.object({
      organization_id: UuidSchema.optional(),
      person_id: UuidSchema.optional(),
      channel: z.enum(['email', 'meeting', 'call', 'note']).optional(),
      summary: safeText(2000).optional(),
      occurred_at: IsoDateTimeSchema.optional(),
    }).strict(),
    handler: (ctx, i) => logContact(ctx.client, ctx.companyId, ctx.userId, i as never, ctx.actor),
  }),
  def({
    name: 'snooze_crm_commitment',
    title: 'Skjut upp åtagande i dagsytan',
    sensitivity: 'write',
    inputSchema: z.object({ commitment_id: UuidSchema, days: z.number().int().min(1).max(365) }).strict(),
    handler: (ctx, i: { commitment_id: string; days: number }) =>
      snoozeCommitment(ctx.client, ctx.companyId, ctx.userId, i.commitment_id, i.days),
  }),
  def({
    name: 'set_crm_relation_nudge',
    title: 'Skjut upp eller tysta en relations påminnelser',
    sensitivity: 'write',
    inputSchema: z.object({
      organization_id: UuidSchema,
      snooze_days: z.number().int().min(1).max(3650).optional(),
      muted: z.boolean().optional(),
      // F5: egen tystnadsgräns. null = återgå till bolagets standard.
      cadence_days: z.number().int().min(1).max(3650).nullable().optional(),
    }).strict(),
    handler: (ctx, i: { organization_id: string; snooze_days?: number; muted?: boolean; cadence_days?: number | null }) =>
      setRelationNudge(ctx.client, ctx.companyId, ctx.userId, i.organization_id,
        {
          snooze_days: i.snooze_days, muted: i.muted,
          ...('cadence_days' in i ? { cadence_days: i.cadence_days } : {}),
        }),
  }),
  // F5: dubbletter är ingen bugg i synken utan en följd av att data kommer från
  // flera håll — Gmail säger "Nordic Vision Retail", kundregistret säger
  // "Nordic Vision Retail AB". Utan sammanslagning delas historiken i två, och
  // ett kort som ser komplett ut saknar hälften.
  def({
    name: 'merge_crm_organizations',
    title: 'Slå ihop två organisationer (dubbletter)',
    sensitivity: 'sensitive',
    inputSchema: z.object({ keep_id: UuidSchema, merge_id: UuidSchema }).strict(),
    handler: (ctx, i: { keep_id: string; merge_id: string }) =>
      mergeOrganizations(ctx.client, ctx.companyId, ctx.userId, i.keep_id, i.merge_id),
  }),
  // Gravstenens ångerknapp. Sammanslagningen är känslig (den flyttar historik
  // och går inte att göra ogjord) — att lyfta ett namn ur gravstenen är
  // motsatsen: det förstör ingenting, det öppnar bara namnet för en egen rad
  // igen. Blir "Hermes" en riktig kund 2027 ska det inte kräva ett godkännande
  // att säga så; en ångerknapp bakom en kö är ingen ångerknapp. Går den fel går
  // den att gå tillbaka: nästa synk lägger upp raden, och den kan slås ihop igen.
  def({
    name: 'remove_crm_name_alias',
    title: 'Ta bort ett tidigare namn (öppna det för en egen relation igen)',
    sensitivity: 'write',
    inputSchema: z.object({ name: safeText(200) }).strict(),
    handler: (ctx, i: { name: string }) =>
      removeOrganizationNameAlias(ctx.client, ctx.companyId, ctx.userId, i.name),
  }),
  // A-4: David avgör varje namnpar; ja ger alias, nej ger ett sparat besked.
  def({
    name: 'merge_crm_name_variant',
    title: 'Räkna ett namn som bolagsformsvariant av en relation',
    sensitivity: 'sensitive',
    inputSchema: z.object({
      organization_id: UuidSchema,
      name: safeText(200).refine((v) => v.trim().length > 0, 'namnet får inte vara tomt'),
    }).strict(),
    tvafas: true,
    handler: (ctx, i: { organization_id: string; name: string }) =>
      acceptNameVariant(ctx.client, ctx.companyId, ctx.userId, i),
    vidAvslag: (ctx, i: { organization_id: string; name: string }) =>
      rejectNameVariant(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'merge_crm_people',
    title: 'Slå ihop två personer (dubbletter)',
    sensitivity: 'sensitive',
    inputSchema: z.object({ keep_id: UuidSchema, merge_id: UuidSchema }).strict(),
    handler: (ctx, i: { keep_id: string; merge_id: string }) =>
      mergePeople(ctx.client, ctx.companyId, ctx.userId, i.keep_id, i.merge_id),
  }),
  // Story 9.1 (FR-42, A-6): en roll i ett uppdrag är ett omdöme, därför
  // kravManniska och inte sensitive. En kö hade låtit en agent föreslå omdömet;
  // spärren sitter i executeAction, så REST, MCP och vyn omfattas alla tre.
  def({
    name: 'link_crm_person_contract',
    title: 'Koppla en person till ett uppdrag med en roll',
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: ContractRoleInputSchema,
    handler: (ctx, i) => linkPersonContract(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'unlink_crm_person_contract',
    title: 'Ta bort en persons roll i ett uppdrag',
    sensitivity: 'write',
    kravManniska: true,
    inputSchema: ContractRoleInputSchema,
    handler: (ctx, i) => unlinkPersonContract(ctx.client, ctx.companyId, ctx.userId, i),
  }),
  def({
    name: 'search_crm',
    title: 'Sök i relationer, personer, kunder och leverantörer',
    sensitivity: 'read',
    inputSchema: z.object({
      query: safeText(120), limit: z.number().int().min(1).max(50).optional(), sfar: SfarFilterSchema.optional(),
    }).strict(),
    handler: (ctx, i: { query: string; limit?: number; sfar?: SfarFilter }) =>
      searchCrm(ctx.client, ctx.companyId, i.query, i.limit, { sfar: i.sfar }),
  }),
  def({
    name: 'list_crm_commitments',
    title: 'Lista åtaganden',
    sensitivity: 'read',
    inputSchema: z.object({
      status: z.enum(['open', 'done', 'dropped']).optional(),
      due_before: IsoDateSchema.optional(),
      sfar: SfarFilterSchema.optional(),
      // FR-39: utelämnat följer brytaren, samma som Idag och crm_today läser.
      include_unconfirmed_ai: z.boolean().optional(),
    }).strict(),
    handler: (ctx, i: { status?: 'open' | 'done' | 'dropped'; due_before?: string; sfar?: SfarFilter; include_unconfirmed_ai?: boolean }) =>
      listCommitments(ctx.client, ctx.companyId, {
        status: i.status, due_before: i.due_before, sfar: i.sfar,
        include_unconfirmed_ai: i.include_unconfirmed_ai ?? INCLUDE_UNCONFIRMED_AI_COMMITMENTS,
      }),
  }),
  // Steg 3 (B, leads beslut 18/11): byt sfär på en organisation, en person eller
  // ett åtagande. Gränsen mot bokföringen gäller också bytet, klara och avskrivna
  // åtaganden rörs aldrig, och en organisations öppna åtaganden följer med bara
  // när anropet säger det uttryckligen. Vyns «Rätta uppgifter» går hit.
  //
  // Rättningsvarv 3b (krav 8, «David godkänner listan innan något flyttas»): en
  // agents byte på en befintlig post verkställs inte direkt. Tjänsten prövar det
  // och kastar KraverGodkannandeError före första skrivningen, och förslaget läggs
  // i Att göra. En människa (vyn, en människas token, ett godkänt förslag) byter
  // direkt. Ett anrop som inte ändrar något, och en vägran, köas inte.
  def({
    name: 'set_crm_sfar',
    title: 'Byt sfär (privat/företag) på en organisation, person eller ett åtagande — en agents byte väntar på godkännande i Att göra',
    sensitivity: 'write',
    koasForAgent: true,
    // Ett objekt med superRefine, inte z.union: MCP kräver type:"object" överst.
    inputSchema: z
      .object({
        organization_id: UuidSchema.optional(),
        person_id: UuidSchema.optional(),
        commitment_id: UuidSchema.optional(),
        sfar: SfarSchema,
        // Bara för en organisation. Utelämnad = åtagandena stannar i sin sfär.
        cascade_open_commitments: z.boolean().optional(),
        // Bara för en organisation (3b): rollen byts i samma beslut, som för
        // Svealand (privat + leverantör). Utelämnad = oförändrad. En agent byter
        // inte sfär eller roll på en befintlig organisation med upsert; den hänvisas hit.
        roll: OrgRollSchema.optional(),
      })
      .strict()
      .superRefine((v, ctx) => {
        if ([v.organization_id, v.person_id, v.commitment_id].filter(Boolean).length !== 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'ange exakt en av organization_id, person_id och commitment_id',
            path: ['organization_id'],
          });
        }
        if (v.cascade_open_commitments !== undefined && !v.organization_id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'cascade_open_commitments gäller bara en organisation',
            path: ['cascade_open_commitments'],
          });
        }
        if (v.roll !== undefined && !v.organization_id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'roll gäller bara en organisation',
            path: ['roll'],
          });
        }
      }),
    handler: (ctx, i) => setCrmSfar(ctx.client, ctx.companyId, ctx.userId, ctx.actor, i as never),
  }),
  // Steg 3 (D, krav 8): förslaget på poster som ser privata ut, med skälet per
  // rad. BARA läsning. Flytten är Davids: den görs med knappen i vyn, som kräver
  // en inloggad ägare, och ingen åtgärd verkställer listan.
  def({
    name: 'list_crm_privata_forslag',
    title: 'Förslag: poster som ser privata ut (läsning; flytten gör David i vyn)',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => privataForslag(ctx.client, ctx.companyId),
  }),
  // --- CRM E4: API-kontraktet och härledningsjobben -------------------------
  // Källorna (mailindex, kalender, Linear) ligger utanför systemet. Det här
  // repot ringer dem aldrig — det tar emot en batch och räknar fram resten.
  def({
    name: 'ingest_crm_events',
    title: 'Ta emot kontaktpunkter och åtaganden (API-kontraktet)',
    sensitivity: 'write',
    inputSchema: z
      .object({
        events: z
          .array(
            z.object({
              kind: z.enum(['interaction', 'commitment']),
              // Naturliga nycklar: avsändaren känner inte våra uuid:n.
              organization: z.object({
                name: safeText(200),
                org_number: safeText(20).optional(),
                website: safeText(200).optional(),
              }).strict().optional(),
              person: z.object({
                name: safeText(150),
                email: EmailSchema.optional(),
                role_title: safeText(150).optional(),
                external_ref: safeText(300).optional(),
              }).strict().optional(),
              occurred_at: IsoDateTimeSchema,
              source_system: z.enum(['gmail', 'calendar', 'linear', 'manual']),
              // Källans eget id. Utan det kan samma händelse inte kännas igen
              // vid nästa körning — synken blir en dubblettgenerator.
              source_ref: safeText(300).optional(),
              channel: z.enum(['email', 'meeting', 'call', 'issue', 'note']).optional(),
              direction: z.enum(['inbound', 'outbound', 'internal']).optional(),
              summary: safeText(2000).optional(),
              commitment_direction: z.enum(['we_owe', 'they_owe']).optional(),
              body: safeText(2000).optional(),
              // Löftets livscykel (A-2): ett utelämnat fält lämnar värdet orört,
              // och ett uttryckligt null tar bort förfallodatumet.
              status: z.enum(['open', 'done', 'dropped']).optional(),
              due_date: IsoDateSchema.nullable().optional(),
            }).strict(),
          )
          .min(1)
          .max(500),
      })
      .strict(),
    handler: (ctx, i) => ingestCrmEvents(ctx.client, ctx.companyId, ctx.userId, (i as { events: never[] }).events, ctx.actor),
  }),
  // Affärscachen (FR-25, K-2): Hermes skickar de öppna affärerna i
  // ärendeplattformen som en ögonblicksbild. Hela mängden ersätter cachen, och
  // en tom mängd betyder att det inte finns några öppna affärer.
  def({
    name: 'sync_crm_deals',
    title: 'Ta emot ögonblicksbilden av de öppna affärerna (API-kontraktet)',
    sensitivity: 'write',
    inputSchema: z
      .object({
        observed_at: IsoDateTimeSchema,
        // Ingen .min(1): en tom mängd är ett giltigt besked.
        deals: z
          .array(
            z.object({
              // Ärendets källnyckel i husets form <system>:<id> (linear:LOC-412),
              // samma som i händelserna och unik per bolag. Tjänsten trimmar den
              // på ett ställe och hoppar över en nyckel av bara blanktecken.
              source_ref: safeText(300),
              title: safeText(200),
              organization: z.object({ name: safeText(200) }).strict(),
              stage: z.enum(DEAL_STAGES).nullable().optional(),
              value_ore: OreSchema.nullable().optional(),
              next_step: safeText(200).nullable().optional(),
              last_activity_at: IsoDateTimeSchema,
            }).strict(),
          )
          .max(500),
      })
      .strict(),
    handler: (ctx, i: DealSnapshotInput) => syncDealSnapshot(ctx.client, ctx.companyId, ctx.userId, ctx.actor, i),
  }),
  def({
    name: 'crm_open_deals',
    title: 'Öppna affärer ur affärscachen, med när de lästes',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => openDeals(ctx.client, ctx.companyId),
  }),
  def({
    name: 'get_crm_thread',
    title: 'Relationens hela historia i en kronologi',
    sensitivity: 'read',
    inputSchema: z.object({
      organization_id: UuidSchema,
      filter: z.enum(['allt', 'kontakt', 'pengar', 'loften']).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      // Nyckelpaginering (A-7): sista radens tre fält på föregående sida.
      before: z.object({
        // Bara trådens egen form når databasen; annat blir 400, aldrig 500.
        at: IsoDateTimeSchema.refine(isThreadTime, 'at anges exakt som radens at, t.ex. 2026-03-02T09:00:00.000Z'),
        kind: z.enum(['interaction', 'commitment', 'commitment_closed', 'invoice', 'payment']),
        ref_id: UuidSchema,
      }).strict().optional(),
      // Personläget (A-7, story 4.3): bara personens kontaktpunkter och löften,
      // inga pengar. Personen måste höra till organisationen, annars 404.
      person_id: UuidSchema.optional(),
    }).strict(),
    handler: (ctx, i: {
      organization_id: string; filter?: string; limit?: number;
      before?: { at: string; kind: ThreadKind; ref_id: string }; person_id?: string;
    }) =>
      relationThread(ctx.client, ctx.companyId, i.organization_id, {
        filter: isThreadFilter(i.filter) ? i.filter : 'allt', limit: i.limit,
        // Postgres skriver uuid:er med gemener, och jämförelsen är en textjämförelse.
        before: i.before ? { ...i.before, ref_id: i.before.ref_id.toLowerCase() } : undefined,
        person_id: i.person_id,
      }),
  }),
  def({
    name: 'crm_relation_state',
    title: 'Relationsläget per organisation (härlett)',
    sensitivity: 'read',
    inputSchema: z.object({ as_of: IsoDateSchema.optional() }).strict(),
    handler: (ctx, i: { as_of?: string }) => relationState(ctx.client, ctx.companyId, { as_of: i.as_of }),
  }),
  // Dagsytan som fråga. Vyn har haft den sedan F2, men AI:t har inte kunnat
  // ställa den — och "vad ska jag göra i dag?" är den vanligaste frågan i hela
  // ytan. Kapad på samma tal som vyn, av samma skäl: svaret ska gå att beta av.
  def({
    name: 'crm_today',
    title: 'Dagens lista: vilka att höra av sig till och vilka löften som förfaller',
    sensitivity: 'read',
    inputSchema: z.object({
      as_of: IsoDateSchema.optional(),
      silence_days: z.number().int().min(1).max(3650).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      horizon_days: z.number().int().min(0).max(365).optional(),
      sfar: SfarFilterSchema.optional(),
    }).strict(),
    // FR-39: brytaren följer med från registret; schemat tar inget val, så
    // anroparen ser samma dag som vyn.
    handler: (ctx, i: { as_of?: string; silence_days?: number; limit?: number; horizon_days?: number; sfar?: SfarFilter }) =>
      todayView(ctx.client, ctx.companyId, { ...i, include_unconfirmed_ai: INCLUDE_UNCONFIRMED_AI_COMMITMENTS }),
  }),
  def({
    name: 'crm_silence_report',
    title: 'Vem vi varit tysta mot för länge',
    sensitivity: 'read',
    inputSchema: z.object({
      as_of: IsoDateSchema.optional(),
      silence_days: z.number().int().min(1).max(3650).optional(),
    }).strict(),
    handler: (ctx, i: { as_of?: string; silence_days?: number }) =>
      silenceReport(ctx.client, ctx.companyId, { as_of: i.as_of, silence_days: i.silence_days }),
  }),
  def({
    name: 'crm_contact_suggestions',
    title: 'Vilka som bör kontaktas, och varför',
    // Läsning: ett FÖRSLAG. Systemet skickar aldrig något till en kund.
    sensitivity: 'read',
    inputSchema: z.object({
      as_of: IsoDateSchema.optional(),
      silence_days: z.number().int().min(1).max(3650).optional(),
    }).strict(),
    handler: (ctx, i: { as_of?: string; silence_days?: number }) =>
      contactSuggestions(ctx.client, ctx.companyId, { as_of: i.as_of, silence_days: i.silence_days }),
  }),
  def({
    name: 'get_crm_retention',
    title: 'Visa gallringspolicy för relationsdata',
    sensitivity: 'read',
    inputSchema: z.object({}).strict(),
    handler: (ctx) => getRetention(ctx.client, ctx.companyId),
  }),
  def({
    name: 'set_crm_retention',
    title: 'Sätt gallringspolicy för relationsdata (månader)',
    sensitivity: 'write',
    inputSchema: z.object({ retention_months: z.number().int().min(1).max(240).nullable() }).strict(),
    handler: (ctx, i: { retention_months: number | null }) =>
      setRetention(ctx.client, ctx.companyId, ctx.userId, i.retention_months),
  }),
  def({
    name: 'purge_crm_data',
    title: 'Gallra relationsdata äldre än angiven period',
    // Känslig: raderar data. Kräver mänskligt godkännande i Att göra, och
    // perioden gissas aldrig — den måste anges eller vara satt som policy.
    sensitivity: 'sensitive',
    inputSchema: z.object({ older_than_months: z.number().int().min(1).max(240).optional() }).strict(),
    handler: (ctx, i: { older_than_months?: number }) =>
      purgeCrmData(ctx.client, ctx.companyId, ctx.userId, { older_than_months: i.older_than_months }),
  }),
  def({
    name: 'add_note',
    title: 'Lägg till anteckning',
    sensitivity: 'write',
    inputSchema: z.object({ party_type: PartyTypeSchema, party_id: UuidSchema, body: safeText(2000) }).strict(),
    handler: (ctx, i: { party_type: 'customer' | 'supplier'; party_id: string; body: string }) =>
      addNote(ctx.client, ctx.companyId, ctx.userId, { partyType: i.party_type, partyId: i.party_id, body: i.body }),
  }),
  def({
    name: 'set_tags',
    title: 'Sätt taggar',
    sensitivity: 'write',
    inputSchema: z.object({ party_type: PartyTypeSchema, party_id: UuidSchema, tags: z.array(safeText(40)).max(30) }).strict(),
    handler: (ctx, i: { party_type: 'customer' | 'supplier'; party_id: string; tags: string[] }) =>
      setTags(ctx.client, ctx.companyId, ctx.userId, i.party_type, i.party_id, i.tags),
  }),

  def({
    name: 'book_invoice',
    title: 'Bokför faktura',
    sensitivity: 'sensitive',
    inputSchema: z.object({ invoice_id: UuidSchema, fiscal_year_id: UuidSchema.optional() }).strict(),
    handler: (ctx, i: { invoice_id: string; fiscal_year_id?: string }) =>
      bookInvoice(ctx.client, ctx.companyId, ctx.userId, i.invoice_id, i.fiscal_year_id),
  }),
  def({
    name: 'book_receipt',
    title: 'Bokför kvitto',
    sensitivity: 'sensitive',
    inputSchema: z.object({ receipt_id: UuidSchema, fiscal_year_id: UuidSchema.optional() }).strict(),
    handler: (ctx, i: { receipt_id: string; fiscal_year_id?: string }) =>
      bookReceipt(ctx.client, ctx.companyId, ctx.userId, i.receipt_id, i.fiscal_year_id),
  }),
  def({
    name: 'register_invoice_payment',
    title: 'Registrera betalning på faktura',
    sensitivity: 'sensitive',
    // amount_ore utelämnas → betalar återstående skuld. Delbetalning stöds:
    // beloppet får aldrig överstiga återstoden (överbetalningsspärr).
    // fiscal_year_id kan utelämnas — härleds ur payment_date (olåst år krävs).
    inputSchema: z
      .object({
        invoice_id: UuidSchema,
        fiscal_year_id: UuidSchema.optional(),
        payment_date: IsoDateSchema,
        amount_ore: OreSchema.optional(),
        bank_account: AccountNumberSchema.optional(),
      })
      .strict(),
    handler: (ctx, i: { invoice_id: string; fiscal_year_id?: string; payment_date: string; amount_ore?: number; bank_account?: number }) =>
      recordInvoicePayment(ctx.client, ctx.companyId, ctx.userId, {
        invoiceId: i.invoice_id,
        fiscalYearId: i.fiscal_year_id,
        paymentDate: i.payment_date,
        amountOre: i.amount_ore,
        bankAccount: i.bank_account,
      }),
  }),
  def({
    name: 'book_invoice_and_register_payment',
    title: 'Bokför faktura OCH registrera betalning (ett godkännande)',
    sensitivity: 'sensitive',
    // K4: composite-action för det vanligaste beroendet — betalningen kräver
    // en bokförd faktura. Köas som EN godkännandepost med båda stegen synliga
    // och körs atomiskt i samma transaktion (redan bokförd faktura tolereras;
    // då registreras bara betalningen).
    inputSchema: z
      .object({
        invoice_id: UuidSchema,
        fiscal_year_id: UuidSchema.optional(),
        payment_date: IsoDateSchema,
        amount_ore: OreSchema.optional(),
        bank_account: AccountNumberSchema.optional(),
      })
      .strict(),
    handler: async (ctx, i: { invoice_id: string; fiscal_year_id?: string; payment_date: string; amount_ore?: number; bank_account?: number }) => {
      const current = await getInvoice(ctx.client, ctx.companyId, i.invoice_id);
      const bookedNow = !current.voucher_id;
      if (bookedNow) await bookInvoice(ctx.client, ctx.companyId, ctx.userId, i.invoice_id, i.fiscal_year_id);
      const paid = await recordInvoicePayment(ctx.client, ctx.companyId, ctx.userId, {
        invoiceId: i.invoice_id,
        fiscalYearId: i.fiscal_year_id,
        paymentDate: i.payment_date,
        amountOre: i.amount_ore,
        bankAccount: i.bank_account,
      });
      return { booked_now: bookedNow, invoice: paid };
    },
  }),
  def({
    name: 'post_voucher',
    title: 'Bokför verifikat',
    sensitivity: 'sensitive',
    inputSchema: z
      .object({
        fiscal_year_id: UuidSchema,
        voucher_date: IsoDateSchema,
        description: safeText(200),
        lines: z.array(VoucherLine).min(2),
      })
      .strict(),
    handler: (ctx, i: { fiscal_year_id: string; voucher_date: string; description: string; lines: unknown[] }) =>
      postVoucher(ctx.client, ctx.companyId, ctx.userId, {
        fiscalYearId: i.fiscal_year_id,
        voucherDate: i.voucher_date,
        description: i.description,
        lines: i.lines as never,
      }),
  }),
  def({
    name: 'reverse_voucher',
    title: 'Rätta verifikat',
    sensitivity: 'sensitive',
    inputSchema: z.object({ voucher_id: UuidSchema }).strict(),
    handler: (ctx, i: { voucher_id: string }) =>
      reverseVoucher(ctx.client, ctx.companyId, ctx.userId, i.voucher_id),
  }),
  def({
    name: 'lock_period',
    title: 'Lås/lås upp räkenskapsår',
    sensitivity: 'sensitive',
    inputSchema: z.object({ fiscal_year_id: UuidSchema, locked: z.boolean() }).strict(),
    handler: (ctx, i: { fiscal_year_id: string; locked: boolean }) =>
      setFiscalYearLock(ctx.client, ctx.companyId, ctx.userId, i.fiscal_year_id, i.locked),
  }),
] as unknown as readonly ActionDef<never>[];

const BY_NAME = new Map(ACTIONS.map((a) => [a.name, a]));

export function getAction(name: string): ActionDef<never> | undefined {
  return BY_NAME.get(name);
}

export interface ActionManifestEntry {
  name: string;
  title: string;
  description?: string;
  sensitivity: Sensitivity;
  requires_approval: boolean;
  input_schema: Record<string, unknown>;
}

/**
 * Manifest (MCP tools/list): namn, titel, känslighet och ett JSON-schema för
 * indata. JSON-schemat gör att en MCP-server kan exponera varje action som ett
 * native, typat verktyg mot Cowork/claude.ai utan att känna till zod.
 * Beskrivningen (K-6) står bara på poster vars definition har en, så att alla
 * andra poster är oförändrade.
 */
export function actionManifest(): ActionManifestEntry[] {
  return ACTIONS.map((a) => ({
    name: a.name,
    title: a.title,
    ...(a.description !== undefined ? { description: a.description } : {}),
    sensitivity: a.sensitivity,
    requires_approval: a.sensitivity === 'sensitive',
    input_schema: zodToJsonSchema(a.inputSchema, { $refStrategy: 'none', target: 'jsonSchema7' }) as Record<string, unknown>,
  }));
}
