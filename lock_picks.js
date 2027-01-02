#!/usr/bin/env node
/* Locks each night's threes picks, ladders and game numbers.

   Run after build_data.py:   node lock_picks.js [tipoff_ledger.html] [picks.json]

   It runs the page's own model (the script inside the page) on the data embedded in it, works out tonight's Best plays
   and Ladder watch, for threes, rebounds and assists, exactly as the page would, and keeps them in picks.json. Everything about a game is frozen at the
   last run before it tips off; until then it can still change on each run. A pick that drops off the list before its
   game starts is remembered with its first and last price. The store is written back into the page's data as "locks",
   which is what the page and its Tracker read.

   It also keeps the Movers log (movers.json): every run compares each player in a game still to start with the run
   before, in every market, and records what moved and why. The last snapshot and three days of log are kept; the log is
   written into the page's data as "movers". */
const fs = require("fs");
const [html = "tipoff_ledger.html", storePath = "picks.json", moversPath = "movers.json"] = process.argv.slice(2);

const page = fs.readFileSync(html, "utf8");
const TAG = '<script id="tipoff-data" type="application/json">';
const i0 = page.indexOf(TAG), i1 = page.indexOf("</script>", i0);
if (i0 < 0 || i1 < 0) { console.error("lock_picks: no data block in " + html); process.exit(0); }
const raw = page.slice(i0 + TAG.length, i1);
const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const app = scripts.sort((a, b) => b.length - a.length)[0];

/* a stand-in for the browser: enough for the page's script to start and expose its model */
const els = {};
const el = () => new Proxy({ hidden: false, textContent: "", innerHTML: "", value: "", dataset: {}, style: {}, files: [],
  classList: { add() {}, remove() {}, contains: () => false } }, { get: (t, k) => (k in t ? t[k] : () => null), set: (t, k, v) => { t[k] = v; return true; } });
let api = null;
global.window = { __TL_HOOK: a => { api = a; }, scrollTo() {}, scrollY: 0, innerWidth: 1400, innerHeight: 900, addEventListener() {} };
global.document = { getElementById: id => els[id] || (els[id] = el()), addEventListener() {}, querySelectorAll: () => [], querySelector: () => null,
  createElement: () => el(), body: el(), activeElement: null, hidden: true };
els["tipoff-data"] = { textContent: raw };
global.location = { protocol: "node:", hostname: "", hash: "", pathname: "" };
global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
global.history = { replaceState() {} };
global.fetch = () => new Promise(() => {});
global.setInterval = () => 0;
global.setTimeout = () => 0;
try { (0, eval)(app); } catch (e) { console.error("lock_picks: the page script failed to start: " + e.message); process.exit(0); }
if (!api || !api.data()) { console.error("lock_picks: the page did not expose its model; nothing locked"); process.exit(0); }

const D = api.data(), S = api.S;
const SKS = api.PSK || ["t3", "rb", "as"];   /* the prop stats the page has: points joined Dec 24 */
S.book = ""; S.lockOff = 1;                       // work from best-of-all-books prices, ignoring earlier locks
let store = {};
try { store = JSON.parse(fs.readFileSync(storePath, "utf8")); } catch (_) {}

const now = process.env.LOCK_NOW ? Date.parse(process.env.LOCK_NOW) : Date.now();
if (process.env.LOCK_NOW) { const RD = Date; global.Date = class extends RD { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }; }   // testing: pretend it is another time
const day = process.env.LOCK_DAY || api.todayET();
let ms = [];
const started = m => api.t3Started(m);
const stamp = new Date(now).toISOString(), prev = store[day] || {}, rec = Object.assign({}, prev);

