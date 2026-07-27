// GET    /api/place-photos/:id -> the image bytes
// POST   /api/place-photos/:id -> upload/replace an image (body = raw image bytes)
// DELETE /api/place-photos/:id -> remove a custom photo
// Requires a KV namespace bound as PHOTOS in the Pages project settings.

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB

export async function onRequestGet(context) {
  const { env, params } = context;
  const id = params.id;
  const res = await env.PHOTOS.getWithMetadata(id, { type: 'arrayBuffer' });
  if (!res || !res.value) {
    return new Response('Not found', { status: 404 });
  }
  const contentType = (res.metadata && res.metadata.contentType) || 'application/octet-stream';
  return new Response(res.value, {
    headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=60' },
  });
}

async function handleUpload(context) {
  const { request, env, params } = context;
  const id = params.id;
  const contentType = request.headers.get('content-type') || 'application/octet-stream';
  if (!contentType.startsWith('image/')) {
    return new Response('Only image uploads are allowed', { status: 415 });
  }
  const buf = await request.arrayBuffer();
  if (!buf || buf.byteLength === 0) {
    return new Response('Empty upload', { status: 400 });
  }
  if (buf.byteLength > MAX_BYTES) {
    return new Response('Image too large', { status: 413 });
  }
  await env.PHOTOS.put(id, buf, { metadata: { contentType } });
  return Response.json({ ok: true, id });
}

export const onRequestPost = handleUpload;
export const onRequestPut = handleUpload;

export async function onRequestDelete(context) {
  const { env, params } = context;
  await env.PHOTOS.delete(params.id);
  return Response.json({ ok: true });
}
