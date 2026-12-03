import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

const warning = jest.fn();
jest.unstable_mockModule("@actions/core", () => ({
  debug: jest.fn(),
  setSecret: jest.fn(),
  warning,
}));
const { netrcAuthorization } = await import("../../src/utils/netrc");

let file: string;

beforeEach(async () => {
  file = join(await mkdtemp(join(tmpdir(), "setup-uv-netrc-")), ".netrc");
});

afterEach(async () => {
  await rm(dirname(file), { force: true, recursive: true });
});

it("reads quoted credentials and multiline entries", async () => {
  await writeFile(
    file,
    '# Credentials\r\nmachine mirror.example\r\n password "a #b\\"c"\r\n login build # inline\r\nmachine other.example login other password secret\r\n',
  );
  await expect(
    netrcAuthorization("https://mirror.example:8443/uv", file),
  ).resolves.toBe(`Basic ${Buffer.from('build:a #b"c').toString("base64")}`);
});

it("prefers a matching machine to default and ignores FTP macros", async () => {
  await writeFile(
    file,
    "machine mirror.example login build password token#123\nmacdef deploy\nmachine mirror.example login wrong password wrong\n\nmachine incomplete.example login incomplete\ndefault login fallback password fallback-token\n",
  );

  await expect(
    netrcAuthorization("https://mirror.example/uv", file),
  ).resolves.toBe(`Basic ${Buffer.from("build:token#123").toString("base64")}`);
  await expect(
    netrcAuthorization("https://mirror.example.test/uv", file),
  ).resolves.toBe(
    `Basic ${Buffer.from("fallback:fallback-token").toString("base64")}`,
  );
  await expect(
    netrcAuthorization("https://incomplete.example/uv", file),
  ).resolves.toBeUndefined();
});

it("warns and does not use .netrc for HTTP", async () => {
  await writeFile(file, "default login build password token");
  await expect(
    netrcAuthorization("http://mirror.example/uv", file),
  ).resolves.toBeUndefined();
  expect(warning).toHaveBeenCalledWith(
    expect.stringContaining("only HTTPS is allowed"),
  );
});

it("leaves the request unauthenticated when the file is missing", async () => {
  await expect(
    netrcAuthorization("https://mirror.example/uv", file),
  ).resolves.toBeUndefined();
});
