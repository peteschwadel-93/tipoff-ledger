/* Safety net for page changes (Dec 24).
   Run after build_data.py:   node check_page.js tipoff_ledger.html

   The page code that last passed is kept in .gate/good.html (the whole page with its data taken out). On every run:
   - Same code as last time: nothing to check, and the run carries on as normal.
   - New code (an upload): the old and the new code are each run on tonight's data, and every past result is compared:
     the 4-star first basket bets, Top 5, first team basket, the Tracker's game list, and every prop line's chance and result
     on every saved night. Every tab is also opened. If nothing in the past changed and no tab broke, the new code becomes
     the good code. If something did, the page is rebuilt with the last good code and tonight's data, so the site keeps
     updating as before, and this run is marked failed with a list of what changed.
   - A change to past results that is meant: Actions > Refresh > Run workflow, tick "Accept changes to past results".
   Nothing here talks to the network; it only reads the page and writes .gate/. */
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { spawnSync } = require("child_process");
const TAG = '<script id="tipoff-data" type="application/json">';

function split(page) {   // [before data, data, after data]
  const i0 = page.indexOf(TAG), i1 = page.indexOf("</script>", i0);
  if (i0 < 0 || i1 < 0) return null;
  return [page.slice(0, i0 + TAG.length), page.slice(i0 + TAG.length, i1), page.slice(i1)];
}
const appOf = page => [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).sort((a, b) => b.length - a.length)[0] || "";

