import { expect, test, type Locator } from "@playwright/test";

test.skip(
  !!process.env.EXAMPLE && process.env.EXAMPLE !== "basic-server-vanillajs",
  "needs basic-server-vanillajs",
);

// On macOS WebKit, Option+Tab includes buttons in keyboard navigation.
function tabKey(browserName: string) {
  return browserName === "webkit" && process.platform === "darwin"
    ? "Alt+Tab"
    : "Tab";
}

test.beforeEach(async ({ page }) => {
  await page.goto("/?theme=hide");
  const servers = page.getByRole("combobox", { name: "Server" });
  await expect(servers).toBeEnabled({ timeout: 30000 });
  await servers.selectOption({ label: "Basic MCP App Server (Vanilla JS)" });
  await page.getByRole("button", { name: "Call Tool" }).click();
  await expect(page.getByText(/Tool Result/).first()).toBeVisible();
});

test("keyboard users can inspect the full tool input and result", async ({
  page,
  browserName,
}) => {
  const tab = tabKey(browserName);
  const servers = page.getByRole("combobox", { name: "Server" });
  const input = page.getByRole("button", { name: /^Tool Input / });
  const result = page.getByRole("button", { name: /^Tool Result / });

  async function exercise(button: Locator, label: string) {
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute("aria-expanded", "false");
    const full = button.locator("..").locator("pre");
    let text = "";
    for (const key of ["Enter", "Space"]) {
      await page.keyboard.press(key);
      await expect(button).toHaveAttribute("aria-expanded", "true");
      await expect(button).toBeFocused();
      await expect(full).toBeVisible();
      const current = await full.innerText();
      if (text) expect(current).toBe(text);
      text = current;
      await expect(button).toHaveAccessibleName(
        `${label} ${text.length} chars`,
      );
      await page.keyboard.press(key);
      await expect(button).toHaveAttribute("aria-expanded", "false");
      await expect(full).toBeHidden();
      await expect(button).toBeFocused();
    }
    return text;
  }

  // Approach each disclosure from an adjacent host control.
  await page.locator('button[title="Close"]').focus();
  await page.keyboard.press(tab);
  expect(JSON.parse(await exercise(input, "Tool Input"))).toEqual({});
  await servers.focus();
  await page.keyboard.press(`Shift+${tab}`);
  const text = await exercise(result, "Tool Result");
  const time = JSON.parse(text).structuredContent.time;
  expect(time).toMatch(/^\d{4}-\d\d-\d\dT/);
  const app = page.frameLocator("iframe").frameLocator("iframe");
  await expect(app.locator("#server-time")).toHaveText(time, {
    timeout: 10000,
  });

  await result.click();
  const full = result.locator("..").locator("pre");
  await expect(full).toBeVisible();
  expect(await full.innerText()).toBe(text);
  // Clicking the text to select it should leave the result open.
  await full.click();
  await expect(result).toHaveAttribute("aria-expanded", "true");
  await expect(full).toBeVisible();
});

test("keyboard users can scroll an overflowing message", async ({
  page,
  browserName,
}) => {
  const tab = tabKey(browserName);
  const app = page.frameLocator("iframe").frameLocator("iframe");
  await expect(app.locator("#server-time")).toHaveText(/^\d{4}-/);
  const box = app.locator("#message-text");
  const text = "A line of text.\n".repeat(40);
  await box.click();
  await box.fill(text);
  await expect(box).toHaveValue(text);
  await app.getByRole("button", { name: "Send Message" }).click();
  const messages = page.getByRole("button", {
    name: "Messages 1 message",
    exact: true,
  });
  await expect(messages).toBeVisible();
  await page.getByRole("combobox", { name: "Server" }).focus();
  await page.keyboard.press(`Shift+${tab}`); // Tool Result
  await page.keyboard.press(`Shift+${tab}`); // Messages
  await expect(messages).toBeFocused();
  await page.keyboard.press("Enter");
  const full = messages.locator("..").locator("pre");
  await expect(full).toContainText("A line of text.");
  await page.keyboard.press(tab);
  await expect(full).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => full.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press(`Shift+${tab}`);
  await expect(messages).toBeFocused();
  await page.keyboard.press("Space");
  await expect(full).toBeHidden();
});
