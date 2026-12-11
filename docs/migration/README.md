# Migrate a Hono app to Effect

With `hono-effect`, you migrate a Hono app to Effect one route at a time. Migrated routes and legacy routes are in the same `Hono` app, and they use the same middleware and the same `app.onError`. At the end, you replace Hono with a server from Effect.

Effect has two targets for HTTP servers:

- **`HttpRouter`** (`effect/http`): you register a method, a path, and a handler. The handler returns a response. This is the closest match to Hono.
- **`HttpApi`** (`effect/http-api`): you declare each endpoint with schemas first. Effect decodes the request, encodes the response, and makes an OpenAPI document. `HttpApi` runs on top of `HttpRouter`.

This guide tells you how to migrate to each target. The code comes from the example app in [`examples/migration`](../../examples/migration). Its tests run the migrated handlers in Hono and also in the end state of each target, and they compare the responses.

## Contents

- [Choose a target](#choose-a-target)
- [Steps for both targets](#steps-for-both-targets)
- [Target A: `HttpRouter`](#target-a-httprouter)
- [Target B: `HttpApi`](#target-b-httpapi)
- [After the last route](#after-the-last-route)

## Choose a target

Choose the target before you migrate many routes. The handlers that you write are different for each target.

|                            | `HttpRouter`                                                                   | `HttpApi`                                                                     |
| -------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| A handler                  | An Effect that returns an `HttpServerResponse`                                 | A function that gets decoded values and returns the value of a success schema |
| Path, query, and body      | The handler decodes them, for example with `schemaPathParams`                  | The endpoint schemas decode them before the handler runs                      |
| Errors                     | Any error. Errors that implement `HttpServerRespondable` render their response | Only the schema errors of the endpoint. Other errors must become defects      |
| Work for each route        | Less: the handler is close to the legacy handler                               | More: you also write the endpoint schemas                                     |
| OpenAPI and a typed client | No                                                                             | Yes, for the routes that you migrated                                         |
| What changes at the end    | The registration of the routes                                                 | The registration of the routes                                                |

Choose `HttpRouter` if you want the smallest change to each route. Choose `HttpApi` if you want schemas for the requests and responses, an OpenAPI document, or a typed client.

Effect marks the APIs of both targets as unstable, so they can change in a minor version of Effect. This includes `HttpApiBuilder.endpoint`, which `honoEffectEndpoint` uses.

## Steps for both targets

### 1. Run Effect for one route

Start with a route that does not use services. Replace the handler, and keep the route in the same place in the app. `honoEffectHandler` returns a `[path, handler]` tuple:

```ts
// Before
app.get('/health', (c) => c.json({ status: 'ok' }));

// After
export const health = honoEffectHandler('/health', () => HttpServerResponse.json({ status: 'ok' }));

app.get(...health);
```

### 2. Give the existing dependencies to Effect as services

Do not change the legacy middleware. In the example, it puts the store in `c.var.teams`. Write an Effect service for the store, and a layer that wraps the legacy store ([`services.ts`](../../examples/migration/src/effect/services.ts)):

```ts
export class Teams extends Context.Service<
  Teams,
  {
    readonly get: (id: string) => Effect.Effect<Team, TeamNotFound | TeamStoreError>;
    readonly create: (name: string) => Effect.Effect<Team, TeamStoreError>;
    readonly remove: (id: string) => Effect.Effect<void, TeamNotFound | TeamStoreError>;
  }
>()('example/Teams') {}

export const teamsFromStore = (store: TeamStore) => Layer.succeed(Teams, Teams.of({/* calls to the legacy store */}));
```

Then make one route builder for the app. It builds the layer from the Hono context for each request ([`handler.ts`](../../examples/migration/src/effect/handler.ts)):

```ts
export const effectHandler = makeHonoEffectHandler({
  layer: (c: Context<AppEnv>) => teamsFromStore(c.var.teams),
});
```

The handlers of both targets use this route builder.

### 3. Do not use the Hono context in handlers

A handler that uses `c` must change when Hono goes away. Get each value from Effect:

| Legacy code           | Effect code                                                                        |
| --------------------- | ---------------------------------------------------------------------------------- |
| `c.req.param('id')`   | `HttpRouter.schemaPathParams(schema)`, or `params` in an `HttpApi` handler         |
| `c.req.query('page')` | `HttpServerRequest.schemaSearchParams(schema)`, or `query` in an `HttpApi` handler |
| `await c.req.json()`  | `HttpServerRequest.schemaBodyJson(schema)`, or `payload` in an `HttpApi` handler   |
| `c.var.teams`         | A service, from the layer of the route builder                                     |
| `c.json(value, 201)`  | `HttpServerResponse.json(value, { status: 201 })`, or the success schema           |

### 4. Keep the legacy middleware in front of migrated routes

Hono middleware, such as the `requireAdmin` check, can stay in front of a migrated handler. Take the handler out of the tuple:

```ts
const [createTeamPath, createTeamRoute] = createTeam;
app.post(createTeamPath, requireAdmin, createTeamRoute);
```

Move the middleware to Effect at the end, or before. The sections for each target tell you how.

### 5. Keep one error handler

A failure that does not render a response goes to Hono's `app.onError`, as an error that a legacy handler throws does. In the example, a failure of the store (`TeamStoreError`) gives the same 500 response with the request ID on legacy and migrated routes.

## Target A: `HttpRouter`

### Migrate a route

Write the handler as an Effect that returns an `HttpServerResponse`. Read the path parameters with `HttpRouter`, so that the Effect does not need the Hono context. Errors that implement `HttpServerRespondable` render their response, with the same JSON shape as the legacy handlers ([`routes.ts`](../../examples/migration/src/effect/routes.ts), [`errors.ts`](../../examples/migration/src/effect/errors.ts)):

```ts
// Before
app.get('/teams/:id', async (c) => {
  const id = c.req.param('id');
  const team = await c.var.teams.get(id);
  if (team === undefined) {
    return c.json({ error: `No team with id ${id}` }, 404);
  }
  return c.json(team);
});

// After
const TeamPath = Schema.Struct({ id: Schema.String });

export const getTeamHandler = Effect.gen(function* () {
  const { id } = yield* HttpRouter.schemaPathParams(TeamPath);
  const teams = yield* Teams;
  const team = yield* teams.get(id);
  return yield* HttpServerResponse.json(team);
});

export const getTeam = effectHandler('/teams/:id', () => getTeamHandler);

app.get(...getTeam);
```

Keep the handler Effect (`getTeamHandler`) in its own constant. At the end, you register this Effect with the router.

To decode a body, use `HttpServerRequest.schemaBodyJson`. Change its `SchemaError` to an error that renders the legacy 400 response:

```ts
export const createTeamHandler = Effect.gen(function* () {
  const { name } = yield* HttpServerRequest.schemaBodyJson(NewTeam).pipe(
    Effect.catchTag('SchemaError', (error) => Effect.fail(new InvalidTeam({ message: error.message }))),
  );
  const teams = yield* Teams;
  const team = yield* teams.create(name);
  return yield* HttpServerResponse.json(team, { status: 201 });
});
```

### Move to `HttpRouter`

The router of `effect/http` provides the same request, path parameters, and query parameters that `hono-effect` provides. It also renders `HttpServerRespondable` errors in the same way. Thus, the handler Effects do not change. Only the registration changes:

```ts
// Before
app.get(...getTeam);
app.post(createTeamPath, requireAdmin, createTeamRoute);

// After
const routes = Layer.mergeAll(HttpRouter.add('GET', '/teams/:id', getTeamHandler), HttpRouter.add('POST', '/teams', createTeamHandler));

HttpRouter.toWebHandler(routes.pipe(HttpRouter.provideRequest(teamsLayer)));
```

The test `after the move to HttpRouter` in [`app.spec.ts`](../../examples/migration/test/app.spec.ts) runs this end state. It gets the same responses as Hono for a team that exists, a team that does not exist, a new team, and a body that does not match the schema.

Code around the handlers changes:

- **Services:** The route builder built the layer from the Hono context. Give the layers to the router, with `HttpRouter.provideRequest` or an app-level layer. Services that came from Hono middleware variables, such as a request ID or the user that auth found, need Effect middleware.
- **Middleware:** Hono middleware, such as `requireAdmin`, must become `HttpRouter` middleware.
- **Errors:** `app.onError` does not run any more. Failures that do not render a response get the default 500 response of the router. Add error handling in Effect if you need a different response.
- **Paths:** Hono-only path syntax, for example `/:id{[0-9]+}`, must change to the syntax of the router.

## Target B: `HttpApi`

### Declare the endpoint

Make one `HttpApi` definition for the app. Add an endpoint to it when you migrate its route ([`api.ts`](../../examples/migration/src/effect/api.ts)):

```ts
export const Api = HttpApi.make('teams-api').add(
  HttpApiGroup.make('teams').add(
    HttpApiEndpoint.delete('deleteTeam', '/teams/:id', {
      params: { id: Schema.String },
      error: TeamNotFound,
    }),
  ),
);
```

Use only plain path segments and `:name` or `:name?` parameters in the path. Hono reads other syntax in a different way, so `honoEffectEndpoint` throws for it.

### Make errors into schema classes

An endpoint can declare only schema errors. Add the `httpApiStatus` annotation for the status code. The fields of the class are the JSON body of the response.

To keep the legacy JSON shape, use `Schema.Error`. If you use `Schema.TaggedError`, the body also gets a `_tag` field, and clients can see this change. In the example, `TeamNotFound` also implements `HttpServerRespondable`, so that routes that are not `HttpApi` endpoints can use it too:

```ts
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
```

### Migrate a route

Write an `HttpApi` handler with `HttpApiBuilder.handler`. It gets the decoded `params`, `query`, and `payload`, and it returns the value of the success schema. Give it to `honoEffectEndpoint` with the route builder. `honoEffectEndpoint` returns a `[method, path, handler]` tuple, with the method and the path from the endpoint:

```ts
// Before
app.delete('/teams/:id', requireAdmin, async (c) => {
  const id = c.req.param('id');
  if (!(await c.var.teams.remove(id))) {
    return c.json({ error: `No team with id ${id}` }, 404);
  }
  return c.body(null, 204);
});

// After
export const deleteTeamHandler = HttpApiBuilder.handler(Api, 'teams', 'deleteTeam', ({ params }) =>
  Effect.gen(function* () {
    const teams = yield* Teams;
    yield* teams.remove(params.id).pipe(Effect.catchTag('TeamStoreError', Effect.die));
  }),
);

export const deleteTeam = honoEffectEndpoint(effectHandler, Api, 'teams', 'deleteTeam', deleteTeamHandler);

const [deleteTeamMethod, deleteTeamPath, deleteTeamRoute] = deleteTeam;
app.on(deleteTeamMethod, deleteTeamPath, requireAdmin, deleteTeamRoute);
```

If the route has no middleware in front, spread the tuple: `app.on(...deleteTeam)`.

What to know about `HttpApi` handlers in Hono:

- **Errors that are not in the schema must become defects.** `TeamStoreError` is not in the schema, so the handler changes it to a defect with `Effect.die`. Hono's `app.onError` gets the defect.
- **The schemas give the status codes.** A request that does not match the schemas gets an empty 400 response. The success status comes from the success schema. In the example, the endpoint has no success schema, so the status is 204.
- **The route builder provides the services.** It must provide the services of the handler and of the `HttpApiMiddleware` of the endpoint. If a service is missing, TypeScript gives an error. The route builder builds the endpoint for each request, so these services can come from the Hono context.

### Move auth to `HttpApiMiddleware` at any time

`honoEffectEndpoint` applies the `HttpApiMiddleware` of the endpoint, also in Hono. Thus, you can replace a Hono middleware, such as `requireAdmin`, with an `HttpApiMiddleware` or `HttpApiSecurity` before the move. Add the middleware to the endpoint or to its group, and provide its layer with the route builder. The tests of the library ([`test/index.spec.ts`](../../test/index.spec.ts)) show this with an `Authenticate` middleware.

### Use the API definition during the migration

The `HttpApi` definition is a normal value. While the app is still on Hono, you can use it for the routes that you migrated, for example with `OpenApi.fromApi(Api)` for an OpenAPI document, or with `HttpApiClient` for a typed client.

### Move to `HttpApi`

When all routes are in the `HttpApi` definition, put the same handlers into `HttpApi` groups. `HttpApiBuilder.group` needs a handler for each endpoint of the group:

```ts
// Before
app.on(deleteTeamMethod, deleteTeamPath, requireAdmin, deleteTeamRoute);

// After
const TeamsGroup = HttpApiBuilder.group(Api, 'teams', (handlers) => handlers.handle('deleteTeam', deleteTeamHandler));

HttpApiBuilder.layer(Api).pipe(Layer.provide(TeamsGroup), HttpRouter.provideRequest(teamsLayer), Layer.provide(HttpServer.layerServices));
```

The test `after the move to HttpApiBuilder.layer` in [`app.spec.ts`](../../examples/migration/test/app.spec.ts) runs this end state. It gets the same responses as Hono for a team that exists and a team that does not exist.

Code around the handlers changes:

- **Services:** Give the layers to the router, as for `HttpRouter`.
- **Middleware:** Hono middleware must become `HttpApiMiddleware`, if you did not do this before.
- **Errors:** `app.onError` does not run any more. Defects get the default 500 response of the router.

## After the last route

For both targets:

- When no legacy handler uses `c.var.teams`, replace `teamsFromStore` with a layer that does not use the legacy store, and remove the `provideTeamStore` middleware.
- Replace the services that the route builder built from Hono middleware variables with Effect middleware or layers.
- Remove the `Hono` app, the route builder, and `hono-effect`.
