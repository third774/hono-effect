import { Context as EffectContext, Data, Effect, Layer, Schema } from 'effect';
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerRespondable, HttpServerResponse } from 'effect/http';
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from 'effect/http-api';
import { Hono, type Context } from 'hono';
import { describe, expect, it } from 'vitest';
import { honoEffectEndpoint, honoEffectHandler, makeHonoEffectHandler } from '../src/index.ts';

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

  it('sends the response of a defect that implements HttpServerRespondable, as the router of effect/http does', async () => {
    const app = makeApp();
    app.get(...honoEffectHandler('/teapot', () => Effect.die(new Teapot({ message: 'short and stout' }))));

    const response = await app.request('/teapot', {}, env);

    expect(response.status).toBe(418);
    expect(await response.text()).toBe('short and stout');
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

describe('route context and query parameters', () => {
  const routeInfo = Effect.gen(function* () {
    const { route } = yield* HttpRouter.RouteContext;
    return HttpServerResponse.jsonUnsafe({ method: route.method, path: route.path, params: yield* HttpRouter.params });
  });

  it('provides the path parameters for HttpRouter.params and HttpRouter.schemaPathParams', async () => {
    const app = makeApp();
    app.get(
      ...honoEffectHandler('/teams/:team/members/:member', () =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params;
          const { member } = yield* HttpRouter.schemaPathParams(Schema.Struct({ member: Schema.NumberFromString }));
          return HttpServerResponse.jsonUnsafe({ params, member });
        }),
      ),
    );

    const response = await app.request('/teams/registry%20team/members/42', {}, env);

    expect(await response.json()).toEqual({ params: { team: 'registry team', member: '42' }, member: 42 });
  });

  it('provides the query parameters for HttpServerRequest.schemaSearchParams', async () => {
    const app = makeApp();
    app.get(
      ...honoEffectHandler('/search', () =>
        Effect.gen(function* () {
          const query = yield* HttpServerRequest.schemaSearchParams(
            Schema.Struct({ q: Schema.String, tag: Schema.Union([Schema.String, Schema.Array(Schema.String)]) }),
          );
          return HttpServerResponse.jsonUnsafe(query);
        }),
      ),
    );

    const single = await app.request('/search?q=effect&tag=http', {}, env);
    const repeated = await app.request('/search?q=effect&tag=http&tag=hono', {}, env);

    expect(await single.json()).toEqual({ q: 'effect', tag: 'http' });
    expect(await repeated.json()).toEqual({ q: 'effect', tag: ['http', 'hono'] });
  });

  it('gives the method and the full path of the Hono route that matched, with the prefix of a mounted app', async () => {
    const api = new Hono<AppEnv>();
    api.get(...honoEffectHandler('/teams/:team', () => routeInfo));
    const app = makeApp();
    app.route('/api', api);

    const response = await app.request('/api/teams/registry', {}, env);

    expect(await response.json()).toEqual({ method: 'GET', path: '/api/teams/:team', params: { team: 'registry' } });
  });

  it('gives * as the method of a route for all methods', async () => {
    const app = makeApp();
    app.all(...honoEffectHandler('/any', () => routeInfo));

    const response = await app.request('/any', { method: 'PATCH' }, env);

    expect(await response.json()).toEqual({ method: '*', path: '/any', params: {} });
  });

  it('gives the route of the handler when middleware is in front of it', async () => {
    const [, handler] = honoEffectHandler('/teams/:team', () => routeInfo);
    const app = makeApp();
    app.get('/teams/:team', async (_, next) => next(), handler);

    const response = await app.request('/teams/registry', {}, env);

    expect(await response.json()).toEqual({ method: 'GET', path: '/teams/:team', params: { team: 'registry' } });
  });

  it('lets the layer use the path parameters', async () => {
    class Team extends EffectContext.Service<Team, string>()('test/Team') {}
    const handler = makeHonoEffectHandler({
      layer: () =>
        Layer.effect(
          Team,
          Effect.map(HttpRouter.params, (params) => params['team'] ?? 'none'),
        ),
    });
    const app = makeApp();
    app.get(...handler('/teams/:team', () => Team.use((team) => Effect.succeed(HttpServerResponse.text(team)))));

    const response = await app.request('/teams/registry', {}, env);

    expect(await response.text()).toBe('registry');
  });
});

