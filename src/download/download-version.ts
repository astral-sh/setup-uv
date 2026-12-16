import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as core from "@actions/core";
import * as tc from "@actions/tool-cache";
import { TOOL_CACHE_NAME } from "../utils/constants";
import * as log from "../utils/logging";
import type { Architecture, Platform } from "../utils/platforms";
import type { AuthProvider } from "./auth";
import { validateChecksum } from "./checksum/checksum";
import { KNOWN_CHECKSUMS } from "./checksum/known-checksums";
import type { ArtifactResult } from "./manifest";

export function getIntrinsicChecksum(
  key: string,
  providedChecksum: string,
): string {
  const checksum = providedChecksum || KNOWN_CHECKSUMS[key];
  if (!checksum) {
    throw new Error(
      `No bundled checksum for ${key}. With require-checksums enabled, update setup-uv or provide the checksum input for this archive.`,
    );
  }
  if (!/^[a-f0-9]{64}$/.test(checksum)) {
    throw new Error(`Expected a SHA-256 checksum for ${key}.`);
  }
  return checksum;
}

export function tryGetFromToolCache(
  arch: Architecture,
  version: string,
  toolCacheName = TOOL_CACHE_NAME,
): { version: string; installedPath: string | undefined } {
  core.debug(`Trying to get uv from tool cache for ${version}...`);
  const cachedVersions = tc.findAllVersions(toolCacheName, arch);
  core.debug(`Cached versions: ${cachedVersions}`);
  let resolvedVersion = tc.evaluateVersions(cachedVersions, version);
  if (resolvedVersion === "") {
    resolvedVersion = version;
  }
  const installedPath = tc.find(toolCacheName, resolvedVersion, arch);
  return { installedPath, version: resolvedVersion };
}

export async function downloadVersion(
  platform: Platform,
  arch: Architecture,
  version: string,
  artifact: ArtifactResult,
  checksum: string | undefined,
  archiveAuth: AuthProvider,
  toolCacheName = TOOL_CACHE_NAME,
): Promise<{ version: string; cachedToolDir: string }> {
  const install = async (url: string, auth?: AuthProvider) => {
    log.info(`Downloading uv from "${url}" ...`);
    const downloadPath = await tc.downloadTool(url, undefined, auth?.(url));
    await validateChecksum(
      checksum,
      downloadPath,
      arch,
      platform,
      version,
      artifact.checksum,
    );
    const uvDir = await extractArchive(downloadPath, platform, arch);
    const cachedToolDir = await tc.cacheDir(
      uvDir,
      toolCacheName,
      version,
      arch,
    );
    return { cachedToolDir, version };
  };

  if (artifact.fallbackUrl === undefined) {
    return install(artifact.downloadUrl, archiveAuth);
  }

  try {
    return await install(artifact.downloadUrl);
  } catch (err) {
    log.warning(
      `Failed to download from mirror, falling back to GitHub Releases: ${(err as Error).message}`,
    );
    return install(artifact.fallbackUrl, archiveAuth);
  }
}

async function extractArchive(
  downloadPath: string,
  platform: Platform,
  arch: Architecture,
): Promise<string> {
  if (platform === "pc-windows-msvc") {
    // On windows extracting the zip does not create an intermediate directory.
    try {
      // Try tar first as it's much faster, but only bsdtar supports zip files,
      // so this may fail if another tar, like gnu tar, ends up being used.
      return await tc.extractTar(downloadPath, undefined, "x");
    } catch (err) {
      log.info(
        `Extracting with tar failed, falling back to zip extraction: ${(err as Error).message}`,
      );
      const zipPath = `${downloadPath}.zip`;
      await fs.copyFile(downloadPath, zipPath);
      return tc.extractZip(zipPath);
    }
  }

  const extractedDir = await tc.extractTar(downloadPath);
  return path.join(extractedDir, `uv-${arch}-${platform}`);
}
