import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = resolve(root, "artifacts/pay-it-forward/src");
const appSource = readFileSync(resolve(sourceRoot, "App.tsx"), "utf8");
const routes = new Set(
  [...appSource.matchAll(/<Route\b[^>]*\bpath=["']([^"']+)["']/g)].map((match) =>
    normalizePath(match[1]),
  ),
);

// These destinations are handled before the Wouter switch in AppContent.
routes.add("/status");
routes.add("/impact");
routes.add("/impact/:county");

// Wouter receives the legacy route aliases from this shared constants file.
const spiralSource = readFileSync(resolve(sourceRoot, "lib/spirals.ts"), "utf8");
for (const path of [
  ...spiralSource.matchAll(/discovery:\s*"([^"]+)"/g),
  ...spiralSource.matchAll(/room:\s*"([^"]+)"/g),
  ...spiralSource.matchAll(/room:\s*\["([^"]+)"/g),
]) {
  routes.add(normalizePath(path[1]));
}
routes.add("/audio-spiral/:id");

function normalizePath(value) {
  const pathname = value.split(/[?#]/, 1)[0].replace(/\/+$/, "");
  return pathname || "/";
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = resolve(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return /\.(?:ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [file]
      : [];
  });
}

function expressionString(expression) {
  if (!expression) return null;
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return expression.text;
  }
  if (ts.isTemplateExpression(expression)) {
    return expression.templateSpans.reduce(
      (value, span) => `${value}:param${span.literal.text}`,
      expression.head.text,
    );
  }
  if (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = expressionString(expression.left);
    const right = expressionString(expression.right);
    if (left?.startsWith("/")) return left + (right ?? ":param");
    if (right?.startsWith("/")) return (left ?? "") + right;
  }
  return null;
}

function isDeferredDestination(path) {
  return (
    path === "/kids" ||
    path.startsWith("/kids/") ||
    path === "/family" ||
    path.startsWith("/family/") ||
    /^\/diaspora\/(family|vault|tree|heritage|timeline|preserve|research|dna)(\/|$)/.test(path)
  );
}

function isInternalPath(value) {
  return value?.startsWith("/") && !value.startsWith("//") && !value.startsWith("/api/");
}

const destinations = [];
for (const file of sourceFiles(sourceRoot)) {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  function visit(node) {
    if (ts.isJsxAttribute(node) && ["href", "to"].includes(node.name.getText(source))) {
      const value =
        ts.isStringLiteral(node.initializer)
          ? node.initializer.text
          : ts.isJsxExpression(node.initializer)
            ? expressionString(node.initializer.expression)
            : null;
      if (isInternalPath(value)) {
        destinations.push({ path: normalizePath(value), source: relative(root, file) });
      }
    }

    if (ts.isPropertyAssignment(node) && ["href", "to"].includes(node.name.getText(source))) {
      const value = expressionString(node.initializer);
      if (isInternalPath(value)) {
        destinations.push({ path: normalizePath(value), source: relative(root, file) });
      }
    }

    if (ts.isCallExpression(node)) {
      const name = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : "";
      if (["setLocation", "navigate", "open"].includes(name)) {
        const value = expressionString(node.arguments[0]);
        if (isInternalPath(value)) {
          destinations.push({ path: normalizePath(value), source: relative(root, file) });
        }
      }
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "href"
    ) {
      const value = expressionString(node.right);
      if (isInternalPath(value)) {
        destinations.push({ path: normalizePath(value), source: relative(root, file) });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(source);
}

function matchesRoute(path, pattern) {
  const actualSegments = normalizePath(path).split("/").filter(Boolean);
  const routeSegments = normalizePath(pattern).split("/").filter(Boolean);
  if (actualSegments.length !== routeSegments.length) return false;
  return routeSegments.every(
    (segment, index) =>
      segment.startsWith(":") || segment === "*" || segment === actualSegments[index],
  );
}

test("main-app internal navigation destinations resolve to declared routes", () => {
  const checked = destinations.filter(({ path }) => !isDeferredDestination(path));
  const missing = checked.filter(
    ({ path }) => ![...routes].some((route) => matchesRoute(path, route)),
  );

  assert.ok(checked.length >= 30, `Expected a broad navigation scan, found ${checked.length}`);
  assert.deepEqual(
    missing,
    [],
    `Unrouted internal destinations:\n${missing.map(({ path, source }) => `${path} (${source})`).join("\n")}`,
  );
});

test("primary navigation retains its shared spiral route contract", () => {
  const navSource = readFileSync(resolve(sourceRoot, "lib/appNavItems.ts"), "utf8");
  assert.match(navSource, /key:\s*"spirals"[\s\S]*?href:\s*SPIRALS_PATHS\.discovery/);
  assert.ok(routes.has("/audio-spirals"));
  assert.ok(routes.has("/audio-circles"));
});