/* ---------- child: run one version of the code on the data and write its fingerprint ---------- */
if (process.argv[2] === "--fp") {
  const [, , , codePath, dataPath, outPath] = process.argv;
  const app = fs.readFileSync(codePath, "utf8"), raw = fs.readFileSync(dataPath, "utf8");
  const out = { boot: null, keys: {}, views: {} };
  const els = {};
  const el = () => new Proxy({ hidden: false, textContent: "", innerHTML: "", value: "", dataset: {}, style: {}, files: [], children: [], querySelectorAll: () => [], querySelector: () => null, getElementsByTagName: () => [], getElementsByClassName: () => [], closest: () => null, getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false } }, { get: (t, k) => (k in t ? t[k] : () => null), set: (t, k, v) => { t[k] = v; return true; } });
  let api = null;
  global.window = { __TL_HOOK: a => { api = a; }, scrollTo() {}, scrollY: 0, innerWidth: 1400, innerHeight: 900, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
  global.document = { getElementById: id => els[id] || (els[id] = el()), addEventListener() {}, querySelectorAll: () => [], querySelector: () => null,
    createElement: () => el(), body: el(), documentElement: el(), activeElement: null, hidden: true };
  els["tipoff-data"] = { textContent: raw };
  global.location = { protocol: "node:", hostname: "", hash: "", pathname: "", search: "" };
  global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  global.sessionStorage = global.localStorage;
  global.history = { replaceState() {}, pushState() {} };
  global.navigator = { clipboard: { writeText: () => Promise.resolve() }, userAgent: "node" };
  global.fetch = () => new Promise(() => {});
  global.setInterval = () => 0; global.setTimeout = () => 0; global.requestAnimationFrame = () => 0;
  try { (0, eval)(app); } catch (e) { out.boot = "the page script failed to start: " + e.message; }
  if (!out.boot && (!api || !api.data())) out.boot = "the page did not start (no data)";
  const write = () => fs.writeFileSync(outPath, JSON.stringify(out));
  if (out.boot) { write(); process.exit(0); }

  const D = api.data(), S = api.S, today = api.todayET();
  const rd = v => Math.round(v * 1e6) / 1e6;
  const prim = (v, depth) => {   // numbers, text and small structures only; references to games, rows and the like are skipped
    if (v == null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") return isFinite(v) ? rd(v) : String(v);
    if (typeof v === "function") return undefined;
    if (depth >= 3) return undefined;
    if (Array.isArray(v)) return v.length > 400 ? "[" + v.length + "]" : v.map(x => prim(x, depth + 1));
    if (typeof v === "object") { const o = {}; Object.keys(v).sort().forEach(k => { if (k === "g" || k === "m" || k === "row" || k === "r" || k === "pr" || k.charAt(0) === "_") return; const x = prim(v[k], depth + 1); if (x !== undefined) o[k] = x; }); return o; }
    return undefined;
  };
  const put = (k, v) => { out.keys[k] = crypto.createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16); };
  const tryPut = (k, f) => { try { const v = f(); if (v !== undefined) put(k, v); } catch (e) { out.keys[k] = "error: " + e.message; } };
  S.book = ""; S.bookOff = 0; S.lockOff = 0;
  const sy = +today.slice(0, 4) - (+today.slice(5, 7) >= 9 ? 0 : 1);

  /* first basket side: per night where possible, so a change can be pinned to the nights it touched */
  if (api.trackGames) { const by = {}; api.trackGames(sy).forEach(x => { const d = x.g.d; if (d >= today) return; (by[d] = by[d] || []).push([x.g.id, prim(x, 0)]); }); Object.keys(by).forEach(d => put("Tracker games|" + d, by[d])); }
  if (api.trkFb4) tryPut("4-star first basket|season", () => api.trkFb4(sy).filter(x => x.d < today));
  if (api.confRecord) tryPut("Top 5|season", () => (api.confRecord(sy).nightL || []).filter(x => x.d < today).map(x => prim(x, 0)));
  if (api.ftRecord) tryPut("First team basket|season", () => { const F = api.ftRecord(), o = {}; Object.keys(F.days).filter(d => d < today).sort().forEach(d => { o[d] = F.days[d]; }); return o; });
  if (api.basketTotals) tryPut("Season total (4-star, Top 5, first team)|season", () => { const v = api.basketTotals(); return v && { fb: v.fb, t5: v.t5, ft: v.ft }; });

  /* props: every saved night, every player's lines, chances and results in each stat */
  const nights = Object.keys(D.locks || {}).filter(d => d < today).sort();
  const NM = { t3: "Threes", rb: "Rebounds", as: "Assists", pt: "Points" };
  nights.forEach(d => (api.PSK || ["t3", "rb", "as"]).forEach(sk => tryPut(NM[sk] + "|" + d, () => api.inSK(sk, () => {
    const T = api.t3Day(d, 1);
    return (T.rows || []).map(r => [r.p, r.m && r.m.a, r.best ? r.best.lab : null, (r.cand || []).map(x => [x.lab, rd(x.p), x.hit == null ? null : !!x.hit])]);
  }))));

  /* every tab opens */
  if (api.render) ["picks", "tonight", "threes", "rebounds", "assists", "points", "parlays", "matchup", "trends", "tips", "shots", "leaders", "lineups", "movers", "games", "tracker", "bets", "model"].forEach(t => {
    S.tab = t; try { api.render(); out.views[t] = "ok"; } catch (e) { out.views[t] = e.message; }
  });
  write(); process.exit(0);
}

/* ---------- parent ---------- */
const html = process.argv[2] || "tipoff_ledger.html", GATE = ".gate", goodPath = path.join(GATE, "good.html"), rejPath = path.join(GATE, "rejected.txt");
const accept = /^(true|1|yes)$/i.test(process.env.ACCEPT_HISTORY_CHANGE || "");
const outFile = process.env.GITHUB_OUTPUT, sumFile = process.env.GITHUB_STEP_SUMMARY;
const setOut = (k, v) => { if (outFile) fs.appendFileSync(outFile, k + "=" + v + "\n"); };
const summary = t => { console.log(t); if (sumFile) fs.appendFileSync(sumFile, t + "\n"); };

