/**
 * A pretend iCloud calendar server with made-up events, for trying everything without Apple:
 *
 *   bun test/stand-in.ts            listens on http://127.0.0.1:4871
 *
 * Sign in as nobody@icloud.com with the password `made-upap-pass-word`. It answers the way iCloud does: each
 * account on an address of its own, colours with an alpha, invitations under an iCloud address with
 * the real one beside it. `POST /refuse` and `POST /accept` turn the password off and on again.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const EMAIL = "nobody@icloud.com";
export const PASSWORD = "made-upap-pass-word";

export interface StandInCalendar {
  id: string;
  name: string;
  color?: string;
  /** What it holds. A list of reminders is a calendar too, of another kind. */
  holds?: "VEVENT" | "VTODO";
  /** Answers with an error, as a calendar shared by someone who left does. */
  broken?: boolean;
  events: string[];
}

const PRAGUE = `BEGIN:VTIMEZONE
TZID:Europe/Prague
BEGIN:DAYLIGHT
TZOFFSETFROM:+0100
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
DTSTART:19810329T020000
TZNAME:CEST
TZOFFSETTO:+0200
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:+0200
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
DTSTART:19961027T030000
TZNAME:CET
TZOFFSETTO:+0100
END:STANDARD
END:VTIMEZONE`;

