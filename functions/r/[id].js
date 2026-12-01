// 短链落地：/r/{编号}?pan=quark|baidu&src=来源
// 优先级：promo 302 → 分享链接 302（直达网盘，转存率优先）→ 两者皆无才出中间页
// 点击统计：主 Cloudflare KV（变量名 CLICKS，持久长效）+ 兜底 Abacus（读数抖动仅参考）
//   /r/{编号}?src=csdn-171430247  → 计数键 "编号__csdn-171430247"
//   /r/_stats                     → 查看全部计数（按资源编号汇总）
import DB from "../links.json";

const NS = "wbtui";
const ABACUS = (op, key) => `https://abacus.jasoncameron.dev/${op}/${NS}/${encodeURIComponent(key)}`;

const PAGE = (title, code, summary, rows) => `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:system-ui,-apple-system,'Microsoft YaHei',sans-serif;background:#12141a;color:#e6e9ef;padding:40px 24px;line-height:1.8">
<div style="max-width:560px;margin:0 auto">
<div style="font-size:12px;color:#5f6672;letter-spacing:.5px;margin-bottom:6px">资源编号 ${code}</div>
<h2 style="margin:0 0 6px;font-size:22px">${title}</h2>
<p style="color:#8a94a6;margin:0 0 26px;font-size:14px">${summary}</p>
<table style="width:100%;border-collapse:collapse;font-size:14px">${rows}</table>
<hr style="border:none;border-top:1px solid #232936;margin:26px 0">
<p style="color:#5f6672;font-size:12.5px;margin:0">复制口令后打开夸克 App 会自动识别。</p>
</div></body>`;

// 只有真实发布平台来源才计数；direct/test/未知来源一律视为测试点击，不写入。
const REAL_SOURCES = new Set(["csdn", "csdn_acc2", "cnblogs", "juejin_main", "juejin_acc2"]);

async function count(env, id, src) {
  if (!REAL_SOURCES.has(src)) return;  // 过滤 direct/test/一切测试点击
  // 主：Cloudflare KV（持久、长效）；兜底：Abacus
  const keys = [id, `${id}__${src}`];
  if (env && env.CLICKS) {
    try {
      for (const k of keys) {
        const cur = parseInt((await env.CLICKS.get(`c:${k}`)) || "0", 10) || 0;
        await env.CLICKS.put(`c:${k}`, String(cur + 1));
      }
    } catch (e) { /* KV 失败不阻断跳转 */ }
  }
  for (const k of keys) {
    try { await fetch(ABACUS("hit", k), { signal: AbortSignal.timeout(3000) }); } catch (e) {}
  }
}

export async function onRequestGet({ params, request, env }) {
  const id = params.id;
  const url = new URL(request.url);

  // 管理端点：清除指定资源的测试点击（仅本地运维用，需 token 参数）
  if (id === "_clear") {
    const token = url.searchParams.get("token") || "";
    if (token !== "wbtui-clear-2026" || !env || !env.CLICKS) return new Response("forbidden", { status: 403 });
    const code = (url.searchParams.get("code") || "").toUpperCase();
    if (!code) return new Response("need code", { status: 400 });
    let deleted = 0;
    const list = await env.CLICKS.list();
    for (const k of list.keys) {
      if (k.name === `c:${code}` || k.name.startsWith(`c:${code}__`)) {
        await env.CLICKS.delete(k.name); deleted++;
      }
    }
    return new Response(JSON.stringify({ ok: true, code, deleted }), { headers: { "content-type": "application/json" } });
  }

  // 统计查看端点：优先 KV（持久累计），KV 未绑定时退回 Abacus（参考值）
  if (id === "_stats") {
    const out = {};
    const srcs = {};
    if (env && env.CLICKS) {
      const list = await env.CLICKS.list();
      // 只汇总真实平台来源（编号__平台），direct/test 测试点击不进入统计
      for (const k of list.keys) {
        const v = parseInt((await env.CLICKS.get(k.name)) || "0", 10) || 0;
        if (k.name.startsWith("c:")) {
          const name = k.name.slice(2);
          const [code, src] = name.split("__");
          if (src && REAL_SOURCES.has(src)) {
            srcs[name] = v;
            out[code] = (out[code] || 0) + v;
          }
        }
      }
      for (const code of Object.keys(DB)) if (!(code in out)) out[code] = 0;
      return new Response(JSON.stringify({ ok: true, source: "kv", clicks: out, by_src: srcs }, null, 1),
        { headers: { "content-type": "application/json; charset=utf-8" } });
    }
    for (const code of Object.keys(DB)) {
      try {
        const r = await fetch(ABACUS("get", code), { signal: AbortSignal.timeout(4000) });
        const j = await r.json();
        out[code] = (j && typeof j.value === "number") ? j.value : 0;
      } catch (e) { out[code] = null; }
    }
    return new Response(JSON.stringify({ ok: true, source: "abacus-unreliable", clicks: out }, null, 1),
      { headers: { "content-type": "application/json; charset=utf-8" } });
  }

  const src = (url.searchParams.get("src") || "direct").slice(0, 40);
  const pan = (url.searchParams.get("pan") || "quark").toLowerCase();
  const e = DB[id];
  if (!e) return new Response("资源不存在", { status: 404 });

  await count(env, id, src);

  const pick = e[pan] || e.quark || e.baidu;
  if (pick && pick.promo) return Response.redirect(pick.promo, 302);
  if (pick && pick.share) return Response.redirect(pick.share, 302);

  const row = (label, obj) => {
    if (!obj || (!obj.share && !obj.passcode)) return "";
    return `<tr><td style="padding:10px 0;color:#8a94a6;vertical-align:top">${label}</td>
      <td style="padding:10px 0">${obj.share ? `<a style="color:#5dcaa5" href="${obj.share}">${obj.share}</a>` : ""}
      ${obj.passcode ? `<div style="color:#8a94a6;font-size:13px">口令／提取码：<code style="background:#1d2330;padding:3px 8px;border-radius:5px;color:#e8ecf3">${obj.passcode}</code></div>` : ""}</td></tr>`;
  };
  const rows = row("夸克网盘", e.quark) + row("百度网盘", e.baidu) ||
    '<tr><td style="color:#8a94a6">资源已在整理中，稍后再来。</td></tr>';
  return new Response(PAGE(e.title, id, e.summary || "", rows), {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
