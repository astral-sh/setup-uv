import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import * as io from "@actions/io";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import * as undici from "undici";

const mockRequest =
  jest.fn<
    (...args: Parameters<typeof undici.request>) => Promise<{
      body: Readable;
      headers: { location?: string };
      statusCode: number;
    }>
  >();
const mockDelay = jest.fn<(ms: number) => Promise<void>>();
const mockOpen = jest.fn(fs.open);
const mockRemove = jest.fn(io.rmRF);
const mockGetProxyUrl = jest.fn<(url: URL) => URL | undefined>();
const mockPool = jest.fn(
  (origin: URL, options: undici.Pool.Options) =>
    new undici.Pool(origin, options),
);
const mockAgent = jest.fn(
  (options: undici.Agent.Options) => new undici.Agent(options),
);
const mockProxyAgent = jest.fn(
  (options: undici.ProxyAgent.Options) => new undici.ProxyAgent(options),
);

jest.unstable_mockModule("@actions/http-client/lib/proxy", () => ({
  getProxyUrl: mockGetProxyUrl,
}));

jest.unstable_mockModule("node:fs/promises", () => ({
  ...fs,
  open: mockOpen,
}));

jest.unstable_mockModule("@actions/io", () => ({
  ...io,
  rmRF: mockRemove,
}));

jest.unstable_mockModule("undici", () => ({
  ...undici,
  Agent: mockAgent,
  Pool: mockPool,
  ProxyAgent: mockProxyAgent,
  request: mockRequest,
}));
jest.unstable_mockModule("node:timers/promises", () => ({
  setTimeout: mockDelay,
}));

const { downloadFromMirror } = await import("../../src/download/mirror");

