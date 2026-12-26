import { describe, expect, it } from "vitest";
import { buildConfig } from "../src/config.js";
import { type Connect, appVouches, parseApps } from "../src/hosted/connect.js";
import { importEncryptionKey } from "../src/hosted/crypto.js";
import { handleFetch, type HostedRuntime } from "../src/hosted/http.js";
import { KvUserStore, MemoryKv } from "../src/hosted/kv-store.js";
import { TokenRateLimiter } from "../src/hosted/rate-limit.js";
import { createDavApp } from "../src/mcp/dav-app.js";

const HERE = "https://icloud.test";
const BACK = "https://app.test/connect/icloud";
const GOOD = "abcd-efgh-ijkl-mnop";
const VERIFIER = "a-secret-only-the-app-knows-0123456789-0123456789";
let visitor = 0;

async function challenge(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Buffer.from(digest).toString("base64url");
}

async function world(more: Partial<Connect> = {}) {
  const kv = new MemoryKv();
  const tried: string[] = [];
  const asked: Array<ReturnType<typeof buildConfig>> = [];
  const clock = { now: 1_800_000_000_000 };
  const runtime: HostedRuntime = {
    store: new KvUserStore(kv),
    encryptionKey: await importEncryptionKey("ab".repeat(32)),
    createApp: (config) => {
      asked.push(config);
      return createDavApp({ config });
    },
    mailSupported: false,
    platform: "test",
    rateLimiter: new TokenRateLimiter(100, 60_000),
    maxBodyBytes: 100_000,
    stateless: true,
    connect: {
      kv,
      apps: [{ name: "Planner", url: BACK }],
      vouches: async ({ state }) => state === "somebody.0123456789abcdef",
      now: () => clock.now,
      tryOut: async (config) => {
        tried.push(config.appPassword);
        if (config.appPassword !== GOOD) throw new Error("ICLOUD_SIGN_IN: refused");
      },
      ...more,
    },
  };
  const ip = `10.0.0.${++visitor}`;
  const ask = (path: string, init: RequestInit = {}) =>
    handleFetch(
      new Request(HERE + path, {
        ...init,
        headers: { "cf-connecting-ip": ip, ...(init.headers as Record<string, string>) },
      }),
      runtime,
    );
  const start = { return_to: BACK, state: "somebody.0123456789abcdef", challenge: await challenge(VERIFIER) };
  const paste = (fields: Record<string, string> = {}, origin = HERE) =>
    ask("/connect", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ ...start, email: "ada@icloud.com", password: GOOD, ...fields }),
    });
  /** Where the page sends the person, read from the page itself. */
  const backFrom = async (res: Response) => {
    const url = /content="0;url=([^"]+)"/u.exec(await res.text())![1]!;
    return new URL(url.replace(/&#(\d+);/gu, (_, n) => String.fromCharCode(Number(n))));
  };
  const fetchPass = (code: string, verifier = VERIFIER) =>
    ask("/connect/token", { method: "POST", body: JSON.stringify({ code, verifier }) });
  const use = (pass: string) =>
    ask("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${pass}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
  return { kv, tried, asked, clock, ask, start, paste, backFrom, fetchPass, use };
}

describe("connecting an app on this server's own page", () => {
  it("gives the app a pass that only reads, and never the password", async () => {
    const w = await world();
    const page = await w.ask(`/connect?${new URLSearchParams({ ...w.start, lang: "cs" })}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(await page.text()).toContain("Planner jen čte vaše kalendáře");

    const back = await w.backFrom(await w.paste());
    expect(back.origin + back.pathname).toBe(BACK);
    expect(back.searchParams.get("state")).toBe(w.start.state);
    expect(back.toString()).not.toContain(GOOD);
    const { pass } = (await (await w.fetchPass(back.searchParams.get("code")!)).json()) as { pass: string };
    // One request is enough: no greeting first.
    const answer = await w.use(pass);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("read_agenda");
    expect(w.asked.at(-1)).toMatchObject({ email: "ada@icloud.com", appPassword: GOOD, permissions: { readOnly: true } });
    // Locked, and the pass itself isn't written down.
    for (const key of await w.kv.list("")) {
      const kept = await w.kv.get(key);
      expect(kept).not.toContain(GOOD);
      expect(kept).not.toContain(pass);
    }
  });

  it("forgets the password when the app stops", async () => {
    const w = await world();
    const back = await w.backFrom(await w.paste());
    const { pass } = (await (await w.fetchPass(back.searchParams.get("code")!)).json()) as { pass: string };
    const headers = { authorization: `Bearer ${pass}` };
    expect((await w.ask("/connect", { method: "DELETE", headers })).status).toBe(200);
    expect(await w.kv.list("connected:")).toEqual([]);
    expect((await w.use(pass)).status).toBe(401);
    expect((await w.ask("/connect", { method: "DELETE", headers })).status).toBe(401);
  });

  it("takes a code once, in time, and only from whoever started", async () => {
    const w = await world();
    const code = (await w.backFrom(await w.paste())).searchParams.get("code")!;
    expect((await w.fetchPass(code, "somebody else")).status).toBe(400);
    expect((await w.fetchPass("v1:nonsense")).status).toBe(400);
    expect((await w.fetchPass(code)).status).toBe(200);
    expect((await w.fetchPass(code)).status).toBe(400);
    const late = (await w.backFrom(await w.paste())).searchParams.get("code")!;
    w.clock.now += 11 * 60_000;
    expect((await w.fetchPass(late)).status).toBe(400);
  });

  it("sends nobody's usual password anywhere", async () => {
    const w = await world();
    const page = await w.paste({ password: "Summer-holiday-2026!" });
    expect(page.status).toBe(400);
    const text = await page.text();
    expect(text).toContain("isn’t an app-specific password");
    expect(text).not.toContain("Summer");
    expect(w.tried).toEqual([]);
    expect(await w.kv.list("")).toEqual([]);
  });

  it("says when Apple refuses, and stops somebody who guesses", async () => {
    const w = await world();
    const wrong = { password: "wron-gwro-ngwr-ongw" };
    expect(await (await w.paste(wrong)).text()).toContain("Apple didn’t accept it");
    for (let n = 0; n < 9; n += 1) await w.paste(wrong);
    expect((await w.paste()).status).toBe(429);
    expect(w.tried).toHaveLength(10);
  });

  it("goes back only to an app on the list, and takes the form only from its own page", async () => {
    const w = await world();
    const other = new URLSearchParams({ ...w.start, return_to: "https://evil.test/connect/icloud" });
    expect((await w.ask(`/connect?${other}`)).status).toBe(400);
    expect((await w.paste({ return_to: "https://evil.test/connect/icloud" })).status).toBe(400);
    expect((await w.paste({}, "https://evil.test")).status).toBe(403);
    expect(w.tried).toEqual([]);
    const shut = await world({ apps: [] });
    expect((await shut.ask(`/connect?${new URLSearchParams(shut.start)}`)).status).toBe(404);
  });

  it("reads the list of apps, with a name or without", () => {
    expect(parseApps(` Planner=${BACK}, https://other.test/a?b=c ,nonsense,`)).toEqual([
      { name: "Planner", url: BACK },
      { name: "other.test", url: "https://other.test/a?b=c" },
    ]);
    expect(parseApps(undefined)).toEqual([]);
  });

  it("keeps nothing for somebody the app did not send, and asks Apple nothing", async () => {
    const w = await world();
    expect((await w.paste({ state: "stranger.0123456789abcdef" })).status).toBe(403);
    expect(w.tried).toEqual([]);
    const silent = await world({ vouches: () => Promise.reject(new Error("no answer")) });
    expect((await silent.paste()).status).toBe(502);
    expect(silent.tried).toEqual([]);
  });

  it("asks the app at its own address, with the state and the challenge", async () => {
    const seen: string[] = [];
    const says = (status: number) => async (url: unknown, init?: RequestInit) => {
      seen.push(`${String(url)} ${String(init?.body)}`);
      return new Response(null, { status });
    };
    const ask = { returnTo: BACK, state: "s", challenge: "c" };
    expect(await appVouches(ask, says(200))).toBe(true);
    expect(await appVouches(ask, says(403))).toBe(false);
    await expect(appVouches(ask, says(500))).rejects.toThrow();
    await expect(appVouches(ask, says(302))).rejects.toThrow();
    expect(seen[0]).toBe(`${BACK}/check {"state":"s","challenge":"c"}`);
    // An address with a query keeps it, behind the path.
    await appVouches({ ...ask, returnTo: "https://app.test/back?team=1" }, says(200));
    expect(seen.at(-1)).toMatch(/^https:\/\/app\.test\/back\/check\?team=1 /u);
  });

  it("writes what somebody typed as text, not as a part of the page", async () => {
    const w = await world();
    const text = await (await w.paste({ email: `"><img src=x>@a`, password: "x" })).text();
    expect(text).not.toContain("<img");
  });
});
