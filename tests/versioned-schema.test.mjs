import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import {
  exportedTypeNames,
  revision,
  schemaId,
  serializedSchema,
  typesPath,
} from "../scripts/generate-versioned-schema.mjs";

const schemaText = readFileSync(
  new URL(`../schema/${revision}/schema.json`, import.meta.url),
  "utf8",
);
const schema = JSON.parse(schemaText);
const source = readFileSync(typesPath, "utf8");
const specification = readFileSync(
  new URL(`../specification/${revision}/apps.mdx`, import.meta.url),
  "utf8",
);
const validatorFor = (name) => {
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(schema);
  const validate = ajv.getSchema(`${schemaId}#/$defs/${name}`);
  assert.equal(typeof validate, "function", `missing $defs/${name}`);
  return validate;
};

test("the checked-in artifact is current and uses the revisioned core-schema envelope", async () => {
  assert.equal(schemaText.replaceAll("\r\n", "\n"), await serializedSchema());
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.$id, schemaId);
  assert.equal(schema.definitions, undefined);
  assert.ok(schema.$defs);
});

test("schema.ts and schema.json cover every exported protocol type", () => {
  const names = exportedTypeNames(source);
  assert.ok(names.length >= 30);
  for (const name of names) assert.ok(schema.$defs[name], `missing ${name}`);
});

test("the revision snapshot is frozen at the stable specification revision", () => {
  assert.match(
    source,
    new RegExp(`LATEST_PROTOCOL_VERSION = ["']${revision}["']`),
  );
  assert.match(
    source,
    /stable-release commit 298e884ec3f02daba085acdb02042d73bd00b355/,
  );
  assert.match(specification, /\*\*Status:\*\* Stable \(2026-01-26\)/);
});

test("the snapshot and specification cover the same protocol methods", () => {
  const expectedMethods = [
    "ui/initialize",
    "ui/message",
    "ui/notifications/host-context-changed",
    "ui/notifications/initialized",
    "ui/notifications/sandbox-proxy-ready",
    "ui/notifications/sandbox-resource-ready",
    "ui/notifications/size-changed",
    "ui/notifications/tool-cancelled",
    "ui/notifications/tool-input",
    "ui/notifications/tool-input-partial",
    "ui/notifications/tool-result",
    "ui/open-link",
    "ui/request-display-mode",
    "ui/resource-teardown",
    "ui/update-model-context",
  ];
  const schemaMethods = [...source.matchAll(/method:\s*"(ui\/[^"]+)"/g)].map(
    (match) => match[1],
  );
  assert.deepEqual([...new Set(schemaMethods)].sort(), expectedMethods.sort());

  const specificationMethods = new Set(
    [...specification.matchAll(/["`](ui\/[^"`]+)["`]/g)].map(
      (match) => match[1],
    ),
  );
  for (const method of expectedMethods) {
    assert.ok(
      specificationMethods.has(method),
      `${method} is missing from the stable specification`,
    );
  }
  for (const draftOnlyMethod of [
    "ui/download-file",
    "ui/set-view-state",
    "ui/notifications/request-teardown",
  ]) {
    assert.equal(source.includes(draftOnlyMethod), false);
  }
});

test("referenced MCP base types use the core schema's named definitions", () => {
  for (const name of [
    "Annotations",
    "CallToolResult",
    "ContentBlock",
    "Implementation",
    "TextContent",
    "Tool",
  ]) {
    assert.ok(schema.$defs[name], `missing base definition ${name}`);
  }
  assert.deepEqual(
    schema.$defs.ContentBlock.anyOf.map((branch) => branch.$ref),
    [
      "#/$defs/TextContent",
      "#/$defs/ImageContent",
      "#/$defs/AudioContent",
      "#/$defs/ResourceLink",
      "#/$defs/EmbeddedResource",
    ],
  );
  assert.equal(
    schema.$defs.McpUiToolResultNotification.properties.params.$ref,
    "#/$defs/CallToolResult",
  );
  assert.equal(
    schema.$defs.McpUiInitializeRequest.properties.params.properties.appInfo
      .$ref,
    "#/$defs/Implementation",
  );
});

test("string unions use enum rather than an anyOf of const branches", () => {
  assert.deepEqual(schema.$defs.McpUiToolVisibility.enum.sort(), [
    "app",
    "model",
  ]);
  assert.equal(schema.$defs.McpUiToolVisibility.anyOf, undefined);
  assert.deepEqual(schema.$defs.McpUiDisplayMode.enum.sort(), [
    "fullscreen",
    "inline",
    "pip",
  ]);
});

test("security metadata keeps its top-level and nested descriptions", () => {
  for (const name of [
    "McpUiResourceCsp",
    "McpUiResourcePermissions",
    "McpUiResourceMeta",
    "McpUiToolMeta",
  ]) {
    assert.ok(
      schema.$defs[name].description,
      `${name} has no top-level description`,
    );
  }
  assert.ok(
    schema.$defs.McpUiResourceCsp.properties.connectDomains.description,
  );
  assert.ok(
    schema.$defs.McpUiResourcePermissions.properties.camera.description,
  );
});

test("tool metadata plainly omits resource-only csp and permissions keys", () => {
  assert.equal(schema.$defs.McpUiToolMeta.properties.csp, undefined);
  assert.equal(schema.$defs.McpUiToolMeta.properties.permissions, undefined);
});

test("pixel measurements use number rather than integer", () => {
  assert.equal(
    schema.$defs.McpUiSizeChangedNotification.properties.params.properties.width
      .type,
    "number",
  );
  const hostContext = validatorFor("McpUiHostContext");
  assert.equal(
    hostContext({
      containerDimensions: { width: 320.5, maxHeight: 200.25 },
      safeAreaInsets: { top: 0.5, right: 0, bottom: 0, left: 0 },
    }),
    true,
  );
});

test("the schema compiles and validates representative protocol messages", () => {
  const initialize = validatorFor("McpUiInitializeRequest");
  const validInitialize = {
    method: "ui/initialize",
    params: {
      appInfo: { name: "example-app", version: "1.0.0" },
      appCapabilities: {},
      protocolVersion: revision,
    },
  };
  assert.equal(initialize(validInitialize), true);
  const missingCapabilities = structuredClone(validInitialize);
  delete missingCapabilities.params.appCapabilities;
  assert.equal(initialize(missingCapabilities), false);

  assert.equal(validatorFor("McpUiToolVisibility")("model"), true);
  assert.equal(validatorFor("McpUiToolVisibility")("user"), false);
  assert.equal(
    validatorFor("McpUiToolMeta")({
      resourceUri: "ui://weather/view.html",
      visibility: ["model", "app"],
    }),
    true,
  );
  assert.equal(
    validatorFor("McpUiResourceMeta")({
      csp: { connectDomains: ["https://api.example.com"] },
      permissions: { camera: {} },
    }),
    true,
  );
  assert.equal(
    validatorFor("McpUiMessageRequest")({
      method: "ui/message",
      params: {
        role: "user",
        content: [{ type: "text", text: "hello" }],
      },
    }),
    true,
  );
  assert.equal(
    validatorFor("CallToolResult")({ content: [{ type: "text", text: "ok" }] }),
    true,
  );
});
