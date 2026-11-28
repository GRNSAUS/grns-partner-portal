import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY, PORTAL_URL } from "./config.js";
import * as B from "./billing.js";

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const app = document.getElementById("app");
const tip = document.getElementById("tooltip");

// ------------------------------------------------------------------ helpers
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);
const money0 = (n) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 }).format(Number(n) || 0);
const int = (n) => new Intl.NumberFormat("en-AU").format(Math.round(Number(n) || 0));
const fmtDate = (s) => (s ? B.toDate(s).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const fmtShort = (s) => (s ? B.toDate(s).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" }) : "");
const fmtRange = (a, b) => `${fmtShort(a)} – ${fmtDate(b)}`;
const fmtWhen = (ts) => (ts ? new Date(ts).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Australia/Perth" }) : "never");
const pct = (p) => `${Number(p).toLocaleString("en-AU", { maximumFractionDigits: 3 })}%`;
const ordinal = (n) => n + (["th", "st", "nd", "rd"][(n % 100 - 20) % 10] || ["th", "st", "nd", "rd"][n % 100] || "th");
const must = (res) => { if (res.error) throw new Error(res.error.message); return res.data; };
const val = (v) => (v === "" || v === undefined ? null : v);

async function callFn(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); msg = j.error || msg; } catch { /* keep message */ }
    throw new Error(msg);
  }
  return data;
}

function toast(msg, kind = "") {
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), kind === "bad" ? 6000 : 3000);
}

function confirmDialog(message, okLabel = "Confirm") {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.innerHTML = `<div class="dbody"><p>${esc(message)}</p></div><div class="dfoot"><button class="btn" value="no">Cancel</button><button class="btn primary" value="yes">${esc(okLabel)}</button></div>`;
    document.body.appendChild(d);
    d.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (b) { d.close(); d.remove(); resolve(b.value === "yes"); }
    });
    d.addEventListener("cancel", () => { d.remove(); resolve(false); });
    d.showModal();
  });
}

const statusPill = (s) => {
  const map = {
    ACTIVE: ["good", "Active"], PAUSED: ["", "Paused"], ADSET_PAUSED: ["", "Paused"], CAMPAIGN_PAUSED: ["", "Paused"],
    IN_PROCESS: ["warn", "In review"], PENDING_REVIEW: ["warn", "In review"], PREAPPROVED: ["warn", "In review"],
    DISAPPROVED: ["bad", "Rejected"], WITH_ISSUES: ["bad", "Issue"], ARCHIVED: ["", "Archived"],
  };
  const [k, label] = map[s] ?? ["", s ? s.toLowerCase().replace(/_/g, " ") : "Unknown"];
  return `<span class="pill ${k}">${esc(label)}</span>`;
};

const creatorStatusPill = (s) => `<span class="pill ${s === "active" ? "good" : s === "paused" ? "warn" : ""}">${esc(s[0].toUpperCase() + s.slice(1))}</span>`;

// ------------------------------------------------------------------ state, actions, routing
const state = { user: null, role: null, creatorId: null };
let actions = {};
let chartRedraw = null;
// Server-made PDF of an invoice (row level security decides who can download what).
async function downloadPdf(id, number) {
  const { data: { session } } = await sb.auth.getSession();
  const res = await fetch(`${SUPABASE_URL}/functions/v1/invoice-pdf`, {
    method: "POST", body: JSON.stringify({ id }),
    headers: { "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session?.access_token ?? ""}` },
  });
  if (!res.ok) throw new Error("Couldn't create the PDF. Please try again.");
  const href = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href, download: `${number || "invoice"}.pdf` });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10000);
}
const baseActions = {
  logout: async () => { await sb.auth.signOut(); },
  pdf: (el) => downloadPdf(el.dataset.id, el.dataset.number),
};
const setActions = (obj) => { actions = { ...baseActions, ...obj }; };

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el || !actions[el.dataset.act]) return;
  e.preventDefault();
  if (el.dataset.busy) return; // ignore double clicks while the action runs
  el.dataset.busy = "1";
  if (el.tagName === "BUTTON") el.disabled = true;
  Promise.resolve(actions[el.dataset.act](el, e))
    .catch((err) => toast(err.message, "bad"))
    .finally(() => { delete el.dataset.busy; if (el.isConnected && el.tagName === "BUTTON") el.disabled = false; });
});
document.addEventListener("submit", (e) => {
  const f = e.target.closest("form[data-form]");
  if (!f || !actions[f.dataset.form]) return;
  e.preventDefault();
  const btn = f.querySelector("[type=submit]");
  if (btn) btn.disabled = true;
  const data = Object.fromEntries(new FormData(f));
  f.querySelectorAll("input[type=checkbox]").forEach((c) => { data[c.name] = c.checked; });
  Promise.resolve(actions[f.dataset.form](f, data))
    .catch((err) => toast(err.message, "bad"))
    .finally(() => { if (btn && btn.isConnected) btn.disabled = false; });
});
document.addEventListener("change", (e) => {
  const el = e.target.closest("[data-change]");
  if (el && actions[el.dataset.change]) Promise.resolve(actions[el.dataset.change](el, e)).catch((err) => toast(err.message, "bad"));
});
window.addEventListener("resize", () => chartRedraw?.());
window.addEventListener("hashchange", () => route());

async function loadRole() {
  if (state.role) return;
  // Throw on errors (don't cache "no access" because of a network blip).
  const adm = await sb.from("admins").select("user_id").eq("user_id", state.user.id).maybeSingle();
  if (adm.error) throw new Error(adm.error.message);
  if (adm.data) { state.role = "admin"; return; }
  const c = await sb.from("creators").select("id").eq("user_id", state.user.id).maybeSingle();
  if (c.error) throw new Error(c.error.message);
  if (c.data) { state.role = "creator"; state.creatorId = c.data.id; return; }
  state.role = "none";
}

let routeSeq = 0;
async function route() {
  tip.hidden = true;
  chartRedraw = null;
  if (!state.user) return renderLogin();
  const seq = ++routeSeq;
  try { await loadRole(); } catch (err) {
    app.innerHTML = `<div class="login"><div class="box"><div class="brand">GRNS <span>Partners</span></div><p class="err">Couldn't connect: ${esc(err.message)}</p><button class="btn primary" onclick="location.reload()">Try again</button></div></div>`;
    return;
  }
  if (seq !== routeSeq) return;
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  try {
    if (parts[0] === "invoice" && parts[1]) return await renderInvoice(parts[1]);
    if (state.role === "admin") {
      if (parts[0] !== "admin") { location.replace("#/admin"); return; }
      if (parts[1] === "creator" && parts[2]) return await renderAdminCreator(parts[2], parts[3] || "dashboard");
      if (parts[1] === "ads") return await renderAdminAds(parts[2] || "unassigned");
      if (parts[1] === "settings") return await renderAdminSettings();
      if (parts[1] === "creators") return await renderAdminHome();
      return await renderAdminDashboard(parts[2] || "30");
    }
    if (state.role === "creator") return await renderCreatorPage(parts[0] || "overview");
    return renderNoAccess();
  } catch (err) {
    console.error(err);
    shell(`<div class="notice bad">Something went wrong loading this page: ${esc(err.message)}</div>`);
  }
}

function shell(content, active = "") {
  const links = state.role === "admin"
    ? [["#/admin", "Dashboard", "dash"], ["#/admin/creators", "Creators", "home"], ["#/admin/ads", "Meta Ads", "ads"], ["#/admin/settings", "Settings", "settings"]]
    : state.role === "creator"
      ? [["#/overview", "Overview", "overview"], ["#/ads", "Your Ads", "ads"], ["#/payments", "Payments", "payments"], ["#/profile", "Profile", "profile"]]
      : [];
  app.innerHTML = `
    <header class="top"><div class="wrap">
      <a class="brand" href="#/">GRNS <span>Partners</span></a>
      <nav>${links.map(([h, l, k]) => `<a href="${h}" class="${k === active ? "on" : ""}">${l}</a>`).join("")}</nav>
      <div class="who"><span class="email">${esc(state.user?.email)}</span><button data-act="logout">Sign out</button></div>
    </div></header>
    <main class="wrap">${content}</main>`;
}

// ------------------------------------------------------------------ login
// Passwordless: enter email, get a 6-digit code by email, type it in.
function renderLogin(step = "email", email = "") {
  const sendCode = async (addr) => {
    const { error } = await sb.auth.signInWithOtp({ email: addr, options: { shouldCreateUser: false } });
    // Unknown emails fail with "Signups not allowed"; show the code step anyway so we don't reveal who has a login.
    if (error && !/signups? not allowed|not found/i.test(error.message)) throw new Error(/rate|seconds/i.test(error.message) ? "Please wait a moment before asking for another code." : error.message);
  };
  setActions({
    "send-code": async (f, d) => {
      const addr = d.email.trim().toLowerCase();
      await sendCode(addr);
      renderLogin("code", addr);
    },
    "verify-code": async (f, d) => {
      const err = f.querySelector(".err");
      err.textContent = "";
      const { error } = await sb.auth.verifyOtp({ email, token: d.code.replace(/\D/g, ""), type: "email" });
      if (error) err.textContent = /expired|invalid/i.test(error.message) ? "That code is wrong or has expired. Check the latest email, or send a new code." : error.message;
    },
    resend: async () => { await sendCode(email); toast("New code sent", "good"); },
    restart: () => renderLogin("email"),
  });
  const inner = step === "code"
    ? `<p class="muted" style="margin-bottom:24px">We've emailed a 6-digit code to <b style="color:var(--ink)">${esc(email)}</b>. It can take a minute to arrive.</p>
       <form class="form" data-form="verify-code">
         <label class="field">Sign-in code<input type="text" name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="8" pattern="[0-9 ]{6,8}" placeholder="123456" style="font-size:24px;letter-spacing:6px;text-align:center" autofocus></label>
         <p class="err" aria-live="polite"></p>
         <button class="btn primary" type="submit">Sign in</button>
       </form>
       <p class="muted small" style="margin-top:20px">No email? Check spam, or <a href="#" data-act="resend">send a new code</a>. Wrong email? <a href="#" data-act="restart">Start again</a>.</p>`
    : `<p class="muted" style="margin-bottom:24px">Sign in to see your partnership ads, spend and payments. No password needed.</p>
       <form class="form" data-form="send-code">
         <label class="field">Email<input type="email" name="email" required autocomplete="email" value="${esc(email)}" autofocus></label>
         <button class="btn primary" type="submit">Email me a sign-in code</button>
       </form>
       <p class="muted small" style="margin-top:20px">Use the email you gave the GRNS team. Can't get in? Message us and we'll sort it.</p>`;
  app.innerHTML = `<div class="login"><div class="box"><div class="brand">GRNS <span>Partners</span></div>${inner}</div></div>`;
  app.querySelector("[autofocus]")?.focus();
}

function renderNoAccess() {
  setActions({});
  shell(`<div class="card" style="max-width:560px"><h2>No Partnership Found</h2>
    <p class="muted" style="margin-top:8px">This login isn't linked to a GRNS partnership yet. Message the GRNS team and we'll sort it out.</p></div>`);
}

// ------------------------------------------------------------------ data
async function loadSettings() {
  const r = await sb.from("settings").select("value").eq("key", "business").maybeSingle();
  return r.data?.value ?? {};
}

async function loadCreatorBundle(cid, { asCreator = false } = {}) {
  const [creator, agreements, ads, daily, invoices, life] = await Promise.all([
    sb.from("creators").select("*").eq("id", cid).single().then(must),
    sb.from("agreements").select("*").eq("creator_id", cid).order("start_date").then(must),
    sb.from("meta_ads").select("ad_id,ad_name,label,adset_id,adset_name,campaign_name,effective_status,created_time,thumbnail_url,synced_at").eq("creator_id", cid).then(must),
    sb.rpc("creator_spend_daily", { p_creator: cid }).then(must),
    sb.from("invoices").select("*").eq("creator_id", cid).order("period_start", { ascending: false }).then(must),
    sb.rpc("creator_ad_totals", { p_creator: cid }).then(must),
  ]);
  const today = B.todayPerth();
  const visibleInvoices = asCreator ? invoices.filter((i) => i.status !== "draft") : invoices;
  const spendByDate = Object.fromEntries((daily ?? []).map((d) => [d.date, Number(d.spend)]));
  const periods = B.allPeriods(agreements, spendByDate, creator.gst_registered, today).map((p) => ({
    ...p,
    invoice: visibleInvoices.find((i) => i.agreement_id === p.agreement.id && i.period_start === p.period.start && i.period_end === p.period.end && i.status !== "void"),
  }));
  const current = B.currentAgreement(agreements, today);
  const now = B.cycleNow(current, spendByDate, today); // the cycle running today
  // Spend shown to the creator: since their last billed cycle (or the last 30 days when there are no terms yet).
  const unbilled = B.unbilledFrom(current, periods);
  const since = unbilled && unbilled <= today ? unbilled : B.addDays(today, -29);
  const sinceTotals = await sb.rpc("creator_ad_totals", { p_creator: cid, p_from: since, p_to: today }).then(must);
  const lastPaid = visibleInvoices.filter((i) => i.status === "paid").sort((x, y) => (x.paid_date < y.paid_date ? 1 : -1))[0] ?? null;
  return {
    creator, agreements, ads, daily: daily ?? [], spendByDate, invoices: visibleInvoices, periods, current, now, today,
    since, sinceIsBilling: !!unbilled && unbilled <= today, sinceSpend: B.spendBetween(spendByDate, since, today), lastPaid,
    life: Object.fromEntries((life ?? []).map((t) => [t.ad_id, t])),
    sinceTotals: Object.fromEntries((sinceTotals ?? []).map((t) => [t.ad_id, t])),
  };
}

