// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Pure readers for everything a post carries besides its text: links, link
 * preview cards, X Articles and full media detail.
 *
 * Shared by the HTTP scraper (`parse/tweet.js`), the edge post reader and the
 * client `Tweet` model, which used to each read only `legacy.entities`. On a
 * post over 280 characters that object describes the cut-off copy, so a link
 * past the cut (the usual place for "read more: <link>") was dropped by all
 * three. The full post's entities live in `note_tweet.entity_set`.
 *
 * Reaches for nothing outside this file, so a Cloudflare Worker can import it.
 *
 * @module scrapers/twitter/http/parse/entities
 * @author nich (@nichxbt)
 */

/**
 * The full body of a long post, or null for a post that fits in 280.
 *
 * @param {any} tweet A GraphQL Tweet result (not the visibility wrapper).
 * @returns {{ text?: string, entity_set?: any } | null}
 */
export function noteTweetOf(tweet) {
  return tweet?.note_tweet?.note_tweet_results?.result ?? null;
}

/**
 * The original-resolution URL of a pbs.twimg.com image.
 *
 * `media_url_https` (`.../media/<id>.png`) is served downscaled; the original
 * file is `.../media/<id>?format=png&name=orig`. `name=orig` exists only in
 * the format the photo was uploaded in (`<id>?format=jpg&name=orig` of a PNG
 * is a 404), while a size name is served in any format. So a media URL whose
 * upload format is unknown, such as a grid thumbnail (`?format=webp&name=small`),
 * asks for `name=4096x4096`, the largest size, which returns the full original
 * dimensions. Card images keep the format X names for them and get `orig`.
 *
 * @param {string|null|undefined} url
 * @returns {string|null}
 */
export function originalPhotoUrl(url) {
  if (!url) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!parsed.hostname.endsWith('twimg.com')) return url;
  const ext = parsed.pathname.match(/\.(jpe?g|png|webp|gif)$/i);
  if (ext) {
    parsed.pathname = parsed.pathname.slice(0, -ext[0].length);
    parsed.searchParams.set('format', ext[1].toLowerCase() === 'jpeg' ? 'jpg' : ext[1].toLowerCase());
    parsed.searchParams.set('name', 'orig');
    return parsed.toString();
  }
  if (!parsed.searchParams.has('format')) parsed.searchParams.set('format', 'jpg');
  parsed.searchParams.set('name', parsed.pathname.startsWith('/media/') ? '4096x4096' : 'orig');
  return parsed.toString();
}

/**
 * Width and height from a video.twimg.com variant path (`/vid/avc1/720x1280/`).
 * @param {string} url
 */
