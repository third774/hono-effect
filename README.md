# hono-effect

Write [Hono](https://hono.dev) route handlers as [Effect](https://effect.website) programs.

A handler returns an `Effect` that succeeds with an `HttpServerResponse`. For each request, `hono-effect`:

1. Provides the request, the path parameters, and the query parameters as the services that the router of `effect/http` provides.
2. Provides the services of a layer that you build from the Hono context.
3. Turns failures into responses, or gives them to Hono's `app.onError`.
4. Converts the `HttpServerResponse` to a web `Response` for Hono.

You can use it to move a Hono app to Effect one route at a time. The [migration guide](docs/migration/README.md) tells you how to migrate to `HttpRouter` or to `HttpApi`.

## Install

```sh
npm install hono-effect hono effect
```

| Peer dependency | Version              |
| --------------- | -------------------- |
| `effect`        | `^4.0.0`             |
| `hono`          | `^4.8.0 \|\| ^5.0.0` |

The package is ESM only.

## Usage

### Routes without services

`honoEffectHandler` takes a path and a handler, and returns a `[path, handler]` tuple. Spread the tuple into a Hono route method:

```ts
import { Effect } from 'effect';
import { HttpServerRequest, HttpServerResponse } from 'effect/http';
import { Hono } from 'hono';
import { honoEffectHandler } from 'hono-effect';

const app = new Hono();

app.get(...honoEffectHandler('/teams/:team', (c) => HttpServerResponse.json({ team: c.req.param('team') })));

app.post(
  ...honoEffectHandler('/echo', () =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      return HttpServerResponse.text(yield* request.text);
    }),
  ),
);

export default app;
```

The handler gets the Hono context, so `c.req.param(...)` knows the parameters of the path.

### Path and query parameters

The route builders provide the same services as the router of `effect/http`, so a handler can read parameters without the Hono context:

| Service                                | Contents                                       | Used by                                            |
| -------------------------------------- | ---------------------------------------------- | -------------------------------------------------- |
| `HttpServerRequest.HttpServerRequest`  | The request                                    | `HttpServerRequest.schemaBodyJson`, `request.text` |
| `HttpRouter.RouteContext`              | The path parameters and the route that matched | `HttpRouter.params`, `HttpRouter.schemaPathParams` |
| `HttpServerRequest.ParsedSearchParams` | The query parameters                           | `HttpServerRequest.schemaSearchParams`             |

```ts
import { Effect, Schema } from 'effect';
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http';

app.get(
  ...honoEffectHandler('/teams/:team/members', () =>
    Effect.gen(function* () {
      const { team } = yield* HttpRouter.schemaPathParams(Schema.Struct({ team: Schema.String }));
      const { limit } = yield* HttpServerRequest.schemaSearchParams(Schema.Struct({ limit: Schema.NumberFromString }));
      return yield* HttpServerResponse.json({ team, limit });
    }),
  ),
);
```

A handler that does not use the Hono context does not change when you move it from Hono to the router of `effect/http`.

A value that does not match the schema fails with `SchemaError`, which goes to Hono's `app.onError`. Use `Effect.catchTag('SchemaError', ...)` to send a 400 response.

The route of `HttpRouter.RouteContext` has the path of the Hono route that matched, with the prefix of a mounted app (for example `/api/teams/:team`), and the method of the Hono route. Routes for all methods (`app.all`) and routes for custom methods have the method `*`. The path uses the syntax of Hono, for example `/posts/:id{[0-9]+}`.

### Routes with services

Use `makeHonoEffectHandler` to make a route builder that provides your services. The `layer` function gets the Hono context of each request, so the layer can use bindings and variables:

```ts
import { Context, Effect, Layer } from 'effect';
import { HttpServerResponse } from 'effect/http';
import { Hono, type Context as HonoContext } from 'hono';
import { makeHonoEffectHandler } from 'hono-effect';

type AppEnv = {
  Bindings: { readonly ADMIN_TEAM: string };
  Variables: { readonly requestId: string };
};

class Teams extends Context.Service<Teams, { readonly isAdmin: (team: string) => boolean }>()('app/Teams') {}

class RequestId extends Context.Service<RequestId, string>()('app/RequestId') {}

const teamsLayer = (adminTeam: string) => Layer.succeed(Teams, Teams.of({ isAdmin: (team) => team === adminTeam }));

const handler = makeHonoEffectHandler({
  layer: (c: HonoContext<AppEnv>) => Layer.mergeAll(teamsLayer(c.env.ADMIN_TEAM), Layer.succeed(RequestId, c.get('requestId'))),
});

const app = new Hono<AppEnv>();

app.get(
  ...handler('/teams/:team', (c) =>
    Effect.gen(function* () {
      const teams = yield* Teams;
      const requestId = yield* RequestId;
      const team = c.req.param('team');
      return yield* HttpServerResponse.json({ team, admin: teams.isAdmin(team), requestId });
    }),
  ),
);
```

TypeScript gets the Hono environment from the type of the `layer` parameter, and the services from the layer. A handler that uses a service that the layer does not provide does not compile.

The builder builds the layer again for each request. The layer can use the services that the builder provides, for example `HttpServerRequest` and `HttpRouter.params`. When the layer fails, the error goes to Hono's `app.onError`.

To use the types of your Hono environment without services, give the environment as a type argument:

```ts
const handler = makeHonoEffectHandler<AppEnv>({ layer: () => Layer.empty });
```

### Failures

By default, the route builders use `respondWithRespondable` for failures:

- A failure that is an `HttpServerResponse` is the response.
- A failure that implements `HttpServerRespondable` is the response that it renders.
- Other failures go to Hono's `app.onError` as the original error.

As the router of `effect/http` does, a defect that is an `HttpServerResponse` or that implements `HttpServerRespondable` is also the response. Other defects go to `app.onError`.

Errors that render themselves keep the status codes next to the errors:

```ts
import { Data, Effect } from 'effect';
import { HttpServerRespondable, HttpServerResponse } from 'effect/http';

class NotFound extends Data.TaggedError('NotFound')<{ readonly message: string }> implements HttpServerRespondable.Respondable {
  [HttpServerRespondable.symbol]() {
    return Effect.succeed(HttpServerResponse.text(this.message, { status: 404 }));
  }
}

app.get(...honoEffectHandler('/teams/:team', (c) => new NotFound({ message: `No team ${c.req.param('team')}` })));
```

To handle all failures in one place, give `onError`. It gets the error and the Hono context, and it can use the services of the layer. The type of its `error` parameter is the error type that every handler of the builder must have:

```ts
type RouteError = NotFound | StoreUnavailable;

const handler = makeHonoEffectHandler({
  layer: (c: HonoContext<AppEnv>) => Layer.succeed(RequestId, c.get('requestId')),
  onError: (error: RouteError) =>
    RequestId.use((requestId) =>
      Effect.succeed(
        error._tag === 'NotFound'
          ? HttpServerResponse.text(error.message, { status: 404 })
          : HttpServerResponse.text(`Service Unavailable (${requestId})`, { status: 503 }),
      ),
    ),
});
```

When `onError` fails, the failure goes to Hono's `app.onError`. Use `respondWithRespondable` in your `onError` to keep the default for some errors.

### Middleware before the handler

The tuple puts the path first, so you cannot put middleware between the path and the handler with the spread. Use the handler of the tuple:

```ts
const [, getTeam] = handler('/teams/:team', (c) => /* ... */);

app.get('/teams/:team', cors(), getTeam);
```

### `HttpApi` endpoints

If the app moves to `HttpApi` and not only to `HttpRouter`, write each migrated route as an `HttpApi` handler. `honoEffectEndpoint` runs it in Hono. It returns a `[method, path, handler]` tuple, with the method and the path from the endpoint. Spread the tuple into `app.on`:

```ts
import { Effect, Schema } from 'effect';
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api';
import { honoEffectEndpoint } from 'hono-effect';

const Api = HttpApi.make('api').add(
  HttpApiGroup.make('teams').add(
    HttpApiEndpoint.get('getTeam', '/teams/:id', { params: { id: Schema.String }, success: Team, error: TeamNotFound }),
  ),
);

const getTeam = HttpApiBuilder.handler(Api, 'teams', 'getTeam', ({ params }) =>
  Effect.gen(function* () {
    const teams = yield* Teams;
    return yield* teams.get(params.id);
  }),
);

app.on(...honoEffectEndpoint(handler, Api, 'teams', 'getTeam', getTeam));

// After the migration, the group uses the same handler:
HttpApiBuilder.group(Api, 'teams', (handlers) => handlers.handle('getTeam', getTeam));
```

For each request, `HttpApiBuilder.endpoint` decodes the path parameters, the query parameters, and the payload, runs the handler, and encodes the success value or a declared error. A request that does not match the schemas gets an empty 400 response, as with `HttpApiBuilder.layer`. Defects that do not render a response, such as a failure that the handler changes to a defect, go to `app.onError`.

The route builder must provide the services of the handler and of the `HttpApiMiddleware` of the endpoint. The route builder builds the endpoint for each request, so these services can come from the Hono context. The path of the endpoint must use only plain segments and `:name` or `:name?` parameters. For other syntax, `honoEffectEndpoint` throws, because Hono reads it in another way.

`HttpApiBuilder.endpoint` is marked unstable in Effect.

## Migration guide and example

The [migration guide](docs/migration/README.md) tells you how to migrate a Hono app to Effect, with `HttpRouter` or `HttpApi` as the target.

[`examples/migration`](examples/migration) is a Hono app in the middle of a migration to Effect. Legacy and migrated routes are in the same app, and they use the same middleware and the same `app.onError`. It shows migrated routes for both targets.

## API

| Export                                                       | Description                                                                                  |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `honoEffectHandler(path, fn)`                                | Makes a route that provides only `HonoEffectProvided` and uses `respondWithRespondable`.     |
| `makeHonoEffectHandler(options)`                             | Makes a route builder with your `layer` and `onError`.                                       |
| `honoEffectEndpoint(builder, api, group, endpoint, handler)` | Makes a `[method, path, handler]` route that runs an `HttpApi` handler with a route builder. |
| `respondWithRespondable(error)`                              | Renders `HttpServerResponse` and `HttpServerRespondable` failures. Fails with other errors.  |
| `HonoEffectHandlerOptions`                                   | The options of `makeHonoEffectHandler`.                                                      |
| `HonoEffectHandler`                                          | The type of a route builder.                                                                 |
| `HonoEffectRoute`                                            | The `[path, handler]` tuple that a route builder returns.                                    |
| `HonoEffectProvided`                                         | The services that the route builders provide for each request.                               |
| `HonoEffectErrorHandler`                                     | The type of `onError`.                                                                       |
| `HonoEffectEndpointRoute`                                    | The `[method, path, handler]` tuple that `honoEffectEndpoint` returns.                       |
| `HonoEffectEndpointServices`                                 | The services that a route builder must provide for an `HttpApi` endpoint.                    |

## Development

```sh
pnpm install
pnpm checks
```

## License

MIT
