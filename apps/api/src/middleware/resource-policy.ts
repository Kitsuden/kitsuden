/**
 * Security headers, and who may embed each answer (`Cross-Origin-Resource-Policy`)
 * ============================================================================
 *
 * `secureHeaders()` sets `same-origin` by default, which is right for the API —its responses
 * must not be readable from another website— and WRONG for public images, which the public
 * sites embed from their own domain. With `same-origin` the browser downloads the image, gets
 * it whole with a 200… and refuses to paint it: a blank gap and no error on the page.
 *
 * It happened twice: with the card images under `/media`, and with every cover uploaded from
 * the panel (`/api/media/preset/…`) once the sites and the panel had different domains.
 *
 * It is not enough to set the header on the route: `secureHeaders` writes its own AFTER the
 * handler and would overwrite it. That is why the configuration is chosen here, by path.
 */
import type { MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";

/**
 * A kon's public embed scripts (`/api/<kon>/public/…/*.js`: kon-assistant's and kon-koe's chat widgets) are
 * loaded with a plain `<script src>` from the sites that embed them. Under `same-origin` the browser
 * fetched the script and refused to run it. They carry no data, only code anyone may read.
 */
const PUBLIC_KON_SCRIPT = /^\/api\/[a-z0-9-]+\/public\/[A-Za-z0-9_/.-]*\.js$/;
/** An uploaded image in a named size: how the sites paint a cover chosen in the panel. */
const PUBLIC_IMAGE_PRESET = /^\/api\/media\/preset\/[^/]+\/[^/]+$/;

/** `mediaBase`: where local storage is served from (`/media`). */
export function securityHeaders(mediaBase: string): MiddlewareHandler {
  const closed = secureHeaders();
  const embeddable = secureHeaders({ crossOriginResourcePolicy: "cross-origin" });

  return async (c, next) => {
    const { path } = c.req;
    if (path.startsWith(`${mediaBase}/`)) return embeddable(c, next);

    const expected = PUBLIC_KON_SCRIPT.test(path)
      ? /javascript/i
      : PUBLIC_IMAGE_PRESET.test(path)
        ? /^image\//i
        : null;
    if (!expected) return closed(c, next);

    await embeddable(c, next);
    // Only what the route promises is relaxed: an error, or JSON or HTML at that path, keeps
    // `same-origin`. A 304 has no type and its headers refresh the image the browser holds.
    if (c.res.status === 304) return;
    if (!expected.test(c.res.headers.get("content-type") ?? "")) {
      c.res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
    }
  };
}