/* Threes and rebounds lock the same way, each under its own keys in the night's record. */
function lockStat(sk, P, R, OP, main = true) {
  const C = api.STAT[sk], T = api.t3Day(day);
  ms = T.ms;
  if (!ms.length) return;
  const gameOf = k => ms.find(m => m.a === k.a && m.h === k.h);
  const gone = k => { const m = gameOf(k); return !m || started(m); };

  /* Best plays. A pick whose game has started is kept exactly as saved and holds its place for good; the remaining
     places go to the best plays from games still to start; a player whose game has started can no longer become one. */
  const kept = (P[C.lk] || []).filter(gone).map(k => Object.assign(k, { lk: 1 }));
  const taken = new Set(kept.map(k => k.p));
  const open = (OP[sk] || []).filter(x => !taken.has(x.row.p)).map(api.t3PickOut);   // this stat's open places (worked out below)
  const picks = kept.concat(open).sort((a, b) => b.vs - a.vs);

  /* Every pick as it was first listed, and the last price on that same bet before its game started. */
  const seen = P[C.seen] || {};
  picks.forEach(k => {
    const id = k.p + "|" + k.lab;
    if (!seen[id]) seen[id] = { p: k.p, n: k.n, t: k.t, o: k.o, a: k.a, h: k.h, ts: k.ts, lab: k.lab, k: k.k, over: k.over, price0: k.price, book0: k.book, at0: stamp };
    if (!k.lk) seen[id].last = stamp;
  });
  Object.values(seen).forEach(e => {
    const m = gameOf(e);
    if (!m || started(m)) return;
    const row = T.rows.find(r => r.p === e.p && r.m === m), c = row && (row.cand || []).find(x => x.lab === e.lab);
    e.close = c ? c.price : null; e.closeBook = c ? c.book : null;
  });

  /* Ladder watch: each ladder's rungs, prices and stake split as of the last run before his game starts. */
  const lw = (P[C.lw] || []).filter(gone);
  const lwGames = lw.map(e => e.a + "@" + e.h), lwOpen = api.t3LadderList(T.rows.filter(r => !started(r.m))).filter(r => r.lad.priced);
  (api.ladFill ? api.ladFill(lwOpen, Math.max(0, T.cap - lw.length), lwGames) : lwOpen.slice(0, Math.max(0, 8 - lw.length)))   // one for every two games, at most five, two a game
    .forEach(r => lw.push(Object.assign(api.t3LadOut(r), { at: stamp })));
  /* every ladder as first listed, so the page can show the ones that fell off before tip */
  const lwSeen = P[C.lw + "seen"] || {};
  lw.forEach(e => { const id = e.p + "|" + e.a + "|" + e.h; if (!lwSeen[id]) lwSeen[id] = Object.assign({}, e, { at0: stamp }); });

  R[C.lk] = picks; R[C.seen] = seen; R[C.lw] = lw; R[C.lw + "seen"] = lwSeen;
  if (!main) return;   // the per-book records share the main record's game numbers
  /* Game numbers: every player's projection as of the last run before his game starts. Games still to start are
     rewritten each run; a started game keeps what it had, so the slate does not move while a game is on. */
  const fz = Object.assign({}, P[C.fz] || {});
  ms.filter(m => !started(m)).forEach(m => {
    fz[day + "|" + m.a + "|" + m.h] = { at: stamp, r: T.rows.filter(r => r.m === m && (r.pr.att >= 1 || r.o)).map(api.t3Freeze) };
  });
  R[C.fz] = fz;
}
/* Best plays: one for every two games and at most five a night in each stat. The picks already locked hold their places;
   the rest go to the best value from games still to start. */
function openOf(P) {
  const kept = [];
  SKS.forEach(sk => api.inSK(sk, () => {
    const C = api.STAT[sk], T = api.t3Day(day, 1);
    (P[C.lk] || []).filter(k => { const m = T.ms.find(x => x.a === k.a && x.h === k.h); return !m || started(m); }).forEach(k => kept.push({ sk, p: k.p, a: k.a, h: k.h, kd: k.kd || "" }));   // from Dec 28 a kept pick holds its place in its own list (Safe or Value)
  }));
  return api.propOpen ? api.propOpen(day, kept, true) : {};
}
/* picks already listed before this run: they stay listed while they hold 2 points above break-even (new ones need 3) */
const stickyFrom = P => { const o = {}; SKS.forEach(sk => { const C = api.STAT[sk], m = o[sk] = {}; (P[C.lk] || []).forEach(k => { m[k.p + "|" + k.lab] = 1; }); }); return o; };
S._sticky = stickyFrom(prev);
const OPEN = openOf(prev);
SKS.forEach(sk => api.inSK(sk, () => lockStat(sk, prev, rec, OPEN)));
/* The same Best plays and Ladder watch worked out at each single book and locked the same way, so choosing a book on the
   page shows picks you can place there. The Tracker and the main picks stay on the best price across all books. */
