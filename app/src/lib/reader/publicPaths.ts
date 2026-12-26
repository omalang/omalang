import { isPublicReaderId } from "./publicPolicy";

export function visitorPage(path: string) {
  if (/^\/reader(?:\/library)?\/?$/.test(path)) return true;
  const match = /^\/reader\/(?:document|section)\/([^/]+)\/?$/.exec(path);
  return !!match && isPublicReaderId(match[1]);
}

export function publicReaderPath(path: string, method: string, paths: ReadonlySet<string>) {
  if (method !== "GET" && method !== "HEAD") return false;
  if (visitorPage(path)) {
    const page = path.replace(/\/$/, "");
    return page === "/reader" || page === "/reader/library" || paths.has(page);
  }
  if (!paths.has(path)) return false;
  const asset = /^\/sections\/([^/]+?)(?:\.manifest)?\.json$/.exec(path);
  return path === "/sections/catalogue.json" || (!!asset && isPublicReaderId(asset[1]));
}
