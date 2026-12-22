/**
 * Authenticated client for the Palim API: JSON requests and file uploads with progress.
 *
 * Sends the stored bearer token, maps errors to {@link ApiError}, and signs
 * the user out on 401.
 *
 * @module
 */

import type { FormError } from "$shared/forms";
import { apiUrl } from "./config";

const TOKEN_KEY = "palim.portal.token";

/** Called when the server rejects the token (set by the auth store). */
let onUnauthorized: (() => void) | null = null;

/**
 * Registers the handler for rejected tokens.
 *
 * @param fn - Called on any 401 response
 */
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

/** Reads the stored token. */
export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** Stores or clears the token. */
export function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage unavailable (private mode): the session lasts until reload.
  }
}

/** A failed API call. */
export class ApiError extends Error {
  /**
   * @param status - HTTP status (0 for network errors)
   * @param message - Server error message or a generic one
   * @param details - Refused form values, when the server sent them
   * @param code - Machine-readable reason, when the server sent one
   */
  constructor(
    readonly status: number,
    message: string,
    readonly details?: FormError[],
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Parses a response body and maps failures to {@link ApiError}. */
function readResponse<T>(path: string, status: number, text: string): T {
  let data: (T & { error?: string; details?: FormError[]; code?: string }) | null = null;
  try {
    data = JSON.parse(text);
  } catch {
    // Not JSON (e.g. an error page of a proxy): only the status counts.
  }
  if (status < 200 || status >= 300) {
    if (status === 401 && path !== "/api/auth/login") onUnauthorized?.();
    throw new ApiError(status, data?.error ?? `Request failed (${status})`, data?.details, data?.code);
  }
  return data as T;
}

/**
 * Performs an authenticated request and parses the JSON response.
 *
 * @param path - API path
 * @param init - Method and JSON body
 * @returns The parsed response body
 * @throws {ApiError} for non-2xx responses and network failures
 */
export async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  let status: number;
  let text: string;
  try {
    const res = await fetch(apiUrl(path), {
      method: init.method ?? "GET",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    status = res.status;
    text = await res.text();
  } catch (err) {
    throw new ApiError(0, err instanceof Error ? err.message : "Network error");
  }
  return readResponse<T>(path, status, text);
}

/**
 * Posts a multipart form (a file upload) and parses the JSON response.
 *
 * Uses `XMLHttpRequest` because `fetch` does not report upload progress.
 *
 * @param path - API path
 * @param form - The form data; the browser sets the multipart content type
 * @param options - `onProgress` gets the sent share (0 to 1), `signal` aborts the upload
 * @returns The parsed response body
 * @throws {ApiError} for non-2xx responses, network failures, and aborted uploads
 */
export function upload<T>(
  path: string,
  form: FormData,
  options: { onProgress?: (share: number) => void; signal?: AbortSignal } = {},
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const token = getToken();
    xhr.open("POST", apiUrl(path));
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) options.onProgress?.(event.loaded / event.total);
    };
    xhr.onerror = () => reject(new ApiError(0, "Network error"));
    xhr.onabort = () => reject(new ApiError(0, "Aborted"));
    xhr.onload = () => {
      try {
        resolve(readResponse<T>(path, xhr.status, xhr.responseText));
      } catch (err) {
        reject(err);
      }
    };
    options.signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(form);
  });
}

/**
 * Fetches a file with the stored token.
 *
 * @param path - API path
 * @returns The file
 * @throws {ApiError} for non-2xx responses (with the server's message) and network failures
 */
export async function fetchFile(path: string): Promise<Blob> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch (err) {
    throw new ApiError(0, err instanceof Error ? err.message : "Network error");
  }
  if (!res.ok) readResponse(path, res.status, await res.text());
  return res.blob();
}
