import { Hono } from 'hono';
import { requestId } from 'hono/request-id';
import { createTeam, deleteTeam, getTeam, health } from './effect/routes.ts';
import type { AppEnv } from './env.ts';
import { handleError, provideTeamStore, requireAdmin } from './legacy/middleware.ts';
import { listTeams } from './legacy/routes.ts';
import type { TeamStore } from './legacy/team-store.ts';

export const makeApp = (options: { readonly teams: TeamStore }) => {
  const app = new Hono<AppEnv>();

  // The middleware and the error handler apply to legacy and migrated routes.
  app.use(requestId());
  app.use(provideTeamStore(options.teams));
  app.onError(handleError);

  // Migrated to Effect.
  app.get(...health);
  app.get(...getTeam);
  // To put middleware in front of a migrated handler, take the handler out of the tuple.
  const [createTeamPath, createTeamRoute] = createTeam;
  app.post(createTeamPath, requireAdmin, createTeamRoute);
  // An `HttpApi` endpoint. The tuple has the method, the path, and the handler.
  const [deleteTeamMethod, deleteTeamPath, deleteTeamRoute] = deleteTeam;
  app.on(deleteTeamMethod, deleteTeamPath, requireAdmin, deleteTeamRoute);

  // Not migrated yet.
  app.get('/teams', listTeams);

  return app;
};
