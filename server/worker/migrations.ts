import { betterAuthMigrations } from '@pgstencil/auth/better-auth-migrations';

/** The same sources as pgstencil.json, which the `pgstencil` command reads. */
export const migrations = [betterAuthMigrations];
