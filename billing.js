// Billing maths shared by the creator dashboard, the admin views and invoice generation.
// All dates are 'YYYY-MM-DD' strings in the ad account's time zone (Australia/Perth).
//
// An agreement is split into cycles:
//   every_30_days  - 30-day cycles from the start date (16 Oct, 15 Nov, 15 Dec, ...)  <- how GRNS pays
//   start_date     - calendar-month steps from the start date (16th to 15th)
//   calendar_month - calendar months, first month prorated
// Usage fee timing:
//   advance - each cycle's invoice = usage fee for THAT cycle + % of ad spend from the PREVIOUS cycle,
//             invoiced on the cycle's first day. After the agreement ends, one last invoice settles
//             the final cycle's % of spend.
//   arrears - each cycle's invoice = usage fee + % of spend for that same cycle, invoiced once it ends.

export const toDate = (s) => new Date(s + "T00:00:00Z");
export const iso = (d) => d.toISOString().slice(0, 10);
export const addDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const daysInclusive = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000) + 1;
// Round to cents. toFixed(6) first so values like 4.015 (stored as 4.01499999...) round up correctly.
export const round2 = (n) => Math.round(Number((Number(n) * 100).toFixed(6))) / 100;
// GST at 10%, computed in whole cents.
export const gstFor = (subtotal) => Math.round(Math.round(Number(subtotal) * 100) / 10) / 100;
export const todayPerth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(new Date());
const minD = (a, b) => (a < b ? a : b);
const maxD = (a, b) => (a > b ? a : b);

// Add n months, clamping to the last day of the target month (31 Jan + 1 month = 28/29 Feb).
export function addMonths(s, n) {
  const d = toDate(s);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + n, day = d.getUTCDate();
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(y, m, Math.min(day, last))));
}

function cycleBounds(ag, k) {
  if (ag.billing_anchor === "calendar_month") {
    const s = toDate(ag.start_date);
    const fullStart = iso(new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + k, 1)));
    return { fullStart, fullEnd: addDays(addMonths(fullStart, 1), -1) };
  }
  if (ag.billing_anchor === "start_date") {
    return { fullStart: addMonths(ag.start_date, k), fullEnd: addDays(addMonths(ag.start_date, k + 1), -1) };
  }
  const fullStart = addDays(ag.start_date, 30 * k); // every_30_days (default)
  return { fullStart, fullEnd: addDays(fullStart, 29) };
}

// Cycles from the start up to the one containing `asOf` (or the end date), plus `lookahead` future cycles.
// Each: { index, start, end, fullStart, fullEnd, complete, current, future }.
export function billingPeriods(ag, asOf = todayPerth(), lookahead = 0) {
  const out = [];
  if (!ag?.start_date) return out;
  let ahead = 0;
  for (let k = 0; k < 2000; k++) {
    const { fullStart, fullEnd } = cycleBounds(ag, k);
    if (ag.end_date && fullStart > ag.end_date) break;
    if (fullStart > asOf) { if (ahead >= lookahead) break; ahead++; }
    const start = maxD(fullStart, ag.start_date);
    const end = ag.end_date ? minD(fullEnd, ag.end_date) : fullEnd;
    if (start > end) continue;
    out.push({ index: k, start, end, fullStart, fullEnd, complete: end < asOf, current: start <= asOf && asOf <= end, future: start > asOf });
  }
  return out;
}

const aud = (n) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(n || 0);
const pctLabel = (p) => `${Number(p).toLocaleString("en-AU", { maximumFractionDigits: 3 })}%`;
const short = (s) => toDate(s).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });

// spendByDate: obj of 'YYYY-MM-DD' -> spend on the creator's ads.
export function spendBetween(spendByDate, start, end) {
  let total = 0;
  for (const [d, v] of Object.entries(spendByDate)) if (d >= start && d <= end) total += Number(v) || 0;
  return round2(total);
}

