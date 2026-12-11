import type { Context } from 'hono';
import { makeHonoEffectHandler } from 'hono-effect';
import type { AppEnv } from '../env.ts';
import { teamsFromStore } from './services.ts';

/**
 * The route builder of the migrated routes. For each request, it builds the services from the Hono context,
 * so the services can use the variables that the legacy middleware sets.
 */
export const effectHandler = makeHonoEffectHandler({
  layer: (c: Context<AppEnv>) => teamsFromStore(c.var.teams),
});
