import {
  EnvHttpProxyAgent,
  type RequestInit,
  fetch as undiciFetch,
} from "undici";

export class HttpsRequiredError extends Error {
  constructor() {
    super("The request URL and all redirects must use HTTPS.");
  }
}

export const fetch = async (
  url: string,
  {
    dispatcher = new EnvHttpProxyAgent(),
    httpsOnly = false,
    ...opts
  }: RequestInit & { httpsOnly?: boolean },
) => {
  // Merge timeout signal with any existing signal from opts
  const timeoutSignal = AbortSignal.timeout(5_000);
  const existingSignal = opts.signal;
  const mergedSignal = existingSignal
    ? AbortSignal.any([timeoutSignal, existingSignal])
    : timeoutSignal;

  // Undici dispatches every redirect hop, after applying its redirect policy.
  const guardedDispatcher = httpsOnly
    ? dispatcher.compose((dispatch) => (request, handler) => {
        if (!request.origin || new URL(request.origin).protocol !== "https:") {
          throw new HttpsRequiredError();
        }
        return dispatch(request, handler);
      })
    : dispatcher;

  try {
    return await undiciFetch(url, {
      ...opts,
      dispatcher: guardedDispatcher,
      signal: mergedSignal,
    });
  } catch (error) {
    if (error instanceof Error && error.cause instanceof HttpsRequiredError) {
      throw error.cause;
    }
    throw error;
  }
};
