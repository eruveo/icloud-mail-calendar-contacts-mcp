import {
  applyReadOnly,
  buildConfig,
  defaultWritePermissions,
  type IcloudConfig,
} from "../config.js";
import { SIGN_IN } from "../dav/http.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { page, type Problem, sentPage } from "./connect-page.js";
import { structuredLog } from "./log.js";
import { TokenRateLimiter } from "./rate-limit.js";
import { generateBearerToken, hashToken, timingSafeEqualHex } from "./token.js";
import type { KvLike, StoredUser } from "./types.js";

/**
 * Connecting an app without the app ever seeing the password. The app sends the person to
 * `/connect` here, they paste an app-specific password on this server's own page, it is tried at
 * Apple and kept locked, and the app gets a pass of its own: first a code through the browser,
 * then the pass itself for that code and a secret only the app knows (PKCE).
 */
export interface Connect {
  kv: KvLike;
  /** The apps people may be sent back to: a name and a whole address. None means no `/connect`. */
  apps: readonly App[];
  /**
   * Asks the app whether it sent this person. Without it anybody could keep a password here and
   * use the server as their own. The app decides who may.
   */
  vouches: (ask: Pick<Ask, "returnTo" | "state" | "challenge">) => Promise<boolean>;
  /** Asks Apple for the calendars once. Throws when the password is refused. */
  tryOut: (config: IcloudConfig) => Promise<unknown>;
  hostEnv?: NodeJS.ProcessEnv;
  now?: () => number;
}

export interface App {
  name: string;
  url: string;
}

/** `Name=https://…`, more of them after a comma. Without a name the page shows the host. */
export function parseApps(raw: string | undefined): App[] {
  return (raw ?? "").split(",").flatMap((one) => {
    const [, name, url] = /^\s*(?:([^=:/]+)=)?(https?:\/\/\S+)\s*$/u.exec(one) ?? [];
    return url ? [{ name: name?.trim() ?? new URL(url).host, url }] : [];
  });
}

type Connected = StoredUser & { /** Until the app fetched its pass. */ waitsUntil: number | null };

/** The page says the app reads, so that is all it can do. */
const MAY = applyReadOnly({ ...defaultWritePermissions(), readOnly: true });
const PREFIX = "connected:";
/** How long somebody has to come back to the app. */
const WAIT = 10 * 60_000;
const PASS = /^icp_([\w-]{20,60})\.[\w-]{20,60}$/u;
/** What Apple makes: four times four letters. Anybody's own password never looks like this. */
const APP_PASSWORD = /^[a-z]{4}(?:-?[a-z]{4}){3}$/iu;

const tries = new TokenRateLimiter(10, WAIT);
const exchanges = new TokenRateLimiter(30, WAIT);
const who = (request: Request) => request.headers.get("cf-connecting-ip") ?? "here";

const headers = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "content-type": "application/json; charset=utf-8" },
  });
const html = (status: number, body: string) =>
  new Response(body, {
    status,
    headers: {
      ...headers,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      // With "no-referrer" the form would say it comes from nowhere, and it is asked below.
      "referrer-policy": "same-origin",
      "strict-transport-security": "max-age=31536000",
    },
  });

async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}

export interface Ask {
  returnTo: string;
  state: string;
  challenge: string;
  lang: "cs" | "en";
  app: string;
}

function askOf(from: URLSearchParams | FormData, connect: Connect): Ask | null {
  const get = (name: string) => String(from.get(name) ?? "");
  const app = connect.apps.find((one) => one.url === get("return_to"));
  if (!app) return null;
  const ask = {
    app: app.name,
    returnTo: app.url,
    state: get("state"),
    challenge: get("challenge"),
    lang: get("lang") === "cs" ? ("cs" as const) : ("en" as const),
  };
  const good =
    /^[\w.-]{16,200}$/u.test(ask.state) &&
    /^[\w-]{43}$/u.test(ask.challenge);
  return good ? ask : null;
}

/** `POST <return_to>/check` with the state and the challenge: 200 is a yes, 403 a no. */
export async function appVouches(
  { returnTo, state, challenge }: Pick<Ask, "returnTo" | "state" | "challenge">,
  ask: typeof fetch = fetch,
): Promise<boolean> {
  const at = new URL(returnTo);
  at.pathname = `${at.pathname.replace(/\/$/u, "")}/check`;
  const res = await ask(at.href, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state, challenge }),
    // A redirect is no answer, and falls out below. Workers refuse to send with "error" here.
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok && res.status !== 403) throw new Error(`The app answered ${res.status}.`);
  return res.ok;
}

export async function handleConnect(
  request: Request,
  connect: Connect,
  key: CryptoKey,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (connect.apps.length === 0) return null;
  if (url.pathname === "/connect/token" && request.method === "POST") {
    return exchange(request, connect, key);
  }
  if (url.pathname !== "/connect") return null;
  if (request.method === "GET") {
    const ask = askOf(url.searchParams, connect);
    return ask ? html(200, page(ask)) : json(400, { error: "Start again from the app." });
  }
  if (request.method === "POST") return paste(request, url, connect, key);
  if (request.method === "DELETE") return forget(request, connect);
  return json(405, { error: "Method not allowed." });
}

