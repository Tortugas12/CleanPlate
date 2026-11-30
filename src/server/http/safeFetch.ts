import { assertSafePublicUrl } from '@/server/extract/ssrf';

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const DEFAULT_ACCEPT_LANGUAGE = 'en-US,en;q=0.9';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const IMPERSONATE_RETRY_STATUSES = new Set([401, 402, 403, 429, 503]);
const FIREFOX_FALLBACK_STATUSES = new Set([402, 403]);
const FLARESOLVERR_RETRY_STATUSES = new Set([402, 403, 503]);
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_NETWORK_RETRY_DELAY_MS = 500;
const FLARESOLVERR_MAX_TIMEOUT_MS = 30_000;
const FLARESOLVERR_HTTP_TIMEOUT_MS = 35_000;

export type ImpitBrowserProfile = 'chrome' | 'firefox';

export class SafeFetchUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeFetchUrlError';
  }
}

function isAbortLikeError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'AbortError' || err.name === 'TimeoutError';
}

function extractCauseDetail(err: unknown): { code?: string; message?: string } {
  let current: unknown = err;
  let code: string | undefined;
  let message: string | undefined;

  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const rec = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (typeof rec.code === 'string' && rec.code.trim()) {
      code = rec.code.trim();
    }
    if (
      typeof rec.message === 'string' &&
      rec.message.trim() &&
      rec.message.trim().toLowerCase() !== 'fetch failed'
    ) {
      message = rec.message.trim();
    }
    if (!rec.cause) break;
    current = rec.cause;
  }

  return { code, message };
}

/**
 * Unwraps nested `err.cause` (`code` / `message`) so transient undici/socket/DNS
 * failures never surface to callers or the UI as an opaque `"fetch failed"` string.
 */
export function formatNetworkError(err: unknown): string {
  if (!(err instanceof Error)) {
    return typeof err === 'string' && err.trim()
      ? err.trim()
      : 'Network request failed';
  }

  const baseMsg = err.message.trim();
  const { code, message: causeMsg } = extractCauseDetail(err.cause ?? err);

  if (baseMsg.toLowerCase() === 'fetch failed' || !baseMsg) {
    if (code && causeMsg) {
      return causeMsg.includes(code)
        ? `Network error: ${causeMsg}`
        : `Network error (${code}): ${causeMsg}`;
    }
    if (code) {
      return `Network error (${code}): connection failed`;
    }
    if (causeMsg) {
      return `Network error: ${causeMsg}`;
    }
    return 'Network connection failed while fetching recipe';
  }

  if (code && !baseMsg.includes(code)) {
    return `${baseMsg} (${code})`;
  }
  return baseMsg;
}