/** One calendar file. Lines are given without the wrapping. */
export function ics(...events: string[]): string {
  const body = events.map((event) => `BEGIN:VEVENT\n${event.trim()}\nEND:VEVENT`).join("\n");
  return `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Stand-in//EN\n${PRAGUE}\n${body}\nEND:VCALENDAR`.replace(
    /\n/gu,
    "\r\n",
  );
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A few made-up days around `now`, in Prague. */
export function madeUp(now = new Date()): StandInCalendar[] {
  const day = (offset: number) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  };
  const at = (offset: number, time: string) => `TZID=Europe/Prague:${day(offset)}T${time}00`;
  const span = (offset: number, from: string, to: string) =>
    `DTSTART;${at(offset, from)}\nDTEND;${at(offset, to)}`;
  const me = `ATTENDEE;CN=Nobody;PARTSTAT=ACCEPTED;EMAIL=${EMAIL}:mailto:2_ABC@imip.me.com`;
  return [
    {
      id: "home",
      name: "Home",
      color: "#1BADF8FF",
      events: [
        ics(`UID:swim@stand-in\nSUMMARY:Swimming with the kids\nLOCATION:Podolí pool\n${span(0, "0815", "0930")}`),
        ics(`UID:dinner@stand-in\nSUMMARY:Dinner at the lighthouse\nLOCATION:Harbour 4\n${span(0, "1900", "2100")}`),
        ics(
          `UID:walk@stand-in\nSUMMARY:Walk the dog\nDTSTART;TZID=Europe/Prague:20190107T070000\nDTEND;TZID=Europe/Prague:20190107T072000\nRRULE:FREQ=DAILY;INTERVAL=2`,
        ),
        ics(`UID:gone@stand-in\nSTATUS:CANCELLED\nSUMMARY:Called-off picnic\n${span(0, "1500", "1600")}`),
      ],
    },
    {
      id: "5E1F-WORK",
      name: "Work",
      color: "#FF9500FF",
      events: [
        ics(
          `UID:weekly@stand-in\nSUMMARY:Kite weekly\nDTSTART;TZID=Europe/Prague:20250106T140000\nDTEND;TZID=Europe/Prague:20250106T143000\nRRULE:FREQ=DAILY\nURL:https://facetime.apple.com/join#v=1&p=made-up\nORGANIZER;CN=Nobody;EMAIL=${EMAIL}:mailto:2_ABC@imip.me.com\n${me}\nATTENDEE;CN=Petr Example;PARTSTAT=ACCEPTED:mailto:petr@example.com\nATTENDEE;CN=Ana Example;PARTSTAT=TENTATIVE:mailto:ana@example.com`,
          `UID:weekly@stand-in\nRECURRENCE-ID;${at(1, "1400")}\nSUMMARY:Kite weekly, moved\nURL:https://facetime.apple.com/join#v=1&p=made-up\nORGANIZER;CN=Nobody;EMAIL=${EMAIL}:mailto:2_ABC@imip.me.com\n${me}\nATTENDEE;CN=Petr Example:mailto:petr@example.com\n${span(1, "1600", "1630")}`,
        ),
        ics(
          `UID:review@stand-in\nSUMMARY:Lighthouse review\nDESCRIPTION:Join here: https://us02web.zoom.us/j/123456?pwd=made-up\\nBring the drawings.\nORGANIZER;CN=Ana Example:mailto:ana@example.com\n${me}\nATTENDEE;CN=Ana Example;PARTSTAT=ACCEPTED:mailto:ana@example.com\n${span(0, "1630", "1715")}`,
        ),
        ics(
          `UID:no@stand-in\nSUMMARY:Declined breakfast\nORGANIZER;CN=Ana Example:mailto:ana@example.com\nATTENDEE;CN=Nobody;PARTSTAT=DECLINED;EMAIL=${EMAIL}:mailto:2_ABC@imip.me.com\n${span(0, "0800", "0830")}`,
        ),
        // The same dinner, put into both calendars.
        ics(`UID:dinner@stand-in\nSUMMARY:Dinner at the lighthouse\nLOCATION:Harbour 4\n${span(0, "1900", "2100")}`),
      ],
    },
    {
      id: "77AA-TRIPS",
      name: "Trips",
      color: "#CB30E0FF",
      events: [
        ics(`UID:islands@stand-in\nSUMMARY:Islands\nDTSTART;VALUE=DATE:${day(-1)}\nDTEND;VALUE=DATE:${day(3)}`),
        ics(
          `UID:ny@stand-in\nSUMMARY:Call with the New York office\nDTSTART;TZID=America/New_York:${day(1)}T100000\nDTEND;TZID=America/New_York:${day(1)}T103000`,
        ),
      ],
    },
    { id: "tasks", name: "Shopping", holds: "VTODO", events: [] },
  ];
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export interface StandIn {
  url: string;
  /** Every request it got, as "METHOD path". */
  asked: string[];
  calendars: StandInCalendar[];
  refuse: boolean;
  stop: () => Promise<void>;
}

export async function startStandIn(calendars = madeUp(), port = 0): Promise<StandIn> {
  const answer = (parts: Array<{ href: string; prop: string }>) =>
    `<?xml version="1.0" encoding="UTF-8"?><multistatus xmlns="DAV:">${parts
      .map(
        ({ href, prop }) =>
          `<response xmlns="DAV:"><href>${href}</href><propstat><prop>${prop}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`,
      )
      .join("")}</multistatus>`;
  const home = "/1234567/calendars/";
  const state: StandIn = {
    url: "",
    asked: [],
    calendars,
    refuse: false,
    stop: async () => undefined,
  };
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (req.method === "POST" && (path === "/refuse" || path === "/accept")) {
        state.refuse = path === "/refuse";
        return void res.writeHead(204).end();
      }
      state.asked.push(`${req.method} ${path}`);
      const pass = `Basic ${Buffer.from(`${EMAIL}:${PASSWORD}`).toString("base64")}`;
      if (state.refuse || req.headers.authorization !== pass) {
        return void res.writeHead(401, { "www-authenticate": 'Basic realm="iCloud"' }).end();
      }
      const send = (xml: string) =>
        void res.writeHead(207, { "content-type": "text/xml; charset=utf-8" }).end(xml);
      if (body.includes("current-user-principal")) {
        const prop = `<current-user-principal xmlns="DAV:"><href xmlns="DAV:">/1234567/principal/</href></current-user-principal>`;
        return send(answer([{ href: "/", prop }]));
      }
      if (body.includes("calendar-home-set")) {
        const prop = `<calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">${home}</href></calendar-home-set><calendar-user-address-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">mailto:${EMAIL}</href><href xmlns="DAV:">mailto:nobody@example.com</href><href xmlns="DAV:">/1234567/principal/</href></calendar-user-address-set>`;
        return send(answer([{ href: "/1234567/principal/", prop }]));
      }
      if (req.method === "PROPFIND" && path === home) {
        return send(
          answer([
            { href: home, prop: "<resourcetype><collection/></resourcetype>" },
            ...state.calendars.map((cal, n) => ({
              href: `${home}${cal.id}/`,
              prop: `<displayname xmlns="DAV:">${escape(cal.name)}</displayname><resourcetype xmlns="DAV:"><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>${cal.color ? `<calendar-color xmlns="http://apple.com/ns/ical/" symbolic-color="custom">${cal.color}</calendar-color>` : ""}<calendar-order xmlns="http://apple.com/ns/ical/">${n + 1}</calendar-order><supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="${cal.holds ?? "VEVENT"}"/></supported-calendar-component-set>`,
            })),
          ]),
        );
      }
      const cal = state.calendars.find((one) => path === `${home}${one.id}/`);
      if (req.method === "REPORT" && cal) {
        if (cal.broken) {
          return void res.writeHead(503).end();
        }
        return send(
          answer(
            cal.events.map((event, n) => ({
              href: `${home}${cal.id}/${n}.ics`,
              prop: `<getetag xmlns="DAV:">"${n}"</getetag><calendar-data xmlns="urn:ietf:params:xml:ns:caldav"><![CDATA[${event}]]></calendar-data>`,
            })),
          ),
        );
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.stop = () => new Promise((done) => void server.close(() => done()));
  return state;
}

if (process.argv[1]?.endsWith("stand-in.ts")) {
  const { url } = await startStandIn(madeUp(), Number(process.env.PORT ?? 4871));
  process.stdout.write(`Pretend iCloud calendars on ${url}\n`);
}
