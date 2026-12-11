import { Effect, Schema } from 'effect';
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http';
import { HttpApiBuilder } from 'effect/http-api';
import { honoEffectEndpoint, honoEffectHandler } from 'hono-effect';
import { Api } from './api.ts';
import { InvalidTeam } from './errors.ts';
import { effectHandler } from './handler.ts';
import { Teams } from './services.ts';

// Handlers that are migrated to Effect.

/**
 * Step 1: a route that does not use services. `honoEffectHandler` is sufficient.
 */
export const health = honoEffectHandler('/health', () => HttpServerResponse.json({ status: 'ok' }));

const TeamPath = Schema.Struct({ id: Schema.String });

/**
 * Step 2: a route that uses a service. The `effectHandler` builder provides `Teams`.
 * The handler reads the path parameter from `HttpRouter`, not from the Hono context, so it does not change
 * when the app moves to the router of `effect/http`. The `TeamNotFound` failure renders a 404 response.
 */
export const getTeamHandler = Effect.gen(function* () {
  const { id } = yield* HttpRouter.schemaPathParams(TeamPath);
  const teams = yield* Teams;
  const team = yield* teams.get(id);
  return yield* HttpServerResponse.json(team);
});

export const getTeam = effectHandler('/teams/:id', () => getTeamHandler);

const NewTeam = Schema.Struct({ name: Schema.NonEmptyString });

/**
 * Step 3: a route that reads the request. The request is available as `HttpServerRequest`, so the handler can
 * decode the body with a schema. The app puts the legacy `requireAdmin` middleware in front of this handler.
 */
export const createTeamHandler = Effect.gen(function* () {
  const { name } = yield* HttpServerRequest.schemaBodyJson(NewTeam).pipe(
    Effect.catchTag('SchemaError', (error) => Effect.fail(new InvalidTeam({ message: error.message }))),
  );
  const teams = yield* Teams;
  const team = yield* teams.create(name);
  return yield* HttpServerResponse.json(team, { status: 201 });
});

export const createTeam = effectHandler('/teams', () => createTeamHandler);

/**
 * Step 4: a route for an app that moves to `HttpApi`. The handler is an `HttpApi` handler: it gets the decoded
 * path parameters, and returns the success value of the schema. `honoEffectEndpoint` runs it in Hono, and takes
 * the method and the path from the endpoint in `Api`. After the migration, `HttpApiBuilder.group` uses
 * the same handler.
 *
 * `TeamStoreError` is not in the schema of the endpoint, so the handler changes it to a defect. Hono's `app.onError`
 * gets the defect.
 */
export const deleteTeamHandler = HttpApiBuilder.handler(Api, 'teams', 'deleteTeam', ({ params }) =>
  Effect.gen(function* () {
    const teams = yield* Teams;
    yield* teams.remove(params.id).pipe(Effect.catchTag('TeamStoreError', Effect.die));
  }),
);

export const deleteTeam = honoEffectEndpoint(effectHandler, Api, 'teams', 'deleteTeam', deleteTeamHandler);
