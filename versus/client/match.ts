import { COLS, VISIBLE_ROWS } from '../shared/board';
import { BOARD_SEND_INTERVAL } from '../shared/config';
import { Engine, NEXT_SHOWN } from '../shared/engine';
import type { MatchStart, PlayerInfo, RoundEnd } from '../shared/protocol';
import type { Sfx } from './audio';
import { Input } from './input';
import { on, send, socket } from './net';
import { ATTACK_MS, type BoardView, FX_MS, type FlyingAttack, MatchRenderer, TEAM_COLORS } from './render';

const STEP = 1000 / 120; // fixed logic timestep (ms)
const EMPTY = '0'.repeat(VISIBLE_ROWS * COLS);

/** Runs your own board for one match and shows every player's board. */
export class MatchView {
  readonly engine: Engine;
  private input: Input;
  private renderer: MatchRenderer;
  private views = new Map<string, BoardView>();
  private me: BoardView;
  private left: BoardView[];
  private right: BoardView[];
  private countdown: number;
  private lastBeep: number;
  private elapsed = 0;
  private finished = false;
  /** Between rounds: the result, and ms until the next round. */
  private roundResult: { end: RoundEnd; left: number } | null = null;

  get isOver(): boolean {
    return this.finished;
  }
  private acc = 0;
  private sendTimer = 0;
  private lastSent = '';
  private offs: Array<() => void> = [];
  private attacks: Array<Omit<FlyingAttack, 't'> & { age: number }> = [];

  constructor(
    private canvas: HTMLCanvasElement,
    readonly start: MatchStart,
    myId: string,
    private sfx: Sfx,
    private onMenu: () => void,
  ) {
    const toView = (p: PlayerInfo): BoardView => {
      const v: BoardView = {
        id: p.id, name: p.name, avatar: p.avatar, isMe: p.id === myId, cells: EMPTY, pending: 0, next: [], score: 0, alive: true,
        sentFx: 0, hitFx: 0, gold: p.gold ?? null,
      };
      this.views.set(p.id, v);
      return v;
    };
    // Your team on the left with you first; opponents on the right.
    const myTeam = start.teams[start.yourTeam];
    this.left = [...myTeam.filter((p) => p.id === myId), ...myTeam.filter((p) => p.id !== myId)].map(toView);
    this.right = start.teams.filter((_, i) => i !== start.yourTeam).flat().map(toView);
    this.me = this.views.get(myId)!;
    this.renderer = new MatchRenderer(canvas, this.left.length, this.right.length);
    this.countdown = start.countdown;
    this.lastBeep = Math.ceil(this.countdown / 1000);

    const engine = new Engine(start.seed);
    engine.events = {
      move: () => sfx.play('move'),
      rotate: () => sfx.play('rotate'),
      lock: () => sfx.play('lock'),
      clear: () => sfx.play('clear'),
      garbage: () => sfx.play('garbage'),
      attack: (lines) => {
        sfx.play('attack');
        send('game:attack', { lines });
      },
      topout: () => {
        sfx.play('topout');
        this.me.alive = false;
        this.sendBoard(true);
        send('game:topout');
      },
    };
    this.engine = engine;
    this.input = new Input(engine);

    this.offs.push(
      on('game:board', ({ id, board }) => {
        const v = this.views.get(id);
        if (v && !v.isMe) {
          v.cells = board.cells;
          v.pending = board.pending;
          v.next = board.next;
          v.score = board.score;
        }
      }),
      on('game:garbage', ({ lines, hole }) => {
        engine.receiveGarbage(lines, hole);
        sfx.play('incoming');
      }),
      on('game:attack', ({ from, to, lines, hole }) => {
        const a = this.views.get(from);
        if (a) a.sentFx = FX_MS;
        // The target flashes when the rows land (see step()).
        this.attacks.push({ from, to, lines, hole, age: 0 });
      }),
      on('game:eliminated', ({ id }) => {
        const v = this.views.get(id);
        if (v) v.alive = false;
      }),
    );

    window.addEventListener('resize', this.onResize);
    canvas.addEventListener('click', this.onClick);
    canvas.addEventListener('mousemove', this.onMouseMove);
  }

  private readonly onResize = () => this.renderer.fit();
  private readonly onClick = (e: MouseEvent) => {
    if (this.renderer.hitsMenu(e.clientX, e.clientY)) this.onMenu();
  };
  private readonly onMouseMove = (e: MouseEvent) => {
    this.canvas.style.cursor = this.renderer.hitsMenu(e.clientX, e.clientY) ? 'pointer' : 'default';
  };

