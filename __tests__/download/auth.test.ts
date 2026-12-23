import { expect, it } from "@jest/globals";
import { createAuthProviders } from "../../src/download/auth";

const manifestUrl = "https://example.com/uv.ndjson";
const githubUrl = "https://github.com/uv.tar.gz";

it("does not reuse manifest credentials for archives", () => {
  const { archive } = createAuthProviders(manifestUrl, {
    manifest: "Bearer manifest",
  });

  expect(archive("https://example.com/uv.tar.gz")).toBeUndefined();
  expect(() => archive("http://example.com/uv.tar.gz")).toThrow(
    "must use HTTPS",
  );
});

it("restricts archive credentials to the manifest origin", () => {
  const { archive } = createAuthProviders(manifestUrl, {
    archive: "Bearer archive",
  });

  expect(archive("https://example.com/uv.tar.gz")).toBe("Bearer archive");
  expect(archive("https://example.com:8443/uv.tar.gz")).toBeUndefined();
  expect(archive("https://other.example.com/uv.tar.gz")).toBeUndefined();
});

it("prefers explicit archive credentials over the GitHub token", () => {
  const url = "https://github.com/uv.ndjson";
  const credentials = { githubToken: "token", manifest: "Bearer manifest" };
  const withArchive = createAuthProviders(url, {
    ...credentials,
    archive: "Bearer archive",
  });

  expect(createAuthProviders(url, credentials).archive(githubUrl)).toBe(
    "token",
  );
  expect(withArchive.archive(githubUrl)).toBe("Bearer archive");
});

it("restricts the GitHub token to the HTTPS GitHub origin", () => {
  const { archive } = createAuthProviders("", { githubToken: "token" });

  expect(archive(githubUrl)).toBe("token");
  expect(archive("https://github.com.evil.test/uv.tar.gz")).toBeUndefined();
  expect(archive("https://github.com:8443/uv.tar.gz")).toBeUndefined();
  expect(archive("http://github.com/uv.tar.gz")).toBeUndefined();
});
