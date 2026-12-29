/** Players per team for each mode. */
export const MODES = { '1v1': 1, '2v2': 2, '3v3': 3 } as const;
export type Mode = keyof typeof MODES;

export function isMode(v: unknown): v is Mode {
  return typeof v === 'string' && v in MODES;
}

/**
 * Garbage rows sent for clearing N lines at once (index = lines cleared).
 * A single line sends nothing; 2, 3 or 4 lines send that many rows.
 */
export const ATTACK_TABLE = [0, 0, 2, 3, 4];

/** Flight time of sent rows. They can be cancelled until they land; on landing they rise and the falling piece is skipped. */
export const GARBAGE_DELAY = 750;
export const COUNTDOWN_MS = 3000;
/** Round wins that take the match: best of 3 in 1v1 and 2v2, best of 5 in 3v3. */
export const ROUND_WINS: Record<Mode, number> = { '1v1': 2, '2v2': 2, '3v3': 3 };
/** Pause between rounds, with the round result on screen (the next countdown follows). */
export const ROUND_BREAK_MS = 4000;
/** Gravity level goes up every LEVEL_UP_MS of match time. */
export const LEVEL_UP_MS = 30000;
export const MAX_LEVEL = 15;
export const BOARD_SEND_INTERVAL = 100;
export const SERVER_PORT = 3001;
/** Gold every new account starts with. */
export const START_GOLD = 100_000;
/** Gold a signed-in player can claim once per day (the day changes at midnight UTC). */
export const DAILY_BONUS = 1_000;

/** The bonus day a moment belongs to, e.g. "2026-12-29" (UTC). */
export function bonusDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** When the next bonus day starts (the next midnight UTC), in ms. */
export function nextBonusAt(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** Room stakes a host can pick: 0 = free room. */
export const STAKES = [0, 10, 20, 50, 100] as const;
export type Stake = (typeof STAKES)[number];
export function isStake(v: unknown): v is Stake {
  return STAKES.includes(v as Stake);
}
/** How long a player who lost their connection keeps their room seat while they reconnect. */
export const RECONNECT_GRACE_MS = 30_000;
