---
title: Patterns
group: Getting Started
description: Common patterns and recipes for building MCP Apps — polling, chunked data, binary resources, theming, fullscreen, model context, state persistence, and more.
---

# MCP Apps Patterns

This document covers common patterns and recipes for building MCP Apps.

## Tools that are private to Apps

Set {@link types!McpUiToolMeta.visibility `Tool._meta.ui.visibility`} to `["app"]` to make tools only callable by Apps (hidden from the model). This is useful for UI-driven actions like updating server-side state, polling, or other interactions that shouldn't appear in the model's tool list.

<!-- prettier-ignore -->
```ts source="../src/server/index.examples.ts#registerAppTool_appOnlyVisibility"
registerAppTool(
  server,
  "update-quantity",
  {
    description: "Update item quantity in cart",
    inputSchema: z.object({ itemId: z.string(), quantity: z.number() }),
    _meta: {
      ui: {
        resourceUri: "ui://shop/cart.html",
        visibility: ["app"],
      },
    },
  },
  async ({ itemId, quantity }) => {
    const cart = await updateCartItem(itemId, quantity);
    return { content: [{ type: "text", text: JSON.stringify(cart) }] };
  },
);
```

> [!NOTE]
> For full examples that implement this pattern, see: [`examples/system-monitor-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/system-monitor-server) and [`examples/pdf-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/pdf-server).

## Letting users open an App directly

> [!NOTE]
> `entrypoints` is part of the [draft specification](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/draft/apps.mdx). Hosts that don't support it ignore it, and the tool keeps working as an ordinary tool.

By default a View only appears when the agent calls its tool. Add an entry to {@link types!McpUiToolMeta.entrypoints `Tool._meta.ui.entrypoints`} to tell the host that the user can open the View directly, so that the host can offer it in its own UI. A `"global"` entry says that the View is a useful starting point by itself (in a list of apps, for instance). When the user picks it, the host calls the tool with `{}` as arguments, or asks the agent to, and renders the View as for any other tool call.

<!-- prettier-ignore -->
```ts source="../src/server/index.examples.ts#registerAppTool_globalEntrypoint"
registerAppTool(
  server,
  "show-cart",
  {
    title: "Shopping Cart",
    description: "Display the user's shopping cart",
    // Opened with `{}`: no required arguments, and nothing changes
    annotations: { readOnlyHint: true },
    _meta: {
      ui: {
        resourceUri: "ui://shop/cart.html",
        entrypoints: [{ type: "global" }],
      },
    },
  },
  async () => {
    const cart = await getCart();
    return { content: [{ type: "text", text: JSON.stringify(cart) }] };
  },
);
```

Such a tool has to work with no arguments: give it no required inputs, return a result that the View can render from, and don't change anything when called with `{}` (opening a View is not a request to act). The tool's `title` (or `name`) and `icons` are what the host shows, so choose them for people as well as for the model. The tool remains an ordinary tool that the agent can call too, unless you hide it with `visibility: ["app"]`, which does not prevent the user from opening it. Its result may reach the model.

There are two types of entry, and a tool can declare several:

| Entry                | The user opens the View...                    | The host calls the tool with |
| -------------------- | --------------------------------------------- | ---------------------------- |
| `{ type: "global" }` | as a starting point, e.g. from a list of apps | `{}`                         |
| `{ type: "thread" }` | inside a conversation, to which it belongs    | `{}`                         |

Use `"thread"` for a View that makes sense beside a conversation that already exists: its `ui/message` and `ui/update-model-context` requests reach that conversation, and each conversation gets its own View.

Hosts can read the field with {@link app-bridge!getToolEntrypoints `getToolEntrypoints`}, which skips malformed entries.

