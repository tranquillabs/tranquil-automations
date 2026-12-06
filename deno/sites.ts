// Which pages a script's `@permissions sites=…` allows: the one statement of the rule. The SDK
// checks every page a script acts on with it (guard.ts), and a workbook's run card checks the
// page beside it before it offers Run (ui/workbook/service.ts). It uses nothing of Deno's or
// Node's, so both can load it. The runner's own copy of ANY_SITE (lib/permissions.js, plain
// JavaScript) is held to this one by test/lib/permissions_test.ts.

/** `sites=*`: any web page. */
export const ANY_SITE = "*";

/**
 * `url` parsed, when it is a web page's (http or https); null for anything else. The SDK's copy of
 * tranquil-browser's isWebURL (lib/pages.js), held to it by tranquil-test-suite's
 * lint/browser_contract_test.ts.
 */
export function webURL(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Whether `sites` (host patterns from `sites=`) allow the page at `url`: only a web page, on a
 * host one of them names. `example.com` is that host only, `*.example.com` is it and its
 * subdomains, `*` is any web page, and an empty list allows none.
 */
export function sitesAllow(sites: readonly string[], url: string): boolean {
  const parsed = webURL(url);
  if (!parsed) return false;
  if (sites.includes(ANY_SITE)) return true;
  const host = parsed.hostname.toLowerCase();
  return sites.some((p) => {
    const pattern = p.toLowerCase();
    return pattern.startsWith("*.") ? host === pattern.slice(2) || host.endsWith(pattern.slice(1)) : host === pattern;
  });
}
