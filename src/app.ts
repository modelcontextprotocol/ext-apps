import {
  Protocol,
  type BaseContext,
  type ProtocolOptions,
  type RequestOptions,
  type CallToolRequest,
  type CallToolResult,
  type CreateMessageRequest,
  type CreateMessageResult,
  type CreateMessageResultWithTools,
  type Implementation,
  type ListResourcesRequest,
  type ListResourcesResult,
  type ListToolsRequest,
  type ListToolsResult,
  type LoggingMessageNotification,
  type ReadResourceRequest,
  type ReadResourceResult,
  type Tool,
  type ToolAnnotations,
  type ToolListChangedNotification,
  type Transport,
} from "@modelcontextprotocol/client";
import { EmptyResultSchema } from "@modelcontextprotocol/core";
export { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from "./constants.js";
import { EXTENSION_ID } from "./constants.js";
import { EventDispatcher, MethodRegistry } from "./events.js";
import {
  toModernArgs,
  type LegacyNotificationHandlerSetter,
  type LegacyRequestHandlerSetter,
} from "./legacy-handlers.js";
export type {
  LegacyMethodSchema,
  LegacyNotificationHandler,
  LegacyNotificationHandlerSetter,
  LegacyRequestHandler,
  LegacyRequestHandlerExtra,
  LegacyRequestHandlerSetter,
} from "./legacy-handlers.js";
export { EventDispatcher } from "./events.js";

import { PostMessageTransport } from "./message-transport.js";
import {
  callToolResultText,
  getWebMcpConsumer,
  getWebMcpModelContext,
  isPlainObject,
  ownWebMcpTools,
  parseWebMcpResult,
  toMcpTool,
  webMcpErrorMessage,
  webMcpExecuteInput,
  type WebMcpConsumer,
  type WebMcpModelContext,
} from "./webmcp.js";
import {
  LATEST_PROTOCOL_VERSION,
  McpUiAppCapabilities,
  McpUiUpdateModelContextRequest,
  McpUiSetViewStateRequest,
  McpUiSetViewStateResultSchema,
  McpUiHostCapabilities,
  McpUiHostContext,
  McpUiHostContextChangedNotification,
  McpUiHostContextChangedNotificationSchema,
  McpUiInitializedNotification,
  McpUiInitializeRequest,
  McpUiInitializeResultSchema,
  McpUiMessageRequest,
  McpUiMessageResultSchema,
  McpUiOpenLinkRequest,
  McpUiOpenLinkResultSchema,
  McpUiDownloadFileRequest,
  McpUiDownloadFileResultSchema,
  McpUiResourceTeardownRequest,
  McpUiResourceTeardownRequestSchema,
  McpUiResourceTeardownResult,
  McpUiResourceTeardownResultSchema,
  McpUiRequestTeardownNotification,
  McpUiSizeChangedNotification,
  McpUiToolCancelledNotification,
  McpUiToolCancelledNotificationSchema,
  McpUiToolInputNotification,
  McpUiToolInputNotificationSchema,
  McpUiToolInputPartialNotification,
  McpUiToolInputPartialNotificationSchema,
  McpUiToolResultNotification,
  McpUiToolResultNotificationSchema,
  McpUiToolResultMetaSchema,
  McpUiRequestDisplayModeRequest,
  McpUiRequestDisplayModeResultSchema,
} from "./types.js";
import {
  StandardSchemaV1,
  standardSchemaToJsonSchema,
  validateStandardSchema,
} from "./standard-schema.js";
import { config, type ZodLiteral, type ZodObject, type ZodType } from "zod/v4";

type UntypedHandlerSetter = (this: unknown, ...args: unknown[]) => void;

type MethodSchema = ZodObject<{
  method: ZodLiteral<string>;
  params: ZodType;
}>;

/**
 * How old a tool result was when the host sent it, in milliseconds.
 *
 * About 0 for a live result, more when the host re-sends one that it kept, for
 * example after a page reload. `undefined` means that the age is unknown,
 * because the host does not send it: do not take that for a live result.
 *
 * @param result - Params of a `toolresult` event
 *
 * @example
 * ```ts source="./app.examples.ts#getToolResultAgeMs_showAge"
 * app.addEventListener("toolresult", (result) => {
 *   const ageMs = getToolResultAgeMs(result);
 *   if (ageMs !== undefined) showFetchedAt(new Date(Date.now() - ageMs));
 * });
 * ```
 *
 * @see {@link McpUiToolResultMeta `McpUiToolResultMeta`} for the metadata it reads
 */
export function getToolResultAgeMs(
  result: Pick<McpUiToolResultNotification["params"], "_meta">,
): number | undefined {
  return McpUiToolResultMetaSchema.safeParse(result._meta?.[EXTENSION_ID]).data
    ?.resultAgeMs;
}

function mergeAppCapabilities(
  base: McpUiAppCapabilities,
  additional: McpUiAppCapabilities,
): McpUiAppCapabilities {
  const result = { ...base, ...additional };
  if (additional.experimental !== undefined) {
    result.experimental = {
      ...base.experimental,
      ...additional.experimental,
    };
  }
  if (additional.tools !== undefined) {
    result.tools = { ...base.tools, ...additional.tools };
  }
  return result;
}

export type {
  StandardSchemaV1,
  StandardSchemaWithJSON,
} from "./standard-schema.js";

export { PostMessageTransport } from "./message-transport.js";
export * from "./types.js";
export {
  applyHostStyleVariables,
  applyHostFonts,
  getDocumentTheme,
  applyDocumentTheme,
} from "./styles.js";

/**
 * Options for configuring {@link App `App`} behavior.
 *
 * Extends `ProtocolOptions` from the base MCP SDK with `App`-specific configuration.
 *
 * @see `ProtocolOptions` from @modelcontextprotocol/client for inherited options
 */
export type AppOptions = Omit<ProtocolOptions, "supportedProtocolVersions"> & {
  /**
   * Automatically report size changes to the host using `ResizeObserver`.
   *
   * When enabled, the {@link App `App`} monitors `document.body` and `document.documentElement`
   * for size changes and automatically sends `ui/notifications/size-changed`
   * notifications to the host.
   *
   * @default true
   */
  autoResize?: boolean;
  /**
   * Throw on detected misuse instead of logging a console warning.
   *
   * Currently this affects calling host-bound methods (e.g.
   * {@link App.callServerTool `callServerTool`}, {@link App.sendMessage `sendMessage`})
   * before {@link App.connect `connect`} has completed the `ui/initialize`
   * handshake. With `strict: false` (default) a `console.warn` is emitted;
   * with `strict: true` an `Error` is thrown.
   *
   * @remarks Throwing will become the default in a future release.
   * @default false
   */
  strict?: boolean;
  /**
   * Allow code paths that require CSP `unsafe-eval` (e.g. `new Function()`).
   *
   * Views typically run under a strict CSP without `unsafe-eval`. Zod's JIT
   * object parser uses `new Function()` and throws on the first message parse
   * under such a policy. By default (`allowUnsafeEval: false`) the
   * {@link App `App`} constructor sets `z.config({ jitless: true })` so the
   * SDK works out of the box under the spec's default CSP. Set
   * `allowUnsafeEval: true` to skip that and keep the faster JIT path when
   * the host's CSP permits `unsafe-eval`.
   *
   * @default false
   */
  allowUnsafeEval?: boolean;
  /**
   * Bridge tools between the Apps SDK and
   * [WebMCP](https://webmachinelearning.github.io/webmcp/), in both
   * directions:
   *
   * - tools registered with {@link App.registerTool `registerTool`} are
   *   mirrored into `document.modelContext` when the document provides one,
   *   so WebMCP-enabled hosts discover them without speaking the Apps
   *   `tools/list` channel (the `tools/list` / `tools/call` wire path is
   *   unaffected either way);
   * - tools the page registered on `document.modelContext` are served over
   *   the Apps `tools/list` / `tools/call` channel, so WebMCP-authored Views
   *   work on MCP Apps hosts that do not provide WebMCP themselves. Tools
   *   registered with {@link App.registerTool `registerTool`} win on name
   *   collisions, and tools the {@link App `App`} itself mirrored into
   *   WebMCP are never echoed back.
   *
   * Pass `false` to disable the bridge.
   *
   * @default true
   */
  webMcpBridge?: boolean;
};

type RequestHandlerExtra = BaseContext;

/**
 * Result of an app-registered tool callback. When `Out` is provided,
 * `structuredContent` is required and typed (unless `isError: true`).
 */
export type AppToolResult<
  Out extends StandardSchemaV1 | undefined = undefined,
> = Out extends StandardSchemaV1
  ?
      | (CallToolResult & {
          structuredContent: StandardSchemaV1.InferOutput<Out>;
          isError?: false;
        })
      | (CallToolResult & { isError: true })
  : CallToolResult;

/**
 * Callback for an app-registered tool. When `In` is provided, `args` is the
 * validated/parsed input; when `In` is `undefined`, the callback receives only
 * `extra`. When `Out` is provided, the return's `structuredContent` is typed.
 *
 * Mirrors `ToolCallback` from `@modelcontextprotocol/server` but is
 * parameterized over {@link StandardSchemaV1} instead of zod, so any
 * Standard-Schema-compatible library (Zod, ArkType, Valibot, …) can be used.
 */
export type AppToolCallback<
  In extends StandardSchemaV1 | undefined = undefined,
  Out extends StandardSchemaV1 | undefined = undefined,
> = In extends StandardSchemaV1
  ? (
      args: StandardSchemaV1.InferOutput<In>,
      extra: RequestHandlerExtra,
    ) => AppToolResult<Out> | Promise<AppToolResult<Out>>
  : (
      extra: RequestHandlerExtra,
    ) => AppToolResult<Out> | Promise<AppToolResult<Out>>;

/**
 * Handle returned by {@link App.registerTool}. Mirrors `RegisteredTool` from
 * `@modelcontextprotocol/server` but stores
 * {@link StandardSchemaV1} schemas.
 */
export type RegisteredAppTool = {
  title?: string;
  description?: string;
  inputSchema?: StandardSchemaV1;
  outputSchema?: StandardSchemaV1;
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
  enabled: boolean;
  enable(): void;
  disable(): void;
  remove(): void;
  update(updates: Partial<Omit<RegisteredAppTool, "update">>): void;
  /** @internal */
  handler: (
    args: unknown,
    extra: RequestHandlerExtra,
  ) => Promise<CallToolResult>;
};

/**
 * Maps DOM-style event names to their notification `params` types.
 *
 * Used by {@link App `App`} and its composed {@link EventDispatcher} to
 * provide type-safe `addEventListener` / `removeEventListener` and singular
 * `on*` handler support.
 */
export type AppEventMap = {
  toolinput: McpUiToolInputNotification["params"];
  toolinputpartial: McpUiToolInputPartialNotification["params"];
  toolresult: McpUiToolResultNotification["params"];
  toolcancelled: McpUiToolCancelledNotification["params"];
  hostcontextchanged: McpUiHostContextChangedNotification["params"];
};

/**
 * Main class for MCP Apps to communicate with their host.
 *
 * The `App` class provides a framework-agnostic way to build interactive MCP Apps
 * that run inside host applications. It extends the base MCP SDK's public
 * `Protocol` class, composes an {@link EventDispatcher}, and adds the Apps
 * handshake, lifecycle, and high-level APIs.
 *
 * ## Architecture
 *
 * Views (Apps) act as MCP clients connecting to the host via {@link PostMessageTransport `PostMessageTransport`}.
 * The host proxies requests to the actual MCP server and forwards
 * responses back to the App.
 *
 * ## Lifecycle
 *
 * 1. **Create**: Instantiate App with info and capabilities
 * 2. **Connect**: Call `connect()` to establish transport and perform handshake
 * 3. **Interactive**: Send requests, receive notifications, call tools
 * 4. **Teardown**: Host sends teardown request before unmounting
 *
 * ## Protocol and event methods
 *
 * From the base MCP SDK's `Protocol`, `App` provides:
 * - `setRequestHandler()` - Register handlers for requests from host
 * - `setNotificationHandler()` - Register handlers for notifications from host
 *
 * From its composed {@link EventDispatcher}, `App` also provides:
 * - `addEventListener()` - Append a listener for a notification event (multi-listener)
 * - `removeEventListener()` - Remove a previously added listener
 *
 * ## Notification Setters (DOM-model `on*` handlers)
 *
 * For common notifications, the `App` class provides getter/setter properties
 * that follow DOM-model replace semantics (like `el.onclick`):
 * - `ontoolinput` - Complete tool arguments from host
 * - `ontoolinputpartial` - Streaming partial tool arguments
 * - `ontoolresult` - Tool execution results
 * - `ontoolcancelled` - Tool execution was cancelled by user or host
 * - `onhostcontextchanged` - Host context changes (theme, locale, etc.)
 *
 * Assigning replaces the previous handler; assigning `undefined` clears it.
 * Use `addEventListener` to attach multiple listeners without replacing.
 *
 * @example Basic usage with PostMessageTransport
 * ```ts source="./app.examples.ts#App_basicUsage"
 * const app = new App(
 *   { name: "WeatherApp", version: "1.0.0" },
 *   {}, // capabilities
 * );
 *
 * // Register handlers before connecting to ensure no notifications are missed
 * app.ontoolinput = (params) => {
 *   console.log("Tool arguments:", params.arguments);
 * };
 *
 * await app.connect();
 * ```
 */
export class App extends Protocol<BaseContext> {
  private _hostCapabilities?: McpUiHostCapabilities;
  private _hostInfo?: Implementation;
  private _hostContext?: McpUiHostContext;
  /** Counts calls to {@link setViewState `setViewState`}, so that answers arriving out of order can be told apart. */
  private _viewStateSaves = 0;
  /** Number of the newest save that succeeded; 0 until one has. */
  private _lastStoredViewStateSave = 0;
  private _registeredTools: { [name: string]: RegisteredAppTool } = {};
  private readonly _webMcpMirrors = new Map<string, AbortController>();
  private _webMcpCallCount = 0;
  private _webMcpWatched?: { consumer: WebMcpConsumer; listener: () => void };
  private _initializedSent = false;
  private readonly _registeredEvents = new Set<keyof AppEventMap>();
  private readonly _events = new EventDispatcher<AppEventMap>();
  private readonly _methods = new MethodRegistry();

  // ── Handler registration with double-set protection ─────────────────
  //
  // The base SDK `Protocol` silently replaces an existing handler. The four
  // overrides below restore the v1 behaviour: a direct `setRequestHandler` /
  // `setNotificationHandler` for a method that already has a handler throws,
  // so a stray registration cannot silently disconnect `on*` handlers or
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
   * Warn if a host-bound method is called before {@link connect `connect`} has
   * completed the `ui/initialize` → `ui/notifications/initialized` handshake.
   *
   * Calling these methods early can race the handshake on strict hosts and
   * leave the iframe permanently hidden. See
   * {@link https://github.com/anthropics/claude-ai-mcp/issues/61 claude-ai-mcp#61} /
   * {@link https://github.com/anthropics/claude-ai-mcp/issues/149 #149}.
   *
   * @remarks This will become a thrown `Error` in a future minor release.
   */
  private _assertInitialized(method: string): void {
    if (this._initializedSent) return;
    const msg =
      `[ext-apps] App.${method}() called before connect() completed the ` +
      `ui/initialize handshake. Await app.connect() before calling this ` +
      `method, or move data loading to an ontoolresult handler.`;
    if (this.options?.strict) {
      throw new Error(msg);
    }
    // TODO(next-minor): make `strict: true` the default.
    console.warn(`${msg}. This will throw in a future release.`);
  }

  private readonly eventSchemas: {
    [K in keyof AppEventMap]: MethodSchema;
  } = {
    toolinput: McpUiToolInputNotificationSchema,
    toolinputpartial: McpUiToolInputPartialNotificationSchema,
    toolresult: McpUiToolResultNotificationSchema,
    toolcancelled: McpUiToolCancelledNotificationSchema,
    hostcontextchanged: McpUiHostContextChangedNotificationSchema,
  };

  /**
   * Events the host typically sends once, shortly after the handshake.
   * Registering a handler for one of these *after* {@link connect `connect`}
   * resolves risks missing the notification entirely.
   */
  private static readonly ONE_SHOT_EVENTS: ReadonlySet<keyof AppEventMap> =
    new Set(["toolinput", "toolinputpartial", "toolresult", "toolcancelled"]);

  /**
   * One-shot events that have had at least one handler registered (via `on*`
   * setter or `addEventListener`) at any point. Once an event is in this set,
   * subsequent late registrations are not flagged — only the *first* handler
   * matters for the missed-notification race, and re-registration (e.g. React
   * `useEffect` cleanup → re-add on dep change) is a legitimate pattern.
   */
  private readonly _everHadListener = new Set<keyof AppEventMap>();

  /**
   * Warn (or throw under `strict`) when the *first* handler for a one-shot
   * event is registered after the `ui/initialize` → `ui/notifications/initialized`
   * handshake has completed. The host may have already fired the notification
   * by then. Subsequent registrations for the same event are not flagged.
   *
   * Mirrors {@link _assertInitialized `_assertInitialized`} (the outbound-side guard).
   */
  private _assertHandlerTiming(event: keyof AppEventMap): void {
    if (!App.ONE_SHOT_EVENTS.has(event) || this._everHadListener.has(event)) {
      return;
    }
    this._everHadListener.add(event);
    if (!this._initializedSent) return;
    const msg =
      `[ext-apps] "${String(event)}" handler registered after connect() ` +
      `completed the ui/initialize handshake. The host may have already sent ` +
      `this notification. Register handlers before calling app.connect().`;
    if (this.options?.strict) {
      throw new Error(msg);
    }
    console.warn(msg);
  }

  protected setEventHandler<K extends keyof AppEventMap>(
    event: K,
    handler: ((params: AppEventMap[K]) => void) | undefined,
  ): void {
    if (handler) this._assertHandlerTiming(event);
    this._ensureEventSlot(event);
    this._events.setHandler(event, handler);
  }

  addEventListener<K extends keyof AppEventMap>(
    event: K,
    handler: (params: AppEventMap[K]) => void,
  ): void {
    this._assertHandlerTiming(event);
    this._ensureEventSlot(event);
    this._events.addEventListener(event, handler);
  }

  removeEventListener<K extends keyof AppEventMap>(
    event: K,
    handler: (params: AppEventMap[K]) => void,
  ): void {
    this._events.removeEventListener(event, handler);
  }

  private _ensureEventSlot<K extends keyof AppEventMap>(event: K): void {
    if (this._registeredEvents.has(event)) return;
    const schema = this.eventSchemas[event];
    if (!schema) throw new Error(`Unknown event: ${String(event)}`);
    this.setNotificationHandler(
      schema.shape.method.value,
      { params: schema.shape.params },
      (params) => {
        const eventParams = params as AppEventMap[K];
        if (event === "hostcontextchanged") {
          this._hostContext = { ...this._hostContext, ...eventParams };
        }
        this._events.dispatch(event, eventParams);
      },
    );
    this._registeredEvents.add(event);
  }

  protected getEventHandler<K extends keyof AppEventMap>(
    event: K,
  ): ((params: AppEventMap[K]) => void) | undefined {
    return this._events.getHandler(event);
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
   * Create a new MCP App instance.
   *
   * @param _appInfo - App identification (name and version)
   * @param _appCapabilities - Features and capabilities this app provides
   * @param options - Configuration options including `autoResize` behavior
   *
   * @example
   * ```ts source="./app.examples.ts#App_constructor_basic"
   * const app = new App(
   *   { name: "MyApp", version: "1.0.0" },
   *   { tools: { listChanged: true } }, // capabilities
   *   { autoResize: true }, // options
   * );
   * ```
   */
  constructor(
    private _appInfo: Implementation,
    private _appCapabilities: McpUiAppCapabilities = {},
    private options: AppOptions = { autoResize: true },
  ) {
    super(options);
    // Claim the handlers the base Protocol constructor installed so a direct
    // setNotificationHandler cannot silently replace them either.
    this._methods.replace("notifications/cancelled");
    this._methods.replace("notifications/progress");

    if (!options.allowUnsafeEval) {
      config({ jitless: true });
    }

    this.replaceRequestHandler("ping", (request) => {
      console.log("Received ping:", request.params);
      return {};
    });

    // Eagerly register hostcontextchanged so the owner-side context merge runs
    // even if the user never assigns a handler or adds a listener.
    this.setEventHandler("hostcontextchanged", undefined);
  }

  /** @internal */
  protected buildContext(ctx: BaseContext): BaseContext {
    return ctx;
  }

  private registerAppCapabilities(capabilities: McpUiAppCapabilities): void {
    if (this.transport) {
      throw new Error(
        "Cannot register capabilities after transport is established",
      );
    }
    this._appCapabilities = mergeAppCapabilities(
      this._appCapabilities,
      capabilities,
    );
  }

  registerTool<
    OutputArgs extends undefined | StandardSchemaV1 = undefined,
    InputArgs extends undefined | StandardSchemaV1 = undefined,
  >(
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema?: InputArgs;
      outputSchema?: OutputArgs;
      annotations?: ToolAnnotations;
      _meta?: Record<string, unknown>;
    },
    cb: AppToolCallback<InputArgs, OutputArgs>,
  ): RegisteredAppTool {
    if (this._registeredTools[name]) {
      throw new Error(`Tool ${name} is already registered`);
    }
    const app = this;
    const notify = () => {
      if (app._initializedSent && app._appCapabilities.tools?.listChanged) {
        void app.sendToolListChanged();
      }
      app.syncWebMcpMirror(name);
    };
    // Arity is fixed at registration time even if inputSchema is later
    // update()d, since cb's signature can't change.
    const cbTakesArgs = config.inputSchema !== undefined;
    const registeredTool: RegisteredAppTool = {
      title: config.title,
      description: config.description,
      inputSchema: config.inputSchema,
      outputSchema: config.outputSchema,
      annotations: config.annotations,
      _meta: config._meta,
      enabled: true,
      enable(): void {
        this.enabled = true;
        notify();
      },
      disable(): void {
        this.enabled = false;
        notify();
      },
      update(updates) {
        Object.assign(this, updates);
        notify();
      },
      remove() {
        if (app._registeredTools[name] !== registeredTool) return;
        delete app._registeredTools[name];
        notify();
      },
      handler: async (rawArgs, extra) => {
        if (!registeredTool.enabled) {
          throw new Error(`Tool ${name} is disabled`);
        }
        let result: CallToolResult;
        if (cbTakesArgs) {
          const schema = registeredTool.inputSchema;
          const parsedArgs = schema
            ? await validateStandardSchema(
                schema,
                rawArgs ?? {},
                `Invalid input for tool ${name}: `,
              )
            : (rawArgs ?? {});
          result = await (
            cb as AppToolCallback<StandardSchemaV1, StandardSchemaV1>
          )(parsedArgs, extra);
        } else {
          result = await (cb as AppToolCallback<undefined, StandardSchemaV1>)(
            extra,
          );
        }
        if (registeredTool.outputSchema && !result.isError) {
          result.structuredContent = (await validateStandardSchema(
            registeredTool.outputSchema,
            result.structuredContent,
            `Invalid output for tool ${name}: `,
          )) as CallToolResult["structuredContent"];
        }
        return result;
      },
    };

    this._registeredTools[name] = registeredTool;

    // Auto-register tools capability so setRequestHandler's capability check
    // passes. Mirrors McpServer.registerTool behavior — callers shouldn't need
    // to declare { tools: {} } in the constructor just to use registerTool.
    // Only do this pre-connect; post-connect the capability was already
    // advertised (or wasn't) and can't change.
    if (!this._appCapabilities.tools && !this.transport) {
      this.registerAppCapabilities({ tools: { listChanged: true } });
    }

    this.ensureToolHandlersInitialized();
    notify();
    return registeredTool;
  }

  private _toolHandlersInitialized = false;
  private ensureToolHandlersInitialized(): void {
    if (this._toolHandlersInitialized) {
      return;
    }
    this._toolHandlersInitialized = true;

    this.oncalltool = async (params, extra) => {
      const tool = this._registeredTools[params.name];
      if (tool) {
        return tool.handler(params.arguments, extra);
      }
      const bridged = await this.callWebMcpBridgedTool(
        params,
        extra.mcpReq.signal,
      );
      if (bridged) {
        return bridged;
      }
      throw new Error(`Tool ${params.name} not found`);
    };
    this.onlisttools = async (_params, _extra) => {
      const tools: Tool[] = await Promise.all(
        Object.entries(this._registeredTools)
          .filter(([_, tool]) => tool.enabled)
          .map(async ([name, tool]) => {
            const result: Tool = {
              name,
              title: tool.title,
              description: tool.description,
              inputSchema: (tool.inputSchema
                ? await standardSchemaToJsonSchema(tool.inputSchema, "input")
                : {
                    type: "object" as const,
                    properties: {},
                  }) as Tool["inputSchema"],
            };
            // outputSchema is optional in core MCP — only emit when the app
            // provided one, otherwise hosts would assume structuredContent.
            if (tool.outputSchema) {
              result.outputSchema = (await standardSchemaToJsonSchema(
                tool.outputSchema,
                "output",
              )) as Tool["outputSchema"];
            }
            if (tool.annotations) {
              result.annotations = tool.annotations;
            }
            if (tool._meta) {
              result._meta = tool._meta;
            }
            return result;
          }),
      );
      tools.push(...(await this.listWebMcpBridgedTools()));
      return { tools };
    };
  }

  /**
   * The page's own WebMCP (`document.modelContext`) tools as MCP `Tool`s,
   * ready to serve over `tools/list`. Tools registered with
   * {@link App.registerTool `registerTool`} shadow same-named entries — which
   * also keeps the mirrors this App itself registered into WebMCP from being
   * echoed back.
   */
  private async listWebMcpBridgedTools(): Promise<Tool[]> {
    if (this.options?.webMcpBridge === false) return [];
    const consumer = getWebMcpConsumer();
    if (!consumer) return [];
    try {
      return (await ownWebMcpTools(consumer)).flatMap((descriptor) => {
        const tool = toMcpTool(descriptor);
        return tool && !this._registeredTools[tool.name]
          ? [tool as unknown as Tool]
          : [];
      });
    } catch {
      return []; // A broken model context must not take down tools/list.
    }
  }

  /**
   * Execute a `tools/call` against the page's own WebMCP tools, or
   * `undefined` when the tool is not served that way (so the caller reports
   * "not found"). A failing execution is a `CallToolResult` with
   * `isError: true`, not a thrown error.
   */
  private async callWebMcpBridgedTool(
    params: CallToolRequest["params"],
    signal?: AbortSignal,
  ): Promise<CallToolResult | undefined> {
    if (this.options?.webMcpBridge === false) return undefined;
    if (this._registeredTools[params.name]) return undefined;
    const consumer = getWebMcpConsumer();
    if (!consumer) return undefined;

    let frameTools, found;
    try {
      frameTools = await ownWebMcpTools(consumer);
      // Names map through toMcpTool unchanged, so match on the raw name and
      // convert only the match (validating it serves as a listed tool).
      found = frameTools.find((descriptor) => {
        try {
          return descriptor.name === params.name;
        } catch {
          return false;
        }
      });
      if (!found || !toMcpTool(found)) return undefined;
    } catch {
      return undefined;
    }

    try {
      const value = parseWebMcpResult(
        await consumer.executeTool(
          found,
          webMcpExecuteInput(frameTools, params.arguments ?? {}),
          { signal },
        ),
      );
      return {
        content: [],
        structuredContent: (isPlainObject(value)
          ? value
          : { result: value }) as CallToolResult["structuredContent"],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: webMcpErrorMessage(error) }],
        isError: true,
      };
    }
  }

  /**
   * Bring the `document.modelContext` (WebMCP) mirror of the tool registered
   * under `name` in line with its current state: (re-)registered while
   * present and enabled, unregistered otherwise. A no-op when the document
   * provides no model context — the tool is still served over `tools/list` —
   * or when {@link AppOptions.webMcpBridge `webMcpBridge`} is `false`.
   */
  private syncWebMcpMirror(name: string): void {
    this._webMcpMirrors.get(name)?.abort();
    this._webMcpMirrors.delete(name);

    if (this.options?.webMcpBridge === false) return;
    const tool = this._registeredTools[name];
    if (!tool?.enabled) return;
    const modelContext = getWebMcpModelContext();
    if (!modelContext) return;

    const controller = new AbortController();
    this._webMcpMirrors.set(name, controller);
    void this.mirrorToWebMcp(name, tool, modelContext, controller.signal);
  }

  private async mirrorToWebMcp(
    name: string,
    tool: RegisteredAppTool,
    modelContext: WebMcpModelContext,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const inputSchema = tool.inputSchema
        ? await standardSchemaToJsonSchema(tool.inputSchema, "input")
        : undefined;
      if (signal.aborted) return;
      await modelContext.registerTool(
        {
          name,
          title: tool.title,
          description: tool.description || tool.title || name,
          inputSchema,
          annotations:
            tool.annotations?.readOnlyHint === undefined
              ? undefined
              : { readOnlyHint: tool.annotations.readOnlyHint },
          execute: async (input, options) => {
            const result = await tool.handler(
              input,
              this.buildWebMcpContext(options.signal),
            );
            if (result.isError) throw new Error(callToolResultText(result));
            return result.structuredContent ?? { content: result.content };
          },
        },
        { signal },
      );
    } catch (error) {
      // A failed registration (invalid name, unserializable schema,
      // duplicate, permissions policy…) means the tool is not visible through
      // WebMCP; it is still served over tools/list.
      if (!signal.aborted) {
        console.warn(
          `[MCP Apps] Tool "${name}" could not be mirrored into document.modelContext:`,
          error,
        );
      }
    }
  }

  /**
   * Handler context for a tool call that arrived through WebMCP rather than a
   * `tools/call` request: same shape as the wire path, with a synthetic
   * request id and `send`/`notify` going out over this App's own transport.
   */
  private buildWebMcpContext(signal: AbortSignal): RequestHandlerExtra {
    return {
      mcpReq: {
        id: `webmcp-${++this._webMcpCallCount}`,
        method: "tools/call",
        signal,
        requestState: () => undefined,
        send: ((...args: [never, ...never[]]) =>
          (this.request as (...a: unknown[]) => unknown)(
            ...args,
          )) as RequestHandlerExtra["mcpReq"]["send"],
        notify: (notification) => this.notification(notification),
      },
    };
  }

  /**
   * Relay WebMCP `toolchange` events as `notifications/tools/list_changed`,
   * so a host learns when the page's own WebMCP tools come and go.
   */
  private watchWebMcpToolChanges(): void {
    if (this.options?.webMcpBridge === false) return;
    const consumer = getWebMcpConsumer();
    if (!consumer || consumer === this._webMcpWatched?.consumer) return;
    const listener = () => {
      if (
        this.transport &&
        this._initializedSent &&
        this._appCapabilities.tools?.listChanged
      ) {
        void this.sendToolListChanged();
      }
    };
    this.unwatchWebMcpToolChanges();
    try {
      consumer.addEventListener("toolchange", listener);
      this._webMcpWatched = { consumer, listener };
    } catch {
      this._webMcpWatched = undefined;
    }
  }

  private unwatchWebMcpToolChanges(): void {
    try {
      this._webMcpWatched?.consumer.removeEventListener(
        "toolchange",
        this._webMcpWatched.listener,
      );
    } catch {
      // The model context is the page's to break; nothing to clean up then.
    }
    this._webMcpWatched = undefined;
  }

  protected override _onclose(): void {
    // Unwatch before aborting the mirrors: unregistering them fires
    // `toolchange`, which must not try to notify over the closed transport.
    this.unwatchWebMcpToolChanges();
    for (const controller of this._webMcpMirrors.values()) {
      controller.abort();
    }
    this._webMcpMirrors.clear();
    super._onclose();
  }

  async sendToolListChanged(
    params: ToolListChangedNotification["params"] = {},
  ): Promise<void> {
    this._assertInitialized("sendToolListChanged");
    await this.notification(<ToolListChangedNotification>{
      method: "notifications/tools/list_changed",
      params,
    });
  }

  /**
   * Get the host's capabilities discovered during initialization.
   *
   * Returns the capabilities that the host advertised during the
   * {@link connect `connect`} handshake. Returns `undefined` if called before
   * connection is established.
   *
   * @returns Host capabilities, or `undefined` if not yet connected
   *
   * @example Check host capabilities after connection
   * ```ts source="./app.examples.ts#App_getHostCapabilities_checkAfterConnection"
   * await app.connect();
   * if (app.getHostCapabilities()?.serverTools) {
   *   console.log("Host supports server tool calls");
   * }
   * ```
   *
   * @see {@link connect `connect`} for the initialization handshake
   * @see {@link McpUiHostCapabilities `McpUiHostCapabilities`} for the capabilities structure
   */
  getHostCapabilities(): McpUiHostCapabilities | undefined {
    return this._hostCapabilities;
  }

  /**
   * Get the host's implementation info discovered during initialization.
   *
   * Returns the host's name and version as advertised during the
   * {@link connect `connect`} handshake. Returns `undefined` if called before
   * connection is established.
   *
   * @returns Host implementation info, or `undefined` if not yet connected
   *
   * @example Log host information after connection
   * ```ts source="./app.examples.ts#App_getHostVersion_logAfterConnection"
   * await app.connect(transport);
   * const { name, version } = app.getHostVersion() ?? {};
   * console.log(`Connected to ${name} v${version}`);
   * ```
   *
   * @see {@link connect `connect`} for the initialization handshake
   */
  getHostVersion(): Implementation | undefined {
    return this._hostInfo;
  }

  /**
   * Get the host context discovered during initialization.
   *
   * Returns the host context that was provided in the initialization response,
   * including tool info, theme, locale, and other environment details.
   * This context is automatically updated when the host sends
   * `ui/notifications/host-context-changed` notifications.
   *
   * Returns `undefined` if called before connection is established.
   *
   * @returns Host context, or `undefined` if not yet connected
   *
   * @example Access host context after connection
   * ```ts source="./app.examples.ts#App_getHostContext_accessAfterConnection"
   * await app.connect(transport);
   * const context = app.getHostContext();
   * if (context?.theme === "dark") {
   *   document.body.classList.add("dark-theme");
   * }
   * if (context?.toolInfo) {
   *   console.log("Tool:", context.toolInfo.tool.name);
   * }
   * ```
   *
   * @see {@link connect `connect`} for the initialization handshake
   * @see {@link onhostcontextchanged `onhostcontextchanged`} for context change notifications
   * @see {@link McpUiHostContext `McpUiHostContext`} for the context structure
   */
  getHostContext(): McpUiHostContext | undefined {
    return this._hostContext;
  }

  /**
   * Convenience handler for receiving complete tool input from the host.
   *
   * Set this property to register a handler that will be called when the host
   * sends a tool's complete arguments. This is sent after a tool call begins
   * and before the tool result is available.
   *
   * Assigning replaces the previous handler; assigning `undefined` clears it.
   * Use {@link addEventListener `addEventListener`} to attach multiple listeners
   * without replacing.
   *
   * Register handlers before calling {@link connect `connect`} to avoid missing notifications.
   *
   * @example
   * ```ts source="./app.examples.ts#App_ontoolinput_setter"
   * // Register before connecting to ensure no notifications are missed
   * app.ontoolinput = (params) => {
   *   console.log("Tool:", params.arguments);
   *   // Update your UI with the tool arguments
   * };
   * await app.connect();
   * ```
   *
   * @deprecated Use {@link addEventListener `addEventListener("toolinput", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   * @see {@link McpUiToolInputNotification `McpUiToolInputNotification`} for the notification structure
   */
  get ontoolinput():
    | ((params: McpUiToolInputNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("toolinput");
  }
  set ontoolinput(
    callback:
      | ((params: McpUiToolInputNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("toolinput", callback);
  }

  /**
   * Convenience handler for receiving streaming partial tool input from the host.
   *
   * Set this property to register a handler that will be called as the host
   * streams partial tool arguments during tool call initialization. This enables
   * progressive rendering of tool arguments before they're complete.
   *
   * **Important:** Partial arguments are "healed" JSON — the host closes unclosed
   * brackets/braces to produce valid JSON. This means objects may be incomplete
   * (e.g., the last item in an array may be truncated). Use partial data only
   * for preview UI, not for critical operations.
   *
   * Assigning replaces the previous handler; assigning `undefined` clears it.
   * Use {@link addEventListener `addEventListener`} to attach multiple listeners
   * without replacing.
   *
   * Register handlers before calling {@link connect `connect`} to avoid missing notifications.
   *
   * @example Progressive rendering of tool arguments
   * ```ts source="./app.examples.ts#App_ontoolinputpartial_progressiveRendering"
   * const codePreview = document.querySelector<HTMLPreElement>("#code-preview")!;
   * const canvas = document.querySelector<HTMLCanvasElement>("#canvas")!;
   *
   * app.ontoolinputpartial = (params) => {
   *   codePreview.textContent = (params.arguments?.code as string) ?? "";
   *   codePreview.style.display = "block";
   *   canvas.style.display = "none";
   * };
   *
   * app.ontoolinput = (params) => {
   *   codePreview.style.display = "none";
   *   canvas.style.display = "block";
   *   render(params.arguments?.code as string);
   * };
   * ```
   *
   * @deprecated Use {@link addEventListener `addEventListener("toolinputpartial", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   * @see {@link McpUiToolInputPartialNotification `McpUiToolInputPartialNotification`} for the notification structure
   * @see {@link ontoolinput `ontoolinput`} for the complete tool input handler
   */
  get ontoolinputpartial():
    | ((params: McpUiToolInputPartialNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("toolinputpartial");
  }
  set ontoolinputpartial(
    callback:
      | ((params: McpUiToolInputPartialNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("toolinputpartial", callback);
  }

  /**
   * Convenience handler for receiving tool execution results from the host.
   *
   * Set this property to register a handler that will be called when the host
   * sends the result of a tool execution. This is sent after the tool completes
   * on the MCP server, allowing your app to display the results or update its state.
   *
   * Assigning replaces the previous handler; assigning `undefined` clears it.
   * Use {@link addEventListener `addEventListener`} to attach multiple listeners
   * without replacing.
   *
   * Register handlers before calling {@link connect `connect`} to avoid missing notifications.
   *
   * @example Display tool execution results
   * ```ts source="./app.examples.ts#App_ontoolresult_displayResults"
   * app.ontoolresult = (params) => {
   *   if (params.isError) {
   *     console.error("Tool execution failed:", params.content);
   *   } else if (params.content) {
   *     console.log("Tool output:", params.content);
   *   }
   * };
   * ```
   *
   * @deprecated Use {@link addEventListener `addEventListener("toolresult", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   * @see {@link McpUiToolResultNotification `McpUiToolResultNotification`} for the notification structure
   * @see {@link ontoolinput `ontoolinput`} for the initial tool input handler
   */
  get ontoolresult():
    | ((params: McpUiToolResultNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("toolresult");
  }
  set ontoolresult(
    callback:
      | ((params: McpUiToolResultNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("toolresult", callback);
  }

  /**
   * Convenience handler for receiving tool cancellation notifications from the host.
   *
   * Set this property to register a handler that will be called when the host
   * notifies that tool execution was cancelled. This can occur for various reasons
   * including user action, sampling error, classifier intervention, or other
   * interruptions. Apps should update their state and display appropriate feedback.
   *
   * Assigning replaces the previous handler; assigning `undefined` clears it.
   * Use {@link addEventListener `addEventListener`} to attach multiple listeners
   * without replacing.
   *
   * Register handlers before calling {@link connect `connect`} to avoid missing notifications.
   *
   * @example Handle tool cancellation
   * ```ts source="./app.examples.ts#App_ontoolcancelled_handleCancellation"
   * app.ontoolcancelled = (params) => {
   *   console.log("Tool cancelled:", params.reason);
   *   // Update your UI to show cancellation state
   * };
   * ```
   *
   * @deprecated Use {@link addEventListener `addEventListener("toolcancelled", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   * @see {@link McpUiToolCancelledNotification `McpUiToolCancelledNotification`} for the notification structure
   * @see {@link ontoolresult `ontoolresult`} for successful tool completion
   */
  get ontoolcancelled():
    | ((params: McpUiToolCancelledNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("toolcancelled");
  }
  set ontoolcancelled(
    callback:
      | ((params: McpUiToolCancelledNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("toolcancelled", callback);
  }

  /**
   * Convenience handler for host context changes (theme, locale, etc.).
   *
   * Set this property to register a handler that will be called when the host's
   * context changes, such as theme switching (light/dark), locale changes, or
   * other environmental updates. Apps should respond by updating their UI
   * accordingly.
   *
   * Assigning replaces the previous handler; assigning `undefined` clears it.
   * Use {@link addEventListener `addEventListener`} to attach multiple listeners
   * without replacing.
   *
   * Notification params are automatically merged into the internal host context
   * before any handler or listener fires. This means
   * {@link getHostContext `getHostContext`} will return the updated values even
   * before your callback runs.
   *
   * Register handlers before calling {@link connect `connect`} to avoid missing notifications.
   *
   * @example Respond to theme changes
   * ```ts source="./app.examples.ts#App_onhostcontextchanged_respondToTheme"
   * app.onhostcontextchanged = (ctx) => {
   *   if (ctx.theme === "dark") {
   *     document.body.classList.add("dark-theme");
   *   } else {
   *     document.body.classList.remove("dark-theme");
   *   }
   * };
   * ```
   *
   * @deprecated Use {@link addEventListener `addEventListener("hostcontextchanged", handler)`} instead — it composes with other listeners and supports cleanup via {@link removeEventListener `removeEventListener`}.
   * @see {@link McpUiHostContextChangedNotification `McpUiHostContextChangedNotification`} for the notification structure
   * @see {@link McpUiHostContext `McpUiHostContext`} for the full context structure
   */
  get onhostcontextchanged():
    | ((params: McpUiHostContextChangedNotification["params"]) => void)
    | undefined {
    return this.getEventHandler("hostcontextchanged");
  }
  set onhostcontextchanged(
    callback:
      | ((params: McpUiHostContextChangedNotification["params"]) => void)
      | undefined,
  ) {
    this.setEventHandler("hostcontextchanged", callback);
  }

  /**
   * Convenience handler for graceful shutdown requests from the host.
   *
   * Set this property to register a handler that will be called when the host
   * requests the app to prepare for teardown. This allows the app to perform
   * cleanup operations (save state, close connections, etc.) before being unmounted.
   *
   * The handler can be sync or async. The host will wait for the returned promise
   * to resolve before proceeding with teardown.
   *
   * Assigning replaces the previous handler; assigning `undefined` clears it.
   *
   * Register handlers before calling {@link connect `connect`} to avoid missing requests.
   *
   * @param callback - Function called when teardown is requested.
   *   Must return `McpUiResourceTeardownResult` (can be an empty object `{}`) or a Promise resolving to it.
   *
   * @example Perform cleanup before teardown
   * ```ts source="./app.examples.ts#App_onteardown_performCleanup"
   * app.onteardown = async () => {
   *   await saveState();
   *   closeConnections();
   *   console.log("App ready for teardown");
   *   return {};
   * };
   * ```
   *
   * @see {@link McpUiResourceTeardownRequest `McpUiResourceTeardownRequest`} for the request structure
   */
  private _onteardown?: (
    params: McpUiResourceTeardownRequest["params"],
    extra: RequestHandlerExtra,
  ) => McpUiResourceTeardownResult | Promise<McpUiResourceTeardownResult>;
  get onteardown() {
    return this._onteardown;
  }
  set onteardown(
    callback:
      | ((
          params: McpUiResourceTeardownRequest["params"],
          extra: RequestHandlerExtra,
        ) => McpUiResourceTeardownResult | Promise<McpUiResourceTeardownResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced("onteardown", this._onteardown, callback);
    this._onteardown = callback;
    this.replaceRequestHandler(
      "ui/resource-teardown",
      {
        params: McpUiResourceTeardownRequestSchema.shape.params,
        result: McpUiResourceTeardownResultSchema,
      },
      (params, extra) => {
        if (!this._onteardown) throw new Error("No onteardown handler set");
        return this._onteardown(params, extra);
      },
    );
  }

  /**
   * Convenience handler for tool call requests from the host.
   *
   * Set this property to register a handler that will be called when the host
   * requests this app to execute a tool. This enables apps to provide their own
   * tools that can be called by the host or LLM.
   *
   * The app must declare tool capabilities in the constructor to use this handler.
   *
   * Assigning replaces the previous handler; assigning `undefined` clears it.
   *
   * Register handlers before calling {@link connect `connect`} to avoid missing requests.
   *
   * @param callback - Async function that executes the tool and returns the result.
   *   The callback will only be invoked if the app declared tool capabilities
   *   in the constructor.
   *
   * @example Handle tool calls from the host
   * ```ts source="./app.examples.ts#App_oncalltool_handleFromHost"
   * app.oncalltool = async (params, extra) => {
   *   if (params.name === "greet") {
   *     const name = params.arguments?.name ?? "World";
   *     return { content: [{ type: "text", text: `Hello, ${name}!` }] };
   *   }
   *   throw new Error(`Unknown tool: ${params.name}`);
   * };
   * ```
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
    this.replaceRequestHandler("tools/call", (request, extra) => {
      if (!this._oncalltool) throw new Error("No oncalltool handler set");
      return this._oncalltool(request.params, extra);
    });
  }

  /**
   * Convenience handler for listing available tools.
   *
   * Set this property to register a handler that will be called when the host
   * requests a list of tools this app provides. This enables dynamic tool
   * discovery by the host or LLM.
   *
   * The app must declare tool capabilities in the constructor to use this handler.
   *
   * Assigning replaces the previous handler; assigning `undefined` clears it.
   *
   * Register handlers before calling {@link connect `connect`} to avoid missing requests.
   *
   * @param callback - Async function that returns a {@link ListToolsResult `ListToolsResult`}.
   *   Registration is always allowed; capability validation occurs when handlers
   *   are invoked.
   *
   * @example Return available tools
   * ```ts source="./app.examples.ts#App_onlisttools_returnTools"
   * app.onlisttools = async (params, extra) => {
   *   return {
   *     tools: [
   *       {
   *         name: "greet",
   *         description: "Greet the user",
   *         inputSchema: { type: "object" as const },
   *       },
   *       {
   *         name: "calculate",
   *         description: "Perform a calculation",
   *         inputSchema: { type: "object" as const },
   *       },
   *       {
   *         name: "format",
   *         description: "Format text",
   *         inputSchema: { type: "object" as const },
   *       },
   *     ],
   *   };
   * };
   * ```
   *
   * @see {@link oncalltool `oncalltool`} for handling tool execution
   */
  private _onlisttools?: (
    params: ListToolsRequest["params"],
    extra: RequestHandlerExtra,
  ) => Promise<ListToolsResult>;
  get onlisttools() {
    return this._onlisttools;
  }
  set onlisttools(
    callback:
      | ((
          params: ListToolsRequest["params"],
          extra: RequestHandlerExtra,
        ) => Promise<ListToolsResult>)
      | undefined,
  ) {
    this.warnIfRequestHandlerReplaced(
      "onlisttools",
      this._onlisttools,
      callback,
    );
    this._onlisttools = callback;
    this.replaceRequestHandler("tools/list", (request, extra) => {
      if (!this._onlisttools) throw new Error("No onlisttools handler set");
      return this._onlisttools(request.params, extra);
    });
  }

  /**
   * Verify that the host supports the capability required for the given request method.
   * @internal
   */
  protected override assertCapabilityForMethod(method: string): void {
    switch (method) {
      case "sampling/createMessage":
        if (!this._hostCapabilities?.sampling) {
          throw new Error(
            `Host does not support sampling (required for ${method})`,
          );
        }
        break;
    }
  }

  /**
   * Verify that the app declared the capability required for the given request method.
   * @internal
   */
  protected override assertRequestHandlerCapability(method: string): void {
    switch (method) {
      case "tools/call":
      case "tools/list":
        if (!this._appCapabilities.tools) {
          throw new Error(
            `Client does not support tool capability (required for ${method})`,
          );
        }
        return;
      default:
        // `ping`, `ui/*`, and custom (vendor-prefixed) methods need no
        // declared capability. The base SDK explicitly supports custom
        // request handlers via the `{ params, result }` form.
        return;
    }
  }

  /**
   * Verify that the app supports the capability required for the given notification method.
   * @internal
   */
  protected override assertNotificationCapability(_method: string): void {
    // TODO
  }

  /**
   * Call a tool on the originating MCP server (proxied through the host).
   *
   * Apps can call tools to fetch fresh data or trigger server-side actions.
   * The host proxies the request to the actual MCP server and returns the result.
   *
   * @param params - Tool name and arguments
   * @param options - Request options (timeout, etc.)
   * @returns Tool execution result
   *
   * @throws {Error} If the tool does not exist on the server
   * @throws {Error} If the request times out or the connection is lost
   * @throws {Error} If the host rejects the request
   *
   * Note: Tool-level execution errors are returned in the result with `isError: true`
   * rather than throwing exceptions. Always check `result.isError` to distinguish
   * between transport failures (thrown) and tool execution failures (returned).
   *
   * @example Fetch updated weather data
   * ```ts source="./app.examples.ts#App_callServerTool_fetchWeather"
   * try {
   *   const result = await app.callServerTool({
   *     name: "get_weather",
   *     arguments: { location: "Tokyo" },
   *   });
   *   if (result.isError) {
   *     console.error("Tool returned error:", result.content);
   *   } else {
   *     console.log(result.content);
   *   }
   * } catch (error) {
   *   console.error("Tool call failed:", error);
   * }
   * ```
   */
  async callServerTool(
    params: CallToolRequest["params"],
    options?: RequestOptions,
  ): Promise<CallToolResult> {
    this._assertInitialized("callServerTool");
    if (typeof params === "string") {
      throw new Error(
        `callServerTool() expects an object as its first argument, but received a string ("${params}"). ` +
          `Did you mean: callServerTool({ name: "${params}", arguments: { ... } })?`,
      );
    }
    return await this.request(
      { method: "tools/call", params },
      {
        // Hosts may interpose long-running or user-interactive steps before the
        // tool result arrives. Opting in here lets a host heartbeat keep the
        // request alive past the default timeout; callers can still override.
        onprogress: () => {},
        resetTimeoutOnProgress: true,
        ...options,
      },
    );
  }

  /**
   * Read a resource from the originating MCP server (proxied through the host).
   *
   * Apps can read resources to access files, data, or other content provided by
   * the MCP server. Resources are identified by URI (e.g., `file:///path/to/file`
   * or custom schemes like `videos://bunny-1mb`). The host proxies the request to
   * the actual MCP server and returns the resource content.
   *
   * @param params - Resource URI to read
   * @param options - Request options (timeout, etc.)
   * @returns Resource content with URI, name, description, mimeType, and contents array
   *
   * @throws {Error} If the resource does not exist on the server
   * @throws {Error} If the request times out or the connection is lost
   * @throws {Error} If the host rejects the request
   *
   * @example Read a video resource and play it
   * ```ts source="./app.examples.ts#App_readServerResource_playVideo"
   * try {
   *   const result = await app.readServerResource({
   *     uri: "videos://bunny-1mb",
   *   });
   *   const content = result.contents[0];
   *   if (content && "blob" in content) {
   *     const binary = Uint8Array.from(atob(content.blob), (c) =>
   *       c.charCodeAt(0),
   *     );
   *     const url = URL.createObjectURL(
   *       new Blob([binary], { type: content.mimeType || "video/mp4" }),
   *     );
   *     videoElement.src = url;
   *     videoElement.play();
   *   }
   * } catch (error) {
   *   console.error("Failed to read resource:", error);
   * }
   * ```
   *
   * @see {@link listServerResources `listServerResources`} to discover available resources
   */
  async readServerResource(
    params: ReadResourceRequest["params"],
    options?: RequestOptions,
  ): Promise<ReadResourceResult> {
    this._assertInitialized("readServerResource");
    return await this.request({ method: "resources/read", params }, options);
  }

  /**
   * List available resources from the originating MCP server (proxied through the host).
   *
   * Apps can list resources to discover what content is available on the MCP server.
   * This enables dynamic resource discovery and building resource browsers or pickers.
   * The host proxies the request to the actual MCP server and returns the resource list.
   *
   * Results may be paginated using the `cursor` parameter for servers with many resources.
   *
   * @param params - Optional parameters (omit for all resources, or `{ cursor }` for pagination)
   * @param options - Request options (timeout, etc.)
   * @returns List of resources with their URIs, names, descriptions, mimeTypes, and optional pagination cursor
   *
   * @throws {Error} If the request times out or the connection is lost
   * @throws {Error} If the host rejects the request
   *
   * @example Discover available videos and build a picker UI
   * ```ts source="./app.examples.ts#App_listServerResources_buildPicker"
   * try {
   *   const result = await app.listServerResources();
   *   const videoResources = result.resources.filter((r) =>
   *     r.mimeType?.startsWith("video/"),
   *   );
   *   videoResources.forEach((resource) => {
   *     const option = document.createElement("option");
   *     option.value = resource.uri;
   *     option.textContent = resource.description || resource.name;
   *     selectElement.appendChild(option);
   *   });
   * } catch (error) {
   *   console.error("Failed to list resources:", error);
   * }
   * ```
   *
   * @see {@link readServerResource `readServerResource`} to read a specific resource
   */
  async listServerResources(
    params?: ListResourcesRequest["params"],
    options?: RequestOptions,
  ): Promise<ListResourcesResult> {
    this._assertInitialized("listServerResources");
    return await this.request({ method: "resources/list", params }, options);
  }

  /**
   * Request an LLM completion from the host (standard MCP `sampling/createMessage`).
   *
   * Enables the app to use the host's model connection for completions. The host
   * has full discretion over which model to select and MAY modify or reject the
   * request (human-in-the-loop). Check {@link getHostCapabilities `getHostCapabilities`}`()?.sampling`
   * before calling — hosts without this capability will reject the request.
   *
   * This method reuses the stock MCP `CreateMessageRequest` shape. When `params.tools`
   * is provided, the result is parsed with the extended schema that permits
   * `stopReason: "toolUse"` and array content containing `tool_use` blocks.
   *
   * @param params - Standard MCP `CreateMessageRequest` params (messages, maxTokens,
   *   systemPrompt, temperature, modelPreferences, tools, toolChoice, etc.)
   * @param options - Request options (timeout, abort signal)
   * @returns `CreateMessageResult` (single content block) or `CreateMessageResultWithTools`
   *   (array content, may include `tool_use` blocks) depending on whether `tools` was set
   *
   * @throws {Error} If the host rejects the request or does not support sampling
   * @throws {Error} If the request times out or the connection is lost
   *
   * @example Simple completion
   * ```ts source="./app.examples.ts#App_createSamplingMessage_simple"
   * const result = await app.createSamplingMessage({
   *   messages: [
   *     {
   *       role: "user",
   *       content: { type: "text", text: "Summarize this in one line." },
   *     },
   *   ],
   *   maxTokens: 100,
   * });
   * console.log(result.content);
   * ```
   *
   * @example Agentic loop with tools
   * ```ts source="./app.examples.ts#App_createSamplingMessage_withTools"
   * if (!app.getHostCapabilities()?.sampling?.tools) return;
   *
   * const result = await app.createSamplingMessage({
   *   messages,
   *   maxTokens: 1024,
   *   tools: [
   *     {
   *       name: "get_weather",
   *       description: "Get the current weather",
   *       inputSchema: {
   *         type: "object",
   *         properties: { city: { type: "string" } },
   *       },
   *     },
   *   ],
   * });
   * if (result.stopReason === "toolUse") {
   *   // result.content may be an array containing tool_use blocks
   * }
   * ```
   *
   * @see `CreateMessageRequest` from @modelcontextprotocol/client for the request type
   * @see `CreateMessageResult` / `CreateMessageResultWithTools` from @modelcontextprotocol/client for result types
   */
  async createSamplingMessage(
    params: CreateMessageRequest["params"] & { tools?: undefined },
    options?: RequestOptions,
  ): Promise<CreateMessageResult>;
  async createSamplingMessage(
    params: CreateMessageRequest["params"],
    options?: RequestOptions,
  ): Promise<CreateMessageResultWithTools>;
  async createSamplingMessage(
    params: CreateMessageRequest["params"],
    options?: RequestOptions,
  ): Promise<CreateMessageResult | CreateMessageResultWithTools> {
    this._assertInitialized("createSamplingMessage");
    return await this.request(
      { method: "sampling/createMessage", params },
      options,
    );
  }

  /**
   * Send a message to the host's chat interface.
   *
   * Enables the app to add messages to the conversation thread. Useful for
   * user-initiated messages or app-to-conversation communication.
   *
   * @param params - Message role and content
   * @param options - Request options (timeout, etc.)
   * @returns Result with optional `isError` flag indicating host rejection
   *
   * @throws {Error} If the request times out or the connection is lost
   *
   * @example Send a text message from user interaction
   * ```ts source="./app.examples.ts#App_sendMessage_textFromInteraction"
   * try {
   *   const result = await app.sendMessage({
   *     role: "user",
   *     content: [{ type: "text", text: "Show me details for item #42" }],
   *   });
   *   if (result.isError) {
   *     console.error("Host rejected the message");
   *     // Handle rejection appropriately for your app
   *   }
   * } catch (error) {
   *   console.error("Failed to send message:", error);
   *   // Handle transport/protocol error
   * }
   * ```
   *
   * @example Send follow-up message after offloading large data to model context
   * ```ts source="./app.examples.ts#App_sendMessage_withLargeContext"
   * const markdown = `---
   * word-count: ${fullTranscript.split(/\s+/).length}
   * speaker-names: ${speakerNames.join(", ")}
   * ---
   *
   * ${fullTranscript}`;
   *
   * // Offload long transcript to model context
   * await app.updateModelContext({ content: [{ type: "text", text: markdown }] });
   *
   * // Send brief trigger message
   * await app.sendMessage({
   *   role: "user",
   *   content: [{ type: "text", text: "Summarize the key points" }],
   * });
   * ```
   *
   * @see {@link McpUiMessageRequest `McpUiMessageRequest`} for request structure
   */
  sendMessage(params: McpUiMessageRequest["params"], options?: RequestOptions) {
    this._assertInitialized("sendMessage");
    return this.request(
      <McpUiMessageRequest>{
        method: "ui/message",
        params,
      },
      McpUiMessageResultSchema,
      options,
    );
  }

  /**
   * Send log messages to the host for debugging and telemetry.
   *
   * Logs are not added to the conversation but may be recorded by the host
   * for debugging purposes.
   *
   * @param params - Log level and message
   *
   * @example Log app state for debugging
   * ```ts source="./app.examples.ts#App_sendLog_debugState"
   * app.sendLog({
   *   level: "info",
   *   data: "Weather data refreshed",
   *   logger: "WeatherApp",
   * });
   * ```
   *
   * @returns Promise that resolves when the log notification is sent
   */
  sendLog(params: LoggingMessageNotification["params"]) {
    return this.notification(<LoggingMessageNotification>{
      method: "notifications/message",
      params,
    });
  }

  /**
   * Update the host's model context with app state.
   *
   * Context updates are intended to be available to the model in future
   * turns, without triggering an immediate model response (unlike {@link sendMessage `sendMessage`}).
   *
   * The host will typically defer sending the context to the model until the
   * next user message — either from the actual user or via `sendMessage`. Only
   * the last update is sent; each call overwrites any previous context.
   *
   * @param params - Context content and/or structured content
   * @param options - Request options (timeout, etc.)
   *
   * @throws {Error} If the host rejects the context update (e.g., unsupported content type)
   * @throws {Error} If the request times out or the connection is lost
   *
   * @example Update model context with current app state
   * ```ts source="./app.examples.ts#App_updateModelContext_appState"
   * const markdown = `---
   * item-count: ${itemList.length}
   * total-cost: ${totalCost}
   * currency: ${currency}
   * ---
   *
   * User is viewing their shopping cart with ${itemList.length} items selected:
   *
   * ${itemList.map((item) => `- ${item}`).join("\n")}`;
   *
   * await app.updateModelContext({
   *   content: [{ type: "text", text: markdown }],
   * });
   * ```
   *
   * @example Report runtime error to model
   * ```ts source="./app.examples.ts#App_updateModelContext_reportError"
   * try {
   *   const _stream = await navigator.mediaDevices.getUserMedia({ audio: true });
   *   // ... use _stream for transcription
   * } catch (err) {
   *   // Inform the model that the app is in a degraded state
   *   await app.updateModelContext({
   *     content: [
   *       {
   *         type: "text",
   *         text: "Error: transcription unavailable",
   *       },
   *     ],
   *   });
   * }
   * ```
   *
   * @returns Promise that resolves when the context update is acknowledged
   */
  updateModelContext(
    params: McpUiUpdateModelContextRequest["params"],
    options?: RequestOptions,
  ) {
    this._assertInitialized("updateModelContext");
    return this.request(
      <McpUiUpdateModelContextRequest>{
        method: "ui/update-model-context",
        params,
      },
      EmptyResultSchema,
      options,
    );
  }

  /**
   * Save this View's state with the host, to get it back the next time the
   * View is rendered (for example after a reload, or in a reopened
   * conversation).
   *
   * Each call replaces the saved state as a whole; `null` clears it. The host
   * does not show the saved state to the model: use
   * {@link updateModelContext `updateModelContext`} for that.
   *
   * The host hands the saved state over once, as `viewState` in
   * {@link getHostContext `getHostContext()`} after `connect()` (`null` means
   * that nothing is saved), and does not echo saves. When a save succeeds, this
   * method sets that `viewState` to a JSON copy of `state`. It does not call
   * the `hostcontextchanged` listeners: saves are usually debounced, so a
   * listener that applies `viewState` would put the screen back to the saved
   * value and lose what the user did since. A failed save changes nothing.
   *
   * @param state - State to save (a JSON object), or `null` to clear it
   * @param options - Request options (timeout, etc.)
   *
   * @throws {Error} If the host does not advertise the `viewState` capability, or advertises it as `readOnly` (nothing is sent)
   * @throws {Error} If the host refuses the state (`-32602`: do not resend it as it is) or cannot store it now (`-32603`: retry later)
   * @throws {Error} If the request times out or the connection is lost
   *
   * @example Restore saved state, then save as the user changes things
   * ```ts source="./app.examples.ts#App_setViewState_restoreAndSave"
   * // After connect(): what the host stored for this View, or null
   * const saved = app.getHostContext()?.viewState;
   * if (saved?.version === 1) {
   *   showTab(String(saved.tab));
   * }
   *
   * // Later, as the user changes things (debounce this)
   * const viewState = app.getHostCapabilities()?.viewState;
   * if (viewState && !viewState.readOnly) {
   *   await app.setViewState({ version: 1, tab: "details" });
   * }
   * ```
   *
   * @returns Promise that resolves once the host has stored the state
   *
   * @see {@link McpUiSetViewStateRequest `McpUiSetViewStateRequest`} for request structure
   * @see {@link McpUiSetViewStateResult `McpUiSetViewStateResult`} for result structure
   */
  async setViewState(
    state: McpUiSetViewStateRequest["params"]["state"],
    options?: RequestOptions,
  ) {
    this._assertInitialized("setViewState");
    if (!this._hostCapabilities?.viewState) {
      // Not left to `strict`: a host that could not read the saved state does
      // not advertise the capability, and a save would overwrite that state.
      throw new Error(
        "Host does not support saving view state (required for ui/set-view-state)",
      );
    }
    if (this._hostCapabilities.viewState.readOnly) {
      throw new Error("View state is read-only");
    }
    const save = ++this._viewStateSaves;
    // Copied now, through JSON: this is what the host is sent and what
    // `getHostContext().viewState` becomes, so that the two cannot differ and
    // later changes to the caller's object do not look as if they were saved.
    const viewState: McpUiHostContext["viewState"] = JSON.parse(
      JSON.stringify(state),
    );
    const result = await this.request(
      <McpUiSetViewStateRequest>{
        method: "ui/set-view-state",
        params: { state: viewState },
      },
      McpUiSetViewStateResultSchema,
      options,
    );
    if (save < this._lastStoredViewStateSave) {
      // A later save has already succeeded; its state is newer, so keep it.
      return result;
    }
    this._lastStoredViewStateSave = save;
    this._hostContext = { ...this._hostContext, viewState };
    return result;
  }

  /**
   * Request the host to open an external URL in the default browser.
   *
   * The host may deny this request based on user preferences or security policy.
   * Apps should handle rejection gracefully by checking `result.isError`.
   *
   * @param params - URL to open
   * @param options - Request options (timeout, etc.)
   * @returns Result with `isError: true` if the host denied the request (e.g., blocked domain, user cancelled)
   *
   * @throws {Error} If the request times out or the connection is lost
   *
   * @example Open documentation link
   * ```ts source="./app.examples.ts#App_openLink_documentation"
   * const { isError } = await app.openLink({ url: "https://docs.example.com" });
   * if (isError) {
   *   // Host denied the request (e.g., blocked domain, user cancelled)
   *   // Optionally show fallback: display URL for manual copy
   *   console.warn("Link request denied");
   * }
   * ```
   *
   * @see {@link McpUiOpenLinkRequest `McpUiOpenLinkRequest`} for request structure
   * @see {@link McpUiOpenLinkResult `McpUiOpenLinkResult`} for result structure
   */
  openLink(params: McpUiOpenLinkRequest["params"], options?: RequestOptions) {
    this._assertInitialized("openLink");
    return this.request(
      <McpUiOpenLinkRequest>{
        method: "ui/open-link",
        params,
      },
      McpUiOpenLinkResultSchema,
      options,
    );
  }

  /** @deprecated Use {@link openLink `openLink`} instead */
  sendOpenLink: App["openLink"] = this.openLink;

  /**
   * Request the host to download a file.
   *
   * Since MCP Apps run in sandboxed iframes where direct downloads are blocked,
   * this provides a host-mediated mechanism for file exports. The host will
   * typically show a confirmation dialog before initiating the download.
   *
   * Uses standard MCP resource types: `EmbeddedResource` for inline content
   * and `ResourceLink` for content the host can fetch directly.
   *
   * @param params - Resource contents to download
   * @param options - Request options (timeout, etc.)
   * @returns Result with `isError: true` if the host denied the request (e.g., user cancelled)
   *
   * @throws {Error} If the request times out or the connection is lost
   *
   * @example Download a JSON file (embedded text resource)
   * ```ts
   * const data = JSON.stringify({ items: selectedItems }, null, 2);
   * const { isError } = await app.downloadFile({
   *   contents: [{
   *     type: "resource",
   *     resource: {
   *       uri: "file:///export.json",
   *       mimeType: "application/json",
   *       text: data,
   *     },
   *   }],
   * });
   * if (isError) {
   *   console.warn("Download denied or cancelled");
   * }
   * ```
   *
   * @example Download binary content (embedded blob resource)
   * ```ts
   * const { isError } = await app.downloadFile({
   *   contents: [{
   *     type: "resource",
   *     resource: {
   *       uri: "file:///image.png",
   *       mimeType: "image/png",
   *       blob: base64EncodedPng,
   *     },
   *   }],
   * });
   * ```
   *
   * @example Download via resource link (host fetches)
   * ```ts
   * const { isError } = await app.downloadFile({
   *   contents: [{
   *     type: "resource_link",
   *     uri: "https://api.example.com/reports/q4.pdf",
   *     name: "Q4 Report",
   *     mimeType: "application/pdf",
   *   }],
   * });
   * ```
   *
   * @see {@link McpUiDownloadFileRequest `McpUiDownloadFileRequest`} for request structure
   * @see {@link McpUiDownloadFileResult `McpUiDownloadFileResult`} for result structure
   */
  downloadFile(
    params: McpUiDownloadFileRequest["params"],
    options?: RequestOptions,
  ) {
    this._assertInitialized("downloadFile");
    return this.request(
      <McpUiDownloadFileRequest>{
        method: "ui/download-file",
        params,
      },
      McpUiDownloadFileResultSchema,
      options,
    );
  }

  /**
   * Request the host to tear down this app.
   *
   * Apps call this method to request that the host tear them down. The host
   * decides whether to proceed - if approved, the host will send
   * `ui/resource-teardown` to allow the app to perform gracefull termination before being
   * unmounted. This piggybacks on the existing teardown mechanism, ensuring
   * the app only needs a single shutdown procedure (via {@link onteardown `onteardown`})
   * regardless of whether the teardown was initiated by the app or the host.
   *
   * This is a fire-and-forget notification - no response is expected.
   * If the host approves, the app will receive a `ui/resource-teardown`
   * request via the {@link onteardown `onteardown`} handler to persist unsaved state.
   *
   * @param params - Empty params object (reserved for future use)
   * @returns Promise that resolves when the notification is sent
   *
   * @example App-initiated teardown after user action
   * ```typescript
   * // User clicks "Done" button in the app
   * async function handleDoneClick() {
   *   // Request the host to tear down the app
   *   await app.requestTeardown();
   *   // If host approves, onteardown handler will be called for termination
   * }
   *
   * // Set up teardown handler (called for both app-initiated and host-initiated teardown)
   * app.onteardown = async () => {
   *   await saveState();
   *   closeConnections();
   *   return {};
   * };
   * ```
   *
   * @see {@link McpUiRequestTeardownNotification `McpUiRequestTeardownNotification`} for notification structure
   * @see {@link onteardown `onteardown`} for the graceful termination handler
   */
  requestTeardown(params: McpUiRequestTeardownNotification["params"] = {}) {
    return this.notification(<McpUiRequestTeardownNotification>{
      method: "ui/notifications/request-teardown",
      params,
    });
  }

  /**
   * Request a change to the display mode.
   *
   * Requests the host to change the UI container to the specified display mode
   * (e.g., "inline", "fullscreen", "pip"). The host will respond with the actual
   * display mode that was set, which may differ from the requested mode if
   * the requested mode is not available (check `availableDisplayModes` in host context).
   *
   * @param params - The display mode being requested
   * @param options - Request options (timeout, etc.)
   * @returns Result containing the actual display mode that was set
   *
   * @example Toggle display mode
   * ```ts source="./app.examples.ts#App_requestDisplayMode_toggle"
   * const container = document.getElementById("main")!;
   * const ctx = app.getHostContext();
   * const newMode = ctx?.displayMode === "inline" ? "fullscreen" : "inline";
   * if (ctx?.availableDisplayModes?.includes(newMode)) {
   *   const result = await app.requestDisplayMode({ mode: newMode });
   *   container.classList.toggle("fullscreen", result.mode === "fullscreen");
   * }
   * ```
   *
   * @see {@link McpUiRequestDisplayModeRequest `McpUiRequestDisplayModeRequest`} for request structure
   * @see {@link McpUiHostContext `McpUiHostContext`} for checking availableDisplayModes
   */
  requestDisplayMode(
    params: McpUiRequestDisplayModeRequest["params"],
    options?: RequestOptions,
  ) {
    this._assertInitialized("requestDisplayMode");
    return this.request(
      <McpUiRequestDisplayModeRequest>{
        method: "ui/request-display-mode",
        params,
      },
      McpUiRequestDisplayModeResultSchema,
      options,
    );
  }

  /**
   * Notify the host of UI size changes.
   *
   * Apps can manually report size changes to help the host adjust the container.
   * If `autoResize` is enabled (default), this is called automatically.
   *
   * @param params - New width and height in pixels
   *
   * @example Manually notify host of size change
   * ```ts source="./app.examples.ts#App_sendSizeChanged_manual"
   * app.sendSizeChanged({
   *   width: 400,
   *   height: 600,
   * });
   * ```
   *
   * @returns Promise that resolves when the notification is sent
   *
   * @see {@link McpUiSizeChangedNotification `McpUiSizeChangedNotification`} for notification structure
   */
  sendSizeChanged(params: McpUiSizeChangedNotification["params"]) {
    return this.notification(<McpUiSizeChangedNotification>{
      method: "ui/notifications/size-changed",
      params,
    });
  }

  /**
   * Set up automatic size change notifications using ResizeObserver.
   *
   * Observes both `document.documentElement` and `document.body` for size changes
   * and automatically sends `ui/notifications/size-changed` notifications to the host.
   * The notifications are debounced using requestAnimationFrame to avoid duplicates.
   *
   * Note: This method is automatically called by `connect()` if the `autoResize`
   * option is true (default). You typically don't need to call this manually unless
   * you disabled autoResize and want to enable it later.
   *
   * @returns Cleanup function to disconnect the observer
   *
   * @example Manual setup for custom scenarios
   * ```ts source="./app.examples.ts#App_setupAutoResize_manual"
   * const app = new App(
   *   { name: "MyApp", version: "1.0.0" },
   *   {},
   *   { autoResize: false },
   * );
   * await app.connect(transport);
   *
   * // Later, enable auto-resize manually
   * const cleanup = app.setupSizeChangedNotifications();
   *
   * // Clean up when done
   * cleanup();
   * ```
   */
  setupSizeChangedNotifications() {
    let scheduled = false;
    let lastWidth = 0;
    let lastHeight = 0;

    const sendBodySizeChanged = () => {
      if (scheduled) {
        return;
      }
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const html = document.documentElement;

        // Measure actual content height by temporarily overriding html sizing.
        // Height uses max-content because fit-content would clamp to the viewport
        // height when content is taller than the iframe, causing internal scrolling.
        //
        // Width uses window.innerWidth instead of measuring via fit-content.
        // Setting html.style.width to fit-content forces a synchronous reflow at
        // 0px width for responsive apps (whose content derives width from the
        // container rather than having intrinsic width). This causes the browser
        // to clamp scrollLeft on any horizontal scroll containers to 0, permanently
        // destroying their scroll positions.
        const originalHeight = html.style.height;
        html.style.height = "max-content";
        const height = Math.ceil(html.getBoundingClientRect().height);
        html.style.height = originalHeight;

        const width = Math.ceil(window.innerWidth);

        // Only send if size actually changed (prevents feedback loops from style changes)
        if (width !== lastWidth || height !== lastHeight) {
          lastWidth = width;
          lastHeight = height;
          this.sendSizeChanged({ width, height });
        }
      });
    };

    sendBodySizeChanged();

    const resizeObserver = new ResizeObserver(sendBodySizeChanged);
    // Observe both html and body to catch all size changes
    resizeObserver.observe(document.documentElement);
    resizeObserver.observe(document.body);

    return () => resizeObserver.disconnect();
  }

  /**
   * Establish connection with the host and perform initialization handshake.
   *
   * This method performs the following steps:
   * 1. Connects the transport layer
   * 2. Sends `ui/initialize` request with app info and capabilities
   * 3. Receives host capabilities and context in response
   * 4. Sends `ui/notifications/initialized` notification
   * 5. Sets up auto-resize using {@link setupSizeChangedNotifications `setupSizeChangedNotifications`} if enabled (default)
   *
   * If initialization fails, the connection is automatically closed and an error
   * is thrown.
   *
   * @param transport - Transport layer (typically {@link PostMessageTransport `PostMessageTransport`})
   * @param options - Request options for the initialize request
   *
   * @throws {Error} If initialization fails or connection is lost
   *
   * @example Connect with PostMessageTransport
   * ```ts source="./app.examples.ts#App_connect_withPostMessageTransport"
   * const app = new App({ name: "MyApp", version: "1.0.0" }, {});
   *
   * try {
   *   await app.connect(new PostMessageTransport(window.parent, window.parent));
   *   console.log("Connected successfully!");
   * } catch (error) {
   *   console.error("Failed to connect:", error);
   * }
   * ```
   *
   * @see {@link McpUiInitializeRequest `McpUiInitializeRequest`} for the initialization request structure
   * @see {@link McpUiInitializedNotification `McpUiInitializedNotification`} for the initialized notification
   * @see {@link PostMessageTransport `PostMessageTransport`} for the typical transport implementation
   */
  override async connect(
    transport: Transport = new PostMessageTransport(
      window.parent,
      window.parent,
    ),
    options?: RequestOptions,
  ): Promise<void> {
    if (this.transport) {
      throw new Error(
        "App is already connected. Call close() before connecting again.",
      );
    }
    this._initializedSent = false;

    // WebMCP interop: when the page carries WebMCP tools in a readable model
    // context, they are served over tools/list / tools/call, which requires
    // declaring the `tools` capability before the handshake. Views that
    // answer tools/* themselves (oncalltool/onlisttools assigned directly)
    // are left alone.
    if (
      this.options?.webMcpBridge !== false &&
      (this._toolHandlersInitialized || !(this.oncalltool || this.onlisttools))
    ) {
      const consumer = getWebMcpConsumer();
      const pageTools = consumer
        ? await ownWebMcpTools(consumer).catch(
            () => [] as Awaited<ReturnType<typeof ownWebMcpTools>>,
          )
        : [];
      if (pageTools.some((descriptor) => toMcpTool(descriptor))) {
        if (!this._appCapabilities.tools) {
          this.registerAppCapabilities({ tools: { listChanged: true } });
        }
        this.ensureToolHandlersInitialized();
      }
    }

    try {
      // Protocol.connect only wires the transport — no MCP handshake. The
      // ui/initialize request below is the sole negotiation on this channel,
      // matching the v1 wire behavior deployed hosts expect.
      await super.connect(transport);

      const result = await this.request(
        <McpUiInitializeRequest>{
          method: "ui/initialize",
          params: {
            appCapabilities: this._appCapabilities,
            appInfo: this._appInfo,
            protocolVersion: LATEST_PROTOCOL_VERSION,
          },
        },
        McpUiInitializeResultSchema,
        options,
      );

      if (result === undefined) {
        throw new Error(`Server sent invalid initialize result: ${result}`);
      }

      this._hostCapabilities = result.hostCapabilities;
      this._hostInfo = result.hostInfo;
      this._hostContext = result.hostContext;

      await this.notification(<McpUiInitializedNotification>{
        method: "ui/notifications/initialized",
      });
      this._initializedSent = true;
      this.watchWebMcpToolChanges();
      // Mirrors are independent of the transport but are torn down on close:
      // re-establish them on (re)connect, which also picks up a model context
      // that appeared after registration.
      for (const name of Object.keys(this._registeredTools)) {
        this.syncWebMcpMirror(name);
      }

      if (this.options?.autoResize) {
        this.setupSizeChangedNotifications();
      }
    } catch (error) {
      // Disconnect if initialization fails.
      void this.close();
      throw error;
    }
  }
}
