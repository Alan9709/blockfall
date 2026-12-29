import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { START_GOLD } from '../../shared/config';

/**
 * Database tables. Times are milliseconds since 1970 (Date.now()).
 * After changing this file run `npm run db:generate` to write a new migration.
 */

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** Lower-case login name, unique. */
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  /** '' = letter avatar, an emoji, or a small image data: URL (see shared/avatars.ts). */
  avatar: text('avatar').notNull().default(''),
  passwordHash: text('password_hash').notNull(),
  /** Gold balance. Every change also writes a gold_ledger row. */
  gold: integer('gold').notNull().default(START_GOLD),
  /** UTC day ("YYYY-MM-DD") of the last daily bonus claimed, or null if never. */
  lastBonusDay: text('last_bonus_day'),
  createdAt: integer('created_at').notNull(),
  lastSeen: integer('last_seen').notNull(),
});

/** One row per signed-in device. Only a SHA-256 hash of the token is stored. */
export const authTokens = sqliteTable('auth_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  lastUsed: integer('last_used').notNull(),
}, (t) => [index('auth_tokens_user').on(t.userId)]);

export const userSettings = sqliteTable('user_settings', {
  userId: integer('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  /** JSON object: action -> KeyboardEvent.code, or null for the default keys. */
  keyBindings: text('key_bindings'),
  muted: integer('muted', { mode: 'boolean' }).notNull().default(false),
});

export const userStats = sqliteTable('user_stats', {
  userId: integer('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  games: integer('games').notNull().default(0),
  wins: integer('wins').notNull().default(0),
  lines: integer('lines').notNull().default(0),
  sent: integer('sent').notNull().default(0),
  bestScore: integer('best_score').notNull().default(0),
  rating: integer('rating').notNull().default(1000),
}, (t) => [index('user_stats_rating').on(t.rating)]);

/** A finished match. The id is the same one used while it was live (and for /watch). */
export const matches = sqliteTable('matches', {
  id: text('id').primaryKey(),
  mode: text('mode').notNull(),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at').notNull(),
  /** Winning team index, or -1 for no winner. */
  winnerTeam: integer('winner_team').notNull(),
  /** Whether the match changed anyone's rating. */
  rated: integer('rated', { mode: 'boolean' }).notNull(),
  /** Gold each player staked (0 = free match). */
  stake: integer('stake').notNull().default(0),
  /** Rounds won by each team, e.g. "2-1"; null for matches from before rounds. */
  rounds: text('rounds'),
}, (t) => [index('matches_ended').on(t.endedAt)]);

export const matchPlayers = sqliteTable('match_players', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  matchId: text('match_id').notNull().references(() => matches.id, { onDelete: 'cascade' }),
  /** Null for guests and bots. */
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  avatar: text('avatar').notNull(),
  bot: integer('bot', { mode: 'boolean' }).notNull(),
  team: integer('team').notNull(),
  score: integer('score').notNull(),
  lines: integer('lines').notNull(),
  sent: integer('sent').notNull(),
  won: integer('won', { mode: 'boolean' }).notNull(),
  ratingBefore: integer('rating_before'),
  ratingAfter: integer('rating_after'),
  /** Net gold won or lost in this match (payout minus stake), or null when nothing was staked. */
  goldChange: integer('gold_change'),
}, (t) => [index('match_players_match').on(t.matchId), index('match_players_user').on(t.userId)]);

/**
 * Every change to a player's gold, so balances can always be explained.
 * reason: 'signup' (starting gold), 'daily' (daily bonus), 'stake' (paid when a match starts),
 * 'payout' (pot share for the winners), 'refund' (stake back: no winner, or the server stopped
 * before the match ended).
 */
export const goldLedger = sqliteTable('gold_ledger', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  matchId: text('match_id'),
  change: integer('change').notNull(),
  balanceAfter: integer('balance_after').notNull(),
  reason: text('reason').notNull(),
  createdAt: integer('created_at').notNull(),
}, (t) => [index('gold_ledger_user').on(t.userId), index('gold_ledger_match').on(t.matchId)]);

export const schema = { users, authTokens, userSettings, userStats, matches, matchPlayers, goldLedger };
