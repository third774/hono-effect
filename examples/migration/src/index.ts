import { makeApp } from './app.ts';
import { makeInMemoryTeamStore } from './legacy/team-store.ts';

// The entry point, for example of a Cloudflare Worker. Set `ADMIN_TOKEN` in the bindings.
export default makeApp({
  teams: makeInMemoryTeamStore([
    { id: '1', name: 'Platform' },
    { id: '2', name: 'Registry' },
  ]),
});
