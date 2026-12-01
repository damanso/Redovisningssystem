// Applikationsfel med HTTP-status. Kastas från services/handlers och
// översätts till JSON-svar i felmiddlewaren — aldrig stacktraces till klienten.

export class AppError extends Error {
  /**
   * Strukturerad, MEDVETET exponerbar extrainformation (t.ex. förslag på
   * närmaste giltiga konto). Skickas till klienten av errorHandler — sätt den
   * bara till data som är säker att visa, aldrig interna meddelanden eller
   * stacktraces. `message` fortsätter att stanna på servern.
   */
  readonly details?: unknown;

  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    details?: unknown,
  ) {
    super(message ?? code);
    this.name = new.target.name;
    this.details = details;
  }
}

/**
 * 404 används medvetet även för "finns men du har inte åtkomst" —
 * ett 403 skulle läcka att resursen existerar i en annan tenant.
 */
export class NotFoundError extends AppError {
  constructor(what = 'resource') {
    super(404, 'not_found', `${what} not found`);
  }
}

/**
 * En post som indata pekar på finns inte i det bolag som åtgärden redan prövats
 * mot. Det är ett verksamhetsfel som visas som notis, inte åtkomstgränsen, som
 * NotFoundError står för. Därför ett syskon och ingen underklass: vyn kastar
 * varje NotFoundError vidare som 404-sida (FR-23, Story 2.1).
 */
export class ReferenceNotFoundError extends AppError {
  constructor(code: string, message: string) {
    super(404, code, message);
  }
}

export class UnauthenticatedError extends AppError {
  constructor() {
    super(401, 'unauthenticated');
  }
}

export class ForbiddenError extends AppError {
  constructor(code = 'forbidden', message?: string) {
    super(403, code, message);
  }
}

export class ConflictError extends AppError {
  /** `details` bär bara data som är säker att visa (se AppError). */
  constructor(code = 'conflict', message?: string, details?: unknown) {
    super(409, code, message, details);
  }
}

/**
 * Agentens skrivning ändrar något som en människa beslutar (rättningsvarv 3b,
 * krav 8: sfären på en befintlig post). Tjänsten kastar det efter prövningarna
 * och före första skrivningen. För en åtgärd märkt `koasForAgent` rullar
 * executeAction tillbaka och lägger anropet i godkännandekön i stället. Når felet
 * ett svar någon annan väg blir det 409, aldrig en tyst skrivning.
 */
export class KraverGodkannandeError extends ConflictError {
  constructor(message = 'ändringen beslutas av en människa och läggs i Att göra') {
    super('kraver_godkannande', message);
  }
}

export class BadRequestError extends AppError {
  constructor(code = 'bad_request', message?: string, details?: unknown) {
    super(400, code, message, details);
  }
}

/**
 * En tjänst som systemet beror på går inte att använda just nu, till exempel
 * kvittobilagornas lagring. `details` bär bara data som är säker att visa (se
 * AppError).
 */
export class ServiceUnavailableError extends AppError {
  constructor(code = 'service_unavailable', message?: string, details?: unknown) {
    super(503, code, message, details);
  }
}