> [!NOTE]
> For full examples that implement this pattern, see: [`examples/system-monitor-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/system-monitor-server) (`"global"`), [`examples/budget-allocator-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/budget-allocator-server) (`"thread"`) and [`examples/basic-host/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-host) (host).

## Polling for live data

For real-time dashboards or monitoring views, use an app-only tool (with `visibility: ["app"]`) that the App polls at regular intervals.

**Vanilla JS:**

<!-- prettier-ignore -->
```ts source="./patterns.tsx#pollingVanillaJs"
let intervalId: number | null = null;

async function poll() {
  const result = await app.callServerTool({
    name: "poll-data",
    arguments: {},
  });
  updateUI(result.structuredContent);
}

function startPolling() {
  if (intervalId !== null) return;
  poll();
  intervalId = window.setInterval(poll, 2000);
}

function stopPolling() {
  if (intervalId === null) return;
  clearInterval(intervalId);
  intervalId = null;
}

// Clean up when host tears down the view
app.onteardown = async () => {
  stopPolling();
  return {};
};
```

**React:**

<!-- prettier-ignore -->
```tsx source="./patterns.tsx#pollingReact"
useEffect(() => {
  if (!app) return;
  let cancelled = false;

  async function poll() {
    const result = await app!.callServerTool({
      name: "poll-data",
      arguments: {},
    });
    if (!cancelled) setData(result.structuredContent);
  }

  poll();
  const id = setInterval(poll, 2000);
  return () => {
    cancelled = true;
    clearInterval(id);
  };
}, [app]);
```

> [!NOTE]
> For a full example that implements this pattern, see: [`examples/system-monitor-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/system-monitor-server).

## Reading large amounts of data via chunked tool calls

Some host platforms have size limits on tool call responses, so large files (PDFs, images, etc.) cannot be sent in a single response. Use an app-only tool with chunked responses to bypass these limits while keeping the data out of model context.

**Server-side**: Register an app-only tool that returns data in chunks with pagination metadata:

<!-- prettier-ignore -->
```tsx source="./patterns.tsx#chunkedDataServer"
// Define the chunk response schema
const DataChunkSchema = z.object({
  bytes: z.string(), // base64-encoded data
  offset: z.number(),
  byteCount: z.number(),
  totalBytes: z.number(),
  hasMore: z.boolean(),
});

const MAX_CHUNK_BYTES = 500 * 1024; // 500KB per chunk

registerAppTool(
  server,
  "read_data_bytes",
  {
    title: "Read Data Bytes",
    description: "Load binary data in chunks",
    inputSchema: z.object({
      id: z.string().describe("Resource identifier"),
      offset: z.number().min(0).default(0).describe("Byte offset"),
      byteCount: z
        .number()
        .default(MAX_CHUNK_BYTES)
        .describe("Bytes to read"),
    }),
    outputSchema: DataChunkSchema,
    // Hidden from model - only callable by the App
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ id, offset, byteCount }): Promise<CallToolResult> => {
    const data = await loadData(id); // Your data loading logic
    const chunk = data.slice(offset, offset + byteCount);

    return {
      content: [{ type: "text", text: `${chunk.length} bytes at ${offset}` }],
      structuredContent: {
        bytes: Buffer.from(chunk).toString("base64"),
        offset,
        byteCount: chunk.length,
        totalBytes: data.length,
        hasMore: offset + chunk.length < data.length,
      },
    };
  },
);
```

**Client-side**: Loop calling the tool until all chunks are received:

