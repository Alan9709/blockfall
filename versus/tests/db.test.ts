import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthError, Accounts, cleanSettings } from '../server/accounts';
import { openDatabase, type Db } from '../server/db';
import { eq } from 'drizzle-orm';
import { authTokens, goldLedger, users } from '../server/db/schema';
import { type FinishedMatch, History, eloChange, isRated, payouts } from '../server/history';
import { Wallet } from '../server/wallet';
import { bonusDay, nextBonusAt } from '../shared/config';

let db: Db;
let close: () => void;
let clock = 1_000_000;
const now = () => clock;
const guestProfile = { name: 'Ana', avatar: '🦊' };
const noSettings = { keys: null, muted: false };

beforeEach(async () => {
  ({ db, close } = await openDatabase(':memory:'));
  clock = 1_000_000;
});
afterEach(() => close());

describe('Accounts', () => {
  it('signs up, then finds the account by its token', async () => {
    const accounts = new Accounts(db, now);
    const { token, user } = await accounts.signUp('  Ana_1 ', 'secret12', guestProfile, noSettings);
    expect(user).toMatchObject({ username: 'ana_1', displayName: 'Ana', avatar: '🦊' });
    expect(await accounts.userForToken(token)).toEqual(user);
    // Only a hash of the token is stored, and no plain password.
    const stored = await db.select().from(authTokens).all();
    expect(stored[0].tokenHash).not.toBe(token);
    const row = await db.select().from(users).get();
    expect(row!.passwordHash).toMatch(/^scrypt\$/);
    expect(row!.passwordHash).not.toContain('secret12');
  });

  it('refuses bad or taken usernames and short passwords', async () => {
    const accounts = new Accounts(db, now);
    await expect(accounts.signUp('a', 'secret12', guestProfile, noSettings)).rejects.toThrow(AuthError);
    await expect(accounts.signUp('ana', '123', guestProfile, noSettings)).rejects.toThrow(/at least 6/);
    await accounts.signUp('ana', 'secret12', guestProfile, noSettings);
    await expect(accounts.signUp('ANA', 'other123', guestProfile, noSettings)).rejects.toThrow(/taken/);
  });

  it('logs in with the right password only, and locks after many wrong tries', async () => {
    const accounts = new Accounts(db, now);
    await accounts.signUp('ana', 'secret12', guestProfile, noSettings);
    await expect(accounts.logIn('ana', 'wrong123')).rejects.toThrow(/Wrong username or password/);
    await expect(accounts.logIn('nobody', 'secret12')).rejects.toThrow(/Wrong username or password/);
    const ok = await accounts.logIn('Ana', 'secret12');
    expect(ok.user.username).toBe('ana');
    for (let i = 0; i < 8; i++) await accounts.logIn('ana', 'nope').catch(() => {});
    await expect(accounts.logIn('ana', 'secret12')).rejects.toThrow(/Too many tries/);
    clock += 11 * 60 * 1000;
    await expect(accounts.logIn('ana', 'secret12')).resolves.toBeTruthy();
  });

  it('logging out or expiry ends a token; using it extends it', async () => {
    const accounts = new Accounts(db, now);
    const a = await accounts.signUp('ana', 'secret12', guestProfile, noSettings);
    const b = await accounts.logIn('ana', 'secret12');
    await accounts.logOut(a.token);
    expect(await accounts.userForToken(a.token)).toBeNull();
    expect(await accounts.userForToken(b.token)).not.toBeNull(); // other device still signed in
    clock += 29 * 24 * 3600 * 1000;
    expect(await accounts.userForToken(b.token)).not.toBeNull(); // used: 30 more days
    clock += 31 * 24 * 3600 * 1000;
    expect(await accounts.userForToken(b.token)).toBeNull();
    expect(await accounts.userForToken('short')).toBeNull();
  });

  it('saves profile changes and settings', async () => {
    const accounts = new Accounts(db, now);
    const { user } = await accounts.signUp('ana', 'secret12', guestProfile, { keys: { left: 'KeyJ' }, muted: true });
    expect(await accounts.getSettings(user.id)).toEqual({ keys: { left: 'KeyJ' }, muted: true });
    await accounts.saveSettings(user.id, { keys: null, muted: false });
    expect(await accounts.getSettings(user.id)).toEqual({ keys: null, muted: false });
    await accounts.updateProfile(user.id, 'Ana B', '🐼');
    const { token } = await accounts.logIn('ana', 'secret12');
    expect(await accounts.userForToken(token)).toMatchObject({ displayName: 'Ana B', avatar: '🐼' });
  });

  it('cleans settings sent by a client', () => {
    expect(cleanSettings({ keys: { left: 'KeyA', 'bad key': 'KeyB', right: '<script>' }, muted: 'yes' }))
      .toEqual({ keys: { left: 'KeyA' }, muted: false });
    expect(cleanSettings(null)).toEqual({ keys: null, muted: false });
  });
});