  /** Stops play when the match is over; the final boards stay on screen. */
  finish(): void {
    this.finished = true;
    this.input.enabled = false;
    this.roundResult = null;
  }

  /** A round ended but the match goes on: play stops and the result shows until the next round. */
  roundOver(end: RoundEnd): void {
    this.finish();
    this.roundResult = { end, left: end.next };
  }

  dispose(): void {
    this.offs.forEach((off) => off());
    this.input.dispose();
    window.removeEventListener('resize', this.onResize);
    this.canvas.removeEventListener('click', this.onClick);
    this.canvas.removeEventListener('mousemove', this.onMouseMove);
    this.canvas.style.cursor = 'default';
  }

  /**
   * Runs the game for dt ms. Called from a timer that keeps going while the tab is in the
   * background, so the match goes on (pieces keep falling) when you look at another tab.
   */
  update(dt: number): void {
    // A long gap (the browser slowed the timer) is caught up, up to a few seconds.
    this.acc += Math.min(dt, 5000);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.step(STEP);
    }
  }

  /** Draws the current state (only while the tab is visible). */
  draw(): void {
    this.me.score = this.engine.score;
    this.me.pending = this.engine.pendingLines;
    this.me.next = this.engine.queue.slice(0, NEXT_SHOWN);
    this.renderer.draw({
      engine: this.engine,
      left: this.left,
      right: this.right,
      title: `${this.start.mode.toUpperCase()} MATCH`,
      elapsed: this.elapsed,
      countdown: this.countdown,
      connected: socket.connected,
      attacks: this.attacks.map(({ age, ...a }) => ({ ...a, t: age / ATTACK_MS })),
      rounds: {
        round: this.start.round,
        left: (this.roundResult?.end.score ?? this.start.score)[this.start.yourTeam],
        right: (this.roundResult?.end.score ?? this.start.score)[1 - this.start.yourTeam],
        winsNeeded: this.start.winsNeeded,
      },
      banner: this.banner(),
      stake: this.start.stake,
    });
  }

  private banner(): { title: string; sub: string; color: string } | undefined {
    const r = this.roundResult;
    if (!r) return undefined;
    const won = r.end.winner === this.start.yourTeam;
    const solo = this.left.length === 1;
    const title = won ? (solo ? `YOU TAKE ROUND ${r.end.round}` : `YOUR TEAM TAKES ROUND ${r.end.round}`)
      : `OPPONENT${solo ? '' : 'S'} TAKE${solo ? 'S' : ''} ROUND ${r.end.round}`;
    const mine = r.end.score[this.start.yourTeam];
    const theirs = r.end.score[1 - this.start.yourTeam];
    return {
      title,
      sub: `${mine} : ${theirs}   ·   round ${r.end.round + 1} in ${Math.max(1, Math.ceil(r.left / 1000))}…`,
      color: won ? TEAM_COLORS[0] : TEAM_COLORS[1],
    };
  }

  private step(dt: number): void {
    for (const v of this.views.values()) {
      v.sentFx = Math.max(0, v.sentFx - dt);
      v.hitFx = Math.max(0, v.hitFx - dt);
    }
    for (const a of this.attacks) {
      a.age += dt;
      if (a.age >= ATTACK_MS) {
        const target = this.views.get(a.to);
        if (target) target.hitFx = FX_MS;
      }
    }
    this.attacks = this.attacks.filter((a) => a.age < ATTACK_MS);
    if (this.roundResult) this.roundResult.left -= dt;
    if (this.finished) return;

    if (this.countdown > 0) {
      this.countdown -= dt;
      const sec = Math.ceil(this.countdown / 1000);
      if (sec !== this.lastBeep) {
        this.lastBeep = sec;
        this.sfx.play(sec > 0 ? 'countdown' : 'go');
      }
      if (this.countdown <= 0) this.engine.start();
      return;
    }

    this.elapsed += dt;
    this.input.update(dt);
    this.engine.update(dt);
    this.sendTimer += dt;
    if (this.sendTimer >= BOARD_SEND_INTERVAL) {
      this.sendTimer = 0;
      this.sendBoard(false);
    }
  }

  private sendBoard(force: boolean): void {
    const snap = this.engine.snapshot();
    const key = `${snap.cells}|${snap.pending}|${snap.score}|${snap.next.join('')}`;
    if (!force && key === this.lastSent) return;
    this.lastSent = key;
    send('game:board', snap);
  }
}