describe('honoEffectEndpoint', () => {
  class MemberNotFound extends Schema.TaggedError<MemberNotFound>()('MemberNotFound', { member: Schema.Int }, { httpApiStatus: 404 }) {}

  class Unauthorized extends Schema.TaggedError<Unauthorized>()('Unauthorized', {}, { httpApiStatus: 401 }) {}

  class Caller extends EffectContext.Service<Caller, string>()('test/Caller') {}

  class Authenticate extends HttpApiMiddleware.Service<Authenticate, { provides: Caller }>()('test/Authenticate', {
    error: Unauthorized,
  }) {}

  class Members extends EffectContext.Service<
    Members,
    {
      readonly find: (member: number) => Effect.Effect<string, MemberNotFound>;
      readonly add: (name: string) => Effect.Effect<number>;
    }
  >()('test/Members') {}

  const Member = Schema.Struct({
    team: Schema.String,
    member: Schema.Int,
    name: Schema.String,
    greeting: Schema.String,
    caller: Schema.String,
  });

  const Api = HttpApi.make('test').add(
    HttpApiGroup.make('members')
      .add(
        HttpApiEndpoint.get('getMember', '/teams/:team/members/:member', {
          params: { team: Schema.String, member: Schema.FiniteFromString },
          query: { greeting: Schema.String },
          success: Member,
          error: MemberNotFound,
        }),
        HttpApiEndpoint.post('addMember', '/teams/:team/members', {
          params: { team: Schema.String },
          payload: Schema.Struct({ name: Schema.NonEmptyString }),
          success: Schema.Struct({ member: Schema.Int }).annotate({ httpApiStatus: 201 }),
        }),
      )
      .middleware(Authenticate),
  );

  const getMember = HttpApiBuilder.handler(Api, 'members', 'getMember', ({ params, query }) =>
    Effect.gen(function* () {
      const members = yield* Members;
      const name = yield* members.find(params.member);
      return { ...params, name, greeting: query.greeting, caller: yield* Caller };
    }),
  );

  const addMember = HttpApiBuilder.handler(Api, 'members', 'addMember', ({ payload }) =>
    Effect.gen(function* () {
      const members = yield* Members;
      return { member: yield* members.add(payload.name) };
    }),
  );

  const members = Members.of({
    find: (member) => (member === 1 ? Effect.succeed('Ada') : Effect.fail(new MemberNotFound({ member }))),
    add: () => Effect.succeed(2),
  });

  const authenticate = Layer.succeed(Authenticate, (httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const caller = request.headers['x-caller'];
      if (caller === undefined) {
        return yield* new Unauthorized({});
      }
      return yield* Effect.provideService(httpEffect, Caller, caller);
    }),
  );

  const makeHonoApp = () => {
    const handler = makeHonoEffectHandler({
      layer: () => Layer.merge(Layer.succeed(Members, members), authenticate),
    });
    const app = makeApp();
    app.on(...honoEffectEndpoint(handler, Api, 'members', 'getMember', getMember));
    app.on(...honoEffectEndpoint(handler, Api, 'members', 'addMember', addMember));
    return app;
  };

  const makeHttpApiHandler = () => {
    const group = HttpApiBuilder.group(Api, 'members', (handlers) =>
      handlers.handle('getMember', getMember).handle('addMember', addMember),
    );
    const { handler } = HttpRouter.toWebHandler(
      HttpApiBuilder.layer(Api).pipe(Layer.provide(group), Layer.provide(authenticate), Layer.provide(HttpServer.layerServices)),
      { disableLogger: true },
    );
    return (request: Request) => handler(request, EffectContext.make(Members, members));
  };

  const describeResponse = async (response: Response) => ({
    status: response.status,
    contentType: response.headers.get('content-type'),
    body: await response.text(),
  });

  const caller = { 'x-caller': 'grace' };
  const json = { ...caller, 'content-type': 'application/json' };

  it.each([
    ['a success', 200, '/teams/core/members/1?greeting=hi', { headers: caller }],
    ['a declared error', 404, '/teams/core/members/9?greeting=hi', { headers: caller }],
    ['path parameters that do not match the schema', 400, '/teams/core/members/one?greeting=hi', { headers: caller }],
    ['query parameters that do not match the schema', 400, '/teams/core/members/1', { headers: caller }],
    ['an error of the middleware', 401, '/teams/core/members/1?greeting=hi', {}],
    [
      'a success with a status from the schema',
      201,
      '/teams/core/members',
      { method: 'POST', headers: json, body: JSON.stringify({ name: 'Grace' }) },
    ],
    [
      'a payload that does not match the schema',
      400,
      '/teams/core/members',
      { method: 'POST', headers: json, body: JSON.stringify({ name: '' }) },
    ],
    [
      'a payload without a content type',
      415,
      '/teams/core/members',
      { method: 'POST', headers: caller, body: JSON.stringify({ name: 'Grace' }) },
    ],
  ])('sends the same response as HttpApiBuilder.layer for %s (%i)', async (_, status, path, init: RequestInit) => {
    const fromHono = await describeResponse(await makeHonoApp().request(path, init, env));
    const fromHttpApi = await describeResponse(await makeHttpApiHandler()(new Request(`http://localhost${path}`, init)));

    expect(fromHttpApi.status).toBe(status);
    expect(fromHono).toEqual(fromHttpApi);
  });

  it('throws for a path with syntax that Hono reads in another way', () => {
    const RegexApi = HttpApi.make('regex').add(
      HttpApiGroup.make('files').add(HttpApiEndpoint.get('getFile', '/files/:id(^\\d+$)', { params: { id: Schema.String } })),
    );

    expect(() => honoEffectEndpoint(honoEffectHandler, RegexApi, 'files', 'getFile', () => Effect.void)).toThrow(/uses syntax that Hono/);
  });
});
