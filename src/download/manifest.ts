import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import * as core from "@actions/core";
import { fetch, HttpsRequiredError } from "../utils/fetch";
import type { ManifestSource } from "../utils/inputs";
import * as log from "../utils/logging";
import { netrcAuthorization } from "../utils/netrc";
import { selectDefaultVariant } from "./variant-selection";

export interface ManifestArtifact {
  platform: string;
  variant?: string;
  url: string;
  archive_format: string;
  sha256: string;
}

export interface ManifestVersion {
  version: string;
  artifacts: ManifestArtifact[];
}

export interface ArtifactResult {
  archiveFormat: string;
  checksum: string;
  downloadUrl: string;
}

interface CachedManifest {
  complete: boolean;
  versions: ManifestVersion[];
}

// Share cached records for the same source object without keeping that object alive.
let cachedManifestData = new WeakMap<ManifestSource, CachedManifest>();
export const MANIFEST_FETCH_ATTEMPTS = 3;

export async function fetchManifest(
  source: ManifestSource,
): Promise<ManifestVersion[]> {
  const cachedManifest = cachedManifestData.get(source);
  if (cachedManifest?.complete === true) {
    core.debug(`Using cached manifest data from ${source.url}`);
    return cachedManifest.versions;
  }

  const response = await fetchManifestResponse(source);
  const body = await response.text();
  const versions = parseManifest(body, source.url);
  cachedManifestData.set(source, { complete: true, versions });
  return versions;
}

export function parseManifest(
  data: string,
  sourceDescription: string,
): ManifestVersion[] {
  const trimmed = data.trim();
  if (trimmed === "") {
    throw new Error(`Manifest at ${sourceDescription} is empty.`);
  }

  rejectLegacyManifest(trimmed, sourceDescription);

  const versions: ManifestVersion[] = [];

  for (const [index, line] of data.split("\n").entries()) {
    const record = line.trim();
    if (record === "") {
      continue;
    }

    versions.push(parseManifestRecord(record, sourceDescription, index + 1));
  }

  if (versions.length === 0) {
    throw new Error(`No manifest data found in ${sourceDescription}.`);
  }

  return versions;
}

export async function getFirstVersion(source: ManifestSource): Promise<string> {
  const version = (await findManifestVersion(source, () => true))?.version;

  if (version === undefined) {
    throw new Error("No versions found in manifest data");
  }

  return version;
}

export async function getFirstMatchingVersion(
  predicate: (version: string) => boolean,
  source: ManifestSource,
): Promise<string | undefined> {
  return (
    await findManifestVersion(source, (versionData) =>
      predicate(versionData.version),
    )
  )?.version;
}

export async function getAllVersions(
  source: ManifestSource,
): Promise<string[]> {
  log.info(`Getting available versions from ${source.url} ...`);
  const versions = await fetchManifest(source);
  return versions.map((versionData) => versionData.version);
}

export async function getArtifact(
  version: string,
  arch: string,
  platform: string,
  source: ManifestSource,
): Promise<ArtifactResult | undefined> {
  const versionData = await findManifestVersion(
    source,
    (candidate) => candidate.version === version,
  );
  if (!versionData) {
    core.debug(`Version ${version} not found in manifest ${source.url}`);
    return undefined;
  }

  const targetPlatform = `${arch}-${platform}`;
  const matchingArtifacts = versionData.artifacts.filter(
    (candidate) => candidate.platform === targetPlatform,
  );

  if (matchingArtifacts.length === 0) {
    core.debug(
      `Artifact for ${targetPlatform} not found in version ${version}. Available platforms: ${versionData.artifacts
        .map((candidate) => candidate.platform)
        .join(", ")}`,
    );
    return undefined;
  }

  const artifact = selectDefaultVariant(
    matchingArtifacts,
    `Multiple artifacts found for ${targetPlatform} in version ${version}`,
  );

  return {
    archiveFormat: artifact.archive_format,
    checksum: artifact.sha256,
    downloadUrl: artifact.url,
  };
}

export function clearManifestCache(): void {
  cachedManifestData = new WeakMap();
}

async function fetchManifestResponse(source: ManifestSource) {
  const requireHttps = source.netrcFile !== undefined;
  try {
    const authHeader = await netrcAuthorization(source.url, source.netrcFile);
    return await fetchManifestResponseFromUrl(
      source.url,
      requireHttps,
      authHeader,
    );
  } catch (error) {
    if (source.fallbackUrl === undefined) {
      throw error;
    }
    log.info(
      `Failed to fetch manifest from ${source.url}, falling back to ${source.fallbackUrl}: ${(error as Error).message}`,
    );
    return await fetchManifestResponseFromUrl(source.fallbackUrl, requireHttps);
  }
}