const rowLabel = (p) => (p.kind === "final" ? "Final ad spend share" : `For ${fmtRange(p.period.start, p.period.end)}`);
const byInvoiceDate = (x, y) => (x.invoiceDate < y.invoiceDate ? -1 : x.invoiceDate > y.invoiceDate ? 1 : 0);
const readyToInvoice = (b) => b.periods.filter((p) => p.ready && !p.invoice && !p.settled && p.total > 0);

// Next amount the creator is owed: oldest unpaid issued invoice, else oldest cycle ready to invoice,
// else the next upcoming invoice (an estimate while its ad spend is still adding up).
function nextPayment(b) {
  const unpaid = b.invoices.filter((i) => i.status === "issued").sort((x, y) => (x.due_date < y.due_date ? -1 : 1));
  if (unpaid.length) return { amount: unpaid[0].total, due: unpaid[0].due_date, label: `Invoice ${unpaid[0].number}`, estimate: false };
  const ready = readyToInvoice(b).sort(byInvoiceDate);
  if (ready.length) return { amount: ready[0].total, due: ready[0].dueDate, label: rowLabel(ready[0]), estimate: false };
  const upcoming = b.periods.filter((p) => !p.ready && !p.settled && p.total > 0).sort(byInvoiceDate);
  if (upcoming.length) {
    const u = upcoming[0];
    return { amount: u.total, due: u.dueDate, label: u.lines.some((l) => l.kind === "spend") ? "Estimate, ad spend still adding up" : rowLabel(u), estimate: true };
  }
  return null;
}

function earningsSummary(ag) {
  if (!ag) return "No terms yet";
  const parts = [];
  const per = { month: ag.billing_anchor === "every_30_days" ? "30 days" : "month", week: "week", one_off: "one-off" }[ag.usage_fee_period];
  if (Number(ag.usage_fee) > 0 && per) parts.push(ag.usage_fee_period === "one_off" ? `${money0(ag.usage_fee)} usage fee` : `${money0(ag.usage_fee)} every ${per === "month" ? "month" : per}`.replace("every 30 days", "per 30 days"));
  if (Number(ag.spend_pct) > 0) parts.push(`${pct(ag.spend_pct)} of ad spend`);
  return parts.join(" + ") || "No usage fee";
}

// Friendly ad name for creators: admin label, else the Meta name without file extensions / "Copy" / version tags.
function adName(a) {
  if (a.label) return a.label;
  const n = String(a.ad_name ?? "")
    .replace(/\.(mov|mp4|m4v|jpg|jpeg|png)\b/gi, "")
    .replace(/\s*[–-]\s*copy(\s*\d+)?\b/gi, "")
    .replace(/\s*\(\d+\)/g, "")
    .replace(/\s*-\s*T\b/g, "")
    .replace(/_/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return n ? n[0].toUpperCase() + n.slice(1) : "Partnership ad";
}

// ------------------------------------------------------------------ chart
function niceStep(v) {
  if (v <= 0) return 1;
  const e = 10 ** Math.floor(Math.log10(v));
  const f = v / e;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e;
}

function roundedTop(x, y, w, h, r) {
  if (h <= 0) return "";
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function drawChart(el, series, opts = {}) {
  const W = Math.max(280, el.clientWidth), H = 230, padL = 56, padR = 4, padT = 10, padB = 28;
  const iw = W - padL - padR, ih = H - padT - padB;
  const max = Math.max(0, ...series.map((d) => Number(d.spend)));
  const step = niceStep(max / 4 || 2.5);
  const top = step * 4;
  const n = series.length || 1;
  const slot = iw / n;
  const gap = slot > 6 ? 2 : slot > 3 ? 1 : 0;
  const bw = Math.min(48, Math.max(1, slot - gap)); // keep bars slim when there are only a few days
  const y = (v) => padT + ih - (v / top) * ih;
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 90))));

  const grid = [0, 1, 2, 3, 4].map((i) => {
    const v = step * i;
    return `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" stroke="var(--grid)" stroke-width="1"/>
      <text x="${padL - 8}" y="${y(v) + 4}" text-anchor="end">${money0(v)}</text>`;
  }).join("");
  const bars = series.map((d, i) => {
    const h = (Number(d.spend) / top) * ih;
    return `<path data-i="${i}" d="${roundedTop(padL + i * slot + (slot - bw) / 2, padT + ih - h, bw, h, 4)}" fill="var(--bar)"/>`;
  }).join("");
  const labels = series.map((d, i) => (i % every === 0 ? `<text x="${padL + i * slot + slot / 2}" y="${H - 8}" text-anchor="middle">${fmtShort(d.date)}</text>` : "")).join("");

  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="Daily ad spend, ${series.length} days, total ${money(series.reduce((s, d) => s + Number(d.spend), 0))}">
    <g class="axis">${grid}${labels}</g><g class="bars">${bars}</g>
    <rect class="hit" x="${padL}" y="${padT}" width="${iw}" height="${ih}" fill="transparent"/></svg>`;

  const svg = el.querySelector("svg");
  const paths = [...svg.querySelectorAll(".bars path")];
  const reset = () => { tip.hidden = true; paths.forEach((p) => p.setAttribute("fill", "var(--bar)")); };
  svg.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const i = Math.floor((e.clientX - r.left - padL) / slot);
    if (i < 0 || i >= series.length) return reset();
    const d = series[i];
    paths.forEach((p, j) => p.setAttribute("fill", j === i ? "var(--bar)" : "var(--bar-dim)"));
    tip.innerHTML = `<b>${money(d.spend)}</b><span>${fmtDate(d.date)} · ${opts.sub ? opts.sub(d) : `${int(d.impressions)} impressions`}</span>`;
    tip.style.left = `${r.left + padL + i * slot + slot / 2}px`;
    tip.style.top = `${r.top + Math.min(y(Number(d.spend)), padT + ih - 4)}px`;
    tip.hidden = false;
  });
  svg.addEventListener("pointerleave", reset);
}

// ------------------------------------------------------------------ creator views (shared with admin preview)
const perthDate = (ts) => (ts ? new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(new Date(ts)) : "");

function billingDescription(ag) {
  if (ag.billing_anchor === "every_30_days") return `Every 30 days from ${fmtShort(ag.start_date)}`;
  if (ag.billing_anchor === "calendar_month") return "Calendar months";
  return `Monthly from the ${ordinal(B.toDate(ag.start_date).getUTCDate())}`;
}

function termsList(ag, creator) {
  if (!ag) return `<p class="muted">Your terms haven't been added yet.</p>`;
  const per = { month: ag.billing_anchor === "every_30_days" ? "30 days" : "month", week: "week", one_off: "one-off", none: "" }[ag.usage_fee_period];
  const fee = Number(ag.usage_fee) > 0 && ag.usage_fee_period !== "none" ? (ag.usage_fee_period === "one_off" ? `${money(ag.usage_fee)} one-off` : `${money(ag.usage_fee)} per ${per}`) : "None";
  const share = Number(ag.spend_pct) > 0;
  const terms = Number(ag.payment_terms_days) || 0;
  const paid = ag.usage_timing === "advance"
    ? `Usage fee at the start of each cycle${share ? ", ad spend share the cycle after" : ""}${terms ? `, within ${terms} days` : ""}`
    : `${terms} days after each cycle ends`;
  const future = ag.start_date > B.todayPerth();
  return `<dl class="terms">
      <dt>Usage fee</dt><dd>${fee}</dd>
      <dt>Share of ad spend</dt><dd>${share ? pct(ag.spend_pct) : "None"}</dd>
      ${Number(ag.content_fee) > 0 ? `<dt>Content fee</dt><dd>${money(ag.content_fee)}</dd>` : ""}
      <dt>${future ? "Starts" : "Started"}</dt><dd>${fmtDate(ag.start_date)}</dd>
      <dt>Ends</dt><dd>${ag.end_date ? fmtDate(ag.end_date) : "Ongoing"}</dd>
      <dt>Billing</dt><dd>${billingDescription(ag)}</dd>
      <dt>Paid</dt><dd>${paid}</dd>
      <dt>GST</dt><dd>${creator.gst_registered ? "Added (10%)" : "Not registered"}</dd>
    </dl>
    ${ag.notes ? `<p class="small muted" style="margin-top:14px;white-space:pre-line">${esc(ag.notes)}</p>` : ""}
    <p class="small muted" style="margin-top:14px">Fees are ex GST. Ad spend is what Meta reports for the ads running with your handle.</p>`;
}

