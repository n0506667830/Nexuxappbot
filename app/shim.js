/* NEXSUS Business World outside Claude: gives the app the same window.claude.use("db"|"user"|"assets"|"downloads")
   it has inside the Claude artifact, backed by Supabase (docs table + storage bucket "assets").
   Load order: config.js, vendor/supabase.js, shim.js, then the app. */
(function () {
  "use strict";
  const CFG = window.NEXSUS_CFG || {};
  window.NEXSUS_APP_URL = location.origin + "/";
  const sb = window.supabase.createClient(CFG.url, CFG.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  window.__sb = sb;
  let session = null, member = null;
  const HASH0 = location.hash;
  const RANK = { none: -1, view: 0, interact: 1, admin: 2, owner: 3 };
  const lvl = () => (member ? member.level : "view");
  const rank = () => RANK[lvl()] ?? -1;

  /* ---------- small helpers ---------- */
  const rid = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join(""); };
  const hex = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join(""); };
  const colOf = (p) => p.split("/").slice(0, -1).join("/");
  const idOf = (p) => p.split("/").pop();
  const clean = (d) => JSON.parse(JSON.stringify(d ?? {}));
  const err = (e) => { const m = String((e && (e.message || e.code)) || "error"); const x = new Error(m); x.code = /row-level|permission|42501|violates/i.test(m + (e && e.code)) ? "not_granted" : (e && e.code) || "error"; return x; };
  const within = (pr, ms) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
  const isDel = (v) => v && typeof v === "object" && v.__delete__ === true && Object.keys(v).length === 1;

  /* ---------- live collections (cache + realtime) ---------- */
  const cols = new Map(); // col -> {rows: Map(id->data), cbs:Set, ready, ch}
  const snap = (e) => ({ docs: [...e.rows].map(([id, d]) => ({ id, data: () => d, exists: true })), size: e.rows.size, empty: !e.rows.size });
  function fire(e) { clearTimeout(e.t); e.t = setTimeout(() => { const s = snap(e); for (const f of e.cbs) { try { f(s); } catch (x) { console.error(x); } } }, 20); }
  async function fetchCol(col) { // retries: a load that fails once (token refresh, flaky network) must not leave a tab empty
    for (let i = 0; ; i++) {
      try { return await fetchColOnce(col); }
      catch (x) { if (i >= 2) throw x; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); try { await sb.auth.getSession(); } catch (y) {} }
    }
  }
  async function fetchColOnce(col) {
    const out = []; let from = 0;
    for (;;) {
      const { data, error } = await sb.from("docs").select("id,data").eq("col", col).order("path").range(from, from + 999);
      if (error) throw err(error);
      out.push(...data); if (data.length < 1000) break; from += 1000;
    }
    return out;
  }
  function entry(col) {
    let e = cols.get(col);
    if (e) return e;
    e = { rows: new Map(), cbs: new Set(), ready: null, ch: null };
    cols.set(col, e);
    e.ready = (async () => {
      const rows = await fetchCol(col);
      e.rows = new Map(rows.map((r) => [r.id, r.data]));
      e.ch = sb.channel("c:" + col + ":" + rid(6))
        .on("postgres_changes", { event: "*", schema: "public", table: "docs", filter: "col=eq." + col }, (pl) => {
          if (pl.eventType === "DELETE") { const id = (pl.old && pl.old.id) || idOf((pl.old && pl.old.path) || ""); if (id) e.rows.delete(id); }
          else if (pl.new) e.rows.set(pl.new.id, pl.new.data);
          fire(e);
        })
        .subscribe((st) => { if (st === "SUBSCRIBED" && e.live) refetch(col); e.live = true; });
    })();
    return e;
  }
  async function refetch(col) { const e = cols.get(col); if (!e) return; try { const rows = await fetchCol(col); e.rows = new Map(rows.map((r) => [r.id, r.data])); fire(e); } catch (x) {} }
  /* reload every open collection when the tab comes back (sleep, background, lost connection), so news/deals never stay stale */
  let hiddenAt = 0;
  const refetchAll = () => { for (const col of cols.keys()) refetch(col); };
  document.addEventListener("visibilitychange", () => { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 60000) refetchAll(); });
  window.addEventListener("online", refetchAll);
  function localSet(path, d, merge) {
    const e = cols.get(colOf(path)); if (!e) return;
    const id = idOf(path);
    if (d === null) e.rows.delete(id);
    else if (merge) { const cur = { ...(e.rows.get(id) || {}) }; for (const [k, v] of Object.entries(d)) { if (isDel(v)) delete cur[k]; else cur[k] = v; } e.rows.set(id, cur); }
    else e.rows.set(id, d);
    fire(e);
  }

  /* ---------- db ---------- */
  function docRef(path) {
    return {
      id: idOf(path), path,
      async get() {
        const { data, error } = await sb.from("docs").select("data").eq("path", path).maybeSingle();
        if (error) throw err(error);
        return { id: idOf(path), exists: !!data, data: () => (data ? data.data : undefined) };
      },
      async set(d) {
        const v = clean(d);
        const { error } = await sb.from("docs").upsert({ path, col: colOf(path), id: idOf(path), data: v, updated_at: new Date().toISOString(), updated_by: member ? member.app_uid : null }, { onConflict: "path" });
        if (error) throw err(error);
        localSet(path, v, false);
      },
      async update(d) {
        const v = clean(d);
        const { error } = await sb.rpc("doc_merge", { p: path, patch: v });
        if (error) throw err(error);
        localSet(path, v, true);
      },
      async delete() {
        const { error } = await sb.from("docs").delete().eq("path", path);
        if (error) throw err(error);
        localSet(path, null);
      },
      onSnapshot(cb, onErr) { // single document
        const e = entry(colOf(path)), id = idOf(path);
        const f = (s) => { const d = e.rows.get(id); cb({ id, exists: d !== undefined, data: () => d }); };
        e.cbs.add(f); e.ready.then(() => f(snap(e)), (x) => onErr && onErr(err(x)));
        return () => e.cbs.delete(f);
      },
    };
  }
  function colRef(col) {
    return {
      path: col,
      doc: (id) => docRef(col + "/" + (id || rid(20))),
      async add(d) { const r = docRef(col + "/" + rid(20)); await r.set(d); return { id: r.id }; },
      async get() { const rows = await fetchCol(col); return { docs: rows.map((r) => ({ id: r.id, data: () => r.data, exists: true })), size: rows.length, empty: !rows.length }; },
      onSnapshot(cb, onErr) {
        let off = false, e = null, tries = 0;
        const sub = () => {
          if (off) return;
          e = entry(col);
          e.cbs.add(cb);
          e.ready.then(() => cb(snap(e)), (x) => { e.cbs.delete(cb); if (cols.get(col) === e) cols.delete(col); if (!tries) onErr && onErr(err(x)); tries++; setTimeout(sub, Math.min(60000, 5000 * tries)); });
        };
        sub();
        return () => { off = true; if (e) e.cbs.delete(cb); };
      },
    };
  }
  const dbApi = { collection: colRef, doc: docRef };

  /* ---------- user ---------- */
  const userApi = {
    id: async () => (member ? member.app_uid : null),
    isOwner: async () => lvl() === "owner",
    canEdit: async () => rank() >= 2,
    can: async (what) => (what === "data.write" ? rank() >= 1 : rank() >= 0),
    async profiles(ids) {
      const { data } = await sb.rpc("member_names", { ids: [...new Set(ids)].filter(Boolean) });
      const o = {}; for (const r of data || []) o[r.app_uid] = { name: r.name }; return o;
    },
    email: () => (session && session.user.email) || "",
  };

  /* ---------- assets: storage bucket, served at /_blob/<id> by sw.js ---------- */
  const assetsApi = {
    async upload(file) {
      if (rank() < 1) { const x = new Error("not granted"); x.code = "not_granted"; throw x; }
      const id = hex(16);
      const { error } = await sb.storage.from("assets").upload(id, file, { contentType: file.type || "application/octet-stream", upsert: false, cacheControl: "31536000" });
      if (error) throw err(error);
      return { id, url: "/_blob/" + id, name: file.name || "", type: file.type || "", size: file.size || 0 };
    },
  };
  const dlApi = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const u = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = u; a.download = filename || "file"; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 30000);
      return { ok: true };
    },
  };

  /* ---------- Google Drive: the server function drive-docs reads the deal's folder; no key here ---------- */
  const driveApi = {
    async call(body) { const { data, error } = await sb.functions.invoke("drive-docs", { body }); return error ? { ok: false, code: "off" } : data; },
  };

  /* ---------- service worker: adds the sign-in token to /_blob/ requests ---------- */
  function idbPut(k, v) { return new Promise((res) => { const o = indexedDB.open("nexsus", 1); o.onupgradeneeded = () => o.result.createObjectStore("kv"); o.onsuccess = () => { const t = o.result.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = () => res(); t.onerror = () => res(); }; o.onerror = () => res(); }); }
  async function pushToken() {
    const msg = { cfg: { url: CFG.url, anonKey: CFG.anonKey }, tok: (session && session.access_token) || "" };
    try { await idbPut("auth", msg); } catch (e) {}
    try { const r = await within(navigator.serviceWorker.getRegistration("/"), 1500); const w = navigator.serviceWorker.controller || (r && (r.active || r.waiting || r.installing)); if (w) w.postMessage(msg); } catch (e) {}
  }
  async function swReady() {
    if (!navigator.serviceWorker) return;
    try {
      await within(navigator.serviceWorker.register("/sw.js", { scope: "/" }), 4000);
      await pushToken();
      if (!navigator.serviceWorker.controller) await new Promise((res) => { navigator.serviceWorker.addEventListener("controllerchange", res, { once: true }); setTimeout(res, 3000); });
      await pushToken();
    } catch (e) { console.warn("sw", e); }
  }

  /* ---------- sign-in UI ---------- */
  const css = `#nx-auth{position:fixed;inset:0;z-index:200;background:#1E2724;color:#F2EEE6;display:flex;align-items:center;justify-content:center;padding:16px;font:16px/1.5 Mik,Arial,sans-serif;direction:rtl}
#nx-auth .bx{width:100%;max-width:380px;background:#232E2A;border:1px solid rgba(216,208,194,.28);border-radius:6px;padding:22px;display:grid;gap:10px}
#nx-auth h1{margin:0;font-size:26px;font-weight:700}#nx-auth p{margin:0;color:#D8D0C2;font-size:14px}
#nx-auth input{font:16px Mik,Arial;color:#F2EEE6;background:#1E2724;border:1.5px solid rgba(216,208,194,.28);border-radius:6px;padding:10px 12px;width:100%;box-sizing:border-box;direction:ltr;text-align:right}
#nx-auth button{font:700 15px Mik,Arial;border-radius:6px;padding:11px 16px;cursor:pointer;border:1px solid #F2EEE6;background:#F2EEE6;color:#1E2724}
#nx-auth button.gh{background:transparent;color:#F2EEE6;border-color:rgba(242,238,230,.55)}#nx-auth .er{color:#E0A27C;font-size:14px;min-height:1em}
#nx-bar{position:fixed;bottom:calc(10px + env(safe-area-inset-bottom,0px));inset-inline-start:10px;z-index:150;display:flex;gap:6px;direction:rtl;font:600 13px Mik,Arial}
#nx-bar button{font:inherit;border-radius:4px;padding:6px 12px;border:1px solid rgba(242,238,230,.55);background:#1E2724;color:#F2EEE6;cursor:pointer}
#nx-adm{position:fixed;inset:0;z-index:190;background:rgba(2,16,12,.97);color:#F2EEE6;overflow:auto;padding:20px 16px;font:15px/1.5 Mik,Arial,sans-serif;direction:rtl}
#nx-adm .in{max-width:900px;margin:0 auto;display:grid;gap:14px}#nx-adm table{width:100%;border-collapse:collapse;font-size:14px}#nx-adm td,#nx-adm th{padding:6px;border-bottom:1px solid rgba(216,208,194,.28);text-align:start}
#nx-adm select,#nx-adm input{font:15px Mik,Arial;color:#F2EEE6;background:#1E2724;border:1.5px solid rgba(216,208,194,.28);border-radius:6px;padding:6px 8px}
#nx-adm button{font:700 14px Mik,Arial;border-radius:6px;padding:7px 12px;cursor:pointer;border:1px solid #F2EEE6;background:#F2EEE6;color:#1E2724}#nx-adm button.gh{background:transparent;color:#F2EEE6;border-color:rgba(242,238,230,.55)}
#nx-adm .pn{background:#232E2A;border:1px solid rgba(216,208,194,.28);border-radius:6px;padding:14px}#nx-adm .hint{color:#D8D0C2;font-size:13px}
@media(max-width:600px){#nx-bar{inset-inline:8px;justify-content:center;flex-wrap:wrap}#nx-bar button{min-height:40px;padding:6px 14px;font-size:14px}body:has(#nx-bar){padding-bottom:64px}
#nx-adm{padding:14px 10px}#nx-adm select,#nx-adm input:not([type=file]){font-size:16px;min-height:42px;max-width:100%;box-sizing:border-box}#nx-adm input[type=file]{max-width:100%}#nx-adm button{min-height:42px}
#nx-adm thead{display:none}#nx-adm table,#nx-adm tbody,#nx-adm tr,#nx-adm td{display:block}#nx-adm tr{padding:10px 0;border-bottom:1px solid rgba(216,208,194,.28)}#nx-adm td{border:0;padding:3px 0;overflow-wrap:anywhere}#nx-adm td select{width:100%}#nx-adm code{overflow-wrap:anywhere}}`;
  /* v102: one "role" choice = site access level + role in the app (rank, confirmed in profiles/_ranks) */
  const RL = [["none", "חסום", "none"], ["view", "צפייה בחלון הראווה בלבד", "view"], ["broker", "ברוקר", "interact"], ["senior", "ברוקר בכיר", "interact"], ["mentor", "מנטור", "interact"], ["vp", "סמנכ״ל", "admin"]];
  const roleNow = (m) => m.level === "none" || m.level === "view" ? m.level : (window.nxRole ? (window.nxRole.get(m.app_uid) || "") : (m.level === "admin" ? "vp" : "broker"));
  const LV = [["none", "חסום"], ["view", "צפייה בחלון הראווה בלבד"], ["interact", "שימוש (סוכן, ברוקר, מנטור)"], ["admin", "עריכה (סמנכ״ל, הנהלה)"], ["owner", "בעלים"]];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function authBox(mode, msg) {
    let o = document.getElementById("nx-auth");
    if (!o) { o = document.createElement("div"); o.id = "nx-auth"; document.body.append(o); }
    const h = new URLSearchParams(HASH0.replace(/^#/, ""));
    const join = mode === "join", code = h.get("join") || "", em = h.get("e") || "";
    if (mode === "forgot" || mode === "reset") return pwBox(o, mode, msg);
    o.innerHTML = `<form class="bx" onsubmit="return false"><div style="text-align:center;direction:ltr;line-height:1"><b style="font:400 34px Fog,Georgia,serif;letter-spacing:.06em">NEXSUS</b></div>
      <h1>${join ? "הצטרפות לחדר העסקאות" : "כניסה לחדר העסקאות"}</h1>
      <p>${join ? "קיבלת הזמנה מ־NEXSUS. בוחרים סיסמה ונכנסים." : "כניסה לסוכנים ולהנהלה. מי שקיבל קישור לעסקה בודדת לא צריך להיכנס."}</p>
      ${join ? `<input id="nx-name" placeholder="שם מלא" autocomplete="name">` : ""}
      <input id="nx-email" type="email" placeholder="מייל" autocomplete="email" value="${esc(em)}">
      <input id="nx-pass" type="password" placeholder="${join ? "סיסמה חדשה (8 תווים לפחות)" : "סיסמה"}" autocomplete="${join ? "new-password" : "current-password"}">
      ${join ? `<input id="nx-code" placeholder="קוד הזמנה" value="${esc(code)}">` : ""}
      <div class="er" id="nx-er">${esc(msg || "")}</div>
      <button id="nx-go" type="submit">${join ? "הצטרפות" : "כניסה"}</button>
      ${join ? `<button class="gh" type="button" id="nx-sw">כבר יש לי חשבון</button>` : `<button class="gh" type="button" id="nx-fg">שכחתי סיסמה</button><button class="gh" type="button" id="nx-cancel">חזרה לחלון הראווה</button>`}</form>`;
    const $ = (i) => document.getElementById(i);
    $("nx-go").onclick = async () => {
      const email = $("nx-email").value.trim(), pass = $("nx-pass").value;
      if (!email || pass.length < (join ? 8 : 1)) { $("nx-er").textContent = join ? "חסרים מייל או סיסמה של 8 תווים לפחות." : "חסרים מייל או סיסמה."; return; }
      $("nx-go").disabled = true; $("nx-er").textContent = "";
      const r = join
        ? await sb.auth.signUp({ email, password: pass, options: { data: { invite: $("nx-code").value.trim(), name: $("nx-name").value.trim() } } })
        : await sb.auth.signInWithPassword({ email, password: pass });
      if (r.error) { $("nx-go").disabled = false; $("nx-er").textContent = /Invalid login/i.test(r.error.message) ? "המייל או הסיסמה לא נכונים." : /registered/i.test(r.error.message) ? "המייל כבר רשום. נכנסים עם הסיסמה." : r.error.message; return; }
      if (join && !r.data.session) { $("nx-er").textContent = "החשבון נוצר. צריך לאשר את המייל ואז להיכנס."; $("nx-go").disabled = false; return; }
      history.replaceState(null, "", location.pathname); location.reload();
    };
    if ($("nx-sw")) $("nx-sw").onclick = () => authBox("login");
    if ($("nx-fg")) $("nx-fg").onclick = () => { const e = $("nx-email").value.trim(); authBox("forgot"); if (e) $("nx-email").value = e; };
    if ($("nx-cancel")) $("nx-cancel").onclick = () => o.remove();
  }
  /* v117: forgot password. "forgot" sends a reset mail (Supabase Auth); the link comes back with #...type=recovery and opens "reset" */
  function pwBox(o, mode, msg) {
    const fg = mode === "forgot";
    o.innerHTML = `<form class="bx" onsubmit="return false"><div style="text-align:center;direction:ltr;line-height:1"><b style="font:400 34px Fog,Georgia,serif;letter-spacing:.06em">NEXSUS</b></div>
      <h1>${fg ? "איפוס סיסמה" : "בחירת סיסמה חדשה"}</h1>
      <p>${fg ? "כותבים את המייל שאיתו נכנסים. נשלח אליו קישור לבחירת סיסמה חדשה." : "בוחרים סיסמה חדשה (8 תווים לפחות) ונכנסים."}</p>
      ${fg ? `<input id="nx-email" type="email" placeholder="מייל" autocomplete="email">`
           : `<input id="nx-pass" type="password" placeholder="סיסמה חדשה" autocomplete="new-password"><input id="nx-pass2" type="password" placeholder="שוב את הסיסמה החדשה" autocomplete="new-password">`}
      <div class="er" id="nx-er">${esc(msg || "")}</div>
      <button id="nx-go" type="submit">${fg ? "שליחת קישור לאיפוס" : "שמירת הסיסמה"}</button>
      <button class="gh" type="button" id="nx-back">${!fg && session ? "ביטול" : "חזרה לכניסה"}</button></form>`;
    const $ = (i) => document.getElementById(i);
    $("nx-back").onclick = () => { history.replaceState(null, "", location.pathname); if (!fg && session) o.remove(); else authBox("login"); };
    $("nx-go").onclick = async () => {
      const go = $("nx-go"), er = $("nx-er");
      if (fg) {
        const email = $("nx-email").value.trim();
        if (!/^\S+@\S+\.\S+$/.test(email)) { er.textContent = "חסר מייל תקין."; return; }
        go.disabled = true; er.textContent = "";
        const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + "/" });
        go.disabled = false;
        if (error) { er.textContent = /rate|seconds|limit/i.test(error.message) ? "נשלחו יותר מדי בקשות. מחכים כמה דקות ומנסים שוב." : error.message; return; }
        er.style.color = "#D8D0C2";
        er.textContent = "אם המייל רשום אצלנו, נשלח אליו עכשיו קישור לאיפוס. בודקים גם בתיקיית הספאם. לא הגיע תוך כמה דקות? פונים לנדב.";
        return;
      }
      const a = $("nx-pass").value, b = $("nx-pass2").value;
      if (a.length < 8) { er.textContent = "הסיסמה צריכה 8 תווים לפחות."; return; }
      if (a !== b) { er.textContent = "שתי הסיסמאות לא זהות."; return; }
      go.disabled = true; er.textContent = "";
      const { error } = await sb.auth.updateUser({ password: a });
      if (error) { go.disabled = false; er.textContent = /session|expired|jwt/i.test(error.message) ? "הקישור כבר לא בתוקף. מבקשים קישור חדש בכפתור \"שכחתי סיסמה\"." : /different|same/i.test(error.message) ? "זו הסיסמה הישנה. בוחרים סיסמה אחרת." : error.message; return; }
      er.style.color = "#D8D0C2"; er.textContent = "הסיסמה עודכנה. נכנסים...";
      setTimeout(() => { history.replaceState(null, "", location.pathname); location.reload(); }, 900);
    };
  }
  function bar() {
    let b = document.getElementById("nx-bar");
    if (!b) { b = document.createElement("div"); b.id = "nx-bar"; document.body.append(b); }
    b.innerHTML = session
      ? `${lvl() === "owner" ? `<button type="button" id="nx-b-adm">👥 משתמשים</button>` : ""}<button type="button" id="nx-b-pw">🔑 החלפת סיסמה</button><button type="button" id="nx-b-out" title="${esc(session.user.email)}">יציאה</button>`
      : `<button type="button" id="nx-b-in">כניסה לסוכנים</button>`;
    const g = (i) => document.getElementById(i);
    if (g("nx-b-in")) g("nx-b-in").onclick = () => authBox("login");
    if (g("nx-b-out")) g("nx-b-out").onclick = async () => { await sb.auth.signOut(); location.reload(); };
    if (g("nx-b-adm")) g("nx-b-adm").onclick = adminPanel;
    if (g("nx-b-pw")) g("nx-b-pw").onclick = () => authBox("reset");
  }

  /* ---------- owner: members, invites, data import ---------- */
  async function adminPanel() {
    let o = document.getElementById("nx-adm");
    if (!o) { o = document.createElement("div"); o.id = "nx-adm"; document.body.append(o); }
    const [{ data: ms, error: e1 }, { data: inv }] = await Promise.all([sb.rpc("list_members"), sb.rpc("list_invites")]);
    if (e1) { o.innerHTML = `<div class="in"><p>${esc(e1.message)}</p><button class="gh" id="nx-x">סגירה</button></div>`; document.getElementById("nx-x").onclick = () => o.remove(); return; }
    const site = location.origin + "/";
    o.innerHTML = `<div class="in"><div style="display:flex;justify-content:space-between;align-items:center"><h2 style="margin:0">משתמשים והרשאות</h2><button class="gh" id="nx-x" type="button">סגירה</button></div>
      <div class="pn"><b>הזמנת סוכן</b><p class="hint" style="margin:4px 0 8px">יוצרים הזמנה, ושולחים לסוכן את הקישור בווטסאפ. הקוד עובד פעם אחת ורק עם המייל הזה.</p>
        <div style="display:flex;flex-wrap:wrap;gap:6px"><input id="nx-i-em" type="email" placeholder="מייל הסוכן" style="direction:ltr;flex:1;min-width:200px"><select id="nx-i-lv">${RL.filter((r) => r[0] !== "none").map((r) => `<option value="${r[2]}">${r[1]}</option>`).join("")}</select><button id="nx-i-go" type="button">יצירת הזמנה</button></div><div id="nx-i-out" style="margin-top:8px"></div></div>
      <div class="pn"><table><thead><tr><th>מייל</th><th>שם</th><th>תפקיד</th></tr></thead><tbody>${(ms || []).map((m) => `<tr><td style="direction:ltr;text-align:right">${esc(m.email)}</td><td>${esc(m.name)}</td><td>${m.level === "owner" ? "מנכ״ל (בעלים)" : `<select data-u="${esc(m.app_uid)}" data-lv="${esc(m.level)}" data-n="${esc(m.name)}">${roleNow(m) === "" ? `<option value="" selected>— לא הוגדר תפקיד: לבחור —</option>` : ""}${RL.map((r) => `<option value="${r[0]}"${r[0] === roleNow(m) ? " selected" : ""}>${r[1]}</option>`).join("")}</select>`}</td></tr>`).join("")}</tbody></table>
        <p class="hint">התפקיד קובע מה כל אחד יכול לעשות: כל ברוקר מעלה עסקאות ולקוחות ישר לפעילים, מנטור מסמן ״נבדק״ לצוות שלו, סמנכ״ל רואה ועורך הכול. מה בדיוק מותר לכל תפקיד משנים באזור האישי, ב"תפקידים וסמכויות". סוכן חדש מקבל תפקיד כאן אחרי שנכנס בפעם הראשונה.</p></div>
      ${(inv || []).length ? `<div class="pn"><b>הזמנות</b><table><tbody>${inv.map((i) => `<tr><td style="direction:ltr;text-align:right">${esc(i.email)}</td><td>${esc((LV.find((l) => l[0] === i.level) || [, i.level])[1])}</td><td>${i.used_at ? "נוצל" : `<code>${esc(i.code)}</code>`}</td></tr>`).join("")}</tbody></table></div>` : ""}
      <div class="pn"><b>ייבוא נתונים מ־Claude</b><p class="hint" style="margin:4px 0 8px">פעם אחת, במעבר: קובץ הנתונים (nexsus-export.json) ותיקיית הקבצים (assets).</p>
        <div style="display:grid;gap:6px"><label>קובץ הנתונים <input type="file" id="nx-imp-j" accept=".json"></label><label>הקבצים (בוחרים את כולם) <input type="file" id="nx-imp-a" multiple></label><button id="nx-imp-go" type="button">ייבוא</button><div id="nx-imp-out" class="hint"></div></div></div></div>`;
    const g = (i) => document.getElementById(i);
    g("nx-x").onclick = () => o.remove();
    o.querySelectorAll("select[data-u]").forEach((s) => (s.onchange = async () => {
      const r = RL.find((x) => x[0] === s.value); if (!r) return; s.disabled = true;
      try {
        if (r[2] !== s.dataset.lv) { const { error } = await sb.rpc("set_member", { target: s.dataset.u, new_level: r[2] }); if (error) { alertish(error.message); return; } s.dataset.lv = r[2]; }
        if (r[2] === "interact" || r[2] === "admin") { if (window.nxRole) await window.nxRole.set(s.dataset.u, r[0], s.dataset.n || ""); else alertish("פותחים את האפליקציה פעם אחת ומנסים שוב"); }
        alertish("התפקיד עודכן: " + r[1]);
      } catch (e) { alertish(String((e && e.message) || e)); } finally { s.disabled = false; }
    }));
    g("nx-i-go").onclick = async () => {
      const em = g("nx-i-em").value.trim(); if (!em) return;
      const { data: c, error } = await sb.rpc("create_invite", { inv_email: em, inv_level: g("nx-i-lv").value });
      if (error) { g("nx-i-out").textContent = error.message; return; }
      const link = `${site}#join=${encodeURIComponent(c)}&e=${encodeURIComponent(em)}`;
      const text = `הוזמנת לחדר העסקאות של NEXSUS. נכנסים כאן, בוחרים סיסמה ומתחילים:\n${link}\nקוד ההזמנה: ${c}`;
      g("nx-i-out").innerHTML = `<div style="white-space:pre-wrap;direction:rtl">${esc(text)}</div><div style="display:flex;gap:6px;margin-top:6px"><a href="https://wa.me/?text=${encodeURIComponent(text)}" target="_blank" rel="noopener"><button type="button">שליחה בווטסאפ</button></a><button class="gh" type="button" id="nx-i-cp">העתקה</button></div>`;
      g("nx-i-cp").onclick = () => navigator.clipboard && navigator.clipboard.writeText(text);
    };
    g("nx-imp-go").onclick = () => importData(g("nx-imp-j").files[0], [...g("nx-imp-a").files], g("nx-imp-out"));
  }
  function alertish(t) { const d = document.createElement("div"); d.textContent = t; d.style.cssText = "position:fixed;bottom:60px;left:50%;transform:translateX(-50%);background:#E0A27C;color:#1E2724;padding:8px 14px;border-radius:6px;z-index:300;font:700 14px Mik"; document.body.append(d); setTimeout(() => d.remove(), 4000); }
  async function importData(jf, files, out) {
    let n = 0, a = 0, fail = 0;
    if (jf) {
      const j = JSON.parse(await jf.text()), docs = j.docs || [];
      for (let i = 0; i < docs.length; i += 200) {
        const rows = docs.slice(i, i + 200).map((d) => ({ path: d.path, col: colOf(d.path), id: idOf(d.path), data: d.data, updated_by: member.app_uid }));
        const { error } = await sb.from("docs").upsert(rows, { onConflict: "path" });
        if (error) { out.textContent = "שגיאה בנתונים: " + error.message; return; }
        n += rows.length; out.textContent = `נתונים: ${n}/${docs.length}`;
      }
    }
    for (const f of files) {
      const id = f.name.replace(/\.[^.]*$/, "");
      if (!/^[0-9a-f]{32}$/.test(id)) continue;
      const { error } = await sb.storage.from("assets").upload(id, f, { contentType: f.type || "application/octet-stream", upsert: true });
      if (error) fail++; else a++;
      out.textContent = `נתונים: ${n} · קבצים: ${a}${fail ? ` · נכשלו ${fail}` : ""}`;
    }
    out.textContent = `הייבוא הסתיים. נתונים: ${n} · קבצים: ${a}${fail ? ` · נכשלו ${fail}` : ""}. מרעננים את הדף כדי לראות.`;
  }

  /* ---------- start ---------- */
  const ready = (async () => {
    const st = document.createElement("style"); st.textContent = css; document.head.append(st);
    const { data } = await sb.auth.getSession();
    session = data.session;
    if (session) {
      const r = await sb.from("members").select("*").eq("uid", session.user.id).maybeSingle();
      member = r.data || null;
    }
    sb.auth.onAuthStateChange((ev, s) => { session = s; if (ev === "TOKEN_REFRESHED" || ev === "SIGNED_IN") pushToken(); if (ev === "SIGNED_OUT") { member = null; } if (ev === "PASSWORD_RECOVERY" && document.body && !document.getElementById("nx-pass2")) authBox("reset"); });
    await swReady();
    const onBody = () => {
      bar();
      if (/(^|[#&])type=recovery/.test(HASH0) && session) authBox("reset");
      else if (/(^|[#&])error_code=/.test(HASH0) && /recovery|otp_expired|access_denied/.test(HASH0)) authBox("forgot", "הקישור לאיפוס פג תוקף או כבר נוצל. מבקשים קישור חדש.");
      else if (/(^|[#&])join=/.test(HASH0) && !session) authBox("join");
      else if (session && member && member.level === "view") { const d = document.createElement("div"); d.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:160;background:#D8D0C2;color:#1E2724;font:700 14px Mik,Arial;padding:8px 14px;text-align:center;direction:rtl"; d.textContent = "החשבון שלך עוד לא קיבל הרשאה לחדר העסקאות. בקשו מנדב לאשר אותו."; document.body.append(d); }
      else if (session && member && member.level === "none") { document.body.innerHTML = '<div style="padding:40px;text-align:center;font:18px Mik;direction:rtl;color:#F2EEE6;background:#1E2724;min-height:100vh">הגישה שלך לחדר העסקאות הופסקה. לפרטים פנו למנכ״ל.</div>'; }
    };
    if (document.body) onBody(); else document.addEventListener("DOMContentLoaded", onBody);
  })();

  window.claude = {
    use: async (n) => { await ready; return n === "db" ? dbApi : n === "user" ? userApi : n === "assets" ? assetsApi : n === "downloads" ? dlApi : n === "drive" ? driveApi : null; },
  };
})();
