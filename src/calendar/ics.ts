import { DateTime } from "luxon";
import ICAL from "ical.js";

export interface Attendee {
  email: string;
  /** The address the calendar server knows them under, when it isn't their email. */
  address?: string;
  name?: string;
  role?: string;
  partstat?: string;
  rsvp?: boolean;
}

export interface CalendarOccurrence {
  uid: string;
  href?: string;
  etag?: string;
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  timezone: string;
  location: string | null;
  notes: string | null;
  recurrenceId: string | null;
  rrule: string | null;
  recurring: boolean;
  organizer: string | null;
  attendees: Attendee[];
  method: string | null;
  /** CONFIRMED, TENTATIVE or CANCELLED, when the event says it. */
  status: string | null;
  /** The event's own link. */
  url: string | null;
  /** The video call, from the fields calendars keep it in. */
  conference: string | null;
}

export interface CreateEventInput {
  title: string;
  start: string;
  end?: string;
  allDay?: boolean;
  timezone: string;
  location?: string;
  notes?: string;
  alarmMinutesBefore?: number;
  organizerEmail?: string;
  attendees?: Attendee[];
  uid?: string;
}

const PRODID = "-//icloud-mail-calendar-contacts-mcp//EN";
/** A rule is followed this far at most. Long-running daily and weekly rules skip ahead first. */
const MAX_STEPS = 5_000;
const DAY = 86_400_000;

function isZone(name: string | undefined): name is string {
  return Boolean(name) && DateTime.local({ zone: name }).isValid;
}

function registerTimezones(vcalendar: ICAL.Component): void {
  for (const tz of vcalendar.getAllSubcomponents("vtimezone")) {
    try {
      ICAL.TimezoneService.register(tz);
    } catch {
      // Ignore malformed VTIMEZONE blocks from the server.
    }
  }
  // An event can name a zone the file doesn't describe. The name is enough, see `momentOf`.
  for (const vevent of vcalendar.getAllSubcomponents("vevent")) {
    for (const prop of vevent.getAllProperties()) {
      const tzid = prop.getParameter("tzid");
      if (typeof tzid !== "string" || ICAL.TimezoneService.has(tzid) || !isZone(tzid)) {
        continue;
      }
      const bare = new ICAL.Component("vtimezone");
      bare.addPropertyWithValue("tzid", tzid);
      ICAL.TimezoneService.register(bare);
    }
  }
}

/**
 * The moment an event's clock time stands for. A time zone with a known name is read from the
 * runtime's own table, because the copy inside the file can be old or missing. A time without a
 * zone means the clock of whoever looks. A whole day is its midnight in UTC.
 */
export function momentOf(time: ICAL.Time, displayZone: string): number {
  const { year, month, day, hour, minute, second } = time;
  if (time.isDate) {
    return Date.UTC(year, month - 1, day);
  }
  const tzid = time.zone?.tzid;
  if (tzid === "UTC" || tzid === "Z") {
    return Date.UTC(year, month - 1, day, hour, minute, second);
  }
  const floating = !tzid || tzid === "floating";
  const zone = floating ? displayZone : tzid;
  if (isZone(zone)) {
    return DateTime.fromObject({ year, month, day, hour, minute, second }, { zone }).toMillis();
  }
  return time.toJSDate().getTime();
}

/** The moment in a text `formatIcalTime` wrote. A date alone is its midnight in UTC. */
export function momentOfText(text: string): number {
  return Date.parse(text);
}

