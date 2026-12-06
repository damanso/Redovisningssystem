import { z } from 'zod';
import { luhnIsValid } from '../domain/luhn.js';

// Fritext som ska in i Postgres text/jsonb: NUL-tecknet (U+0000) är förbjudet i
// både text och jsonb och skulle annars ge ett omappat DatabaseError → 500.
// Vi avvisar NUL och andra C0-kontrolltecken (utom \t \n \r) redan vid
// valideringen så klienten får ett tydligt 400.
function hasForbiddenControlChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
    if (code === 0x7f) return true;
  }
  return false;
}

export function safeText(max: number): z.ZodEffects<z.ZodString, string, string> {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((v) => !hasForbiddenControlChar(v), {
      message: 'texten innehåller otillåtna kontrolltecken',
    });
}

// En delad e-postschema — normaliseringen (lowercase) är lastbärande eftersom
// inloggning matchar på lower(email). Två divergerande kopior kunde annars göra
// att en användare registrerar sig men aldrig kan logga in.
export const EmailSchema = z
  .string()
  .trim()
  .email()
  .max(254)
  .transform((v) => v.toLowerCase());

export const UuidSchema = z.string().uuid();

// Delade fält-primitiver (används av flera routrar/register — en plats så att
// t.ex. en ny momssats inte behöver ändras på sex ställen).
export const VatRateSchema = z.union([z.literal(0), z.literal(6), z.literal(12), z.literal(25)]);
export const OreSchema = z.number().int().nonnegative().safe();
export const AccountNumberSchema = z.number().int().min(1000).max(9999);
// Serien flyttas till numret + 1 och nästa nya kund till numret + 2;
// båda måste rymmas i databasens heltalstyp.
export const CustomerNumberSchema = z.number().int().min(1).max(2147483645);

// Bankgironummer: 7 eller 8 siffror (skrivs NNN-NNNN respektive NNNN-NNNN)
// där sista siffran är en mod-10-kontrollsiffra.
//
// Kontrollsiffran prövas med den BEFINTLIGA luhnIsValid i domain/luhn.ts —
// samma algoritm som OCR-referenserna redan använder. Ingen andra kopia av
// mod-10 skrivs här; två implementationer av samma checksumma är precis hur
// de hinner divergera.
//
// Skälet att fältet valideras och inte bara längdbegränsas: ett bankgiro styr
// VART PENGARNA GÅR. Ett felskrivet nummer upptäcks annars först när
// betalningen studsar — eller, värre, när den inte gör det.
export const BankgiroSchema = safeText(20).superRefine((v, ctx) => {
  const siffror = v.replace(/[\s-]/g, '');
  if (!/^\d{7,8}$/.test(siffror)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'bankgiro anges som 7 eller 8 siffror, t.ex. 5776-6446',
    });
    return;
  }
  if (!luhnIsValid(siffror)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'ogiltigt bankgiro — kontrollsiffran stämmer inte',
    });
  }
});

// Datum måste vara ett verkligt kalenderdatum — enbart regexen släpper igenom
// t.ex. 2026-02-30, som annars blir ett Postgres-fel (22008) → 500.
function isCalendarDate(v: string): boolean {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'datum anges som YYYY-MM-DD')
  .refine(isCalendarDate, 'ogiltigt kalenderdatum');

// Strängen ska vara exakt den tidpunkt den skriver (granskningen av crm 10.8).
// Date.parse ensam rullar 2026-02-30 till 2 mars och 24:00 till nästa dag,
// läser format som inte är ISO 8601 (RFC 2822, mellanslag i stället för T) och
// tar år och zoner som Postgres avvisar (år 0, ±16:00 → 22009 → 500). Därför
// prövas formen fält för fält: datumet med samma regel som IsoDateSchema,
// klockan 00:00–23:59:59 och zonen Z eller högst ±15:59 (Postgres gräns).
const ISO_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):?(\d{2}))$/;

function isIsoDateTime(v: string): boolean {
  const m = ISO_DATE_TIME.exec(v);
  if (!m) return false;
  const [, date = '', hour = '', minute = '', second = '00', offsetHour = '00', offsetMinute = '00'] = m;
  return isCalendarDate(date) && !date.startsWith('0000')
    && Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59
    && Number(offsetHour) <= 15 && Number(offsetMinute) <= 59
    && !Number.isNaN(Date.parse(v));
}

// Tidpunkt med tidszon (ISO 8601). Används av CRM:ets kontaktpunkter, där det
// spelar roll NÄR något sades — inte bara vilken dag. Zonen krävs: utan den
// tolkar Postgres strängen i serverns zon, och "senaste kontakt" hade blivit en
// timme fel beroende på var koden råkar köra.
export const IsoDateTimeSchema = z
  .string()
  .max(40)
  .refine(isIsoDateTime, 'tidpunkt anges som ISO 8601 med tidszon, t.ex. 2026-08-13T09:30:00Z');
