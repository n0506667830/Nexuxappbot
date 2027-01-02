// Sends what waits in the deals (photos, documents, videos, details) to each deal's Google Drive folder. Called by the database only, see ../../drive-sync.sql.
// Deploy without JWT check: the caller proves itself with a key from the vault.
// deno-lint-ignore-file no-explicit-any
const out = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const MAX = 20 * 1024 * 1024, TIME = 90_000;
const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "text/plain": "txt",
  "application/msword": "doc", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx" };
function b64(u: Uint8Array) { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); }
export function fileName(name: string, mime: string) {
  const e = EXT[mime] || "", n = name.replace(/[\/\\\n\r\t]+/g, " ").replace(/[\s-]+$/, "").trim();
  return !e || n.toLowerCase().endsWith("." + e) || (e === "jpg" && /\.jpeg$/i.test(n)) ? n.slice(-120) : n.slice(0, 110) + "." + e;
}
export async function handle(req: Request, env: (k: string) => string | undefined, fetcher: typeof fetch = fetch): Promise<Response> {
  const sb = env("SUPABASE_URL"), svc = env("SUPABASE_SERVICE_ROLE_KEY") || "", H = { apikey: svc, authorization: "Bearer " + svc };
  const rpc = async (f: string, a: unknown) => { const r = await fetcher(`${sb}/rest/v1/rpc/${f}`, { method: "POST", headers: { ...H, "content-type": "application/json" }, body: JSON.stringify(a) }); if (!r.ok) throw new Error(f + " " + r.status); const t = await r.text(); return t ? JSON.parse(t) : null; };
  const k = req.headers.get("x-sync-key") || "";
  if (req.method !== "POST" || !k || (await rpc("drive_sync_ok", { k })) !== true) return out({ ok: false, code: "auth" }, 401);
  const { url, key } = (await rpc("drive_cfg", {})) || {} as any;
  if (!key || !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url || "")) return out({ ok: false, code: "off" });
  const t0 = Date.now(); let sent = 0, failed = 0;
  while (Date.now() - t0 < TIME) {
    const w = (await rpc("drive_take", { lim: 1 }))?.[0]; if (!w) break; // one at a time: what is not reached stays unclaimed
    let ok = false, info = "error";
    try {
      let bytes: Uint8Array, mime = "text/plain";
      if (w.body !== null) bytes = new TextEncoder().encode("\ufeff" + w.body);
      else {
        const a = await fetcher(`${sb}/storage/v1/object/assets/${w.asset}`, { headers: H });
        if (!a.ok) { await a.body?.cancel(); throw new Error(a.status === 404 || a.status === 400 ? "no_asset" : "storage " + a.status); }
        if (+(a.headers.get("content-length") || 0) > MAX) { await a.body?.cancel(); throw new Error("too_big"); }
        mime = (a.headers.get("content-type") || "application/octet-stream").split(";")[0].trim(); bytes = new Uint8Array(await a.arrayBuffer());
        if (bytes.length > MAX) throw new Error("too_big");
      }
      const r = await fetcher(url, { method: "POST", redirect: "follow", body: JSON.stringify({ key, op: "put", root: "deals", folder: w.folder, name: fileName(w.name, mime), mime, b64: b64(bytes) }) });
      const j = await r.json(); ok = !!j.ok; info = ok ? String(j.id || "") : String(j.code || "drive");
    } catch (e) { info = String((e as Error)?.message || e).slice(0, 200); }
    await rpc("drive_mark", { p_deal: w.deal, p_asset: w.asset, p_ok: ok, p_info: info });
    if (ok) sent++; else { failed++; if (info === "auth") break; } // a wrong key fails for every file: stop
  }
  return out({ ok: true, sent, failed });
}
const D = (globalThis as any).Deno;
if (D?.serve) D.serve((r: Request) => handle(r, (k) => D.env.get(k)));