if (api.booksOn) {
  const kb = S.book, ko = S.bookOff, out = {};
  try {
    api.booksOn(day).forEach(bk => {
      S.book = bk; S.bookOff = 0;
      const P = (prev.bk || {})[bk] || {}, R = {};
      S._sticky = stickyFrom(P);
      const OP = openOf(P);
      SKS.forEach(sk => api.inSK(sk, () => lockStat(sk, P, R, OP, false)));
      if (SKS.some(sk => { const C = api.STAT[sk]; return [C.lk, C.lw, C.seen].some(k => Object.keys(R[k] || {}).length); })) out[bk] = R;
    });
    rec.bk = out;
  } catch (e) { console.error("per-book picks: " + e.message); }
  finally { S.book = kb; S.bookOff = ko; S._sticky = stickyFrom(prev); }
}
/* First team basket picks lock the same way: kept once their game starts, the rest refilled from games still to start. */
(function lockFtb() {
  const fms = api.ftMs(day);
  if (!fms.length) return;
  const rows = api.ftDay(day), gameOf = k => fms.find(m => m.a === k.a && m.h === k.h), gone = k => { const m = gameOf(k); return !m || started(m); };
  const kept = (prev.ft || []).filter(gone).map(k => Object.assign(k, { lk: 1 }));
  const held = kept.map(k => k.a + "@" + k.h + "|" + k.t), taken = new Set(kept.map(k => k.p));
  const open = api.ftFill(rows.filter(r => !started(r.m) && !taken.has(r.p)), 4 - kept.length, held).map(api.ftOut);
  const picks = kept.concat(open).sort((a, b) => b.vs - a.vs), seen = prev.ftseen || {};
  picks.forEach(k => { if (!seen[k.p]) seen[k.p] = { p: k.p, n: k.n, t: k.t, a: k.a, h: k.h, ts: k.ts, price0: k.price, book0: k.book, at0: stamp }; if (!k.lk) seen[k.p].last = stamp; });
  Object.values(seen).forEach(e => { const m = gameOf(e); if (!m || started(m)) return; const r = rows.find(q => q.p === e.p && q.m.a === e.a && q.m.h === e.h); e.close = r && r.price != null ? r.price : null; });
  rec.ft = picks; rec.ftseen = seen;
  if (!ms.length) ms = fms;
})();
/* Top 5 first basket: every expected starter's confidence, as of the last run before his game starts. Games still to start are
   rewritten each run; a started game keeps what it had, so the night's Top 5 does not move while games are on. */
