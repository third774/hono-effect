import { Context as EffectContext, Data, Effect, Layer } from 'effect';
import { HttpServerRequest, HttpServerRespondable, HttpServerResponse } from 'effect/http';
import { Hono, type Context } from 'hono';
import { describe, expect, it } from 'vitest';
import { honoEffectHandler, makeHonoEffectHandler } from '../src/index.ts';

type AppEnv = {
  Bindings: { readonly GREETING: string };
  Variables: { readonly requestId: string };
};

const env: AppEnv['Bindings'] = { GREETING: 'Hello' };

class Greeter extends EffectContext.Service<Greeter, { readonly greet: (name: string) => string }>()('test/Greeter') {}

class RequestId extends EffectContext.Service<RequestId, string>()('test/RequestId') {}

class Teapot extends Data.TaggedError('Teapot')<{ readonly message: string }> implements HttpServerRespondable.Respondable {
  [HttpServerRespondable.symbol]() {
    return Effect.succeed(HttpServerResponse.text(this.message, { status: 418 }));
  }
}

class NotFound extends Data.TaggedError('NotFound')<{ readonly resource: string }> {}

class Unexpected extends Data.TaggedError('Unexpected')<{ readonly reason: string }> {}

const makeApp = () => {
  const app = new Hono<AppEnv>();
  app.use(async (c, next) => {
    c.set('requestId', c.req.header('x-request-id') ?? 'none');
    await next();
  });
  app.onError((error, c) => c.text(`onError: ${error instanceof Unexpected ? error.reason : error.message}`, 500));
  return app;
};

describe('honoEffectHandler', () => {
  it('sends the HttpServerResponse of the handler, with the path parameters of the route', async () => {
    const app = makeApp();
    app.get(...honoEffectHandler('/teams/:team', (c) => HttpServerResponse.json({ team: c.req.param('team') })));

    const response = await app.request('/teams/registry', {}, env);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({ team: 'registry' });
  });

  it('provides the request as HttpServerRequest', async () => {
    const app = makeApp();
    app.post(
      ...honoEffectHandler('/echo', () =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const body = yield* request.text;
          return HttpServerResponse.text(`${request.method} ${body}`);
        }),
      ),
    );

    const response = await app.request('/echo', { method: 'POST', body: 'ping' }, env);

    expect(await response.text()).toBe('POST ping');
  });

  it('sends the response of a failure that implements HttpServerRespondable', async () => {
    const app = makeApp();
    app.get(...honoEffectHandler('/tea', () => new Teapot({ message: 'I am a teapot' })));

    const response = await app.request('/tea', {}, env);

    expect(response.status).toBe(418);
    expect(await response.text()).toBe('I am a teapot');
  });

  it('sends a failure that is an HttpServerResponse', async () => {
    const app = makeApp();
    app.get(...honoEffectHandler('/gone', () => Effect.fail(HttpServerResponse.text('Gone', { status: 410 }))));

    const response = await app.request('/gone', {}, env);

    expect(response.status).toBe(410);
    expect(await response.text()).toBe('Gone');
  });

  it("gives other failures to Hono's onError", async () => {
    const app = makeApp();
    app.get(...honoEffectHandler('/broken', () => new Unexpected({ reason: 'store is down' })));

    const response = await app.request('/broken', {}, env);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('onError: store is down');
  });

  it("gives defects to Hono's onError", async () => {
    const app = makeApp();
    app.get(...honoEffectHandler('/defect', () => Effect.die(new Error('bug'))));

    const response = await app.request('/defect', {}, env);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('onError: bug');
  });
});

describe('makeHonoEffectHandler', () => {
  it('provides the services of the layer, built from the Hono context for each request', async () => {
    let builds = 0;
    const handler = makeHonoEffectHandler({
      layer: (c: Context<AppEnv>) =>
        Layer.mergeAll(
          Layer.effect(
            Greeter,
            Effect.sync(() => {
              builds += 1;
              return Greeter.of({ greet: (name) => `${c.env.GREETING}, ${name}` });
            }),
          ),
          Layer.succeed(RequestId, c.get('requestId')),
        ),
    });
    const app = makeApp();
    app.get(
      ...handler('/greet/:name', (c) =>
        Effect.gen(function* () {
          const greeter = yield* Greeter;
          const requestId = yield* RequestId;
          return HttpServerResponse.text(`${greeter.greet(c.req.param('name'))} (${requestId})`);
        }),
      ),
    );

    const first = await app.request('/greet/Ada', { headers: { 'x-request-id': 'req-1' } }, env);
    const second = await app.request('/greet/Grace', { headers: { 'x-request-id': 'req-2' } }, env);

    expect(await first.text()).toBe('Hello, Ada (req-1)');
    expect(await second.text()).toBe('Hello, Grace (req-2)');
    expect(builds).toBe(2);
  });

  it('lets the layer use the request', async () => {
    const handler = makeHonoEffectHandler({
      layer: () =>
        Layer.effect(
          RequestId,
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            return request.headers['x-request-id'] ?? 'none';
          }),
        ),
    });
    const app = makeApp();
    app.get(...handler('/id', () => RequestId.use((id) => Effect.succeed(HttpServerResponse.text(id)))));

    const response = await app.request('/id', { headers: { 'x-request-id': 'req-3' } }, env);

    expect(await response.text()).toBe('req-3');
  });

  it('sends failures to onError, which can use the services of the layer', async () => {
    const handler = makeHonoEffectHandler({
      layer: (c: Context<AppEnv>) => Layer.succeed(RequestId, c.get('requestId')),
      onError: (error: NotFound) =>
        RequestId.use((requestId) => Effect.succeed(HttpServerResponse.text(`No ${error.resource} (${requestId})`, { status: 404 }))),
    });
    const app = makeApp();
    app.get(...handler('/teams/:team', (c) => new NotFound({ resource: c.req.param('team') })));

    const response = await app.request('/teams/missing', { headers: { 'x-request-id': 'req-4' } }, env);

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('No missing (req-4)');
  });

  it("gives failures of onError to Hono's onError", async () => {
    const handler = makeHonoEffectHandler({
      layer: () => Layer.empty,
      onError: (error: NotFound) => Effect.fail(new Unexpected({ reason: `cannot render ${error.resource}` })),
    });
    const app = makeApp();
    app.get(...handler('/teams/:team', (c) => new NotFound({ resource: c.req.param('team') })));

    const response = await app.request('/teams/missing', {}, env);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('onError: cannot render missing');
  });

  it("gives failures of the layer to Hono's onError", async () => {
    const handler = makeHonoEffectHandler({
      layer: () => Layer.effect(Greeter, Effect.fail(new Unexpected({ reason: 'no greeter' }))),
    });
    const app = makeApp();
    app.get(...handler('/greet', () => Greeter.use((greeter) => Effect.succeed(HttpServerResponse.text(greeter.greet('Ada'))))));

    const response = await app.request('/greet', {}, env);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('onError: no greeter');
  });
});