<!-- prettier-ignore -->
```tsx source="./patterns.tsx#chunkedDataClient"
interface DataChunk {
  bytes: string; // base64
  offset: number;
  byteCount: number;
  totalBytes: number;
  hasMore: boolean;
}

async function loadDataInChunks(
  id: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<Uint8Array> {
  const CHUNK_SIZE = 500 * 1024; // 500KB chunks
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let totalBytes = 0;
  let hasMore = true;

  while (hasMore) {
    const result = await app.callServerTool({
      name: "read_data_bytes",
      arguments: { id, offset, byteCount: CHUNK_SIZE },
    });

    if (result.isError || !result.structuredContent) {
      throw new Error("Failed to load data chunk");
    }

    const chunk = result.structuredContent as unknown as DataChunk;
    totalBytes = chunk.totalBytes;
    hasMore = chunk.hasMore;

    // Decode base64 to bytes
    const binaryString = atob(chunk.bytes);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    chunks.push(bytes);

    offset += chunk.byteCount;
    onProgress?.(offset, totalBytes);
  }

  // Combine all chunks into single array
  const fullData = new Uint8Array(totalBytes);
  let pos = 0;
  for (const chunk of chunks) {
    fullData.set(chunk, pos);
    pos += chunk.length;
  }

  return fullData;
}

// Usage: load data with progress updates
loadDataInChunks(resourceId, (loaded, total) => {
  console.log(`Loading: ${Math.round((loaded / total) * 100)}%`);
}).then((data) => {
  console.log(`Loaded ${data.length} bytes`);
});
```

> [!NOTE]
> For a full example that implements this pattern, see: [`examples/pdf-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/pdf-server).

## Giving errors back to the model

**Server-side**: Tool handler validates inputs and returns `{ isError: true, content: [...] }`. The model receives this error through the normal tool call response.

**Client-side**: If a runtime error occurs (e.g., API failure, permission denied, resource unavailable), use {@link app!App.updateModelContext `updateModelContext`} to inform the model:

<!-- prettier-ignore -->
```ts source="../src/app.examples.ts#App_updateModelContext_reportError"
try {
  const _stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  // ... use _stream for transcription
} catch (err) {
  // Inform the model that the app is in a degraded state
  await app.updateModelContext({
    content: [
      {
        type: "text",
        text: "Error: transcription unavailable",
      },
    ],
  });
}
```

## Serving binary blobs via resources

Binary content (e.g., video) can be served via MCP resources as base64-encoded blobs. The server returns the data in the `blob` field of the resource content, and the App fetches it via `resources/read` for use in the browser.

**Server-side**: Register a resource that returns binary data in the `blob` field:

<!-- prettier-ignore -->
```ts source="./patterns.tsx#binaryBlobResourceServer"
server.registerResource(
  "Video",
  new ResourceTemplate("video://{id}", { list: undefined }),
  {
    description: "Video data served as base64 blob",
    mimeType: "video/mp4",
  },
  async (uri, { id }): Promise<ReadResourceResult> => {
    // Fetch or load your binary data
    const idString = Array.isArray(id) ? id[0] : id;
    const buffer = await getVideoData(idString);
    const blob = Buffer.from(buffer).toString("base64");

    return { contents: [{ uri: uri.href, mimeType: "video/mp4", blob }] };
  },
);
```

**Client-side**: Fetch the resource and convert the base64 blob to a data URI:

<!-- prettier-ignore -->
```ts source="./patterns.tsx#binaryBlobResourceClient"
const result = await app.readServerResource({ uri: `video://${videoId}` });

const content = result.contents[0];
if (!content || !("blob" in content)) {
  throw new Error("Resource did not contain blob data");
}

const videoEl = document.querySelector("video")!;
videoEl.src = `data:${content.mimeType!};base64,${content.blob}`;
```

> [!NOTE]
> For a full example that implements this pattern, see: [`examples/video-resource-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/video-resource-server).

## Configuring CSP and CORS

See the dedicated [CSP & CORS](./csp-cors.md) guide in the Security section.

## Adapting to host context (theme, styling, fonts, and safe areas)

The host provides context about its environment via {@link types!McpUiHostContext `McpUiHostContext`}. Use this to adapt your app's appearance and layout:

- **Theme** — Use `[data-theme="dark"]` selectors or `light-dark()` function for theme-aware styles
- **CSS variables** — Use `var(--color-background-primary)`, etc. in your CSS (see {@link types!McpUiStyleVariableKey `McpUiStyleVariableKey`} for a full list)
- **Fonts** — Use `var(--font-sans)` or `var(--font-mono)` with fallbacks (e.g., `font-family: var(--font-sans, system-ui, sans-serif)`)
- **Safe area insets** — Apply padding to avoid device notches, rounded corners, or system UI overlays