async function waitWithSignal(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException('Aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error
          ? signal.reason
          : new DOMException('Aborted', 'AbortError'),
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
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
  /** Allow optional Tier 3 FlareSolverr fallback for HTML pages when FLARESOLVERR_URL is configured. */
  allowFlareSolverr?: boolean;
  /** Backoff delay (ms) before retrying a transient Tier 1 network error. Defaults to 500ms. */
  networkRetryDelayMs?: number;
  /** Optional override for impit fetch transport (primarily for unit tests). */
  impitFetchFn?: (
    url: string,
    init?: RequestInit,
    browser?: ImpitBrowserProfile,
  ) => Promise<Response>;
  /** Optional override for FlareSolverr POST transport (primarily for unit tests). */
  flareSolverrFetchFn?: typeof fetch;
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

const impitClientPromises: Partial<
  Record<ImpitBrowserProfile, Promise<ImpitClientLike | null>>
> = {};

async function getImpitClient(
  browser: ImpitBrowserProfile = 'chrome',
): Promise<ImpitClientLike | null> {
  if (!impitClientPromises[browser]) {
    impitClientPromises[browser] = import('impit')
      .then(
        ({ Impit }) =>
          new Impit({
            browser,
            followRedirects: false,
          }) as unknown as ImpitClientLike,
      )
      .catch((err) => {
        console.warn(
          `[safeFetch] impit (${browser}) unavailable; falling back to standard fetch:`,
          err instanceof Error ? err.message : String(err),
        );
        return null;
      });
  }
  return impitClientPromises[browser]!;
}

interface FlareSolverrPayload {
  status?: string;
  solution?: {
    url?: string;
    status?: number;
    response?: string;
  };
}

async function fetchViaFlareSolverr(
  targetUrl: URL,
  externalSignal: AbortSignal | undefined,
  flareSolverrFetchFn: typeof fetch,
): Promise<{ response: Response; finalUrl: URL } | null> {
  const baseUrl = process.env.FLARESOLVERR_URL?.trim();
  if (!baseUrl) return null;

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/v1`;
  const signal = buildSignal(FLARESOLVERR_HTTP_TIMEOUT_MS, externalSignal);

  const res = await flareSolverrFetchFn(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cmd: 'request.get',
      url: targetUrl.toString(),
      maxTimeout: FLARESOLVERR_MAX_TIMEOUT_MS,
    }),
    ...(signal ? { signal } : {}),
  });

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }

  const data = (await res.json().catch(() => null)) as FlareSolverrPayload | null;
  const html = data?.solution?.response;
  if (typeof html !== 'string' || html.length === 0) {
    return null;
  }

  let resolvedFinalUrl = targetUrl;
  if (typeof data?.solution?.url === 'string' && data.solution.url.trim()) {
    resolvedFinalUrl = await validatePublicUrl(data.solution.url.trim());
  }

  const upstreamStatus =
    typeof data?.solution?.status === 'number' &&
    data.solution.status >= 200 &&
    data.solution.status <= 599
      ? data.solution.status
      : 200;

  return {
    response: new Response(html, {
      status: upstreamStatus,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    }),
    finalUrl: resolvedFinalUrl,
  };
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
 * SSRF-safe 3-tier outbound HTTP fetch that validates the initial URL and every
 * manual 3xx redirect hop against `assertSafePublicUrl`, sets consistent
 * desktop browser headers, supports timeout + external AbortSignal, retries
 * blocked (401/402/403/429/503) responses via Chrome then Firefox TLS
 * impersonation (`impit`), and optionally falls back to self-hosted
 * FlareSolverr (`FLARESOLVERR_URL`) for JS-challenged HTML recipe pages.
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
    allowFlareSolverr = false,
    networkRetryDelayMs = DEFAULT_NETWORK_RETRY_DELAY_MS,
    impitFetchFn,
    flareSolverrFetchFn = fetch,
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
  let activeImpitBrowser: ImpitBrowserProfile | null = impersonate
    ? 'chrome'
    : null;
  const canUseImpersonation = fetchFn === fetch || Boolean(impitFetchFn);

  const executeTransport = async (
    urlStr: string,
    impitBrowser: ImpitBrowserProfile | null,
  ): Promise<Response | null> => {
    if (impitBrowser) {
      if (impitFetchFn) {
        return impitFetchFn(
          urlStr,
          {
            method: currentMethod,
            headers,
            redirect: 'manual',
            ...(combinedSignal ? { signal: combinedSignal } : {}),
          },
          impitBrowser,
        );
      }
      const client = await getImpitClient(impitBrowser);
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

  const executeWithNetworkResilience = async (
    urlStr: string,
  ): Promise<Response> => {
    const requestedBrowser = canUseImpersonation ? activeImpitBrowser : null;

    const attemptPrimary = async (): Promise<Response> => {
      const res = await executeTransport(urlStr, requestedBrowser);
      if (res) return res;
      activeImpitBrowser = null;
      const fallback = await executeTransport(urlStr, null);
      if (!fallback) {
        throw new Error('HTTP transport unavailable');
      }
      return fallback;
    };

    try {
      return await attemptPrimary();
    } catch (firstErr) {
      if (
        isAbortLikeError(firstErr) ||
        combinedSignal?.aborted ||
        firstErr instanceof SafeFetchUrlError
      ) {
        throw firstErr;
      }

      console.warn(
        `[safeFetch] Tier 1 network error for ${currentUrl.hostname}: ${formatNetworkError(firstErr)}; retrying once…`,
      );

      await waitWithSignal(networkRetryDelayMs, combinedSignal);

      try {
        return await attemptPrimary();
      } catch (secondErr) {
        if (
          isAbortLikeError(secondErr) ||
          combinedSignal?.aborted ||
          secondErr instanceof SafeFetchUrlError
        ) {
          throw secondErr;
        }

        // Fall through to Tier 2 impit (Chrome) when standard fetch failed twice
        if (activeImpitBrowser === null && canUseImpersonation) {
          try {
            const impitRes = await executeTransport(urlStr, 'chrome');
            if (impitRes) {
              activeImpitBrowser = 'chrome';
              return impitRes;
            }
          } catch (impitErr) {
            if (isAbortLikeError(impitErr) || combinedSignal?.aborted) {
              throw impitErr;
            }
            console.warn(
              `[safeFetch] Tier 2 impit (chrome) network fallback failed for ${currentUrl.hostname}: ${formatNetworkError(impitErr)}`,
            );
            throw new Error(formatNetworkError(impitErr), { cause: impitErr });
          }
        }

        throw new Error(formatNetworkError(secondErr), { cause: secondErr });
      }
    }
  };

  while (true) {
    let response = await executeWithNetworkResilience(currentUrl.toString());

    // Tier 2a: Automatically fall back to impit Chrome TLS impersonation on bot-block status codes
    if (
      activeImpitBrowser === null &&
      canUseImpersonation &&
      IMPERSONATE_RETRY_STATUSES.has(response.status)
    ) {
      const chromeResponse = await executeTransport(
        currentUrl.toString(),
        'chrome',
      ).catch((err) => {
        console.warn(
          `[safeFetch] impit (chrome) retry failed for ${currentUrl.hostname}:`,
          err instanceof Error ? err.message : String(err),
        );
        return null;
      });
      if (chromeResponse) {
        await response.body?.cancel().catch(() => undefined);
        activeImpitBrowser = 'chrome';
        response = chromeResponse;
      }
    }

    // Tier 2b: If Chrome impersonation still receives 402/403, retry once with Firefox profile
    if (
      activeImpitBrowser === 'chrome' &&
      canUseImpersonation &&
      FIREFOX_FALLBACK_STATUSES.has(response.status)
    ) {
      const firefoxResponse = await executeTransport(
        currentUrl.toString(),
        'firefox',
      ).catch((err) => {
        console.warn(
          `[safeFetch] impit (firefox) retry failed for ${currentUrl.hostname}:`,
          err instanceof Error ? err.message : String(err),
        );
        return null;
      });
      if (firefoxResponse) {
        await response.body?.cancel().catch(() => undefined);
        activeImpitBrowser = 'firefox';
        response = firefoxResponse;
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

    // Tier 3: Optional FlareSolverr fallback for JS-challenged HTML recipe pages
    if (
      allowFlareSolverr &&
      currentMethod === 'GET' &&
      FLARESOLVERR_RETRY_STATUSES.has(response.status) &&
      process.env.FLARESOLVERR_URL?.trim()
    ) {
      try {
        const solved = await fetchViaFlareSolverr(
          currentUrl,
          externalSignal,
          flareSolverrFetchFn,
        );
        if (solved) {
          await response.body?.cancel().catch(() => undefined);
          return solved;
        }
      } catch (err) {
        if (err instanceof SafeFetchUrlError) {
          await response.body?.cancel().catch(() => undefined);
          throw err;
        }
        console.warn(
          `[safeFetch] FlareSolverr fallback failed for ${currentUrl.hostname}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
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
