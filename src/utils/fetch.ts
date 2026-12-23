import {
  type Dispatcher,
  EnvHttpProxyAgent,
  fetch as undiciFetch,
} from "undici";
import type { AuthProvider } from "../download/auth";
import * as log from "./logging";

export class HttpsRequiredError extends Error {
  constructor() {
    super("The request URL and all redirects must use HTTPS.");
  }
}

export async function fetch(
  url: string,
  {
    authProvider,
    dispatcher = new EnvHttpProxyAgent(),
  }: { authProvider?: AuthProvider; dispatcher?: Dispatcher },
) {
  // Archive-only authentication also requires a trusted manifest.
  if (authProvider) {
    if (new URL(url).protocol !== "https:") {
      throw new HttpsRequiredError();
    }
    dispatcher = dispatcher.compose((dispatch) => (request, handler) => {
      if (!request.origin || new URL(request.origin).protocol !== "https:") {
        throw new HttpsRequiredError();
      }
      return dispatch(request, handler);
    });
  }

  const authorization = authProvider?.(url);
  if (authorization) {
    log.debug(`Using an Authorization header for ${new URL(url).origin}.`);
  }
  try {
    return await undiciFetch(url, {
      dispatcher,
      headers: authorization ? { authorization } : undefined,
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    if (error instanceof Error && error.cause instanceof HttpsRequiredError) {
      throw error.cause;
    }
    throw error;
  }
}
