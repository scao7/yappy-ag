// Only the stable Pages origin may reach the hosted chat. A deployment alias
// must not become an alternative login, invitation or WebSocket endpoint.
export default {
  fetch(request, env) {
    const { origin } = new URL(request.url);
    if (origin !== "https://yappy-ag.pages.dev") return new Response("Not found", { status: 404 });
    return env.YAPPY.fetch(request);
  },
};
