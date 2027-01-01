export type AuthProvider = (url: string) => string | undefined;

export function createAuthProviders(
  manifestUrl: string,
  {
    authorization,
    githubToken,
  }: { authorization?: string; githubToken?: string },
): { manifest?: AuthProvider; archive: AuthProvider } {
  // The default GitHub token must not force unrelated downloads to use HTTPS.
  const manifestOrigin =
    manifestUrl && authorization ? new URL(manifestUrl).origin : undefined;

  return {
    archive(url) {
      const { origin, protocol } = new URL(url);
      if (manifestOrigin && protocol !== "https:") {
        throw new Error(
          "Archive URLs must use HTTPS when authentication is configured.",
        );
      }
      if (origin === manifestOrigin) {
        return authorization;
      }
      return origin === "https://github.com" ? githubToken : undefined;
    },
    manifest: manifestOrigin
      ? (url) => (url === manifestUrl ? authorization : undefined)
      : undefined,
  };
}
