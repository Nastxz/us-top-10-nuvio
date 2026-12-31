const manifest = {
  id: "personal.us.daily.top10",
  version: "1.0.0",
  name: "US Top 10",
  description: "Daily US rankings from JustWatch via MDBList",
  resources: ["catalog"],
  types: ["movie", "series"],
  catalogs: [
    {
      type: "movie",
      id: "us-top10-movies",
      name: "Top 10 Movies"
    },
    {
      type: "series",
      id: "us-top10-shows",
      name: "Top 10 TV Shows"
    }
  ]
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": status === 200
        ? "public, max-age=21600"
        : "no-store"
    }
  });
}

async function mdb(path, key, params = {}) {
  const url = new URL(
    path,
    "https://api.mdblist.com/"
  );

  url.searchParams.set("apikey", key);

  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }

  const response = await fetch(url, {
    redirect: "error"
  });

  if (!response.ok) {
    throw new Error("MDBList HTTP " + response.status);
  }

  return response.json();
}

function imdb(item) {
  return item.imdb_id ||
    item.imdbid ||
    item.ids?.imdb ||
    item.imdb;
}

function poster(item) {
  const value = item.poster ||
    item.poster_path ||
    item.poster_url;

  if (typeof value !== "string") return null;

  if (value.startsWith("/")) {
    return "https://image.tmdb.org/t/p/w500" + value;
  }

  if (value.startsWith("https://image.tmdb.org/")) {
    return value;
  }

  return null;
}

async function getChart(type, key) {
  const media = type === "movie" ? "movie" : "show";

  const data = await mdb(
    "justwatch/streaming-charts/" + media,
    key,
    {
      country: "US",
      period: "daily"
    }
  );

  const rows = Array.isArray(data)
    ? data
    : data.results ||
      data.items ||
      data[media === "movie" ? "movies" : "shows"];

  if (!Array.isArray(rows) || rows.length < 10) {
    throw new Error("Incomplete streaming chart");
  }

  const metas = await Promise.all(
    rows.slice(0, 10).map(async item => {
      const tmdb = item.tmdb_id ||
        item.tmdbid ||
        item.ids?.tmdb ||
        item.id;

      let details = {};

      if (tmdb && (!imdb(item) || !poster(item))) {
        details = await mdb(
          "tmdb/" + media + "/" + tmdb + "/",
          key
        );

        if (Array.isArray(details)) {
          details = details[0] || {};
        }
      }

      const id = imdb(item) ||
        imdb(details) ||
        (tmdb ? "tmdb:" + tmdb : null);

      const name = item.title ||
        item.name ||
        details.title ||
        details.name;

      const image = poster(details) || poster(item);

      if (!id || !name || !image) {
        throw new Error("Incomplete title metadata");
      }

      return {
        id,
        type,
        name,
        poster: image,
        posterShape: "poster",
        releaseInfo: String(
          item.release_year ||
          item.year ||
          details.year ||
          ""
        )
      };
    })
  );

  if (new Set(metas.map(m => m.id)).size !== 10) {
    throw new Error("Duplicate chart entries");
  }

  return { metas };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (!env.ADDON_TOKEN || !env.MDBLIST_API_KEY) {
      return json({
        error: "Configure your Worker secrets first"
      }, 503);
    }

    const prefix =
      "/" + encodeURIComponent(env.ADDON_TOKEN) + "/";

    if (!url.pathname.startsWith(prefix)) {
      return json({ error: "Not found" }, 404);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type"
        }
      });
    }

    if (request.method !== "GET") {
      return json({ error: "Method not allowed" }, 405);
    }

    const path = url.pathname.slice(prefix.length);

    if (path === "manifest.json") {
      return json(manifest);
    }

    const match = path.match(
      /^catalog\/(movie|series)\/(us-top10-movies|us-top10-shows)(?:\/skip=(\d+))?\.json$/
    );

    if (!match ||
        (match[1] === "movie") !==
        (match[2] === "us-top10-movies")) {
      return json({ error: "Not found" }, 404);
    }

    if (Number(match[3] || 0) > 0) {
      return json({ metas: [] });
    }

    try {
      const cache = caches.default;
      const cacheKey = new Request(
        url.origin + prefix +
        "catalog/" + match[1] +
        "/" + match[2] + ".json"
      );

      const cached = await cache.match(cacheKey);

      if (cached) return cached;

      const data = await getChart(
        match[1],
        env.MDBLIST_API_KEY
      );

      const response = json(data);

      ctx.waitUntil(
        cache.put(cacheKey, response.clone())
      );

      return response;

    } catch (error) {
      return json({
        error: error.message
      }, 502);
    }
  }
};
