import { randomInt, randomUUID } from "node:crypto";
import { type FileHandle, mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { pipeline as streamToFile } from "node:stream/promises";
import { setTimeout as waitBeforeRetry } from "node:timers/promises";
import { getProxyUrl } from "@actions/http-client/lib/proxy";
import { rmRF } from "@actions/io";
import { HTTPError } from "@actions/tool-cache";
import {
  Agent as HttpAgent,
  ProxyAgent as HttpProxyAgent,
  errors as httpErrors,
  Pool as ProxyPool,
  request as requestArchive,
} from "undici";
import * as log from "../utils/logging";

const MIRROR_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 50;

// Match tool-cache's transient retries, but switch to GitHub on a stalled mirror.
function shouldRetryMirror(error: unknown): boolean {
  if (error instanceof HTTPError) {
    const status = error.httpStatusCode;
    return (
      status === 408 ||
      status === 429 ||
      (status !== undefined && status >= 500)
    );
  }

  return !(
    error instanceof httpErrors.ConnectTimeoutError ||
    error instanceof httpErrors.HeadersTimeoutError ||
    error instanceof httpErrors.BodyTimeoutError
  );
}

export async function downloadFromMirror(url: string): Promise<string> {
  const temp = process.env.RUNNER_TEMP;
  if (!temp) {
    throw new Error("Expected RUNNER_TEMP to be defined");
  }

  await mkdir(temp, { recursive: true });

  for (let attempt = 1; ; attempt++) {
    const destination = join(temp, randomUUID());
    let file: FileHandle | undefined;

    try {
      file = await open(destination, "wx");
      await downloadArchive(new URL(url), file);
      return destination;
    } catch (error) {
      if (file) {
        // A locked file must not change whether the download is retried.
        await file
          .close()
          .catch((err) => log.debug(`Failed to close ${destination}: ${err}`));
        await rmRF(destination).catch((err) =>
          log.debug(`Failed to remove ${destination}: ${err}`),
        );
      }

      if (attempt >= 3 || !shouldRetryMirror(error)) {
        throw error;
      }

      const seconds = randomInt(10, 21);
      log.info(`Retrying the mirror download in ${seconds} seconds...`);
      await waitBeforeRetry(seconds * 1000);
    }
  }
}

function createDispatcher(url: URL) {
  const proxy = getProxyUrl(url);
  if (!proxy?.hostname) {
    return new HttpAgent({ allowH2: false, connectTimeout: MIRROR_TIMEOUT_MS });
  }

  const token =
    proxy.username || proxy.password
      ? `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString("base64")}`
      : undefined;

  return new HttpProxyAgent({
    allowH2: false,
    // Bound the proxy's CONNECT response as well as the archive request.
    clientFactory: (origin, opts) =>
      new ProxyPool(origin, { ...opts, headersTimeout: MIRROR_TIMEOUT_MS }),
    connectTimeout: MIRROR_TIMEOUT_MS,
    // The proxy negotiates its own protocol before it can tunnel the request.
    proxyTls: { allowH2: false },
    token,
    uri: proxy.origin,
  });
}

async function downloadArchive(url: URL, file: FileHandle): Promise<void> {
  for (let redirects = 0; ; redirects++) {
    const dispatcher = createDispatcher(url);

    try {
      const { statusCode, headers, body } = await requestArchive(url, {
        bodyTimeout: MIRROR_TIMEOUT_MS,
        dispatcher,
        headers: { "user-agent": "actions/tool-cache" },
        headersTimeout: MIRROR_TIMEOUT_MS,
      });

      if (statusCode === 200) {
        await streamToFile(body, file.createWriteStream());
        return;
      }

      await body[Symbol.asyncDispose]();
      const next =
        typeof headers.location === "string"
          ? URL.parse(headers.location)
          : null;
      if (
        ![301, 302, 303, 307, 308].includes(statusCode) ||
        redirects >= MAX_REDIRECTS ||
        next?.protocol !== "https:" ||
        next.username ||
        next.password
      ) {
        throw new HTTPError(statusCode);
      }

      url = next;
    } finally {
      await dispatcher.destroy();
    }
  }
}
