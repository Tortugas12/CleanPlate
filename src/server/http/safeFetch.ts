import { assertSafePublicUrl } from '@/server/extract/ssrf';

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const DEFAULT_ACCEPT_LANGUAGE = 'en-US,en;q=0.9';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const IMPERSONATE_RETRY_STATUSES = new Set([401, 403, 429, 503]);
const DEFAULT_MAX_REDIRECTS = 5;

export class SafeFetchUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeFetchUrlError';
  }
}

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxRedirects?: number;
  fetchFn?: typeof fetch;
  /** Skip initial assertSafePublicUrl when caller already validated the URL (redirect hops are still validated). */
  skipInitialValidation?: boolean;
  /** Force browser-TLS impersonation (impit) on the first attempt. */
  impersonate?: boolean;
  /** Optional override for impit fetch transport (primarily for unit tests). */
  impitFetchFn?: typeof fetch;
}

export interface SafeFetchResult {
  response: Response;
  finalUrl: URL;
}

interface ImpitClientLike {
  fetch: (
    url: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    },
  ) => Promise<Response>;
}

let impitClientPromise: Promise<ImpitClientLike | null> | null = null;

async function getImpitClient(): Promise<ImpitClientLike | null> {
  if (!impitClientPromise) {
    impitClientPromise = import('impit')
      .then(
        ({ Impit }) =>
          new Impit({
            browser: 'chrome',
            followRedirects: false,
          }) as unknown as ImpitClientLike,
      )
      .catch((err) => {
        console.warn(
          '[safeFetch] impit unavailable; falling back to standard fetch:',
          err instanceof Error ? err.message : String(err),
        );
        return null;
      });
  }
  return impitClientPromise;
}

function buildHeaders(
  customHeaders?: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  const presentLower = new Set<string>();
  let acceptHeader = '';

  if (customHeaders) {
    for (const [key, value] of Object.entries(customHeaders)) {
      const lower = key.toLowerCase();
      presentLower.add(lower);
      if (lower === 'accept') acceptHeader = value.toLowerCase();
      merged[key] = value;
    }
  }

  if (!presentLower.has('user-agent')) {
    merged['User-Agent'] = BROWSER_USER_AGENT;
  }
  if (!presentLower.has('accept-language')) {
    merged['Accept-Language'] = DEFAULT_ACCEPT_LANGUAGE;
  }

  const isImageRequest = acceptHeader.startsWith('image/');
  const isHtmlRequest =
    !acceptHeader ||
    acceptHeader.includes('text/html') ||
    acceptHeader.includes('application/xhtml');

  if (!presentLower.has('sec-fetch-dest')) {
    merged['Sec-Fetch-Dest'] = isImageRequest ? 'image' : 'document';
  }
  if (!presentLower.has('sec-fetch-mode')) {
    merged['Sec-Fetch-Mode'] = isImageRequest ? 'no-cors' : 'navigate';
  }
  if (!presentLower.has('sec-fetch-site')) {
    merged['Sec-Fetch-Site'] = isImageRequest ? 'cross-site' : 'none';
  }
  if (isHtmlRequest && !presentLower.has('upgrade-insecure-requests')) {
    merged['Upgrade-Insecure-Requests'] = '1';
  }

  return merged;
}

