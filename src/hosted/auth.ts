import { ALL_SERVICES, DEFAULT_TIMEZONE, defaultWritePermissions } from "../config.js";
import { findConnected, isPass } from "./connect.js";
import { extractBearerToken, hashToken, timingSafeEqualHex } from "./token.js";
import type { KvLike, StoredUser, UserStore } from "./types.js";

export async function findUserByToken(store: UserStore, token: string): Promise<StoredUser | null> {
  const incomingHash = await hashToken(token);
  const users = await store.list();
  let matched: StoredUser | null = null;
  for (const user of users) {
    if (user.revokedAt !== null) {
      continue;
    }
    if (timingSafeEqualHex(user.tokenHash, incomingHash)) {
      matched = user;
    }
  }
  return matched;
}

/** Who is asking, and the app-specific password they brought themselves, when they did. */
export type SignedIn = { ok: true; user: StoredUser; appPassword?: string };

/**
 * A caller that keeps the app-specific password itself, such as Executor, sends it with every
 * request as Basic credentials. Nothing about it is kept here. Only the addresses the operator
 * listed get in, so the server is no open door to Apple for strangers.
 */
async function bringsPassword(header: string, emails: readonly string[]): Promise<SignedIn | null> {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/iu.exec(header.trim());
  if (!match) {
    return null;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(match[1]!), (c) => c.charCodeAt(0)),
    );
  } catch {
    return null;
  }
  const cut = text.indexOf(":");
  const email = text.slice(0, cut).trim().toLowerCase();
  const appPassword = text.slice(cut + 1).trim();
  if (cut < 1 || !appPassword || !emails.includes(email)) {
    return null;
  }
  return {
    ok: true,
    appPassword,
    user: {
      id: "basic",
      email,
      tokenHash: await hashToken(email),
      encryptedAppPassword: "",
      services: [...ALL_SERVICES],
      timezone: DEFAULT_TIMEZONE,
      permissions: defaultWritePermissions(),
      createdAt: 0,
      updatedAt: 0,
      revokedAt: null,
    },
  };
}

export function parseEmails(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

export async function authenticateRequest(
  request: Request,
  store: UserStore,
  emails: readonly string[] = [],
  connected?: KvLike,
): Promise<SignedIn | { ok: false; status: number; error: string }> {
  const header = request.headers.get("authorization");
  if (emails.length > 0 && header && /^Basic\s/iu.test(header)) {
    const signedIn = await bringsPassword(header, emails);
    return signedIn ?? { ok: false, status: 401, error: "This iCloud account is not let in here." };
  }
  const token = extractBearerToken(request.headers.get("authorization"));
  if (!token) {
    return { ok: false, status: 401, error: "Missing Authorization Bearer token." };
  }
  const user =
    connected && isPass(token)
      ? await findConnected(connected, token)
      : await findUserByToken(store, token);
  if (!user) {
    return { ok: false, status: 401, error: "Invalid or revoked bearer token." };
  }
  return { ok: true, user };
}