(function lockConf() {
  if (!api.confFreeze) return;
  try {
    const fms = api.ftMs(day);
    if (!fms.length) return;
    const nowCf = api.confFreeze(day), cf = Object.assign({}, prev.cf || {});
    fms.filter(m => !started(m)).forEach(m => { const k = day + "|" + m.a + "|" + m.h; if (nowCf[k]) cf[k] = { at: stamp, r: nowCf[k].r }; });
    rec.cf = cf;
  } catch (e) { console.error("top 5 freeze: " + e.message); }
})();
/* Method picks: the likeliest player-and-method bets, one for every two games and at most four a night, kept once their game starts, the rest refilled from games still to start. */
(function lockMf() {
  if (!api.mfRows) return;
  try {
    const fms = api.ftMs(day);
    if (!fms.length) return;
    const rows = api.mfRows(day), gameOf = k => fms.find(m => m.a === k.a && m.h === k.h), gone = k => { const m = gameOf(k); return !m || started(m); };
    const kept = (prev.mf || []).filter(gone).map(k => Object.assign(k, { lk: 1 }));
    const held = kept.map(k => k.a + "@" + k.h), taken = new Set(kept.map(k => k.p));
    const open = api.mfFill(rows.filter(r => !started(r.m) && !taken.has(r.p)), (api.mfCap ? api.mfCap(day) : 3) - kept.length, held).map(api.mfOut);
    const picks = kept.concat(open).sort((a, b) => (b.q || 0) - (a.q || 0)), seen = prev.mfseen || {};
    picks.forEach(k => { const id = k.p + "|" + k.mt; if (!seen[id]) seen[id] = { p: k.p, n: k.n, t: k.t, a: k.a, h: k.h, ts: k.ts, mt: k.mt, price0: k.price, book0: k.book, at0: stamp }; if (!k.lk) seen[id].last = stamp; });
    Object.values(seen).forEach(e => { const m = gameOf(e); if (!m || started(m)) return; const r = rows.find(q => q.p === e.p && q.mt === e.mt && q.m.a === e.a && q.m.h === e.h); e.close = r ? r.price : null; });
    rec.mf = picks; rec.mfseen = seen;
  } catch (e) { console.error("method picks: " + e.message); }
})();
/* Parlay ideas: an idea is kept as saved once its first game starts; the rest are worked out again from games still to start. */
(function lockPz() {
  if (!api.pzPick) return;
  try {
    const kept = (prev.pz || []).filter(e => e.ts && Date.parse(e.ts) <= now).map(e => Object.assign(e, { lk: 1 }));
    rec.pz = kept.concat(api.pzPick(day, kept, true));
    if (api.pzMore) {   // More combinations: kept once their first game starts, the rest refilled from games still to start, a dozen in all
      const key = z => z.legs.map(l => l.p + ":" + l.m + ":" + l.k).sort().join(";");
      const keptM = (prev.pzm || []).filter(e => e.ts && Date.parse(e.ts) <= now).map(e => Object.assign(e, { lk: 1 })), have = new Set(keptM.map(key));
      const fresh = api.pzMore(day, rec.pz, true).filter(z => !have.has(key(z)));
      rec.pzm = keptM.concat(fresh.slice(0, Math.max(0, 12 - keptM.length)));
    }
    /* The same ideas worked out at each single book, so choosing a book on the page shows parlays you can place there,
       locked the same way. The Tracker's record stays on the best-price ideas above. */
    if (api.booksOn && api.S) {
      const S = api.S, kb = S.book, ko = S.bookOff, lockedAt = e => e.ts && Date.parse(e.ts) <= now;
      const key = z => z.legs.map(l => l.p + ":" + l.m + ":" + l.k).sort().join(";");
      rec.pzb = {}; rec.pzmb = {};
      try {
        api.booksOn(day).forEach(bk => {
          S.book = bk; S.bookOff = 0;
          const kept = ((prev.pzb || {})[bk] || []).filter(lockedAt).map(e => Object.assign(e, { lk: 1 }));
          const ideas = kept.concat(api.pzPick(day, kept, true));
          if (ideas.length) rec.pzb[bk] = ideas;
          if (api.pzMore) {
            const keptM = ((prev.pzmb || {})[bk] || []).filter(lockedAt).map(e => Object.assign(e, { lk: 1 })), have = new Set(keptM.map(key));
            const more = keptM.concat(api.pzMore(day, ideas, true).filter(z => !have.has(key(z))).slice(0, Math.max(0, 12 - keptM.length)));
            if (more.length) rec.pzmb[bk] = more;
          }
        });
      } finally { S.book = kb; S.bookOff = ko; }
    }
  } catch (e) { console.error("parlay ideas: " + e.message); }
})();
/* Top 5 at lock: at every refresh before a game tips, which of its players are in the night's Top 5 right now (players priced at
   any book, ranked by confidence; games already started count at their frozen values). The page and the Tracker count a player
   in the Top 5 if he was in it when his game locked, so a later game cannot bump someone who was bet at his tip. */
let T5NOW = null;
(function lockT5() {
  try {
    api.confFreeze(day);
    const fbi = S._fbi && S._fbi.key.indexOf(day + "|") === 0 ? S._fbi.list : [], cf = rec.cf || {}, t5at = Object.assign({}, prev.t5at || {});
    const L = fbi.filter(E => E && E.e && E.e.x && E.price != null && E.e.p != null && E.r && E.r.m).map(E => {
      const k = day + "|" + E.r.m.a + "|" + E.r.m.h, f = cf[k];
      const v = started(E.r.m) ? (f && f.r[E.e.x.p] != null ? f.r[E.e.x.p] : null) : E.e.p;
      return { k, p: E.e.x.p, v, m: E.r.m };
    }).filter(x => x.v != null).sort((a, b) => b.v - a.v);
    const games = {}; L.forEach(x => games[x.k] = x.m);
    T5NOW = L.slice(0, 5);
    /* From Dec 26 the Top 5 is always five: players kept from games that already tipped hold their places (earliest lock first),
       and games still to tip fill only the places left. Before, the kept players were added on top of a fresh top five. */
    if (day >= "2026-12-26") {
      // a game whose last lock came more than 45 minutes before its tip (lock step down) holds no places
      const fresh = k => { const m = games[k], t = m && m.ts ? Date.parse(m.ts) : NaN, a = Date.parse(t5at[k].at); return !(t && a && t - a > 45 * 60000); };
      const kept = L.filter(x => started(x.m) && t5at[x.k] && t5at[x.k].p.indexOf(x.p) >= 0 && fresh(x.k))
        .sort((a, b) => (t5at[a.k].at < t5at[b.k].at ? -1 : t5at[a.k].at > t5at[b.k].at ? 1 : b.v - a.v)).slice(0, 5);
      const open = L.filter(x => !started(x.m));
      T5NOW = kept.concat(open.slice(0, Math.max(0, 5 - kept.length))).sort((a, b) => b.v - a.v);
    }
    Object.keys(games).forEach(k => { if (started(games[k])) return; t5at[k] = { at: stamp, p: T5NOW.filter(x => x.k === k).map(x => x.p) }; });
    rec.t5at = t5at;
  } catch (e) { console.error("top 5 at lock: " + e.message); }
})();
/* Four-chevron shooters, kept at the last refresh before each game tips: the favoured team and its three picks. Once a game has
   started the page shows and the Tracker grades these, instead of re-ranking from the play-by-play starters. */
