// GET  /api/data  -> { users, trips } currently saved
// POST /api/data  -> body { users, trips } to save
// Requires a KV namespace bound as DATA in the Pages project settings.

export async function onRequestGet(context) {
  const { env } = context;
  const raw = await env.DATA.get('appdata');
  if (!raw) {
    return Response.json({});
  }
  return new Response(raw, { headers: { 'Content-Type': 'application/json' } });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await request.text();
  if (body.length > 2 * 1024 * 1024) {
    return new Response('Too large', { status: 413 });
  }
  try {
    JSON.parse(body); // validate
  } catch (e) {
    return new Response('Invalid JSON', { status: 400 });
  }
  await env.DATA.put('appdata', body);
  return Response.json({ ok: true });
}
