import { afterEach, beforeEach, expect, it } from "@jest/globals";
import { MockAgent } from "undici";
import { fetch, HttpsRequiredError } from "../../src/utils/fetch";

let dispatcher: MockAgent;

beforeEach(() => {
  dispatcher = new MockAgent();
  dispatcher.disableNetConnect();
});

afterEach(async () => {
  await dispatcher.close();
});

it("blocks the initial HTTP request only when HTTPS is required", async () => {
  const url = "http://example.com/file";
  dispatcher
    .get("http://example.com")
    .intercept({ path: "/file" })
    .reply(200, "ok");

  await expect(
    fetch(url, { dispatcher, httpsOnly: true }),
  ).rejects.toBeInstanceOf(HttpsRequiredError);
  const response = await fetch(url, { dispatcher });
  await expect(response.text()).resolves.toBe("ok");
  dispatcher.assertNoPendingInterceptors();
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
    fetch("https://example.com/start", { dispatcher, httpsOnly: true }),
  ).rejects.toBeInstanceOf(HttpsRequiredError);
  dispatcher.assertNoPendingInterceptors();
});

it("follows HTTPS redirects and lets Undici strip authorization on an origin change", async () => {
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

  const response = await fetch("https://example.com/start", {
    dispatcher,
    headers: { authorization },
    httpsOnly: true,
  });
  await expect(response.text()).resolves.toBe("ok");
  dispatcher.assertNoPendingInterceptors();
});
