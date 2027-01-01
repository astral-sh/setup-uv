import { expect, it } from "@jest/globals";
import { createAuthProviders } from "../../src/download/auth";

const manifestUrl = "https://example.com/uv.ndjson";
const githubUrl = "https://github.com/uv.tar.gz";

it("restricts custom authorization to the manifest origin", () => {
  const { archive } = createAuthProviders(manifestUrl, {
    authorization: "Bearer private",
    githubToken: "token",
  });

  expect(archive("https://example.com/uv.tar.gz")).toBe("Bearer private");
  expect(archive("https://example.com:8443/uv.tar.gz")).toBeUndefined();
  expect(archive("https://other.example.com/uv.tar.gz")).toBeUndefined();
  expect(archive(githubUrl)).toBe("token");
});

it("prefers custom authorization when GitHub also hosts the manifest", () => {
  const { archive } = createAuthProviders("https://github.com/uv.ndjson", {
    authorization: "Bearer private",
    githubToken: "token",
  });

  expect(archive(githubUrl)).toBe("Bearer private");
});

it("restricts the GitHub token to the HTTPS GitHub origin", () => {
  const { archive } = createAuthProviders("", { githubToken: "token" });

  expect(archive(githubUrl)).toBe("token");
  expect(archive("https://github.com.evil.test/uv.tar.gz")).toBeUndefined();
  expect(archive("https://github.com:8443/uv.tar.gz")).toBeUndefined();
  expect(archive("http://github.com/uv.tar.gz")).toBeUndefined();
});
