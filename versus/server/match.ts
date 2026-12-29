import { randomUUID } from 'node:crypto';
import { COLS } from '../shared/board';
import { ATTACK_TABLE, COUNTDOWN_MS, type Mode, ROUND_BREAK_MS, ROUND_WINS } from '../shared/config';
import type { BoardSnapshot, MatchEnd, MatchStart, ServerEvent, ServerPayload, WatchBegin } from '../shared/protocol';

/** Anyone who can receive match events: players and spectators. */
export type Deliver = <E extends ServerEvent>(event: E, data: ServerPayload<E>) => void;

export interface Participant {
  readonly id: string;
  readonly name: string;
  readonly avatar: string;
  readonly bot: boolean;
  /** Account id of a signed-in player; null or missing for guests and bots. */
  readonly userId?: number | null;
  /** Gold balance of a signed-in player. */
  readonly gold?: number | null;
  deliver<E extends ServerEvent>(event: E, data: ServerPayload<E>): void;
  bind?(match: Match): void;
}

const MAX_ATTACK = Math.max(...ATTACK_TABLE);

type Stats = MatchEnd['stats'];
const zero = (): Stats[string] => ({ lines: 0, sent: 0, score: 0 });

/**
 * One match between two teams, played as a series of rounds: the first team to win
 * `winsNeeded` rounds takes the match. Routes attacks between teams and decides the winner.
 */
export class Match {
  readonly id: string;
  /** One random piece-order seed per player for this round, so everyone gets different pieces. */
  readonly seeds = new Map<string, number>();
  ended = false;
  /** Winning team index once ended, or -1 for no winner. */
  winner = -1;
  /** Current round, from 1 (0 before the start). */
  round = 0;
  /** Rounds won by each team. */
  readonly score: number[];
  /** Gold each player staked (0 = free match); shown in the match. */
  stake = 0;
  /** Called after each round that doesn't end the match. */
  onRound: (m: Match) => void = () => {};

  private alive = new Set<string>();
  private connected = new Set<string>();
  private rotation = new Map<string, number>();
  /** Totals of the finished rounds, and the round being played. */
  private totals: Stats = {};
  private stats: Stats = {};
  private boards = new Map<string, BoardSnapshot>();
  private spectators = new Map<string, { deliver: Deliver; title: string }>();
  /** True while a round is being played (not between rounds). */
  private playing = false;
  private breakTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the match started (the first countdown included). */
  startedAt = Date.now();
  /** When the current round started (its countdown included). */
  private roundStartedAt = Date.now();

  constructor(
    readonly mode: Mode,
    readonly teams: Participant[][],
    private onEnd: (m: Match) => void = () => {},
    private rng: () => number = Math.random,
    id: string = randomUUID(),
    readonly winsNeeded: number = ROUND_WINS[mode],
  ) {
    this.id = id;
    this.score = teams.map(() => 0);
    for (const p of this.all()) {
      if (!p.bot) this.connected.add(p.id);
      this.totals[p.id] = zero();
      this.stats[p.id] = zero();
    }
  }

  start(): void {
    this.startedAt = Date.now();
    for (const p of this.all()) p.bind?.(this);
    this.startRound();
  }

  private startRound(): void {
    this.breakTimer = null;
    if (this.ended) return;
    // Players who left are out for the rest of the match.
    const present = this.present();
    this.alive = new Set(present.map((p) => p.id));
    const standing = this.standingTeams();
    if (standing.length <= 1) {
      // A whole team is gone: the other team takes the match.
      this.finish(standing[0] ?? -1);
      return;
    }
    this.round++;
    this.playing = true;
    this.roundStartedAt = Date.now();
    this.rotation.clear();
    this.boards.clear();
    this.seeds.clear();
    for (const p of this.all()) {
      // Add the last round to the totals before starting a new one.
      const t = this.totals[p.id];
      const r = this.stats[p.id];
      this.totals[p.id] = { lines: t.lines + r.lines, sent: t.sent + r.sent, score: t.score + r.score };
      this.stats[p.id] = zero();
      let seed: number;
      do seed = Math.floor(Math.random() * 2 ** 31);
      while ([...this.seeds.values()].includes(seed));
      this.seeds.set(p.id, seed);
    }
    const teams = this.teamInfo();
    this.teams.forEach((team, yourTeam) => {
      for (const p of team) {
        if (!this.alive.has(p.id)) continue;
        p.deliver('match:start', {
          matchId: this.id, mode: this.mode, seed: this.seeds.get(p.id)!, teams, yourTeam, countdown: COUNTDOWN_MS,
          round: this.round, score: [...this.score], winsNeeded: this.winsNeeded, stake: this.stake,
        });
      }
    });
    for (const s of this.spectators.values()) s.deliver('watch:begin', this.watchState(s.title));
    for (const p of this.all()) if (!this.alive.has(p.id)) this.broadcast('game:eliminated', { id: p.id });
  }

  isAlive(id: string): boolean {
    return this.alive.has(id);
  }

