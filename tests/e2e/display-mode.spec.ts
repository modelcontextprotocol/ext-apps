/**
 * Display modes declared on the UI resource, end to end.
 *
 * The View is debug-server, which shows `hostContext.displayMode` and has a
 * button per mode. Its resource declares no modes, so each test adds some to
 * the `resources/read` result on its way to basic-host.
 */
import { test, expect, type Page } from "@playwright/test";

const EXAMPLE_FILTER = process.env.EXAMPLE;
test.skip(
  !!EXAMPLE_FILTER && EXAMPLE_FILTER !== "debug-server",
  "needs debug-server",
);

async function openApp(page: Page, ui: Record<string, unknown>) {
  await page.route("**/mcp", async (route) => {
    if (route.request().postDataJSON()?.method !== "resources/read") {
      return route.fallback();
    }
    const response = await route.fetch();
    // The message is the whole body (JSON) or its `data:` line (SSE)
    const body = (await response.text()).replace(/\{.*\}/, (json) => {
      const message = JSON.parse(json);
      message.result.contents[0]._meta = { ui };
      return JSON.stringify(message);
    });
    await route.fulfill({ response, body });
  });

  await page.goto("/?theme=hide");
  const servers = page.locator("select").first();
  await expect(servers).toBeEnabled({ timeout: 30000 });
  await servers.selectOption({ label: "Debug MCP App Server" });
  await page.click('button:has-text("Call Tool")');

  const app = page.frameLocator("iframe").frameLocator("iframe");
  return {
    app,
    shownMode: app.locator('dt:text-is("Display Mode") + dd'),
    exitButton: page.getByRole("button", { name: "Exit fullscreen" }),
  };
}

test("starts in the preferred mode, and the user can leave it", async ({
  page,
}) => {
  const { app, shownMode, exitButton } = await openApp(page, {
    availableDisplayModes: ["inline", "fullscreen"],
    preferredDisplayMode: "fullscreen",
  });
  await expect(shownMode).toHaveText("fullscreen");
  // Learned from the `ui/initialize` result, not from a later change
  await expect(app.locator("#event-log")).not.toContainText("displayMode");

  await exitButton.click();
  await expect(app.locator("#event-log")).toContainText("displayMode");
  await expect(shownMode).toHaveText("inline");
  await expect(exitButton).toBeHidden();
});

test("does not apply the preference to a call restored after a reload", async ({
  page,
}) => {
  const { shownMode, exitButton } = await openApp(page, {
    availableDisplayModes: ["inline", "fullscreen"],
    preferredDisplayMode: "fullscreen",
  });
  await expect(shownMode).toHaveText("fullscreen");
  // The host restores a call only once it has stored its result
  await expect
    .poll(() => page.evaluate(() => localStorage["basic-host:tool-calls"]))
    .toContain('"result"');

  await page.reload();
  await expect(shownMode).toHaveText("inline");
  await expect(exitButton).toBeHidden();
});

test("starts inline without a preference", async ({ page }) => {
  const { shownMode, exitButton } = await openApp(page, {
    availableDisplayModes: ["inline", "fullscreen"],
  });
  await expect(shownMode).toHaveText("inline");
  await expect(exitButton).toBeHidden();
});

test("never shows the View in a mode that the resource does not list", async ({
  page,
}) => {
  const { app, shownMode, exitButton } = await openApp(page, {
    availableDisplayModes: ["inline"],
    preferredDisplayMode: "fullscreen",
  });
  await expect(shownMode).toHaveText("inline");

  await app.locator("#display-fullscreen-btn").click();
  await expect(app.locator("#event-log")).toContainText("display-mode-result");
  await expect(shownMode).toHaveText("inline");
  await expect(exitButton).toBeHidden();
});

test("closes a fullscreen-only View when the user leaves fullscreen", async ({
  page,
}) => {
  const { shownMode, exitButton } = await openApp(page, {
    availableDisplayModes: ["fullscreen"],
  });
  await expect(shownMode).toHaveText("fullscreen");

  await exitButton.click();
  await expect(page.locator("iframe")).toHaveCount(0);
});