const page = fs.readFileSync(html, "utf8"), parts = split(page);
if (!parts) { summary("check_page: no data block in " + html + "; nothing checked"); process.exit(0); }
fs.mkdirSync(GATE, { recursive: true });
const shell = p => { const s = split(p); return s[0] + "{}" + s[2]; };
const app = appOf(page), hash = crypto.createHash("sha256").update(app).digest("hex");
const good = fs.existsSync(goodPath) ? fs.readFileSync(goodPath, "utf8") : null;
const keepGood = () => { fs.writeFileSync(goodPath, shell(page)); if (fs.existsSync(rejPath)) fs.unlinkSync(rejPath); };
const fallBack = (why, first = true) => {   // publish the last good code with tonight's data
  const g = split(good);
  fs.writeFileSync(html, g[0] + parts[1] + g[2]);
  fs.writeFileSync(rejPath, hash + "\n");
  if (first) setOut("failed", "1");   // marked failed once, not on every run after
  summary(why);
};

if (!good) { keepGood(); summary("check_page: first run, so this page's code is now the code to check against."); process.exit(0); }
if (appOf(good) === app) { console.log("check_page: page code unchanged"); process.exit(0); }
if (!accept && fs.existsSync(rejPath) && fs.readFileSync(rejPath, "utf8").trim() === hash) {
  fallBack("check_page: the uploaded page was already turned down (see an earlier run for what it changed); the site is still running the last good code. Upload a fixed page, or run the workflow with \"Accept changes to past results\" ticked.", false);
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "gate-"));
fs.writeFileSync(path.join(tmp, "data.json"), parts[1]);
fs.writeFileSync(path.join(tmp, "old.js"), appOf(good));
fs.writeFileSync(path.join(tmp, "new.js"), app);
const run = v => {
  const o = path.join(tmp, v + ".out.json");
  const r = spawnSync(process.execPath, ["--max-old-space-size=4096", __filename, "--fp", path.join(tmp, v + ".js"), path.join(tmp, "data.json"), o], { stdio: "inherit", timeout: 15 * 60e3 });
  if (r.status !== 0 || !fs.existsSync(o)) return { boot: "the check could not run this version (" + (r.error ? r.error.message : "exit " + r.status) + ")", keys: {}, views: {} };
  return JSON.parse(fs.readFileSync(o, "utf8"));
};
const t0 = Date.now(), A = run("old"), B = run("new");
const problems = [];
if (B.boot) problems.push("The new page does not start: " + B.boot);
else {
  Object.keys(A.keys).forEach(k => {
    if (!(k in B.keys)) return;   // the new code dropped a record; the tabs check below catches breakage
    if (A.keys[k] !== B.keys[k]) { const [what, when] = k.split("|"); problems.push(what + (when === "season" ? " (season)" : ", " + when) + ": " + (String(B.keys[k]).startsWith("error") ? B.keys[k] : "past results changed")); }
  });
  Object.keys(B.views).forEach(t => { if (B.views[t] !== "ok" && A.views[t] === "ok") problems.push("The " + t + " tab breaks: " + B.views[t]); });
}
const secs = Math.round((Date.now() - t0) / 1000), checked = Object.keys(B.keys).length;
if (!problems.length) {
  keepGood();
  summary("check_page: new page code passed (" + checked + " past records compared, every tab opened, " + secs + "s). It is now the code to check against.");
} else if (accept && !B.boot) {
  keepGood();
  summary("check_page: new page code changes past results, accepted by hand (" + secs + "s):\n- " + problems.slice(0, 40).join("\n- "));
} else {
  fallBack("check_page: the uploaded page was NOT published (" + secs + "s). The site keeps running the last good code with fresh data.\n\nWhat the new code changes:\n- " +
    problems.slice(0, 40).join("\n- ") + (problems.length > 40 ? "\n- … and " + (problems.length - 40) + " more" : "") +
    (B.boot || problems.every(x => /^The .* tab breaks/.test(x)) ? "\n\nThis needs a fixed page." : "\n\nIf these changes are meant: Actions > Refresh > Run workflow, tick \"Accept changes to past results\"."));
}
