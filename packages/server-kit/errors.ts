import codes from '../shared-contracts/error-codes.json' with { type: 'json' };

export type ErrorCode = keyof typeof codes;

/** Every error a user can see is one of the codes in shared-contracts/error-codes.json. */
export class AppError extends Error {
  readonly http: number;
  readonly retryable: boolean;
  constructor(readonly code: ErrorCode, message?: string, readonly details?: unknown, http?: number) {
    super(message ?? codes[code].message);
    this.http = http ?? codes[code].http;
    this.retryable = codes[code].retryable;
  }
}

export const notFound = (what: string) => new AppError('INC_SYS_001', `${what} not found.`, undefined, 404);
export const forbidden = (message?: string) => new AppError('INC_AUTH_002', message);

/** Turns database constraint failures into the matching application error. */
export function fromDatabaseError(e: any): AppError | null {
  const name: string = e?.constraint ?? '';
  if (e?.code === '23P01') return new AppError(name.includes('candidate') ? 'INC_SCHED_002' : 'INC_SCHED_001');
  if (e?.code === '23505' && name.startsWith('uq_candidates')) return new AppError('INC_CAND_001');
  if (e?.code === '23505') return new AppError('INC_SYS_001', 'That already exists.', undefined, 409);
  if (e?.code === '23514' || e?.code === '22P02' || e?.code === '23503' || e?.code === '22007') return new AppError('INC_SYS_001');
  return null;
}
