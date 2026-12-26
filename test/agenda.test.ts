import { afterEach, describe, expect, it } from "vitest";
import { calendarId, readAgenda } from "../src/calendar/agenda.js";
import { expandCalendarData } from "../src/calendar/ics.js";
import { CalendarService } from "../src/calendar/service.js";
import { buildConfig } from "../src/config.js";
import { DavClient } from "../src/dav/client.js";
import { createDavFetch } from "../src/dav/http.js";
import { importEncryptionKey } from "../src/hosted/crypto.js";
import { handleFetch, type HostedRuntime } from "../src/hosted/http.js";
import { MemoryUserStore } from "../src/hosted/memory-store.js";
import { TokenRateLimiter } from "../src/hosted/rate-limit.js";
import { createDavApp } from "../src/mcp/dav-app.js";
import { EMAIL, PASSWORD, ics, startStandIn, type StandIn, type StandInCalendar } from "./stand-in.js";

const PRAGUE = "Europe/Prague";
const times = (file: string, from: string, to: string, zone = PRAGUE) =>
  expandCalendarData(file, new Date(from), new Date(to), zone).map((one) => one.start);

describe("repeats", () => {
  it("keeps the clock time over both changes of daylight saving", () => {
    const daily = ics(
      `UID:a\nSUMMARY:Stand-up\nDTSTART;TZID=Europe/Prague:20260101T090000\nDTEND;TZID=Europe/Prague:20260101T091500\nRRULE:FREQ=DAILY`,
    );
    expect(times(daily, "2026-03-28T00:00Z", "2026-03-30T00:00Z")).toEqual([
      "2026-03-28T09:00:00+01:00",
      "2026-03-29T09:00:00+02:00",
    ]);
    expect(times(daily, "2026-10-24T00:00Z", "2026-10-26T00:00Z")).toEqual([
      "2026-10-24T09:00:00+02:00",
      "2026-10-25T09:00:00+01:00",
    ]);
  });

  it("reads a zone by its name when the file brings an old copy or none", () => {
    const bare = `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:b\nDTSTART;TZID=America/New_York:20260310T100000\nDTEND;TZID=America/New_York:20260310T110000\nEND:VEVENT\nEND:VCALENDAR`;
    // New York has summer time already, Prague has not.
    expect(expandCalendarData(bare, new Date("2026-03-10"), new Date("2026-03-11"), PRAGUE)[0]).toMatchObject({
      start: "2026-03-10T10:00:00-04:00",
      end: "2026-03-10T11:00:00-04:00",
    });
  });

  it("puts a time without a zone on the clock of whoever looks", () => {
    const floating = `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:c\nDTSTART:20260701T080000\nDTEND:20260701T090000\nEND:VEVENT\nEND:VCALENDAR`;
    expect(times(floating, "2026-07-01", "2026-07-02")).toEqual(["2026-07-01T08:00:00+02:00"]);
    expect(times(floating, "2026-07-01", "2026-07-02", "Asia/Tokyo")).toEqual([]);
    expect(times(floating, "2026-06-30T20:00Z", "2026-07-02", "Asia/Tokyo")).toEqual([
      "2026-07-01T08:00:00+09:00",
    ]);
  });

  it("finds this week of a rule that has run for years, on the right days", () => {
    const old = (rule: string) =>
      ics(`UID:d\nDTSTART;TZID=Europe/Prague:20120102T070000\nDTEND;TZID=Europe/Prague:20120102T073000\nRRULE:${rule}`);
    expect(times(old("FREQ=DAILY"), "2026-12-26", "2026-12-28")).toHaveLength(2);
    // 2 January 2012 and every second day after it: 5472 days later is 26 December 2026.
    expect(times(old("FREQ=DAILY;INTERVAL=2"), "2026-12-26", "2026-12-29")).toEqual([
      "2026-12-26T07:00:00+01:00",
      "2026-12-28T07:00:00+01:00",
    ]);
    expect(times(old("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE"), "2026-12-14", "2027-01-04")).toEqual(
      times(old("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4000"), "2026-12-14", "2027-01-04"),
    );
    expect(times(old("FREQ=DAILY;UNTIL=20200101T000000Z"), "2026-12-26", "2026-12-28")).toEqual([]);
    expect(times(old("FREQ=DAILY;COUNT=10"), "2026-12-26", "2026-12-28")).toEqual([]);
    expect(times(old("FREQ=YEARLY"), "2027-01-01", "2027-01-05")).toHaveLength(1);
  });

  const SERIES = `DTSTART;TZID=Europe/Prague:20260105T100000\nDTEND;TZID=Europe/Prague:20260105T110000\nRRULE:FREQ=WEEKLY`;
  it("leaves out a time that was taken away, and moves one that was moved", () => {
    const file = ics(
      `UID:e\nSUMMARY:Rehearsal\n${SERIES}\nEXDATE;TZID=Europe/Prague:20260112T100000`,
      `UID:e\nSUMMARY:Rehearsal, later\nRECURRENCE-ID;TZID=Europe/Prague:20260119T100000\nDTSTART;TZID=Europe/Prague:20260120T150000\nDTEND;TZID=Europe/Prague:20260120T160000`,
      `UID:e\nSTATUS:CANCELLED\nRECURRENCE-ID;TZID=Europe/Prague:20260126T100000\nDTSTART;TZID=Europe/Prague:20260126T100000\nDTEND;TZID=Europe/Prague:20260126T110000`,
    );
    const found = expandCalendarData(file, new Date("2026-01-05"), new Date("2026-02-03"), PRAGUE);
    expect(found.map((one) => [one.start, one.title, one.status])).toEqual([
      ["2026-01-05T10:00:00+01:00", "Rehearsal", null],
      ["2026-01-20T15:00:00+01:00", "Rehearsal, later", null],
      ["2026-01-26T10:00:00+01:00", "(no title)", "CANCELLED"],
      ["2026-02-02T10:00:00+01:00", "Rehearsal", null],
    ]);
  });

  it("finds a time moved here from after the window, and an invitation to one time only", () => {
    const moved = `UID:f\nRECURRENCE-ID;TZID=Europe/Prague:20260302T100000\nDTSTART;TZID=Europe/Prague:20260107T100000\nDTEND;TZID=Europe/Prague:20260107T110000`;
    const window = ["2026-01-06", "2026-01-09"] as const;
    expect(times(ics(`UID:f\n${SERIES}`, moved), ...window)).toEqual(["2026-01-07T10:00:00+01:00"]);
    expect(times(ics(moved), ...window)).toEqual(["2026-01-07T10:00:00+01:00"]);
  });
});

