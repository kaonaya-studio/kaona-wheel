// Icons stored in a configuration are rendered only when they are inline
// data:image URLs. The CSP's img-src 'self' cannot tell the app's own files
// from any other file: URL (including a network share), so this check is the
// one that keeps a profile from making the app fetch an image elsewhere.
const ICON_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,/i;

export function safeIconSrc(url: string | undefined | null): string | undefined {
  return typeof url === "string" && ICON_DATA_URL_RE.test(url) ? url : undefined;
}
