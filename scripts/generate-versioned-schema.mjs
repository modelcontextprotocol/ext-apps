import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as TJS from "typescript-json-schema";
import { format as formatJson } from "prettier";

export const revision = "2026-01-26";
export const schemaId = `https://modelcontextprotocol.io/ext-apps/${revision}/schema.json`;
const root = new URL("../", import.meta.url);
export const typesPath = new URL(`schema/${revision}/schema.ts`, root);
export const schemaPath = new URL(`schema/${revision}/schema.json`, root);

export function exportedTypeNames(source) {
  const ts = TJS.ts;
  const file = ts.createSourceFile(
    "schema.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const names = [];
  for (const node of file.statements) {
    const exported = node.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );
    if (
      exported &&
      (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))
    ) {
      names.push(node.name.text);
    }
  }
  if (!names.length) throw new Error("No exported type declarations found");
  return names;
}

// typescript-json-schema emits draft-04-style "definitions". The core MCP schema
// uses modern "$defs" references, so rewrite references structurally rather than
// replacing arbitrary text in descriptions or string constants.
export function modernSchema(generated) {
  function rewrite(value) {
    if (Array.isArray(value)) return value.map(rewrite);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        [
          "properties",
          "patternProperties",
          "$defs",
          "definitions",
          "dependentSchemas",
        ].includes(key)
          ? Object.fromEntries(
              Object.entries(child).map(([name, schema]) => [
                name,
                rewrite(schema),
              ]),
            )
          : ["const", "enum", "default", "examples"].includes(key)
            ? child
            : key === "$ref" && typeof child === "string"
              ? child.replace(/^#\/definitions\//, "#/$defs/")
              : rewrite(child),
      ]),
    );
  }
  const { definitions, ...rest } = generated;
  return { ...rewrite(rest), $defs: rewrite(definitions) };
}

function refDefinitionName(ref) {
  if (!ref?.startsWith("#/$defs/")) return undefined;
  return decodeURIComponent(ref.slice("#/$defs/".length))
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");
}

function collectRefs(value, refs = new Set()) {
  if (Array.isArray(value)) {
    for (const child of value) collectRefs(child, refs);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (key === "$ref" && typeof child === "string") {
        const name = refDefinitionName(child);
        if (name) refs.add(name);
      } else {
        collectRefs(child, refs);
      }
    }
  }
  return refs;
}

// Keep every published extension type as a root, then prune definitions left
// unreachable from the published extension types. This keeps the container
// complete without exporting unrelated base-protocol definitions.
function pruneUnreachableDefinitions(defs, rootNames) {
  const reachable = new Set(rootNames);
  const queue = [...rootNames];
  while (queue.length) {
    const name = queue.shift();
    const definition = defs[name];
    if (!definition) continue;
    for (const ref of collectRefs(definition)) {
      if (!reachable.has(ref)) {
        reachable.add(ref);
        queue.push(ref);
      }
    }
  }
  return Object.fromEntries(
    Object.entries(defs).filter(([name]) => reachable.has(name)),
  );
}

export function generateSchema() {
  const source = readFileSync(typesPath, "utf8");
  const names = exportedTypeNames(source);
  const program = TJS.getProgramFromFiles([fileURLToPath(typesPath)], {
    strictNullChecks: true,
    skipLibCheck: true,
  });
  const generator = TJS.buildGenerator(program, {
    required: true,
    defaultNumberType: "integer",
    skipLibCheck: true,
  });
  if (!generator)
    throw new Error("Cannot type-check schema/2026-01-26/schema.ts");
  const generated = modernSchema(generator.getSchemaForSymbols(names));
  delete generated.$schema;
  generated.$defs = pruneUnreachableDefinitions(generated.$defs, names);
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: schemaId,
    title: "MCP Apps Protocol",
    description: `Wire types for the MCP Apps ${revision} revision. Validate a named $defs entry, not the schema container itself.`,
    ...generated,
  };
}

export async function serializedSchema() {
  return formatJson(JSON.stringify(generateSchema(), null, 2) + "\n", {
    parser: "json",
  });
}

async function main() {
  const content = await serializedSchema();
  if (process.argv.includes("--check")) {
    const current = readFileSync(schemaPath, "utf8").replaceAll("\r\n", "\n");
    if (current !== content) {
      throw new Error(
        `schema/${revision}/schema.json is out of date. Run npm run generate:versioned-schema`,
      );
    }
    console.log(`schema/${revision}/schema.json is up to date`);
    return;
  }
  writeFileSync(schemaPath, content);
  console.log(`Generated schema/${revision}/schema.json`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
