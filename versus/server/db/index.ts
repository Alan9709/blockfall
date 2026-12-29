import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import { migrate } from 'drizzle-orm/sqlite-proxy/migrator';
import { schema } from './schema';

export type Db = SqliteRemoteDatabase<typeof schema>;

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), 'migrations');

/**
 * Opens (or creates) the SQLite database and brings its tables up to date.
 * Uses Node's built-in SQLite through Drizzle's proxy driver, so nothing native has to be compiled.
 * Pass ':memory:' for a throwaway database (tests).
 */
export async function openDatabase(file: string): Promise<{ db: Db; close: () => void }> {
  if (file !== ':memory:') mkdirSync(dirname(resolve(file)), { recursive: true });
  const sqlite = new DatabaseSync(file);
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');

  const statements = new Map<string, StatementSync>();
  const prepare = (sql: string) => {
    let stmt = statements.get(sql);
    if (!stmt) {
      stmt = sqlite.prepare(sql);
      stmt.setReturnArrays(true); // Drizzle maps columns by position
      statements.set(sql, stmt);
    }
    return stmt;
  };

  // One connection serves everyone, so transactions must not overlap: they run one at a time,
  // and any other query waits until the open transaction has finished (its own queries carry
  // its id through AsyncLocalStorage and go straight through).
  const inTx = new AsyncLocalStorage<symbol>();
  let active: { id: symbol; done: Promise<void> } | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const db = drizzle(async (sql, params, method) => {
    while (active && inTx.getStore() !== active.id) await active.done;
    const stmt = prepare(sql);
    if (method === 'run') {
      stmt.run(...params);
      return { rows: [] };
    }
    if (method === 'get') return { rows: stmt.get(...params) as unknown as unknown[] };
    return { rows: stmt.all(...params) as unknown as unknown[] };
  }, { schema });

  const transaction = db.transaction.bind(db);
  db.transaction = ((work, config) => {
    if (active && inTx.getStore() === active.id) return transaction(work, config); // nested: a savepoint
    const run = queue.then(async () => {
      const id = Symbol('tx');
      let release!: () => void;
      active = { id, done: new Promise<void>((r) => (release = r)) };
      try {
        return await inTx.run(id, () => transaction(work, config));
      } finally {
        active = null;
        release();
      }
    });
    queue = run.catch(() => {});
    return run;
  }) as Db['transaction'];

  await migrate(db, async (queries) => {
    for (const q of queries) sqlite.exec(q);
  }, { migrationsFolder: MIGRATIONS });

  return { db, close: () => sqlite.close() };
}
