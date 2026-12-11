import { Schema } from 'effect';
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api';
import { TeamNotFound } from './errors.ts';

/**
 * The `HttpApi` definition of the routes that are migrated to `HttpApi` endpoints. Add an endpoint here when you
 * migrate its route. When all routes are here, `HttpApiBuilder.layer(Api)` can replace the Hono app.
 */
export const Api = HttpApi.make('teams-api').add(
  HttpApiGroup.make('teams').add(
    HttpApiEndpoint.delete('deleteTeam', '/teams/:id', {
      params: { id: Schema.String },
      error: TeamNotFound,
    }),
  ),
);
