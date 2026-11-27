import path from 'node:path';
import mysql from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';

async function runMigrations(): Promise<void> {
  const host = process.env.DB_HOST || 'localhost';
  const port = Number(process.env.DB_PORT || 3306);
  const user = process.env.DB_USER || 'cleanplate';
  const password = process.env.DB_PASSWORD || 'cleanplate';
  const database = process.env.DB_NAME || 'cleanplate';

  console.log(`[cleanplate] Connecting to MariaDB at ${host}:${port}/${database}...`);

  const connection = await mysql.createConnection({
    host,
    port,
    user,
    password,
    database,
    multipleStatements: true,
    charset: 'utf8mb4',
  });

  try {
    const db = drizzle(connection);
    const migrationsFolder = path.resolve(process.cwd(), 'drizzle');
    console.log(`[cleanplate] Running Drizzle migrations from ${migrationsFolder}...`);
    await migrate(db, { migrationsFolder });
    console.log('[cleanplate] Database migrations completed successfully.');
  } finally {
    await connection.end();
  }
}

runMigrations().catch((err: unknown) => {
  console.error('[cleanplate] Migration failed:', err);
  process.exit(1);
});
