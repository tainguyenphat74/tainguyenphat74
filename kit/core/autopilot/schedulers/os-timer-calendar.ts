const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];
const DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** One cron field as a sorted value list, or null for `*`. Supports lists, ranges, steps and day names. */
function expand(field: string, i: number): number[] | null {
  if (field === "*") return null;
  const [lo, hi] = RANGES[i] ?? [0, 0];
  const out = new Set<number>();
  for (const part of field.toLowerCase().split(",")) {
    const [range = "", stepS] = part.split("/");
    const step = stepS ? Number(stepS) : 1;
    const num = (v: string) => (i === 4 && DOW.includes(v) ? DOW.indexOf(v) : Number(v));
    const [a, b] =
      range === "*"
        ? [lo, hi]
        : range.includes("-")
          ? range.split("-").map(num)
          : [num(range), stepS ? hi : num(range)];
    if (![a, b, step].every(Number.isInteger) || (a ?? 0) < lo || (b ?? 0) > hi || step < 1)
      throw new Error(`os-timers: cannot read cron field "${field}"`);
    for (let v = a ?? 0; v <= (b ?? 0); v += step) out.add(i === 4 ? v % 7 : v);
  }
  return [...out].sort((x, y) => x - y);
}

export interface Slot {
  minute: number[] | null;
  hour: number[] | null;
  dom: number[] | null;
  month: number[] | null;
  dow: number[] | null;
}

export function parseCron(cron: string): Slot {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) throw new Error(`os-timers: not a 5-field cron expression: ${cron}`);
  const [minute, hour, dom, month, dow] = f.map(expand);
  // cron runs when EITHER day field matches; systemd and launchd need both: refuse instead of running less often.
  if (dom && dow) throw new Error(`os-timers: "${cron}" sets both day-of-month and day-of-week; split it in two jobs`);
  return { minute: minute ?? null, hour: hour ?? null, dom: dom ?? null, month: month ?? null, dow: dow ?? null };
}

/** systemd `OnCalendar` value (UTC) of a cron expression. */
export function onCalendar(cron: string): string {
  const s = parseCron(cron);
  const l = (v: number[] | null) => (v ? v.join(",") : "*");
  const days = s.dow ? `${s.dow.map((d) => DOW[d]?.replace(/^./, (c) => c.toUpperCase())).join(",")} ` : "";
  return `${days}*-${l(s.month)}-${l(s.dom)} ${l(s.hour)}:${l(s.minute)}:00 UTC`;
}

/** The UTC cron expression as local-time slots (launchd, cron). A date-bound job that would cross midnight is refused. */
export function localSlots(cron: string, offsetMin: number): Slot[] {
  const s = parseCron(cron);
  if (offsetMin === 0) return [s];
  const dated = !!(s.dom || s.month);
  if (!s.hour) {
    if (s.dow || dated) throw new Error(`os-timers: "${cron}" is hourly on given days; set the machine to UTC`);
    const minute = s.minute
      ? [...new Set(s.minute.map((m) => (((m + offsetMin) % 60) + 60) % 60))].sort((a, b) => a - b)
      : null;
    return [{ ...s, minute }];
  }
  // Group the (hour, minute) pairs by day carry and minute list.
  const groups = new Map<string, { carry: number; minute: number[]; hour: Set<number> }>();
  const byHour = new Map<string, number[]>();
  for (const h of s.hour)
    for (const m of s.minute ?? Array.from({ length: 60 }, (_, i) => i)) {
      const t = h * 60 + m + offsetMin;
      const carry = Math.floor(t / 1440);
      const lt = ((t % 1440) + 1440) % 1440;
      const key = `${carry}:${Math.floor(lt / 60)}`;
      byHour.set(key, [...(byHour.get(key) ?? []), lt % 60]);
    }
  for (const [key, minutes] of byHour) {
    const [carry = 0, hour = 0] = key.split(":").map(Number);
    if (carry !== 0 && dated)
      throw new Error(`os-timers: "${cron}" crosses midnight in local time; set the machine to UTC`);
    const minute = [...minutes].sort((a, b) => a - b);
    const g = `${carry}|${minute.join(",")}`;
    const cur = groups.get(g) ?? { carry, minute, hour: new Set<number>() };
    cur.hour.add(hour);
    groups.set(g, cur);
  }
  return [...groups.values()].map((g) => ({
    minute: s.minute ? g.minute : g.minute.length === 60 ? null : g.minute,
    hour: [...g.hour].sort((a, b) => a - b),
    dom: s.dom,
    month: s.month,
    dow: s.dow ? [...new Set(s.dow.map((d) => (((d + g.carry) % 7) + 7) % 7))].sort((a, b) => a - b) : null,
  }));
}
