import { fileURLToPath } from 'node:url';
import { betterAuthMigrations } from '@pgstencil/auth/better-auth-migrations';

/** The same sources as pgstencil.json, which the `pgstencil` command reads. */
export const migrations = [betterAuthMigrations, fileURLToPath(new URL('../migrations', import.meta.url))];