describe("downloadFromMirror", () => {
  const url =
    "https://releases.astral.sh/github/uv/releases/download/0.9.26/uv.tar.gz";
  const originalTemp = process.env.RUNNER_TEMP;
  let dir: string;

  async function* interruptedArchive(error: Error) {
    yield Buffer.from("partial");
    throw error;
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), "setup-uv-mirror-"));
    process.env.RUNNER_TEMP = dir;
    mockRequest.mockReset();
    mockGetProxyUrl.mockReset();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    if (originalTemp === undefined) {
      delete process.env.RUNNER_TEMP;
    } else {
      process.env.RUNNER_TEMP = originalTemp;
    }
    await fs.rm(dir, { force: true, recursive: true });
  });

  it("gives the mirror a minute to connect without retrying a timeout", async () => {
    const error = new undici.errors.ConnectTimeoutError();
    mockRequest.mockRejectedValue(error);

    await expect(downloadFromMirror(url)).rejects.toBe(error);

    expect(mockAgent).toHaveBeenCalledWith(
      expect.objectContaining({ allowH2: false, connectTimeout: 60_000 }),
    );
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockDelay).not.toHaveBeenCalled();
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("uses HTTP/1.1 for the HTTPS proxy tunnel as well as the archive", async () => {
    mockGetProxyUrl.mockReturnValueOnce(
      new URL("https://user:password@proxy.example.com/path?query"),
    );
    const error = new undici.errors.HeadersTimeoutError();
    mockRequest.mockRejectedValueOnce(error);

    await expect(downloadFromMirror(url)).rejects.toBe(error);

    expect(mockProxyAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        allowH2: false,
        connectTimeout: 60_000,
        proxyTls: { allowH2: false },
        token: `Basic ${Buffer.from("user:password").toString("base64")}`,
        uri: "https://proxy.example.com",
      }),
    );
    expect(mockPool).toHaveBeenCalledWith(
      new URL("https://proxy.example.com"),
      expect.objectContaining({
        connect: expect.any(Function),
        headersTimeout: 60_000,
      }),
    );
    expect(mockRequest).toHaveBeenCalledTimes(1);

    const dispatcher = mockRequest.mock.calls[0][1]?.dispatcher;
    expect(dispatcher).toBe(mockProxyAgent.mock.results[0].value);
    expect(dispatcher).toHaveProperty("destroyed", true);
  });

  it("does not retry when the mirror times out before sending headers", async () => {
    const error = new undici.errors.HeadersTimeoutError();
    mockRequest.mockRejectedValueOnce(error);

    await expect(downloadFromMirror(url)).rejects.toBe(error);

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledWith(
      new URL(url),
      expect.objectContaining({ bodyTimeout: 60_000, headersTimeout: 60_000 }),
    );
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("selects the proxy again after an HTTPS redirect", async () => {
    const location = "https://cdn.example.org/uv.tar.gz";
    // The toolkit ignores proxy URLs without a hostname.
    mockGetProxyUrl
      .mockReturnValueOnce(new URL("proxy.example.com:8080"))
      .mockReturnValueOnce(new URL("https://proxy.example.com"));
    mockRequest
      .mockResolvedValueOnce({
        body: Readable.from([]),
        headers: { location },
        statusCode: 302,
      })
      .mockResolvedValueOnce({
        body: Readable.from(["archive"]),
        headers: {},
        statusCode: 200,
      });

    const archive = await downloadFromMirror(url);

    expect(mockRequest.mock.calls.map(([target]) => target)).toEqual([
      new URL(url),
      new URL(location),
    ]);
    expect(mockGetProxyUrl).toHaveBeenLastCalledWith(new URL(location));

    const [direct, proxied] = mockRequest.mock.calls;
    expect(direct[1]?.dispatcher).toBe(mockAgent.mock.results[0].value);
    expect(proxied[1]?.dispatcher).toBe(mockProxyAgent.mock.results[0].value);
    expect(direct[1]?.dispatcher).toHaveProperty("destroyed", true);
    expect(proxied[1]?.dispatcher).toHaveProperty("destroyed", true);
    expect(await fs.readFile(archive, "utf8")).toBe("archive");
  });

  it("finishes a download that keeps progressing for over a minute", async () => {
    jest.useFakeTimers({
      doNotFake: ["nextTick", "setImmediate", "queueMicrotask"],
    });
    // Node's AbortSignal.timeout uses an internal timer outside Jest's clock.
    jest.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });

    async function* slowArchive() {
      yield "first";
      jest.advanceTimersByTime(35_000);
      yield "second";
      jest.advanceTimersByTime(35_000);
      yield "third";
    }

    mockRequest.mockImplementation(async (_url, options) => {
      const body = Readable.from(slowArchive());
      if (options?.signal instanceof AbortSignal) {
        addAbortSignal(options.signal, body);
      }
      return { body, headers: {}, statusCode: 200 };
    });

    const archive = await downloadFromMirror(url);

    expect(await fs.readFile(archive, "utf8")).toBe("firstsecondthird");
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    { attempt: "first attempt", retries: 0 },
    { attempt: "retry after a 503", retries: 1 },
  ])("removes a stalled download on the $attempt", async ({ retries }) => {
    const error = new undici.errors.BodyTimeoutError();

    if (retries) {
      mockRequest.mockResolvedValueOnce({
        body: Readable.from([]),
        headers: {},
        statusCode: 503,
      });
    }

    const body = Readable.from(interruptedArchive(error));
    mockRequest.mockResolvedValueOnce({ body, headers: {}, statusCode: 200 });

    await expect(downloadFromMirror(url)).rejects.toBe(error);

    expect(mockRequest).toHaveBeenCalledTimes(retries + 1);
    expect(mockDelay).toHaveBeenCalledTimes(retries);
    expect(body.destroyed).toBe(true);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("retries a failed open without removing a file it does not own", async () => {
    mockOpen.mockRejectedValueOnce(
      Object.assign(new Error("file is busy"), { code: "EBUSY" }),
    );
    mockRequest.mockResolvedValueOnce({
      body: Readable.from(["complete"]),
      headers: {},
      statusCode: 200,
    });

    const archive = await downloadFromMirror(url);

    expect(mockOpen).toHaveBeenCalledTimes(2);
    expect(archive).not.toBe(mockOpen.mock.calls[0][0]);
    expect(mockRemove).not.toHaveBeenCalled();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(archive, "utf8")).toBe("complete");
  });

  it("preserves a timeout even if the partial file cannot be removed", async () => {
    const error = new undici.errors.BodyTimeoutError();
    mockRemove.mockRejectedValueOnce(new Error("file is busy"));
    mockRequest.mockResolvedValueOnce({
      body: Readable.from(interruptedArchive(error)),
      headers: {},
      statusCode: 200,
    });

    await expect(downloadFromMirror(url)).rejects.toBe(error);

    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockDelay).not.toHaveBeenCalled();
  });

  it("retries a truncated response in a new file if cleanup fails", async () => {
    const error = new undici.errors.ResponseContentLengthMismatchError();
    mockRemove.mockRejectedValueOnce(new Error("file is busy"));
    mockRequest
      .mockResolvedValueOnce({
        body: Readable.from(interruptedArchive(error)),
        headers: {},
        statusCode: 200,
      })
      .mockResolvedValueOnce({
        body: Readable.from(["complete"]),
        headers: {},
        statusCode: 200,
      });

    const archive = await downloadFromMirror(url);

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(mockDelay).toHaveBeenCalledTimes(1);

    const [delay] = mockDelay.mock.calls[0];
    expect(delay).toBeGreaterThanOrEqual(10_000);
    expect(delay).toBeLessThanOrEqual(20_000);

    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(archive).not.toBe(mockRemove.mock.calls[0][0]);
    expect(await fs.readFile(archive, "utf8")).toBe("complete");
  });

  it("retries a temporary server error and streams the complete archive", async () => {
    mockRequest
      .mockResolvedValueOnce({
        body: Readable.from([]),
        headers: {},
        statusCode: 503,
      })
      .mockResolvedValueOnce({
        body: Readable.from(["first", "second"]),
        headers: {},
        statusCode: 200,
      });

    const archive = await downloadFromMirror(url);

    expect(mockDelay).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(archive, "utf8")).toBe("firstsecond");
    expect(await fs.readdir(dir)).toEqual([path.basename(archive)]);
  });

  it("stops after three attempts when the mirror keeps rate limiting", async () => {
    mockRequest.mockImplementation(async () => ({
      body: Readable.from([]),
      headers: {},
      statusCode: 429,
    }));

    await expect(downloadFromMirror(url)).rejects.toMatchObject({
      httpStatusCode: 429,
    });

    expect(mockRequest).toHaveBeenCalledTimes(3);
    expect(mockDelay).toHaveBeenCalledTimes(2);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it.each(["http://example.com/uv", "https://user@example.com/uv"])(
    "rejects the redirect to %s",
    async (location) => {
      mockRequest.mockResolvedValueOnce({
        body: Readable.from([]),
        headers: { location },
        statusCode: 302,
      });

      await expect(downloadFromMirror(url)).rejects.toThrow();

      expect(mockRequest).toHaveBeenCalledTimes(1);
      expect(await fs.readdir(dir)).toEqual([]);
    },
  );
});
