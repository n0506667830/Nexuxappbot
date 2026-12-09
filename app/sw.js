/* serves /_blob/<id> (photos, documents) from the private Supabase bucket, with the visitor's sign-in token */
let A = null;
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("message", (e) => { if (e.data && e.data.cfg) A = e.data; });
function idbGet(k) {
  return new Promise((res) => { const o = indexedDB.open("nexsus", 1); o.onupgradeneeded = () => o.result.createObjectStore("kv");
    o.onsuccess = () => { try { const r = o.result.transaction("kv").objectStore("kv").get(k); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); } catch (e) { res(null); } }; o.onerror = () => res(null); });
}
async function blob(id, req) {
  if (!A) A = await idbGet("auth");
  if (!A) return new Response("not ready", { status: 503 });
  const h = { apikey: A.cfg.anonKey }; if (A.tok) h.Authorization = "Bearer " + A.tok;
  if (req.headers.get("range")) h.Range = req.headers.get("range");
  let r = await fetch(`${A.cfg.url}/storage/v1/object/authenticated/assets/${encodeURIComponent(id)}`, { headers: h });
  if (r.status === 400 || r.status === 401 || r.status === 403) { const B = await idbGet("auth"); if (B && B.tok !== A.tok) { A = B; if (A.tok) h.Authorization = "Bearer " + A.tok; else delete h.Authorization; r = await fetch(`${A.cfg.url}/storage/v1/object/authenticated/assets/${encodeURIComponent(id)}`, { headers: h }); } }
  const hd = new Headers({ "content-type": r.headers.get("content-type") || "application/octet-stream", "cache-control": "private, max-age=3600" });
  for (const k of ["content-length", "content-range", "accept-ranges"]) if (r.headers.get(k)) hd.set(k, r.headers.get(k));
  return new Response(r.body, { status: r.status, headers: hd });
}
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (u.origin === location.origin && u.pathname.startsWith("/_blob/")) e.respondWith(blob(decodeURIComponent(u.pathname.slice(7)), e.request));
});
