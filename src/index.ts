import { Effect, Layer } from 'effect';
import { HttpMethod, HttpRouter, HttpServer, HttpServerRequest, HttpServerRespondable, HttpServerResponse } from 'effect/http';
import { HttpApi, HttpApiBuilder, type HttpApiEndpoint, type HttpApiGroup } from 'effect/http-api';
import type { Context, Env, Input } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { BlankInput } from 'hono/types';

/**
 * The services that the route builders provide for each request, as the router of `effect/http` does:
 *
 * - `HttpServerRequest`: the request.
 * - `HttpRouter.RouteContext`: the path parameters and the matched route, for `HttpRouter.params` and `HttpRouter.schemaPathParams`.
 * - `HttpServerRequest.ParsedSearchParams`: the query parameters, for `HttpServerRequest.schemaSearchParams`.
 */
export type HonoEffectProvided = HttpServerRequest.HttpServerRequest | HttpRouter.RouteContext | HttpServerRequest.ParsedSearchParams;

/**
 * Turns a failure of a handler into the response to send.
 *
 * Fail to let Hono's `app.onError` handle the failure.
 */
export type HonoEffectErrorHandler<E extends Env, R, Err> = (
  error: Err,
  c: Context<E>,
) => Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, R | HonoEffectProvided>;

export interface HonoEffectHandlerOptions<E extends Env, R, Err> {
  /**
   * Builds the services for one request. The layer can use the services in {@link HonoEffectProvided}.
   * When the layer fails, the error goes to Hono's `app.onError`.
   */
  readonly layer: (c: Context<E>) => Layer.Layer<R, unknown, HonoEffectProvided>;
  /**
   * Turns the failures of every handler into responses. Defaults to {@link respondWithRespondable}.
   */
  readonly onError?: HonoEffectErrorHandler<E, R, Err>;
}

/**
 * A Hono route as a `[path, handler]` tuple. Spread it into a route method: `app.get(...route)`.
 */
export type HonoEffectRoute<E extends Env, P extends string, I extends Input> = readonly [
  path: P,
  handler: (c: Context<E, P, I>) => Promise<Response>,
];

/**
 * The route builder that {@link makeHonoEffectHandler} returns.
 */
export type HonoEffectHandler<E extends Env, R, Err> = <P extends string, I extends Input = BlankInput>(
  path: P,
  handler: (c: Context<E, P, I>) => Effect.Effect<HttpServerResponse.HttpServerResponse, Err, R | HonoEffectProvided>,
) => HonoEffectRoute<E, P, I>;

/**
 * Sends the response of a failure that is an `HttpServerResponse` or that implements `HttpServerRespondable`.
 * Fails with every other error, so that Hono's `app.onError` handles it.
 */
