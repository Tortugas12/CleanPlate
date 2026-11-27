import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from './schema';

const globalForDb = globalThis as unknown as {
  cleanplatePool?: mysql.Pool;
};

function createPool(): mysql.Pool {
  return mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'cleanplate',
    password: process.env.DB_PASSWORD || 'cleanplate',
    database: process.env.DB_NAME || 'cleanplate',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: 'utf8mb4',
  });
}

export function getPool(): mysql.Pool {
  if (!globalForDb.cleanplatePool) {
    globalForDb.cleanplatePool = createPool();
  }
  return globalForDb.cleanplatePool;
}

export const db = drizzle(getPool(), { schema, mode: 'default' });

/**
 * MariaDB/mysql2 may return JSON columns as already-parsed objects or as raw JSON strings
 * depending on driver/server version. This helper normalizes both safely.
 */
export function parseJsonColumn<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) {
    return fallback;
  }
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

export async function pingDatabase(): Promise<boolean> {
  try {
    const pool = getPool();
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
