import { afterEach, describe, expect, it } from "bun:test";
import {
  InMemoryTransport,
  Server,
  type JSONRPCMessage,
} from "@modelcontextprotocol/server";
import { z } from "zod/v4";

import { App } from "./app.js";
import {
  LATEST_PROTOCOL_VERSION,
  McpUiInitializeRequestSchema,
  McpUiInitializeResultSchema,
  McpUiInitializedNotificationSchema,
} from "./types.js";

type ConnectedPair = {
  app: App;
  server: Server;
  sentByApp: JSONRPCMessage[];
  appsInitialized: Promise<void>;
};

async function connectPair(
  app = new App(
    { name: "view-app", version: "1.0.0" },
    { tools: { listChanged: true } },
    { autoResize: false },
  ),
): Promise<ConnectedPair> {
  const server = new Server(
    { name: "inner-mcp-server", version: "0.0.0" },
    {
      capabilities: { resources: {}, tools: {} },
    },
  );
  const [appTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const sentByApp: JSONRPCMessage[] = [];
  const send = appTransport.send.bind(appTransport);
  appTransport.send = async (message, options) => {
    sentByApp.push(message);
    await send(message, options);
  };

  let resolveAppsInitialized!: () => void;
  const appsInitialized = new Promise<void>((resolve) => {
    resolveAppsInitialized = resolve;
  });

  server.setRequestHandler(
    "ui/initialize",
    {
      params: McpUiInitializeRequestSchema.shape.params,
      result: McpUiInitializeResultSchema,
    },
    (params) => {
      expect(params.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
      return {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        hostCapabilities: { openLinks: {} },
        hostInfo: { name: "apps-host", version: "2.0.0" },
        hostContext: { theme: "dark" as const, locale: "en-US" },
      };
    },
  );
  server.setNotificationHandler(
    "ui/notifications/initialized",
    { params: McpUiInitializedNotificationSchema.shape.params },
    () => resolveAppsInitialized(),
  );
  server.setRequestHandler("tools/call", (request) => ({
    content: [{ type: "text", text: `called ${request.params.name}` }],
  }));
  server.setRequestHandler("resources/read", (request) => ({
    contents: [{ uri: request.params.uri, text: "resource body" }],
  }));
  server.setRequestHandler("resources/list", () => ({
    resources: [{ uri: "test://resource", name: "Test resource" }],
  }));
  server.setRequestHandler("sampling/createMessage", () => ({
    model: "test-model",
    role: "assistant",
    content: { type: "text", text: "sampled" },
  }));

  await server.connect(serverTransport);
  await app.connect(appTransport);
  await appsInitialized;

  return { app, server, sentByApp, appsInitialized };
}

const connected: Array<Pick<ConnectedPair, "app" | "server">> = [];

afterEach(async () => {
  await Promise.all(
    connected
      .splice(0)
      .flatMap(({ app, server }) => [app.close(), server.close()]),
  );
});

describe("App base MCP SDK v2 Protocol migration", () => {
  it("performs only the Apps handshake — no MCP initialize on the wire", async () => {
    const pair = await connectPair();
    connected.push(pair);

    const lifecycleMethods = pair.sentByApp
      .filter(
        (message): message is JSONRPCMessage & { method: string } =>
          "method" in message,
      )
      .map((message) => message.method)
      .filter((method) =>
        [
          "initialize",
          "notifications/initialized",
          "ui/initialize",
          "ui/notifications/initialized",
        ].includes(method),
      );

    // The filter above includes the core MCP lifecycle methods, so this
    // equality also proves no `initialize`/`notifications/initialized` was sent
    // — the wire contract deployed v1 hosts depend on.
    expect(lifecycleMethods).toEqual([
      "ui/initialize",
      "ui/notifications/initialized",
    ]);
  });

  it("uses ui/initialize as the authority for Apps host state", async () => {
    const pair = await connectPair();
    connected.push(pair);

    expect(pair.app.getHostVersion()).toEqual({
      name: "apps-host",
      version: "2.0.0",
    });
    expect(pair.app.getHostCapabilities()).toEqual({ openLinks: {} });
    expect(pair.app.getHostContext()).toEqual({
      theme: "dark",
      locale: "en-US",
    });
  });

  it("preserves registered App tools with the base MCP SDK v2 Client handler context", async () => {
    const pair = await connectPair();
    connected.push(pair);
    let receivedSignal: AbortSignal | undefined;

    pair.app.registerTool(
      "greet",
      { description: "Greets a person" },
      async (extra) => {
        receivedSignal = extra.mcpReq.signal;
        return { content: [{ type: "text", text: "hello" }] };
      },
    );

    const listed = await pair.server.request({
      method: "tools/list",
      params: {},
    });
    const result = await pair.server.request({
      method: "tools/call",
      params: { name: "greet", arguments: {} },
    });

    expect(listed.tools.map((tool) => tool.name)).toEqual(["greet"]);
    expect(result.content).toEqual([{ type: "text", text: "hello" }]);
    expect(receivedSignal).toBeInstanceOf(AbortSignal);
  });

  it("uses base MCP SDK v2 method-keyed sends for standard MCP requests", async () => {
    const pair = await connectPair();
    connected.push(pair);

    const toolResult = await pair.app.callServerTool({
      name: "refresh",
      arguments: {},
    });
    const resource = await pair.app.readServerResource({
      uri: "test://resource",
    });
    const resources = await pair.app.listServerResources();
    const sample = await pair.app.createSamplingMessage({
      messages: [{ role: "user", content: { type: "text", text: "hello" } }],
      maxTokens: 20,
    });

    expect(toolResult.content).toEqual([
      { type: "text", text: "called refresh" },
    ]);
    expect(resource.contents[0]).toEqual({
      uri: "test://resource",
      text: "resource body",
    });
    expect(resources.resources.map(({ uri }) => uri)).toEqual([
      "test://resource",
    ]);
    expect(sample.content).toEqual({ type: "text", text: "sampled" });
  });

  it("preserves reconnect behavior after close", async () => {
    const first = await connectPair();
    await first.app.close();
    await first.server.close();

    const second = await connectPair(first.app);
    connected.push(second);

    expect(second.app.getHostVersion()).toEqual({
      name: "apps-host",
      version: "2.0.0",
    });
  });

  it("preserves auto-resize setup after Apps initialization", async () => {
    const app = new App(
      { name: "view-app", version: "1.0.0" },
      {},
      { autoResize: true },
    );
    let setupCalls = 0;
    app.setupSizeChangedNotifications = () => {
      setupCalls += 1;
      return () => {};
    };

    const pair = await connectPair(app);
    connected.push(pair);

    expect(setupCalls).toBe(1);
  });

  it("preserves strict late-handler timing errors", async () => {
    const app = new App(
      { name: "view-app", version: "1.0.0" },
      {},
      { autoResize: false, strict: true },
    );
    const pair = await connectPair(app);
    connected.push(pair);

    expect(() => {
      app.ontoolinput = () => {};
    }).toThrow(/handler registered after connect/);
  });

  it("direct setRequestHandler throws when a handler is already registered", async () => {
    const pair = await connectPair();
    connected.push(pair);
    const params = z.object({});
    let handledBy = 0;

    pair.app.setRequestHandler("test/method", { params }, () => {
      handledBy = 1;
      return {};
    });
    expect(() => {
      pair.app.setRequestHandler("test/method", { params }, () => {
        handledBy = 2;
        return {};
      });
    }).toThrow(/already registered/);

    await pair.server.request(
      { method: "test/method", params: {} },
      z.object({}),
    );
    expect(handledBy).toBe(1);
  });

  it("direct setRequestHandler throws for methods owned by the App itself", async () => {
    const pair = await connectPair();
    connected.push(pair);
    expect(() => {
      pair.app.setRequestHandler("ping", () => ({}));
    }).toThrow(/already registered/);
  });

  it("removeRequestHandler releases the method for re-registration", async () => {
    const pair = await connectPair();
    connected.push(pair);
    const params = z.object({});
    let handledBy = 0;

    pair.app.setRequestHandler("test/method", { params }, () => {
      handledBy = 1;
      return {};
    });
    pair.app.removeRequestHandler("test/method");
    pair.app.setRequestHandler("test/method", { params }, () => {
      handledBy = 2;
      return {};
    });

    await pair.server.request(
      { method: "test/method", params: {} },
      z.object({}),
    );
    expect(handledBy).toBe(2);
  });

  it("direct setNotificationHandler throws when a handler is already registered", async () => {
    const pair = await connectPair();
    connected.push(pair);
    const calls: number[] = [];
    const params = z.object({});

    pair.app.setNotificationHandler("test/notification", { params }, () => {
      calls.push(1);
    });
    expect(() => {
      pair.app.setNotificationHandler("test/notification", { params }, () => {
        calls.push(2);
      });
    }).toThrow(/already registered/);
    await pair.server.notification({
      method: "test/notification",
      params: {},
    });

    expect(calls).toEqual([1]);
  });

  it("direct setNotificationHandler throws for event-mapped methods (listener first)", () => {
    const app = new App(
      { name: "view-app", version: "1.0.0" },
      {},
      { autoResize: false },
    );
    app.addEventListener("toolinput", () => {});
    expect(() => {
      app.setNotificationHandler(
        "ui/notifications/tool-input",
        { params: z.object({}) },
        () => {},
      );
    }).toThrow(/already registered/);
  });

  it("event registration throws when a direct handler already owns the method", () => {
    const app = new App(
      { name: "view-app", version: "1.0.0" },
      {},
      { autoResize: false },
    );
    app.setNotificationHandler(
      "ui/notifications/tool-input",
      { params: z.object({}) },
      () => {},
    );
    expect(() => {
      app.ontoolinput = () => {};
    }).toThrow(/already registered/);
    expect(() => {
      app.addEventListener("toolinput", () => {});
    }).toThrow(/already registered/);
  });

  it("on* request setters keep replace semantics", async () => {
    const pair = await connectPair();
    connected.push(pair);
    let handledBy = 0;
    pair.app.onteardown = async () => {
      handledBy = 1;
      return {};
    };
    pair.app.onteardown = async () => {
      handledBy = 2;
      return {};
    };
    await pair.server.request(
      { method: "ui/resource-teardown", params: {} },
      z.object({}),
    );
    expect(handledBy).toBe(2);
  });
});

/**
 * Chrome does not run requestAnimationFrame or deliver ResizeObserver entries
 * for a cross-origin iframe that is off-screen. These tests keep that
 * suspension (animation-frame callbacks are recorded and never invoked) and
 * require a size notification anyway.
 */
function sizeChangedParams(messages: JSONRPCMessage[]) {
  return messages.flatMap((message) => {
    if (
      !("method" in message) ||
      message.method !== "ui/notifications/size-changed" ||
      !("params" in message)
    ) {
      return [];
    }
    return [message.params as { width?: number; height?: number }];
  });
}

function installSuspendedFrameDom() {
  let contentHeight = 480;
  const html = {
    style: { height: "" },
    getBoundingClientRect() {
      return { height: contentHeight };
    },
  };
  const rafCallbacks: FrameRequestCallback[] = [];
  const resizeCallbacks: ResizeObserverCallback[] = [];

  class RecordingResizeObserver implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      resizeCallbacks.push(callback);
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    ResizeObserver: globalThis.ResizeObserver,
  };
  Object.assign(globalThis, {
    document: { documentElement: html, body: {} },
    window: { innerWidth: 640 },
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      rafCallbacks.push(callback);
      return rafCallbacks.length;
    },
    ResizeObserver: RecordingResizeObserver,
  });

  return {
    html,
    rafCallbacks,
    setHeight(height: number) {
      contentHeight = height;
    },
    emitResize() {
      for (const callback of [...resizeCallbacks]) {
        callback([], undefined as unknown as ResizeObserver);
      }
    },
    restore() {
      Object.assign(globalThis, previous);
    },
  };
}

