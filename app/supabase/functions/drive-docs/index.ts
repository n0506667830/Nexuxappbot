// Pulls documents from the deal's own Google Drive folder into the deal.
// The browser never sees the Drive key: it is made and kept in the database vault, and only the service role can read it (drive_cfg, ../../drive-key.sql).
// The folder is named by the server from the deal itself ("address, city"), never by the caller.
// deno-lint-ignore-file no-explicit-any
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const out = (b: unknown) => new Response(JSON.stringify(b), { headers: { ...CORS, "Content-Type": "application/json" } });
const no = (code: string) => out({ ok: false, code });
const TYPES = /^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/;

export async function handle(req: Request, env: (k: string) => string | undefined, fetcher: typeof fetch = fetch): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const sb = env("SUPABASE_URL"), anon = env("SUPABASE_ANON_KEY");
  const auth = req.headers.get("authorization") || "";
  if (!auth) return no("auth");
  let b: any; try { b = await req.json(); } catch { return no("bad"); }
  if (!/^[\w-]{1,80}$/.test(String(b?.deal || "")) || !["list", "get"].includes(b.op)) return no("bad");
  const H = { apikey: anon!, authorization: auth, "content-type": "application/json" };
  const path = "deals/" + b.deal;
  const rpc = async (f: string, a: unknown) => { const r = await fetcher(`${sb}/rest/v1/rpc/${f}`, { method: "POST", headers: H, body: JSON.stringify(a) }); return r.ok ? await r.json() : null; };
  // everything below runs with the caller's own rights: a signed-in team member who may edit this deal
  const level = await rpc("my_level", {});
  if (!["interact", "admin", "owner"].includes(level)) return no("auth");
  if ((await rpc("can", { p: path, op: "write" })) !== true) return no("auth");
  const q = await fetcher(`${sb}/rest/v1/docs?select=data&path=eq.${encodeURIComponent(path)}`, { headers: H });
  const d = q.ok ? (await q.json())[0]?.data : null;
  if (!d) return no("auth");
  const folder = [d.address, d.city].map((s: any) => String(s || "").trim()).filter(Boolean).join(", ");
  if (!String(d.address || "").trim() || !String(d.city || "").trim()) return no("no_address");
  const svc = env("SUPABASE_SERVICE_ROLE_KEY") || "";
  const c = await fetcher(`${sb}/rest/v1/rpc/drive_cfg`, { method: "POST", headers: { apikey: svc, authorization: "Bearer " + svc, "content-type": "application/json" }, body: "{}" });
  const { url, key } = c.ok ? (await c.json()) || {} : {} as any;
  if (!key || !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url || "")) return no("off");
  const drive = async (a: any) => { try { const r = await fetcher(url, { method: "POST", body: JSON.stringify({ key, root: "deals", folder, ...a }), redirect: "follow" }); return await r.json(); } catch { return { ok: false, code: "drive" }; } };
  if (b.op === "list") {
    const r = await drive({ op: "list" });
    if (!r.ok) return out({ ok: false, code: r.code === "auth" ? "drive" : r.code || "drive", folder });
    return out({ ok: true, folder, files: (r.files || []).slice(0, 200).map((f: any) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, at: f.at })) });
  }
  if (!/^[\w-]{10,120}$/.test(String(b.id || ""))) return no("bad");
  const r = await drive({ op: "get", id: b.id });
  if (!r.ok) return no(r.code === "auth" ? "drive" : r.code || "drive");
  if (!TYPES.test(r.mime)) return no("type");
  const bytes = Uint8Array.from(atob(r.b64), (c) => c.charCodeAt(0)), id = crypto.randomUUID().replaceAll("-", "");
  const u = await fetcher(`${sb}/storage/v1/object/assets/${id}`, { method: "POST", headers: { apikey: anon!, authorization: auth, "content-type": r.mime, "cache-control": "max-age=31536000" }, body: bytes });
  return u.ok ? out({ ok: true, id, name: String(r.name || "קובץ").slice(0, 80) }) : no("save");
}
const D = (globalThis as any).Deno;
if (D?.serve) D.serve((r: Request) => handle(r, (k) => D.env.get(k)));
