import { readFile } from "node:fs/promises";
import { setSecret } from "@actions/core";
import * as log from "./logging";

export async function netrcAuthorization(
  url: string,
  file: string | undefined,
): Promise<string | undefined> {
  if (!file) {
    return undefined;
  }
  const { hostname, origin, protocol } = new URL(url);
  if (protocol !== "https:") {
    log.warning(
      `Skipping .netrc authentication for ${hostname}: only HTTPS is allowed.`,
    );
    return undefined;
  }

  let contents: string;
  try {
    contents = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw new Error(
      "Could not read the .netrc file. Check NETRC and file permissions.",
    );
  }

  // Values can be quoted or escaped. Comments are recognized between fields,
  // so a password containing '#' is not truncated.
  const token = /\s*("(?:\\[\s\S]|[^"\\])*"|(?:\\[\s\S]|[^\s"\\])+)/y;
  const comment = /\s*#[^\n]*/y;
  let offset = 0;
  function nextToken(skipComments = false) {
    if (skipComments) {
      comment.lastIndex = offset;
      while (comment.test(contents)) {
        offset = comment.lastIndex;
      }
    }
    token.lastIndex = offset;
    const match = token.exec(contents);
    if (match === null) {
      if (contents.slice(offset).trim() !== "") {
        throw new Error("Invalid .netrc file.");
      }
      return undefined;
    }
    offset = token.lastIndex;
    return match[1];
  }
  function value() {
    const raw = nextToken();
    if (raw === undefined) {
      throw new Error("Invalid .netrc file.");
    }
    return (raw.startsWith('"') ? raw.slice(1, -1) : raw).replace(
      /\\([\s\S])/g,
      "$1",
    );
  }

  let machineCredentials: { login?: string; password?: string } | undefined;
  let defaultCredentials: typeof machineCredentials;
  let entry: typeof machineCredentials;
  for (
    let field = nextToken(true);
    field !== undefined;
    field = nextToken(true)
  ) {
    if (field === "machine") {
      entry = value().toLowerCase() === hostname ? {} : undefined;
      if (entry) {
        machineCredentials = entry;
      }
    } else if (field === "default") {
      entry = {};
      defaultCredentials = entry;
    } else if (field === "macdef") {
      value();
      const end = /\n[\t \r]*\n/g;
      end.lastIndex = offset;
      offset = end.exec(contents) === null ? contents.length : end.lastIndex;
      entry = undefined;
    } else if (
      field === "login" ||
      field === "user" ||
      field === "password" ||
      field === "account"
    ) {
      const credential = value();
      if (entry && field !== "account") {
        entry[field === "user" ? "login" : field] = credential;
      }
    } else {
      throw new Error("Invalid .netrc file.");
    }
  }

  const credentials = machineCredentials ?? defaultCredentials;
  if (credentials?.login && credentials.password !== undefined) {
    const encoded = Buffer.from(
      `${credentials.login}:${credentials.password}`,
    ).toString("base64");
    if (credentials.password) {
      setSecret(credentials.password);
    }
    setSecret(encoded);
    log.debug(`Found .netrc credentials for ${origin}.`);
    return `Basic ${encoded}`;
  }
  return undefined;
}
