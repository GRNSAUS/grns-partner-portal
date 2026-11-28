// Billing maths shared by the creator dashboard, the admin views and invoice generation.
// All dates are 'YYYY-MM-DD' strings in the ad account's time zone (Australia/Perth).

export const toDate = (s) => new Date(s + "T00:00:00Z");
export const iso = (d) => d.toISOString().slice(0, 10);
export const addDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const daysInclusive = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000) + 1;
export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const todayPerth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(new Date());

// Add n months, clamping to the last day of the target month (31 Jan + 1 month = 28/29 Feb).
export function addMonths(s, n) {
  const d = toDate(s);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + n, day = d.getUTCDate();
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(y, m, Math.min(day, last))));
}

// Monthly billing periods for an agreement, from its start up to the period containing `asOf`
// (or its end date). Each period: { index, start, end, fullStart, fullEnd, complete, current }.
export function billingPeriods(ag, asOf = todayPerth()) {
  const out = [];
  if (!ag?.start_date || ag.start_date > asOf) return out;
  const stop = ag.end_date && ag.end_date < asOf ? ag.end_date : asOf;
  for (let k = 0; k < 1200; k++) {
    let fullStart, fullEnd;
    if (ag.billing_anchor === "calendar_month") {
      const s = toDate(ag.start_date);
      fullStart = iso(new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + k, 1)));
      fullEnd = addDays(addMonths(fullStart, 1), -1);
    } else {
      fullStart = addMonths(ag.start_date, k);
      fullEnd = addDays(addMonths(ag.start_date, k + 1), -1);
    }
    if (fullStart > stop) break;
    const start = fullStart < ag.start_date ? ag.start_date : fullStart;
    const end = ag.end_date && ag.end_date < fullEnd ? ag.end_date : fullEnd;
    if (start > end) break;
    out.push({ index: k, start, end, fullStart, fullEnd, complete: end < asOf, current: start <= asOf && asOf <= end });
  }
  return out;
}

const aud = (n) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(n || 0);
const pctLabel = (p) => `${Number(p).toLocaleString("en-AU", { maximumFractionDigits: 3 })}%`;

// spendByDate: Map/obj of 'YYYY-MM-DD' -> spend for the creator's ads.
export function spendBetween(spendByDate, start, end) {
  let total = 0;
  for (const [d, v] of Object.entries(spendByDate)) if (d >= start && d <= end) total += Number(v) || 0;
  return round2(total);
}

// What the creator earns for one billing period under one agreement.
export function periodEarnings(ag, period, spendByDate, gstRegistered = false) {
  const spend = spendBetween(spendByDate, period.start, period.end);
  const lines = [];
  const fee = Number(ag.usage_fee) || 0;
  const days = daysInclusive(period.start, period.end);
  const fullDays = daysInclusive(period.fullStart, period.fullEnd);

  if (fee > 0) {
    if (ag.usage_fee_period === "month") {
      const partial = days < fullDays;
      lines.push({
        kind: "usage", description: "Usage fee (whitelisting)",
        detail: partial ? `${aud(fee)}/month, ${days} of ${fullDays} days` : `${aud(fee)}/month`,
        amount: round2(partial ? (fee * days) / fullDays : fee),
      });
    } else if (ag.usage_fee_period === "week") {
      lines.push({ kind: "usage", description: "Usage fee (whitelisting)", detail: `${aud(fee)}/week, ${days} days`, amount: round2((fee * days) / 7) });
    } else if (ag.usage_fee_period === "one_off" && period.index === 0) {
      lines.push({ kind: "usage", description: "Usage fee (whitelisting)", detail: "One-off", amount: round2(fee) });
    }
  }

  const pct = Number(ag.spend_pct) || 0;
  if (pct > 0) {
    lines.push({ kind: "spend", description: `${pctLabel(pct)} of ad spend`, detail: `${pctLabel(pct)} of ${aud(spend)} spent on your ads`, amount: round2((spend * pct) / 100) });
  }

  const content = Number(ag.content_fee) || 0;
  if (content > 0) {
    const d = ag.content_fee_date || ag.start_date;
    const inThis = period.index === 0 ? d <= period.end : d >= period.start && d <= period.end;
    if (inThis) lines.push({ kind: "content", description: "Content fee", detail: "One-off", amount: round2(content) });
  }

  const subtotal = round2(lines.reduce((s, l) => s + l.amount, 0));
  const gst = gstRegistered ? round2(subtotal * 0.1) : 0;
  return {
    spend, lines, subtotal, gst, total: round2(subtotal + gst),
    dueDate: addDays(period.end, Number(ag.payment_terms_days) || 0),
    // paid outside the portal (before it went live): shown for reference, never owed or invoiced
    settled: !!ag.billed_from && period.end < ag.billed_from,
  };
}

// Every period of every agreement, newest first, with earnings attached.
export function allPeriods(agreements, spendByDate, gstRegistered, asOf = todayPerth()) {
  const rows = [];
  for (const ag of agreements) {
    for (const p of billingPeriods(ag, asOf)) rows.push({ agreement: ag, period: p, ...periodEarnings(ag, p, spendByDate, gstRegistered) });
  }
  return rows.sort((a, b) => (a.period.start < b.period.start ? 1 : -1));
}

// The agreement in force today, else the most recent one.
export function currentAgreement(agreements, asOf = todayPerth()) {
  const live = agreements.filter((a) => a.start_date <= asOf && (!a.end_date || a.end_date >= asOf));
  const pool = live.length ? live : agreements;
  return [...pool].sort((a, b) => (a.start_date < b.start_date ? 1 : -1))[0] ?? null;
}

// Contiguous daily series (zero-filled) between two dates.
export function dailySeries(daily, start, end) {
  const by = Object.fromEntries(daily.map((d) => [d.date, d]));
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(by[d] ?? { date: d, spend: 0, impressions: 0, clicks: 0, link_clicks: 0 });
  return out;
}