export const respondWithRespondable = (error: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse, unknown> =>
  HttpServerResponse.isHttpServerResponse(error)
    ? Effect.succeed(error)
    : HttpServerRespondable.isRespondable(error)
      ? HttpServerRespondable.toResponse(error)
      : Effect.fail(error);

// As the router of `effect/http` does, a defect that is a response or that can render a response becomes that response.
// Other defects go to Hono's `app.onError`.
const respondToDefect = (defect: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.isHttpServerResponse(defect)
    ? Effect.succeed(defect)
    : HttpServerRespondable.isRespondable(defect)
      ? HttpServerRespondable.toResponse(defect)
      : Effect.die(defect);

const toWebResponse = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.map(Effect.context<never>(), (context) => HttpServerResponse.toWeb(response, { context }));

// Hono's `ALL` and custom methods match any method, as `*` does in `effect/http`.
const toRouteMethod = (method: string | undefined): HttpMethod.HttpMethod | '*' => (HttpMethod.isHttpMethod(method) ? method : '*');

const isPathInput = (path: string): path is HttpRouter.PathInput => path === '*' || path.startsWith('/');

const toRoutePath = (path: string | undefined): HttpRouter.PathInput => (path !== undefined && isPathInput(path) ? path : '*');

/**
 * Provides the request, the path parameters, the query parameters, and the Hono route that matched,
 * as an `effect/http` route with the handler of the route builder.
 */
const providedLayer = <E extends Env, P extends string, I extends Input>(
  c: Context<E, P, I>,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, unknown>,
): Layer.Layer<HonoEffectProvided> => {
  const matched = matchedRoutes(c).at(c.req.routeIndex);
  return Layer.mergeAll(
    Layer.succeed(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(c.req.raw)),
    Layer.succeed(HttpServerRequest.ParsedSearchParams, HttpServerRequest.searchParamsFromURL(new URL(c.req.url))),
    Layer.succeed(HttpRouter.RouteContext, {
      params: c.req.param<string>(),
      route: HttpRouter.route(toRouteMethod(matched?.method), toRoutePath(matched?.path), handler),
    }),
  );
};

/**
 * Makes a route builder whose handlers are Effect programs.
 *
 * For each request, the builder provides the services of `layer` and the services in {@link HonoEffectProvided},
 * sends failures to `onError`, and converts the `HttpServerResponse` to a web `Response`.
 */
export const makeHonoEffectHandler =
  <E extends Env = Env, R = never, Err = unknown>(options: HonoEffectHandlerOptions<E, R, Err>): HonoEffectHandler<E, R, Err> =>
  (path, handler) => {
    const onError: HonoEffectErrorHandler<E, R, Err> = options.onError ?? respondWithRespondable;
    return [
      path,
      (c) => {
        const effect = handler(c);
        return Effect.runPromise(
          effect.pipe(
            Effect.catch((error) => onError(error, c)),
            Effect.catchDefect(respondToDefect),
            Effect.flatMap(toWebResponse),
            Effect.provide(options.layer(c).pipe(Layer.provideMerge(providedLayer(c, effect)))),
          ),
        );
      },
    ];
  };

/**
 * A route builder that provides only the services in {@link HonoEffectProvided}, and sends failures to {@link respondWithRespondable}.
 */
export const honoEffectHandler: HonoEffectHandler<Env, never, unknown> = makeHonoEffectHandler({ layer: () => Layer.empty });

type PlatformServices = Layer.Success<typeof HttpServer.layerServices>;

type EndpointEffect<
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
  GroupIdentifier extends HttpApiGroup.Identifier<Groups>,
  EndpointIdentifier extends HttpApiGroup.Endpoints<HttpApiGroup.WithIdentifier<Groups, GroupIdentifier>>['identifier'],
  R,
> = Effect.Success<ReturnType<typeof HttpApiBuilder.endpoint<ApiId, Groups, GroupIdentifier, EndpointIdentifier, R>>>;

/**
 * The services that a route builder must provide for an `HttpApi` endpoint: the services of the handler,
 * of the middleware of the endpoint, and of its schemas.
 */
export type HonoEffectEndpointServices<
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
  GroupIdentifier extends HttpApiGroup.Identifier<Groups>,
  EndpointIdentifier extends HttpApiGroup.Endpoints<HttpApiGroup.WithIdentifier<Groups, GroupIdentifier>>['identifier'],
  R,
> = Exclude<
  | Effect.Services<EndpointEffect<ApiId, Groups, GroupIdentifier, EndpointIdentifier, R>>
  | Effect.Services<ReturnType<typeof HttpApiBuilder.endpoint<ApiId, Groups, GroupIdentifier, EndpointIdentifier, R>>>,
  PlatformServices | HonoEffectProvided
>;

/**
 * The `[method, path, handler]` tuple that {@link honoEffectEndpoint} returns. Spread it into `app.on`.
 */
export type HonoEffectEndpointRoute<E extends Env> = readonly [
  method: string,
  path: string,
  handler: (c: Context<E, string, BlankInput>) => Promise<Response>,
];

// Hono and the router of `effect/http` use different syntax for regular expressions and wildcards.
// Paths with only plain segments and `:name` or `:name?` parameters mean the same in both.
const portablePathSegment = /^(?::\w+\??|[^:*(){}]*)$/;

const toHonoPath = (endpoint: { readonly identifier: string; readonly path: string }): string => {
  if (endpoint.path.split('/').every((segment) => portablePathSegment.test(segment))) {
    return endpoint.path;
  }
  throw new Error(
    `hono-effect: the path "${endpoint.path}" of the endpoint "${endpoint.identifier}" uses syntax that Hono does not read in the same way. Use plain segments and ":name" or ":name?" parameters.`,
  );
};

const findEndpoint = <ApiId extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<ApiId, Groups>,
  groupIdentifier: string,
  endpointIdentifier: string,
): HttpApiEndpoint.Top => {
  let found: HttpApiEndpoint.Top | undefined;
  HttpApi.reflect(api, {
    predicate: ({ group, endpoint }) => group.identifier === groupIdentifier && endpoint.identifier === endpointIdentifier,
    onGroup: () => {},
    onEndpoint: ({ endpoint }) => {
      found = endpoint;
    },
  });
  if (found === undefined) {
    throw new Error(`hono-effect: the API has no endpoint "${endpointIdentifier}" in the group "${groupIdentifier}".`);
  }
  return found;
};

/**
 * Makes a Hono route for an endpoint of an `HttpApi`, with a handler for `HttpApiBuilder.group`.
 *
 * The route gets its method and path from the endpoint. For each request, the route builder provides its services,
 * and `HttpApiBuilder.endpoint` decodes the request, runs the handler, and encodes the response or the declared error,
 * as `HttpApiBuilder.layer` does. When the app moves to `HttpApiBuilder.layer`, give the same handler to `handlers.handle`.
 *
 * The route builder must provide the services of the handler and of the middleware of the endpoint.
 * The route builder builds the endpoint for each request, so the services can come from the Hono context.
 *
 * @example
 * ```ts
 * const getTeam = HttpApiBuilder.handler(Api, 'teams', 'getTeam', ({ params }) => Teams.use((teams) => teams.get(params.id)));
 *
 * app.on(...honoEffectEndpoint(effectHandler, Api, 'teams', 'getTeam', getTeam));
 * ```
 */
export function honoEffectEndpoint<
  E extends Env,
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
  const GroupIdentifier extends HttpApiGroup.Identifier<Groups>,
  const EndpointIdentifier extends HttpApiGroup.Endpoints<HttpApiGroup.WithIdentifier<Groups, GroupIdentifier>>['identifier'],
  R,
>(
  builder: HonoEffectHandler<E, HonoEffectEndpointServices<ApiId, Groups, GroupIdentifier, EndpointIdentifier, R>, never>,
  api: HttpApi.HttpApi<ApiId, Groups>,
  groupIdentifier: GroupIdentifier,
  endpointIdentifier: EndpointIdentifier,
  handler: HttpApiEndpoint.HandlerWithIdentifier<
    HttpApiGroup.Endpoints<HttpApiGroup.WithIdentifier<Groups, GroupIdentifier>>,
    EndpointIdentifier,
    never,
    R
  >,
): HonoEffectEndpointRoute<E>;
// TypeScript cannot relate the services of a generic endpoint to `HonoEffectEndpointServices` inside this function.
// The signature above checks them where the function is called.
export function honoEffectEndpoint<
  E extends Env,
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
  const GroupIdentifier extends HttpApiGroup.Identifier<Groups>,
  const EndpointIdentifier extends HttpApiGroup.Endpoints<HttpApiGroup.WithIdentifier<Groups, GroupIdentifier>>['identifier'],
  R,
>(
  builder: HonoEffectHandler<E, unknown, never>,
  api: HttpApi.HttpApi<ApiId, Groups>,
  groupIdentifier: GroupIdentifier,
  endpointIdentifier: EndpointIdentifier,
  handler: HttpApiEndpoint.HandlerWithIdentifier<
    HttpApiGroup.Endpoints<HttpApiGroup.WithIdentifier<Groups, GroupIdentifier>>,
    EndpointIdentifier,
    never,
    R
  >,
): HonoEffectEndpointRoute<E> {
  const endpoint = findEndpoint(api, groupIdentifier, endpointIdentifier);
  const path = toHonoPath(endpoint);
  const [, route] = builder(path, () =>
    Effect.flatten(
      HttpApiBuilder.endpoint<ApiId, Groups, GroupIdentifier, EndpointIdentifier, R>(api, groupIdentifier, endpointIdentifier, handler),
    ).pipe(Effect.provide(HttpServer.layerServices)),
  );
  return [endpoint.method, path, route];
}
