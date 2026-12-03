import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { ManifestSource } from "../../src/utils/inputs";

// biome-ignore lint/suspicious/noExplicitAny: Mock requires flexible typing in tests.
const mockFetch = jest.fn<any>();
const mockNetrcAuthorization =
  jest.fn<(url: string, file?: string) => Promise<string | undefined>>();
class HttpsRequiredError extends Error {}

jest.unstable_mockModule("@actions/core", () => ({
  debug: jest.fn(),
  info: jest.fn(),
  setSecret: jest.fn(),
}));

jest.unstable_mockModule("../../src/utils/fetch", () => ({
  fetch: mockFetch,
  HttpsRequiredError,
}));
jest.unstable_mockModule("../../src/utils/netrc", () => ({
  netrcAuthorization: mockNetrcAuthorization,
}));

const { ASTRAL_MANIFEST } = await import("../../src/utils/inputs");
const {
  MANIFEST_FETCH_ATTEMPTS,
  clearManifestCache,
  fetchManifest,
  getAllVersions,
  getArtifact,
  getFirstMatchingVersion,
  getFirstVersion,
  parseManifest,
} = await import("../../src/download/manifest");

const githubManifest: ManifestSource = {
  custom: false,
  newestFirst: true,
  url: "https://raw.githubusercontent.com/astral-sh/versions/main/v1/uv.ndjson",
};
const customManifest: ManifestSource = {
  custom: true,
  newestFirst: false,
  url: "https://example.com/custom.ndjson",
};

const sampleManifestResponse = `{"version":"0.9.26","artifacts":[{"platform":"aarch64-apple-darwin","variant":"default","url":"https://github.com/astral-sh/uv/releases/download/0.9.26/uv-aarch64-apple-darwin.tar.gz","archive_format":"tar.gz","sha256":"fcf0a9ea6599c6ae28a4c854ac6da76f2c889354d7c36ce136ef071f7ab9721f"},{"platform":"x86_64-pc-windows-msvc","variant":"default","url":"https://github.com/astral-sh/uv/releases/download/0.9.26/uv-x86_64-pc-windows-msvc.zip","archive_format":"zip","sha256":"eb02fd95d8e0eed462b4a67ecdd320d865b38c560bffcda9a0b87ec944bdf036"}]}
{"version":"0.9.25","artifacts":[{"platform":"aarch64-apple-darwin","variant":"default","url":"https://github.com/astral-sh/uv/releases/download/0.9.25/uv-aarch64-apple-darwin.tar.gz","archive_format":"tar.gz","sha256":"606b3c6949d971709f2526fa0d9f0fd23ccf60e09f117999b406b424af18a6a6"}]}`;

const multiVariantManifestResponse = `{"version":"0.9.26","artifacts":[{"platform":"aarch64-apple-darwin","variant":"python-managed","url":"https://github.com/astral-sh/uv/releases/download/0.9.26/uv-aarch64-apple-darwin-managed.tar.gz","archive_format":"tar.gz","sha256":"managed-checksum"},{"platform":"aarch64-apple-darwin","variant":"default","url":"https://github.com/astral-sh/uv/releases/download/0.9.26/uv-aarch64-apple-darwin.zip","archive_format":"zip","sha256":"default-checksum"}]}`;

function createMockResponse(
  ok: boolean,
  status: number,
  statusText: string,
  data: string,
) {
  return {
    body: null,
    ok,
    status,
    statusText,
    text: async () => data,
  };
}

function createStreamingMockResponse(
  chunks: string[],
  cancel: () => void | Promise<void> = () => {},
  close = false,
) {
  const encoder = new TextEncoder();
  return {
    body: new ReadableStream<Uint8Array>({
      cancel,
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        if (close) {
          controller.close();
        }
      },
    }),
    ok: true,
    status: 200,
    statusText: "OK",
    text: async () => chunks.join(""),
  };
}