(function lockShooters() {
  try {
    api.confFreeze(day);
    const fbi = S._fbi && S._fbi.key.indexOf(day + "|") === 0 ? S._fbi.list : [], fz = Object.assign({}, prev.sfz || {}), seen = {};
    fbi.forEach(E => {
      const R = E.r; if (!R || !R.m || seen[R.m.a + R.m.h]) return; seen[R.m.a + R.m.h] = 1;
      if (started(R.m)) return;
      // the rating at tip too (level, favourite, chance), unrated games included, so the page cannot re-grade a game after it starts
      fz[day + "|" + R.m.a + "|" + R.m.h] = { at: stamp, t: R.fav || null, lv: R.ok ? R.lv : -1, pct: R.ok ? R.abs : null, top: (R.fav && R.top || []).slice(0, 3).map(x => x.p) };
    });
    // Dec 17 fix: these were saved under "fz", the threes freeze's key, which broke the Threes, Rebounds and Assists tabs; move any back out
    Object.keys(rec.fz || {}).forEach(k => { const x = rec.fz[k]; if (x && x.top && !x.r) { if (!fz[k]) fz[k] = x; delete rec.fz[k]; } });
    rec.sfz = fz;
  } catch (e) { console.error("shooter freeze: " + e.message); }
})();
/* Lineup alerts: when both teams' starting fives are confirmed for a game that has bets in it (a 4-chevron shooter, a Top 5
   player, or before Jan 2 a first team basket pick), send a push through ntfy (https://ntfy.sh) to the topic in the NTFY_TOPIC secret.
   Confidences and chevrons barely move once lineups are in, so this is the moment to bet. Each game alerts once; if its bets
   change before tip (a late scratch), an update follows. Without the secret nothing is sent. */