**Vanilla JS:**

<!-- prettier-ignore -->
```tsx source="./patterns.tsx#hostContextVanillaJs"
function applyHostContext(ctx: McpUiHostContext) {
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.styles?.css?.fonts) {
    applyHostFonts(ctx.styles.css.fonts);
  }
  if (ctx.safeAreaInsets) {
    mainEl.style.paddingTop = `${ctx.safeAreaInsets.top}px`;
    mainEl.style.paddingRight = `${ctx.safeAreaInsets.right}px`;
    mainEl.style.paddingBottom = `${ctx.safeAreaInsets.bottom}px`;
    mainEl.style.paddingLeft = `${ctx.safeAreaInsets.left}px`;
  }
}

// Apply when host context changes
app.onhostcontextchanged = applyHostContext;

// Apply initial context after connecting
app.connect().then(() => {
  const ctx = app.getHostContext();
  if (ctx) {
    applyHostContext(ctx);
  }
});
```

**React:**

<!-- prettier-ignore -->
```tsx source="./patterns.tsx#hostContextReact"
function MyApp() {
  const [hostContext, setHostContext] = useState<McpUiHostContext>();

  const { app } = useApp({
    appInfo: { name: "MyApp", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (app) => {
      app.onhostcontextchanged = (ctx) => {
        setHostContext((prev) => ({ ...prev, ...ctx }));
      };
    },
  });

  // Set initial host context after connection
  useEffect(() => {
    if (app) {
      setHostContext(app.getHostContext());
    }
  }, [app]);

  // Apply styles when host context changes
  useEffect(() => {
    if (hostContext?.theme) {
      applyDocumentTheme(hostContext.theme);
    }
    if (hostContext?.styles?.variables) {
      applyHostStyleVariables(hostContext.styles.variables);
    }
    if (hostContext?.styles?.css?.fonts) {
      applyHostFonts(hostContext.styles.css.fonts);
    }
  }, [hostContext]);

  return (
    <div
      style={{
        background: "var(--color-background-primary)",
        fontFamily: "var(--font-sans)",
        paddingTop: hostContext?.safeAreaInsets?.top,
        paddingRight: hostContext?.safeAreaInsets?.right,
        paddingBottom: hostContext?.safeAreaInsets?.bottom,
        paddingLeft: hostContext?.safeAreaInsets?.left,
      }}
    >
      Styled with host CSS variables, fonts, and safe area insets
    </div>
  );
}
```

> [!NOTE]
> For full examples that implement this pattern, see: [`examples/basic-server-vanillajs/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-server-vanillajs) and [`examples/basic-server-react/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-server-react).

## Entering / exiting fullscreen

Toggle fullscreen mode by calling {@link app!App.requestDisplayMode `requestDisplayMode`}:

<!-- prettier-ignore -->
```ts source="../src/app.examples.ts#App_requestDisplayMode_toggle"
const container = document.getElementById("main")!;
const ctx = app.getHostContext();
const newMode = ctx?.displayMode === "inline" ? "fullscreen" : "inline";
if (ctx?.availableDisplayModes?.includes(newMode)) {
  const result = await app.requestDisplayMode({ mode: newMode });
  container.classList.toggle("fullscreen", result.mode === "fullscreen");
}
```

Listen for display mode changes via {@link app!App.onhostcontextchanged `onhostcontextchanged`} to update your UI:

