# Blockfall Versus

Online team battles: 1v1, 2v2 or 3v3. Each player has their own board; clearing
2 or more lines at once sends that many garbage rows to a player on the other team.
The last team with a player still standing wins the round.

## Rounds

A match is a series of rounds (`ROUND_WINS` in `shared/config.ts`):

| Mode | Format | Wins needed |
|---|---|---|
| 1v1, 2v2 | best of 3 | 2 |
| 3v3 | best of 5 | 3 |

- After each round, the result and the score show over the boards for 4 seconds
  (`ROUND_BREAK_MS`). Then the next round starts with a new countdown and new pieces.
- The round score shows in the centre column, on the live match cards and on the results page.
  Score, lines and rows sent on the results and match pages are totals over every round.
- Rating, gold, wins and losses are settled once, for the whole match.
- A player who leaves or loses the connection is out for the rest of the match. If a whole team
  is gone, the other team wins the match at once.

## Run (development)

```
npm install
npm run dev
```

Open http://127.0.0.1:5174. Type the command exactly as shown, with no extra flags.

- **Practice with bots** starts a match immediately.
- **Play online** waits for enough players. To test alone, open several browser tabs
  and join the same mode in each (2 tabs for 1v1, 4 for 2v2, 6 for 3v3).

## Run (production / other devices)

```
npm run build
npm start
```

The server serves the game on http://127.0.0.1:3001. To let other devices on your
network join, start it with `HOST=0.0.0.0` (PowerShell: `$env:HOST="0.0.0.0"; npm start`)
and open `http://<your-computer-ip>:3001` on the other device. Windows may ask to allow
Node.js through the firewall.

## Deploy (Render, free)

`render.yaml` at the repository root is a Render Blueprint that builds `versus/Dockerfile`.
In the Render dashboard choose **New → Blueprint**, connect this GitHub repository and apply it.
Every push to `main` deploys again. The game is then at `https://blockfall-versus.onrender.com`
(or the address Render shows).

On the free plan:

- The service sleeps after 15 minutes with no visitors; the next visit takes about a minute to wake it,
  and any rooms or matches that were open are gone.
- There is no persistent disk, so the database (accounts, gold, match history) starts empty after
  every restart or deploy. A paid plan with a disk mounted at `/data` keeps it.

### Client on Vercel

The client can also be hosted on Vercel, connecting to the server on Render. `versus/vercel.json`
builds it and sends every page address to `index.html`.

- Vercel project: **Root Directory** `versus`, environment variable
  `VITE_SERVER_URL=https://<your-render-service>.onrender.com` (used at build time, so redeploy after changing it).
- Render: `CLIENT_ORIGIN` lists the Vercel address(es) allowed to connect, comma-separated.

## Deploy (Fly.io)

`Dockerfile` and `fly.toml` run the whole game (client and server) on one Fly machine,
with the SQLite database on a volume mounted at `/data`. From this folder:

```
fly auth login
fly apps create <your-app-name>      # then put that name in fly.toml's `app`
fly volumes create versus_data --size 1 --region iad
fly deploy
fly scale count 1
```

- Keep it to **one machine**: rooms and matches are in memory and the database is a local
  file, so a second machine would split the players and have its own database.
- The volume's region must match `primary_region` in `fly.toml`.
- Back up the database with `fly ssh sftp get /data/versus.db`.

## Pages

| Page | Address |
|---|---|
| Lobby | `/` |
| Profile (name + avatar) | `/profile` |
| Controls | `/controls` |
| Create a room | `/rooms/new` |
| A room (share it as an invite link) | `/room/<id>` |
| Matchmaking | `/queue/1v1`, `/queue/2v2`, `/queue/3v3` |
| Match and results | `/match` |
| Watching a match | `/watch/<match id>` |
| Log in / sign up | `/login` |
| A player's stats and recent matches | `/player/<user id>` |
| Leaderboard | `/leaderboard` |
| A finished match | `/matches/<match id>` |

Back/Forward move between pages; leaving a room or queue page leaves it. During a match,
Back opens the menu instead of leaving.

## Rooms and watching

The lobby shows rooms as a grid of cards (mode, status, host, players and open seats).
**Join** takes a seat in an open room; **Watch** spectates a room whose match is running.
Every match in **Live matches** (rooms, matchmaking and practice) can be watched too.
Spectators see every board live, the rows flying between them and the final results;
someone who starts watching partway through gets each player's latest board straight away.
Esc or **Leave** stops watching.

## Gold

Every account starts with 100,000 gold (`START_GOLD`). Guests have none.

- **Daily bonus:** signed-in players can claim 1,000 gold (`DAILY_BONUS`) once per day from the
  lobby card. A new bonus comes at midnight UTC, and until then the lobby counts down to it.
  The claim is a single conditional update on `users.last_bonus_day`, so two tabs or two
  devices claiming at once still get only one bonus, and every open tab of the account sees
  the new balance.