function dimensionsFromVideoUrl(url) {
  const match = String(url).match(/\/(\d+)x(\d+)\//);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : { width: 0, height: 0 };
}

/**
 * Every downloadable mp4 of a video or GIF, best first, plus the HLS playlist.
 *
 * @param {any} videoInfo `video_info` of a media entity.
 * @returns {{ variants: Array<{ url: string, bitrate: number, width: number, height: number }>, hlsUrl: string|null }}
 */
export function readVideoVariants(videoInfo) {
  const all = videoInfo?.variants || [];
  const variants = all
    .filter((v) => v.content_type === 'video/mp4' && v.url)
    .map((v) => ({ url: v.url, bitrate: v.bitrate ?? 0, ...dimensionsFromVideoUrl(v.url) }))
    .sort((a, b) => b.bitrate - a.bitrate || b.width * b.height - a.width * a.height);
  const hls = all.find((v) => v.content_type === 'application/x-mpegURL' && v.url);
  return { variants, hlsUrl: hls?.url ?? null };
}

/**
 * One media entity (`extended_entities.media[]`, syndication `mediaDetails[]`,
 * or a unified card's `media_entities` value) with everything needed to
 * download and describe it.
 *
 * @param {any} m
 * @returns {{
 *   id: string|null, mediaKey: string|null, type: string, url: string,
 *   originalUrl: string|null, pageUrl: string|null, tcoUrl: string|null,
 *   width: number, height: number, altText: string|null,
 *   videoUrl: string|null, bitrate: number|null, durationMs: number|null,
 *   aspectRatio: number[]|null, thumbnailUrl: string|null, hlsUrl: string|null,
 *   variants: Array<{ url: string, bitrate: number, width: number, height: number }>
 * }}
 */
export function readMediaEntity(m) {
  const type = m.type || 'photo';
  const imageUrl = m.media_url_https || m.media_url || '';
  const isVideo = type === 'video' || type === 'animated_gif';
  const { variants, hlsUrl } = isVideo ? readVideoVariants(m.video_info) : { variants: [], hlsUrl: null };
  return {
    id: m.id_str || null,
    mediaKey: m.media_key || null,
    type,
    url: imageUrl,
    originalUrl: type === 'photo' ? originalPhotoUrl(imageUrl) : null,
    pageUrl: m.expanded_url || null,
    tcoUrl: m.url || null,
    width: m.original_info?.width ?? m.sizes?.large?.w ?? 0,
    height: m.original_info?.height ?? m.sizes?.large?.h ?? 0,
    altText: m.ext_alt_text || m.alt_text || null,
    videoUrl: variants[0]?.url ?? null,
    bitrate: variants[0]?.bitrate ?? null,
    durationMs: m.video_info?.duration_millis ?? null,
    aspectRatio: m.video_info?.aspect_ratio ?? null,
    thumbnailUrl: isVideo ? imageUrl || null : null,
    hlsUrl,
    variants,
  };
}

/**
 * Links, hashtags, cashtags and mentions of the whole post.
 *
 * The note's entity set describes the full text and wins when present; the
 * legacy set is merged in after it so nothing the short copy alone carried is
 * lost. Deduplicated by t.co URL, tag text or user.
 *
 * @param {any} tweet A GraphQL Tweet result.
 * @returns {{
 *   urls: Array<{ url: string, expandedUrl: string, displayUrl: string }>,
 *   hashtags: string[], symbols: string[],
 *   mentions: Array<{ username: string, id: string|null }>
 * }}
 */
export function readPostEntities(tweet) {
  const sets = [noteTweetOf(tweet)?.entity_set, tweet?.legacy?.entities].filter(Boolean);
  const urls = new Map();
  const hashtags = new Set();
  const symbols = new Set();
  const mentions = new Map();
  for (const set of sets) {
    for (const u of set.urls || []) {
      const key = u.url || u.expanded_url;
      if (key && !urls.has(key)) {
        urls.set(key, { url: u.url, expandedUrl: u.expanded_url || u.url, displayUrl: u.display_url || u.expanded_url || u.url });
      }
    }
    for (const h of set.hashtags || []) if (h.text) hashtags.add(h.text);
    for (const s of set.symbols || []) if (s.text) symbols.add(s.text);
    for (const m of set.user_mentions || []) {
      const key = (m.screen_name || m.id_str || '').toLowerCase();
      if (key && !mentions.has(key)) mentions.set(key, { username: m.screen_name, id: m.id_str || null });
    }
  }
  return { urls: [...urls.values()], hashtags: [...hashtags], symbols: [...symbols], mentions: [...mentions.values()] };
}

/**
 * The text with each t.co link replaced by its destination and the trailing
 * links that only point at the post's own attached media removed.
 *
 * @param {string} text
 * @param {Array<{ url: string, expandedUrl: string }>} urls
 * @param {Array<{ tcoUrl?: string|null }>} [media]
 * @returns {string}
 */
export function expandText(text, urls, media = []) {
  if (!text) return '';
  let out = text;
  for (const tco of new Set(media.map((m) => m.tcoUrl).filter(Boolean))) {
    out = out.split(tco).join('');
  }
  for (const { url, expandedUrl } of urls) {
    if (url && expandedUrl) out = out.split(url).join(expandedUrl);
  }
  return out.replace(/[ \t]+$/gm, '').trimEnd();
}

/**
 * Card bindings as one `{ key: value }` object. GraphQL sends an array of
 * `{ key, value }` pairs; syndication sends the object already.
 */
function bindingMap(card) {
  const raw = card?.legacy?.binding_values ?? card?.binding_values;
  if (!raw) return {};
  if (Array.isArray(raw)) return Object.fromEntries(raw.filter((b) => b?.key).map((b) => [b.key, b.value]));
  return raw;
}

/** Image binding keys in the order a card's best picture is looked for. */
const ORIGINAL_IMAGE_KEYS = [
  'thumbnail_image_original',
  'photo_image_full_size_original',
  'player_image_original',
  'summary_photo_image_original',
  'promo_image_original',
  'event_thumbnail_original',
  'cover_player_image_original',
];

/** The best picture of a card: an `*_original` binding, else the largest image. */
function bestCardImage(bindings) {
  const images = Object.entries(bindings)
    .filter(([, v]) => v?.type === 'IMAGE' && v.image_value?.url)
    .map(([key, v]) => ({ key, url: v.image_value.url, width: v.image_value.width ?? 0, height: v.image_value.height ?? 0 }));
  if (!images.length) return null;
  const preferred =
    ORIGINAL_IMAGE_KEYS.map((key) => images.find((img) => img.key === key)).find(Boolean) ??
    images.find((img) => img.key.endsWith('_original')) ??
    [...images].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  return { url: preferred.url, width: preferred.width, height: preferred.height };
}

/**
 * Media and destination inside a `unified_card` (website, app and media cards),
 * which X sends as a JSON string in one binding.
 */
function readUnifiedCard(bindings) {
  const raw = bindings.unified_card?.string_value;
  if (!raw) return { media: [], destination: null };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { media: [], destination: null };
  }
  const media = Object.values(parsed.media_entities || {}).map(readMediaEntity);
  const destinations = Object.values(parsed.destination_objects || {});
  const destination =
    destinations.map((d) => d?.data?.url_data?.url).find(Boolean) ?? null;
  return { media, destination };
}