<!-- prettier-ignore -->
```ts source="../src/app.examples.ts#App_onhostcontextchanged_respondToDisplayMode"
app.onhostcontextchanged = (ctx) => {
  // Adjust to current display mode
  if (ctx.displayMode) {
    const container = document.getElementById("main")!;
    const isFullscreen = ctx.displayMode === "fullscreen";
    container.classList.toggle("fullscreen", isFullscreen);
  }

  // Adjust display mode controls
  if (ctx.availableDisplayModes) {
    const fullscreenBtn = document.getElementById("fullscreen-btn")!;
    const canFullscreen = ctx.availableDisplayModes.includes("fullscreen");
    fullscreenBtn.style.display = canFullscreen ? "block" : "none";
  }
};
```

In fullscreen mode, remove the container's border radius so content extends to the viewport edges:

```css
#main {
  border-radius: var(--border-radius-lg);

  &.fullscreen {
    border-radius: 0;
  }
}
```

Declare the modes that your View supports on its UI resource, where the host reads them before it renders the View. If the View is mainly useful on a large surface, also declare `fullscreen` as its preferred mode:

<!-- prettier-ignore -->
```ts source="../src/server/index.examples.ts#registerAppResource_withDisplayModes"
registerAppResource(server, "Map", "ui://map/view.html", {}, async () => ({
  contents: [
    {
      uri: "ui://map/view.html",
      mimeType: RESOURCE_MIME_TYPE,
      text: mapHtml,
      _meta: {
        ui: {
          availableDisplayModes: ["inline", "fullscreen"],
          preferredDisplayMode: "fullscreen", // A hint: hosts may ignore it
        },
      },
    },
  ],
}));
```

Put these fields in the same `_meta.ui` as the resource's `csp` and `permissions`: that of the content item replaces that of the listing as a whole.

The preference is a hint that the host may ignore, so read the actual mode from `app.getHostContext()?.displayMode` after `connect()`, and keep the `onhostcontextchanged` handler above. The `availableDisplayModes` app capability (`new App(appInfo, { availableDisplayModes })`) is deprecated, but keep passing the same list there for hosts that do not read the resource's yet.

> [!NOTE]
> For full examples that implement this pattern, see: [`examples/shadertoy-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/shadertoy-server), [`examples/pdf-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/pdf-server), and [`examples/map-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/map-server).

## Passing contextual information from the App to the model

Use {@link app!App.updateModelContext `updateModelContext`} to keep the model informed about what the user is viewing or interacting with. Structure the content with YAML frontmatter for easy parsing:

<!-- prettier-ignore -->
```ts source="../src/app.examples.ts#App_updateModelContext_appState"
const markdown = `---
item-count: ${itemList.length}
total-cost: ${totalCost}
currency: ${currency}
---

User is viewing their shopping cart with ${itemList.length} items selected:

${itemList.map((item) => `- ${item}`).join("\n")}`;

await app.updateModelContext({
  content: [{ type: "text", text: markdown }],
});
```

> [!NOTE]
> For full examples that implement this pattern, see: [`examples/map-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/map-server) and [`examples/transcript-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/transcript-server).

## Sending large follow-up messages

When you need to send more data than fits in a message, use {@link app!App.updateModelContext `updateModelContext`} to set the context first, then {@link app!App.sendMessage `sendMessage`} with a brief prompt to trigger a response:

<!-- prettier-ignore -->
```ts source="../src/app.examples.ts#App_sendMessage_withLargeContext"
const markdown = `---
word-count: ${fullTranscript.split(/\s+/).length}
speaker-names: ${speakerNames.join(", ")}
---

${fullTranscript}`;

// Offload long transcript to model context
await app.updateModelContext({ content: [{ type: "text", text: markdown }] });

// Send brief trigger message
await app.sendMessage({
  role: "user",
  content: [{ type: "text", text: "Summarize the key points" }],
});
```

> [!NOTE]
> For a full example that implements this pattern, see: [`examples/transcript-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/transcript-server).

## Persisting view state

A View loses what it holds in memory whenever its iframe is destroyed: on a page reload, when the conversation is reopened, or when the host unmounts it. The host re-sends the tool input and result, but not what the user did afterwards.

