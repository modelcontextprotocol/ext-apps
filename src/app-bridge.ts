import {
  Protocol,
  ProtocolError,
  ProtocolErrorCode,
  type BaseContext,
  type Client,
  type ProtocolOptions,
  type CallToolRequest,
  type CallToolResult,
  type CreateMessageRequest,
  type CreateMessageResult,
  type CreateMessageResultWithTools,
  type EmptyResult,
  type Implementation,
  type JSONRPCRequest,
  type ListPromptsRequest,
  type ListPromptsResult,
  type ListResourcesRequest,
  type ListResourcesResult,
  type ListResourceTemplatesRequest,
  type ListResourceTemplatesResult,
  type ListToolsRequest,
  type LoggingMessageNotification,
  type PingRequest,
  type PromptListChangedNotification,
  type ReadResourceRequest,
  type ReadResourceResult,
  type RequestOptions,
  type ResourceListChangedNotification,
  type Result,
  type Tool,
  type ToolListChangedNotification,
  type Transport,
} from "@modelcontextprotocol/client";
import {
  EmptyResultSchema,
  LoggingMessageNotificationSchema,
} from "@modelcontextprotocol/core";
import { EventDispatcher, MethodRegistry } from "./events.js";
import {
  toModernArgs,
  type LegacyNotificationHandlerSetter,
  type LegacyRequestHandlerSetter,
} from "./legacy-handlers.js";
import type { ZodLiteral, ZodObject, ZodType } from "zod/v4";

type MethodSchema = ZodObject<{
  method: ZodLiteral<string>;
  params: ZodType;
}>;

import {
  type McpUiSandboxResourceReadyNotification,
  type McpUiSizeChangedNotification,
  type McpUiToolCancelledNotification,
  type McpUiToolInputNotification,
  type McpUiToolInputPartialNotification,
  type McpUiToolResultNotification,
  LATEST_PROTOCOL_VERSION,
  McpUiAppCapabilities,
  McpUiUpdateModelContextRequest,
  McpUiUpdateModelContextRequestSchema,
  McpUiSetViewStateRequest,
  McpUiSetViewStateRequestSchema,
  McpUiSetViewStateResult,
  McpUiSetViewStateResultSchema,
  McpUiHostCapabilities,
  McpUiHostContext,
  McpUiHostContextChangedNotification,
  McpUiInitializedNotification,
  McpUiInitializedNotificationSchema,
  McpUiInitializeRequest,
  McpUiInitializeRequestSchema,
  McpUiInitializeResult,
  McpUiInitializeResultSchema,
  McpUiMessageRequest,
  McpUiMessageRequestSchema,
  McpUiMessageResult,
  McpUiMessageResultSchema,
  McpUiOpenLinkRequest,
  McpUiOpenLinkRequestSchema,
  McpUiOpenLinkResult,
  McpUiOpenLinkResultSchema,
  McpUiDownloadFileRequest,
  McpUiDownloadFileRequestSchema,
  McpUiDownloadFileResult,
  McpUiDownloadFileResultSchema,
  McpUiResourceTeardownRequest,
  McpUiResourceTeardownResultSchema,
  McpUiRequestTeardownNotification,
  McpUiRequestTeardownNotificationSchema,
  McpUiSandboxProxyReadyNotification,
  McpUiSandboxProxyReadyNotificationSchema,
  McpUiSizeChangedNotificationSchema,
  McpUiRequestDisplayModeRequest,
  McpUiRequestDisplayModeRequestSchema,
  McpUiRequestDisplayModeResult,
  McpUiRequestDisplayModeResultSchema,
  McpUiDisplayMode,
  McpUiDisplayModeSchema,
  McpUiResourceMeta,
  McpUiResourcePermissions,
  McpUiToolMeta,
  McpUiEntrypoint,
  McpUiEntrypointSchema,
  McpUiFileEntrypointSchema,
} from "./types.js";
export * from "./types.js";
export { RESOURCE_URI_META_KEY, RESOURCE_MIME_TYPE } from "./constants.js";
import { RESOURCE_URI_META_KEY } from "./constants.js";

type UntypedHandlerSetter = (this: unknown, ...args: unknown[]) => void;
export { PostMessageTransport } from "./message-transport.js";

/**
 * Extract UI resource URI from tool metadata.
 *
 * Supports both the new nested format (`_meta.ui.resourceUri`) and the
 * deprecated flat format (`_meta["ui/resourceUri"]`). The new nested format
 * takes precedence if both are present.
 *
 * @param tool - A tool object with optional `_meta` property
 * @returns The UI resource URI if valid, undefined if not present
 * @throws Error if resourceUri is present but invalid (does not start with "ui://")
 *
 * @example
 * ```typescript
 * // New nested format (preferred)
 * const uri = getToolUiResourceUri({
 *   _meta: { ui: { resourceUri: "ui://server/app.html" } }
 * });
 *
 * // Deprecated flat format (still supported)
 * const uri = getToolUiResourceUri({
 *   _meta: { "ui/resourceUri": "ui://server/app.html" }
 * });
 * ```
 */
export function getToolUiResourceUri(tool: Partial<Tool>): string | undefined {
  // Try new nested format first: _meta.ui.resourceUri
  const uiMeta = tool._meta?.ui as McpUiToolMeta | undefined;
  let uri: unknown = uiMeta?.resourceUri;

  // Fall back to deprecated flat format: _meta["ui/resourceUri"]
  if (uri === undefined) {
    uri = tool._meta?.[RESOURCE_URI_META_KEY];
  }

  if (typeof uri === "string" && uri.startsWith("ui://")) {
    return uri;
  } else if (uri !== undefined) {
    throw new Error(`Invalid UI resource URI: ${JSON.stringify(uri)}`);
  }
  return undefined;
}

/**
 * Read the entrypoints that a tool declares in `_meta.ui.entrypoints`.
 *
 * Skips malformed entries (anything but an object with a string `type`) and
 * keeps the rest, whereas `McpUiToolMetaSchema` rejects the whole `_meta.ui`
 * object for one malformed entry. Returns an empty list for a tool without a
 * valid UI resource. The caller still has to leave out the types that it does
 * not support. Repeated types are kept: what a repeat means depends on the type.
 *
 * @param tool - A tool object with optional `_meta` property
 * @returns The well-formed entrypoints, in the order in which the tool declares them
 *
 * @example List the tools that the user can open directly
 * ```ts source="./app-bridge.examples.ts#getToolEntrypoints_listGlobal"
 * const { tools } = await client.listTools();
 *
 * // Offer these in the host's own UI, e.g. in a list of apps
 * const launchable = tools.filter((tool) =>
 *   getToolEntrypoints(tool).some((entrypoint) => entrypoint.type === "global"),
 * );
 *
 * // When the user picks one, open it with no arguments
 * // and render its view as for any other tool call
 * const result = await client.callTool({
 *   name: launchable[0].name,
 *   arguments: {},
 * });
 * ```
 */