  onBoard(id: string, board: BoardSnapshot): void {
    if (!this.playing || !this.stats[id]) return;
    this.stats[id].lines = board.lines;
    this.stats[id].score = board.score;
    this.boards.set(id, board);
    for (const p of this.present()) if (p.id !== id) p.deliver('game:board', { id, board });
    for (const s of this.spectators.values()) s.deliver('game:board', { id, board });
  }

  /** Starts sending this match's events to a spectator; returns what they need to draw it now. */
  addSpectator(key: string, deliver: Deliver, title: string): WatchBegin | null {
    if (this.ended) return null;
    this.spectators.set(key, { deliver, title });
    return this.watchState(title);
  }

  private watchState(title: string): WatchBegin {
    return {
      matchId: this.id,
      mode: this.mode,
      title,
      teams: this.teamInfo(),
      boards: Object.fromEntries(this.boards),
      eliminated: this.all().filter((p) => !this.alive.has(p.id)).map((p) => p.id),
      elapsed: Date.now() - this.roundStartedAt,
      stake: this.stake,
      round: this.round,
      score: [...this.score],
      winsNeeded: this.winsNeeded,
    };
  }

  private teamInfo(): MatchStart['teams'] {
    return this.teams.map((t) => t.map(({ id, name, avatar, bot, userId, gold }) => ({
      id, name, avatar, bot, userId: userId ?? null, gold: bot ? null : gold ?? null,
    })));
  }

  removeSpectator(key: string): void {
    this.spectators.delete(key);
  }

  get spectatorCount(): number {
    return this.spectators.size;
  }

  onAttack(id: string, lines: number): void {
    if (!this.playing || !this.alive.has(id)) return;
    if (!Number.isInteger(lines) || lines < 1 || lines > MAX_ATTACK) return;
    const myTeam = this.teamIndex(id);
    const targets = this.all().filter((p) => this.teamIndex(p.id) !== myTeam && this.alive.has(p.id));
    if (targets.length === 0) return;

    // Each attacker rotates through the opponents still alive.
    const turn = this.rotation.get(id) ?? 0;
    this.rotation.set(id, turn + 1);
    const target = targets[turn % targets.length];
    const hole = Math.floor(this.rng() * COLS);

    target.deliver('game:garbage', { from: id, lines, hole });
    this.broadcast('game:attack', { from: id, to: target.id, lines, hole });
    this.stats[id].sent += lines;
  }

  onTopout(id: string): void {
    if (!this.playing || !this.alive.delete(id)) return;
    this.broadcast('game:eliminated', { id });
    this.checkEnd();
  }

  /** A human left or disconnected: counts as a top-out, and they sit out the remaining rounds. */
  onLeave(id: string): void {
    if (this.ended || !this.connected.delete(id)) return;
    if (this.connected.size === 0) {
      this.finish(-1);
      return;
    }
    const left = this.teams
      .map((team, i) => (team.some((p) => p.bot || this.connected.has(p.id)) ? i : -1))
      .filter((i) => i >= 0);
    if (left.length === 1) {
      // A whole team has gone: the others take the round being played and the match.
      if (this.playing) this.score[left[0]]++;
      this.finish(left[0]);
      return;
    }
    this.onTopout(id);
  }

  private standingTeams(): number[] {
    return this.teams
      .map((team, i) => (team.some((p) => this.alive.has(p.id)) ? i : -1))
      .filter((i) => i >= 0);
  }

  private checkEnd(): void {
    const standing = this.standingTeams();
    if (standing.length <= 1) this.endRound(standing[0] ?? -1);
  }

  private endRound(winner: number): void {
    this.playing = false;
    if (winner < 0) {
      this.finish(-1);
      return;
    }
    this.score[winner]++;
    if (this.score[winner] >= this.winsNeeded) {
      this.finish(winner);
      return;
    }
    this.broadcast('round:end', { round: this.round, winner, score: [...this.score], next: ROUND_BREAK_MS });
    this.breakTimer = setTimeout(() => this.startRound(), ROUND_BREAK_MS);
    this.onRound(this);
  }

  /** Lines, rows sent and score per player id, added up over every round. */
  results(): Stats {
    const sum: Stats = {};
    for (const [id, t] of Object.entries(this.totals)) {
      const r = this.stats[id] ?? zero();
      sum[id] = { lines: t.lines + r.lines, sent: t.sent + r.sent, score: t.score + r.score };
    }
    return sum;
  }

  private finish(winner: number): void {
    if (this.ended) return;
    if (this.breakTimer) clearTimeout(this.breakTimer);
    this.breakTimer = null;
    this.playing = false;
    this.ended = true;
    this.winner = winner;
    this.broadcast('match:end', { winner, stats: this.results(), score: [...this.score] });
    this.spectators.clear();
    this.onEnd(this);
  }

  private all(): Participant[] {
    return this.teams.flat();
  }

  /** Bots and the humans still connected: the ones who get match events. */
  private present(): Participant[] {
    return this.all().filter((p) => p.bot || this.connected.has(p.id));
  }

  private teamIndex(id: string): number {
    return this.teams.findIndex((t) => t.some((p) => p.id === id));
  }

  private broadcast<E extends ServerEvent>(event: E, data: ServerPayload<E>): void {
    for (const p of this.present()) p.deliver(event, data);
    for (const s of this.spectators.values()) s.deliver(event, data);
  }
}
