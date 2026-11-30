// RADERA FÖRE MERGE — ingår inte i story 9.1.
//
// Tillfällig granskning av Roller i uppdrag i riktig webbläsare (dev-story 9.1,
// 2026-11-30). Granskningen är körd och utfallet står i berättelsens Debug Log.
// Sandlådan nekade att radera filen (rm, git clean och node krävde godkännande
// i ett autonomt pass), så den är tömd och överhoppad: inget körs här, ingen
// databas och ingen webbläsare.
import { describe, it } from 'vitest';

describe.skip('tillfällig granskning av Roller i uppdrag (radera filen)', () => {
  it('körd 2026-11-30; se berättelse 9.1, Debug Log', () => {});
});
