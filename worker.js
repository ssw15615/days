const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ---- /api/data : users + trips JSON, stored in the DATA KV namespace ----
    if (path === "/api/data") {
      if (request.method === "GET") {
        const raw = await env.DATA.get("appdata");
        return new Response(raw || "{}", {
          headers: { "Content-Type": "application/json" },
        });
      }
      if (request.method === "POST") {
        const body = await request.text();
        if (body.length > 2 * 1024 * 1024) {
          return new Response("Too large", { status: 413 });
        }
        try {
          JSON.parse(body);
        } catch (e) {
          return new Response("Invalid JSON", { status: 400 });
        }
        await env.DATA.put("appdata", body);
        return Response.json({ ok: true });
      }
      return new Response("Method not allowed", { status: 405 });
    }

    // ---- /api/place-photos : list of place ids with a custom photo ----
    if (path === "/api/place-photos") {
      if (request.method === "GET") {
        const list = await env.PHOTOS.list();
        const ids = list.keys.map((k) => k.name);
        return Response.json({ ids });
      }
      return new Response("Method not allowed", { status: 405 });
    }

    // ---- /api/place-photos/:id : get / upload / delete a single photo ----
    if (path.startsWith("/api/place-photos/")) {
      const id = decodeURIComponent(path.slice("/api/place-photos/".length));

      if (request.method === "GET") {
        const res = await env.PHOTOS.getWithMetadata(id, { type: "arrayBuffer" });
        if (!res || !res.value) {
          return new Response("Not found", { status: 404 });
        }
        const contentType = (res.metadata && res.metadata.contentType) || "application/octet-stream";
        return new Response(res.value, {
          headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=60" },
        });
      }

      if (request.method === "POST" || request.method === "PUT") {
        const contentType = request.headers.get("content-type") || "application/octet-stream";
        if (!contentType.startsWith("image/")) {
          return new Response("Only image uploads are allowed", { status: 415 });
        }
        const buf = await request.arrayBuffer();
        if (!buf || buf.byteLength === 0) {
          return new Response("Empty upload", { status: 400 });
        }
        if (buf.byteLength > MAX_PHOTO_BYTES) {
          return new Response("Image too large", { status: 413 });
        }
        await env.PHOTOS.put(id, buf, { metadata: { contentType } });
        return Response.json({ ok: true, id });
      }

      if (request.method === "DELETE") {
        await env.PHOTOS.delete(id);
        return Response.json({ ok: true });
      }

      return new Response("Method not allowed", { status: 405 });
    }

    // ---- everything else: serve the static site (index.html etc.) ----
    return env.ASSETS.fetch(request);
  },
};
