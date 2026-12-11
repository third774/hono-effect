import type { ErrorHandler } from 'hono';
import { bearerAuth } from 'hono/bearer-auth';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv } from '../env.ts';
import type { TeamStore } from './team-store.ts';

/**
 * Makes the store available to every handler as `c.var.teams`.
 */
export const provideTeamStore = (teams: TeamStore) =>
  createMiddleware<AppEnv>(async (c, next) => {
    c.set('teams', teams);
    await next();
  });

/**
 * Lets only requests with the admin token through. Throws an `HTTPException` with status 401 for other requests.
 */
export const requireAdmin = bearerAuth<AppEnv>({ verifyToken: (token, c) => token === c.env.ADMIN_TOKEN });

/**
 * The error handler of the app. Errors that legacy handlers throw and failures that Effect handlers do not
 * turn into responses come here.
 */
export const handleError: ErrorHandler<AppEnv> = (error, c) => {
  if (error instanceof HTTPException) {
    return error.getResponse();
  }
  console.error(`[${c.var.requestId}]`, error);
  return c.json({ error: 'Internal Server Error', requestId: c.var.requestId }, 500);
};