describe("the agenda", () => {
  let server: StandIn | undefined;
  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });
  const DAY = "20260601";
  const span = `DTSTART;TZID=Europe/Prague:${DAY}T100000\nDTEND;TZID=Europe/Prague:${DAY}T110000`;
  const window = { start: "2026-05-31T00:00:00Z", end: "2026-06-05T00:00:00Z", timezone: PRAGUE };
  async function world(calendars: StandInCalendar[], password = PASSWORD) {
    server = await startStandIn(calendars);
    const config = buildConfig({ email: EMAIL, appPassword: password, env: { ICLOUD_CALDAV_URL: server.url } });
    const dav = createDavFetch({ username: EMAIL, password, timeoutMs: 5_000, userAgent: "test" });
    return new CalendarService(config, new DavClient(dav, config.caldavUrl));
  }

  it("brings calendars with colours, and says little about the account", async () => {
    const service = await world([
      { id: "home", name: "Home & garden", color: "#1BADF8FF", events: [ics(`UID:1\nSUMMARY:Swim\n${span}`)] },
      { id: "AB-1", name: "Work", events: [ics(`UID:2\nSUMMARY:Plan\n${span}`)] },
      { id: "list", name: "Shopping", holds: "VTODO", events: [] },
    ]);
    const agenda = await readAgenda(service, window);
    expect(agenda.calendars).toEqual([
      { id: "home", name: "Home & garden", color: "#1badf8" },
      { id: "AB-1", name: "Work", color: null },
    ]);
    expect(agenda.events.map((e) => [e.calendar, e.title, e.at])).toEqual([
      ["home", "Swim", Date.parse("2026-06-01T08:00:00Z")],
      ["AB-1", "Plan", Date.parse("2026-06-01T08:00:00Z")],
    ]);
    expect(JSON.stringify(agenda)).not.toContain("1234567");
    // Two questions to find the account, one for the list and one for each calendar.
    expect(server!.asked).toHaveLength(5);
    const some = await readAgenda(service, { ...window, skip: ["home"] });
    expect(some.calendars).toHaveLength(2);
    expect(some.events.map((e) => e.title)).toEqual(["Plan"]);
  });

  it("tells whole days as dates, and guests without the person themselves", async () => {
    const service = await world([
      {
        id: "home",
        name: "Home",
        events: [
          ics(`UID:1\nSUMMARY:Islands\nDTSTART;VALUE=DATE:20260530\nDTEND;VALUE=DATE:20260603`),
          ics(`UID:2\nSUMMARY:Name day\nDTSTART;VALUE=DATE:20260602`),
          ics(
            `UID:3\nSUMMARY:Review\nORGANIZER;CN=Ana:mailto:ana@example.com\nATTENDEE;PARTSTAT=ACCEPTED;EMAIL=${EMAIL}:mailto:2_X@imip.me.com\nATTENDEE;CN=Petr;PARTSTAT=TENTATIVE;EMAIL=Petr@example.com:mailto:2_Y@imip.me.com\nATTENDEE:mailto:nobody@example.com\n${span}`,
          ),
          ics(`UID:4\nSTATUS:CANCELLED\nSUMMARY:Off\n${span}`),
          ics(`UID:5\nSUMMARY:No\nATTENDEE;PARTSTAT=DECLINED:mailto:${EMAIL}\n${span}`),
        ],
      },
    ]);
    const { events } = await readAgenda(service, window);
    expect(events.map((e) => [e.title, e.allDay, e.at, e.until])).toEqual([
      ["Islands", true, Date.UTC(2026, 4, 30), Date.UTC(2026, 5, 3)],
      ["Review", false, Date.UTC(2026, 5, 1, 8), Date.UTC(2026, 5, 1, 9)],
      ["Name day", true, Date.UTC(2026, 5, 2), Date.UTC(2026, 5, 3)],
    ]);
    expect(events[1]!.people).toEqual([
      { email: "petr@example.com", name: "Petr", said: "maybe" },
      { email: "ana@example.com", said: "yes" },
    ]);
  });

  it("names a calendar that didn't answer, and a refused password", async () => {
    const service = await world([
      { id: "a", name: "A", events: [ics(`UID:1\nSUMMARY:Swim\n${span}`)] },
      { id: "b", name: "B", broken: true, events: [] },
    ]);
    expect(await readAgenda(service, window)).toMatchObject({ unread: ["b"], events: [{ title: "Swim" }] });
    await expect(readAgenda(service, { ...window, skip: ["a"] })).rejects.toThrow(/503/);
    server!.refuse = true;
    await expect(readAgenda(service, window)).rejects.toThrow(/^ICLOUD_SIGN_IN: /);
    expect(calendarId({ href: "https://p1-caldav.icloud.com/1/calendars/A%20B/" })).toBe("A B");
  });

  it("is asked with the caller's own password, by listed people only, without a session", async () => {
    server = await startStandIn([{ id: "a", name: "A", events: [ics(`UID:1\nSUMMARY:Swim\n${span}`)] }]);
    const runtime: HostedRuntime = {
      store: new MemoryUserStore(),
      encryptionKey: await importEncryptionKey("ab".repeat(32)),
      createApp: (config) => createDavApp({ config }),
      mailSupported: false,
      platform: "test",
      rateLimiter: new TokenRateLimiter(10, 60_000),
      maxBodyBytes: 10_000,
      emails: [EMAIL],
      stateless: true,
      hostEnv: { ICLOUD_CALDAV_URL: server.url },
    };
    const ask = (email: string, password: string) =>
      handleFetch(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            authorization: `Basic ${btoa(`${email}:${password}`)}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "read_agenda", arguments: window },
          }),
        }),
        runtime,
      );
    const good = await ask("Nobody@iCloud.com", PASSWORD);
    expect(good.status).toBe(200);
    const said = (await good.json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(said.result.content[0]!.text)).toMatchObject({ events: [{ title: "Swim" }] });
    const wrong = await (await ask(EMAIL, "wrong")).text();
    expect(wrong).toContain("ICLOUD_SIGN_IN: ");
    expect(wrong).not.toContain("wrong\"");
    const before = server.asked.length;
    expect((await ask("stranger@icloud.com", PASSWORD)).status).toBe(401);
    expect((await handleFetch(new Request("http://127.0.0.1/mcp", { headers: { authorization: `Basic ${btoa(`${EMAIL}:x`)}` } }), runtime)).status).toBe(405);
    expect(server.asked).toHaveLength(before);
  });

  it("never carries the password out of iCloud", async () => {
    const asked: string[] = [];
    const dav = createDavFetch({
      username: EMAIL,
      password: PASSWORD,
      timeoutMs: 1_000,
      userAgent: "test",
      fetchImpl: (async (url: string) => {
        asked.push(url);
        const to = asked.length === 1 ? "https://p7-caldav.icloud.com/" : "https://icloud.com.example.com/";
        return new Response(null, { status: 302, headers: { location: to } });
      }) as unknown as typeof fetch,
    });
    await expect(dav({ method: "PROPFIND", url: "https://caldav.icloud.com" })).rejects.toThrow(/outside iCloud/);
    expect(asked).toEqual(["https://caldav.icloud.com", "https://p7-caldav.icloud.com/"]);
  });
});
