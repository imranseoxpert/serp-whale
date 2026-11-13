import { handler, body } from "@/lib/api";
import { getSetting } from "@/lib/settings";
/** Insert (or undo) an internal link in a WordPress post: wraps the first occurrence of `anchor` within `sentence`. */
export const POST = handler(async (req) => {
  const b = await body<{ source: string; target: string; anchor: string; sentence: string; revert?: boolean }>(req);
  const site = getSetting("wp_url").replace(/\/$/, ""), user = getSetting("wp_user"), pass = getSetting("wp_app_password");
  if (!site || !user || !pass) throw new Error("WordPress integration not configured (Settings → WordPress)");
  const auth = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
  const slug = new URL(b.source).pathname.replace(/\/$/, "").split("/").pop() ?? "";
  let type = "posts"; let post: { id: number; content: { raw?: string; rendered: string } } | undefined;
  for (const t of ["posts", "pages"]) { const r = await fetch(`${site}/wp-json/wp/v2/${t}?slug=${encodeURIComponent(slug)}&context=edit`, { headers: { Authorization: auth } }); if (r.ok) { const arr = (await r.json()) as NonNullable<typeof post>[]; if (arr.length) { post = arr[0]; type = t; break; } } }
  if (!post) throw new Error("Source post not found in WordPress");
  const content = post.content.raw ?? post.content.rendered;
  const link = `<a href="${b.target}">${b.anchor}</a>`;
  let updated: string;
  if (b.revert) { if (!content.includes(link)) throw new Error("Link not found to undo"); updated = content.replace(link, b.anchor); }
  else {
    const idx = content.indexOf(b.sentence.slice(0, 60));
    const re = new RegExp(`(?<![\\w>])(${b.anchor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\w<])`, "i");
    if (idx >= 0) { const head = content.slice(0, idx), tail = content.slice(idx); if (!re.test(tail)) throw new Error("Anchor text not found in the sentence"); updated = head + tail.replace(re, `<a href="${b.target}">$1</a>`); }
    else { if (!re.test(content)) throw new Error("Anchor text not found in post content"); updated = content.replace(re, `<a href="${b.target}">$1</a>`); }
  }
  const r = await fetch(`${site}/wp-json/wp/v2/${type}/${post.id}`, { method: "POST", headers: { Authorization: auth, "content-type": "application/json" }, body: JSON.stringify({ content: updated }) });
  if (!r.ok) throw new Error(`WordPress ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { ok: true, id: post.id, reverted: !!b.revert };
});