describe('History', () => {
  async function twoUsers() {
    const accounts = new Accounts(db, now);
    const ana = (await accounts.signUp('ana', 'secret12', { name: 'Ana', avatar: '' }, noSettings)).user;
    const ben = (await accounts.signUp('ben', 'secret12', { name: 'Ben', avatar: '' }, noSettings)).user;
    return { ana, ben };
  }
  const player = (userId: number | null, name: string, score = 100, bot = false) =>
    ({ userId, name, avatar: '', bot, score, lines: 4, sent: 2 });
  const finished = (over: Partial<FinishedMatch>): FinishedMatch => ({
    id: 'm1', mode: '1v1', kind: 'queue', title: 'Matchmaking', startedAt: 10, endedAt: 70, winner: 0, teams: [], ...over,
  });

  it('team Elo: equal teams move 16, an upset moves more', () => {
    expect(eloChange(1000, 1000, 0)).toBe(16);
    expect(eloChange(1000, 1000, 1)).toBe(-16);
    expect(eloChange(900, 1100, 0)).toBeGreaterThan(16);
  });

  it('only rates real contests', () => {
    const humans = [[player(1, 'Ana')], [player(2, 'Ben')]];
    expect(isRated(finished({ teams: humans }))).toBe(true);
    expect(isRated(finished({ teams: humans, kind: 'practice' }))).toBe(false);
    expect(isRated(finished({ teams: humans, winner: -1 }))).toBe(false);
    expect(isRated(finished({ teams: [[player(1, 'Ana')], [player(null, 'Bot', 0, true)]] }))).toBe(false);
    expect(isRated(finished({ teams: [[player(null, 'Guest')], [player(null, 'Guest 2')]] }))).toBe(false);
  });

  it('records a match, updates stats and ratings, and shows it in profile, leaderboard and match views', async () => {
    const { ana, ben } = await twoUsers();
    const history = new History(db);
    const changes = await history.record(finished({ teams: [[player(ana.id, 'Ana', 500)], [player(ben.id, 'Ben', 200)]] }));
    expect(changes.ratings.get(ana.id)).toEqual({ before: 1000, after: 1016 });
    expect(changes.ratings.get(ben.id)).toEqual({ before: 1000, after: 984 });

    const profile = (await history.profile(ana.id))!;
    expect(profile.stats).toEqual({ games: 1, wins: 1, lines: 4, sent: 2, bestScore: 500, rating: 1016 });
    expect(profile.recent).toEqual([expect.objectContaining({ id: 'm1', won: true, score: 500, ratingChange: 16 })]);

    const board = await history.leaderboard();
    expect(board.map((r) => [r.rank, r.name, r.rating])).toEqual([[1, 'Ana', 1016], [2, 'Ben', 984]]);

    const record = (await history.match('m1'))!;
    expect(record.rated).toBe(true);
    expect(record.teams[1][0]).toMatchObject({ name: 'Ben', ratingBefore: 1000, ratingAfter: 984 });
    expect(await history.match('nope')).toBeNull();
  });

  it('practice with bots counts for stats but not rating; guests are stored by name', async () => {
    const { ana } = await twoUsers();
    const history = new History(db);
    const changes = await history.record(finished({
      id: 'p1', kind: 'practice', teams: [[player(ana.id, 'Ana', 300), player(null, 'Guest')], [player(null, 'Bot Ace', 50, true)]],
    }));
    expect(changes.ratings.size).toBe(0);
    const profile = (await history.profile(ana.id))!;
    expect(profile.stats).toMatchObject({ games: 1, wins: 1, rating: 1000, bestScore: 300 });
    expect(profile.recent[0].ratingChange).toBeNull();
    const record = (await history.match('p1'))!;
    expect(record.teams[0].map((p) => p.name)).toEqual(['Ana', 'Guest']);
    expect(record.teams[1][0]).toMatchObject({ bot: true, userId: null });
  });
});

