import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Keep the same parameterized SQL and transactional batches on D1 and self-hosted SQLite.
export function openDatabase(file, migrations) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const sqlite = new DatabaseSync(file);
  sqlite.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  sqlite.exec('CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY)');
  for (const name of readdirSync(migrations)
    .filter((n) => /^\d+.*\.sql$/.test(n))
    .sort()) {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      if (!sqlite.prepare('SELECT 1 FROM schema_migrations WHERE name=?').get(name)) {
        sqlite.exec(readFileSync(join(migrations, name), 'utf8'));
        sqlite.prepare('INSERT INTO schema_migrations VALUES(?)').run(name);
      }
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  sqlite.exec(
    'CREATE TABLE IF NOT EXISTS dashboard_logins(member_id TEXT PRIMARY KEY REFERENCES members(id), digest TEXT NOT NULL)',
  );
  return {
    sqlite,
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      function bound(values) {
        // node:sqlite treats SQLite's numbered placeholders as named parameters.
        const args = /\?[1-9]/.test(sql)
          ? [Object.fromEntries(values.map((v, i) => ['?' + (i + 1), v]))]
          : values;
        const exec = () => {
          if (stmt.columns().length)
            return { results: stmt.all(...args), meta: { changes: 0 }, success: true };
          const result = stmt.run(...args);
          return {
            results: [],
            meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) },
            success: true,
          };
        };
        return {
          bind: (...args) => bound(args),
          exec,
          run: exec,
          all: exec,
          first(column) {
            const row = stmt.get(...args);
            return column ? (row?.[column] ?? null) : (row ?? null);
          },
        };
      }
      return bound([]);
    },
    batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((s) => s.exec());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
