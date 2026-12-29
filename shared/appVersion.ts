/** Version of the running Palim backend, sent to operators with `GET /api/auth/me`. */
export interface AppVersion {
  /** Version from the root `package.json`. */
  number: string;
  /** Short commit hash the backend runs from, or null when unknown. */
  commit: string | null;
}

/**
 * Formats a version for display, e.g. `0.1.0 (13664cd)`.
 *
 * @param version - The version to format
 * @returns The version number, followed by the commit when known
 */
export function formatAppVersion(version: AppVersion): string {
  return version.commit ? `${version.number} (${version.commit})` : version.number;
}
