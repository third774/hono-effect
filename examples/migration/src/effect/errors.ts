import { Data, Effect, Schema } from 'effect';
import { HttpServerRespondable, HttpServerResponse } from 'effect/http';

// Errors that implement `HttpServerRespondable` render their own responses.
// They use the same JSON shape as the legacy handlers, so clients do not see which routes are migrated.

/**
 * A schema class, so that an `HttpApi` endpoint can declare it as an error. `HttpApi` encodes it with the schema
 * and the `httpApiStatus` annotation. Handlers that are not `HttpApi` endpoints use `HttpServerRespondable`.
 * Both give the legacy response: 404 with `{ "error": "No team with id …" }`.
 */
export class TeamNotFound
  extends Schema.Error<TeamNotFound>('TeamNotFound')({ error: Schema.String }, { httpApiStatus: 404 })
  implements HttpServerRespondable.Respondable
{
  static forId(id: string) {
    return new TeamNotFound({ error: `No team with id ${id}` });
  }

  [HttpServerRespondable.symbol]() {
    return Effect.succeed(HttpServerResponse.jsonUnsafe({ error: this.error }, { status: 404 }));
  }
}

export class InvalidTeam
  extends Data.TaggedError('InvalidTeam')<{ readonly message: string }>
  implements HttpServerRespondable.Respondable
{
  [HttpServerRespondable.symbol]() {
    return Effect.succeed(HttpServerResponse.jsonUnsafe({ error: this.message }, { status: 400 }));
  }
}

/**
 * The store failed. This error does not render a response, so it goes to the app's `onError`, as a thrown error
 * of a legacy handler does.
 */
export class TeamStoreError extends Data.TaggedError('TeamStoreError')<{ readonly cause: unknown }> {}
