export interface Team {
  readonly id: string;
  readonly name: string;
}

/**
 * The data access code of the app before the migration. It uses promises, and the migration does not change it.
 */
export interface TeamStore {
  readonly list: () => Promise<ReadonlyArray<Team>>;
  readonly get: (id: string) => Promise<Team | undefined>;
  readonly create: (name: string) => Promise<Team>;
  readonly remove: (id: string) => Promise<boolean>;
}

export const makeInMemoryTeamStore = (seed: ReadonlyArray<Team> = []): TeamStore => {
  const teams = new Map(seed.map((team) => [team.id, team]));
  let nextId = teams.size + 1;
  return {
    list: async () => [...teams.values()],
    get: async (id) => teams.get(id),
    create: async (name) => {
      const team = { id: String(nextId++), name };
      teams.set(team.id, team);
      return team;
    },
    remove: async (id) => teams.delete(id),
  };
};