function formatIcalTime(time: ICAL.Time, displayZone: string): string {
  if (time.isDate) {
    const year = String(time.year).padStart(4, "0");
    const month = String(time.month).padStart(2, "0");
    const day = String(time.day).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  const at = momentOf(time, displayZone);
  return (
    DateTime.fromMillis(at, { zone: "utc" }).setZone(displayZone).toISO({
      suppressMilliseconds: true,
    }) ?? new Date(at).toISOString()
  );
}

function overlaps(
  start: ICAL.Time,
  end: ICAL.Time | null,
  rangeStart: Date,
  rangeEnd: Date,
  displayZone: string,
): boolean {
  const startMs = momentOf(start, displayZone);
  const endMs = end ? momentOf(end, displayZone) : startMs;
  if (startMs >= rangeEnd.getTime()) {
    return false;
  }
  return endMs > rangeStart.getTime() || startMs >= rangeStart.getTime();
}

const CONFERENCE = ["conference", "x-google-conference", "x-microsoft-skypeteamsmeetingurl"];

function firstText(component: ICAL.Component, names: readonly string[]): string | null {
  for (const name of names) {
    const value = component.getFirstPropertyValue(name);
    const text = value ? String(value).trim() : "";
    if (text) {
      return text;
    }
  }
  return null;
}

function eventNotes(event: ICAL.Event): string | null {
  const description = event.description?.trim();
  return description ? description : null;
}

/** iCloud invites under an address of its own and writes the person's real one beside it. */
function emailOf(prop: ICAL.Property | null): string | undefined {
  const email = prop?.getParameter("email");
  return email ? String(email) : undefined;
}

function parseAttendees(event: ICAL.Event): Attendee[] {
  const props = event.component.getAllProperties("attendee");
  return props.map((prop) => {
    const calAddress = String(prop.getFirstValue() ?? "").replace(/^mailto:/iu, "");
    return {
      email: emailOf(prop) ?? calAddress,
      ...(emailOf(prop) && emailOf(prop) !== calAddress ? { address: calAddress } : {}),
      name: prop.getParameter("cn") ? String(prop.getParameter("cn")) : undefined,
      role: prop.getParameter("role") ? String(prop.getParameter("role")) : undefined,
      partstat: prop.getParameter("partstat")
        ? String(prop.getParameter("partstat"))
        : undefined,
      rsvp: String(prop.getParameter("rsvp") ?? "").toUpperCase() === "TRUE",
    };
  });
}

function occurrenceFromEvent(
  event: ICAL.Event,
  start: ICAL.Time,
  end: ICAL.Time | null,
  displayZone: string,
  href?: string,
  etag?: string,
  recurrenceId?: ICAL.Time | null,
  method?: string | null,
): CalendarOccurrence {
  const named = start.isDate ? undefined : start.zone?.tzid;
  const zone = named !== "UTC" && isZone(named) ? named : displayZone;
  const organizerRaw =
    emailOf(event.component.getFirstProperty("organizer")) ??
    (event.organizer ? String(event.organizer) : "");
  return {
    uid: event.uid,
    href,
    etag,
    title: event.summary || "(no title)",
    start: formatIcalTime(start, zone),
    end: end ? formatIcalTime(end, zone) : null,
    allDay: start.isDate,
    timezone: start.isDate ? "floating" : zone,
    location: event.location?.trim() || null,
    notes: eventNotes(event),
    recurrenceId: recurrenceId ? formatIcalTime(recurrenceId, zone) : null,
    rrule: event.component.getFirstPropertyValue("rrule")
      ? String(event.component.getFirstPropertyValue("rrule"))
      : null,
    recurring: event.isRecurring(),
    organizer: organizerRaw.replace(/^mailto:/iu, "") || null,
    attendees: parseAttendees(event),
    method: method ?? null,
    status: firstText(event.component, ["status"])?.toUpperCase() ?? null,
    url: firstText(event.component, ["url"]),
    conference: firstText(event.component, CONFERENCE),
  };
}

/**
 * Where to start following a rule. A daily stand-up from years ago would take thousands of steps
 * to reach this week, so daily and weekly rules jump there by whole periods, which keeps every
 * second day and every other week on the right one. A rule that counts its times can't jump.
 */
function closeTo(event: ICAL.Event, rangeStart: Date): ICAL.Time | undefined {
  const rules = event.component.getAllProperties("rrule");
  if (rules.length !== 1) {
    return undefined;
  }
  const rule = rules[0]!.getFirstValue() as ICAL.Recur | null;
  const days = rule?.freq === "DAILY" ? 1 : rule?.freq === "WEEKLY" ? 7 : 0;
  if (!rule || !days || rule.count) {
    return undefined;
  }
  const period = days * Math.max(1, rule.interval ?? 1);
  const start = event.startDate;
  const long = Math.max(0, event.duration?.toSeconds() ?? 0) * 1000;
  const gap = rangeStart.getTime() - long - momentOf(start, "UTC");
  const periods = Math.floor(gap / DAY / period) - 2;
  if (periods < 1) {
    return undefined;
  }
  const near = start.clone();
  near.adjust(periods * period, 0, 0, 0);
  return near;
}

export function expandCalendarData(
  ics: string,
  rangeStart: Date,
  rangeEnd: Date,
  displayZone: string,
  href?: string,
  etag?: string,
): CalendarOccurrence[] {
  const parsed = ICAL.parse(ics);
  const vcalendar = new ICAL.Component(parsed);
  registerTimezones(vcalendar);
  const method = vcalendar.getFirstPropertyValue("method")
    ? String(vcalendar.getFirstPropertyValue("method"))
    : null;
  const results: CalendarOccurrence[] = [];
  const vevents = vcalendar.getAllSubcomponents("vevent");
  const isException = (comp: ICAL.Component) =>
    Boolean(comp.getFirstPropertyValue("recurrence-id"));

  const consider = (event: ICAL.Event, start: ICAL.Time, end: ICAL.Time | null, rid?: ICAL.Time | null) => {
    if (!overlaps(start, end, rangeStart, rangeEnd, displayZone)) {
      return;
    }
    results.push(occurrenceFromEvent(event, start, end, displayZone, href, etag, rid, method));
  };

  for (const vevent of vevents) {
    const event = new ICAL.Event(vevent);
    if (isException(vevent)) {
      // One time of a series with its own time or words. It is read by itself, so one that was
      // moved into the window is found, and so is an invitation to a single time of a series.
      consider(
        event,
        event.startDate,
        event.endDate ?? null,
        vevent.getFirstPropertyValue("recurrence-id") as unknown as ICAL.Time,
      );
      continue;
    }
    if (!event.isRecurring()) {
      consider(event, event.startDate, event.endDate ?? null);
      continue;
    }
    const iterator = event.iterator(closeTo(event, rangeStart));
    let next = iterator.next();
    for (let step = 0; next && step < MAX_STEPS; step += 1) {
      if (momentOf(next, displayZone) >= rangeEnd.getTime()) {
        break;
      }
      const details = event.getOccurrenceDetails(next);
      // A time with words of its own is read above, from its own entry.
      const own =
        details.item !== event &&
        momentOf(details.item.recurrenceId, displayZone) === momentOf(next, displayZone);
      if (!own) {
        consider(details.item, details.startDate, details.endDate ?? null, details.recurrenceId);
      }
      next = iterator.next();
    }
  }
  results.sort((a, b) => a.start.localeCompare(b.start));
  return results;
}

export function parseEventDetails(
  ics: string,
  displayZone: string,
  href?: string,
  etag?: string,
): CalendarOccurrence[] {
  const parsed = ICAL.parse(ics);
  const vcalendar = new ICAL.Component(parsed);
  registerTimezones(vcalendar);
  const method = vcalendar.getFirstPropertyValue("method")
    ? String(vcalendar.getFirstPropertyValue("method"))
    : null;
  return vcalendar.getAllSubcomponents("vevent").map((vevent) => {
    const event = new ICAL.Event(vevent);
    return occurrenceFromEvent(
      event,
      event.startDate,
      event.endDate ?? null,
      displayZone,
      href,
      etag,
      event.component.getFirstPropertyValue("recurrence-id") as ICAL.Time | null,
      method,
    );
  });
}

export function applyAttendeePartstat(
  ics: string,
  attendeeEmail: string,
  partstat: "ACCEPTED" | "DECLINED" | "TENTATIVE",
): string {
  const vcalendar = new ICAL.Component(ICAL.parse(ics));
  vcalendar.updatePropertyWithValue("method", "REPLY");
  const needle = attendeeEmail.trim().toLowerCase();
  for (const vevent of vcalendar.getAllSubcomponents("vevent")) {
    for (const prop of vevent.getAllProperties("attendee")) {
      const value = String(prop.getFirstValue() ?? "")
        .replace(/^mailto:/iu, "")
        .toLowerCase();
      if (value === needle) {
        prop.setParameter("partstat", partstat);
      }
    }
  }
  return vcalendar.toString();
}

function icalDate(date: DateTime, allDay: boolean): ICAL.Time {
  if (allDay) {
    const time = ICAL.Time.fromDateString(date.toISODate() ?? "");
    time.isDate = true;
    return time;
  }
  return ICAL.Time.fromJSDate(date.toUTC().toJSDate(), true);
}

function addAttendees(vevent: ICAL.Component, input: CreateEventInput): void {
  if (input.organizerEmail) {
    const organizer = vevent.addPropertyWithValue(
      "organizer",
      `mailto:${input.organizerEmail}`,
    );
    organizer.setParameter("cn", input.organizerEmail);
  }
  for (const attendee of input.attendees ?? []) {
    const prop = vevent.addPropertyWithValue("attendee", `mailto:${attendee.email}`);
    if (attendee.name) {
      prop.setParameter("cn", attendee.name);
    }
    prop.setParameter("role", attendee.role ?? "REQ-PARTICIPANT");
    prop.setParameter("partstat", attendee.partstat ?? "NEEDS-ACTION");
    prop.setParameter("rsvp", attendee.rsvp === false ? "FALSE" : "TRUE");
  }
}

export function buildEventIcs(input: CreateEventInput): { uid: string; ics: string } {
  const uid = input.uid ?? `${crypto.randomUUID()}@icloud-mail-calendar-contacts-mcp`;
  const calendar = new ICAL.Component(["vcalendar", [], []]);
  calendar.updatePropertyWithValue("prodid", PRODID);
  calendar.updatePropertyWithValue("version", "2.0");
  calendar.updatePropertyWithValue("calscale", "GREGORIAN");
  calendar.updatePropertyWithValue("x-wr-timezone", input.timezone);
  if (input.attendees && input.attendees.length > 0) {
    calendar.updatePropertyWithValue("method", "REQUEST");
  }

  const vevent = new ICAL.Component("vevent");
  vevent.updatePropertyWithValue("uid", uid);
  vevent.updatePropertyWithValue("summary", input.title);
  vevent.updatePropertyWithValue("dtstamp", ICAL.Time.now());
  vevent.updatePropertyWithValue("transp", input.allDay ? "TRANSPARENT" : "OPAQUE");

  const startLocal = DateTime.fromISO(input.start, { zone: input.timezone });
  if (!startLocal.isValid) {
    throw new Error(`Invalid start datetime "${input.start}". Use ISO-8601.`);
  }
  const endLocal = input.end
    ? DateTime.fromISO(input.end, { zone: input.timezone })
    : input.allDay
      ? startLocal.plus({ days: 1 })
      : startLocal.plus({ hours: 1 });
  if (!endLocal.isValid) {
    throw new Error(`Invalid end datetime "${input.end}". Use ISO-8601.`);
  }
  if (endLocal <= startLocal) {
    throw new Error("Event end must be after start.");
  }

  vevent.updatePropertyWithValue("dtstart", icalDate(startLocal, input.allDay === true));
  vevent.updatePropertyWithValue("dtend", icalDate(endLocal, input.allDay === true));
  if (input.location) {
    vevent.updatePropertyWithValue("location", input.location);
  }
  if (input.notes) {
    vevent.updatePropertyWithValue("description", input.notes);
  }
  addAttendees(vevent, input);
  if (input.alarmMinutesBefore !== undefined) {
    if (input.alarmMinutesBefore < 0) {
      throw new Error("alarmMinutesBefore must be zero or a positive number of minutes.");
    }
    const alarm = new ICAL.Component("valarm");
    alarm.updatePropertyWithValue("action", "DISPLAY");
    alarm.updatePropertyWithValue("description", input.title);
    alarm.updatePropertyWithValue("trigger", `-PT${input.alarmMinutesBefore}M`);
    vevent.addSubcomponent(alarm);
  }
  calendar.addSubcomponent(vevent);
  return { uid, ics: calendar.toString() };
}

export function mergeEventIcs(
  existing: string,
  patch: Partial<CreateEventInput> & { timezone: string },
): string {
  const calendar = new ICAL.Component(ICAL.parse(existing));
  const vevent = calendar.getFirstSubcomponent("vevent");
  if (!vevent) {
    throw new Error("Existing calendar object has no VEVENT.");
  }
  if (patch.title) {
    vevent.updatePropertyWithValue("summary", patch.title);
  }
  if (patch.location !== undefined) {
    vevent.updatePropertyWithValue("location", patch.location);
  }
  if (patch.notes !== undefined) {
    vevent.updatePropertyWithValue("description", patch.notes);
  }
  if (patch.start) {
    const startLocal = DateTime.fromISO(patch.start, { zone: patch.timezone });
    if (!startLocal.isValid) {
      throw new Error(`Invalid start datetime "${patch.start}".`);
    }
    const endLocal = patch.end
      ? DateTime.fromISO(patch.end, { zone: patch.timezone })
      : startLocal.plus({ hours: patch.allDay ? 24 : 1 });
    vevent.updatePropertyWithValue("dtstart", icalDate(startLocal, patch.allDay === true));
    vevent.updatePropertyWithValue("dtend", icalDate(endLocal, patch.allDay === true));
  }
  if (patch.attendees) {
    vevent.removeAllProperties("attendee");
    addAttendees(vevent, {
      title: patch.title ?? "",
      start: patch.start ?? "",
      timezone: patch.timezone,
      organizerEmail: patch.organizerEmail,
      attendees: patch.attendees,
    });
    if (patch.attendees.length > 0) {
      calendar.updatePropertyWithValue("method", "REQUEST");
    }
  }
  vevent.updatePropertyWithValue("dtstamp", ICAL.Time.now());
  return calendar.toString();
}

export function caldavTimeRange(start: Date, end: Date): { start: string; end: string } {
  const fmt = (date: Date) =>
    `${date.toISOString().replace(/[-:]/gu, "").replace(/\.\d{3}Z$/u, "Z")}`;
  return { start: fmt(start), end: fmt(end) };
}
