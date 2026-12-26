import { CalendarService } from "./calendar/service.js";
import { DavClient } from "./dav/client.js";
import { createDavFetch } from "./dav/http.js";
import { parseEmails } from "./hosted/auth.js";
import { appVouches, parseApps } from "./hosted/connect.js";
import { importEncryptionKey } from "./hosted/crypto.js";
import { handleFetch, defaultMaxBodyBytes, type HostedRuntime } from "./hosted/http.js";
import { cloudflareKv, KvUserStore } from "./hosted/kv-store.js";
import { TokenRateLimiter } from "./hosted/rate-limit.js";
import { createApp } from "./server.js";

export interface WorkerEnv {
  USERS: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
    delete(key: string): Promise<void>;
    list(options: { prefix: string }): Promise<{ keys: Array<{ name: string }> }>;
  };
  ICLOUD_MCP_ENCRYPTION_KEY: string;
  ICLOUD_MCP_RATE_LIMIT?: string;
  ICLOUD_MCP_RATE_WINDOW_MS?: string;
  ICLOUD_MCP_MAX_BODY_BYTES?: string;
  /** Comma-separated iCloud addresses that may bring their own app-specific password. */
  ICLOUD_MCP_EMAILS?: string;
  /**
   * Comma-separated apps that may send people to `/connect` and get them back at their address,
   * for example Planner=https://example.com/connect/icloud. Without it there is no `/connect`.
   */
  ICLOUD_MCP_APPS?: string;
  /** Another calendar server, for trying this without Apple. */
  ICLOUD_CALDAV_URL?: string;
}

const limiter = new TokenRateLimiter(60, 60_000);
let cached: { key: string; runtime: HostedRuntime } | undefined;

async function runtimeFromEnv(env: WorkerEnv): Promise<HostedRuntime> {
  if (cached && cached.key === env.ICLOUD_MCP_ENCRYPTION_KEY) {
    return cached.runtime;
  }
  const maxBody = Number.parseInt(env.ICLOUD_MCP_MAX_BODY_BYTES ?? String(defaultMaxBodyBytes()), 10);
  const kv = cloudflareKv(env.USERS);
  const hostEnv = env.ICLOUD_CALDAV_URL ? { ICLOUD_CALDAV_URL: env.ICLOUD_CALDAV_URL } : undefined;
  const runtime: HostedRuntime = {
    store: new KvUserStore(kv),
    encryptionKey: await importEncryptionKey(env.ICLOUD_MCP_ENCRYPTION_KEY),
    // Mail too: the Worker that has been online since November 2026 already offers it.
    createApp: (config) => createApp({ config, env: {}, mailSupported: true }),
    mailSupported: true,
    platform: "cloudflare-workers",
    rateLimiter: limiter,
    maxBodyBytes: maxBody,
    emails: parseEmails(env.ICLOUD_MCP_EMAILS),
    stateless: true,
    hostEnv,
    connect: {
      kv,
      apps: parseApps(env.ICLOUD_MCP_APPS),
      vouches: (ask) => appVouches(ask),
      hostEnv,
      tryOut: (config) =>
        new CalendarService(
          config,
          new DavClient(
            createDavFetch({
              username: config.email,
              password: config.appPassword,
              timeoutMs: 20_000,
              userAgent: "icloud-mcp",
            }),
            config.caldavUrl,
          ),
        ).listCalendars(),
    },
  };
  cached = { key: env.ICLOUD_MCP_ENCRYPTION_KEY, runtime };
  return runtime;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const runtime = await runtimeFromEnv(env);
    return handleFetch(request, runtime);
  },
};
