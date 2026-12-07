import type { Tender } from './tender';

/** Mirrors server/irepsAssisted.ts AssistedStatus. */
export type AssistedState = 'idle' | 'starting' | 'waiting_login' | 'capturing' | 'saving' | 'done' | 'error' | 'cancelled';

export interface AssistedStatus {
  id: string | null;
  state: AssistedState;
  message: string;
  startedAt: string | null;
  loginDeadline: string | null;
  captured: number;
  skipped: number;
  added?: number;
  updated?: number;
  tenders?: Tender[];
  errorCode?: 'NO_DISPLAY' | 'BUSY' | 'NO_TABLE' | 'BROWSER' | 'CANCELLED';
}

export const isAssistedActive = (s: AssistedStatus | null) =>
  !!s && (s.state === 'starting' || s.state === 'waiting_login' || s.state === 'capturing' || s.state === 'saving');
