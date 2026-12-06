// Update one file in a GitHub gist (the Notion-embedded dashboards read it).
// Needs the GITHUB_GIST_TOKEN secret: a fine-grained token with Gists read and write.
export async function pushGist(env, gistId, filename, content, { dryRun, log }) {
  if (dryRun) {
    log(`DRY RUN: would update gist ${gistId} ${filename} (${content.length} bytes)`);
    return;
  }
  if (!env.GITHUB_GIST_TOKEN) throw new Error("GITHUB_GIST_TOKEN secret is not set");
  const r = await fetch(`https://api.github.com/gists/${gistId}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${env.GITHUB_GIST_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "home-sync-worker",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ files: { [filename]: { content } } }),
  });
  if (!r.ok) throw new Error(`gist ${gistId} update failed: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const got = ((j.files || {})[filename] || {}).content;
  if (got !== undefined && got !== content) throw new Error(`gist ${gistId} ${filename} did not take the new content`);
  log(`gist updated ${j.updated_at}`);
}