For recoverable view state (e.g., current page in a PDF viewer, camera position in a map), ask the host to keep it with {@link app!App.setViewState `setViewState`}. The host stores it for this View instance (the View it renders for one tool call) and hands it back as `viewState` in {@link app!App.getHostContext `getHostContext()`} the next time it renders that View:

<!-- prettier-ignore -->
```ts source="./patterns.tsx#persistViewState"
await app.connect();

// Restore: the host hands back what this view last saved, or null
const saved = app.getHostContext()?.viewState;
if (saved?.version === 1 && typeof saved.currentPage === "number") {
  showPage(saved.currentPage);
}

// Save as the user changes things, debounced. Each save replaces the last.
let saveTimer: ReturnType<typeof setTimeout> | undefined;
function saveState(state: { currentPage: number }) {
  const viewState = app.getHostCapabilities()?.viewState;
  if (!viewState || viewState.readOnly) return; // see the fallback below
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    app.setViewState({ version: 1, ...state }).catch((err) => {
      console.error("Failed to save view state:", err);
    });
  }, 500);
}

// e.g., saveState({ currentPage: 5 });
```

- Each save replaces the saved state as a whole, and `null` clears it.
- Save as changes happen, debounced: a View can be destroyed without warning.
- Version the state. An older build of your View may have written it.
- In a shared conversation, the host may hand the state to the recipient's View as `readOnly`: restore it, but don't save. Keep secrets out of it.
- The host shows the state neither to the model nor to your server. To tell the model what the user is looking at, use {@link app!App.updateModelContext `updateModelContext`} as well.

**React**: {@link @modelcontextprotocol/ext-apps/react!useViewState `useViewState`} does the restore and the debounced save. Use one such hook per View, with all the state to save in one object, because each save replaces the last. On a host that cannot save view state it behaves like plain `useState`:

<!-- prettier-ignore -->
```tsx source="./patterns.tsx#persistViewStateReact"
type ViewerState = { version: 1; currentPage: number };
const INITIAL_STATE: ViewerState = { version: 1, currentPage: 1 };

function PdfViewer() {
  const { app } = useApp({
    appInfo: { name: "PDF Viewer", version: "1.0.0" },
    capabilities: {},
  });

  // Like useState, but restored from the host and saved back (debounced)
  const [saved, setState] = useViewState<ViewerState>(app, INITIAL_STATE);
  // The saved state may come from an older version of this View
  const state = saved.version === 1 ? saved : INITIAL_STATE;

  return (
    <button
      onClick={() =>
        setState({ ...state, currentPage: state.currentPage + 1 })
      }
    >
      Page {state.currentPage}
    </button>
  );
}
```

### Fallback: `localStorage` with a server-provided key

Not every host can save view state: check `app.getHostCapabilities()?.viewState`. Where it is missing, fall back to [`localStorage`](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage) with a stable identifier provided by the server.

**Server-side**: Tool handler generates a unique `viewUUID` and returns it in `CallToolResult._meta.viewUUID`:

<!-- prettier-ignore -->
```tsx source="./patterns.tsx#persistDataServer"
// In your tool callback, include viewUUID in the result metadata.
return {
  content: [{ type: "text", text: `Displaying PDF viewer for "${title}"` }],
  structuredContent: { url, title, pageCount, initialPage: 1 },
  _meta: {
    viewUUID: randomUUID(),
  },
};
```

**Client-side**: Receive the UUID in {@link app!App.ontoolresult `ontoolresult`} and use it as the storage key:

<!-- prettier-ignore -->
```tsx source="./patterns.tsx#persistData"
// Store the viewUUID received from the server
let viewUUID: string | undefined;

// Helper to save state to localStorage
function saveState<T>(state: T): void {
  if (!viewUUID) return;
  try {
    localStorage.setItem(viewUUID, JSON.stringify(state));
  } catch (err) {
    console.error("Failed to save view state:", err);
  }
}

// Helper to load state from localStorage
function loadState<T>(): T | null {
  if (!viewUUID) return null;
  try {
    const saved = localStorage.getItem(viewUUID);
    return saved ? (JSON.parse(saved) as T) : null;
  } catch (err) {
    console.error("Failed to load view state:", err);
    return null;
  }
}

// Receive viewUUID from the tool result
app.ontoolresult = (result) => {
  viewUUID = result._meta?.viewUUID
    ? String(result._meta.viewUUID)
    : undefined;

  // Restore any previously saved state
  const savedState = loadState<{ currentPage: number }>();
  if (savedState) {
    // Apply restored state to your UI...
  }
};

// Call saveState() whenever your view state changes
// e.g., saveState({ currentPage: 5 });
```

Compared with `setViewState`, this fallback asks more of you and promises less:

|                | `setViewState`                                                    | `viewUUID` + `localStorage`                                                                                       |
| -------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Storage key    | Derived by the host                                               | Your server makes a `viewUUID` and returns it in every tool result                                                |
| Available      | Right after `connect()`                                           | Only once the tool result arrives                                                                                 |
| Where it lives | With the host, which may let it follow the user to another device | In one browser, under the sandbox origin that the host assigned, if that origin allows storage and stays the same |
| Cleanup        | Deleted with the conversation                                     | Never                                                                                                             |
| Needs          | A host that advertises `viewState`                                | Nothing from the host                                                                                             |

For state that represents user effort (e.g., saved bookmarks, annotations, custom configurations), consider persisting it server-side using [app-only tools](#tools-that-are-private-to-apps) instead. Pass the `viewUUID` to the app-only tool to scope the saved data to that view instance.

> [!NOTE]
> For full examples that use `setViewState` with the `localStorage` fallback, see: [`examples/pdf-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/pdf-server) (persists current page) and [`examples/map-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/map-server) (persists camera position). For `useViewState`, see [`examples/basic-server-react/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-server-react).

## Pausing computation-heavy views when offscreen

Views with animations, WebGL rendering, or polling can consume significant CPU/GPU even when scrolled offscreen. Use [`IntersectionObserver`](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API) to pause expensive operations when the view isn't visible:

<!-- prettier-ignore -->
```tsx source="./patterns.tsx#visibilityBasedPause"
// Use IntersectionObserver to pause when view scrolls out of view
const observer = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    if (entry.isIntersecting) {
      animation.play(); // or startPolling(), etc
    } else {
      animation.pause(); // or stopPolling(), etc
    }
  });
});
observer.observe(container);

