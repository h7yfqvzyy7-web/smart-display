async function proxy(request) {
  const raw = new URL(request.url).searchParams.get("url") || "";
  let url;
  try {
    url = new URL(raw.replace(/^webcal:/i, "https:"));
  } catch {
    return new Response("bad url", { status: 400 });
  }

  const hostname = url.hostname;
  if (
    url.protocol !== "https:" ||
    hostname === "localhost" ||
    /^[\d.]+$/.test(hostname) ||
    hostname.includes(":") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return new Response("blocked", { status: 403 });
  }

  const upstream = await fetch(url.toString(), {
    headers: {
      "User-Agent": "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      "Accept": "application/rss+xml, application/xml, text/xml, text/calendar, */*",
      "Accept-Language": "ja-JP,ja;q=0.9"
    },
    redirect: "follow",
    cf: { cacheTtl: 300 }
  });

  if (!upstream.ok) {
    return new Response("upstream:" + upstream.status, {
      status: 502,
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }

  const body = await upstream.text();
  if (body.length > 3_000_000) return new Response("too large", { status: 413 });
  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300"
    }
  });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

async function alarm(request, env) {
  if (!env.ALARM_KV) {
    return json({ error: "アラーム保存先 ALARM_KV がWorkerに設定されていません。" }, 503);
  }
  if (!env.ALARM_ACCESS_KEY) {
    return json({ error: "共有コード ALARM_ACCESS_KEY が設定されていません。" }, 503);
  }

  const authorization = request.headers.get("Authorization") || "";
  if (authorization !== "Bearer " + env.ALARM_ACCESS_KEY) {
    return json({ error: "共有コードが正しくありません。" }, 401);
  }

  if (request.method === "GET") {
    const current = await env.ALARM_KV.get("current-alarm", { type: "json", cacheTtl: 30 });
    return json({ alarm: current || null });
  }

  if (request.method === "DELETE") {
    await env.ALARM_KV.delete("current-alarm");
    return json({ alarm: null });
  }

  if (request.method !== "POST") {
    return json({ error: "この操作には対応していません。" }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "送信データを読み取れませんでした。" }, 400);
  }

  const proposed = body && body.alarm;
  const at = Number(proposed && proposed.at);
  if (!proposed || typeof proposed.id !== "string" || proposed.id.length > 100 || !Number.isFinite(at) || at <= Date.now()) {
    return json({ error: "現在より後の日時を指定してください。" }, 400);
  }
  if (at > Date.now() + 366 * 24 * 60 * 60 * 1000) {
    return json({ error: "設定できるのは1年以内です。" }, 400);
  }

  const value = {
    id: proposed.id,
    at,
    label: String(proposed.label || "アラーム").trim().slice(0, 60) || "アラーム",
    createdAt: Date.now()
  };
  const expirationTtl = Math.max(60, Math.ceil((at - Date.now()) / 1000) + 86400);
  await env.ALARM_KV.put("current-alarm", JSON.stringify(value), { expirationTtl });
  return json({ alarm: value });
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/api/proxy") return proxy(request);
    if (pathname === "/api/alarm") return alarm(request, env);
    return env.ASSETS.fetch(request);
  }
};
