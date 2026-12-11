import { Context, Effect, Layer } from 'effect';
import type { Team, TeamStore } from '../legacy/team-store.ts';
import { TeamNotFound, TeamStoreError } from './errors.ts';

/**
 * The Effect interface of the team store. Effect handlers use this service, and do not use `c.var.teams`.
 */
export class Teams extends Context.Service<
  Teams,
  {
    readonly get: (id: string) => Effect.Effect<Team, TeamNotFound | TeamStoreError>;
    readonly create: (name: string) => Effect.Effect<Team, TeamStoreError>;
    readonly remove: (id: string) => Effect.Effect<void, TeamNotFound | TeamStoreError>;
  }
>()('example/Teams') {}

const fromPromise = <A>(evaluate: () => Promise<A>) =>
  Effect.tryPromise({ try: evaluate, catch: (cause) => new TeamStoreError({ cause }) });

/**
 * Wraps the legacy store. When the migration is complete, a layer that does not use the legacy store can replace it.
 */
export const teamsFromStore = (store: TeamStore) =>
  Layer.succeed(
    Teams,
    Teams.of({
      get: (id) =>
        fromPromise(() => store.get(id)).pipe(
          Effect.flatMap((team) => (team === undefined ? Effect.fail(TeamNotFound.forId(id)) : Effect.succeed(team))),
        ),
      create: (name) => fromPromise(() => store.create(name)),
      remove: (id) =>
        fromPromise(() => store.remove(id)).pipe(
          Effect.flatMap((removed) => (removed ? Effect.void : Effect.fail(TeamNotFound.forId(id)))),
        ),
    }),
  );