function creatorOverview(b) {
  const now = b.now;
  const np = nextPayment(b);
  const synced = b.ads.reduce((m, a) => (a.synced_at > m ? a.synced_at : m), "");
  const notStarted = b.current && b.current.start_date > b.today;
  const pctShare = Number(b.current?.spend_pct) || 0;
  const settledBefore = b.periods.some((p) => p.settled);
  return `
    <div class="grid tiles">
      <div class="tile"><div class="label">${b.sinceIsBilling ? "Ad Spend Since Last Payment" : "Ad Spend, Last 30 Days"}</div><div class="value">${money0(b.sinceSpend)}</div>
        <div class="sub">Since ${fmtDate(b.since)}${b.sinceIsBilling && pctShare ? `. ${pct(pctShare)} of this goes on your next payment` : ""}</div></div>
      <div class="tile hero"><div class="label">Next Payment</div><div class="value">${np ? money(np.amount) : "None"}</div>
        <div class="sub">${np ? `${esc(np.label)}. Due ${fmtDate(np.due)}` : "Nothing owed right now"}</div>
        ${(() => { const due = readyToInvoice(b).sort(byInvoiceDate)[0]; if (!due) return "";
          const st = selfInvoiceState(b, due);
          return st === "ready" ? `<div style="margin-top:12px">${genButton(due, "btn sm accent")}</div>`
            : st === "profile" ? `<div style="margin-top:12px"><a class="btn sm accent" href="#/profile">Add bank details to invoice</a></div>`
            : st === "waiting" ? `<div class="sub" style="margin-top:8px">Invoice available once today's ad spend updates</div>` : ""; })()}</div>
      <div class="tile"><div class="label">This Cycle</div><div class="value">${money0(now?.total ?? 0)}</div>
        <div class="sub">${now ? `${fmtRange(now.period.start, now.period.end)}: ${money0(now.usage)} usage${b.current?.usage_timing === "advance" ? " (paid upfront)" : ""}${pctShare ? ` + ${money(now.share)} ad spend share so far` : ""}` : notStarted ? `Starts ${fmtDate(b.current.start_date)}` : esc(earningsSummary(b.current))}${b.creator.gst_registered ? ", plus GST" : ""}</div></div>
      <div class="tile"><div class="label">Last Payment</div><div class="value">${b.lastPaid ? money(b.lastPaid.total) : "None"}</div>
        <div class="sub">${b.lastPaid ? `Paid ${fmtDate(b.lastPaid.paid_date)}, invoice ${esc(b.lastPaid.number)}` : settledBefore ? "Earlier payments were made before this portal" : "No payments yet"}</div></div>
    </div>
    <div class="grid two" style="margin-top:16px">
      <div class="card">
        <div class="card-head"><div><h2>Daily Ad Spend</h2><p class="small muted">Updated daily from Meta${synced ? `. Last update ${fmtWhen(synced)}` : ""}</p></div>
          <div class="seg" role="tablist">
            <button data-act="range" data-range="since" class="on">${b.sinceIsBilling ? "Since last payment" : "Last 30 days"}</button>
            ${b.sinceIsBilling ? `<button data-act="range" data-range="30">Last 30 days</button>` : ""}
          </div></div>
        <div class="chart" id="spend-chart"></div>
        <details style="margin-top:8px"><summary class="small muted" style="cursor:pointer">Show as table</summary><div id="spend-table" class="table-wrap" style="margin-top:8px"></div></details>
      </div>
      <div class="card"><h2 style="margin-bottom:16px">Your Terms</h2>${termsList(b.current, b.creator)}</div>
    </div>`;
}

function mountOverviewChart(b) {
  const el = document.getElementById("spend-chart");
  if (!el) return;
  let range = "since";
  const draw = () => {
    const end = b.today;
    const start = range === "since" ? b.since : B.addDays(b.today, -(Number(range) - 1));
    const series = B.dailySeries(b.daily, start, end);
    drawChart(el, series);
    document.getElementById("spend-table").innerHTML = `<table><thead><tr><th>Date</th><th class="r">Spend</th><th class="r">Impressions</th><th class="r">Link clicks</th></tr></thead><tbody>
      ${[...series].reverse().map((d) => `<tr><td>${fmtDate(d.date)}</td><td class="r">${money(d.spend)}</td><td class="r">${int(d.impressions)}</td><td class="r">${int(d.link_clicks)}</td></tr>`).join("")}</tbody></table>`;
  };
  chartRedraw = draw;
  actions.range = (btn) => {
    range = btn.dataset.range;
    btn.parentElement.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === btn));
    draw();
  };
  draw();
}

function creatorAdsTable(b, { admin = false } = {}) {
  const sortKey = (a) => (Number(b.sinceTotals[a.ad_id]?.spend) || 0) * 1e6 + (Number(b.life[a.ad_id]?.spend) || 0);
  const rows = [...b.ads].sort((x, y) => sortKey(y) - sortKey(x));
  if (!rows.length) return `<div class="empty">No ads linked yet. ${admin ? "Assign ads from the Meta Ads page." : "They'll show here once your first ad goes live."}</div>`;
  return `<div class="table-wrap"><table>
    <thead><tr><th></th><th>Ad</th><th>Status</th><th class="r">Spend since ${fmtShort(b.since)}</th><th class="r">Impressions</th><th class="r">Link clicks</th>${admin ? `<th class="r">Lifetime spend</th><th>Name shown to creator</th><th></th>` : ""}</tr></thead>
    <tbody>${rows.map((a) => {
      const l = b.life[a.ad_id] ?? {}, p = b.sinceTotals[a.ad_id] ?? {};
      return `<tr>
        <td>${a.thumbnail_url ? `<img class="thumb" src="${esc(a.thumbnail_url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<div class="thumb"></div>`}</td>
        <td><div class="ad-name" ${admin ? `title="Meta name: ${esc(a.ad_name)}"` : ""}>${esc(adName(a))}</div><div class="small muted">Live since ${fmtDate(perthDate(a.created_time))}</div></td>
        <td>${statusPill(a.effective_status)}</td>
        <td class="r">${money(p.spend)}</td><td class="r">${int(p.impressions)}</td><td class="r">${int(p.link_clicks)}</td>
        ${admin ? `<td class="r">${money(l.spend)}</td><td><input type="text" value="${esc(a.label ?? "")}" placeholder="${esc(adName({ ad_name: a.ad_name }))}" data-change="label" data-ad="${esc(a.ad_id)}" style="min-width:180px"></td>
          <td><button class="btn sm" data-act="unassign" data-ad="${esc(a.ad_id)}">Unassign</button></td>` : ""}
      </tr>`;
    }).join("")}</tbody></table></div>`;
}

// Creator self-invoicing: what the button should do for a row ("ready", "waiting", "profile", or null).
const profileMissing = (c) => [!c.legal_name && "legal name", !c.abn && "ABN", !c.bsb && "BSB", !c.account_number && "account number"].filter(Boolean);
const creatorSyncedDate = (b) => { const s = b.ads.reduce((m, a) => (a.synced_at > m ? a.synced_at : m), ""); return s ? perthDate(s) : null; };
function selfInvoiceState(b, p) {
  if (!p.ready || p.invoice || p.settled || p.total <= 0) return null;
  if (profileMissing(b.creator).length) return "profile";
  if (waitingForSync(p, creatorSyncedDate(b))) return "waiting";
  return "ready";
}
const genButton = (p, cls = "btn sm primary") => `<button class="${cls}" data-act="gen-invoice" data-ag="${p.agreement.id}" data-start="${p.period.start}" data-end="${p.period.end}" data-total="${p.total}">Generate invoice</button>`;

// Has Meta spend been synced past the end of this row's ad spend window? (so the invoice isn't missing the last day)
const waitingForSync = (p, syncedDate) => !!(p.spendWindow && p.lines.some((l) => l.kind === "spend") && (!syncedDate || syncedDate <= p.spendWindow.end));

function periodStatus(p, admin, syncedDate) {
  const inv = p.invoice;
  if (inv?.status === "paid") return `<span class="pill good">Paid ${fmtShort(inv.paid_date)}</span>`;
  if (inv?.status === "issued") return `<span class="pill warn">Invoice ${esc(inv.number)}</span>`;
  if (inv?.status === "draft") return `<span class="pill">Draft ${esc(inv.number)}</span>`;
  if (p.settled) return `<span class="pill plain">Settled before portal</span>`;
  if (!p.ready) return `<span class="pill plain">${p.period.current ? "Running" : "Upcoming"}</span>`;
  if (p.total <= 0) return `<span class="pill plain">Nothing owed</span>`;
  if (!admin) return `<span class="pill warn">Due, invoice it</span>`;
  return waitingForSync(p, syncedDate) ? `<span class="pill warn">Waiting for Meta sync</span>` : `<span class="pill bad">Not invoiced</span>`;
}

function periodsTable(b, { admin = false, syncedDate = null } = {}) {
  if (!b.periods.length) return `<div class="empty">${b.agreements.length ? "Billing starts on your agreement start date." : "No terms added yet."}</div>`;
  return `<div class="table-wrap"><table>
    <thead><tr><th>Cycle</th><th class="r">Ad spend counted</th><th>Breakdown</th><th class="r">Subtotal</th><th class="r">GST</th><th class="r">Total</th><th>Due</th><th>Status</th><th></th></tr></thead>
    <tbody>${b.periods.map((p) => {
      const inv = p.invoice;
      const lines = inv ? inv.lines : p.lines;
      const w = p.spendWindow;
      const winNote = w && (w.start !== p.period.start || w.end !== p.period.end) ? `<div class="small muted">${fmtRange(w.start, w.end)}</div>` : "";
      const canInvoice = admin && p.ready && !inv && !p.settled && p.total > 0;
      return `<tr>
      <td><b>${p.kind === "final" ? "Final ad spend share" : fmtRange(p.period.start, p.period.end)}</b>
        ${!p.ready ? `<div class="small muted">${p.period.current ? "Running, figures update daily" : "Upcoming, estimate so far"}</div>` : p.period.current ? `<div class="small muted">Current cycle</div>` : ""}</td>
      <td class="r">${inv ? `<span class="muted">See breakdown</span>` : p.settled ? `<span class="muted">Paid before portal</span>` : w ? `${money(p.spend)}${winNote}` : `<span class="muted">None yet</span>`}</td>
      <td class="small">${lines.map((l) => `${esc(l.description)}: ${money(l.amount)}`).join("<br>") || `<span class="muted">Nothing this cycle</span>`}</td>
      <td class="r">${money(inv ? inv.subtotal : p.subtotal)}</td><td class="r">${money(inv ? inv.gst : p.gst)}</td><td class="r"><b>${money(inv ? inv.total : p.total)}</b></td>
      <td>${fmtDate(inv?.due_date ?? p.dueDate)}</td>
      <td>${periodStatus(p, admin, syncedDate)}</td>
      ${admin ? `<td>${canInvoice && !waitingForSync(p, syncedDate)
        ? `<button class="btn sm primary" data-act="create-invoice" data-ag="${p.agreement.id}" data-start="${p.period.start}" data-end="${p.period.end}">Create invoice</button>` : ""}</td>`
        : `<td>${(() => { const st = selfInvoiceState(b, p);
            return st === "ready" ? genButton(p) : st === "waiting" ? `<span class="small muted">Ready once today's ad spend updates</span>`
              : st === "profile" ? `<a class="btn sm" href="#/profile">Add bank details first</a>` : ""; })()}</td>`}
    </tr>`;
    }).join("")}</tbody></table></div>`;
}

function invoicesTable(b, { admin = false } = {}) {
  if (!b.invoices.length) return `<div class="empty">No invoices yet.</div>`;
  const pill = (i) => ({ draft: `<span class="pill">Draft</span>`, issued: `<span class="pill warn">Awaiting payment</span>`, paid: `<span class="pill good">Paid ${fmtShort(i.paid_date)}</span>`, void: `<span class="pill plain">Void</span>` }[i.status]);
  return `<div class="table-wrap"><table>
    <thead><tr><th>Invoice</th><th>Cycle</th><th class="r">Total</th><th>Issued</th><th>Due</th><th>Status</th><th></th></tr></thead>
    <tbody>${b.invoices.map((i) => `<tr>
      <td><b>${esc(i.number)}</b>${admin && i.issued_by !== "grns" ? `<div class="small muted">${i.issued_by === "auto" ? "Created automatically" : "Sent by creator"}${i.emailed_at ? ", emailed to you" : ""}</div>` : ""}${admin && i.xero_invoice_id ? `<div class="small muted">In Xero${i.xero_status ? ` (${esc(i.xero_status.toLowerCase())})` : ""}</div>` : ""}</td><td>${fmtRange(i.period_start, i.period_end)}</td><td class="r">${money(i.total)}</td>
      <td>${fmtDate(i.issue_date) || `<span class="muted">Not yet</span>`}</td><td>${fmtDate(i.due_date)}</td><td>${pill(i)}</td>
      <td><div class="actions" style="justify-content:flex-end">
        <a class="btn sm" href="#/invoice/${i.id}">View</a><button class="btn sm" data-act="pdf" data-id="${i.id}" data-number="${esc(i.number)}">PDF</button>
        ${admin && i.status === "draft" ? `<button class="btn sm primary" data-act="issue-invoice" data-id="${i.id}">Issue</button><button class="btn sm danger" data-act="delete-invoice" data-id="${i.id}">Delete</button>` : ""}
        ${admin && i.status === "issued" ? `<button class="btn sm primary" data-act="pay-invoice" data-id="${i.id}">Mark paid</button><button class="btn sm danger" data-act="void-invoice" data-id="${i.id}">Void</button>` : ""}
      </div></td></tr>`).join("")}</tbody></table></div>`;
}

function profileForm(c, formName) {
  const f = (name, label, hint = "", type = "text", full = false) =>
    `<label class="field ${full ? "full" : ""}">${label}${hint ? ` <span class="hint">${hint}</span>` : ""}<input type="${type}" name="${name}" value="${esc(c[name] ?? "")}"></label>`;
  return `<form class="form" data-form="${formName}">
    <div class="form-grid">
      ${f("legal_name", "Legal or business name", "as it should appear on invoices", "text", true)}
      ${f("abn", "ABN", "11 digits")}
      <div class="field" style="align-content:end"><span class="small muted">GST: <b style="color:var(--ink)">${c.gst_registered ? "Registered" : "Not registered"}</b>. Tell the GRNS team if this changes.</span></div>
      <label class="field full">Address<textarea name="address">${esc(c.address ?? "")}</textarea></label>
      ${f("payment_email", "Email for remittances", "", "email", true)}
      ${f("bank_account_name", "Bank account name", "", "text", true)}
      ${f("bsb", "BSB", "6 digits")}
      ${f("account_number", "Account number")}
    </div>
    <div><button class="btn primary" type="submit">Save details</button></div>
  </form>`;
}

async function renderCreatorPage(tab) {
  const seq = routeSeq;
  const b = await loadCreatorBundle(state.creatorId, { asCreator: true });
  if (seq !== routeSeq) return; // a newer page load started
  setActions({
    "gen-invoice": async (btn) => {
      const { ag, start, end, total } = btn.dataset;
      if (!(await confirmDialog(`Create your invoice for ${fmtRange(start, end)} (${money(Number(total))})? It's sent to GRNS straight away.`, "Create and send"))) return;
      const r = await callFn("creator-invoice", { agreement_id: ag, period_start: start, period_end: end });
      toast(`Invoice ${r.number} sent to GRNS`, "good");
      location.hash = `#/invoice/${r.id}`;
    },
    "save-profile": async (f, d) => {
      must(await sb.rpc("update_my_profile", { p: {
        legal_name: d.legal_name, abn: d.abn.replace(/\s/g, ""), address: d.address,
        payment_email: d.payment_email, bank_account_name: d.bank_account_name, bsb: d.bsb.replace(/\D/g, ""), account_number: d.account_number.replace(/\s/g, ""),
      } }));
      toast("Details saved", "good");
    },
  });
  const first = (b.creator.display_name || "").split(" ")[0];
  const head = (title, sub) => `<div class="page-head"><div><h1>${title}</h1>${sub ? `<p class="muted">${sub}</p>` : ""}</div></div>`;
  let body;
  if (tab === "ads") {
    body = head("Your Ads", "Every GRNS partnership ad running with your handle.") + `<div class="card">${creatorAdsTable(b)}</div>`;
  } else if (tab === "payments") {
    body = head("Payments", "What you're owed each cycle and when it's paid.") +
      `<div class="card"><div class="card-head"><div><h2>Billing Cycles</h2><p class="small muted" style="margin-top:4px">When a cycle is due, press Generate invoice and it's sent to GRNS. If you don't, we create it automatically that evening, so you're never paid late.</p></div></div>${periodsTable(b)}</div>
       <div class="card"><div class="card-head"><h2>Invoices</h2><p class="small muted">GRNS prepares these for you from your terms, so you don't need to send your own.</p></div>${invoicesTable(b)}</div>`;
  } else if (tab === "profile") {
    const missing = !b.creator.legal_name || !b.creator.bsb || !b.creator.account_number;
    body = head("Profile", "Your invoice and payment details. Only you and the GRNS team can see these.") +
      `${missing ? `<div class="notice warn">Add your invoice and bank details so we can pay you.</div>` : ""}
       <div class="card"><h2 style="margin-bottom:16px">Invoice and Payment Details</h2>${profileForm(b.creator, "save-profile")}</div>
       <p class="small muted" style="margin-top:16px">You sign in with a code sent to ${esc(state.user?.email ?? "your email")}. To change it, message the GRNS team.</p>`;
  } else {
    body = head(`Hi ${esc(first)}`, "Here's how your GRNS partnership ads are tracking.") + creatorOverview(b);
  }
  shell(body, ["ads", "payments", "profile"].includes(tab) ? tab : "overview");
  if (!["ads", "payments", "profile"].includes(tab)) mountOverviewChart(b);
}