export function getToolEntrypoints(tool: Partial<Tool>): McpUiEntrypoint[] {
  try {
    if (getToolUiResourceUri(tool) === undefined) return [];
  } catch {
    return [];
  }
  const declared = (tool._meta?.ui as { entrypoints?: unknown } | undefined)
    ?.entrypoints;
  if (!Array.isArray(declared)) return [];

  return declared.flatMap((item) => {
    const parsed = McpUiEntrypointSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/** An item of `mimeTypes`: a media type without parameters, or `type/*`. */
const MEDIA_TYPE_PATTERN = /^[^\s/*;]+\/([^\s/*;]+|\*)$/;

/**
 * Check whether a file matches a `"file"` entrypoint: an item of its
 * `extensions` matches the end of the file's name, or an item of its
 * `mimeTypes` matches the file's media type. Both are compared without regard
 * to case, and parameters of the file's media type are ignored.
 *
 * Returns `false` for an entrypoint of another type or a malformed one, and
 * skips list items that are neither a dot-prefixed extension nor a media type
 * (`type/subtype`, or a whole type such as `image/*`; a wildcard in place of
 * the type matches nothing).
 *
 * @param file - What the host knows of the file
 * @param entrypoint - An entrypoint, as {@link getToolEntrypoints `getToolEntrypoints`} returns it
 *
 * @example Find the tools that can open a file
 * ```ts source="./app-bridge.examples.ts#fileMatchesEntrypoint_findHandlers"
 * const file = { name: "tune.abc", mimeType: "text/vnd.abc" };
 * const { tools } = await client.listTools();
 *
 * // Let the user choose among these, next to the host's own viewer
 * const handlers = tools.filter(
 *   (tool) =>
 *     getToolFileArgument(tool) !== undefined &&
 *     getToolEntrypoints(tool).some((entrypoint) =>
 *       fileMatchesEntrypoint(file, entrypoint),
 *     ),
 * );
 * ```
 */
export function fileMatchesEntrypoint(
  file: { name?: string; mimeType?: string },
  entrypoint: McpUiEntrypoint,
): boolean {
  const parsed = McpUiFileEntrypointSchema.safeParse(entrypoint);
  if (!parsed.success) return false;
  const { extensions = [], mimeTypes = [] } = parsed.data;

  const name = file.name?.toLowerCase();
  const mimeType = file.mimeType?.split(";")[0].trim().toLowerCase();

  return (
    extensions.some(
      (extension) =>
        extension.length > 1 &&
        extension.startsWith(".") &&
        name?.endsWith(extension.toLowerCase()),
    ) ||
    mimeTypes.some((item) => {
      if (!mimeType || !MEDIA_TYPE_PATTERN.test(item)) return false;
      const pattern = item.toLowerCase();
      return pattern.endsWith("/*")
        ? mimeType.startsWith(pattern.slice(0, -1))
        : mimeType === pattern;
    })
  );
}

/**
 * Find the argument through which a tool takes a file when it is opened from
 * a `"file"` entrypoint: its one top-level property marked with `x-mcp-file`
 * (File Uploads extension, `io.modelcontextprotocol/files`).
 *
 * Returns `undefined` when the input schema marks no top-level property or
 * several, or requires another property: the host cannot open such a tool with
 * a file alone.
 *
 * @param tool - A tool object with an `inputSchema`
 * @returns The name of the file argument, if the tool can be opened with a file alone
 *
 * @example Open a file with a tool
 * ```ts source="./app-bridge.examples.ts#getToolFileArgument_openFile"
 * const argument = getToolFileArgument(tool);
 * if (argument === undefined) {
 *   throw new Error(`${tool.name} cannot be opened with a file alone`);
 * }
 *
 * // The file is the only argument
 * const result = await client.callTool({
 *   name: tool.name,
 *   arguments: { [argument]: fileInput },
 * });
 * ```
 */
export function getToolFileArgument(tool: Partial<Tool>): string | undefined {
  const { properties = {}, required = [] } = tool.inputSchema ?? {};
  const marked = Object.entries(properties)
    .filter(([, schema]) => {
      const descriptor = (schema as Record<string, unknown> | null)?.[
        "x-mcp-file"
      ];
      return typeof descriptor === "object" && descriptor !== null;
    })
    .map(([name]) => name);

  if (marked.length !== 1) return undefined;
  if (required.some((name) => name !== marked[0])) return undefined;
  return marked[0];
}

/**
 * Check if a tool is visible to the model only.
 *
 * @param tool - Tool object with visibility metadata
 * @returns True if the tool is visible to the model only, false otherwise
 */
export function isToolVisibilityModelOnly(tool: Partial<Tool>): boolean {
  const uiMeta = tool._meta?.ui as McpUiToolMeta | undefined;
  const visibility = uiMeta?.visibility;
  if (!visibility) return false;
  if (visibility.length === 1 && visibility[0] === "model") return true;
  return false;
}

/**
 * Check if a tool is visible to the app only.
 *
 * @param tool - Tool object with visibility metadata
 * @returns True if the tool is visible to the app only, false otherwise
 */
export function isToolVisibilityAppOnly(tool: Partial<Tool>): boolean {
  const uiMeta = tool._meta?.ui as McpUiToolMeta | undefined;
  const visibility = uiMeta?.visibility;
  if (!visibility) return false;
  if (visibility.length === 1 && visibility[0] === "app") return true;
  return false;
}

/**
 * Build iframe `allow` attribute string from permissions.
 *
 * Maps McpUiResourcePermissions to the Permission Policy allow attribute
 * format used by iframes (e.g., "microphone; clipboard-write").
 *
 * @param permissions - Permissions requested by the UI resource
 * @returns Space-separated permission directives, or empty string if none
 *
 * @example
 * ```typescript
 * const allow = buildAllowAttribute({ microphone: {}, clipboardWrite: {} });
 * // Returns: "microphone; clipboard-write"
 * iframe.setAttribute("allow", allow);
 * ```
 */
export function buildAllowAttribute(
  permissions: McpUiResourcePermissions | undefined,
): string {
  if (!permissions) return "";

  const allowList: string[] = [];
  if (permissions.camera) allowList.push("camera");
  if (permissions.microphone) allowList.push("microphone");
  if (permissions.geolocation) allowList.push("geolocation");
  if (permissions.clipboardWrite) allowList.push("clipboard-write");

  return allowList.join("; ");
}

function withoutViewState<T extends { viewState?: unknown }>(value: T): T {
  const { viewState: _, ...rest } = value;
  return rest as T;
}

/**
 * Serializes `value` as JSON, and gives up as soon as the result cannot fit in
 * `maxBytes`.
 *
 * A value that arrives over `postMessage` can hold one large value many times
 * over, or an array that is mostly holes, so its JSON can be far larger than
 * the message was. Serializing all of it first would let a view stall the host.
 *
 * @returns The JSON, or `undefined` if it is longer than `maxBytes` in UTF-8
 * @throws If `value` cannot be serialized (a `BigInt`, a cycle)
 */
function stringifyWithin(value: object, maxBytes: number): string | undefined {
  const tooLarge = new Error("Too large");
  // No more than the bytes written so far: one per value, or a string's length
  // with its quotes, plus each property's name with its quotes and colon.
  let atLeast = 0;
  // Properties that JSON leaves out add no bytes, but still take time.
  let leftOut = 0;
  let isRoot = true;
  let json: string;
  try {
    json = JSON.stringify(value, function (this: unknown, key, item: unknown) {
      // A `String` object is written as its text, so count it as that
      if (item instanceof String) item = String.prototype.valueOf.call(item);
      const absent =
        item === undefined ||
        typeof item === "function" ||
        typeof item === "symbol";
      if (isRoot) {
        isRoot = false;
      } else if (Array.isArray(this)) {
        if (absent) atLeast += 4; // null
      } else if (absent) {
        leftOut++;
      } else {
        atLeast += key.length + 3;
      }
      if (!absent) atLeast += typeof item === "string" ? item.length + 2 : 1;
      if (atLeast > maxBytes || leftOut > maxBytes) throw tooLarge;
      return item;
    });
  } catch (error) {
    if (error === tooLarge) return undefined;
    throw error;
  }
  return new TextEncoder().encode(json).length > maxBytes ? undefined : json;
}

function isDisplayMode(value: unknown): value is McpUiDisplayMode {
  return McpUiDisplayModeSchema.safeParse(value).success;
}

/**
 * Get the display modes that a view declares it supports.
 *
 * These are the UI resource's `_meta.ui.availableDisplayModes` if set, otherwise
 * the deprecated `appCapabilities.availableDisplayModes`. Values that this SDK
 * does not know are left out.
 *
 * @param resourceUiMeta - The UI resource's `_meta.ui`: that of the `resources/read`
 *   content item, or else that of the `resources/list` entry
 * @param appCapabilities - The view's capabilities, once it has initialized
 *   (see {@link AppBridge.getAppCapabilities `getAppCapabilities`})
 * @returns The declared modes, or `undefined` if the view declares none
 *
 * @example Grant only the modes that the view declares
 * ```ts source="./app-bridge.examples.ts#getViewDisplayModes_grantRequest"
 * bridge.onrequestdisplaymode = async ({ mode }) => {
 *   const viewModes = getViewDisplayModes(
 *     resourceUiMeta,
 *     bridge.getAppCapabilities(),
 *   );
 *   if (hostModes.includes(mode) && (viewModes?.includes(mode) ?? true)) {
 *     currentDisplayMode = mode;
 *   }
 *   return { mode: currentDisplayMode };
 * };
 * ```
 */
export function getViewDisplayModes(
  resourceUiMeta: McpUiResourceMeta | undefined,
  appCapabilities?: McpUiAppCapabilities,
): McpUiDisplayMode[] | undefined {
  // Server content, not validated: anything but a list counts as not set.
  const modes: unknown = resourceUiMeta?.availableDisplayModes;
  return Array.isArray(modes)
    ? modes.filter(isDisplayMode)
    : appCapabilities?.availableDisplayModes;
}

/**
 * Get the display mode in which a view prefers to be first shown, if the host can apply it.
 *
 * The preference is a hint, which the host may still ignore. Apply it before
 * the view is first shown, by passing it as the initial `hostContext.displayMode`.
 *
 * @param resourceUiMeta - The UI resource's `_meta.ui`: that of the `resources/read`
 *   content item, or else that of the `resources/list` entry
 * @param hostDisplayModes - The display modes that the host offers
 * @returns `_meta.ui.preferredDisplayMode`, or `undefined` if it is not set, the
 *   host does not offer it, or the resource lists its modes without it
 *
 * @example Start the view in its preferred mode
 * ```ts source="./app-bridge.examples.ts#getPreferredDisplayMode_initialContext"
 * const availableDisplayModes: McpUiDisplayMode[] = ["inline", "fullscreen"];
 * const displayMode =
 *   getPreferredDisplayMode(resourceUiMeta, availableDisplayModes) ?? "inline";
 *
 * const bridge = new AppBridge(
 *   mcpClient,
 *   { name: "MyHost", version: "1.0.0" },
 *   { openLinks: {} },
 *   { hostContext: { displayMode, availableDisplayModes } },
 * );
 * ```
 */
export function getPreferredDisplayMode(
  resourceUiMeta: McpUiResourceMeta | undefined,
  hostDisplayModes: readonly McpUiDisplayMode[],
): McpUiDisplayMode | undefined {
  const preferred = resourceUiMeta?.preferredDisplayMode;
  if (!preferred || !hostDisplayModes.includes(preferred)) return undefined;
  const viewModes = getViewDisplayModes(resourceUiMeta);
  return !viewModes || viewModes.includes(preferred) ? preferred : undefined;
}

/**
 * Options for configuring {@link AppBridge `AppBridge`} behavior.
 *
 * @property hostContext - Optional initial host context to provide to the view
 *
 * @see `ProtocolOptions` from @modelcontextprotocol/client for available options
 * @see {@link McpUiHostContext `McpUiHostContext`} for the hostContext structure
 */
export type HostOptions = Omit<ProtocolOptions, "supportedProtocolVersions"> & {
  hostContext?: McpUiHostContext;
};

/**
 * Protocol versions supported by this AppBridge implementation.
 *
 * The SDK automatically handles version negotiation during initialization.
 * Hosts don't need to manage protocol versions manually.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = [LATEST_PROTOCOL_VERSION];

/**
 * Extra metadata passed to request handlers.
 *
 * This type represents the additional context (`BaseContext`) provided by the
 * base MCP SDK `Protocol` when handling requests.
 *
 * @internal
 */
type RequestHandlerExtra = BaseContext;

/**
 * Maps DOM-style event names to their notification `params` types.
 *
 * Used by {@link AppBridge `AppBridge`} to provide type-safe
 * `addEventListener` / `removeEventListener` and singular `on*` handler
 * support.
 */
export type AppBridgeEventMap = {
  sizechange: McpUiSizeChangedNotification["params"];
  sandboxready: McpUiSandboxProxyReadyNotification["params"];
  initialized: McpUiInitializedNotification["params"];
  requestteardown: McpUiRequestTeardownNotification["params"];
  loggingmessage: LoggingMessageNotification["params"];
};

/**
 * Host-side bridge for communicating with a single View ({@link app!App `App`}).
 *
 * `AppBridge` extends the base MCP SDK's public `Protocol` class and acts as a
 * proxy between the host application and a view running in an iframe. When a
 * separate MCP client is provided to the constructor, it automatically forwards
 * MCP server capabilities (tools, resources, prompts) to the view. It also
 * handles the Apps initialization handshake.
 *
 * ## Architecture
 *
 * **View ↔ AppBridge ↔ Host ↔ MCP Server**
 *
 * The bridge proxies requests from the view to the MCP server and forwards
 * responses back. It also sends host-initiated notifications like tool input
 * and results to the view.
 *
 * ## Lifecycle
 *
 * 1. **Create**: Instantiate `AppBridge` with MCP client and capabilities
 * 2. **Connect**: Call `connect()` with transport to establish communication
 * 3. **Wait for init**: View sends initialize request, bridge responds
 * 4. **Send data**: Call {@link sendToolInput `sendToolInput`}, {@link sendToolResult `sendToolResult`}, etc.
 * 5. **Teardown**: Call {@link teardownResource `teardownResource`} before unmounting iframe
 *
 * @example Basic usage
 * ```ts source="./app-bridge.examples.ts#AppBridge_basicUsage"
 * // Create MCP client for the server
 * const client = new Client({
 *   name: "MyHost",
 *   version: "1.0.0",
 * });
 * await client.connect(serverTransport);
 *
 * // Create bridge for the View
 * const bridge = new AppBridge(
 *   client,
 *   { name: "MyHost", version: "1.0.0" },
 *   { openLinks: {}, serverTools: {}, logging: {} },
 * );
 *
 * // Set up iframe and connect
 * const iframe = document.getElementById("app") as HTMLIFrameElement;
 * const transport = new PostMessageTransport(
 *   iframe.contentWindow!,
 *   iframe.contentWindow!,
 * );
 *
 * bridge.oninitialized = () => {
 *   console.log("View initialized");
 *   // Now safe to send tool input
 *   bridge.sendToolInput({ arguments: { location: "NYC" } });
 * };
 *
 * await bridge.connect(transport);
 * ```
 */
export class AppBridge extends Protocol<BaseContext> {
  private _appCapabilities?: McpUiAppCapabilities;
  private _hostContext: McpUiHostContext = {};
  private _appInfo?: Implementation;
  private _initializedReceived = false;
  private readonly _registeredEvents = new Set<keyof AppBridgeEventMap>();
  private readonly _events = new EventDispatcher<AppBridgeEventMap>();
  private readonly _methods = new MethodRegistry();

  // ── Handler registration with double-set protection ─────────────────
  //
  // The base SDK `Protocol` silently replaces an existing handler. The four
  // overrides below restore the v1 behaviour: a direct `setRequestHandler` /
  // `setNotificationHandler` for a method that already has a handler throws,
  // so a stray registration cannot silently replace a host's `on*` handler
  // (for example the URL allow-listing in `onopenlink`) or disconnect
  // `addEventListener` listeners. They are arrow-function class fields rather
  // than prototype methods so that `Protocol`'s constructor — which registers
  // its own ping/cancelled/progress handlers before our fields initialize —
  // hits the base implementation and skips tracking.

  /**
   * Registers a request handler. Throws if a handler for the same method has
   * already been registered — use the `on*` setter for replace semantics.
   *
   * @throws {Error} if a handler for this method is already registered.
   */
  override setRequestHandler: LegacyRequestHandlerSetter<
    Protocol<BaseContext>["setRequestHandler"]
  > = (...args: unknown[]) => {
    const [method, ...rest] = toModernArgs("request", args) ?? args;
    this._methods.claim(method as string, "setRequestHandler");
    (super.setRequestHandler as unknown as UntypedHandlerSetter).call(
      this,
      method,
      ...rest,
    );
  };

  /**
   * Registers a notification handler. Throws if a handler for the same method
   * has already been registered — use the `on*` setter (replace semantics) or
   * `addEventListener` (multi-listener) for mapped events.
   *
   * @throws {Error} if a handler for this method is already registered.
   */
  override setNotificationHandler: LegacyNotificationHandlerSetter<
    Protocol<BaseContext>["setNotificationHandler"]
  > = (...args: unknown[]) => {
    const [method, ...rest] = toModernArgs("notification", args) ?? args;
    this._methods.claim(method as string, "setNotificationHandler");
    (super.setNotificationHandler as unknown as UntypedHandlerSetter).call(
      this,
      method,
      ...rest,
    );
  };

  override removeRequestHandler: Protocol<BaseContext>["removeRequestHandler"] =
    (method: string) => {
      this._methods.release(method);
      super.removeRequestHandler(method);
    };

  override removeNotificationHandler: Protocol<BaseContext>["removeNotificationHandler"] =
    (method: string) => {
      this._methods.release(method);
      super.removeNotificationHandler(method);
    };

  /**
   * Register a request handler with replace semantics, bypassing the
   * double-set protection of {@link setRequestHandler `setRequestHandler`}.
   * Used by the `on*` request-handler setters.
   */
  protected replaceRequestHandler: Protocol<BaseContext>["setRequestHandler"] =
    (method: string, ...rest: unknown[]) => {
      this._methods.replace(method);
      (super.setRequestHandler as unknown as UntypedHandlerSetter).call(
        this,
        method,
        ...rest,
      );
    };

  /**
   * The base MCP SDK calls this hook for every standard and custom request
   * handler registration. AppBridge uses it to preserve the existing warning
   * when a View calls host methods before `ui/notifications/initialized`,
   * without adding overload-forwarding adapters around `setRequestHandler`.
   * `ui/initialize` and `ping` are exempt because they are valid before the
   * Apps-ready gate. This wraps registered callbacks, not JSON-RPC dispatch.
   *
   * @see {@link https://github.com/anthropics/claude-ai-mcp/issues/149 claude-ai-mcp#149}
   */
  protected override _wrapHandler(
    method: string,
    handler: (request: JSONRPCRequest, context: BaseContext) => Promise<Result>,
  ): (request: JSONRPCRequest, context: BaseContext) => Promise<Result> {
    const wrapped = super._wrapHandler(method, handler);
    if (method === "ui/initialize" || method === "ping") {
      return wrapped;
    }
    return async (request, context) => {
      if (!this._initializedReceived) {
        console.warn(
          `[ext-apps] AppBridge received '${method}' before ` +
            `ui/notifications/initialized. The View is calling host ` +
            `methods before completing the handshake; it should await ` +
            `app.connect() first.`,
        );
      }
      return wrapped(request, context);
    };
  }

  private readonly eventSchemas: {
    [K in keyof AppBridgeEventMap]: MethodSchema;
  } = {
    sizechange: McpUiSizeChangedNotificationSchema,
    sandboxready: McpUiSandboxProxyReadyNotificationSchema,
    initialized: McpUiInitializedNotificationSchema,
    requestteardown: McpUiRequestTeardownNotificationSchema,
    loggingmessage: LoggingMessageNotificationSchema,
  };

  protected setEventHandler<K extends keyof AppBridgeEventMap>(
    event: K,
    handler: ((params: AppBridgeEventMap[K]) => void) | undefined,
  ): void {
    this._ensureEventSlot(event);
    this._events.setHandler(event, handler);
  }

  protected getEventHandler<K extends keyof AppBridgeEventMap>(
    event: K,
  ): ((params: AppBridgeEventMap[K]) => void) | undefined {
    return this._events.getHandler(event);
  }

  addEventListener<K extends keyof AppBridgeEventMap>(
    event: K,
    handler: (params: AppBridgeEventMap[K]) => void,
  ): void {
    this._ensureEventSlot(event);
    this._events.addEventListener(event, handler);
  }

  removeEventListener<K extends keyof AppBridgeEventMap>(
    event: K,
    handler: (params: AppBridgeEventMap[K]) => void,
  ): void {
    this._events.removeEventListener(event, handler);
  }

  private _ensureEventSlot<K extends keyof AppBridgeEventMap>(event: K): void {
    if (this._registeredEvents.has(event)) return;
    const schema = this.eventSchemas[event];
    if (!schema) throw new Error(`Unknown event: ${String(event)}`);

    const dispatch = (params: AppBridgeEventMap[K]) => {
      if (event === "initialized") this._initializedReceived = true;
      this._events.dispatch(event, params);
    };

    if (event === "loggingmessage") {
      this.setNotificationHandler("notifications/message", (notification) => {
        dispatch(notification.params as AppBridgeEventMap[K]);
      });
    } else {
      this.setNotificationHandler(
        schema.shape.method.value,
        { params: schema.shape.params },
        (params) => dispatch(params as AppBridgeEventMap[K]),
      );
    }
    this._registeredEvents.add(event);
  }

  protected warnIfRequestHandlerReplaced(
    name: string,
    previous: unknown,
    next: unknown,
  ): void {
    if (previous && next) {
      console.warn(
        `[MCP Apps] ${name} handler replaced. ` +
          `Previous handler will no longer be called.`,
      );
    }
  }

  /**
   * Create a new AppBridge instance.
   *
   * @param _client - MCP client connected to the server, or `null`. When provided,
   *   {@link connect `connect`} will automatically set up forwarding of MCP requests/notifications
   *   between the View and the server. When `null`, you must register handlers
   *   manually using the {@link oncalltool `oncalltool`}, {@link onlistresources `onlistresources`}, etc. setters.
   * @param _hostInfo - Host application identification (name and version)
   * @param _hostCapabilities - Features and capabilities the host supports
   * @param options - Configuration options (`ProtocolOptions` from the base MCP SDK plus `hostContext`)
   *
   * @example With MCP client (automatic forwarding)
   * ```ts source="./app-bridge.examples.ts#AppBridge_constructor_withMcpClient"
   * const bridge = new AppBridge(
   *   mcpClient,
   *   { name: "MyHost", version: "1.0.0" },
   *   { openLinks: {}, serverTools: {}, logging: {} },
   * );
   * ```
   *
   * @example Without MCP client (manual handlers)
   * ```ts source="./app-bridge.examples.ts#AppBridge_constructor_withoutMcpClient"
   * const bridge = new AppBridge(
   *   null,
   *   { name: "MyHost", version: "1.0.0" },
   *   { openLinks: {}, serverTools: {}, logging: {} },
   * );
   * bridge.oncalltool = async (params, extra) => {
   *   // Handle tool calls manually
   *   return { content: [] };
   * };
   * ```
   */
  constructor(
    private _client: Client | null,
    private _hostInfo: Implementation,
    private _hostCapabilities: McpUiHostCapabilities,
    options?: HostOptions,
  ) {
    super(options);
    this._methods.replace("notifications/cancelled");
    this._methods.replace("notifications/progress");

    this._ensureEventSlot("initialized");

    this._hostContext = options?.hostContext || {};

    this.replaceRequestHandler(
      "ui/initialize",
      {
        params: McpUiInitializeRequestSchema.shape.params,
        result: McpUiInitializeResultSchema,
      },
      (params) => this._onAppsInitialize(params),
    );

    this.replaceRequestHandler("ping", (request, extra) => {
      this.onping?.(request.params, extra);
      return {};
    });

    // Default handler for requestDisplayMode - returns current mode from host context.
    // Hosts can override this by setting bridge.onrequestdisplaymode = ...
    this.replaceRequestHandler(
      "ui/request-display-mode",
      {
        params: McpUiRequestDisplayModeRequestSchema.shape.params,
        result: McpUiRequestDisplayModeResultSchema,
      },
      () => {
        const currentMode = this._hostContext.displayMode ?? "inline";
        return { mode: currentMode };
      },
    );
  }

  /** @internal */
  protected buildContext(ctx: BaseContext): BaseContext {
    return ctx;
  }

  /**
   * Verify that the view supports the capability required for the given request method.
   * @internal
   */
  protected assertCapabilityForMethod(_method: string): void {
    // Host-to-view requests are not capability-gated.
  }

  /**
   * Verify that a request handler is registered and supported for the given method.
   * @internal
   */
  protected assertRequestHandlerCapability(_method: string): void {
    // Host handler registration is not capability-gated.
  }

  /**
   * Verify that the host supports the capability required for the given notification method.
   * @internal
   */
  protected assertNotificationCapability(_method: string): void {
    // Host notifications are not capability-gated.
  }

  /**
   * Get the view's capabilities discovered during initialization.
   *
   * Returns the capabilities that the view advertised during its
   * initialization request. Returns `undefined` if called before
   * initialization completes.
   *
   * @returns view capabilities, or `undefined` if not yet initialized
   *
   * @example Check view capabilities after initialization
   * ```ts source="./app-bridge.examples.ts#AppBridge_getAppCapabilities_checkAfterInit"
   * bridge.oninitialized = () => {
   *   const caps = bridge.getAppCapabilities();
   *   if (caps?.tools) {
   *     console.log("View provides tools");
   *   }
   * };
   * ```
   *
   * @see {@link McpUiAppCapabilities `McpUiAppCapabilities`} for the capabilities structure
   */
  getAppCapabilities(): McpUiAppCapabilities | undefined {
    return this._appCapabilities;
  }

  /**
   * Get the view's implementation info discovered during initialization.
   *
   * Returns the view's name and version as provided in its initialization
   * request. Returns `undefined` if called before initialization completes.
   *
   * @returns view implementation info, or `undefined` if not yet initialized
   *
   * @example Log view information after initialization
   * ```ts source="./app-bridge.examples.ts#AppBridge_getAppVersion_logAfterInit"
   * bridge.oninitialized = () => {
   *   const appInfo = bridge.getAppVersion();
   *   if (appInfo) {
   *     console.log(`View: ${appInfo.name} v${appInfo.version}`);
   *   }
   * };
   * ```
   */
  getAppVersion(): Implementation | undefined {
    return this._appInfo;
  }

  /**
   * Optional handler for ping requests from the view.
   *
   * The View can send standard MCP `ping` requests to verify the connection
   * is alive. The {@link AppBridge `AppBridge`} automatically responds with an empty object, but this
   * handler allows the host to observe or log ping activity.
   *
   * Unlike the other handlers which use setters, this is a direct property
   * assignment. It is optional; if not set, pings are still handled automatically.
   *
   * @param params - Empty params object from the ping request
   * @param extra - Request metadata (abort signal, session info)
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onping_handleRequest"
   * bridge.onping = (params, extra) => {
   *   console.log("Received ping from view");
   * };
   * ```
   */
  onping?: (params: PingRequest["params"], extra: RequestHandlerExtra) => void;

  /**
   * Register a handler for size change notifications from the view.
   *
   * The view sends `ui/notifications/size-changed` when its rendered content
   * size changes, typically via `ResizeObserver`. Set this callback to dynamically
   * adjust the iframe container dimensions based on the view's content.
   *
   * Note: This is for View → Host communication. To notify the View of
   * host container dimension changes, use {@link setHostContext `setHostContext`}.
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onsizechange_handleResize"
   * bridge.onsizechange = ({ width, height }) => {
   *   if (width != null) {
   *     iframe.style.width = `${width}px`;
   *   }
   *   if (height != null) {
   *     iframe.style.height = `${height}px`;
   *   }
   * };
   * ```
   *
   * @see {@link McpUiSizeChangedNotification `McpUiSizeChangedNotification`} for the notification type
   * @see {@link app!App.sendSizeChanged `App.sendSizeChanged`} - the View method that sends these notifications
   * @deprecated Use {@link addEventListener `addEventListener("sizechange", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   */
  get onsizechange():
    | ((params: McpUiSizeChangedNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("sizechange");
  }
  set onsizechange(
    callback:
      | ((params: McpUiSizeChangedNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("sizechange", callback);
  }

  /**
   * Register a handler for sandbox proxy ready notifications.
   *
   * This is an internal callback used by web-based hosts implementing the
   * double-iframe sandbox architecture. The sandbox proxy sends
   * `ui/notifications/sandbox-proxy-ready` after it loads and is ready to receive
   * HTML content.
   *
   * When this fires, the host should call {@link sendSandboxResourceReady `sendSandboxResourceReady`} with
   * the HTML content to load into the inner sandboxed iframe.
   *
   * @example
   * ```typescript
   * bridge.onsandboxready = async () => {
   *   const resource = await mcpClient.request(
   *     { method: "resources/read", params: { uri: "ui://my-app" } }
   *   );
   *
   *   bridge.sendSandboxResourceReady({
   *     html: resource.contents[0].text,
   *     sandbox: "allow-scripts"
   *   });
   * };
   * ```
   *
   * @internal
   * @see {@link McpUiSandboxProxyReadyNotification `McpUiSandboxProxyReadyNotification`} for the notification type
   * @see {@link sendSandboxResourceReady `sendSandboxResourceReady`} for sending content to the sandbox
   * @deprecated Use {@link addEventListener `addEventListener("sandboxready", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   */
  get onsandboxready():
    | ((params: McpUiSandboxProxyReadyNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("sandboxready");
  }
  set onsandboxready(
    callback:
      | ((params: McpUiSandboxProxyReadyNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("sandboxready", callback);
  }

  /**
   * Called when the view completes initialization.
   *
   * Set this callback to be notified when the view has finished its
   * initialization handshake and is ready to receive tool input and other data.
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_oninitialized_sendToolInput"
   * bridge.oninitialized = () => {
   *   console.log("View ready");
   *   bridge.sendToolInput({ arguments: toolArgs });
   * };
   * ```
   *
   * @see {@link McpUiInitializedNotification `McpUiInitializedNotification`} for the notification type
   * @see {@link sendToolInput `sendToolInput`} for sending tool arguments to the View
   * @deprecated Use {@link addEventListener `addEventListener("initialized", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   */
  get oninitialized():
    | ((params?: McpUiInitializedNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("initialized");
  }
  set oninitialized(
    callback:
      | ((params?: McpUiInitializedNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("initialized", callback);
  }

  /**
   * Register a handler for message requests from the view.
   *
   * The view sends `ui/message` requests when it wants to add a message to
   * the host's chat interface. This enables interactive apps to communicate with
   * the user through the conversation thread.
   *
   * The handler should process the message (add it to the chat) and return a
   * result indicating success or failure. For security, the host should NOT
   * return conversation content or follow-up results to prevent information
   * leakage.
   *
   * @param callback - Handler that receives message params and returns a result
   *   - `params.role` - Message role (currently only "user" is supported)
   *   - `params.content` - Message content blocks (text, image, etc.)
   *   - `extra` - Request metadata (abort signal, session info)
   *   - Returns: `Promise<McpUiMessageResult>` with optional `isError` flag
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onmessage_logMessage"
   * bridge.onmessage = async ({ role, content }, extra) => {
   *   try {
   *     await chatManager.addMessage({ role, content, source: "app" });
   *     return {}; // Success
   *   } catch (error) {
   *     console.error("Failed to add message:", error);
   *     return { isError: true };
   *   }
   * };
   * ```
   *
   * @see {@link McpUiMessageRequest `McpUiMessageRequest`} for the request type
   * @see {@link McpUiMessageResult `McpUiMessageResult`} for the result type
   */
  private _onmessage?: (
    params: McpUiMessageRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<McpUiMessageResult>;
  get onmessage() {
    return this._onmessage;
  }
  set onmessage(
    callback:
      | ((
          params: McpUiMessageRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<McpUiMessageResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced("onmessage", this._onmessage, callback);
    this._onmessage = callback;
    this.replaceRequestHandler(
      "ui/message",
      {
        params: McpUiMessageRequestSchema.shape.params,
        result: McpUiMessageResultSchema,
      },
      async (params, extra) => {
        if (!this._onmessage) throw new Error("No onmessage handler set");
        return this._onmessage(params, extra);
      },
    );
  }

  /**
   * Register a handler for external link requests from the view.
   *
   * The view sends `ui/open-link` requests when it wants to open an external
   * URL in the host's default browser. The handler should validate the URL and
   * open it according to the host's security policy and user preferences.
   *
   * The host MAY:
   * - Show a confirmation dialog before opening
   * - Block URLs based on a security policy or allowlist
   * - Log the request for audit purposes
   * - Reject the request entirely
   *
   * @param callback - Handler that receives URL params and returns a result
   *   - `params.url` - URL to open in the host's browser
   *   - `extra` - Request metadata (abort signal, session info)
   *   - Returns: `Promise<McpUiOpenLinkResult>` with optional `isError` flag
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onopenlink_handleRequest"
   * bridge.onopenlink = async ({ url }, extra) => {
   *   if (!isAllowedDomain(url)) {
   *     console.warn("Blocked external link:", url);
   *     return { isError: true };
   *   }
   *
   *   const confirmed = await showDialog({
   *     message: `Open external link?\n${url}`,
   *     buttons: ["Open", "Cancel"],
   *   });
   *
   *   if (confirmed) {
   *     window.open(url, "_blank", "noopener,noreferrer");
   *     return {};
   *   }
   *
   *   return { isError: true };
   * };
   * ```
   *
   * @see {@link McpUiOpenLinkRequest `McpUiOpenLinkRequest`} for the request type
   * @see {@link McpUiOpenLinkResult `McpUiOpenLinkResult`} for the result type
   */
  private _onopenlink?: (
    params: McpUiOpenLinkRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<McpUiOpenLinkResult>;
  get onopenlink() {
    return this._onopenlink;
  }
  set onopenlink(
    callback:
      | ((
          params: McpUiOpenLinkRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<McpUiOpenLinkResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced("onopenlink", this._onopenlink, callback);
    this._onopenlink = callback;
    this.replaceRequestHandler(
      "ui/open-link",
      {
        params: McpUiOpenLinkRequestSchema.shape.params,
        result: McpUiOpenLinkResultSchema,
      },
      async (params, extra) => {
        if (!this._onopenlink) throw new Error("No onopenlink handler set");
        return this._onopenlink(params, extra);
      },
    );
  }

  /**
   * Register a handler for file download requests from the View.
   *
   * The View sends `ui/download-file` requests when the user wants to
   * download a file. The params contain an array of MCP resource content
   * items — either `EmbeddedResource` (inline data) or `ResourceLink`
   * (URI the host can fetch). The host should show a confirmation dialog
   * and then trigger the download.
   *
   * @param callback - Handler that receives download params and returns a result
   *   - `params.contents` - Array of `EmbeddedResource` or `ResourceLink` items
   *   - `extra` - Request metadata (abort signal, session info)
   *   - Returns: `Promise<McpUiDownloadFileResult>` with optional `isError` flag
   *
   * @example
   * ```ts
   * bridge.ondownloadfile = async ({ contents }, extra) => {
   *   for (const item of contents) {
   *     if (item.type === "resource") {
   *       // EmbeddedResource — inline content
   *       const res = item.resource;
   *       const blob = res.blob
   *         ? new Blob([Uint8Array.from(atob(res.blob), c => c.charCodeAt(0))], { type: res.mimeType })
   *         : new Blob([res.text ?? ""], { type: res.mimeType });
   *       const url = URL.createObjectURL(blob);
   *       const link = document.createElement("a");
   *       link.href = url;
   *       link.download = res.uri.split("/").pop() ?? "download";
   *       link.click();
   *       URL.revokeObjectURL(url);
   *     } else if (item.type === "resource_link") {
   *       // ResourceLink — host fetches or opens directly
   *       window.open(item.uri, "_blank");
   *     }
   *   }
   *   return {};
   * };
   * ```
   *
   * @see {@link McpUiDownloadFileRequest `McpUiDownloadFileRequest`} for the request type
   * @see {@link McpUiDownloadFileResult `McpUiDownloadFileResult`} for the result type
   */
  private _ondownloadfile?: (
    params: McpUiDownloadFileRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<McpUiDownloadFileResult>;
  get ondownloadfile() {
    return this._ondownloadfile;
  }
  set ondownloadfile(
    callback:
      | ((
          params: McpUiDownloadFileRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<McpUiDownloadFileResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "ondownloadfile",
      this._ondownloadfile,
      callback,
    );
    this._ondownloadfile = callback;
    this.replaceRequestHandler(
      "ui/download-file",
      {
        params: McpUiDownloadFileRequestSchema.shape.params,
        result: McpUiDownloadFileResultSchema,
      },
      async (params, extra) => {
        if (!this._ondownloadfile)
          throw new Error("No ondownloadfile handler set");
        return this._ondownloadfile(params, extra);
      },
    );
  }

  /**
   * Register a handler for app-initiated teardown request notifications from the view.
   *
   * The view sends `ui/notifications/request-teardown` when it wants the host to tear it down.
   * If the host decides to proceed, it should send
   * `ui/resource-teardown` (via {@link teardownResource `teardownResource`}) to allow
   * the view to perform gracefull termination, then unmount the iframe after the view responds.
   *
   * @example
   * ```typescript
   * bridge.onrequestteardown = async (params) => {
   *   console.log("App requested teardown");
   *   // Initiate teardown to allow the app to persist unsaved state
   *   // Alternatively, the callback can early return to prevent teardown
   *   await bridge.teardownResource({});
   *   // Now safe to unmount the iframe
   *   iframe.remove();
   * };
   * ```
   *
   * @see {@link McpUiRequestTeardownNotification `McpUiRequestTeardownNotification`} for the notification type
   * @see {@link teardownResource `teardownResource`} for initiating teardown
   * @deprecated Use {@link addEventListener `addEventListener("requestteardown", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   */
  get onrequestteardown():
    | ((params: McpUiRequestTeardownNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("requestteardown");
  }
  set onrequestteardown(
    callback:
      | ((params: McpUiRequestTeardownNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("requestteardown", callback);
  }

  /**
   * Register a handler for display mode change requests from the view.
   *
   * The view sends `ui/request-display-mode` requests when it wants to change
   * its display mode (e.g., from "inline" to "fullscreen"). The handler should
   * check if the requested mode is in `availableDisplayModes` from the host context,
   * update the display mode if supported, and return the actual mode that was set.
   *
   * If the requested mode is not available, the handler should return the current
   * display mode instead.
   *
   * By default, `AppBridge` returns the current `displayMode` from host context (or "inline").
   * Setting this property replaces that default behavior.
   *
   * @param callback - Handler that receives the requested mode and returns the actual mode set
   *   - `params.mode` - The display mode being requested ("inline" | "fullscreen" | "pip")
   *   - `extra` - Request metadata (abort signal, session info)
   *   - Returns: `Promise<McpUiRequestDisplayModeResult>` with the actual mode set
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onrequestdisplaymode_handleRequest"
   * bridge.onrequestdisplaymode = async ({ mode }, extra) => {
   *   if (availableDisplayModes.includes(mode)) {
   *     currentDisplayMode = mode;
   *   }
   *   return { mode: currentDisplayMode };
   * };
   * ```
   *
   * @see {@link McpUiRequestDisplayModeRequest `McpUiRequestDisplayModeRequest`} for the request type
   * @see {@link McpUiRequestDisplayModeResult `McpUiRequestDisplayModeResult`} for the result type
   */
  private _onrequestdisplaymode?: (
    params: McpUiRequestDisplayModeRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<McpUiRequestDisplayModeResult>;
  get onrequestdisplaymode() {
    return this._onrequestdisplaymode;
  }
  set onrequestdisplaymode(
    callback:
      | ((
          params: McpUiRequestDisplayModeRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<McpUiRequestDisplayModeResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "onrequestdisplaymode",
      this._onrequestdisplaymode,
      callback,
    );
    this._onrequestdisplaymode = callback;
    this.replaceRequestHandler(
      "ui/request-display-mode",
      {
        params: McpUiRequestDisplayModeRequestSchema.shape.params,
        result: McpUiRequestDisplayModeResultSchema,
      },
      async (params, extra) => {
        if (!this._onrequestdisplaymode)
          throw new Error("No onrequestdisplaymode handler set");
        return this._onrequestdisplaymode(params, extra);
      },
    );
  }

  /**
   * Register a handler for logging messages from the view.
   *
   * The view sends standard MCP `notifications/message` (logging) notifications
   * to report debugging information, errors, warnings, and other telemetry to the
   * host. The host can display these in a console, log them to a file, or send
   * them to a monitoring service.
   *
   * This uses the standard MCP logging notification format, not a UI-specific
   * message type.
   *
   * The handler receives `LoggingMessageNotification["params"]`:
   *   - `level` — "debug" | "info" | "notice" | "warning" | "error" | "critical" | "alert" | "emergency"
   *   - `logger` — optional logger name/identifier
   *   - `data` — log message and optional structured data
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onloggingmessage_handleLog"
   * bridge.onloggingmessage = ({ level, logger, data }) => {
   *   console[level === "error" ? "error" : "log"](
   *     `[${logger ?? "View"}] ${level.toUpperCase()}:`,
   *     data,
   *   );
   * };
   * ```
   * @deprecated Use {@link addEventListener `addEventListener("loggingmessage", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   */
  get onloggingmessage():
    | ((params: LoggingMessageNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("loggingmessage");
  }
  set onloggingmessage(
    callback:
      | ((params: LoggingMessageNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("loggingmessage", callback);
  }

  /**
   * Register a handler for model context updates from the view.
   *
   * The view sends `ui/update-model-context` requests to update the Host's
   * model context. Each request overwrites the previous context stored by the view.
   * Unlike logging messages, context updates are intended to be available to
   * the model in future turns. Unlike messages, context updates do not trigger follow-ups.
   *
   * The host will typically defer sending the context to the model until the
   * next user message (including `ui/message`), and will only send the last
   * update received.
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onupdatemodelcontext_storeContext"
   * bridge.onupdatemodelcontext = async (
   *   { content, structuredContent },
   *   extra,
   * ) => {
   *   // Store the context snapshot for inclusion in the next model request
   *   modelContextManager.update({ content, structuredContent });
   *   return {};
   * };
   * ```
   *
   * @see {@link McpUiUpdateModelContextRequest `McpUiUpdateModelContextRequest`} for the request type
   */
  private _onupdatemodelcontext?: (
    params: McpUiUpdateModelContextRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<EmptyResult>;
  get onupdatemodelcontext() {
    return this._onupdatemodelcontext;
  }
  set onupdatemodelcontext(
    callback:
      | ((
          params: McpUiUpdateModelContextRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<EmptyResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "onupdatemodelcontext",
      this._onupdatemodelcontext,
      callback,
    );
    this._onupdatemodelcontext = callback;
    this.replaceRequestHandler(
      "ui/update-model-context",
      {
        params: McpUiUpdateModelContextRequestSchema.shape.params,
        result: EmptyResultSchema,
      },
      async (params, extra) => {
        if (!this._onupdatemodelcontext)
          throw new Error("No onupdatemodelcontext handler set");
        return this._onupdatemodelcontext(params, extra);
      },
    );
  }

  /**
   * Register a handler for view state saves from the view.
   *
   * The view sends `ui/set-view-state` requests to save state that it wants
   * back the next time it is rendered. Each request replaces the saved state as
   * a whole, and `null` clears it. The host picks the storage key, and resolves
   * only once the state is stored so that it survives both a reload of the view
   * and a reload of the host.
   *
   * Throw to refuse a save: a `ProtocolError` with
   * `ProtocolErrorCode.InvalidParams` (`-32602`) for a state that cannot or
   * will not be stored as given. An error with no JSON-RPC `code` of its own
   * reaches the view as `-32603`, which says that the state cannot be stored
   * now, without its message. The bridge itself refuses a state larger than `maxBytes`, and any save
   * when the capability is `readOnly` or was not advertised. The handler gets
   * the state as JSON holds it, which is what the bridge measured.
   *
   * Read the saved state before constructing the bridge: advertise
   * `viewState` in the host capabilities and pass the state (or `null`) as
   * `viewState` in the initial host context. The bridge sends both or neither,
   * so leave the state out if the read failed.
   * Saves are not echoed to the view: {@link setHostContext `setHostContext`}
   * never sends `viewState`. The bridge keeps the state of the last successful
   * save and hands it back if the view initializes again.
   *
   * The handler is called for one save at a time, in the order received. Saves
   * that arrive while one is in progress are coalesced: only the newest of them
   * is passed to the handler, and they all get its outcome. The handler must
   * settle: later saves, and a later `ui/initialize`, wait for it.
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onsetviewstate_store"
   * bridge.onsetviewstate = async ({ state }) => {
   *   // The host derives the key (user, server, View instance), never the View.
   *   // An error from put() reaches the View as -32603: try again later
   *   await savedStateStore.put(viewInstanceKey, state);
   *   return {};
   * };
   * ```
   *
   * @see {@link McpUiSetViewStateRequest `McpUiSetViewStateRequest`} for the request type
   * @see {@link McpUiSetViewStateResult `McpUiSetViewStateResult`} for the result type
   * @see {@link app!App.setViewState `App.setViewState`} - the View method that sends these requests
   */
  private _onsetviewstate?: (
    params: McpUiSetViewStateRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<McpUiSetViewStateResult>;
  /** The save that the handler is working on, if any. */
  private _viewStateWrite?: Promise<McpUiSetViewStateResult>;
  /** The newest save that arrived during that one; it runs next. */
  private _viewStateWaiting?: {
    params: McpUiSetViewStateRequest["params"];
    extra: RequestHandlerExtra;
    write: Promise<McpUiSetViewStateResult>;
  };

  /** The capability, if the host has both advertised it and read the saved state. */
  private get _viewStateCapability() {
    return this._hostContext.viewState === undefined
      ? undefined
      : this._hostCapabilities.viewState;
  }

  /**
   * Refuses, before it is queued, a save that would never be stored.
   * @returns the state as JSON holds it, which is what was measured
   */
  private _acceptedViewState(
    state: McpUiSetViewStateRequest["params"]["state"],
  ): McpUiSetViewStateRequest["params"]["state"] {
    const capability = this._viewStateCapability;
    if (!capability) {
      throw new ProtocolError(
        ProtocolErrorCode.MethodNotFound,
        "View state is not supported",
      );
    }
    if (capability.readOnly) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "View state is read-only",
      );
    }
    if (state === null) return null;
    // A state that arrives over `postMessage` is a structured clone, and can
    // hold what JSON cannot (an `ArrayBuffer`, a `Map`, a `BigInt`...). What
    // is measured must be what is stored, so the JSON form is both.
    // The size that the spec defines: `JSON.stringify` serializes as RFC 8785
    // Section 3.2.2 specifies.
    let json: string | undefined;
    try {
      json = stringifyWithin(state, capability.maxBytes);
    } catch {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "View state is not JSON",
      );
    }
    if (json === undefined) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "View state too large",
      );
    }
    return JSON.parse(json);
  }

  /** Calls the handler for one save, and keeps the state if it succeeds. */
  private _writeViewState(
    params: McpUiSetViewStateRequest["params"],
    extra: RequestHandlerExtra,
  ): Promise<McpUiSetViewStateResult> {
    const write = (async () => {
      if (!this._onsetviewstate)
        throw new Error("No onsetviewstate handler set");
      let result;
      try {
        result = await this._onsetviewstate(params, extra);
      } catch (error: any) {
        if (error?.code <= -32000) throw error; // A refusal meant for the view
        // Anything else (a quota `DOMException`...) can name the storage key
        console.error("[ext-apps] onsetviewstate failed:", error);
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          "Storage unavailable",
        );
      }
      // Not echoed to the view, but kept for the next `ui/initialize` on
      // this bridge (for example when the view's document is reloaded).
      this._hostContext = { ...this._hostContext, viewState: params.state };
      return result;
    })();
    this._viewStateWrite = write;
    const settled = () => {
      // With a save waiting, this stays set until that save starts.
      if (this._viewStateWrite === write && !this._viewStateWaiting) {
        this._viewStateWrite = undefined;
      }
    };
    write.then(settled, settled);
    return write;
  }
  get onsetviewstate() {
    return this._onsetviewstate;
  }
  set onsetviewstate(
    callback:
      | ((
          params: McpUiSetViewStateRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<McpUiSetViewStateResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "onsetviewstate",
      this._onsetviewstate,
      callback,
    );
    this._onsetviewstate = callback;
    this.replaceRequestHandler(
      "ui/set-view-state",
      {
        params: McpUiSetViewStateRequestSchema.shape.params,
        result: McpUiSetViewStateResultSchema,
      },
      (params, extra) => {
        params = { ...params, state: this._acceptedViewState(params.state) };
        // One save at a time, in the order received: the host's store may be
        // slow, and a later save must not be overtaken by an earlier one.
        if (!this._viewStateWrite) return this._writeViewState(params, extra);
        // A save is in progress. Only the newest of those that arrive
        // meanwhile is stored, and they all get the outcome of that one.
        const waiting = this._viewStateWaiting;
        if (waiting) {
          waiting.params = params;
          waiting.extra = extra;
          return waiting.write;
        }
        const next = { params, extra } as NonNullable<
          typeof this._viewStateWaiting
        >;
        const ignore = () => {};
        next.write = this._viewStateWrite.then(ignore, ignore).then(() => {
          this._viewStateWaiting = undefined;
          return this._writeViewState(next.params, next.extra);
        });
        this._viewStateWaiting = next;
        return next.write;
      },
    );
  }

  /**
   * Register a handler for tool call requests from the view.
   *
   * The view sends `tools/call` requests to execute MCP server tools. This
   * handler allows the host to intercept and process these requests, typically
   * by forwarding them to the MCP server.
   *
   * @param callback - Handler that receives tool call params and returns a
   *   `CallToolResult`
   *   - `params` - Tool call parameters (name and arguments)
   *   - `extra` - Request metadata (abort signal, session info)
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_oncalltool_forwardToServer"
   * bridge.oncalltool = async (params, extra) => {
   *   return mcpClient.request(
   *     { method: "tools/call", params },
   *     { signal: extra.mcpReq.signal },
   *   );
   * };
   * ```
   *
   * @see `CallToolRequest` from @modelcontextprotocol/client for the request type
   * @see `CallToolResult` from @modelcontextprotocol/client for the result type
   */
  private _oncalltool?: (
    params: CallToolRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<CallToolResult>;
  get oncalltool() {
    return this._oncalltool;
  }
  set oncalltool(
    callback:
      | ((
          params: CallToolRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<CallToolResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced("oncalltool", this._oncalltool, callback);
    this._oncalltool = callback;
    this.replaceRequestHandler("tools/call", async (request, extra) => {
      if (!this._oncalltool) throw new Error("No oncalltool handler set");
      return this._oncalltool(request.params, extra);
    });
  }

  /**
   * Register a handler for LLM sampling requests from the view.
   *
   * The view sends standard MCP `sampling/createMessage` requests to obtain
   * LLM completions via the host's model connection. The host has full
   * discretion over which model to use and SHOULD apply rate limiting,
   * cost controls, and user approval (human-in-the-loop) before sampling.
   *
   * Hosts that register this handler SHOULD advertise `sampling` (and
   * `sampling.tools` if tool-calling is supported) in
   * {@link McpUiHostCapabilities `McpUiHostCapabilities`}.
   *
   * @param callback - Handler that receives `CreateMessageRequest` params and
   *   returns a `CreateMessageResult` (or `CreateMessageResultWithTools` when
   *   `params.tools` was provided)
   *   - `params` - Standard MCP sampling params (messages, maxTokens, tools, etc.)
   *   - `extra` - Request metadata (abort signal, session info)
   *
   * @example Forward to your LLM provider
   * ```ts source="./app-bridge.examples.ts#AppBridge_oncreatesamplingmessage_forwardToLlm"
   * bridge.oncreatesamplingmessage = async (params, extra) => {
   *   // Apply rate limiting, user approval, cost controls here
   *   return await myLlmProvider.complete(params, {
   *     signal: extra.mcpReq.signal,
   *   });
   * };
   * ```
   *
   * @see `CreateMessageRequest` from @modelcontextprotocol/client for the request type
   * @see `CreateMessageResult` / `CreateMessageResultWithTools` from @modelcontextprotocol/client for result types
   */
  private _oncreatesamplingmessage?: (
    params: CreateMessageRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<CreateMessageResult | CreateMessageResultWithTools>;
  get oncreatesamplingmessage() {
    return this._oncreatesamplingmessage;
  }
  set oncreatesamplingmessage(
    callback:
      | ((
          params: CreateMessageRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<CreateMessageResult | CreateMessageResultWithTools>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "oncreatesamplingmessage",
      this._oncreatesamplingmessage,
      callback,
    );
    this._oncreatesamplingmessage = callback;
    this.replaceRequestHandler(
      "sampling/createMessage",
      async (request, extra) => {
        if (!this._oncreatesamplingmessage) {
          throw new Error("No oncreatesamplingmessage handler set");
        }
        return this._oncreatesamplingmessage(request.params, extra);
      },
    );
  }

  /**
   * Notify the view that the MCP server's tool list has changed.
   *
   * The host sends `notifications/tools/list_changed` to the view when it
   * receives this notification from the MCP server. This allows the view
   * to refresh its tool cache or UI accordingly.
   *
   * @param params - Optional notification params (typically empty)
   *
   * @example
   * ```typescript
   * // In your MCP client notification handler:
   * mcpClient.setNotificationHandler("notifications/tools/list_changed", () => {
   *   bridge.sendToolListChanged();
   * });
   * ```
   *
   * @see `ToolListChangedNotification` from @modelcontextprotocol/client for the notification type
   */
  sendToolListChanged(params: ToolListChangedNotification["params"] = {}) {
    return this.notification({
      method: "notifications/tools/list_changed" as const,
      params,
    });
  }

  /**
   * Register a handler for list resources requests from the view.
   *
   * The view sends `resources/list` requests to enumerate available MCP
   * resources. This handler allows the host to intercept and process these
   * requests, typically by forwarding them to the MCP server.
   *
   * @param callback - Handler that receives list params and returns a
   *   `ListResourcesResult`
   *   - `params` - Request params (may include cursor for pagination)
   *   - `extra` - Request metadata (abort signal, session info)
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onlistresources_returnResources"
   * bridge.onlistresources = async (params, extra) => {
   *   return mcpClient.request(
   *     { method: "resources/list", params },
   *     { signal: extra.mcpReq.signal },
   *   );
   * };
   * ```
   *
   * @see `ListResourcesRequest` from @modelcontextprotocol/client for the request type
   * @see `ListResourcesResult` from @modelcontextprotocol/client for the result type
   */
  private _onlistresources?: (
    params: ListResourcesRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<ListResourcesResult>;
  get onlistresources() {
    return this._onlistresources;
  }
  set onlistresources(
    callback:
      | ((
          params: ListResourcesRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<ListResourcesResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "onlistresources",
      this._onlistresources,
      callback,
    );
    this._onlistresources = callback;
    this.replaceRequestHandler("resources/list", async (request, extra) => {
      if (!this._onlistresources)
        throw new Error("No onlistresources handler set");
      return this._onlistresources(request.params, extra);
    });
  }

  /**
   * Register a handler for list resource templates requests from the view.
   *
   * The view sends `resources/templates/list` requests to enumerate available
   * MCP resource templates. This handler allows the host to intercept and process
   * these requests, typically by forwarding them to the MCP server.
   *
   * @param callback - Handler that receives list params and returns a
   *   `ListResourceTemplatesResult`
   *   - `params` - Request params (may include cursor for pagination)
   *   - `extra` - Request metadata (abort signal, session info)
   *
   * @example
   * ```typescript
   * bridge.onlistresourcetemplates = async (params, extra) => {
   *   return mcpClient.request(
   *     { method: "resources/templates/list", params },
   *     { signal: extra.mcpReq.signal }
   *   );
   * };
   * ```
   *
   * @see `ListResourceTemplatesRequest` from @modelcontextprotocol/client for the request type
   * @see `ListResourceTemplatesResult` from @modelcontextprotocol/client for the result type
   */
  private _onlistresourcetemplates?: (
    params: ListResourceTemplatesRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<ListResourceTemplatesResult>;
  get onlistresourcetemplates() {
    return this._onlistresourcetemplates;
  }
  set onlistresourcetemplates(
    callback:
      | ((
          params: ListResourceTemplatesRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<ListResourceTemplatesResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "onlistresourcetemplates",
      this._onlistresourcetemplates,
      callback,
    );
    this._onlistresourcetemplates = callback;
    this.replaceRequestHandler(
      "resources/templates/list",
      async (request, extra) => {
        if (!this._onlistresourcetemplates)
          throw new Error("No onlistresourcetemplates handler set");
        return this._onlistresourcetemplates(request.params, extra);
      },
    );
  }

  /**
   * Register a handler for read resource requests from the view.
   *
   * The view sends `resources/read` requests to retrieve the contents of an
   * MCP resource. This handler allows the host to intercept and process these
   * requests, typically by forwarding them to the MCP server.
   *
   * @param callback - Handler that receives read params and returns a
   *   `ReadResourceResult`
   *   - `params` - Read parameters including the resource URI
   *   - `extra` - Request metadata (abort signal, session info)
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onreadresource_returnResource"
   * bridge.onreadresource = async (params, extra) => {
   *   return mcpClient.request(
   *     { method: "resources/read", params },
   *     { signal: extra.mcpReq.signal },
   *   );
   * };
   * ```
   *
   * @see `ReadResourceRequest` from @modelcontextprotocol/client for the request type
   * @see `ReadResourceResult` from @modelcontextprotocol/client for the result type
   */
  private _onreadresource?: (
    params: ReadResourceRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<ReadResourceResult>;
  get onreadresource() {
    return this._onreadresource;
  }
  set onreadresource(
    callback:
      | ((
          params: ReadResourceRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<ReadResourceResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "onreadresource",
      this._onreadresource,
      callback,
    );
    this._onreadresource = callback;
    this.replaceRequestHandler("resources/read", async (request, extra) => {
      if (!this._onreadresource)
        throw new Error("No onreadresource handler set");
      return this._onreadresource(request.params, extra);
    });
  }

  /**
   * Notify the view that the MCP server's resource list has changed.
   *
   * The host sends `notifications/resources/list_changed` to the view when it
   * receives this notification from the MCP server. This allows the view
   * to refresh its resource cache or UI accordingly.
   *
   * @param params - Optional notification params (typically empty)
   *
   * @example
   * ```typescript
   * // In your MCP client notification handler:
   * mcpClient.setNotificationHandler("notifications/resources/list_changed", () => {
   *   bridge.sendResourceListChanged();
   * });
   * ```
   *
   * @see `ResourceListChangedNotification` from @modelcontextprotocol/client for the notification type
   */
  sendResourceListChanged(
    params: ResourceListChangedNotification["params"] = {},
  ) {
    return this.notification({
      method: "notifications/resources/list_changed" as const,
      params,
    });
  }

  /**
   * Register a handler for list prompts requests from the view.
   *
   * The view sends `prompts/list` requests to enumerate available MCP
   * prompts. This handler allows the host to intercept and process these
   * requests, typically by forwarding them to the MCP server.
   *
   * @param callback - Handler that receives list params and returns a
   *   `ListPromptsResult`
   *   - `params` - Request params (may include cursor for pagination)
   *   - `extra` - Request metadata (abort signal, session info)
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_onlistprompts_returnPrompts"
   * bridge.onlistprompts = async (params, extra) => {
   *   return mcpClient.request(
   *     { method: "prompts/list", params },
   *     { signal: extra.mcpReq.signal },
   *   );
   * };
   * ```
   *
   * @see `ListPromptsRequest` from @modelcontextprotocol/client for the request type
   * @see `ListPromptsResult` from @modelcontextprotocol/client for the result type
   */
  private _onlistprompts?: (
    params: ListPromptsRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<ListPromptsResult>;
  get onlistprompts() {
    return this._onlistprompts;
  }
  set onlistprompts(
    callback:
      | ((
          params: ListPromptsRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<ListPromptsResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "onlistprompts",
      this._onlistprompts,
      callback,
    );
    this._onlistprompts = callback;
    this.replaceRequestHandler("prompts/list", async (request, extra) => {
      if (!this._onlistprompts) throw new Error("No onlistprompts handler set");
      return this._onlistprompts(request.params, extra);
    });
  }

  /**
   * Notify the view that the MCP server's prompt list has changed.
   *
   * The host sends `notifications/prompts/list_changed` to the view when it
   * receives this notification from the MCP server. This allows the view
   * to refresh its prompt cache or UI accordingly.
   *
   * @param params - Optional notification params (typically empty)
   *
   * @example
   * ```typescript
   * // In your MCP client notification handler:
   * mcpClient.setNotificationHandler("notifications/prompts/list_changed", () => {
   *   bridge.sendPromptListChanged();
   * });
   * ```
   *
   * @see `PromptListChangedNotification` from @modelcontextprotocol/client for the notification type
   */
  sendPromptListChanged(params: PromptListChangedNotification["params"] = {}) {
    return this.notification({
      method: "notifications/prompts/list_changed" as const,
      params,
    });
  }

  /**
   * Get the host capabilities passed to the constructor.
   *
   * @returns Host capabilities object
   *
   * @see {@link McpUiHostCapabilities `McpUiHostCapabilities`} for the capabilities structure
   */
  getCapabilities(): McpUiHostCapabilities {
    return this._hostCapabilities;
  }

  /**
   * Handle the ui/initialize request from the guest.
   * @internal
   */
  private async _onAppsInitialize(
    params: McpUiInitializeRequest["params"],
  ): Promise<McpUiInitializeResult> {
    const requestedVersion = params.protocolVersion;

    if (this._appInfo !== undefined) {
      console.warn(
        "[ext-apps] AppBridge received a second ui/initialize. The View may " +
          "be double-mounting (e.g. React StrictMode in dev) without closing " +
          "the previous App instance. Responding normally; the latest " +
          "appInfo/appCapabilities replace the previous values.",
      );
    }

    this._appCapabilities = params.appCapabilities;
    this._appInfo = params.appInfo;

    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(
      requestedVersion,
    )
      ? requestedVersion
      : LATEST_PROTOCOL_VERSION;

    // A view that reloads during a save must get the state that is stored.
    while (this._viewStateWrite) {
      await (this._viewStateWaiting?.write ?? this._viewStateWrite).catch(
        () => {},
      );
    }

    let hostCapabilities = this.getCapabilities();
    let hostContext = this._hostContext;
    if (!this._viewStateCapability) {
      // Both or neither: a view must not overwrite state that it has not seen.
      hostCapabilities = withoutViewState(hostCapabilities);
      hostContext = withoutViewState(hostContext);
    }

    return {
      protocolVersion,
      hostCapabilities,
      hostInfo: this._hostInfo,
      hostContext,
    };
  }

  /**
   * Update the host context and notify the view of changes.
   *
   * Compares fields present in the new context with the current context and sends a
   * `ui/notifications/host-context-changed` notification containing only fields
   * that have been added or modified. If no fields have changed, no notification is sent.
   * The new context fully replaces the internal state.
   *
   * Common use cases include notifying the view when:
   * - Theme changes (light/dark mode toggle)
   * - Viewport size changes (window resize)
   * - Display mode changes (inline/fullscreen)
   * - Locale or timezone changes
   *
   * @param hostContext - The complete new host context state
   *
   * @example Update theme when user toggles dark mode
   * ```ts source="./app-bridge.examples.ts#AppBridge_setHostContext_updateTheme"
   * bridge.setHostContext({ theme: "dark" });
   * ```
   *
   * @example Update multiple context fields
   * ```ts source="./app-bridge.examples.ts#AppBridge_setHostContext_updateMultiple"
   * bridge.setHostContext({
   *   theme: "dark",
   *   containerDimensions: { maxHeight: 600, width: 800 },
   * });
   * ```
   *
   * @see {@link McpUiHostContext `McpUiHostContext`} for the context structure
   * @see {@link McpUiHostContextChangedNotification `McpUiHostContextChangedNotification`} for the notification type
   */
  setHostContext(hostContext: McpUiHostContext) {
    const changes: McpUiHostContext = {};
    let hasChanges = false;
    // Saved view state is sent only in the `ui/initialize` result. After that,
    // the bridge's copy follows the view's saves, not the caller's context.
    if (this._appInfo === undefined && hostContext.viewState !== undefined) {
      const { viewState } = hostContext;
      this._hostContext = { ...this._hostContext, viewState };
    }
    hostContext = { ...hostContext, viewState: this._hostContext.viewState };
    for (const key of Object.keys(hostContext) as Array<
      keyof McpUiHostContext
    >) {
      if (key === "viewState") continue; // The bridge's own copy, set above
      const oldValue = this._hostContext[key];
      const newValue = hostContext[key];
      if (deepEqual(oldValue, newValue)) {
        continue;
      }
      changes[key] = newValue as any;
      hasChanges = true;
    }
    if (hasChanges) {
      this._hostContext = hostContext;
      this.sendHostContextChange(changes);
    }
  }

  /**
   * Low-level method to notify the view of host context changes.
   *
   * Most hosts should use {@link setHostContext `setHostContext`} instead, which automatically
   * detects changes and calls this method with only the modified fields.
   * Use this directly only when you need fine-grained control over change detection.
   *
   * @param params - The context fields that have changed (partial update)
   */
  sendHostContextChange(
    params: McpUiHostContextChangedNotification["params"],
  ): Promise<void> | void {
    return this.notification({
      method: "ui/notifications/host-context-changed" as const,
      params: withoutViewState(params),
    });
  }

  /**
   * Send complete tool arguments to the view.
   *
   * The host MUST send this notification after the View completes initialization
   * (after {@link oninitialized `oninitialized`} callback fires) and complete tool arguments become available.
   * This notification is sent exactly once and is required before {@link sendToolResult `sendToolResult`}.
   *
   * @param params - Complete tool call arguments
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_sendToolInput_afterInit"
   * bridge.oninitialized = () => {
   *   bridge.sendToolInput({
   *     arguments: { location: "New York", units: "metric" },
   *   });
   * };
   * ```
   *
   * @see {@link McpUiToolInputNotification `McpUiToolInputNotification`} for the notification type
   * @see {@link oninitialized `oninitialized`} for the initialization callback
   * @see {@link sendToolResult `sendToolResult`} for sending results after execution
   */
  sendToolInput(params: McpUiToolInputNotification["params"]) {
    return this.notification({
      method: "ui/notifications/tool-input" as const,
      params,
    });
  }

  /**
   * Send streaming partial tool arguments to the view.
   *
   * The host MAY send this notification zero or more times while tool arguments
   * are being streamed, before {@link sendToolInput `sendToolInput`} is called with complete
   * arguments. This enables progressive rendering of tool arguments in the
   * view.
   *
   * The arguments represent best-effort recovery of incomplete JSON. views
   * SHOULD handle missing or changing fields gracefully between notifications.
   *
   * @param params - Partial tool call arguments (may be incomplete)
   *
   * @example Stream partial arguments as they arrive
   * ```ts source="./app-bridge.examples.ts#AppBridge_sendToolInputPartial_streaming"
   * // As streaming progresses...
   * bridge.sendToolInputPartial({ arguments: { loc: "N" } });
   * bridge.sendToolInputPartial({ arguments: { location: "New" } });
   * bridge.sendToolInputPartial({ arguments: { location: "New York" } });
   *
   * // When complete, send final input
   * bridge.sendToolInput({
   *   arguments: { location: "New York", units: "metric" },
   * });
   * ```
   *
   * @see {@link McpUiToolInputPartialNotification `McpUiToolInputPartialNotification`} for the notification type
   * @see {@link sendToolInput `sendToolInput`} for sending complete arguments
   */
  sendToolInputPartial(params: McpUiToolInputPartialNotification["params"]) {
    return this.notification({
      method: "ui/notifications/tool-input-partial" as const,
      params,
    });
  }

  /**
   * Send tool execution result to the view.
   *
   * The host MUST send this notification when tool execution completes successfully,
   * provided the view is still displayed. If the view was closed before execution
   * completes, the host MAY skip this notification. This must be sent after
   * {@link sendToolInput `sendToolInput`}.
   *
   * @param params - Standard MCP tool execution result
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_sendToolResult_afterExecution"
   * const result = await mcpClient.request({
   *   method: "tools/call",
   *   params: { name: "get_weather", arguments: args },
   * });
   * bridge.sendToolResult(result);
   * ```
   *
   * @see {@link McpUiToolResultNotification `McpUiToolResultNotification`} for the notification type
   * @see {@link sendToolInput `sendToolInput`} for sending tool arguments before results
   */
  sendToolResult(params: McpUiToolResultNotification["params"]) {
    return this.notification({
      method: "ui/notifications/tool-result" as const,
      params,
    });
  }

  /**
   * Notify the view that tool execution was cancelled.
   *
   * The host MUST send this notification if tool execution was cancelled for any
   * reason, including user action, sampling error, classifier intervention, or
   * any other interruption. This allows the view to update its state and
   * display appropriate feedback to the user.
   *
   * @param params - Cancellation details object
   *   - `reason`: Human-readable explanation for why the tool was cancelled
   *
   * @example User-initiated cancellation
   * ```ts source="./app-bridge.examples.ts#AppBridge_sendToolCancelled_userInitiated"
   * // User clicked "Cancel" button
   * bridge.sendToolCancelled({ reason: "User cancelled the operation" });
   * ```
   *
   * @example System-level cancellation
   * ```ts source="./app-bridge.examples.ts#AppBridge_sendToolCancelled_systemLevel"
   * // Sampling error or timeout
   * bridge.sendToolCancelled({ reason: "Request timeout after 30 seconds" });
   *
   * // Classifier intervention
   * bridge.sendToolCancelled({ reason: "Content policy violation detected" });
   * ```
   *
   * @see {@link McpUiToolCancelledNotification `McpUiToolCancelledNotification`} for the notification type
   * @see {@link sendToolResult `sendToolResult`} for sending successful results
   * @see {@link sendToolInput `sendToolInput`} for sending tool arguments
   */
  sendToolCancelled(params: McpUiToolCancelledNotification["params"]) {
    return this.notification({
      method: "ui/notifications/tool-cancelled" as const,
      params,
    });
  }

  /**
   * Send HTML resource to the sandbox proxy for secure loading.
   *
   * This is an internal method used by web-based hosts implementing the
   * double-iframe sandbox architecture. After the sandbox proxy signals readiness
   * via `ui/notifications/sandbox-proxy-ready`, the host sends this notification
   * with the HTML content to load.
   *
   * @param params - HTML content and sandbox configuration:
   *   - `html`: The HTML content to load into the sandboxed iframe
   *   - `sandbox`: Optional sandbox attribute value (e.g., "allow-scripts")
   *
   * @internal
   * @see {@link onsandboxready `onsandboxready`} for handling the sandbox proxy ready notification
   */
  sendSandboxResourceReady(
    params: McpUiSandboxResourceReadyNotification["params"],
  ) {
    return this.notification({
      method: "ui/notifications/sandbox-resource-ready" as const,
      params,
    });
  }

  /**
   * Request graceful shutdown of the view.
   *
   * The host MUST send this request before tearing down the UI resource (before
   * unmounting the iframe). This gives the view an opportunity to save state,
   * cancel pending operations, or show confirmation dialogs.
   *
   * The host SHOULD wait for the response before unmounting to prevent data loss.
   *
   * @param params - Empty params object
   * @param options - Request options (timeout, etc.)
   * @returns Promise resolving when view confirms readiness for teardown
   *
   * @example
   * ```ts source="./app-bridge.examples.ts#AppBridge_teardownResource_gracefulShutdown"
   * try {
   *   await bridge.teardownResource({});
   *   // View is ready, safe to unmount iframe
   *   iframe.remove();
   * } catch (error) {
   *   console.error("Teardown failed:", error);
   * }
   * ```
   */
  teardownResource(
    params: McpUiResourceTeardownRequest["params"],
    options?: RequestOptions,
  ) {
    return this.request(
      {
        method: "ui/resource-teardown" as const,
        params,
      },
      McpUiResourceTeardownResultSchema,
      options,
    );
  }

  /** @deprecated Use {@link teardownResource `teardownResource`} instead */
  sendResourceTeardown: AppBridge["teardownResource"] = this.teardownResource;

  /**
   * Call a tool on the view.
   *
   * Sends a `tools/call` request to the view and returns the result.
   *
   * @param params - Tool call parameters (name and arguments)
   * @param options - Request options (timeout, abort signal, etc.)
   * @returns Promise resolving to the tool call result
   */
  callTool(params: CallToolRequest["params"], options?: RequestOptions) {
    return this.request({ method: "tools/call", params }, options);
  }

  /**
   * List tools available on the view.
   *
   * Sends a `tools/list` request to the view and returns the result.
   *
   * @param params - List tools parameters (may include cursor for pagination)
   * @param options - Request options (timeout, abort signal, etc.)
   * @returns Promise resolving to the list of tools
   */
  listTools(params: ListToolsRequest["params"], options?: RequestOptions) {
    return this.request({ method: "tools/list", params }, options);
  }

  /**
   * Connect to the view via transport and optionally set up message forwarding.
   *
   * This method establishes the transport connection. If an MCP client was passed
   * to the constructor, it also automatically sets up request/notification forwarding
   * based on the MCP server's capabilities, proxying the following to the view:
   * - Tools (tools/call, notifications/tools/list_changed)
   * - Resources (resources/list, resources/read, resources/templates/list, notifications/resources/list_changed)
   * - Prompts (prompts/list, notifications/prompts/list_changed)
   *
   * If no client was passed to the constructor, no automatic forwarding is set up
   * and you must register handlers manually using the {@link oncalltool `oncalltool`}, {@link onlistresources `onlistresources`},
   * etc. setters.
   *
   * After calling connect, wait for the {@link oninitialized `oninitialized`} callback before sending
   * tool input and other data to the View.
   *
   * @param transport - Transport layer (typically {@link PostMessageTransport `PostMessageTransport`})
   * @returns Promise resolving when connection is established
   *
   * @throws {Error} If a client was passed but server capabilities are not available.
   *   This occurs when connect() is called before the MCP client has completed its
   *   initialization with the server. Ensure `await client.connect()` completes
   *   before calling `bridge.connect()`.
   *
   * @example With MCP client (automatic forwarding)
   * ```ts source="./app-bridge.examples.ts#AppBridge_connect_withMcpClient"
   * const bridge = new AppBridge(mcpClient, hostInfo, capabilities);
   * const transport = new PostMessageTransport(
   *   iframe.contentWindow!,
   *   iframe.contentWindow!,
   * );
   *
   * bridge.oninitialized = () => {
   *   console.log("View ready");
   *   bridge.sendToolInput({ arguments: toolArgs });
   * };
   *
   * await bridge.connect(transport);
   * ```
   *
   * @example Without MCP client (manual handlers)
   * ```ts source="./app-bridge.examples.ts#AppBridge_connect_withoutMcpClient"
   * const bridge = new AppBridge(null, hostInfo, capabilities);
   *
   * // Register handlers manually
   * bridge.oncalltool = async (params, extra) => {
   *   // Custom tool call handling
   *   return { content: [] };
   * };
   *
   * await bridge.connect(transport);
   * ```
   */
  async connect(transport: Transport) {
    if (this.transport) {
      throw new Error(
        "AppBridge is already connected. Call close() before connecting again.",
      );
    }
    this._initializedReceived = false;
    if (this._client) {
      // When a client was passed to the constructor, automatically forward
      // MCP requests/notifications between the view and the server
      const serverCapabilities = this._client.getServerCapabilities();
      if (!serverCapabilities) {
        throw new Error("Client server capabilities not available");
      }

      if (serverCapabilities.tools) {
        this.oncalltool = async (params, extra) => {
          return this._client!.request(
            { method: "tools/call", params },
            { signal: extra.mcpReq.signal },
          );
        };
        if (serverCapabilities.tools.listChanged) {
          this._client.setNotificationHandler(
            "notifications/tools/list_changed",
            (n) => this.sendToolListChanged(n.params),
          );
        }
      }
      if (serverCapabilities.resources) {
        this.onlistresources = async (params, extra) => {
          return this._client!.request(
            { method: "resources/list", params },
            { signal: extra.mcpReq.signal },
          );
        };
        this.onlistresourcetemplates = async (params, extra) => {
          return this._client!.request(
            { method: "resources/templates/list", params },
            { signal: extra.mcpReq.signal },
          );
        };
        this.onreadresource = async (params, extra) => {
          return this._client!.request(
            { method: "resources/read", params },
            { signal: extra.mcpReq.signal },
          );
        };
        if (serverCapabilities.resources.listChanged) {
          this._client.setNotificationHandler(
            "notifications/resources/list_changed",
            (n) => this.sendResourceListChanged(n.params),
          );
        }
      }
      if (serverCapabilities.prompts) {
        this.onlistprompts = async (params, extra) => {
          return this._client!.request(
            { method: "prompts/list", params },
            { signal: extra.mcpReq.signal },
          );
        };
        if (serverCapabilities.prompts.listChanged) {
          this._client.setNotificationHandler(
            "notifications/prompts/list_changed",
            (n) => this.sendPromptListChanged(n.params),
          );
        }
      }
    }

    // Protocol.connect only wires the transport — no MCP handshake happens on
    // the iframe channel. The View drives ui/initialize;
    // ui/notifications/initialized remains the public View-ready signal.
    return super.connect(transport);
  }
}

function deepEqual(a: any, b: any): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
