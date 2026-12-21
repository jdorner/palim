/**
 * Creates a random ID. `crypto.randomUUID` is missing when the portal is opened
 * over plain HTTP, e.g. from a phone in the local network.
 *
 * @returns 32 hexadecimal characters
 */
export function randomId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