// ------------------------------------------------------------------ admin: home
async function renderAdminHome() {
  const seq = routeSeq;
  const [creators, ads, invoices, runs] = await Promise.all([
    sb.from("creators").select("*").order("display_name").then(must),
    sb.from("meta_ads").select("ad_id,creator_id,effective_status,excluded").then(must),
    sb.from("invoices").select("id,creator_id,status,total,due_date").then(must),
    sb.from("sync_runs").select("*").order("started_at", { ascending: false }).limit(1).then(must),
  ]);
  const bundles = await Promise.all(creators.map((c) => loadCreatorBundle(c.id)));
  if (seq !== routeSeq) return;
  const today = B.todayPerth();
  const monthStart = today.slice(0, 8) + "01";
  const rows = bundles.map((b) => {
    const month = B.spendBetween(b.spendByDate, monthStart, today);
    const np = nextPayment(b);
    const myAds = ads.filter((a) => a.creator_id === b.creator.id);
    return { b, month, np, adsTotal: myAds.length, adsActive: myAds.filter((a) => a.effective_status === "ACTIVE").length };
  });
  const totalMonth = rows.reduce((s, r) => s + r.month, 0);
  const readyRows = rows.flatMap((r) => readyToInvoice(r.b));
  const readyTotal = readyRows.reduce((s, p) => s + p.total, 0);
  const outstanding = invoices.filter((i) => i.status === "issued");
  const unassigned = ads.filter((a) => !a.creator_id && !a.excluded).length;
  const run = runs[0];

  setActions({
    sync: async (btn) => {
      btn.disabled = true; btn.textContent = "Syncing…";
      const since = document.getElementById("sync-since")?.value || undefined;
      try {
        const r = await callFn("meta-sync", since ? { since } : {});
        toast(`Synced ${r.ads_seen} partnership ads, ${r.auto_assigned} newly assigned`, "good");
      } finally { route(); }
    },
    "add-creator": () => document.getElementById("dlg-add").showModal(),
    "close-dialog": (btn) => btn.closest("dialog").close(),
    "save-new-creator": async (f, d) => {
      const c = must(await sb.from("creators").insert({ display_name: d.display_name.trim(), handle: val(d.handle?.trim()), email: val(d.email?.trim()) }).select().single());
      location.hash = `#/admin/creator/${c.id}/terms`;
    },
    open: (el) => { location.hash = el.dataset.href; },
  });

  shell(`
    <div class="page-head"><div><h1>Partner Creators</h1><p class="muted">Spend, fees and invoices for every partnership ad creator.</p></div>
      <div class="actions"><button class="btn primary" data-act="add-creator">Add creator</button></div></div>
    <div class="grid tiles">
      <div class="tile"><div class="label">Partner Ad Spend This Month</div><div class="value">${money0(totalMonth)}</div><div class="sub">${fmtShort(monthStart)} to today, assigned ads</div></div>
      <div class="tile ${readyRows.length ? "hero" : ""}"><div class="label">Ready To Invoice</div><div class="value">${money(readyTotal)}</div><div class="sub">${readyRows.length} cycle${readyRows.length === 1 ? "" : "s"} due, not invoiced yet</div></div>
      <div class="tile"><div class="label">Awaiting Payment</div><div class="value">${money(outstanding.reduce((s, i) => s + Number(i.total), 0))}</div><div class="sub">${outstanding.length} issued invoice${outstanding.length === 1 ? "" : "s"}</div></div>
      <a class="tile" href="#/admin/ads" style="text-decoration:none"><div class="label">Unassigned Partnership Ads</div><div class="value">${unassigned}</div><div class="sub">Found in Meta, not linked to a creator</div></a>
    </div>
    <div class="card">
      <div class="card-head"><div><h2>Meta Sync</h2><p class="small muted">Runs every morning. Last run ${fmtWhen(run?.finished_at ?? run?.started_at)}${run?.error ? "" : run ? `, ${run.ads_seen ?? 0} ads, ${run.rows_upserted ?? 0} daily rows` : ""}.</p>
        ${run?.error ? `<p class="small err">Last run failed: ${esc(run.error)}</p>` : ""}</div>
        <div class="actions"><label class="small muted inline">Backfill from <input type="date" id="sync-since" style="width:auto"></label><button class="btn" data-act="sync">Sync from Meta</button></div></div>
    </div>
    <div class="card">
      <div class="card-head"><h2>Creators</h2></div>
      ${rows.length ? `<div class="table-wrap"><table>
        <thead><tr><th>Creator</th><th>Status</th><th>Terms</th><th class="r">Ads</th><th class="r">Spend this month</th><th class="r">Ready to invoice</th><th>Next payment</th><th>Login</th></tr></thead>
        <tbody>${rows.map(({ b, month, np, adsTotal, adsActive }) => `<tr class="link" data-act="open" data-href="#/admin/creator/${b.creator.id}">
          <td><b>${esc(b.creator.display_name)}</b>${b.creator.handle ? `<div class="small muted">${esc(b.creator.handle)}</div>` : ""}</td>
          <td>${creatorStatusPill(b.creator.status)}</td>
          <td class="small">${b.current ? esc(earningsSummary(b.current)) : `<span class="pill bad">No terms</span>`}</td>
          <td class="r">${adsActive}/${adsTotal}</td>
          <td class="r">${money(month)}</td>
          <td class="r">${(() => { const r = readyToInvoice(b); return r.length ? `<b>${money(r.reduce((s, p) => s + p.total, 0))}</b>` : `<span class="muted">${money(0)}</span>`; })()}</td>
          <td class="small">${np ? `${money(np.amount)}<div class="muted">${np.estimate ? "est. " : ""}due ${fmtShort(np.due)}</div>` : `<span class="muted">None</span>`}</td>
          <td>${b.creator.user_id ? `<span class="pill good">Set up</span>` : `<span class="pill">Not yet</span>`}</td>
        </tr>`).join("")}</tbody></table></div>` : `<div class="empty">No creators yet. Add your first one.</div>`}
    </div>
    <dialog id="dlg-add"><form data-form="save-new-creator">
      <div class="dbody"><h2 style="margin-bottom:16px">Add Creator</h2><div class="form">
        <label class="field">Name<input type="text" name="display_name" required placeholder="Nic Rodriguez"></label>
        <label class="field">Instagram handle<input type="text" name="handle" placeholder="@handle"></label>
        <label class="field">Email <span class="hint">for their login</span><input type="email" name="email"></label>
      </div></div>
      <div class="dfoot"><button class="btn" type="button" data-act="close-dialog">Cancel</button><button class="btn primary" type="submit">Add and set terms</button></div>
    </form></dialog>`, "home");
}

// ------------------------------------------------------------------ admin: dashboard (spend, payments, creators live)
// Monthly-equivalent creator fees for a window: usage per 30 days prorated to the days the terms were active, plus % of spend.
function feesInWindow(agreements, spendByDate, from, to) {
  let fees = 0;
  for (const ag of agreements) {
    const s = ag.start_date > from ? ag.start_date : from;
    const e = ag.end_date && ag.end_date < to ? ag.end_date : to;
    if (s > e) continue;
    const days = B.daysInclusive(s, e);
    const fee = Number(ag.usage_fee) || 0;
    if (ag.usage_fee_period === "month") fees += (fee * days) / (ag.billing_anchor === "every_30_days" ? 30 : 30.44);
    else if (ag.usage_fee_period === "week") fees += (fee * days) / 7;
    fees += (B.spendBetween(spendByDate, s, e) * (Number(ag.spend_pct) || 0)) / 100;
  }
  return B.round2(fees);
}

