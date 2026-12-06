import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as core from "@actions/core";
import * as tc from "@actions/tool-cache";
import {
  ASTRAL_MIRROR_PREFIX,
  GITHUB_RELEASES_PREFIX,
  TOOL_CACHE_NAME,
} from "../utils/constants";
import * as log from "../utils/logging";
import { netrcAuthorization } from "../utils/netrc";
import type { Architecture, Platform } from "../utils/platforms";
import { validateChecksum } from "./checksum/checksum";
import { KNOWN_CHECKSUMS } from "./checksum/known-checksums";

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
  artifact: { downloadUrl: string; checksum: string },
  checksum: string | undefined,
  githubToken: string,
  downloadFromAstralMirror = true,
  toolCacheName = TOOL_CACHE_NAME,
  netrcFile?: string,
): Promise<{ version: string; cachedToolDir: string }> {
  const manifestChecksum = artifact.checksum;

  const mirrorUrl = downloadFromAstralMirror
    ? rewriteToMirror(artifact.downloadUrl)
    : undefined;
  const downloadUrl = mirrorUrl ?? artifact.downloadUrl;
  const resolveAuthorization = async (url: string) =>
    (url === artifact.downloadUrl
      ? await netrcAuthorization(url, netrcFile)
      : undefined) ?? githubTokenForUrl(url, githubToken);

  try {
    return await downloadArtifact(
      downloadUrl,
      `uv-${arch}-${platform}`,
      platform,
      arch,
      version,
      checksum,
      manifestChecksum,
      await resolveAuthorization(downloadUrl),
      toolCacheName,
    );
  } catch (err) {
    if (mirrorUrl === undefined) {
      throw err;
    }

    log.warning(
      `Failed to download from mirror, falling back to GitHub Releases: ${(err as Error).message}`,
    );

    return await downloadArtifact(
      artifact.downloadUrl,
      `uv-${arch}-${platform}`,
      platform,
      arch,
      version,
      checksum,
      manifestChecksum,
      await resolveAuthorization(artifact.downloadUrl),
      toolCacheName,
    );
  }
}

/**
 * Rewrite a GitHub Releases URL to the Astral mirror.
 * Returns `undefined` if the URL does not match the expected GitHub prefix.
 */
export function rewriteToMirror(url: string): string | undefined {
  if (!url.startsWith(GITHUB_RELEASES_PREFIX)) {
    return undefined;
  }

  return ASTRAL_MIRROR_PREFIX + url.slice(GITHUB_RELEASES_PREFIX.length);
}

function githubTokenForUrl(
  downloadUrl: string,
  githubToken: string,
): string | undefined {
  try {
    return new URL(downloadUrl).origin === "https://github.com"
      ? githubToken
      : undefined;
  } catch {
    return undefined;
  }
}

async function downloadArtifact(
  downloadUrl: string,
  artifactName: string,
  platform: Platform,
  arch: Architecture,
  version: string,
  checksum: string | undefined,
  manifestChecksum: string | undefined,
  authorization: string | undefined,
  toolCacheName: string,
): Promise<{ version: string; cachedToolDir: string }> {
  log.info(`Downloading uv from "${downloadUrl}" ...`);
  const downloadPath = await tc.downloadTool(
    downloadUrl,
    undefined,
    authorization,
  );
  await validateChecksum(
    checksum,
    downloadPath,
    arch,
    platform,
    version,
    manifestChecksum,
  );

  let uvDir: string;
  if (platform === "pc-windows-msvc") {
    // On windows extracting the zip does not create an intermediate directory.
    try {
      // Try tar first as it's much faster, but only bsdtar supports zip files,
      // so this may fail if another tar, like gnu tar, ends up being used.
      uvDir = await tc.extractTar(downloadPath, undefined, "x");
    } catch (err) {
      log.info(
        `Extracting with tar failed, falling back to zip extraction: ${(err as Error).message}`,
      );
      const extension = getExtension(platform);
      const fullPathWithExtension = `${downloadPath}${extension}`;
      await fs.copyFile(downloadPath, fullPathWithExtension);
      uvDir = await tc.extractZip(fullPathWithExtension);
    }
  } else {
    const extractedDir = await tc.extractTar(downloadPath);
    uvDir = path.join(extractedDir, artifactName);
  }

  const cachedToolDir = await tc.cacheDir(uvDir, toolCacheName, version, arch);
  return { cachedToolDir, version };
}

function getExtension(platform: Platform): string {
  return platform === "pc-windows-msvc" ? ".zip" : ".tar.gz";
}
