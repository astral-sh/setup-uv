import { CacheLocalSource, type SetupInputs } from "../../src/utils/inputs";

export function createSetupInputs(
  overrides: Partial<SetupInputs> = {},
): SetupInputs {
  return {
    activateEnvironment: false,
    addProblemMatchers: false,
    cacheDependencyGlob: "uv.lock",
    cacheLocalPath: {
      path: "/tmp/setup-uv-cache",
      source: CacheLocalSource.Input,
    },
    cachePython: false,
    cacheSuffix: "",
    checksum: "",
    downloadFromAstralMirror: false,
    enableCache: true,
    exportPythonArch: false,
    githubToken: "",
    ignoreEmptyWorkdir: false,
    ignoreNothingToCache: false,
    manifestSource: {
      custom: false,
      newestFirst: true,
      url: "https://example.com/uv.ndjson",
    },
    noProject: false,
    pruneCache: false,
    pythonArch: "",
    pythonDir: "/tmp/uv-python-dir",
    pythonVersion: "",
    quiet: false,
    requireChecksums: false,
    resolutionStrategy: "highest",
    restoreCache: false,
    saveCache: true,
    venvPath: "/workspace/.venv",
    version: "",
    versionFile: "",
    workingDirectory: "/workspace",
    ...overrides,
  };
}