function usageLine(ag, p) {
  const fee = Number(ag.usage_fee) || 0;
  if (fee <= 0) return null;
  const days = daysInclusive(p.start, p.end), fullDays = daysInclusive(p.fullStart, p.fullEnd);
  const upfront = ag.usage_timing === "advance" ? ", paid upfront" : "";
  if (ag.usage_fee_period === "month") {
    const partial = days < fullDays;
    const per = ag.billing_anchor === "every_30_days" ? "30 days" : "month";
    return { kind: "usage", description: `Usage fee, ${short(p.start)} – ${short(p.end)}`,
      detail: (partial ? `${aud(fee)} per ${per}, ${days} of ${fullDays} days` : `${aud(fee)} per ${per}`) + upfront,
      amount: round2(partial ? (fee * days) / fullDays : fee) };
  }
  if (ag.usage_fee_period === "week") return { kind: "usage", description: `Usage fee, ${short(p.start)} – ${short(p.end)}`, detail: `${aud(fee)} per week, ${days} days${upfront}`, amount: round2((fee * days) / 7) };
  if (ag.usage_fee_period === "one_off" && p.index === 0) return { kind: "usage", description: "Usage fee", detail: "One-off", amount: round2(fee) };
  return null;
}

function shareLine(ag, win, spendByDate) {
  // Spend before share_from was already paid for outside the portal.
  if (win && ag.share_from && win.start < ag.share_from) win = win.end < ag.share_from ? null : { start: ag.share_from, end: win.end };
  const pct = Number(ag.spend_pct) || 0;
  if (pct <= 0 || !win) return { line: null, spend: win ? spendBetween(spendByDate, win.start, win.end) : 0 };
  const spend = spendBetween(spendByDate, win.start, win.end);
  return { spend, line: { kind: "spend", description: `${pctLabel(pct)} of ad spend, ${short(win.start)} – ${short(win.end)}`,
    detail: `${pctLabel(pct)} of ${aud(spend)} spent on your ads`, amount: round2((spend * pct) / 100) } };
}

function contentLine(ag, p) {
  const content = Number(ag.content_fee) || 0;
  if (content <= 0) return null;
  const d = ag.content_fee_date || ag.start_date;
  const inThis = p.index === 0 ? d <= p.end : d >= p.start && d <= p.end;
  return inThis ? { kind: "content", description: "Content fee", detail: "One-off, for making the ads", amount: round2(content) } : null;
}

function totals(lines, gstRegistered) {
  const subtotal = round2(lines.reduce((s, l) => s + l.amount, 0));
  const gst = gstRegistered ? gstFor(subtotal) : 0;
  return { subtotal, gst, total: round2(subtotal + gst) };
}

// Arrears-style earnings for one period (usage + % of that period's spend). Kept for callers/tests.
export function periodEarnings(ag, period, spendByDate, gstRegistered = false) {
  const share = shareLine(ag, { start: period.start, end: period.end }, spendByDate);
  const lines = [usageLine({ ...ag, usage_timing: "arrears" }, period), share.line, contentLine(ag, period)].filter(Boolean);
  return { spend: share.spend, lines, ...totals(lines, gstRegistered), dueDate: addDays(period.end, Number(ag.payment_terms_days) || 0),
    settled: !!ag.billed_from && period.end < ag.billed_from };
}