describe("manifest", () => {
  beforeEach(() => {
    clearManifestCache();
    mockFetch.mockReset();
    mockNetrcAuthorization.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe("fetchManifest", () => {
    it.each([undefined, ".netrc"])(
      "requires HTTPS only when a .netrc file is selected (%s)",
      async (netrcFile) => {
        mockFetch.mockResolvedValue(
          createMockResponse(true, 200, "OK", sampleManifestResponse),
        );

        await expect(
          fetchManifest({ ...customManifest, netrcFile }),
        ).resolves.toHaveLength(2);
        expect(mockFetch).toHaveBeenCalledWith(customManifest.url, {
          headers: undefined,
          httpsOnly: netrcFile !== undefined,
        });
      },
    );

    it("reports an HTTPS policy rejection without retrying", async () => {
      mockFetch.mockRejectedValue(new HttpsRequiredError());
      await expect(
        fetchManifest({ ...customManifest, netrcFile: ".netrc" }),
      ).rejects.toThrow("Manifest URLs and redirects must use HTTPS");
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("passes the manifest's authorization to fetch", async () => {
      const authHeader = "Basic dGVzdDp0ZXN0";
      mockNetrcAuthorization.mockResolvedValue(authHeader);
      mockFetch.mockResolvedValue(
        createMockResponse(true, 200, "OK", sampleManifestResponse),
      );

      await expect(
        fetchManifest({ ...customManifest, netrcFile: ".netrc" }),
      ).resolves.toHaveLength(2);
      expect(mockFetch).toHaveBeenCalledWith(customManifest.url, {
        headers: { authorization: authHeader },
        httpsOnly: true,
      });
    });

    it("fetches and parses manifest data", async () => {
      mockFetch.mockResolvedValue(
        createMockResponse(true, 200, "OK", sampleManifestResponse),
      );

      const versions = await fetchManifest(ASTRAL_MANIFEST);

      expect(versions).toHaveLength(2);
      expect(versions[0]?.version).toBe("0.9.26");
      expect(versions[1]?.version).toBe("0.9.25");
      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        "https://releases.astral.sh/github/versions/main/v1/uv.ndjson",
      ]);
    });

    it("falls back to GitHub after mirror network retries are exhausted", async () => {
      jest.useFakeTimers();
      mockFetch
        .mockRejectedValueOnce(new Error("mirror unavailable"))
        .mockRejectedValueOnce(new Error("mirror unavailable"))
        .mockRejectedValueOnce(new Error("mirror unavailable"))
        .mockResolvedValueOnce(
          createMockResponse(true, 200, "OK", sampleManifestResponse),
        );

      const result = fetchManifest(ASTRAL_MANIFEST);
      await jest.runAllTimersAsync();

      await expect(result).resolves.toEqual([
        expect.objectContaining({ version: "0.9.26" }),
        expect.objectContaining({ version: "0.9.25" }),
      ]);
      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        "https://releases.astral.sh/github/versions/main/v1/uv.ndjson",
        "https://releases.astral.sh/github/versions/main/v1/uv.ndjson",
        "https://releases.astral.sh/github/versions/main/v1/uv.ndjson",
        "https://raw.githubusercontent.com/astral-sh/versions/main/v1/uv.ndjson",
      ]);

      await expect(getFirstVersion(ASTRAL_MANIFEST)).resolves.toBe("0.9.26");
      expect(mockFetch).toHaveBeenCalledTimes(4);
    });

    it.each([404, 429, 503])(
      "falls back to a streaming GitHub manifest on mirror HTTP %s",
      async (status) => {
        mockFetch
          .mockResolvedValueOnce(createMockResponse(false, status, "Error", ""))
          .mockResolvedValueOnce(
            createStreamingMockResponse([`${sampleManifestResponse}\n`]),
          );

        await expect(getFirstVersion(ASTRAL_MANIFEST)).resolves.toBe("0.9.26");
        await expect(
          getArtifact("0.9.26", "aarch64", "apple-darwin", ASTRAL_MANIFEST),
        ).resolves.toEqual({
          archiveFormat: "tar.gz",
          checksum:
            "fcf0a9ea6599c6ae28a4c854ac6da76f2c889354d7c36ce136ef071f7ab9721f",
          downloadUrl:
            "https://github.com/astral-sh/uv/releases/download/0.9.26/uv-aarch64-apple-darwin.tar.gz",
        });
        expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
          "https://releases.astral.sh/github/versions/main/v1/uv.ndjson",
          "https://raw.githubusercontent.com/astral-sh/versions/main/v1/uv.ndjson",
        ]);
      },
    );

    it("does not fall back from a custom manifest", async () => {
      mockFetch.mockResolvedValue(
        createMockResponse(false, 503, "Service Unavailable", ""),
      );

      await expect(fetchManifest(customManifest)).rejects.toThrow(
        "Failed to fetch manifest data: 503 Service Unavailable",
      );
      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        "https://example.com/custom.ndjson",
      ]);
    });

    it("retries network failures", async () => {
      jest.useFakeTimers();
      mockFetch
        .mockRejectedValueOnce(new Error("request timed out"))
        .mockResolvedValueOnce(
          createMockResponse(true, 200, "OK", sampleManifestResponse),
        );

      const result = fetchManifest(ASTRAL_MANIFEST);
      await jest.runAllTimersAsync();

      await expect(result).resolves.toHaveLength(2);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("stops after the configured number of network failures", async () => {
      jest.useFakeTimers();
      mockFetch.mockRejectedValue(new Error("request timed out"));

      const result = expect(fetchManifest(ASTRAL_MANIFEST)).rejects.toThrow(
        "request timed out",
      );
      await jest.runAllTimersAsync();

      await result;
      expect(mockFetch).toHaveBeenCalledTimes(MANIFEST_FETCH_ATTEMPTS * 2);
    });

    it("throws on a failed fetch", async () => {
      mockFetch.mockResolvedValue(
        createMockResponse(false, 500, "Internal Server Error", ""),
      );

      await expect(fetchManifest(ASTRAL_MANIFEST)).rejects.toThrow(
        "Failed to fetch manifest data: 500 Internal Server Error",
      );
    });

    it("reuses a custom manifest across version and artifact lookups", async () => {
      mockFetch.mockResolvedValue(
        createMockResponse(true, 200, "OK", sampleManifestResponse),
      );
      await expect(getAllVersions(customManifest)).resolves.toEqual([
        "0.9.26",
        "0.9.25",
      ]);
      await expect(
        getArtifact("0.9.25", "aarch64", "apple-darwin", customManifest),
      ).resolves.toBeDefined();

      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        "https://example.com/custom.ndjson",
      ]);
    });
  });

  describe("getAllVersions", () => {
    it("returns all version strings", async () => {
      mockFetch.mockResolvedValue(
        createMockResponse(true, 200, "OK", sampleManifestResponse),
      );

      const versions = await getAllVersions(customManifest);

      expect(versions).toEqual(["0.9.26", "0.9.25"]);
    });
  });

  describe("getFirstVersion", () => {
    it.each([ASTRAL_MANIFEST, githubManifest])(
      "stops after the first record from $url",
      async (source) => {
        const [latestVersion] = sampleManifestResponse.split("\n");
        const cancel = jest.fn();
        mockFetch.mockResolvedValue(
          createStreamingMockResponse(
            [
              latestVersion.slice(0, 100),
              `${latestVersion.slice(100)}\n`,
              "invalid trailing data\n",
            ],
            cancel,
          ),
        );

        await expect(getFirstVersion(source)).resolves.toBe("0.9.26");
        await expect(
          getArtifact("0.9.26", "aarch64", "apple-darwin", source),
        ).resolves.toBeDefined();

        expect(cancel).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([source.url]);
      },
    );

    it("does not fall back to Astral when direct GitHub fetching fails", async () => {
      mockFetch.mockResolvedValue(
        createMockResponse(false, 503, "Service Unavailable", ""),
      );

      await expect(getFirstVersion(githubManifest)).rejects.toThrow(
        "503 Service Unavailable",
      );
      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        "https://raw.githubusercontent.com/astral-sh/versions/main/v1/uv.ndjson",
      ]);
    });

    it("does not fail when canceling the remaining response fails", async () => {
      const [latestVersion] = sampleManifestResponse.split("\n");
      mockFetch.mockResolvedValue(
        createStreamingMockResponse([`${latestVersion}\n`], () =>
          Promise.reject(new Error("cancel failed")),
        ),
      );

      await expect(getFirstVersion(ASTRAL_MANIFEST)).resolves.toBe("0.9.26");
    });
  });

  describe("getFirstMatchingVersion", () => {
    it("stops at the first matching record", async () => {
      const cancel = jest.fn();
      mockFetch.mockResolvedValue(
        createStreamingMockResponse(
          [`${sampleManifestResponse}\n`, "invalid trailing data\n"],
          cancel,
        ),
      );

      await expect(
        getFirstMatchingVersion(
          (version) => version === "0.9.25",
          ASTRAL_MANIFEST,
        ),
      ).resolves.toBe("0.9.25");

      expect(cancel).toHaveBeenCalledTimes(1);
    });

    it("caches a fully consumed response stream", async () => {
      mockFetch.mockResolvedValue(
        createStreamingMockResponse(
          [`${sampleManifestResponse}\n`],
          undefined,
          true,
        ),
      );

      await expect(
        getFirstMatchingVersion(
          (version) => version === "0.0.1",
          ASTRAL_MANIFEST,
        ),
      ).resolves.toBeUndefined();
      await expect(getFirstVersion(ASTRAL_MANIFEST)).resolves.toBe("0.9.26");

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("getArtifact", () => {
    beforeEach(() => {
      mockFetch.mockResolvedValue(
        createMockResponse(true, 200, "OK", sampleManifestResponse),
      );
    });

    it("finds an artifact by version and platform", async () => {
      const artifact = await getArtifact(
        "0.9.26",
        "aarch64",
        "apple-darwin",
        ASTRAL_MANIFEST,
      );

      expect(artifact).toEqual({
        archiveFormat: "tar.gz",
        checksum:
          "fcf0a9ea6599c6ae28a4c854ac6da76f2c889354d7c36ce136ef071f7ab9721f",
        downloadUrl:
          "https://github.com/astral-sh/uv/releases/download/0.9.26/uv-aarch64-apple-darwin.tar.gz",
      });
    });

    it("finds a windows artifact", async () => {
      const artifact = await getArtifact(
        "0.9.26",
        "x86_64",
        "pc-windows-msvc",
        ASTRAL_MANIFEST,
      );

      expect(artifact).toEqual({
        archiveFormat: "zip",
        checksum:
          "eb02fd95d8e0eed462b4a67ecdd320d865b38c560bffcda9a0b87ec944bdf036",
        downloadUrl:
          "https://github.com/astral-sh/uv/releases/download/0.9.26/uv-x86_64-pc-windows-msvc.zip",
      });
    });

    it("prefers the default variant when multiple artifacts share a platform", async () => {
      mockFetch.mockResolvedValue(
        createMockResponse(true, 200, "OK", multiVariantManifestResponse),
      );

      const artifact = await getArtifact(
        "0.9.26",
        "aarch64",
        "apple-darwin",
        ASTRAL_MANIFEST,
      );

      expect(artifact).toEqual({
        archiveFormat: "zip",
        checksum: "default-checksum",
        downloadUrl:
          "https://github.com/astral-sh/uv/releases/download/0.9.26/uv-aarch64-apple-darwin.zip",
      });
    });

    it("returns undefined for an unknown version", async () => {
      const artifact = await getArtifact(
        "0.0.1",
        "aarch64",
        "apple-darwin",
        ASTRAL_MANIFEST,
      );

      expect(artifact).toBeUndefined();
    });

    it("returns undefined for an unknown platform", async () => {
      const artifact = await getArtifact(
        "0.9.26",
        "aarch64",
        "unknown-linux-musl",
        ASTRAL_MANIFEST,
      );

      expect(artifact).toBeUndefined();
    });

    it("does not cache records from a failed stream read", async () => {
      const [latestVersion] = sampleManifestResponse.split("\n");
      mockFetch
        .mockResolvedValueOnce(
          createStreamingMockResponse([
            `${latestVersion}\n`,
            "invalid manifest record\n",
          ]),
        )
        .mockResolvedValueOnce(
          createMockResponse(true, 200, "OK", sampleManifestResponse),
        );

      await expect(
        getArtifact("0.0.1", "aarch64", "apple-darwin", ASTRAL_MANIFEST),
      ).rejects.toThrow("Failed to parse manifest data");
      await expect(getFirstVersion(ASTRAL_MANIFEST)).resolves.toBe("0.9.26");

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("does not cache records when the response stream fails", async () => {
      const [latestVersion] = sampleManifestResponse.split("\n");
      const encoder = new TextEncoder();
      let sentVersion = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sentVersion) {
            sentVersion = true;
            controller.enqueue(encoder.encode(`${latestVersion}\n`));
            return;
          }
          controller.error(new Error("response stream failed"));
        },
      });
      mockFetch
        .mockResolvedValueOnce({
          body,
          ok: true,
          status: 200,
          statusText: "OK",
        })
        .mockResolvedValueOnce(
          createMockResponse(true, 200, "OK", sampleManifestResponse),
        );

      await expect(
        getArtifact("0.0.1", "aarch64", "apple-darwin", ASTRAL_MANIFEST),
      ).rejects.toThrow("response stream failed");
      await expect(getFirstVersion(ASTRAL_MANIFEST)).resolves.toBe("0.9.26");

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe("parseManifest", () => {
    it("throws for malformed manifest data", () => {
      expect(() => parseManifest('{"version":"0.1.0"', "test-source")).toThrow(
        "Failed to parse manifest data from test-source",
      );
    });
  });
});
