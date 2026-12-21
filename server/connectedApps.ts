// Settings → AI apps: disconnecting an AI app (server/oauth.ts).
// Account scope: a connection is the person's, across their workspaces.
import { z } from "zod";
import { disconnectApps } from "./oauth.ts";
import { defineMutation } from "./mutation.ts";
import { HttpError } from "./policy.ts";

/** Ends the caller's connection to one app: its tokens stop working with the next call. Emits nothing. */
const appDisconnect = defineMutation({
  name: "app.disconnect",
  scope: "account",
  schema: z.object({ clientId: z.string().min(1).max(2048) }).strict(),
  run: async ({ ctx, input, tx }) => {
    if (!(await disconnectApps(tx, ctx.userId, input.clientId))) throw new HttpError(404, "not_found");
  },
});

export const APP_MUTATIONS = [appDisconnect];
