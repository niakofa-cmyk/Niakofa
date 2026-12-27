import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const appPath = resolve(root, "artifacts/pay-it-forward/src/App.tsx");
const source = readFileSync(appPath, "utf8");

const importedModules = new Map();
const importPatterns = [
  /import\s+(\w+)\s+from\s+["']@\/(pages|components)\/([^"']+)["']/g,
  /(?:const|let)\s+(\w+)\s*=\s*lazy\(\(\)\s*=>\s*import\(["']@\/(pages|components)\/([^"']+)["']\)/g,
];

for (const match of source.matchAll(/import\s+\{\s*(\w+)\s*\}\s+from\s+["']@\/(pages|components)\/([^"']+)["']/g)) {
  importedModules.set(match[1], { root: match[2], module: match[3] });
}

for (const pattern of importPatterns) {
  for (const match of source.matchAll(pattern)) {
    importedModules.set(match[1], {
      root: match[2],
      module: match[3],
    });
  }
}

// Compatibility routes may intentionally reuse the canonical page component
// under a different local name. Resolve those aliases before checking routes.
const localAliases = [...source.matchAll(
  /(?:const|let)\s+(\w+)\s*=\s*(\w+)\s*;/g,
)].map((match) => [match[1], match[2]]);
// A deferred wrapper such as `const X = () => <DeferredFeaturePage ... />`
// resolves to the page it renders.
for (const match of source.matchAll(/const\s+(\w+)\s*=\s*\(\)\s*=>\s*<(\w+)\s[^>]*\/>\s*;/g)) {
  localAliases.push([match[1], match[2]]);
}
let aliasesResolved = true;
while (aliasesResolved) {
  aliasesResolved = false;
  for (const [alias, target] of localAliases) {
    if (!importedModules.has(alias) && importedModules.has(target)) {
      importedModules.set(alias, importedModules.get(target));
      aliasesResolved = true;
    }
  }
}

const routes = [];
const routePattern =
  /<Route\s+path=["']([^"']+)["']\s+component=\{([^}]+)\}\s*\/>/g;

for (const match of source.matchAll(routePattern)) {
  const path = match[1];
  const component = match[2].trim();
  // Launch-flag routes render one of two pages; both must resolve.
  const gated = component.match(/^isLaunchFeatureEnabled\(["']\w+["']\)\s*\?\s*(\w+)\s*:\s*(\w+)$/);
  const targets = gated ? [gated[1], gated[2]] : [component];
  const resolved = targets.map((name) => importedModules.get(name));
  routes.push({
    path,
    component,
    inline: component.startsWith("()"),
    imported: resolved.every(Boolean) ? resolved[0] : undefined,
    alternates: resolved.every(Boolean) ? resolved.slice(1) : [],
  });
}

const fallbackRoute = source.match(/<Route\s+component=\{(\w+)\}\s*\/>/);
if (fallbackRoute) {
  routes.push({
    path: "<fallback>",
    component: fallbackRoute[1],
    inline: false,
    imported: importedModules.get(fallbackRoute[1]),
  });
}

const duplicatePaths = routes
  .filter((route) => route.path !== "<fallback>")
  .map((route) => route.path)
  .filter((path, index, paths) => paths.indexOf(path) !== index);

const missingImports = routes.filter(
  (route) => route.path !== "<fallback>" && !route.inline && !route.imported,
);

const moduleExists = (imported) => [".ts", ".tsx"].some((extension) =>
  existsSync(resolve(root, "artifacts/pay-it-forward/src", imported.root, `${imported.module}${extension}`)),
);
const missingModules = routes.filter((route) =>
  route.imported && ![route.imported, ...(route.alternates ?? [])].every(moduleExists),
);

console.log(`Route audit: ${routes.length - 1} declared routes + fallback`);
console.log(`Component/page imports: ${importedModules.size}`);
console.log(`Inline routes: ${routes.filter((route) => route.inline).length}`);

if (duplicatePaths.length > 0) {
  console.error(`Duplicate route paths: ${[...new Set(duplicatePaths)].join(", ")}`);
}

if (missingImports.length > 0) {
  for (const route of missingImports) {
    console.error(
      `Missing route component import: ${route.path} -> ${route.component}`,
    );
  }
}

if (missingModules.length > 0) {
  for (const route of missingModules) {
    console.error(
      `Missing route module: ${route.path} -> @/${route.imported.root}/${route.imported.module}`,
    );
  }
}

if (duplicatePaths.length || missingImports.length || missingModules.length) {
  process.exitCode = 1;
} else {
  console.log("✓ Every declared route resolves to an imported page/component or explicit inline component.");
}