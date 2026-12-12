// Node's built-in TypeScript support does not add file extensions to relative ESM imports.
// Register a small resolver for the direct-Node scripts so existing shared modules written for
// Vite's resolver can also load when these scripts run outside the Vite worker.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      !specifier.startsWith(".") ||
      extname(specifier) ||
      !context.parentURL?.startsWith("file:")
    ) {
      return nextResolve(specifier, context);
    }

    const typescriptSpecifier = `${specifier}.ts`;
    if (existsSync(fileURLToPath(new URL(typescriptSpecifier, context.parentURL)))) {
      return nextResolve(typescriptSpecifier, context);
    }

    return nextResolve(specifier, context);
  },
});
