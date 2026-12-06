const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB
const SESSION_DAYS = 30;

// ---------------------------------------------------------------- passwords (PBKDF2, salted) and sessions
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function hashPw(pw, salt) {
  salt = salt || b64(crypto.getRandomValues(new Uint8Array(16)));
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return { salt, hash: b64(bits) };
}
function same(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, email: u.email || "", role: u.role || "user" });
const json = (o, status = 200) => Response.json(o, { status, headers: { "Cache-Control": "no-store" } });

/** App data: { users: [{id, username, name, email, role, salt, hash}], trips: [...] }. Plain-text passwords from the old version are hashed on first read. */
async function loadData(env) {
  let d = {};
  try { d = JSON.parse((await env.DATA.get("appdata")) || "{}"); } catch (e) { d = {}; }
  d.users = Array.isArray(d.users) ? d.users : [];
  d.trips = Array.isArray(d.trips) ? d.trips : [];
  let changed = false;
  for (const u of d.users) {
    if (u.password !== undefined) { if (u.password) Object.assign(u, await hashPw(u.password)); delete u.password; u.mustChange = true; changed = true; }  // old passwords were exposed: change at next sign-in
  }
  if (!d.users.length) {
    // first ever start: an admin account that must have its password changed straight away
    d.users.push({ id: "admin", username: "admin", name: "Admin User", role: "admin", mustChange: true, ...(await hashPw("admin123")) });
    changed = true;
  }
  if (changed) await env.DATA.put("appdata", JSON.stringify(d));
  return d;
}
const saveData = (env, d) => env.DATA.put("appdata", JSON.stringify(d));

