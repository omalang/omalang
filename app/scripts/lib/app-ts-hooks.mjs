import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

function exists(url) {
  try {
    return existsSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

/** Resolve App aliases and extensionless imports inside src. Direct script imports also need the load hook. */
export function createAppTsHooks(srcUrl) {
  const src = srcUrl.href;
  return {
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL;
      if (typeof parent === "string" && parent.startsWith(src) && /^(?:@\/|\.\.?\/)/.test(specifier)) {
        const target = specifier.startsWith("@/") ? new URL(specifier.slice(2), srcUrl) : new URL(specifier, parent);
        if (target.href.startsWith(src)) {
          const last = target.pathname.slice(target.pathname.lastIndexOf("/") + 1);
          if (last.includes(".")) {
            if (exists(target)) return { url: target.href, shortCircuit: true };
          } else {
            const base = target.href.endsWith("/") ? target.href : `${target.href}/`;
            for (const candidate of [`${target.href}.ts`, `${base}index.ts`]) {
              if (exists(new URL(candidate))) return { url: candidate, shortCircuit: true };
            }
          }
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith(src) && url.endsWith(".ts")) return nextLoad(url, { ...context, format: "module-typescript" });
      if (url.startsWith(src) && url.endsWith(".json")) return nextLoad(url, { ...context, importAttributes: { type: "json" } });
      return nextLoad(url, context);
    },
  };
}
