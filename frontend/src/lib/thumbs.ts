/**
 * Scouting photo thumbnails. The server (`common.thumbs.thumb`) resizes a
 * `/files/…` or `/private/files/…` image to WebP at 96 / 240 / 480 / 960 / 1600 px,
 * caches it on disk and — for public files — redirects to the static copy.
 * Anything else (data: URLs, external images) is returned untouched.
 */
export const THUMB_METHOD = "upande_scp.serverscripts.common.thumbs.thumb";
export const THUMB_WIDTHS = [96, 240, 480, 960, 1600] as const;
export type ThumbWidth = (typeof THUMB_WIDTHS)[number];

export function isThumbable(src: string | null | undefined): src is string {
  return !!src && (src.startsWith("/files/") || src.startsWith("/private/files/")) && !/[?#]/.test(src);
}

/** A same-site absolute URL (https://this-host/files/x.jpg) as its /files path. */
function sitePath(src: string): string {
  if (typeof window === "undefined" || !src.startsWith(window.location.origin + "/")) return src;
  return src.slice(window.location.origin.length);
}

/** A face shown `px` CSS pixels wide (avatars, portraits): the smallest WebP thumb that
 *  stays sharp at 2x, instead of the original (Employee photos are ~0.4–2.3 MB phone
 *  shots). Anything that can't be thumbnailed comes back as it was. */
export function faceThumb(src: string | null | undefined, px: number): string | null {
  if (!src) return null;
  const path = sitePath(src);
  if (!isThumbable(path)) return src;
  const w = THUMB_WIDTHS.find((x) => x >= px * 2) ?? THUMB_WIDTHS[THUMB_WIDTHS.length - 1];
  return thumbUrl(path, w);
}

export function thumbUrl(src: string, w: ThumbWidth): string {
  if (!isThumbable(src)) return src;
  return `/api/method/${THUMB_METHOD}?src=${encodeURIComponent(src)}&w=${w}`;
}

/** `"…w=480 480w, …w=960 960w"` — or "" when the source can't be thumbnailed. */
export function thumbSrcSet(src: string, widths: readonly ThumbWidth[] = [480, 960]): string {
  if (!isThumbable(src)) return "";
  return widths.map((w) => `${thumbUrl(src, w)} ${w}w`).join(", ");
}

const warmed = new Set<string>();
/** Fetch an image into the browser cache ahead of use (panel prev / next). */
export function preloadImage(url: string): void {
  if (!url || warmed.has(url) || typeof Image === "undefined") return;
  warmed.add(url);
  const im = new Image();
  im.decoding = "async";
  im.src = url;
}