(function lineupAlerts() {
  const topic = process.env.NTFY_TOPIC, dry = process.env.NTFY_DRY;
  if (!topic && !dry) return;
  try {
    const OK = { nba: 1, "bm-v": 1 }, sched = (D.sched || []).filter(u => u.d === day), al = Object.assign({}, prev.al || {});
    api.confFreeze(day);
    const fbi = S._fbi && S._fbi.key.indexOf(day + "|") === 0 ? S._fbi.list : [];
    const nm = p => D.players[p] || ("#" + p), am = x => x == null ? "no price" : (x > 0 ? "+" : "") + x;
    const priceOf = p => { const E = fbi.find(E => E.e.x.p === p); return E ? am(E.price) + (E.book ? " " + E.book : "") : "no price"; };
    // the night's Top 5, ranked the same way as the page: frozen values for games that have started, current values for the rest
    const t5 = T5NOW ? T5NOW.map(x => ({ p: x.p, v: x.v, g: x.k })) : Object.entries(rec.cf || {}).flatMap(([g, x]) => Object.entries(x.r).map(([p, v]) => ({ p: +p, v, g }))).sort((a, b) => b.v - a.v).slice(0, 5);
    const sent = [];
    sched.forEach(u => {
      const key = day + "|" + u.a + "|" + u.h, m = (api.ftMs(day) || []).find(q => q.a === u.a && q.h === u.h);
      if (!m || started(m)) return;
      const src = u.src || {};
      if (!(OK[src[u.a]] && OK[src[u.h]]) && !process.env.NTFY_ANY) return;   // both fives confirmed (NTFY_ANY: testing)
      const lines = [], sig = [];
      const R = (fbi.find(E => E.r && E.r.m && E.r.m.a === u.a && E.r.m.h === u.h) || {}).r;
      if (R && R.lv === 4 && R.fav && R.top) {
        const sh = R.top.slice(0, 3).map(x => x.p);
        lines.push("4-chevron " + R.fav + " (" + (R.abs != null ? R.abs : Math.round((R.rt && R.rt.p || 0) * 100)) + "% tip): " + sh.map(p => nm(p) + " " + priceOf(p)).join(", "));
        sh.forEach(p => sig.push("fb" + p));
      }
      t5.forEach((x, i) => { if (x.g !== key) return; lines.push("Top 5 #" + (i + 1) + ": " + nm(x.p) + " " + priceOf(x.p) + (sig.indexOf("fb" + x.p) >= 0 ? " (also a 4-chevron pick, one bet)" : "")); sig.push("t5" + x.p); });
      // first team basket left the alerts on Jan 2 (no longer bet; tracked on the Tracker only). Jan 1 keeps it so no game re-alerts mid-night.
      if (day < "2027-01-02") (rec.ft || []).filter(k => k.a === u.a && k.h === u.h).forEach(k => { lines.push("First team basket: " + k.n + " (" + k.t + ") " + am(k.price) + (k.book ? " " + k.book : "")); sig.push("ft" + k.p); });
      if (!lines.length) return;
      const sg = sig.sort().join(","), before = al[key];
      if (before && before.sig === sg) return;
      const tip = u.t ? u.t.replace(/ ET$/, "") : "";
      const msg = { topic: topic || "dry-run", title: (before ? "Update · " : "") + u.a + " @ " + u.h + " lineups in" + (tip ? " · tip " + tip : ""), message: lines.join("\n"), tags: ["basketball"], priority: before ? 3 : 4,
        click: process.env.SITE_URL || "https://peteschwadel-93.github.io/tipoff-ledger/" };
      if (dry) console.log("ntfy (dry run): " + JSON.stringify(msg));
      else require("child_process").execFileSync("curl", ["-s", "-m", "15", "-H", "Content-Type: application/json", "-d", JSON.stringify(msg), "https://ntfy.sh/"], { stdio: "ignore" });
      al[key] = { sig: sg, at: stamp }; sent.push(u.a + "@" + u.h);
    });
    rec.al = al;
    if (sent.length) console.log("lineup alerts sent: " + sent.join(", "));
  } catch (e) { console.error("lineup alerts: " + e.message); }
})();
if (ms.length) {
  const any = ms.some(started), all = ms.every(started);
  rec.at = (prev.at && all) ? prev.at : stamp; rec.locked = any ? 1 : 0; rec.done = all ? 1 : 0;
  store[day] = rec;
}
/* Dec 23: the prop research archive. Once a game has tipped, its game numbers as they stood at tip (every player's
   threes, rebounds and assists projection) and the prop prices stored for it (main lines and alt rungs, every book)
   are copied to props/<date>/<away>-<home>.json and kept for good. Each game is written once and never changed again,
   so the repository only grows by what is new. The copies in picks.json are still dropped after ten days below, so
   this is the only lasting record of what the model said at tip. */