// Clean up when the host tears down the view
app.onteardown = async () => {
  observer.disconnect();
  animation.pause();
  return {};
};
```

> [!NOTE]
> For full examples that implement this pattern, see: [`examples/shadertoy-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/shadertoy-server) and [`examples/threejs-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/threejs-server).

## Lowering perceived latency

Use {@link app!App.ontoolinputpartial `ontoolinputpartial`} to receive streaming tool arguments as they arrive. This lets you show a loading preview before the complete input is available, such as streaming code into a `<pre>` tag before executing it, partially rendering a table as data arrives, or incrementally populating a chart.

<!-- prettier-ignore -->
```ts source="../src/app.examples.ts#App_ontoolinputpartial_progressiveRendering"
const codePreview = document.querySelector<HTMLPreElement>("#code-preview")!;
const canvas = document.querySelector<HTMLCanvasElement>("#canvas")!;

app.ontoolinputpartial = (params) => {
  codePreview.textContent = (params.arguments?.code as string) ?? "";
  codePreview.style.display = "block";
  canvas.style.display = "none";
};

app.ontoolinput = (params) => {
  codePreview.style.display = "none";
  canvas.style.display = "block";
  render(params.arguments?.code as string);
};
```

> [!IMPORTANT]
> Partial arguments are "healed" JSON — the host closes unclosed brackets/braces to produce valid JSON. This means objects may be incomplete (e.g., the last item in an array may be truncated). Don't rely on partial data for critical operations; use it only for preview UI.

_See [`examples/threejs-server/`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/threejs-server) for a full implementation of this pattern._

## Using UI Data in Tool Call Responses

Sometimes an MCP server needs user interaction to form its tool response. Since MCP Apps can be displayed before the tool call completes, you can use a combination of model-visible and app-only tools to collect user input and incorporate it into the final response.

The pattern works as follows:

1. Register a model-visible tool (e.g., `pick_color`) that displays a UI and waits for user input
2. Register an [app-only tool](#tools-that-are-private-to-apps) (e.g., `user_picked_color`) that the UI calls when the user completes their selection
3. The UI receives tool arguments via `ontoolinput`, then calls the app-only tool when the user finishes
4. The model-visible tool's handler resolves only after the app-only tool is called

**Server-side**: Register both tools — one that waits for user input, and one that the UI calls to submit the result:

<!-- prettier-ignore -->
```ts source="./patterns.tsx#uiDataToolResponseServer"
// Map of pending color picks waiting for user input
const pendingColorPicks = new Map<
  string,
  { resolve: (color: string) => void }
>();

// 1. Model-visible tool that displays the color picker UI
registerAppTool(
  server,
  "pick_color",
  {
    title: "Pick Color",
    description: "Let the user pick a color",
    inputSchema: {
      requestId: z.string().describe("Unique ID for this request"),
      defaultColor: z.string().optional().describe("Initial color value"),
    },
    _meta: { ui: { resourceUri: "ui://colors/picker.html" } },
  },
  async ({ requestId, defaultColor }) => {
    // Wait for the user to pick a color via the UI
    const pickedColor = await new Promise<string>((resolve) => {
      pendingColorPicks.set(requestId, { resolve });
    });

    return {
      content: [{ type: "text", text: `User selected: ${pickedColor}` }],
      structuredContent: { color: pickedColor },
    };
  },
);

// 2. App-only tool that the UI calls when user finishes picking
registerAppTool(
  server,
  "user_picked_color",
  {
    title: "User Picked Color",
    description: "Called by the UI when user selects a color",
    inputSchema: {
      requestId: z.string().describe("Request ID from pick_color"),
      color: z.string().describe("The color the user picked"),
    },
    // Hidden from model - only callable by the App
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ requestId, color }) => {
    const pending = pendingColorPicks.get(requestId);
    if (pending) {
      pending.resolve(color);
      pendingColorPicks.delete(requestId);
      return { content: [{ type: "text", text: "Color submitted" }] };
    }
    return {
      isError: true,
      content: [{ type: "text", text: "No pending request found" }],
    };
  },
);
```

> [!NOTE]
> Because it may take users a while to interact the UI, servers should consider using [tasks](https://modelcontextprotocol.io/specification/draft/basic/utilities/tasks) for reliability and network fault-tolerance.

**Client-side**: The UI receives the request ID, displays the picker, and calls the app-only tool when the user makes a selection:

<!-- prettier-ignore -->
```ts source="./patterns.tsx#uiDataToolResponseClient"
let requestId: string | undefined;

// Receive the request ID from the tool input
app.ontoolinput = (params) => {
  requestId = params.arguments?.requestId as string;
  const defaultColor = (params.arguments?.defaultColor as string) ?? "#000000";
  initializeColorPicker(defaultColor);
};

// When user picks a color, call the app-only tool to complete the request
async function onColorSelected(color: string) {
  if (!requestId) return;

  await app.callServerTool({
    name: "user_picked_color",
    arguments: { requestId, color },
  });
}

// Example: Wire up a color input
const colorInput = document.querySelector<HTMLInputElement>("#color-picker");
colorInput?.addEventListener("change", () => {
  onColorSelected(colorInput.value);
});
```
