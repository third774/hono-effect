# Example: migrate a Hono app to Effect

This example is a small Hono API for teams, in the middle of a migration to Effect. Some routes use `hono-effect`, and one route is still a plain Hono handler. All routes are in the same `Hono` app, and they use the same middleware and the same `app.onError`.

The example shows migrated routes for both targets of the migration: `HttpRouter` and `HttpApi`. The [migration guide](../../docs/migration/README.md) explains each step with the code of this example.

| Route               | State        | Target       | Shows                                                                          |
| ------------------- | ------------ | ------------ | ------------------------------------------------------------------------------ |
| `GET /health`       | Migrated     | Both         | `honoEffectHandler` for a route without services                               |
| `GET /teams/:id`    | Migrated     | `HttpRouter` | Services from the Hono context, path parameters from `HttpRouter`, a 404 error |
| `POST /teams`       | Migrated     | `HttpRouter` | A body decoded with a schema, legacy middleware in front                       |
| `DELETE /teams/:id` | Migrated     | `HttpApi`    | An `HttpApi` handler with `honoEffectEndpoint`, legacy middleware in front     |
| `GET /teams`        | Not migrated | —            | A legacy handler that uses `c.var.teams`                                       |

## Files

| File                                               | Contents                                                                      |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| [`src/app.ts`](src/app.ts)                         | The app: middleware, error handler, and all routes, legacy and migrated       |
| [`src/env.ts`](src/env.ts)                         | The Hono environment (`Bindings` and `Variables`)                             |
| [`src/legacy/`](src/legacy)                        | Code from before the migration: the promise-based store, middleware, handlers |
| [`src/effect/services.ts`](src/effect/services.ts) | The `Teams` service, and a layer that wraps the legacy store                  |
| [`src/effect/errors.ts`](src/effect/errors.ts)     | Errors that render their own responses                                        |
| [`src/effect/api.ts`](src/effect/api.ts)           | The `HttpApi` definition of the endpoints that are migrated to `HttpApi`      |
| [`src/effect/handler.ts`](src/effect/handler.ts)   | The route builder that builds the services from the Hono context              |
| [`src/effect/routes.ts`](src/effect/routes.ts)     | The migrated handlers                                                         |
| [`test/app.spec.ts`](test/app.spec.ts)             | Tests for the routes in Hono, and for the end state of each target            |

The tests `after the move to HttpRouter` and `after the move to HttpApiBuilder.layer` run the migrated handlers without Hono, as they run after the migration. They check that the responses are the same as in Hono.

## Run the tests

From the root of the repository:

```sh
pnpm install
pnpm build
pnpm test
```

The example imports `hono-effect` as a consumer does, from the built package in `dist`. Run `pnpm build` again after you change `src/index.ts` of the library.