(function archiveProps() {
  try {
    const F = {}, O = [], odds = D.odds || {}; SKS.forEach(sk => { const C = api.STAT[sk]; F[sk] = C.fz; O.push(C.li, C.al); });
    const tipped = (d, k) => { if (d < day) return true; if (d > day) return false; const [, a, h] = k.split("|"), m = ms.find(x => x.a === a && x.h === h); return !!(m && started(m)); };
    let wrote = 0;
    Object.keys(store).sort().forEach(d => {
      const r = store[d]; if (!r) return;
      const keys = new Set(); Object.values(F).forEach(f => Object.keys(r[f] || {}).forEach(k => keys.add(k)));
      keys.forEach(k => {
        const [, a, h] = k.split("|"), path = "props/" + d + "/" + a + "-" + h + ".json";
        if (!tipped(d, k) || fs.existsSync(path)) return;
        const e = { game: k, saved: stamp };
        Object.keys(F).forEach(sk => { const z = (r[F[sk]] || {})[k]; if (z) e[sk] = z; });
        const o = odds[k]; if (o) { e.odds = {}; O.forEach(f => { if (o[f]) e.odds[f] = o[f]; }); }
        fs.mkdirSync("props/" + d, { recursive: true }); fs.writeFileSync(path, JSON.stringify(e)); wrote++;
      });
    });
    if (wrote) console.log("props archive: " + wrote + " game" + (wrote === 1 ? "" : "s") + " added");
  } catch (e) { console.error("props archive: " + e.message); }
})();
/* Dec 24: results for the archive. Once a game is final, its box score (every player: id, threes tried, made, minutes x10,
   rebounds, assists, points), its starters, the tip and the first basket are saved next to its prop file as
   props/<date>/<away>-<home>.res.json, once. With the prop files this is everything a later review needs to grade past nights
   without the dashboard file. The first run saves every final game of the season still in the page. */
(function archiveResults() {
  try {
    let wrote = 0; const sy = +day.slice(0, 4) - (+day.slice(5, 7) >= 9 ? 0 : 1);
    (D.games || []).forEach(g => {
      if (!g.b3 || g.lv || g.s !== sy || g.d >= day) return;
      const path = "props/" + g.d + "/" + g.a + "-" + g.h + ".res.json";
      if (fs.existsSync(path)) return;
      fs.mkdirSync("props/" + g.d, { recursive: true });
      fs.writeFileSync(path, JSON.stringify({ game: g.d + "|" + g.a + "|" + g.h, id: g.id, saved: stamp, b3: g.b3, st: g.st || null, tip: g.tip || null, fb: g.fb || null, fp: g.fp || null, sc: g.sc || null, po: g.po || 0 }));
      wrote++;
    });
    if (wrote) console.log("results archive: " + wrote + " game" + (wrote === 1 ? "" : "s") + " added");
  } catch (e) { console.error("results archive: " + e.message); }
})();
/* Dec 24: the props scorecard. Once a game has tipped, every player's Over/Under main line in each stat is saved as the model
   and market had it at tip: [player, line, model's Over chance, market's Over chance, market's Under chance, Over price, Under price].
   Saved under the night's "sc", once per game, and kept for the season (unlike the game numbers, which go after ten days), so the
   Model tab can grade every line without hindsight. Built from the frozen game numbers, so it needs them to still be there. */
(function scoreLines() {
  try {
    const F = {}, lo = S.lockOff, r3 = x => x == null ? null : Math.round(x * 1000) / 1000;
    const tipped = (d, k) => { if (d < day) return true; if (d > day) return false; const [, a, h] = k.split("|"), m = ms.find(x => x.a === a && x.h === h); return !!(m && started(m)); };
    SKS.forEach(sk => { F[sk] = api.STAT[sk].fz; });
    let wrote = 0;
    S.lockOff = 0;
    Object.keys(store).sort().forEach(d => {
      const r = store[d]; if (!r) return;
      const need = new Set();
      Object.values(F).forEach(f => Object.keys(r[f] || {}).forEach(k => { if (tipped(d, k) && !(r.sc && r.sc[k])) need.add(k); }));
      if (!need.size) return;
      const out = {};
      Object.keys(F).forEach(sk => api.inSK(sk, () => {
        const T = api.t3Day(d, 1);
        (T.rows || []).forEach(row => {
          const k = d + "|" + row.m.a + "|" + row.m.h; if (!need.has(k) || !((r[F[sk]] || {})[k])) return;
          const c = row.cand || [], o = c.find(x => !x.rg && x.over && /^Over /.test(x.lab)), u = c.find(x => !x.rg && !x.over && /^Under /.test(x.lab));
          const z = o || u; if (!z) return;
          const line = +z.lab.split(" ")[1];
          if (u && o && +u.lab.split(" ")[1] !== line) return;
          const e = out[k] || (out[k] = { at: stamp });
          (e[sk] = e[sk] || []).push([row.p, line, r3(o ? o.pm : 1 - u.pm), o ? r3(o.mk) : null, u ? r3(u.mk) : null, o ? o.price : null, u ? u.price : null]);
        });
      }));
      need.forEach(k => { r.sc = r.sc || {}; r.sc[k] = out[k] || { at: stamp }; wrote++; });
    });
    S.lockOff = lo;
    if (wrote) console.log("props scorecard: " + wrote + " game" + (wrote === 1 ? "" : "s") + " saved");
  } catch (e) { S.lockOff = 1; console.error("props scorecard: " + e.message); }
})();
/* Dec 25: the Trends page's Trend board. When a game tips, its board lines are saved under the night's "tb", once per game:
   [player, stat, line, 1 = Over / 0 = Under, best price, book, paying trends matched, which ones, the average price they got].
   The page's Tracker grades them on the box score. Starts on the board's first night (TB_FROM in the page). */