async function flushMacrotask() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("setupSizeChangedNotifications", () => {
  it("reports the current size when animation frames do not run", async () => {
    const dom = installSuspendedFrameDom();
    try {
      const pair = await connectPair();
      connected.push(pair);

      pair.app.setupSizeChangedNotifications();
      await flushMacrotask();

      expect(sizeChangedParams(pair.sentByApp)).toEqual([
        { width: 640, height: 480 },
      ]);
      expect(dom.html.style.height).toBe("");
    } finally {
      dom.restore();
    }
  });

  it("does not send another notification when the measured size is unchanged", async () => {
    const dom = installSuspendedFrameDom();
    try {
      const pair = await connectPair();
      connected.push(pair);

      pair.app.setupSizeChangedNotifications();
      await flushMacrotask();
      dom.emitResize();
      await flushMacrotask();

      expect(sizeChangedParams(pair.sentByApp)).toEqual([
        { width: 640, height: 480 },
      ]);
    } finally {
      dom.restore();
    }
  });

  it("reports a later size change without an animation frame", async () => {
    const dom = installSuspendedFrameDom();
    try {
      const pair = await connectPair();
      connected.push(pair);

      pair.app.setupSizeChangedNotifications();
      await flushMacrotask();
      dom.setHeight(700);
      dom.emitResize();
      await flushMacrotask();

      expect(sizeChangedParams(pair.sentByApp)).toEqual([
        { width: 640, height: 480 },
        { width: 640, height: 700 },
      ]);
    } finally {
      dom.restore();
    }
  });

  it("drops a measurement already queued when cleanup runs", async () => {
    const dom = installSuspendedFrameDom();
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const queued: Array<() => void> = [];
    try {
      const pair = await connectPair();
      connected.push(pair);
      globalThis.setTimeout = ((handler: TimerHandler) => {
        queued.push(() => {
          if (typeof handler === "function") handler();
        });
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }) as unknown as typeof setTimeout;

      const cleanup = pair.app.setupSizeChangedNotifications();
      const pending = [
        ...queued,
        ...dom.rafCallbacks.map((callback) => () => callback(0)),
      ];
      cleanup();
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
      for (const run of pending) run();
      await flushMacrotask();

      expect(sizeChangedParams(pair.sentByApp)).toEqual([]);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
      dom.restore();
    }
  });
});
