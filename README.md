# hono-effect

Write [Hono](https://hono.dev) route handlers as [Effect](https://effect.website) programs.

A handler returns an `Effect` that succeeds with an `HttpServerResponse`. For each request, `hono-effect`:

1. Provides the request as `HttpServerRequest`.
2. Provides the services of a layer that you build from the Hono context.
3. Turns failures into responses, or gives them to Hono's `app.onError`.
4. Converts the `HttpServerResponse` to a web `Response` for Hono.

You can use it to move a Hono app to Effect one route at a time.

## Install

```sh
npm install hono-effect hono effect
```

| Peer dependency | Version              |
| --------------- | -------------------- |
| `effect`        | `^4.0.0`             |
| `hono`          | `^4.0.0 \|\| ^5.0.0` |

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

The builder builds the layer again for each request. The layer can use `HttpServerRequest`. When the layer fails, the error goes to Hono's `app.onError`.

To use the types of your Hono environment without services, give the environment as a type argument:

```ts
const handler = makeHonoEffectHandler<AppEnv>({ layer: () => Layer.empty });
```

### Failures

By default, the route builders use `respondWithRespondable` for failures:

- A failure that is an `HttpServerResponse` is the response.
- A failure that implements `HttpServerRespondable` is the response that it renders.
- Other failures and defects go to Hono's `app.onError` as the original error.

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

## API

| Export                           | Description                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------- |
| `honoEffectHandler(path, fn)`    | Makes a route that provides only `HttpServerRequest` and uses `respondWithRespondable`.     |
| `makeHonoEffectHandler(options)` | Makes a route builder with your `layer` and `onError`.                                      |
| `respondWithRespondable(error)`  | Renders `HttpServerResponse` and `HttpServerRespondable` failures. Fails with other errors. |
| `HonoEffectHandlerOptions`       | The options of `makeHonoEffectHandler`.                                                     |
| `HonoEffectHandler`              | The type of a route builder.                                                                |
| `HonoEffectRoute`                | The `[path, handler]` tuple that a route builder returns.                                   |
| `HonoEffectErrorHandler`         | The type of `onError`.                                                                      |

## Development

```sh
pnpm install
pnpm checks
```

## License

MIT
