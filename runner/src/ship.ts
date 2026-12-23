// The one change on its way to production: from just before "go" until the end is reported.

export type Ship = { taskId: string; runId: string; attempt: number; url: string; number: number; n: number; branch: string; commit: string; byPerson?: boolean };
export type Ships = {
  /** Any change on its way, of any task: gate rule 7. */
  any(): Ship | null;
  /** Written and synced to disk before "go" is asked. Throws if there is one already. */
  begin(ship: Ship): Promise<void>;
  /** "No", or a merge that certainly didn't happen: the file goes. */
  drop(ship: Ship): Promise<void>;
  /** The merge was asked for, whatever GitHub answered: the loop owns it from here. */
  handOver(ship: Ship): void;
};