async function currentUser(request, env, d) {
  const t = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!t || t.length < 20) return null;
  const s = await env.DATA.get("sess:" + t, { type: "json" });
  if (!s) return null;
  return d.users.find((u) => u.id === s.uid) || null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const m = request.method;

    // ---- sign in / out / who am I ----
    if (path === "/api/login" && m === "POST") {
      const b = await request.json().catch(() => ({}));
      const d = await loadData(env);
      const u = d.users.find((x) => x.username.toLowerCase() === String(b.username || "").trim().toLowerCase());
      // slow down guessing: one attempt per username a second-ish via a tiny KV counter
      const failKey = "fail:" + String(b.username || "").toLowerCase().slice(0, 64);
      const fails = parseInt((await env.DATA.get(failKey)) || "0");
      if (fails >= 10) return json({ error: "Too many attempts — try again in 15 minutes" }, 429);
      if (!u || !u.hash || !same((await hashPw(String(b.password || ""), u.salt)).hash, u.hash)) {
        await env.DATA.put(failKey, String(fails + 1), { expirationTtl: 900 });
        return json({ error: "Incorrect username or password" }, 401);
      }
      const token = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, "");
      await env.DATA.put("sess:" + token, JSON.stringify({ uid: u.id, at: Date.now() }), { expirationTtl: SESSION_DAYS * 86400 });
      return json({ token, user: { ...publicUser(u), mustChange: !!u.mustChange } });
    }

    if (path.startsWith("/api/")) {
      // everything below needs a signed-in user, except viewing place photos
      const photoView = path.startsWith("/api/place-photos") && m === "GET";
      const d = await loadData(env);
      const me = await currentUser(request, env, d);
      if (!me && !photoView) return json({ error: "Please sign in" }, 401);

      if (path === "/api/logout" && m === "POST") {
        await env.DATA.delete("sess:" + (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""));
        return json({ ok: true });
      }
      if (path === "/api/me") return json({ user: { ...publicUser(me), mustChange: !!me.mustChange } });

      if (path === "/api/password" && m === "POST") {
        const b = await request.json().catch(() => ({}));
        if (!same((await hashPw(String(b.old || ""), me.salt)).hash, me.hash)) return json({ error: "Current password is wrong" }, 400);
        if (String(b.new || "").length < 8) return json({ error: "New password must be at least 8 characters" }, 400);
        Object.assign(me, await hashPw(String(b.new)));
        delete me.mustChange;
        await saveData(env, d);
        return json({ ok: true });
      }

      // ---- trips (+ the user list without any passwords) ----
      if (path === "/api/data") {
        if (m === "GET") return json({ trips: d.trips, users: me.role === "admin" ? d.users.map(publicUser) : [publicUser(me)] });
        if (m === "POST") {
          const body = await request.text();
          if (body.length > 2 * 1024 * 1024) return new Response("Too large", { status: 413 });
          let b; try { b = JSON.parse(body); } catch (e) { return new Response("Invalid JSON", { status: 400 }); }
          if (!Array.isArray(b.trips)) return json({ error: "trips missing" }, 400);
          d.trips = b.trips;            // users can't be changed through here any more
          await saveData(env, d);
          return json({ ok: true });
        }
        return new Response("Method not allowed", { status: 405 });
      }

      // ---- user management (admin only) ----
      if (path === "/api/users" && m === "POST") {
        if (me.role !== "admin") return json({ error: "Admins only" }, 403);
        const b = await request.json().catch(() => ({}));
        const username = String(b.username || "").trim();
        if (!username || !b.name || String(b.password || "").length < 8) return json({ error: "Name, username and a password of 8+ characters are needed" }, 400);
        if (d.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) return json({ error: "That username is taken" }, 400);
        const u = { id: "u" + Date.now(), username, name: String(b.name), email: String(b.email || ""), role: b.role === "admin" ? "admin" : "user", ...(await hashPw(String(b.password))) };
        d.users.push(u);
        await saveData(env, d);
        return json({ ok: true, user: publicUser(u) });
      }
      if (path.startsWith("/api/users/") && m === "DELETE") {
        if (me.role !== "admin") return json({ error: "Admins only" }, 403);
        const id = decodeURIComponent(path.slice("/api/users/".length));
        if (id === me.id) return json({ error: "You can't remove yourself" }, 400);
        d.users = d.users.filter((u) => u.id !== id);
        await saveData(env, d);
        return json({ ok: true });
      }

      // ---- /api/place-photos : list of place ids with a custom photo ----
      if (path === "/api/place-photos") {
        if (m === "GET") { const list = await env.PHOTOS.list(); return Response.json({ ids: list.keys.map((k) => k.name) }); }
        return new Response("Method not allowed", { status: 405 });
      }

      // ---- /api/place-photos/:id : get / upload / delete a single photo ----
      if (path.startsWith("/api/place-photos/")) {
        const id = decodeURIComponent(path.slice("/api/place-photos/".length));
        if (m === "GET") {
          const res = await env.PHOTOS.getWithMetadata(id, { type: "arrayBuffer" });
          if (!res || !res.value) return new Response("Not found", { status: 404 });
          const contentType = (res.metadata && res.metadata.contentType) || "application/octet-stream";
          return new Response(res.value, { headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=60" } });
        }
        if (m === "POST" || m === "PUT") {
          const contentType = request.headers.get("content-type") || "application/octet-stream";
          if (!contentType.startsWith("image/")) return new Response("Only image uploads are allowed", { status: 415 });
          const buf = await request.arrayBuffer();
          if (!buf || buf.byteLength === 0) return new Response("Empty upload", { status: 400 });
          if (buf.byteLength > MAX_PHOTO_BYTES) return new Response("Image too large", { status: 413 });
          await env.PHOTOS.put(id, buf, { metadata: { contentType } });
          return Response.json({ ok: true, id });
        }
        if (m === "DELETE") { await env.PHOTOS.delete(id); return Response.json({ ok: true }); }
        return new Response("Method not allowed", { status: 405 });
      }
      return json({ error: "Not found" }, 404);
    }

    // ---- everything else: serve the static site (index.html etc.) ----
    return env.ASSETS.fetch(request);
  },
};