async function fetchManifestResponseFromUrl(
  manifestUrl: string,
  requireHttps: boolean,
  authHeader?: string,
) {
  log.info(`Fetching manifest data from ${manifestUrl} ...`);
  for (let attempt = 1; attempt <= MANIFEST_FETCH_ATTEMPTS; attempt++) {
    let response: Awaited<ReturnType<typeof fetch>>;
    try {
      response = await fetch(manifestUrl, {
        headers: authHeader ? { authorization: authHeader } : undefined,
        httpsOnly: requireHttps,
      });
    } catch (error) {
      if (error instanceof HttpsRequiredError) {
        throw new Error(
          "Manifest URLs and redirects must use HTTPS when a .netrc file is selected.",
          { cause: error },
        );
      }
      if (attempt >= MANIFEST_FETCH_ATTEMPTS) {
        throw error;
      }
      const delayMs = 1_000 * 2 ** (attempt - 1);
      log.info(`Manifest fetch failed; retrying in ${delayMs}ms ...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      continue;
    }

    if (!response.ok) {
      throw new Error(
        `Failed to fetch manifest data: ${response.status} ${response.statusText}`,
      );
    }
    return response;
  }

  throw new Error("Manifest fetch attempts exhausted.");
}

async function findManifestVersion(
  source: ManifestSource,
  predicate: (versionData: ManifestVersion) => boolean,
): Promise<ManifestVersion | undefined> {
  // The built-in manifests are ordered newest-first:
  // https://github.com/astral-sh/versions#format
  if (!source.newestFirst) {
    return (await fetchManifest(source)).find(predicate);
  }

  const cachedManifest = cachedManifestData.get(source);
  const cachedVersion = cachedManifest?.versions.find(predicate);
  if (cachedVersion !== undefined || cachedManifest?.complete === true) {
    return cachedVersion;
  }

  const response = await fetchManifestResponse(source);
  if (response.body === null) {
    const versions = parseManifest(await response.text(), source.url);
    cachedManifestData.set(source, {
      complete: true,
      versions,
    });
    return versions.find(predicate);
  }

  const input = Readable.fromWeb(response.body);
  const lines = createInterface({ crlfDelay: Number.POSITIVE_INFINITY, input });
  const versions: ManifestVersion[] = [];
  let complete = false;
  let lineNumber = 0;
  let matchedVersion: ManifestVersion | undefined;

  try {
    for await (const line of lines) {
      lineNumber += 1;
      const record = line.trim();
      if (record === "") {
        continue;
      }

      if (versions.length === 0) {
        rejectLegacyManifest(record, source.url);
      }

      const versionData = parseManifestRecord(record, source.url, lineNumber);
      versions.push(versionData);
      if (predicate(versionData)) {
        matchedVersion = versionData;
        break;
      }
    }

    complete = matchedVersion === undefined;
  } finally {
    lines.close();
    if (!complete) {
      input.destroy();
    }
  }

  if (versions.length === 0) {
    throw new Error(`Manifest at ${source.url} is empty.`);
  }

  cachedManifestData.set(source, { complete, versions });
  return matchedVersion;
}

function parseManifestRecord(
  record: string,
  sourceDescription: string,
  lineNumber: number,
): ManifestVersion {
  let parsed: unknown;
  try {
    parsed = JSON.parse(record);
  } catch (error) {
    throw new Error(
      `Failed to parse manifest data from ${sourceDescription} at line ${lineNumber}: ${(error as Error).message}`,
    );
  }

  if (!isManifestVersion(parsed)) {
    throw new Error(
      `Invalid manifest record in ${sourceDescription} at line ${lineNumber}.`,
    );
  }

  return parsed;
}

function rejectLegacyManifest(data: string, sourceDescription: string): void {
  if (data.startsWith("[")) {
    throw new Error(
      `Legacy JSON array manifests are no longer supported in ${sourceDescription}. Use the astral-sh/versions manifest format instead.`,
    );
  }
}

function isManifestVersion(value: unknown): value is ManifestVersion {
  if (!isRecord(value)) {
    return false;
  }

  if (typeof value.version !== "string" || !Array.isArray(value.artifacts)) {
    return false;
  }

  return value.artifacts.every(isManifestArtifact);
}

function isManifestArtifact(value: unknown): value is ManifestArtifact {
  if (!isRecord(value)) {
    return false;
  }

  const variantIsValid =
    typeof value.variant === "string" || value.variant === undefined;

  return (
    typeof value.archive_format === "string" &&
    typeof value.platform === "string" &&
    typeof value.sha256 === "string" &&
    typeof value.url === "string" &&
    variantIsValid
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
