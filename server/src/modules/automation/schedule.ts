import { localDay } from '../analytics/period.ts'

/**
 * When a scheduled automation is due (PROMPT 41). A schedule is a local time in the business time zone, every day or on one weekday; the instant of a slot is worked out in that
 * zone, so a run at 08:00 stays at 08:00 across a change to or from summer time. Pure: the clock and the zone are passed in.
 *
 * There is no scheduler process: slots are looked at when the server evaluates automations (the daily maintenance run, or an administrator's "Check what is due now"). The
 * latest slot that has passed is the one that runs; earlier missed ones are not run one by one (they are counted), so a server that was down for a week does not flood itself.
 */

export type ScheduleKind = 'none' | 'daily' | 'weekly'

export interface Schedule {
  kind: ScheduleKind
  /** HH:MM, 00:00 … 23:59. */
  time: string | null
  /** 1 Monday … 7 Sunday. */
  weekday: number | null
}

export const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/

export function readSchedule(raw: unknown): { ok: true; schedule: Schedule } | { ok: false; errors: Record<string, string> } {
  if (raw === undefined || raw === null) return { ok: true, schedule: { kind: 'none', time: null, weekday: null } }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: { schedule: 'invalid' } }
  const input = raw as Record<string, unknown>
  const errors: Record<string, string> = {}
  for (const key of Object.keys(input)) if (!['kind', 'time', 'weekday'].includes(key)) errors[`schedule.${key}`] = 'unknown'
  const kind = input.kind
  if (kind !== 'none' && kind !== 'daily' && kind !== 'weekly') return { ok: false, errors: { ...errors, 'schedule.kind': 'invalid' } }
  if (kind === 'none') return Object.keys(errors).length > 0 || (input.time ?? null) !== null || (input.weekday ?? null) !== null ? { ok: false, errors: { ...errors, schedule: 'invalid' } } : { ok: true, schedule: { kind, time: null, weekday: null } }
  if (typeof input.time !== 'string' || !TIME.test(input.time)) errors['schedule.time'] = 'invalid'
  if (kind === 'weekly' && (typeof input.weekday !== 'number' || !Number.isInteger(input.weekday) || input.weekday < 1 || input.weekday > 7)) errors['schedule.weekday'] = 'invalid'
  if (kind === 'daily' && (input.weekday ?? null) !== null) errors['schedule.weekday'] = 'invalid'
  if (Object.keys(errors).length > 0) return { ok: false, errors }
  return { ok: true, schedule: { kind, time: input.time as string, weekday: kind === 'weekly' ? (input.weekday as number) : null } }
}

const DAY_MS = 86_400_000
const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
/** 1 Monday … 7 Sunday of a calendar day. */
const weekdayOf = (day: string): number => ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1

/** The zone's offset from UTC, in milliseconds, at an instant. */
function offsetAt(zone: string, instant: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(instant))
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(instant / 1000) * 1000
}

/**
 * The instant of HH:MM on a local calendar day in the zone. Across a change of the offset the local time is kept (08:00 stays 08:00); a time inside the hour that a spring change
 * skips does not exist and lands an hour later.
 */
export function instantOf(day: string, time: string, zone: string): string {
  const [hours, minutes] = time.split(':').map(Number) as [number, number]
  const wall = Date.parse(`${day}T00:00:00Z`) + (hours * 60 + minutes) * 60_000
  const first = offsetAt(zone, wall)
  let instant = wall - first
  const second = offsetAt(zone, instant)
  if (second !== first) instant = wall - second
  return new Date(instant).toISOString()
}

/** The latest slot at or before `now`, or `null` for no schedule (or none yet). */
export function latestSlot(schedule: Schedule, now: Date, zone: string): string | null {
  if (schedule.kind === 'none' || schedule.time === null) return null
  const today = localDay(now, zone)
  for (let back = 0; back <= 7; back += 1) {
    const day = addDays(today, -back)
    if (schedule.kind === 'weekly' && weekdayOf(day) !== schedule.weekday) continue
    const slot = instantOf(day, schedule.time, zone)
    if (slot <= now.toISOString()) return slot
  }
  return null
}

/** The next slot after `now` (for the screen's "next due"). */
export function nextSlot(schedule: Schedule, now: Date, zone: string): string | null {
  if (schedule.kind === 'none' || schedule.time === null) return null
  const today = localDay(now, zone)
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    const day = addDays(today, ahead)
    if (schedule.kind === 'weekly' && weekdayOf(day) !== schedule.weekday) continue
    const slot = instantOf(day, schedule.time, zone)
    if (slot > now.toISOString()) return slot
  }
  return null
}

/** How many slots fell between `since` (exclusive) and `latest` (inclusive): more than one means some were missed. */
export function slotsBetween(schedule: Schedule, since: string, latest: string): number {
  if (schedule.kind === 'none') return 0
  const span = Date.parse(latest) - Date.parse(since)
  if (span <= 0) return 0
  return Math.max(1, Math.round(span / (schedule.kind === 'daily' ? DAY_MS : 7 * DAY_MS)))
}
