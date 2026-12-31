/**
 * Tool result age (`resultAgeMs`), end to end.
 *
 * basic-host keeps tool results in its own localStorage and sends them again
 * after a reload of the page. The View must be told how old they are.
 */
import { test, expect, type Page } from "@playwright/test";

const SERVER_NAME = "Basic MCP App Server (React)";
const TOOL_CALLS_KEY = "basic-host:tool-calls";
const DAY_MS = 86400000;
const LOG_PREFIX = "[tool-result-age]";

/** Collects the `resultAgeMs` of each tool result that reaches the View's own iframe. */
async function collectAges(page: Page) {
  const ages: unknown[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith(LOG_PREFIX)) {
      ages.push(JSON.parse(text.slice(LOG_PREFIX.length)));
    }
  });
  await page.addInitScript((prefix) => {
    // page > iframe (sandbox) > iframe (View)
    if (window.parent === window || window.parent === window.top) return;
    const report = ({ data }: MessageEvent) => {
      if (data?.method !== "ui/notifications/tool-result") return;
      const ui = data.params._meta?.["io.modelcontextprotocol/ui"];
      console.log(prefix + JSON.stringify(ui?.resultAgeMs ?? null));
    };
    // The sandbox loads the View with document.open(), which removes listeners
    // that are already there, so listen when the View itself starts to.
    const addEventListener = window.addEventListener;
    window.addEventListener = function (
      this: Window,
      ...args: Parameters<typeof addEventListener>
    ) {
      if (args[0] === "message") {
        addEventListener.call(window, "message", report as EventListener);
      }
      return addEventListener.apply(this, args);
    } as typeof addEventListener;
  }, LOG_PREFIX);
  return ages;
}

// Only meaningful when the React example is among the running servers
const EXAMPLE_FILTER = process.env.EXAMPLE;
test.skip(
  !!EXAMPLE_FILTER && EXAMPLE_FILTER !== "basic-server-react",
  "needs basic-server-react",
);

test("a result sent again after a reload carries its age", async ({ page }) => {
  const ages = await collectAges(page);
  await page.goto("/?theme=hide");
  await expect(page.locator("select").first()).toBeEnabled({ timeout: 30000 });
  await page.locator("select").first().selectOption({ label: SERVER_NAME });
  await page.click('button:has-text("Call Tool")');

  await expect.poll(() => ages.length, { timeout: 30000 }).toBe(1);
  expect(ages[0]).toBeGreaterThanOrEqual(0);
  expect(ages[0]).toBeLessThan(60000);

  // As if the host had received the result a day ago
  await page.evaluate(
    ([key, day]) => {
      const calls = JSON.parse(localStorage.getItem(key) ?? "[]");
      for (const call of calls) call.receivedAt -= day;
      localStorage.setItem(key, JSON.stringify(calls));
    },
    [TOOL_CALLS_KEY, DAY_MS] as const,
  );
  await page.reload();

  await expect.poll(() => ages.length, { timeout: 30000 }).toBe(2);
  expect(ages[1]).toBeGreaterThanOrEqual(DAY_MS);
  expect(ages[1]).toBeLessThan(DAY_MS + 120000);
});