async function paste(request: Request, url: URL, connect: Connect, key: CryptoKey) {
  if (request.headers.get("origin") !== url.origin) {
    return json(403, { error: "This form is only for the page it is on." });
  }
  if (Number(request.headers.get("content-length") ?? 0) > 10_000) {
    return json(413, { error: "Request body too large." });
  }
  const form = await request.formData();
  const ask = askOf(form, connect);
  if (!ask) return json(400, { error: "Start again from the app." });
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const appPassword = String(form.get("password") ?? "").replace(/\s/gu, "");
  const again = (status: number, problem: Problem) => html(status, page({ ...ask, email, problem }));

  if (!tries.allow(who(request))) return again(429, "wait");
  // Somebody's real password isn't sent anywhere, and isn't kept.
  if (!email.includes("@") || !APP_PASSWORD.test(appPassword)) return again(400, "shape");
  const sent = await connect.vouches(ask).catch(() => null);
  if (!sent) return sent === null ? again(502, "away") : again(403, "unknown");
  try {
    await connect.tryOut(
      buildConfig({
        email,
        appPassword,
        services: ["calendar"],
        permissions: MAY,
        allowFileAttachments: false,
        env: connect.hostEnv,
      }),
    );
  } catch (error) {
    const refused = error instanceof Error && error.message.includes(SIGN_IN);
    structuredLog("connect_failed", { refused });
    return refused ? again(403, "refused") : again(502, "away");
  }

  // Always a new record: the places Cloudflare runs in may know an old one for a minute more.
  const now = (connect.now ?? Date.now)();
  const id = generateBearerToken();
  const pass = `icp_${id}.${generateBearerToken()}`;
  const user: Connected = {
    id,
    email,
    tokenHash: await hashToken(pass),
    encryptedAppPassword: await encryptSecret(appPassword, key),
    services: ["calendar"],
    timezone: "UTC",
    permissions: MAY,
    createdAt: now,
    updatedAt: now,
    revokedAt: null,
    waitsUntil: now + WAIT,
  };
  await connect.kv.put(PREFIX + id, JSON.stringify(user), WAIT / 1000);
  const code = await encryptSecret(
    JSON.stringify({ id, pass, challenge: ask.challenge, until: now + WAIT }),
    key,
  );
  const back = new URL(ask.returnTo);
  back.searchParams.set("state", ask.state);
  back.searchParams.set("code", code);
  return html(200, sentPage(ask.lang, back.toString()));
}

async function exchange(request: Request, connect: Connect, key: CryptoKey) {
  if (!exchanges.allow(who(request))) return json(429, { error: "Rate limit exceeded." });
  const gone = json(400, { error: "This code ran out. Start again from the app." });
  try {
    const { code, verifier } = (await request.json()) as { code: string; verifier: string };
    const said = JSON.parse(await decryptSecret(code, key)) as {
      id: string;
      pass: string;
      challenge: string;
      until: number;
    };
    const now = (connect.now ?? Date.now)();
    if (said.until < now || (await challengeOf(verifier)) !== said.challenge) return gone;
    const raw = await connect.kv.get(PREFIX + said.id);
    // Written a moment ago on another continent: the app asks again.
    if (!raw) return json(503, { error: "Not here yet. Ask again in a second." });
    const user = JSON.parse(raw) as Connected;
    if (user.waitsUntil === null) return gone;
    await connect.kv.put(
      PREFIX + said.id,
      JSON.stringify({ ...user, waitsUntil: null, updatedAt: now }),
    );
    return json(200, { pass: said.pass });
  } catch {
    return gone;
  }
}

/** The app was told to stop: the password goes. */
async function forget(request: Request, connect: Connect) {
  const user = await findConnected(connect.kv, passOf(request));
  if (user) await connect.kv.delete(PREFIX + user.id);
  return user ? json(200, { ok: true }) : json(401, { error: "Nobody is connected with this." });
}

const passOf = (request: Request) =>
  /^Bearer\s+(\S+)$/iu.exec(request.headers.get("authorization")?.trim() ?? "")?.[1] ?? "";

/** Whose pass this is, once the app has fetched it. */
export async function findConnected(kv: KvLike, pass: string): Promise<StoredUser | null> {
  const id = PASS.exec(pass)?.[1];
  const raw = id ? await kv.get(PREFIX + id) : null;
  if (!raw) return null;
  const user = JSON.parse(raw) as Connected;
  const same = timingSafeEqualHex(user.tokenHash, await hashToken(pass));
  // What an app may do is decided here, not by what was written down when it was connected.
  return same && user.waitsUntil === null ? { ...user, permissions: MAY } : null;
}

/** Whether a pass is one of these, so that nobody looks for it among the other users. */
export const isPass = (token: string) => PASS.test(token);