- **Gold rooms:** when creating a room, pick a stake: Free, 10, 20, 50 or 100 gold (`STAKES`).
  Only signed-in players can create or join a gold room, and they need at least the stake.
  One account can't take two seats in the same room, and bots can't fill seats (gold rooms
  start when every seat is taken).
- **Stakes and pot:** when the match starts, everyone pays the stake, all or nothing: if anyone
  is short, nobody is charged. The winning team splits the pot. For example, 2v2 at 50 makes a
  200 pot, so each winner gets 100 (net +50) and each loser is down 50. If there is no winner,
  everyone gets their stake back. The pot goes to the team that wins the match, not each round.
  Losing the connection mid-match still counts as a loss.
- **Safety:** the payout is saved in the same transaction as the match result. Every change of
  gold is written to `gold_ledger` (signup, daily, stake, payout, refund). If the server stops
  mid-match, the stakes of matches that never finished are refunded when it starts again.
- **Where it shows:** your balance in the lobby, gold badges on rooms and live matches, the pot
  on the room page, the pot and every signed-in player's balance in the match itself (balances
  are shown in every match, free ones too; guests and bots have none), the gold won or lost on the results screen, and gold on player and match pages.

## Reconnecting

If a player's connection drops, or they reload the page, they keep their room seat for 30 seconds
(`RECONNECT_GRACE_MS` in `shared/config.ts`; the server also reads it from the environment).
The others see them as "reconnecting…", and Start waits until they are back. If they return in
time they get the same player and seat, and stay host if they were. If not, the seat is freed and
host passes to the next player.

- The server gives each tab a random resume key, kept in `sessionStorage`. It is sent only when
  reconnecting and never shown to other players. It holds no profile data. Because it is per tab,
  each tab is still its own player, and a duplicated tab is offered to play as a new player.
- A running match can't pause: losing the connection mid-match still counts as being knocked out,
  for every round that is left.
  The player comes back to the room and plays the next match.

## Accounts and the database

Playing as a guest still works with no account. Signing up turns your current guest name,
avatar and controls into an account, so they follow you to any device along with your stats.

- **Storage:** SQLite, in `data/versus.db` (change it with `DB_FILE`). It uses Node's built-in
  `node:sqlite` through Drizzle ORM, so there is nothing to install. Node prints an
  "SQLite is experimental" warning at start-up; it is harmless. There is one connection, so
  transactions are run one at a time (`server/db/index.ts`); other queries wait while one is open.
- **Tables:** `users`, `auth_tokens`, `user_settings`, `user_stats`, `matches`, `match_players`,
  `gold_ledger`.
  The schema is in `server/db/schema.ts`. After changing it, run `npm run db:generate`; the
  server applies new migrations itself when it starts.
- **Signing in, without cookies:** passwords are hashed with scrypt. Logging in returns a random
  token; the browser keeps it and sends it when it connects (Socket.IO handshake `auth`).
  The database stores only a SHA-256 hash of the token. Tokens last 30 days from their last use,
  and logging out deletes the token. After 8 wrong passwords a username is locked for 10 minutes.
- **What is saved:** every finished match, once, when it ends: players, scores, lines, rows sent,
  winner, rating changes. Live game state (boards, attacks, queues, rooms) stays in memory.
- **Rating:** team Elo, starting at 1000 (K = 32). Only matchmaking and rooms with no bots, and
  with a winner, change ratings. Guests count as 1000.

## Rules (see `shared/config.ts`)

| Setting | Default |
|---|---|
| Attack per lines cleared | 1 → 0, 2 → 2, 3 → 3, 4 → 4 (`ATTACK_TABLE`) |
| Garbage arrival | Rows fly for 0.75 s (`GARBAGE_DELAY`); clearing lines meanwhile cancels them. When they land they rise at once and the falling piece is skipped |
| Targeting | Each attacker rotates through the living opponents |
| Speed | Gravity level rises every 30 s (`LEVEL_UP_MS`) |

## Layout

- `shared/` – game engine, board, pieces, bot AI, network protocol (used by client and server)
- `server/` – Socket.IO server, matchmaker queues, match rooms, bots; `server/db/` schema and
  migrations, `server/accounts.ts` (sign-up, log-in, tokens, settings), `server/history.ts`
  (saved matches, stats, rating, leaderboard)
- `client/` – browser UI, input, canvas rendering. Pages are styled with Tailwind CSS v4 and the Outfit font: the theme
  colours and shared components (`.btn`, `.field`, `.chip`, …) are in `client/style.css`, shared class
  lists in `client/ui.ts`. The canvas match screen draws with its own colours in `client/render.ts`.
- `tests/` – `npm test`
