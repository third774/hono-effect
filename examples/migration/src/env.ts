import type { TeamStore } from './legacy/team-store.ts';

/**
 * The Hono environment of the app. The legacy middleware sets the variables.
 */
export type AppEnv = {
  Bindings: {
    readonly ADMIN_TOKEN: string;
  };
  Variables: {
    readonly requestId: string;
    readonly teams: TeamStore;
  };
};