// Invoice rows for one agreement. Row: { agreement, kind, period, spendWindow, invoiceDate, ready, current,
// lines, spend, subtotal, gst, total, dueDate, settled }. `ready` = can be invoiced now.
export function billingRows(ag, spendByDate, gstRegistered, asOf = todayPerth()) {
  const advance = ag.usage_timing === "advance";
  const terms = Number(ag.payment_terms_days) || 0;
  const periods = billingPeriods(ag, asOf, advance ? 1 : 0);
  const rows = [];
  periods.forEach((p, i) => {
    const prev = i > 0 ? periods[i - 1] : null;
    const win = advance ? (prev ? { start: prev.start, end: prev.end } : null) : { start: p.start, end: p.end };
    const share = shareLine(ag, win, spendByDate);
    const lines = [usageLine(ag, p), share.line, contentLine(ag, p)].filter(Boolean);
    const invoiceDate = advance ? p.start : addDays(p.end, 1);
    rows.push({ agreement: ag, kind: "cycle", period: p, spendWindow: win, invoiceDate, ready: invoiceDate <= asOf, current: p.current,
      lines, spend: share.spend, ...totals(lines, gstRegistered),
      dueDate: addDays(advance ? p.start : p.end, terms),
      settled: !!ag.billed_from && (advance ? p.start : p.end) < ag.billed_from });
  });
  // Advance billing: once the agreement has ended, settle the last cycle's % of spend.
  const last = periods[periods.length - 1];
  if (advance && ag.end_date && last && last.end === ag.end_date && Number(ag.spend_pct) > 0) {
    const d = addDays(ag.end_date, 1);
    const win = { start: last.start, end: last.end };
    const share = shareLine(ag, win, spendByDate);
    const lines = [share.line].filter(Boolean);
    rows.push({ agreement: ag, kind: "final", period: { index: last.index + 1, start: d, end: d, fullStart: d, fullEnd: d, complete: d < asOf, current: false, future: d > asOf },
      spendWindow: win, invoiceDate: d, ready: d <= asOf, current: false, lines, spend: share.spend, ...totals(lines, gstRegistered),
      dueDate: addDays(d, terms), settled: !!ag.billed_from && d < ag.billed_from });
  }
  return rows;
}

// Every row of every agreement, newest first.
export function allPeriods(agreements, spendByDate, gstRegistered, asOf = todayPerth()) {
  const rows = agreements.flatMap((ag) => billingRows(ag, spendByDate, gstRegistered, asOf));
  return rows.sort((a, b) => (a.invoiceDate < b.invoiceDate ? 1 : a.invoiceDate > b.invoiceDate ? -1 : 0));
}

// What the creator is earning in the cycle running today: usage for this cycle + % of this cycle's spend so far.
export function cycleNow(ag, spendByDate, asOf = todayPerth()) {
  if (!ag) return null;
  const p = billingPeriods(ag, asOf).find((x) => x.current);
  if (!p) return null;
  const from = ag.share_from && ag.share_from > p.start ? ag.share_from : p.start; // spend before share_from was paid already
  const spend = from <= asOf ? spendBetween(spendByDate, from, minD(p.end, asOf)) : 0;
  const usage = usageLine(ag, p)?.amount ?? 0;
  const share = round2((spend * (Number(ag.spend_pct) || 0)) / 100);
  return { period: p, spend, usage, share, total: round2(usage + share) };
}

// First day of ad spend that hasn't been billed yet: the day after the last invoiced or settled spend window,
// never before the agreement start or share_from. rows must already carry .invoice (or not).
export function unbilledFrom(ag, rows) {
  if (!ag) return null;
  let from = maxD(ag.start_date, ag.share_from || ag.start_date);
  for (const r of rows) {
    if (r.agreement.id !== ag.id || !r.spendWindow) continue;
    const billed = r.settled || (r.invoice && r.invoice.status !== "void");
    if (billed && addDays(r.spendWindow.end, 1) > from) from = addDays(r.spendWindow.end, 1);
  }
  return from;
}

// The agreement in force today, else the next one to start, else the most recent.
export function currentAgreement(agreements, asOf = todayPerth()) {
  const live = agreements.filter((a) => a.start_date <= asOf && (!a.end_date || a.end_date >= asOf));
  if (live.length) return [...live].sort((a, b) => (a.start_date < b.start_date ? 1 : -1))[0];
  const next = agreements.filter((a) => a.start_date > asOf).sort((a, b) => (a.start_date < b.start_date ? -1 : 1))[0];
  return next ?? [...agreements].sort((a, b) => (a.start_date < b.start_date ? 1 : -1))[0] ?? null;
}

// Do two agreements' date ranges overlap? (open end = ongoing)
export function overlaps(a, b) {
  const aEnd = a.end_date || "9999-12-31", bEnd = b.end_date || "9999-12-31";
  return a.start_date <= bEnd && b.start_date <= aEnd;
}

// Contiguous daily series (zero-filled) between two dates.
export function dailySeries(daily, start, end) {
  const by = Object.fromEntries(daily.map((d) => [d.date, d]));
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(by[d] ?? { date: d, spend: 0, impressions: 0, clicks: 0, link_clicks: 0 });
  return out;
}
