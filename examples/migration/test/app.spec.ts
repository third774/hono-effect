import { Layer } from 'effect';
import { HttpRouter, HttpServer } from 'effect/http';
import { HttpApiBuilder } from 'effect/http-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeApp } from '../src/app.ts';
import { Api } from '../src/effect/api.ts';
import { createTeamHandler, deleteTeamHandler, getTeamHandler } from '../src/effect/routes.ts';
import { teamsFromStore } from '../src/effect/services.ts';
import type { AppEnv } from '../src/env.ts';
import { makeInMemoryTeamStore, type TeamStore } from '../src/legacy/team-store.ts';

const env: AppEnv['Bindings'] = { ADMIN_TOKEN: 'secret' };

const admin = { authorization: 'Bearer secret' };

const makeTestApp = (teams: TeamStore = makeInMemoryTeamStore([{ id: '1', name: 'Platform' }])) => makeApp({ teams });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('migrated routes', () => {
  it('GET /health uses honoEffectHandler', async () => {
    const response = await makeTestApp().request('/health', {}, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('GET /teams/:id gets the team from the Teams service', async () => {
    const response = await makeTestApp().request('/teams/1', {}, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: '1', name: 'Platform' });
  });

  it('GET /teams/:id renders TeamNotFound as 404', async () => {
    const response = await makeTestApp().request('/teams/9', {}, env);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'No team with id 9' });
  });

  it('POST /teams decodes the body and creates the team', async () => {
    const app = makeTestApp();

    const created = await app.request('/teams', { method: 'POST', headers: admin, body: JSON.stringify({ name: 'Registry' }) }, env);
    const list = await app.request('/teams', {}, env);

    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ id: '2', name: 'Registry' });
    expect(await list.json()).toEqual([
      { id: '1', name: 'Platform' },
      { id: '2', name: 'Registry' },
    ]);
  });

  it('POST /teams renders a body that does not match the schema as 400', async () => {
    const response = await makeTestApp().request('/teams', { method: 'POST', headers: admin, body: JSON.stringify({ name: '' }) }, env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: expect.any(String) });
  });

  it('POST /teams is behind the legacy requireAdmin middleware', async () => {
    const response = await makeTestApp().request('/teams', { method: 'POST', body: JSON.stringify({ name: 'Registry' }) }, env);

    expect(response.status).toBe(401);
  });

  it('DELETE /teams/:id runs the HttpApi handler and sends the status of the schema', async () => {
    const app = makeTestApp();

    const deleted = await app.request('/teams/1', { method: 'DELETE', headers: admin }, env);
    const list = await app.request('/teams', {}, env);

    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
    expect(await list.json()).toEqual([]);
  });

  it('DELETE /teams/:id encodes TeamNotFound with the legacy error shape', async () => {
    const response = await makeTestApp().request('/teams/9', { method: 'DELETE', headers: admin }, env);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'No team with id 9' });
  });

  it('DELETE /teams/:id is behind the legacy requireAdmin middleware', async () => {
    const response = await makeTestApp().request('/teams/1', { method: 'DELETE' }, env);

    expect(response.status).toBe(401);
  });
});

describe('after the move to HttpRouter', () => {
  // The end state for the HttpRouter routes: the same handler Effects, registered with the router of effect/http.
  const makeHttpRouterHandler = (teams: TeamStore) => {
    const routes = Layer.mergeAll(HttpRouter.add('GET', '/teams/:id', getTeamHandler), HttpRouter.add('POST', '/teams', createTeamHandler));
    const { handler } = HttpRouter.toWebHandler(routes.pipe(HttpRouter.provideRequest(teamsFromStore(teams))), { disableLogger: true });
    return handler;
  };

  it.each([
    ['a team that exists', 'GET', '/teams/1', null],
    ['a team that does not exist', 'GET', '/teams/9', null],
    ['a new team', 'POST', '/teams', JSON.stringify({ name: 'Registry' })],
    ['a body that does not match the schema', 'POST', '/teams', JSON.stringify({ name: '' })],
  ])('sends the same response as in Hono for %s', async (_, method, path, body) => {
    const store = () => makeInMemoryTeamStore([{ id: '1', name: 'Platform' }]);
    const fromHono = await makeTestApp(store()).request(path, { method, headers: admin, body }, env);
    const fromHttpRouter = await makeHttpRouterHandler(store())(new Request(`http://localhost${path}`, { method, body }));

    expect(fromHono.status).toBe(fromHttpRouter.status);
    expect(await fromHono.text()).toBe(await fromHttpRouter.text());
  });
});

describe('after the move to HttpApiBuilder.layer', () => {
  // The end state for the HttpApi route: the same handler, in an HttpApi group instead of in Hono.
  const makeHttpApiHandler = (teams: TeamStore) => {
    const TeamsGroup = HttpApiBuilder.group(Api, 'teams', (handlers) => handlers.handle('deleteTeam', deleteTeamHandler));
    const { handler } = HttpRouter.toWebHandler(
      HttpApiBuilder.layer(Api).pipe(
        Layer.provide(TeamsGroup),
        HttpRouter.provideRequest(teamsFromStore(teams)),
        Layer.provide(HttpServer.layerServices),
      ),
      { disableLogger: true },
    );
    return handler;
  };

  it.each([
    ['a team that exists', '/teams/1'],
    ['a team that does not exist', '/teams/9'],
  ])('DELETE /teams/:id sends the same response as in Hono for %s', async (_, path) => {
    const store = () => makeInMemoryTeamStore([{ id: '1', name: 'Platform' }]);
    const fromHono = await makeTestApp(store()).request(path, { method: 'DELETE', headers: admin }, env);
    const fromHttpApi = await makeHttpApiHandler(store())(new Request(`http://localhost${path}`, { method: 'DELETE' }));

    expect(fromHono.status).toBe(fromHttpApi.status);
    expect(await fromHono.text()).toBe(await fromHttpApi.text());
  });
});

describe('legacy routes', () => {
  it('GET /teams lists the teams', async () => {
    const response = await makeTestApp().request('/teams', {}, env);

    expect(await response.json()).toEqual([{ id: '1', name: 'Platform' }]);
  });
});

describe('shared error handler', () => {
  const brokenStore: TeamStore = {
    list: () => Promise.reject(new Error('store is down')),
    get: () => Promise.reject(new Error('store is down')),
    create: () => Promise.reject(new Error('store is down')),
    remove: () => Promise.reject(new Error('store is down')),
  };

  it.each([
    ['a legacy route', 'GET', '/teams'],
    ['a migrated route', 'GET', '/teams/1'],
    ['an HttpApi route', 'DELETE', '/teams/1'],
  ])('handles a store failure in %s', async (_, method, path) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await makeTestApp(brokenStore).request(path, { method, headers: { ...admin, 'x-request-id': 'req-1' } }, env);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Internal Server Error', requestId: 'req-1' });
  });
});
