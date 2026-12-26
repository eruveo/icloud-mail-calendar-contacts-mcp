/**
 * An Executor app in front of the hosted Worker. Executor keeps the Apple Account address and the
 * app-specific password, and puts them into the request on its way: this code only ever holds
 * placeholders. Put your Worker's address into `host` before you deploy it.
 */
import {
  defineApp,
  defineProvider,
  object,
  plain,
  ProviderError,
  secrets,
  string,
  toolAnnotations,
  withApprovals,
} from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";

const host = "icloud-mcp.example.workers.dev";
const url = `https://${host}/mcp`;

type Account = { fields: { email: string; password: string } };
const headers = ({ fields }: Account) => ({
  Authorization: `Basic ${btoa(`${fields.email}:${fields.password}`)}`,
});

const icloud = defineProvider({
  name: "iCloud",
  hosts: [host],
  auth: {
    password: secrets({
      label: "App-specific password",
      guide: `
1. Open [account.apple.com](https://account.apple.com) and sign in.
2. Go to **Sign-In and Security**, then **App-Specific Passwords**.
3. Press **+**, name it Pyllot, and copy what Apple shows.
4. Paste it here. Apple shows it only once.

It is not the password you sign in to Apple with, and you can take it back on the same page.
      `,
      fields: object({
        email: plain(
          string({
            minLength: 3,
            title: "Apple Account email",
            description: "The iCloud address you sign in to Apple with.",
          }),
        ),
        password: string({
          minLength: 16,
          title: "App-specific password",
          description: "Looks like xxxx-xxxx-xxxx-xxxx.",
        }),
      }),
    }),
  },
  // Asks Apple for the names of the calendars, so a wrong password shows right in the form.
  health: async ({ account, fetch, signal }) => {
    const response = await fetch(url, {
      method: "POST",
      signal,
      headers: {
        ...headers(account),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_calendars", arguments: {} },
      }),
    });
    if (response.status === 401) throw new ProviderError({ reason: "unauthorized", status: 401 });
    if (!response.ok) throw new ProviderError({ reason: "unavailable", status: response.status });
    const said = await response.text();
    if (said.includes("ICLOUD_SIGN_IN")) {
      throw new Error("Apple did not accept this password. Make a new one and paste it here.");
    }
    if (said.includes('"isError":true')) throw new Error("iCloud did not answer. Try again in a minute.");
    return { accountInfo: { email: account.fields.email, displayName: account.fields.email } };
  },
});

// What only reads runs without asking.
const kinds = {
  read_agenda: "query",
  list_calendars: "query",
  list_events: "query",
  get_event: "query",
  list_invitations: "query",
  list_contacts: "query",
  list_contact_groups: "query",
  get_contact: "query",
  list_mailboxes: "query",
  search_messages: "query",
  list_recent_messages: "query",
  get_message: "query",
} as const;

export default defineApp({ app: { accounts: { icloud } } }, async (ctx) => ({
  tools: withApprovals(
    await mcpRouter(
      {
        url,
        account: ctx.app.accounts.icloud,
        headers: headers(ctx.app.accounts.icloud),
        cache: ctx.cache,
        signal: ctx.signal,
      },
      kinds,
    ),
    (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
  ),
}));
