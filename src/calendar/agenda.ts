import type { CalendarOccurrence } from "./ics.js";
import { momentOfText } from "./ics.js";
import type { CalendarInfo, CalendarService } from "./service.js";

/** One event, small enough to keep many of. Times are milliseconds since 1970. */
export interface AgendaEvent {
  uid: string;
  /** The calendar's id, see `AgendaCalendar`. */
  calendar: string;
  title: string;
  at: number;
  until: number;
  /** A whole day starts at midnight UTC of its date and ends at the midnight after its last. */
  allDay: boolean;
  location: string | null;
  /** The event's own link, its call and its notes: whoever asks looks for a call in them. */
  url: string | null;
  conference: string | null;
  notes: string | null;
  people: Array<{ email: string; name?: string; said?: "yes" | "no" | "maybe" }>;
}

export interface AgendaCalendar {
  id: string;
  name: string;
  color: string | null;
}

export interface Agenda {
  calendars: AgendaCalendar[];
  events: AgendaEvent[];
  /** Calendars that didn't answer this time. What was known about them is still the best answer. */
  unread: string[];
}

const SAID = { ACCEPTED: "yes", DECLINED: "no", TENTATIVE: "maybe" } as const;
const NOTES = 4_000;

/** The last part of the calendar's address. The part before it is the account's own number. */
export function calendarId(cal: Pick<CalendarInfo, "href">): string {
  const parts = new URL(cal.href).pathname.split("/").filter(Boolean);
  return decodeURIComponent(parts.at(-1) ?? cal.href);
}

function toEvent(
  one: CalendarOccurrence,
  calendar: string,
  isOwn: (address: string) => boolean,
): AgendaEvent | null {
  const isMe = (a: { email: string; address?: string }) =>
    isOwn(a.email) || Boolean(a.address && isOwn(a.address));
  const mine = one.attendees.find(isMe);
  // Called off by whoever made it, or turned down by the person whose calendar it is.
  if (one.status === "CANCELLED" || mine?.partstat?.toUpperCase() === "DECLINED") {
    return null;
  }
  const at = momentOfText(one.start);
  const until = one.end ? momentOfText(one.end) : at;
  const people = new Map<string, AgendaEvent["people"][number]>();
  for (const a of one.attendees) {
    const email = a.email.trim().toLowerCase();
    if (!email.includes("@") || isMe(a)) {
      continue;
    }
    const said = SAID[(a.partstat ?? "").toUpperCase() as keyof typeof SAID];
    people.set(email, {
      email,
      ...(a.name && a.name.toLowerCase() !== email ? { name: a.name } : {}),
      ...(said ? { said } : {}),
    });
  }
  const host = one.organizer?.trim().toLowerCase();
  if (host?.includes("@") && !isOwn(host) && !people.has(host)) {
    people.set(host, { email: host, said: "yes" });
  }
  return {
    uid: one.uid,
    calendar,
    title: one.title,
    at,
    until: one.allDay ? Math.max(until, at + 86_400_000) : Math.max(until, at),
    allDay: one.allDay,
    location: one.location,
    url: one.url,
    conference: one.conference,
    notes: one.notes?.slice(0, NOTES) ?? null,
    people: [...people.values()].slice(0, 30),
  };
}

/**
 * The calendars and everything in the chosen ones between two moments, in one answer: one look at
 * the list, then each calendar at the same time.
 */
export async function readAgenda(
  service: CalendarService,
  input: { start: string; end: string; timezone?: string; skip?: string[] },
): Promise<Agenda> {
  const found = (await service.listCalendars()).sort((a, b) => a.order - b.order);
  const skip = new Set(input.skip ?? []);
  const unread: string[] = [];
  let first: unknown;
  const lists = await Promise.all(
    found.map(async (cal) => {
      const id = calendarId(cal);
      if (skip.has(id)) {
        return [];
      }
      try {
        const events = await service.eventsIn(cal, input);
        return events.flatMap((one) => toEvent(one, id, (a) => service.isOwn(a)) ?? []);
      } catch (error) {
        first ??= error;
        unread.push(id);
        return [];
      }
    }),
  );
  const asked = found.filter((cal) => !skip.has(calendarId(cal))).length;
  if (asked > 0 && unread.length === asked) {
    throw first;
  }
  return {
    calendars: found.map((cal) => ({ id: calendarId(cal), name: cal.name, color: cal.color })),
    events: lists.flat().sort((a, b) => a.at - b.at || a.until - b.until),
    unread,
  };
}
