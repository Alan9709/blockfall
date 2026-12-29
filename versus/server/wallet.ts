import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { DAILY_BONUS, bonusDay } from '../shared/config';
import type { Db } from './db';
import { goldLedger, matches, users } from './db/schema';

/** A database handle or an open transaction. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

export type GoldReason = 'signup' | 'daily' | 'stake' | 'payout' | 'refund';

/** A player can't afford a stake. */
export class GoldError extends Error {
  constructor(message: string, readonly userId: number) {
    super(message);
  }
}

/** Adds (or with a negative change, removes) gold and writes the ledger row. Returns the new balance. */
export async function applyGold(
  tx: DbOrTx, userId: number, change: number, reason: GoldReason, matchId: string | null, now = Date.now(),
): Promise<number> {
  const row = await tx.update(users).set({ gold: sql`${users.gold} + ${change}` })
    .where(eq(users.id, userId)).returning({ gold: users.gold }).get();
  if (!row) throw new Error(`no user ${userId}`);
  await tx.insert(goldLedger).values({ userId, matchId, change, balanceAfter: row.gold, reason, createdAt: now }).run();
  return row.gold;
}

export class Wallet {
  constructor(private db: Db, private now: () => number = Date.now) {}

  async balance(userId: number): Promise<number | null> {
    const row = await this.db.select({ gold: users.gold }).from(users).where(eq(users.id, userId)).get();
    return row?.gold ?? null;
  }

  /**
   * Takes the stake from every player when a match starts: all or nothing.
   * Throws GoldError (and charges nobody) if anyone has too little. Returns each player's new balance.
   */
  async takeStakes(matchId: string, userIds: number[], stake: number): Promise<Map<number, number>> {
    const balances = new Map<number, number>();
    if (stake <= 0) return balances;
    await this.db.transaction(async (tx) => {
      const rows = await tx.select({ id: users.id, name: users.displayName, gold: users.gold }).from(users)
        .where(inArray(users.id, userIds)).all();
      for (const id of userIds) {
        const r = rows.find((x) => x.id === id);
        if (!r) throw new GoldError('A player in this room has no account.', id);
        if (r.gold < stake) throw new GoldError(`${r.name} needs ${stake} gold to play (has ${r.gold}).`, id);
      }
      for (const id of userIds) balances.set(id, await applyGold(tx, id, -stake, 'stake', matchId, this.now()));
    });
    return balances;
  }

  /**
   * Claims today's daily bonus. One conditional update, so two tabs or a double click can't
   * claim it twice. Returns the new balance, or null if today's bonus was already taken.
   */
  async claimDaily(userId: number): Promise<{ gold: number; amount: number; day: string } | null> {
    const now = this.now();
    const day = bonusDay(now);
    return this.db.transaction(async (tx) => {
      const row = await tx.update(users)
        .set({ gold: sql`${users.gold} + ${DAILY_BONUS}`, lastBonusDay: day })
        .where(and(eq(users.id, userId), or(isNull(users.lastBonusDay), ne(users.lastBonusDay, day))))
        .returning({ gold: users.gold }).get();
      if (!row) return null;
      await tx.insert(goldLedger).values({
        userId, matchId: null, change: DAILY_BONUS, balanceAfter: row.gold, reason: 'daily', createdAt: now,
      }).run();
      return { gold: row.gold, amount: DAILY_BONUS, day };
    });
  }

  /**
   * Gives back stakes of matches that never finished (the server stopped mid-match).
   * Run at start-up. Returns how many stakes were refunded.
   */
  async refundUnsettled(): Promise<number> {
    let count = 0;
    await this.db.transaction(async (tx) => {
      const stakes = await tx.select().from(goldLedger)
        .where(and(eq(goldLedger.reason, 'stake'),
          sql`${goldLedger.matchId} not in (select ${matches.id} from ${matches})`,
          sql`not exists (select 1 from ${goldLedger} r where r.reason = 'refund' and r.match_id = ${goldLedger.matchId} and r.user_id = ${goldLedger.userId})`))
        .all();
      for (const s of stakes) {
        await applyGold(tx, s.userId, -s.change, 'refund', s.matchId, this.now());
        count++;
      }
    });
    return count;
  }
}
