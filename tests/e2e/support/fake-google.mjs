// E2E harness only: preloaded (node --import) into the production-build
// server that tests/e2e/support/app-server.mjs starts for the guards project. It is not
// part of the app or its image. It answers Google's token endpoint so the
// real OAuth callback can run without Google: the auth `code` is the
// base64url JSON of the ID-token claims to return. Every other request goes
// to the real fetch.
const realFetch = globalThis.fetch;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://oauth2.googleapis.com/token")) {
    const code = new URLSearchParams(String(init?.body ?? "")).get("code") ?? "";
    let claims;
    try {
      claims = JSON.parse(Buffer.from(code, "base64url").toString("utf8"));
    } catch {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const idToken = `${b64({ alg: "RS256", kid: "fake" })}.${b64({ iss: "https://accounts.google.com", ...claims })}.sig`;
    return Response.json({ access_token: "fake", token_type: "Bearer", expires_in: 3600, scope: "openid email profile", id_token: idToken });
  }
  return realFetch(input, init);
};