(function lockBoard() {
  try {
    if (!api.tbRows || !api.TB_FROM || day < api.TB_FROM) return;
    const lo = S.lockOff; S.lockOff = 1;
    const games = api.t3Day(day).ms || [], r = store[day] || (store[day] = {}), tb = r.tb || {};
    const todo = games.filter(m => started(m) && !tb[day + "|" + m.a + "|" + m.h]);
    if (todo.length) {
      const L = api.tbRows(day), r3 = x => x == null ? null : Math.round(x * 1000) / 1000;
      todo.forEach(m => {
        const k = day + "|" + m.a + "|" + m.h;
        tb[k] = { at: stamp, l: L.filter(e => e.x.m.a === m.a && e.x.m.h === m.h).map(e => [e.x.p, e.x.sk, e.x.line, e.side, e.pr, e.side ? e.x.bo : e.x.bu, e.P.length, e.P.map(pp => pp.rule.id + ":" + pp.st).join(","), r3(e.ap)]) };
      });
      r.tb = tb;
      console.log("trend board: " + todo.length + " game" + (todo.length === 1 ? "" : "s") + " saved");
    }
    S.lockOff = lo;
  } catch (e) { S.lockOff = 1; console.error("trend board: " + e.message); }
})();
/* frozen game numbers are only needed for a little while; the picks and ladders themselves are kept for the season */
Object.keys(store).forEach(k => { if (store[k] && Math.round((Date.parse(day) - Date.parse(k)) / 864e5) > 10) { SKS.forEach(sk => { delete store[k][api.STAT[sk].fz]; }); } });
store = Object.fromEntries(Object.keys(store).sort().slice(-300).map(k => [k, store[k]]));
fs.writeFileSync(storePath, JSON.stringify(store));

/* Movers: what changed since the last run, for games still to start. */
let movers = {};
try { movers = JSON.parse(fs.readFileSync(moversPath, "utf8")); } catch (_) {}
try {
  movers = api.mvRecord(movers, stamp, process.env.LOCK_DAY || undefined);
  fs.writeFileSync(moversPath, JSON.stringify(movers));
} catch (e) { console.error("movers: " + e.message); }

const doc = JSON.parse(raw);
doc.locks = store;
doc.movers = movers.log || {};
fs.writeFileSync(html, page.slice(0, i0 + TAG.length) + JSON.stringify(doc).replace(/<\//g, "<\\/") + page.slice(i1));

const t = store[day], show = l => (l || []).map(x => x.n + " " + x.lab + " " + (x.price > 0 ? "+" : "") + x.price + (x.lk ? " [locked]" : "")).join(", ");
const nMv = ((movers.log || {})[day] || []).length;
console.log(`lock_picks: ${day} · movers logged today ${nMv} · ${t ? (t.done ? "all locked" : t.locked ? "partly locked" : "open") + "; threes picks: " + show(t.t3) + "; rebound picks: " + show(t.rb) + "; assist picks: " + show(t.as) + "; first team basket: " + (t.ft || []).map(x => x.n + " " + (x.price > 0 ? "+" : "") + x.price + (x.lk ? " [locked]" : "")).join(", ") +
  "; method picks: " + (t.mf || []).map(x => x.n + " " + x.mt + " " + (x.price > 0 ? "+" : "") + x.price + (x.lk ? " [locked]" : "")).join(", ") + "; parlay ideas: " + (t.pz || []).map(z => z.legs.length + " legs " + (z.price > 0 ? "+" : "") + z.price + " " + z.book + (z.lk ? " [locked]" : "")).join(", ") + "; ladders " + (t.lw || []).length + " threes, " + (t.rlw || []).length + " rebounds, " + (t.alw || []).length + " assists" : "no games"}`);
