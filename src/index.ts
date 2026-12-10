import { Effect, Layer } from 'effect';
import { HttpServerRequest, HttpServerRespondable, HttpServerResponse } from 'effect/http';
import type { Context, Env, Input } from 'hono';
import type { BlankInput } from 'hono/types';

/**
 * Turns a failure of a handler into the response to send.
 *
 * Fail to let Hono's `app.onError` handle the failure.
 */
export type HonoEffectErrorHandler<E extends Env, R, Err> = (
  error: Err,
  c: Context<E>,
) => Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, R | HttpServerRequest.HttpServerRequest>;

export interface HonoEffectHandlerOptions<E extends Env, R, Err> {
  /**
   * Builds the services for one request. The layer can use the request's `HttpServerRequest`.
   * When the layer fails, the error goes to Hono's `app.onError`.
   */
  readonly layer: (c: Context<E>) => Layer.Layer<R, unknown, HttpServerRequest.HttpServerRequest>;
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
  handler: (c: Context<E, P, I>) => Effect.Effect<HttpServerResponse.HttpServerResponse, Err, R | HttpServerRequest.HttpServerRequest>,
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

const toWebResponse = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.map(Effect.context<never>(), (context) => HttpServerResponse.toWeb(response, { context }));

/**
 * Makes a route builder whose handlers are Effect programs.
 *
 * For each request, the builder provides the services of `layer` and the request as `HttpServerRequest`,
 * sends failures to `onError`, and converts the `HttpServerResponse` to a web `Response`.
 */
export const makeHonoEffectHandler =
  <E extends Env = Env, R = never, Err = unknown>(options: HonoEffectHandlerOptions<E, R, Err>): HonoEffectHandler<E, R, Err> =>
  (path, handler) => {
    const onError: HonoEffectErrorHandler<E, R, Err> = options.onError ?? respondWithRespondable;
    return [
      path,
      (c) => {
        const requestLayer = Layer.succeed(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(c.req.raw));
        return Effect.runPromise(
          handler(c).pipe(
            Effect.catch((error) => onError(error, c)),
            Effect.flatMap(toWebResponse),
            Effect.provide(options.layer(c).pipe(Layer.provideMerge(requestLayer))),
          ),
        );
      },
    ];
  };

/**
 * A route builder that provides only the request as `HttpServerRequest`, and sends failures to {@link respondWithRespondable}.
 */
export const honoEffectHandler: HonoEffectHandler<Env, never, unknown> = makeHonoEffectHandler({ layer: () => Layer.empty });