/** A string binding, or null. */
function stringBinding(bindings, key) {
  return bindings[key]?.string_value ?? null;
}

/**
 * A link preview card: where it points, what it says and its picture.
 *
 * @param {any} card `tweet.card` (GraphQL) or `data.card` (syndication).
 * @param {Array<{ url: string, expandedUrl: string }>} [urls] The post's links, to resolve the card's t.co URL.
 * @returns {{
 *   name: string, url: string|null, expandedUrl: string|null, title: string|null,
 *   description: string|null, domain: string|null,
 *   image: { url: string, width: number, height: number } | null,
 *   media: ReturnType<typeof readMediaEntity>[]
 * } | null} Null for a post without a card, or a card stub with no bindings.
 */
export function readCard(card, urls = []) {
  const name = card?.legacy?.name ?? card?.name ?? null;
  const bindings = bindingMap(card);
  if (!name || !Object.keys(bindings).length) return null;

  const url = card.legacy?.url ?? card.url ?? stringBinding(bindings, 'card_url');
  const unified = readUnifiedCard(bindings);
  const image = bestCardImage(bindings);
  const linked = urls.find((u) => u.url && u.url === url);
  return {
    name,
    url: url || null,
    expandedUrl: linked?.expandedUrl ?? unified.destination ?? null,
    title: stringBinding(bindings, 'title'),
    description: stringBinding(bindings, 'description'),
    domain: stringBinding(bindings, 'vanity_url') ?? stringBinding(bindings, 'domain'),
    image: image ? { ...image, url: originalPhotoUrl(image.url) } : null,
    media: unified.media,
  };
}

/**
 * The X Article a post publishes: title, preview and cover image.
 *
 * @param {any} tweet A GraphQL Tweet result.
 * @returns {{
 *   id: string, title: string|null, previewText: string|null, url: string,
 *   coverImage: { id: string|null, url: string, width: number, height: number } | null
 * } | null}
 */
export function readArticle(tweet) {
  const article = tweet?.article?.article_results?.result;
  if (!article?.rest_id) return null;
  const cover = article.cover_media;
  const info = cover?.media_info;
  return {
    id: article.rest_id,
    title: article.title ?? null,
    previewText: article.preview_text ?? null,
    url: `https://x.com/i/article/${article.rest_id}`,
    coverImage: info?.original_img_url
      ? {
          id: cover.media_id ?? null,
          url: originalPhotoUrl(info.original_img_url),
          width: info.original_img_width ?? 0,
          height: info.original_img_height ?? 0,
        }
      : null,
  };
}