async function renderAdminDashboard(range) {
  const seq = routeSeq;
  const today = B.todayPerth();
  const monthStart = today.slice(0, 8) + "01";
  const from = range === "month" ? monthStart : B.addDays(today, -(Number(range) || 30) + 1);
  const [creators, ads, invoices, dashSet, daily, adRes] = await Promise.all([
    sb.from("creators").select("*").order("display_name").then(must),
    sb.from("meta_ads").select("ad_id,ad_name,label,creator_id,effective_status,thumbnail_url").not("creator_id", "is", null).then(must),
    sb.from("invoices").select("*").neq("status", "void").then(must),
    sb.from("settings").select("value").eq("key", "dashboard").maybeSingle().then(must),
    sb.rpc("admin_creator_daily", { p_from: from < monthStart ? from : monthStart, p_to: today }).then(must),
    sb.rpc("admin_ad_results", { p_from: from, p_to: today }).then(must),
  ]);
  const bundles = await Promise.all(creators.map((c) => loadCreatorBundle(c.id)));
  if (seq !== routeSeq) return;
  const budget = Number(dashSet?.value?.monthly_creator_budget) || 0;
  const inWin = (d) => d.date >= from && d.date <= today;
  const win = daily.filter(inWin);
  const sum = (arr, k) => arr.reduce((t, x) => t + Number(x[k] || 0), 0);
  const spend = sum(win, "spend"), purchases = sum(win, "purchases"), revenue = sum(win, "revenue");

  // per creator
  const rows = bundles.map((b) => {
    const c = b.creator;
    const mine = win.filter((d) => d.creator_id === c.id);
    const cSpend = sum(mine, "spend"), cSales = sum(mine, "purchases"), cRev = sum(mine, "revenue");
    const fees = feesInWindow(b.agreements, b.spendByDate, from, today);
    const myAds = ads.filter((a) => a.creator_id === c.id);
    const live = myAds.filter((a) => a.effective_status === "ACTIVE").length;
    const paid = b.invoices.filter((i) => i.status === "paid").reduce((t, i) => t + Number(i.total), 0);
    return { b, c, cSpend, cSales, cRev, fees, live, adsTotal: myAds.length, paid, np: nextPayment(b) };
  }).sort((x, y) => y.cSpend - x.cSpend || y.live - x.live);
  const fees = rows.reduce((t, r) => t + r.fees, 0);
  const liveCreators = rows.filter((r) => r.live > 0).length;

  // payments: overdue, due, sent, upcoming (next 30 days)
  const horizon = B.addDays(today, 30);
  const pay = [];
  for (const r of rows) {
    for (const i of r.b.invoices.filter((i) => i.status === "issued")) pay.push({ date: i.due_date, c: r.c, amount: Number(i.total), what: `Invoice ${i.number}`, kind: i.due_date < today ? "overdue" : "sent" });
    for (const p of r.b.periods) {
      if (p.invoice || p.settled || p.total <= 0) continue;
      if (p.ready) pay.push({ date: p.dueDate, c: r.c, amount: p.total, what: rowLabel(p), kind: "ready" });
      else if (p.invoiceDate <= horizon) pay.push({ date: p.invoiceDate, c: r.c, amount: p.total, what: rowLabel(p), kind: "upcoming" });
    }
  }
  pay.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  const owedNow = pay.filter((x) => x.kind !== "upcoming").reduce((t, x) => t + x.amount, 0);
  const overdue = pay.filter((x) => x.kind === "overdue" || (x.kind === "ready" && x.date < today)).length;
  const next30 = pay.filter((x) => x.kind === "upcoming").reduce((t, x) => t + x.amount, 0);
  // this calendar month: paid + invoiced + still to come this month
  const monthEnd = B.addDays(B.addMonths(monthStart, 1), -1);
  const paidMonth = invoices.filter((i) => i.status === "paid" && i.paid_date >= monthStart).reduce((t, i) => t + Number(i.total), 0);
  const issuedMonth = invoices.filter((i) => i.status === "issued" && i.issue_date >= monthStart).reduce((t, i) => t + Number(i.total), 0);
  const restMonth = pay.filter((x) => (x.kind === "ready" || x.kind === "upcoming") && x.date >= monthStart && x.date <= monthEnd).reduce((t, x) => t + x.amount, 0);
  const monthTotal = paidMonth + issuedMonth + restMonth;
  const pctBudget = budget ? Math.min(100, Math.round((monthTotal / budget) * 100)) : 0;

  const roas = (rev, sp) => (sp > 0 ? `${(rev / sp).toFixed(2)}x` : "–");
  const cps = (sp, f, n) => (n > 0 ? money((sp + f) / n) : "–");
  const kindPill = { overdue: `<span class="pill bad">Overdue</span>`, sent: `<span class="pill warn">Invoice sent</span>`, ready: `<span class="pill warn">Due, not invoiced</span>`, upcoming: `<span class="pill plain">Upcoming</span>` };
  const ranges = [["7", "7 days"], ["30", "30 days"], ["month", "This month"], ["90", "90 days"]];
  const liveAds = ads.filter((a) => a.effective_status === "ACTIVE").map((a) => ({ a, r: adRes[a.ad_id] ?? {}, c: creators.find((c) => c.id === a.creator_id) }))
    .sort((x, y) => Number(y.r.spend || 0) - Number(x.r.spend || 0));

  setActions({ open: (el) => { location.hash = el.dataset.href; } });
  shell(`
    <div class="page-head"><div><h1>Creator Dashboard</h1><p class="muted">Partnership ad spend, sales, creator payments and who's live. ${range === "month" ? "This month" : `Last ${Number(range) || 30} days`}, updated daily from Meta.</p></div>
      <div class="seg">${ranges.map(([k, l]) => `<a href="#/admin/dashboard/${k}" class="${k === range ? "on" : ""}" style="padding:5px 12px;border-radius:999px;font-size:13px;font-weight:600;text-decoration:none;${k === range ? "background:var(--paper);box-shadow:var(--shadow);color:var(--ink)" : "color:var(--ink-faint)"}">${l}</a>`).join("")}</div></div>
    <div class="grid tiles">
      <div class="tile"><div class="label">Creator Ad Spend</div><div class="value">${money0(spend)}</div><div class="sub">${liveAds.length} ads live right now</div></div>
      <div class="tile"><div class="label">Sales From Creator Ads</div><div class="value">${int(purchases)}</div><div class="sub">${money0(revenue)} revenue · ROAS ${roas(revenue, spend)}</div></div>
      <div class="tile"><div class="label">Cost Per Sale Incl. Fees</div><div class="value">${cps(spend, fees, purchases)}</div><div class="sub">Ad spend + ${money0(fees)} creator fees (est.)</div></div>
      <div class="tile"><div class="label">Creators Live</div><div class="value">${liveCreators} <span style="font-size:18px;color:var(--ink-faint)">of ${creators.length}</span></div><div class="sub">With at least one ad running</div></div>
      <a class="tile ${overdue ? "hero" : ""}" href="#upcoming" style="text-decoration:none"><div class="label">Owed Now</div><div class="value">${money0(owedNow)}</div><div class="sub">${overdue ? `${overdue} overdue. ` : ""}Plus ${money0(next30)} due in the next 30 days</div></a>
      <div class="tile"><div class="label">Creator Costs This Month</div><div class="value">${money0(monthTotal)}</div>
        <div class="sub">${budget ? `${pctBudget}% of ${money0(budget)} budget` : "No budget set"}. ${money0(paidMonth)} paid</div>
        ${budget ? `<div style="margin-top:10px;height:8px;border-radius:999px;background:var(--bone);overflow:hidden" role="meter" aria-valuenow="${pctBudget}" aria-valuemin="0" aria-valuemax="100" aria-label="Share of monthly budget used"><div style="width:${pctBudget}%;height:100%;background:${monthTotal > budget ? "var(--bad)" : "var(--bar)"};border-radius:999px"></div></div>` : ""}</div>
    </div>

    <div class="card">
      <div class="card-head"><div><h2>Daily Creator Ad Spend</h2><p class="small muted">All creator partnership ads. Hover a bar for that day's sales.</p></div></div>
      <div class="chart" id="dash-chart"></div>
    </div>

    <div class="card" id="upcoming">
      <div class="card-head"><div><h2>Payments</h2><p class="small muted">Overdue and due now first, then the next 30 days. Click a row to open that creator's billing.</p></div></div>
      ${pay.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Creator</th><th>For</th><th class="r">Amount</th><th>Status</th></tr></thead><tbody>
        ${pay.map((x) => `<tr class="link" data-act="open" data-href="#/admin/creator/${x.c.id}/billing"><td>${x.date === today ? "<b>Today</b>" : fmtDate(x.date)}</td><td><b>${esc(x.c.display_name)}</b></td><td class="small">${esc(x.what)}</td><td class="r"><b>${money(x.amount)}</b>${x.kind === "upcoming" ? `<div class="small muted">estimate</div>` : ""}</td><td>${kindPill[x.kind]}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">Nothing owed or due in the next 30 days.</div>`}
    </div>

    <div class="card">
      <div class="card-head"><div><h2>By Creator</h2><p class="small muted">${range === "month" ? "This month" : `Last ${Number(range) || 30} days`}. Fees are the usage fee for the period plus their % of spend, as an estimate. Click a creator to open them.</p></div></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Creator</th><th class="r">Live ads</th><th class="r">Spend</th><th class="r">Sales</th><th class="r">Revenue</th><th class="r">ROAS</th><th class="r">Fees (est.)</th><th class="r">Cost per sale incl. fees</th><th class="r">Paid to date</th><th>Next payment</th></tr></thead>
        <tbody>${rows.map((r) => `<tr class="link" data-act="open" data-href="#/admin/creator/${r.c.id}">
          <td><b>${esc(r.c.display_name)}</b>${r.c.handle ? `<div class="small muted">${esc(r.c.handle)}</div>` : ""}</td>
          <td class="r">${r.live ? `<span class="pill good">${r.live} live</span>` : `<span class="pill plain">Not live</span>`}<div class="small muted">${r.adsTotal} total</div></td>
          <td class="r">${money0(r.cSpend)}</td><td class="r">${int(r.cSales)}</td><td class="r">${money0(r.cRev)}</td><td class="r">${roas(r.cRev, r.cSpend)}</td>
          <td class="r">${money0(r.fees)}</td><td class="r"><b>${cps(r.cSpend, r.fees, r.cSales)}</b></td><td class="r">${money0(r.paid)}</td>
          <td class="small">${r.np ? `${money(r.np.amount)}<div class="muted">${r.np.estimate ? "est. " : ""}${fmtShort(r.np.due)}</div>` : `<span class="muted">None</span>`}</td></tr>`).join("")}</tbody>
        <tfoot><tr><td>Total</td><td class="r">${liveAds.length}</td><td class="r">${money0(spend)}</td><td class="r">${int(purchases)}</td><td class="r">${money0(revenue)}</td><td class="r">${roas(revenue, spend)}</td><td class="r">${money0(fees)}</td><td class="r">${cps(spend, fees, purchases)}</td><td class="r">${money0(rows.reduce((t, r) => t + r.paid, 0))}</td><td></td></tr></tfoot>
      </table></div>
    </div>

    <div class="card">
      <div class="card-head"><div><h2>Live Ads</h2><p class="small muted">Every creator ad running now, ${range === "month" ? "this month" : `last ${Number(range) || 30} days`}. Cost per sale here is ad spend only.</p></div></div>
      ${liveAds.length ? `<div class="table-wrap"><table><thead><tr><th></th><th>Ad</th><th>Creator</th><th class="r">Spend</th><th class="r">Sales</th><th class="r">Revenue</th><th class="r">ROAS</th><th class="r">Cost per sale</th></tr></thead><tbody>
        ${liveAds.map(({ a, r, c }) => `<tr><td>${a.thumbnail_url ? `<img class="thumb" src="${esc(a.thumbnail_url)}" alt="">` : `<div class="thumb"></div>`}</td>
          <td><div class="ad-name" title="${esc(a.ad_name)}">${esc(adName(a))}</div></td><td>${esc(c?.display_name ?? "")}</td>
          <td class="r">${money0(r.spend)}</td><td class="r">${int(r.purchases)}</td><td class="r">${money0(r.revenue)}</td><td class="r">${roas(Number(r.revenue || 0), Number(r.spend || 0))}</td>
          <td class="r">${Number(r.purchases) > 0 ? money(Number(r.spend) / Number(r.purchases)) : "–"}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">No creator ads are running right now.</div>`}
    </div>`, "dash");

  // chart: total creator spend per day in the window, with sales in the tooltip
  const byDay = {};
  for (const d of win) { const x = (byDay[d.date] ??= { date: d.date, spend: 0, purchases: 0, revenue: 0, impressions: 0 }); x.spend += Number(d.spend); x.purchases += Number(d.purchases); x.revenue += Number(d.revenue); }
  const series = B.dailySeries(Object.values(byDay), from, today).map((d) => ({ purchases: 0, revenue: 0, ...d }));
  const el = document.getElementById("dash-chart");
  const draw = () => drawChart(el, series, { sub: (d) => `${int(d.purchases)} sales · ${money0(d.revenue)} revenue` });
  chartRedraw = draw;
  draw();
}

// ------------------------------------------------------------------ admin: Meta ads pool
async function renderAdminAds(filter) {
  const seq = routeSeq;
  const [ads, creators, totals] = await Promise.all([
    sb.from("meta_ads").select("*").order("created_time", { ascending: false }).then(must),
    sb.from("creators").select("id,display_name,meta_adset_ids").order("display_name").then(must),
    sb.rpc("ad_spend_totals", {}).then(must),
  ]);
  if (seq !== routeSeq) return;
  const byId = Object.fromEntries(creators.map((c) => [c.id, c]));
  const keep = {
    unassigned: (a) => !a.creator_id && !a.excluded,
    assigned: (a) => !!a.creator_id,
    excluded: (a) => a.excluded && !a.creator_id,
    all: () => true,
  }[filter] ?? (() => true);
  const list = ads.filter(keep);
  const groups = new Map();
  for (const a of list) {
    const k = a.adset_id || "none";
    if (!groups.has(k)) groups.set(k, { adset_id: a.adset_id, adset_name: a.adset_name, campaign: new Set(), ads: [] });
    const g = groups.get(k);
    g.ads.push(a);
    if (a.campaign_name) g.campaign.add(a.campaign_name);
  }
  const sorted = [...groups.values()].map((g) => ({ ...g, spend: g.ads.reduce((s, a) => s + Number(totals[a.ad_id] ?? 0), 0) })).sort((x, y) => y.spend - x.spend);
  const options = (sel) => `<option value="">${sel ? "Unassign" : "Choose creator…"}</option>` + creators.map((c) => `<option value="${c.id}" ${c.id === sel ? "selected" : ""}>${esc(c.display_name)}</option>`).join("");
  const counts = { unassigned: ads.filter((a) => !a.creator_id && !a.excluded).length, assigned: ads.filter((a) => a.creator_id).length, excluded: ads.filter((a) => a.excluded && !a.creator_id).length, all: ads.length };

  async function setAdsetRule(adsetId, creatorId) {
    for (const c of creators) {
      const has = (c.meta_adset_ids ?? []).includes(adsetId);
      const want = c.id === creatorId;
      if (has !== want) {
        const next = want ? [...(c.meta_adset_ids ?? []), adsetId] : c.meta_adset_ids.filter((x) => x !== adsetId);
        must(await sb.from("creators").update({ meta_adset_ids: next }).eq("id", c.id));
      }
    }
  }

  setActions({
    "assign-group": async (btn) => {
      const box = btn.closest(".group-head");
      const creatorId = box.querySelector("select").value;
      if (!creatorId) throw new Error("Choose a creator first.");
      const adsetId = btn.dataset.adset;
      const ids = groups.get(adsetId || "none").ads.map((a) => a.ad_id);
      must(await sb.from("meta_ads").update({ creator_id: creatorId, excluded: false, manual_assignment: true, assigned_at: new Date().toISOString() }).in("ad_id", ids));
      if (box.querySelector("input[type=checkbox]")?.checked && adsetId) await setAdsetRule(adsetId, creatorId);
      toast(`${ids.length} ads assigned to ${byId[creatorId].display_name}`, "good");
      route();
    },
    "exclude-group": async (btn) => {
      const ids = groups.get(btn.dataset.adset || "none").ads.map((a) => a.ad_id);
      must(await sb.from("meta_ads").update({ excluded: btn.dataset.undo !== "1", manual_assignment: true }).in("ad_id", ids));
      route();
    },
    "assign-ad": async (sel) => {
      const creatorId = sel.value || null;
      must(await sb.from("meta_ads").update({ creator_id: creatorId, manual_assignment: true, assigned_at: creatorId ? new Date().toISOString() : null, ...(creatorId ? { excluded: false } : {}) }).eq("ad_id", sel.dataset.ad));
      toast(creatorId ? `Assigned to ${byId[creatorId].display_name}` : "Unassigned", "good");
    },
  });

  shell(`
    <div class="page-head"><div><h1>Meta Partnership Ads</h1><p class="muted">Every partnership ad found in the GRNS ad account, grouped by ad set. Assign each to a creator so their spend counts.</p></div></div>
    <div class="tabs">${["unassigned", "assigned", "excluded", "all"].map((k) => `<a href="#/admin/ads/${k}" class="${k === filter ? "on" : ""}">${k[0].toUpperCase() + k.slice(1)} (${counts[k]})</a>`).join("")}</div>
    ${!ads.length ? `<div class="notice">No ads synced yet. Run "Sync from Meta" on the Creators page.</div>` : ""}
    ${sorted.length ? sorted.map((g) => `<div class="group">
      <div class="group-head">
        <div><h3>${esc(g.adset_name || "No ad set")}</h3><div class="meta">${esc([...g.campaign].join(", "))} · ${g.ads.length} ad${g.ads.length === 1 ? "" : "s"} · ${money0(g.spend)} lifetime spend</div></div>
        <div class="actions">
          <select style="width:auto">${options(null)}</select>
          ${g.adset_id ? `<label class="check small"><input type="checkbox" checked> Auto-assign new ads in this ad set</label>` : ""}
          <button class="btn sm primary" data-act="assign-group" data-adset="${esc(g.adset_id ?? "")}">Assign all</button>
          ${filter === "excluded" ? `<button class="btn sm" data-act="exclude-group" data-adset="${esc(g.adset_id ?? "")}" data-undo="1">Restore</button>`
            : filter === "unassigned" ? `<button class="btn sm" data-act="exclude-group" data-adset="${esc(g.adset_id ?? "")}" title="Hide ads that aren't creator partnerships, e.g. founder ads">Not a creator</button>` : ""}
        </div>
      </div>
      <div class="table-wrap" style="margin:0;padding:0"><table><tbody>${g.ads.map((a) => `<tr>
        <td style="width:60px">${a.thumbnail_url ? `<img class="thumb" src="${esc(a.thumbnail_url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<div class="thumb"></div>`}</td>
        <td><div class="ad-name" title="${esc(a.ad_name)}">${esc(a.ad_name)}</div><div class="small muted">Shown to creator as "${esc(adName(a))}" · created ${fmtDate(perthDate(a.created_time))}</div></td>
        <td>${statusPill(a.effective_status)}</td>
        <td class="r">${money(totals[a.ad_id] ?? 0)}</td>
        <td style="width:200px"><select data-change="assign-ad" data-ad="${esc(a.ad_id)}">${options(a.creator_id)}</select></td>
      </tr>`).join("")}</tbody></table></div>
    </div>`).join("") : ads.length ? `<div class="card"><div class="empty">Nothing here.</div></div>` : ""}`, "ads");
}

// ------------------------------------------------------------------ admin: creator detail
function agreementForm(ag, creatorId, locked = false) {
  const a = ag ?? { title: "Partnership ads agreement", usage_fee: 0, usage_fee_period: "month", spend_pct: 0, content_fee: 0, billing_anchor: "every_30_days", usage_timing: "advance", payment_terms_days: 0 };
  const dis = locked ? "disabled" : "";
  const sel = (name, opts, lock = false) => `<select name="${name}" ${lock ? dis : ""}>${opts.map(([v, l]) => `<option value="${v}" ${a[name] === v ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  return `<form class="form" data-form="save-agreement" style="margin-top:16px">
    <input type="hidden" name="id" value="${ag?.id ?? ""}"><input type="hidden" name="creator_id" value="${creatorId}">
    ${locked ? `<div class="notice">Invoices exist for these terms, so the start date and billing setup are locked. If the deal changes, set an end date here and add new terms.</div>` : ""}
    <div class="form-grid">
      <label class="field full">Title<input type="text" name="title" value="${esc(a.title)}"></label>
      <label class="field">Start date <span class="hint">usage start</span><input type="date" name="start_date" value="${a.start_date ?? ""}" required ${dis}></label>
      <label class="field">End date <span class="hint">leave empty if ongoing</span><input type="date" name="end_date" value="${a.end_date ?? ""}"></label>
      <label class="field full">Billing cycles${sel("billing_anchor", [["every_30_days", "Every 30 days from the start date"], ["start_date", "Monthly from the start date (e.g. 16th to 15th)"], ["calendar_month", "Calendar months (first month prorated)"]], true)}</label>
      <label class="field">Usage fee (ex GST)<input type="number" step="0.01" min="0" name="usage_fee" value="${a.usage_fee}"></label>
      <label class="field">Charged${sel("usage_fee_period", [["month", "Per cycle"], ["week", "Per week"], ["one_off", "One-off"], ["none", "No usage fee"]])}</label>
      <label class="field">Usage fee paid${sel("usage_timing", [["advance", "Upfront, at the start of each cycle"], ["arrears", "At the end of each cycle"]], true)}</label>
      <label class="field">% of ad spend <span class="hint">always paid for the cycle just finished</span><input type="number" step="0.001" min="0" max="100" name="spend_pct" value="${a.spend_pct}"></label>
      <label class="field">Payment terms <span class="hint">days after the invoice date</span><input type="number" min="0" name="payment_terms_days" value="${a.payment_terms_days}"></label>
      <label class="field">Content fee (one-off, ex GST)<input type="number" step="0.01" min="0" name="content_fee" value="${a.content_fee}"></label>
      <label class="field">Content fee billed in cycle containing <span class="hint">defaults to start</span><input type="date" name="content_fee_date" value="${a.content_fee_date ?? ""}"></label>
      <label class="field">Billed in the portal from <span class="hint">optional, a cycle start date. Earlier cycles count as already paid</span><input type="date" name="billed_from" value="${a.billed_from ?? ""}"></label>
      <label class="field">Ad spend share counted from <span class="hint">optional. Spend before this date was already paid</span><input type="date" name="share_from" value="${a.share_from ?? ""}"></label>
      <label class="field full">Notes <span class="hint">the creator can see these</span><textarea name="notes">${esc(a.notes ?? "")}</textarea></label>
    </div>
    <div class="actions"><button class="btn primary" type="submit">${ag ? "Save changes" : "Add terms"}</button>
      ${ag && !locked ? `<button class="btn danger" type="button" data-act="delete-agreement" data-id="${ag.id}">Delete these terms</button>` : ""}</div>
  </form>`;
}

async function renderAdminCreator(id, tab) {
  const seq = routeSeq;
  const [b, settings, lastSync] = await Promise.all([
    loadCreatorBundle(id, { asCreator: tab === "dashboard" }), // the preview shows exactly what the creator sees
    loadSettings(),
    sb.from("sync_runs").select("finished_at").is("error", null).not("finished_at", "is", null).order("finished_at", { ascending: false }).limit(1).then(must),
  ]);
  if (seq !== routeSeq) return;
  const c = b.creator;
  const base = `#/admin/creator/${id}`;
  const syncedDate = lastSync[0] ? perthDate(lastSync[0].finished_at) : null;
  const invoicesFor = (agId) => b.invoices.filter((i) => i.agreement_id === agId && i.status !== "void");

  setActions({
    "save-agreement": async (f, d) => {
      const existing = d.id ? b.agreements.find((x) => x.id === d.id) : null;
      const locked = existing && invoicesFor(existing.id).length > 0;
      const row = {
        creator_id: d.creator_id, title: d.title || "Partnership ads agreement",
        start_date: locked ? existing.start_date : d.start_date, end_date: val(d.end_date),
        billing_anchor: locked ? existing.billing_anchor : d.billing_anchor, usage_timing: locked ? existing.usage_timing : d.usage_timing,
        usage_fee: Number(d.usage_fee) || 0, usage_fee_period: d.usage_fee_period, spend_pct: Number(d.spend_pct) || 0,
        content_fee: Number(d.content_fee) || 0, content_fee_date: val(d.content_fee_date),
        payment_terms_days: Number(d.payment_terms_days) || 0, notes: val(d.notes), billed_from: val(d.billed_from), share_from: val(d.share_from),
      };
      if (row.end_date && row.end_date < row.start_date) throw new Error("End date is before the start date.");
      const clash = b.agreements.find((x) => x.id !== d.id && B.overlaps(x, row));
      if (clash) throw new Error(`These dates overlap "${clash.title}" (${fmtDate(clash.start_date)} to ${clash.end_date ? fmtDate(clash.end_date) : "ongoing"}). Set an end date on those terms first, so nothing is charged twice.`);
      if (row.content_fee > 0 && row.content_fee_date && (row.content_fee_date < row.start_date || (row.end_date && row.content_fee_date > row.end_date)))
        throw new Error("The content fee date must fall between the start and end dates.");
      if (row.billed_from) {
        const starts = B.billingPeriods(row, row.billed_from).map((p) => p.start);
        if (!starts.includes(row.billed_from)) throw new Error(`"Billed in the portal from" must be the first day of a cycle. The cycle around then starts ${fmtDate(starts[starts.length - 1] ?? row.start_date)}.`);
      }
      if (locked && row.end_date) {
        const lastInvoiced = invoicesFor(existing.id).reduce((m, i) => (i.period_end > m ? i.period_end : m), "");
        if (row.end_date < lastInvoiced) throw new Error(`Cycles up to ${fmtDate(lastInvoiced)} are already invoiced, so the end date can't be earlier than that.`);
      }
      const res = d.id ? await sb.from("agreements").update(row).eq("id", d.id) : await sb.from("agreements").insert(row);
      if (res.error) throw new Error(/no_overlap/.test(res.error.message) ? "These dates overlap other terms for this creator. Set an end date on the old terms first." : res.error.message);
      toast("Terms saved", "good");
      route();
    },
    "delete-agreement": async (btn) => {
      if (invoicesFor(btn.dataset.id).length) throw new Error("These terms have invoices, so they can't be deleted. Set an end date instead.");
      if (!(await confirmDialog("Delete these terms? Their billing cycles disappear from the portal.", "Delete"))) return;
      must(await sb.from("agreements").delete().eq("id", btn.dataset.id));
      route();
    },
    label: async (input) => {
      must(await sb.from("meta_ads").update({ label: val(input.value.trim()) }).eq("ad_id", input.dataset.ad));
      toast("Label saved", "good");
    },
    unassign: async (btn) => {
      must(await sb.from("meta_ads").update({ creator_id: null, assigned_at: null, manual_assignment: true }).eq("ad_id", btn.dataset.ad));
      route();
    },
    "save-rules": async (f, d) => {
      const list = (s) => [...new Set(String(s).split(/[\s,]+/).map((x) => x.trim()).filter(Boolean))];
      must(await sb.from("creators").update({ meta_adset_ids: list(d.meta_adset_ids), meta_identity_ids: list(d.meta_identity_ids) }).eq("id", id));
      toast("Matching rules saved. They apply on the next sync.", "good");
    },
    "save-creator": async (f, d) => {
      must(await sb.from("creators").update({
        display_name: d.display_name.trim(), handle: val(d.handle?.trim()), email: val(d.email?.trim()), status: d.status,
        legal_name: val(d.legal_name), abn: val(d.abn?.replace(/\s/g, "")), gst_registered: d.gst_registered, address: val(d.address),
        payment_email: val(d.payment_email), bank_account_name: val(d.bank_account_name), bsb: val(d.bsb?.replace(/\D/g, "")),
        account_number: val(d.account_number?.replace(/\s/g, "")), updated_at: new Date().toISOString(),
      }).eq("id", id));
      toast("Saved", "good");
      route();
    },
    "create-login": async (f, d) => {
      const r = await callFn("admin-users", { action: "create_login", creator_id: id, email: d.email.trim().toLowerCase() });
      toast(c.user_id ? "Login email updated" : "Login created", "good");
      await route();
      showInvite(r.email, c.display_name);
    },
    "show-invite": () => showInvite(c.email, c.display_name),
    "remove-login": async () => {
      if (!(await confirmDialog(`Turn off ${c.display_name}'s login? They're signed out everywhere and can't get back in until you create a login again. Their data and invoices stay.`, "Turn off login"))) return;
      await callFn("admin-users", { action: "remove_login", creator_id: id });
      toast("Login turned off", "good");
      route();
    },
    "delete-creator": async () => {
      if (b.invoices.length) throw new Error("This creator has invoices, so set their status to Ended instead of deleting.");
      if (!(await confirmDialog(`Delete ${c.display_name}? Their ads go back to the unassigned pool.`, "Delete"))) return;
      must(await sb.from("creators").delete().eq("id", id));
      location.hash = "#/admin/creators";
    },
    "create-invoice": async (btn) => {
      const p = b.periods.find((x) => x.agreement.id === btn.dataset.ag && x.period.start === btn.dataset.start && x.period.end === btn.dataset.end);
      if (!p) throw new Error("Cycle not found. Refresh the page.");
      if (!p.ready || p.invoice || p.settled) throw new Error("This cycle can't be invoiced right now.");
      if (waitingForSync(p, syncedDate)) throw new Error("Meta spend for the end of this cycle hasn't synced yet. Try after the next sync.");
      const number = must(await sb.rpc("next_invoice_number"));
      must(await sb.from("invoices").insert({
        number, creator_id: id, agreement_id: p.agreement.id, period_start: p.period.start, period_end: p.period.end,
        lines: p.lines.map(({ description, detail, amount, kind }) => ({ description, detail, amount, kind })),
        subtotal: p.subtotal, gst: p.gst, total: p.total, status: "draft",
        supplier: supplierSnapshot(c), recipient: settings,
      }));
      toast(`Draft ${number} created. Check it, then issue it.`, "good");
      route();
    },
    "issue-invoice": async (btn) => {
      const inv = b.invoices.find((i) => i.id === btn.dataset.id);
      const ag = b.agreements.find((a) => a.id === inv.agreement_id);
      if (!c.abn && !(await confirmDialog(`${c.display_name} has no ABN on file. Without one, GRNS may have to withhold tax from the payment. Issue anyway?`, "Issue anyway"))) return;
      const today = B.todayPerth();
      const row = b.periods.find((x) => x.agreement.id === inv.agreement_id && x.period.start === inv.period_start && x.period.end === inv.period_end);
      const due = row?.dueDate ?? B.addDays(inv.period_end, ag?.payment_terms_days ?? 0);
      // GST follows the creator's registration at the moment of issue, so the tax label and the amounts always agree.
      const subtotal = B.round2((inv.lines ?? []).reduce((s, l) => s + Number(l.amount), 0));
      const gst = c.gst_registered ? B.gstFor(subtotal) : 0;
      must(await sb.from("invoices").update({ status: "issued", issue_date: today, due_date: due > today ? due : today, subtotal, gst, total: B.round2(subtotal + gst),
        supplier: supplierSnapshot(c), recipient: settings }).eq("id", inv.id));
      toast(`${inv.number} issued. ${c.display_name} can now see it.`, "good");
      route();
    },
    "pay-invoice": async (btn) => {
      const inv = b.invoices.find((i) => i.id === btn.dataset.id);
      const res = await paidDialog(inv);
      if (!res) return;
      must(await sb.from("invoices").update({ status: "paid", paid_date: res.date, payment_ref: val(res.ref) }).eq("id", inv.id));
      toast(`${inv.number} marked paid`, "good");
      route();
    },
    "void-invoice": async (btn) => {
      if (!(await confirmDialog("Void this invoice? The period becomes available to invoice again.", "Void"))) return;
      must(await sb.from("invoices").update({ status: "void" }).eq("id", btn.dataset.id));
      route();
    },
    "delete-invoice": async (btn) => {
      if (!(await confirmDialog("Delete this draft?", "Delete"))) return;
      must(await sb.from("invoices").delete().eq("id", btn.dataset.id));
      route();
    },
  });

  const tabs = [["dashboard", "What They See"], ["terms", "Terms"], ["ads", "Ads"], ["billing", "Billing & Invoices"], ["details", "Details & Login"]];
  let body = "";
  if (tab === "terms") {
    body = (b.agreements.length ? b.agreements.slice().reverse().map((ag) => `<div class="card">
        <div class="card-head"><div><h2>${esc(ag.title)}</h2><p class="small muted">${fmtDate(ag.start_date)} to ${ag.end_date ? fmtDate(ag.end_date) : "ongoing"} · ${esc(earningsSummary(ag))}</p></div></div>
        ${termsList(ag, c)}
        <details style="margin-top:12px"><summary class="btn sm" style="list-style:none">Edit terms</summary>${agreementForm(ag, id, invoicesFor(ag.id).length > 0)}</details>
      </div>`).join("") : `<div class="notice warn">No terms yet. Add them below so spend and fees calculate.</div>`) +
      `<div class="card"><details ${b.agreements.length ? "" : "open"}><summary style="cursor:pointer"><h2 style="display:inline">${b.agreements.length ? "Add New Terms" : "Add Terms"}</h2></summary>
        <p class="small muted" style="margin-top:8px">Use new terms when a deal changes (e.g. a renewal at a new rate). Set an end date on the old terms so they don't overlap.</p>
        ${agreementForm(null, id)}</details></div>`;
  } else if (tab === "ads") {
    body = `<div class="card"><div class="card-head"><h2>Assigned Ads</h2><a class="btn sm" href="#/admin/ads">Find more in Meta Ads</a></div>${creatorAdsTable(b, { admin: true })}</div>
      <div class="card"><h2>Auto-Assign Rules</h2><p class="small muted" style="margin:6px 0 16px">New partnership ads that match these are assigned to ${esc(c.display_name)} on each sync.</p>
        <form class="form" data-form="save-rules"><div class="form-grid">
          <label class="field">Meta ad set IDs<textarea name="meta_adset_ids">${esc((c.meta_adset_ids ?? []).join("\n"))}</textarea></label>
          <label class="field">Creator page / Instagram IDs<textarea name="meta_identity_ids">${esc((c.meta_identity_ids ?? []).join("\n"))}</textarea></label>
        </div><div><button class="btn primary" type="submit">Save rules</button></div></form></div>`;
  } else if (tab === "billing") {
    body = `${!c.legal_name || !c.bsb ? `<div class="notice warn">Invoice details are incomplete (${[!c.legal_name && "legal name", !c.abn && "ABN", !c.bsb && "bank details"].filter(Boolean).join(", ")}). The creator can add them on their Profile, or fill them in under Details & Login.</div>` : ""}
      <div class="card"><div class="card-head"><h2>Billing Cycles</h2><p class="small muted">Create an invoice when a cycle is due. Drafts are only visible to GRNS until you issue them.${syncedDate ? ` Meta spend synced to ${fmtDate(syncedDate)}.` : ""}</p></div>${periodsTable(b, { admin: true, syncedDate })}</div>
      <div class="card"><div class="card-head"><h2>Invoices</h2></div>${invoicesTable(b, { admin: true })}</div>`;
  } else if (tab === "details") {
    const f = (name, label, type = "text") => `<label class="field">${label}<input type="${type}" name="${name}" value="${esc(c[name] ?? "")}"></label>`;
    body = `<div class="grid two">
      <div class="card"><h2 style="margin-bottom:16px">Creator Details</h2>
        <form class="form" data-form="save-creator"><div class="form-grid">
          ${f("display_name", "Name")}${f("handle", "Instagram handle")}${f("email", "Contact email", "email")}
          <label class="field">Status<select name="status">${["active", "paused", "ended"].map((s) => `<option ${c.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></label>
          <h3 class="full" style="margin-top:8px">Invoice and Payment Details</h3>
          <label class="field full">Legal or business name<input type="text" name="legal_name" value="${esc(c.legal_name ?? "")}"></label>
          ${f("abn", "ABN")}
          <label class="field" style="align-content:end"><span class="check"><input type="checkbox" name="gst_registered" ${c.gst_registered ? "checked" : ""}> Registered for GST</span></label>
          <label class="field full">Address<textarea name="address">${esc(c.address ?? "")}</textarea></label>
          ${f("payment_email", "Remittance email", "email")}${f("bank_account_name", "Bank account name")}${f("bsb", "BSB")}${f("account_number", "Account number")}
        </div><div><button class="btn primary" type="submit">Save</button></div></form></div>
      <div>
        <div class="card"><h2 style="margin-bottom:8px">Portal Login</h2>
          <p class="small muted" style="margin-bottom:16px">${c.user_id
            ? `They sign in with a code emailed to <b>${esc(c.email ?? "")}</b>. Change it below if they want a different email.`
            : "No passwords. Add the email they'll sign in with, then send them the portal link. They get a 6-digit code by email each time."}</p>
          <form class="form" data-form="create-login"><label class="field">Login email<input type="email" name="email" value="${esc(c.email ?? "")}" required></label>
            <div class="actions"><button class="btn primary" type="submit">${c.user_id ? "Update login email" : "Create login"}</button>
            ${c.user_id ? `<button class="btn" type="button" data-act="show-invite">Show message to send</button><button class="btn danger" type="button" data-act="remove-login">Turn off login</button>` : ""}</div></form>
          <div id="pw-box"></div>
        </div>
        <div class="card"><h2 style="margin-bottom:8px">Remove Creator</h2><p class="small muted" style="margin-bottom:12px">Only possible before any invoices exist. Otherwise set status to Ended.</p><button class="btn danger" data-act="delete-creator">Delete creator</button></div>
      </div></div>`;
  } else {
    body = `<div class="notice">This is exactly what ${esc(c.display_name)} sees when they sign in. Read-only for them: they can't change terms, fees, ads or invoices. The only thing they can edit is their own bank and invoice details on their Profile.</div>${creatorOverview({ ...b, invoices: b.invoices.filter((i) => i.status !== "draft") })}
      <div class="card"><h2 style="margin-bottom:16px">Their Ads</h2>${creatorAdsTable(b)}</div>`;
  }

  shell(`<a class="crumb" href="#/admin/creators">← All creators</a>
    <div class="page-head"><div><h1>${esc(c.display_name)}</h1><p class="muted">${[c.handle && esc(c.handle), esc(earningsSummary(b.current))].filter(Boolean).join(" · ")}</p></div>
      <div class="actions">${creatorStatusPill(c.status)}${c.user_id ? `<span class="pill good">Login set up</span>` : `<span class="pill">No login yet</span>`}</div></div>
    <div class="tabs">${tabs.map(([k, l]) => `<a href="${base}/${k}" class="${k === tab ? "on" : ""}">${l}</a>`).join("")}</div>
    ${tab === "dashboard" ? "" : `<p class="small muted" style="margin:-12px 0 20px">Admin only. ${esc(c.display_name)} never sees this tab and can't change terms, ads or invoices. They only see the "What They See" screen.</p>`}
    ${body}`, "home");
  if (tab === "dashboard") mountOverviewChart(b);
}

function supplierSnapshot(c) {
  return { name: c.display_name, legal_name: c.legal_name, abn: c.abn, gst_registered: c.gst_registered, address: c.address,
    email: c.payment_email || c.email, bank_account_name: c.bank_account_name, bsb: c.bsb, account_number: c.account_number };
}

function showInvite(email, name) {
  const msg = `Hi ${name.split(" ")[0]}, you can now see your GRNS partnership ad spend, fees and payments here:\n\n${PORTAL_URL}\n\nSign in with ${email}. There's no password: we'll email you a 6-digit code each time. Once you're in, please add your invoice and bank details under Profile so we can pay you.`;
  const box = document.getElementById("pw-box");
  if (!box) return;
  box.innerHTML = `<div class="notice" style="margin-top:16px">
    <p><b>Send ${esc(name.split(" ")[0])} this message:</b></p>
    <textarea readonly style="margin-top:8px;min-height:150px">${esc(msg)}</textarea>
    <div style="margin-top:8px"><button class="btn sm" data-act="copy-msg">Copy message</button></div></div>`;
  actions["copy-msg"] = async () => { await navigator.clipboard.writeText(msg); toast("Copied", "good"); };
}

function paidDialog(inv) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.innerHTML = `<form method="dialog"><div class="dbody"><h2 style="margin-bottom:16px">Mark ${esc(inv.number)} Paid</h2><div class="form">
      <label class="field">Date paid<input type="date" name="date" value="${B.todayPerth()}" required></label>
      <label class="field">Payment reference <span class="hint">optional</span><input type="text" name="ref"></label></div></div>
      <div class="dfoot"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" value="yes">Mark paid</button></div></form>`;
    document.body.appendChild(d);
    d.querySelector("[data-close]").addEventListener("click", () => d.close("no"));
    d.addEventListener("close", () => {
      const ok = d.returnValue === "yes";
      const fd = new FormData(d.querySelector("form"));
      d.remove();
      resolve(ok ? { date: fd.get("date"), ref: fd.get("ref") } : null);
    });
    d.showModal();
  });
}

// ------------------------------------------------------------------ admin: settings
async function renderAdminSettings() {
  const seq = routeSeq;
  const [settings, admins, dashSet, xero] = await Promise.all([loadSettings(), sb.from("admins").select("*").then(must), sb.from("settings").select("value").eq("key", "dashboard").maybeSingle().then(must), sb.rpc("xero_status").then(must)]);
  // Coming back from Xero's sign-in page
  const xeroResult = new URLSearchParams(location.search).get("xero");
  if (xeroResult) {
    history.replaceState(null, "", location.pathname + location.hash);
    setTimeout(() => toast({ connected: "Xero connected", expired: "That Xero sign-in expired. Please try again.", "no-organisation": "No Xero organisation was found on that login.", error: "Xero couldn't be connected. Please try again." }[xeroResult] ?? "Xero: " + xeroResult, xeroResult === "connected" ? "good" : "bad"), 300);
  }
  if (seq !== routeSeq) return;
  setActions({
    "xero-connect": async () => {
      const r = await callFn("xero", { action: "connect" });
      location.href = r.url;
    },
    "xero-sync": async () => {
      const r = await callFn("xero", { action: "sync" });
      toast(`Xero checked: ${r.pushed?.length ?? 0} added, ${r.paid?.length ?? 0} marked paid${r.errors?.length ? `, ${r.errors.length} problem(s)` : ""}`, r.errors?.length ? "bad" : "good");
      route();
    },
    "xero-disconnect": async () => {
      if (!(await confirmDialog("Disconnect Xero? New invoices stop going into Xero, and paid bills stop syncing back.", "Disconnect"))) return;
      await callFn("xero", { action: "disconnect" });
      route();
    },
    "save-budget": async (f, d) => {
      must(await sb.from("settings").upsert({ key: "dashboard", value: { ...(dashSet?.value ?? {}), monthly_creator_budget: Number(d.budget) || 0 } }));
      toast("Budget saved", "good");
    },
    "save-business": async (f, d) => {
      must(await sb.from("settings").upsert({ key: "business", value: d }));
      toast("Saved", "good");
    },
    "add-admin": async (f, d) => {
      const r = await callFn("admin-users", { action: "add_admin", email: d.email.trim() });
      document.getElementById("admin-pw").innerHTML = `<div class="notice" style="margin-top:12px">${esc(r.email)} is now an admin. They sign in at ${esc(PORTAL_URL)} with a code sent to that email.</div>`;
      f.reset();
    },
  });
  const f = (k, label, hint = "") => `<label class="field">${label}${hint ? ` <span class="hint">${hint}</span>` : ""}<input type="text" name="${k}" value="${esc(settings[k] ?? "")}"></label>`;
  shell(`<div class="page-head"><div><h1>Settings</h1></div></div>
    <div class="grid two">
      <div class="card"><h2 style="margin-bottom:6px">GRNS Business Details</h2><p class="small muted" style="margin-bottom:16px">Shown as the recipient on every invoice.</p>
        <form class="form" data-form="save-business"><div class="form-grid">
          ${f("name", "Trading name")}${f("legal_name", "Legal entity name")}${f("abn", "ABN")}${f("email", "Accounts email")}
          <label class="field full">Address<textarea name="address">${esc(settings.address ?? "")}</textarea></label>
          ${f("invoice_prefix", "Invoice number prefix", "e.g. GRNS-PA-")}
          ${f("xero_account_code", "Xero account code for creator bills", "optional, e.g. your Advertising account")}
          <label class="field full">Xero bills inbox email <span class="hint">optional. Every invoice PDF is also sent here, so it lands in Xero as a draft bill. Find it in Xero under Bills to pay, "Email bills to"</span><input type="email" name="xero_email" value="${esc(settings.xero_email ?? "")}" placeholder="something@bills.xero.com"></label>
        </div><div><button class="btn primary" type="submit">Save</button></div></form></div>
      <div class="card"><h2 style="margin-bottom:6px">Xero</h2>
        ${xero?.connected
          ? `<p class="small muted" style="margin-bottom:12px">Connected to <b style="color:var(--ink)">${esc(xero.tenant_name)}</b> since ${fmtDate(perthDate(xero.connected_at))}. New invoices go into Xero as draft bills with the PDF attached. Bills you pay in Xero are marked paid here automatically (checked every hour).</p>
             ${xero.last_sync_at ? `<p class="small muted" style="margin-bottom:12px">Last checked ${fmtWhen(xero.last_sync_at)}: ${xero.last_sync_result?.pushed?.length ?? 0} added, ${xero.last_sync_result?.paid?.length ?? 0} marked paid${xero.last_sync_result?.errors?.length ? `. <span class="err">${esc(xero.last_sync_result.errors[0])}</span>` : ""}</p>` : ""}
             <div class="actions"><button class="btn primary" data-act="xero-sync">Check Xero now</button><button class="btn danger" data-act="xero-disconnect">Disconnect</button></div>`
          : `<p class="small muted" style="margin-bottom:12px">Connect Xero so every creator invoice goes in as a draft bill with its PDF, and bills you pay in Xero are marked paid here automatically.</p>
             <button class="btn primary" data-act="xero-connect">Connect Xero</button>`}
        <h2 style="margin:28px 0 6px">Monthly Creator Budget</h2><p class="small muted" style="margin-bottom:16px">Shown on the dashboard against what creators cost each month (fees, % of spend and content).</p>
        <form class="form" data-form="save-budget"><label class="field">Budget per month (AUD)<input type="number" min="0" step="1" name="budget" value="${esc(dashSet?.value?.monthly_creator_budget ?? "")}"></label><div><button class="btn" type="submit">Save budget</button></div></form>
        <h2 style="margin:28px 0 16px">Admins</h2>
        <ul style="margin:0 0 16px;padding-left:18px">${admins.map((a) => `<li>${esc(a.email)}</li>`).join("")}</ul>
        <form class="form" data-form="add-admin"><label class="field">Add admin by email<input type="email" name="email" required></label><div><button class="btn" type="submit">Add admin</button></div></form>
        <div id="admin-pw"></div></div>
    </div>`, "settings");
}

// ------------------------------------------------------------------ invoice (printable)
async function renderInvoice(id) {
  const seq = routeSeq;
  const inv = must(await sb.from("invoices").select("*").eq("id", id).maybeSingle());
  if (seq !== routeSeq) return;
  if (!inv) { shell(`<div class="notice bad">Invoice not found.</div>`); return; }
  setActions({ print: () => window.print() });
  const s = inv.supplier ?? {}, r = inv.recipient ?? {};
  const tax = !!s.gst_registered;
  const back = state.role === "admin" ? `#/admin/creator/${inv.creator_id}/billing` : "#/payments";
  const lines = (inv.lines ?? []).map((l) => `<tr><td><b>${esc(l.description)}</b><div class="small muted">${esc(l.detail ?? "")}</div></td><td class="r">${money(l.amount)}</td></tr>`).join("");
  app.innerHTML = `<div class="invoice-page">
    <div class="invoice-bar"><a class="btn" href="${back}">← Back</a><div class="actions"><button class="btn" data-act="print">Print</button><button class="btn primary" data-act="pdf" data-id="${inv.id}" data-number="${esc(inv.number)}">Download PDF</button></div></div>
    <div class="invoice">
      ${inv.status === "draft" ? `<div class="stamp">DRAFT</div>` : inv.status === "paid" ? `<div class="stamp paid">PAID</div>` : inv.status === "void" ? `<div class="stamp">VOID</div>` : ""}
      <div class="inv-head">
        <div><div class="inv-title">${inv.issued_by === "creator" ? (tax ? "Tax Invoice" : "Invoice") : tax ? "Recipient Created Tax Invoice" : "Invoice"}</div><div class="muted" style="margin-top:4px">${inv.period_start === inv.period_end ? "Partnership ads: final ad spend share" : `Partnership ads, cycle ${fmtRange(inv.period_start, inv.period_end)}`}</div></div>
        <div class="inv-meta"><div><b>${esc(inv.number)}</b></div><div>Issued ${fmtDate(inv.issue_date) || "(draft)"}</div><div>Due ${fmtDate(inv.due_date) || "on issue"}</div></div>
      </div>
      <div class="parties">
        <div><h3>From (supplier)</h3><b>${esc(s.legal_name || s.name || "")}</b>${s.legal_name && s.name && s.legal_name !== s.name ? `<div>${esc(s.name)}</div>` : ""}
          <div>${s.abn ? `ABN ${esc(s.abn)}` : `<span class="err">No ABN provided</span>`}</div><div style="white-space:pre-line">${esc(s.address ?? "")}</div><div>${esc(s.email ?? "")}</div></div>
        <div><h3>To (recipient)</h3><b>${esc(r.legal_name || r.name || "GRNS")}</b>${r.legal_name && r.name ? `<div>Trading as ${esc(r.name)}</div>` : ""}
          <div>${r.abn ? `ABN ${esc(r.abn)}` : ""}</div><div style="white-space:pre-line">${esc(r.address ?? "")}</div><div>${esc(r.email ?? "")}</div></div>
      </div>
      <table><thead><tr><th>Description</th><th class="r">Amount (ex GST)</th></tr></thead><tbody>${lines}</tbody></table>
      <div class="totals">
        <div><span>Subtotal</span><span>${money(inv.subtotal)}</span></div>
        <div><span>GST${tax ? " (10%)" : ""}</span><span>${tax ? money(inv.gst) : "Not registered"}</span></div>
        <div class="grand"><span>Total ${inv.currency ?? "AUD"}</span><span>${money(inv.total)}</span></div>
      </div>
      <div class="pay"><b>Payment to</b><br>${esc(s.bank_account_name ?? "")}${s.bsb ? ` · BSB ${esc(s.bsb)}` : ""}${s.account_number ? ` · Account ${esc(s.account_number)}` : ""}
        ${inv.status === "paid" ? `<br>Paid ${fmtDate(inv.paid_date)}${inv.payment_ref ? `, ref ${esc(inv.payment_ref)}` : ""}` : ""}</div>
      <p class="fine">${inv.issued_by === "creator"
        ? `Issued by ${esc(s.legal_name || s.name || "the supplier")} through the GRNS partner portal.${tax ? "" : " The supplier is not registered for GST, so no GST is charged."}`
        : (inv.issued_by === "auto" ? "Created automatically by the GRNS partner portal from the agreed terms. " : "") + (tax
        ? `This recipient created tax invoice is issued by ${esc(r.legal_name || r.name || "the recipient")} under a written agreement with the supplier. The supplier will not issue a tax invoice for this supply.`
        : "Prepared by the recipient on behalf of the supplier. The supplier is not registered for GST, so no GST is charged.")}
        Ad spend figures are as reported by Meta for the supplier's partnership ads in the period.</p>
    </div></div>`;
}

// ------------------------------------------------------------------ boot
(async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  state.user = session?.user ?? null;
  await route();
  sb.auth.onAuthStateChange((_evt, session) => {
    const id = session?.user?.id ?? null;
    if (id !== (state.user?.id ?? null)) {
      state.user = session?.user ?? null;
      state.role = null;
      state.creatorId = null;
      if (!state.user) location.hash = "";
      setTimeout(route, 0);
    }
  });
})();
