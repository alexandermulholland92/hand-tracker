// hand-tracker.com/call/...: Cluster Call's meeting point (cloudflare/call/worker.js), passed on to it through its
// service binding (CALL, cloudflare/site/wrangler.toml); every other address on the site is its plain files.
export async function onRequest({ request, env }) {
  if (!env.CALL) return new Response(JSON.stringify({ error: "Cluster Call's meeting point isn't set up yet." }), { status: 503, headers: { "Content-Type": "application/json" } });
  return env.CALL.fetch(request);
}