describe('Gold', () => {
  async function players(n: number) {
    const accounts = new Accounts(db, now);
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push((await accounts.signUp(`player${i}`, 'secret12', { name: `P${i}`, avatar: '' }, noSettings)).user);
    }
    return out;
  }
  const gold = async (id: number) => new Wallet(db, now).balance(id);
  const ledger = async (id: number) =>
    (await db.select().from(goldLedger).where(eq(goldLedger.userId, id)).all()).map((r) => [r.reason, r.change]);
  const game = (ids: number[][], over: Partial<FinishedMatch> = {}): FinishedMatch => ({
    id: 'g1', mode: '2v2', kind: 'room', title: 'Gold room', startedAt: 10, endedAt: 70, winner: 0, stake: 50,
    teams: ids.map((t) => t.map((userId) => ({ userId, name: 'x', avatar: '', bot: false, score: 1, lines: 0, sent: 0 }))),
    ...over,
  });

  it('new accounts start with 100000 gold, written to the ledger', async () => {
    const [p] = await players(1);
    expect(p.gold).toBe(100_000);
    expect(await gold(p.id)).toBe(100_000);
    expect(await ledger(p.id)).toEqual([['signup', 100_000]]);
  });

  it('2v2 at 50: stakes taken at start, winners split the 200 pot', async () => {
    const [a, b, c, d] = await players(4);
    const wallet = new Wallet(db, now);
    const after = await wallet.takeStakes('g1', [a.id, b.id, c.id, d.id], 50);
    expect(after.get(a.id)).toBe(99_950);
    const result = await new History(db).record(game([[a.id, b.id], [c.id, d.id]]));
    expect(result.gold.get(a.id)).toEqual({ change: 50, balance: 100_050 });
    expect(result.gold.get(c.id)).toEqual({ change: -50, balance: 99_950 });
    expect(await gold(b.id)).toBe(100_050);
    expect(await gold(d.id)).toBe(99_950);
    expect(await ledger(a.id)).toEqual([['signup', 100_000], ['stake', -50], ['payout', 100]]);
    const record = (await new History(db).match('g1'))!;
    expect(record.stake).toBe(50);
    expect(record.teams.flat().map((p) => p.goldChange)).toEqual([50, 50, -50, -50]);
    const profile = (await new History(db).profile(c.id))!;
    expect(profile.gold).toBe(99_950);
    expect(profile.recent[0].goldChange).toBe(-50);
  });

  it('no winner: everyone gets their stake back', async () => {
    const [a, b] = await players(2);
    await new Wallet(db, now).takeStakes('g1', [a.id, b.id], 100);
    const result = await new History(db).record(game([[a.id], [b.id]], { winner: -1, stake: 100, mode: '1v1' }));
    expect(result.gold.get(a.id)).toEqual({ change: 0, balance: 100_000 });
    expect(await gold(b.id)).toBe(100_000);
  });

  it('stakes are all or nothing: one short player means nobody pays', async () => {
    const [a, b] = await players(2);
    await db.update(users).set({ gold: 30 }).where(eq(users.id, b.id)).run();
    await expect(new Wallet(db, now).takeStakes('g1', [a.id, b.id], 50)).rejects.toThrow(/P1 needs 50 gold/);
    expect(await gold(a.id)).toBe(100_000);
    expect(await gold(b.id)).toBe(30);
  });

  it('refunds stakes of matches that never finished, only once', async () => {
    const [a, b] = await players(2);
    const wallet = new Wallet(db, now);
    await wallet.takeStakes('lost', [a.id, b.id], 20);
    await wallet.takeStakes('g1', [a.id, b.id], 10);
    await new History(db).record(game([[a.id], [b.id]], { stake: 10, mode: '1v1' }));
    expect(await wallet.refundUnsettled()).toBe(2); // only 'lost'
    expect(await wallet.refundUnsettled()).toBe(0);
    expect(await gold(a.id)).toBe(100_010);
    expect(await gold(b.id)).toBe(99_990);
  });

  it('daily bonus: once per UTC day, recorded in the ledger', async () => {
    const [p] = await players(1);
    const wallet = new Wallet(db, now);
    clock = Date.UTC(2026, 11, 29, 23, 0); // 23:00 UTC
    expect(await wallet.claimDaily(p.id)).toEqual({ gold: 101_000, amount: 1000, day: '2026-12-29' });
    expect(await wallet.claimDaily(p.id)).toBeNull(); // same day: refused
    clock = Date.UTC(2026, 11, 29, 23, 59);
    expect(await wallet.claimDaily(p.id)).toBeNull();
    clock = Date.UTC(2026, 11, 30, 0, 1); // just after midnight UTC: a new day
    expect((await wallet.claimDaily(p.id))?.gold).toBe(102_000);
    expect((await ledger(p.id)).filter(([reason]) => reason === 'daily')).toEqual([['daily', 1000], ['daily', 1000]]);
  });

  it('daily bonus can not be claimed twice at once', async () => {
    const [p] = await players(1);
    const wallet = new Wallet(db, now);
    const results = await Promise.all([wallet.claimDaily(p.id), wallet.claimDaily(p.id), wallet.claimDaily(p.id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await gold(p.id)).toBe(101_000);
  });

  it('bonus day and next reset are in UTC', () => {
    expect(bonusDay(Date.UTC(2026, 0, 31, 23, 59))).toBe('2026-01-31');
    expect(nextBonusAt(Date.UTC(2026, 0, 31, 10, 0))).toBe(Date.UTC(2026, 1, 1));
  });

  it('payout splits evenly between winners', () => {
    const m = game([[1, 2, 3], [4, 5, 6]], { stake: 20 });
    expect([...payouts(m)]).toEqual([[1, 40], [2, 40], [3, 40], [4, 0], [5, 0], [6, 0]]);
    expect(payouts(game([[1], [2]], { stake: 0 })).size).toBe(0);
  });
});

describe('Database', () => {
  it('runs overlapping transactions one at a time, and other queries wait for them', async () => {
    const accounts = new Accounts(db, now);
    const { user } = await accounts.signUp('tx_user', 'secret12', guestProfile, noSettings);
    const wallet = new Wallet(db, now);
    // Two stakes and a bonus at the same moment, plus a read in between.
    const [a, b, bonus, read] = await Promise.all([
      wallet.takeStakes('m1', [user.id], 10),
      wallet.takeStakes('m2', [user.id], 20),
      wallet.claimDaily(user.id),
      wallet.balance(user.id),
    ]);
    expect(a.get(user.id)).toBe(99_990);
    expect(b.get(user.id)).toBe(99_970);
    expect(bonus?.gold).toBe(100_970);
    // The read never sees the middle of a transaction: only balances that were committed.
    expect([100_000, 99_990, 99_970, 100_970]).toContain(read);
    expect(await wallet.balance(user.id)).toBe(100_970);
  });

  it('a failed transaction rolls back without blocking the next one', async () => {
    const accounts = new Accounts(db, now);
    const { user } = await accounts.signUp('tx_user', 'secret12', guestProfile, noSettings);
    const wallet = new Wallet(db, now);
    const [bad, good] = await Promise.allSettled([
      wallet.takeStakes('m1', [user.id, 999], 10), // unknown player: throws, nothing charged
      wallet.takeStakes('m2', [user.id], 20),
    ]);
    expect(bad.status).toBe('rejected');
    expect(good.status).toBe('fulfilled');
    expect(await wallet.balance(user.id)).toBe(99_980);
  });
});
