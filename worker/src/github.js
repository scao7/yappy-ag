// Only explicitly shared repositories may be previewed. Never fetch a URL supplied by a message.
const LINK = /https:\/\/github\.com\/([a-z0-9-]+\/[\w.-]+)\/(pull|issues)\/([1-9]\d{0,14})\/?(?=$|[\s?#<>()（）"'.,;:!?。，；：！？、])/gi;

async function lookup(token, repo, kind, number) {
  const endpoint = kind === "pull" ? "pulls" : "issues";
  const r = await fetch("https://api.github.com/repos/" + repo + "/" + endpoint + "/" + number, {
    headers: { authorization: "Bearer " + token, "user-agent": "yappy-ag", accept: "application/vnd.github+json" },
    // Workers supports manual redirects. Reject 3xx below without forwarding the token.
    redirect: "manual", signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) return null;
  const item = await r.json();
  if (typeof item.title !== "string" || !item.title || !["open", "closed"].includes(item.state)) return null;
  const pr = kind === "pull" || !!item.pull_request;
  const merged = item.merged || item.merged_at || item.pull_request?.merged_at;
  const state = pr && merged ? "merged" : pr && item.state === "open" && item.draft ? "draft" : item.state;
  return { repo, number: Number(number), pr, title: item.title, state };
}

// One bounded cache per Room. Cache the pending promise too, for simultaneous readers.
export class GitHubPreviews {
  cache = new Map();

  async forMessage(env, text) {
    if (!env.GITHUB_PREVIEW_TOKEN || !env.GITHUB_PREVIEW_REPOS) return [];
    const shared = new Set(env.GITHUB_PREVIEW_REPOS.toLowerCase().split(",").map(s => s.trim()));
    const results = new Map();
    for (const [, repo, kind, number] of text.toLowerCase().matchAll(LINK)) {
      if (!shared.has(repo) || [".", ".."].includes(repo.split("/")[1])) continue;
      const path = [repo, kind, number].join("/");
      if (results.has(path)) continue;
      let entry = this.cache.get(path);
      if (!entry || Date.now() >= entry.until) {
        if (!entry && this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value);
        entry = { until: Date.now() + 5000 };
        entry.value = lookup(env.GITHUB_PREVIEW_TOKEN, repo, kind, number).catch(() => null).then(card => {
          entry.until = Date.now() + (card ? 300000 : 30000);
          return card && { path, ...card };
        });
        this.cache.set(path, entry);
      }
      results.set(path, entry.value);
      if (results.size === 3) break;
    }
    return (await Promise.all(results.values())).filter(Boolean);
  }
}
