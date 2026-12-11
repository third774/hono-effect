import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';

// Handlers that are not migrated to Effect yet.

export const listTeams = async (c: Context<AppEnv, '/teams'>) => c.json(await c.var.teams.list());