function buildSignal(
  timeoutMs?: number,
  externalSignal?: AbortSignal,
): AbortSignal | undefined {
  const timeoutSignal =
    typeof timeoutMs === 'number' && timeoutMs > 0
      ? AbortSignal.timeout(timeoutMs)
      : undefined;

  if (timeoutSignal && externalSignal) {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  return externalSignal ?? timeoutSignal;
}

async function validatePublicUrl(rawUrl: string): Promise<URL> {
  try {
    return await assertSafePublicUrl(rawUrl);
  } catch (err) {
    throw new SafeFetchUrlError(
      err instanceof Error ? err.message : 'Unsafe or invalid URL',
    );
  }
}

/**
 * SSRF-safe outbound HTTP fetch that validates the initial URL and every
 * manual 3xx redirect hop against `assertSafePublicUrl`, sets consistent
 * desktop browser headers, supports timeout + external AbortSignal, and
 * automatically retries blocked (401/403/429/503) responses via Chrome TLS
 * impersonation (`impit`).
 */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const {
    method = 'GET',
    headers: customHeaders,
    timeoutMs,
    signal: externalSignal,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    fetchFn = fetch,
    skipInitialValidation = false,
    impersonate = false,
    impitFetchFn,
  } = options;

  const headers = buildHeaders(customHeaders);
  const combinedSignal = buildSignal(timeoutMs, externalSignal);

  let currentUrl: URL;
  if (skipInitialValidation) {
    try {
      currentUrl = new URL(rawUrl);
    } catch {
      throw new SafeFetchUrlError('Invalid URL');
    }
  } else {
    currentUrl = await validatePublicUrl(rawUrl);
  }

  let currentMethod = method;
  let redirectCount = 0;
  let useImpersonation = impersonate;
  const canUseImpersonation = fetchFn === fetch || Boolean(impitFetchFn);

  const executeTransport = async (
    urlStr: string,
    viaImpit: boolean,
  ): Promise<Response | null> => {
    if (viaImpit) {
      if (impitFetchFn) {
        return impitFetchFn(urlStr, {
          method: currentMethod,
          headers,
          redirect: 'manual',
          ...(combinedSignal ? { signal: combinedSignal } : {}),
        });
      }
      const client = await getImpitClient();
      if (!client) return null;
      return client.fetch(urlStr, {
        method: currentMethod,
        headers,
        ...(combinedSignal ? { signal: combinedSignal } : {}),
      });
    }

    return fetchFn(urlStr, {
      method: currentMethod,
      headers,
      redirect: 'manual',
      ...(combinedSignal ? { signal: combinedSignal } : {}),
    });
  };

  while (true) {
    let response = await executeTransport(
      currentUrl.toString(),
      useImpersonation && canUseImpersonation,
    );

    // If impit was requested upfront but unavailable, fall back to standard fetch
    if (!response) {
      useImpersonation = false;
      response = (await executeTransport(currentUrl.toString(), false))!;
    }

    // Automatically fall back to impit Chrome TLS impersonation on bot-block status codes
    if (
      !useImpersonation &&
      canUseImpersonation &&
      IMPERSONATE_RETRY_STATUSES.has(response.status)
    ) {
      const impitResponse = await executeTransport(currentUrl.toString(), true).catch(
        (err) => {
          console.warn(
            `[safeFetch] impit retry failed for ${currentUrl.hostname}:`,
            err instanceof Error ? err.message : String(err),
          );
          return null;
        },
      );
      if (impitResponse) {
        await response.body?.cancel().catch(() => undefined);
        useImpersonation = true;
        response = impitResponse;
      }
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);

      if (!location) {
        return { response, finalUrl: currentUrl };
      }

      redirectCount += 1;
      if (redirectCount > maxRedirects) {
        throw new Error(`Too many redirects (max ${maxRedirects})`);
      }

      let resolvedNext: URL;
      try {
        resolvedNext = new URL(location, currentUrl);
      } catch {
        throw new SafeFetchUrlError('Invalid redirect location');
      }

      currentUrl = await validatePublicUrl(resolvedNext.toString());
      if (response.status === 303 && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
        currentMethod = 'GET';
      }
      continue;
    }

    // Also guard against custom fetchFn mocks that return a redirected final response.url
    if (response.url && response.url !== currentUrl.toString()) {
      try {
        currentUrl = await validatePublicUrl(response.url);
      } catch (err) {
        await response.body?.cancel().catch(() => undefined);
        throw err;
      }
    }

    return { response, finalUrl: currentUrl };
  }
}

/**
 * Streams a Response body as UTF-8 text up to `maxBytes`, optionally stopping
 * early as soon as `shouldStopEarly(accumulated)` returns `true`, and always
 * cancels the underlying stream reader in `finally`.
 */
export async function readBoundedText(
  response: Response,
  maxBytes: number,
  shouldStopEarly?: (accumulated: string) => boolean,
): Promise<string> {
  if (maxBytes <= 0) {
    await response.body?.cancel().catch(() => undefined);
    return '';
  }

  if (!response.body) {
    const full = await response.text();
    return full.slice(0, maxBytes);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let accumulated = '';
  let received = 0;

  try {
    while (received < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;

      const remaining = maxBytes - received;
      const slice =
        value.byteLength > remaining ? value.subarray(0, remaining) : value;
      accumulated += decoder.decode(slice, { stream: true });
      received += slice.byteLength;

      if (shouldStopEarly?.(accumulated)) {
        break;
      }
      if (received >= maxBytes) {
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  accumulated += decoder.decode();
  return accumulated;
}

/**
 * Streams a Response body as bytes up to `maxBytes`. Checks `Content-Length`
 * upfront when present and returns `null` if the response is empty or exceeds
 * `maxBytes`.
 */
export async function readBoundedBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (maxBytes <= 0) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
  }

  if (!response.body) {
    const arr = new Uint8Array(await response.arrayBuffer());
    if (arr.byteLength === 0 || arr.byteLength > maxBytes) return null;
    return arr;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  if (totalBytes === 0) return null;

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}
