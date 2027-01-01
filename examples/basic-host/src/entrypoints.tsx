/**
 * The tools that the user can open from this host's own UI, without the
 * agent: those whose server declares an entrypoint (`_meta.ui.entrypoints`).
 */
import { getToolEntrypoints } from "@modelcontextprotocol/ext-apps/app-bridge";
import { getDisplayName, type Tool } from "@modelcontextprotocol/client";
import { use, useMemo } from "react";
import { callTool, log, type ServerInfo, type ToolCallInfo } from "./implementation";
import styles from "./index.module.css";

interface Entrypoint {
  server: ServerInfo;
  tool: Tool;
}

/**
 * List the tools that declare a `"global"` or `"thread"` entrypoint. Both open
 * with no arguments, so a tool whose input schema has required properties is
 * left out, whatever it declares.
 *
 * This host makes the call itself, so `visibility` does not apply.
 */
function listEntrypoints(servers: ServerInfo[], type: "global" | "thread"): Entrypoint[] {
  return servers.flatMap((server) =>
    Array.from(server.tools.values())
      .filter((tool) => {
        if (!getToolEntrypoints(tool).some((entrypoint) => entrypoint.type === type)) return false;
        if (tool.inputSchema.required?.length) {
          log.warn(`Ignoring the "${type}" entrypoint of ${tool.name}: its input schema has required properties`);
          return false;
        }
        return true;
      })
      .map((tool) => ({ server, tool })));
}

interface EntrypointButtonProps extends Entrypoint {
  onClick: () => void;
}
function EntrypointButton({ server, tool, onClick }: EntrypointButtonProps) {
  return (
    <button title={tool.description} onClick={onClick}>
      {getDisplayName(tool)}
      {/* The label is the server's own text: say whose it is */}
      <span className={styles.entrypointServer}>{server.name}</span>
    </button>
  );
}

interface EntrypointsProps {
  serversPromise: Promise<ServerInfo[]>;
  addToolCall: (info: ToolCallInfo) => void;
}

/**
 * Lists the entrypoints of all servers. Renders nothing when no server
 * declares one. Every call here is made on the user's click, never on load.
 */
export function Entrypoints({ serversPromise, addToolCall }: EntrypointsProps) {
  const servers = use(serversPromise);
  const globals = useMemo(() => listEntrypoints(servers, "global"), [servers]);
  const threads = useMemo(() => listEntrypoints(servers, "thread"), [servers]);

  return (
    <>
      {globals.length > 0 && (
        <div className={styles.entrypoints}>
          <span title="Global entrypoints: starting points, outside any conversation">Apps</span>
          {globals.map((entrypoint, i) => (
            <EntrypointButton key={i} {...entrypoint} onClick={() => addToolCall(callTool(entrypoint.server, entrypoint.tool.name, {}))} />
          ))}
        </div>
      )}
      {threads.length > 0 && (
        // This page is this host's one conversation, so these open in it like the others
        <div className={styles.entrypoints}>
          <span title="Thread entrypoints: opened inside a conversation, to which they belong">In this conversation</span>
          {threads.map((entrypoint, i) => (
            <EntrypointButton key={i} {...entrypoint} onClick={() => addToolCall(callTool(entrypoint.server, entrypoint.tool.name, {}))} />
          ))}
        </div>
      )}
    </>
  );
}
