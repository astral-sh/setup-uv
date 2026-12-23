export type AuthProvider = (url: string) => string | undefined;

export function createAuthProviders(
  manifestUrl: string,
  credentials: { manifest?: string; archive?: string; githubToken?: string },
): { manifest?: AuthProvider; archive: AuthProvider } {
  const { manifest, archive, githubToken } = credentials;
  // The default GitHub token must not force unrelated downloads to use HTTPS.
  const httpsOnly = Boolean(manifestUrl && (manifest || archive));
  const manifestOrigin = httpsOnly ? new URL(manifestUrl).origin : undefined;

  return {
    archive(url) {
      const { origin, protocol } = new URL(url);
      if (httpsOnly && protocol !== "https:") {
        throw new Error(
          "Archive URLs must use HTTPS when authentication is configured.",
        );
      }
      if (archive && origin === manifestOrigin) {
        return archive;
      }
      return origin === "https://github.com" ? githubToken : undefined;
    },
    manifest: httpsOnly
      ? (url) => (url === manifestUrl ? manifest : undefined)
      : undefined,
  };
}
