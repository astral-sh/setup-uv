import { afterEach, beforeEach, expect, it } from "@jest/globals";
import { MockAgent } from "undici";
import { createAuthProviders } from "../../src/download/auth";
import { fetch, HttpsRequiredError } from "../../src/utils/fetch";

let dispatcher: MockAgent;

beforeEach(() => {
  dispatcher = new MockAgent();
  dispatcher.disableNetConnect();
});

afterEach(async () => {
  await dispatcher.close();
});

it("requires an HTTPS manifest even when only the archive needs credentials", async () => {
  const url = "http://example.com/file";
  const authProvider = createAuthProviders(url, {
    archive: "Bearer archive",
  }).manifest;
  await expect(fetch(url, { authProvider, dispatcher })).rejects.toBeInstanceOf(
    HttpsRequiredError,
  );
});

it("blocks an HTTP hop later in an HTTPS redirect chain before dispatch", async () => {
  const pool = dispatcher.get("https://example.com");
  pool
    .intercept({ path: "/start" })
    .reply(307, "", { headers: { location: "/next" } });
  pool
    .intercept({ path: "/next" })
    .reply(302, "", { headers: { location: "http://example.com/file" } });

  await expect(
    fetch("https://example.com/start", {
      authProvider: () => undefined,
      dispatcher,
    }),
  ).rejects.toBeInstanceOf(HttpsRequiredError);
  dispatcher.assertNoPendingInterceptors();
});

it("keeps manifest authorization only on same-origin HTTPS redirects", async () => {
  const authorization = "Basic dGVzdDp0ZXN0";
  const pool = dispatcher.get("https://example.com");
  pool
    .intercept({ headers: { authorization }, path: "/start" })
    .reply(302, "", { headers: { location: "/next" } });
  pool
    .intercept({ headers: { authorization }, path: "/next" })
    .reply(307, "", { headers: { location: "https://example.com:8443/file" } });
  dispatcher
    .get("https://example.com:8443")
    .intercept({
      headers: (headers) => headers.authorization === undefined,
      path: "/file",
    })
    .reply(200, "ok");

  const url = "https://example.com/start";
  const { manifest } = createAuthProviders(url, {
    archive: "Bearer archive",
    manifest: authorization,
  });
  const response = await fetch(url, { authProvider: manifest, dispatcher });
  await expect(response.text()).resolves.toBe("ok");
  dispatcher.assertNoPendingInterceptors();
});
