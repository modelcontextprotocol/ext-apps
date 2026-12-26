import { expect, test } from "@playwright/test";

test.skip(
  !!process.env.EXAMPLE && process.env.EXAMPLE !== "basic-server-vanillajs",
  "needs basic-server-vanillajs",
);

test("each host frame uses its own visible panel title", async ({ page }) => {
  await page.goto("/?theme=hide");
  const servers = page.getByRole("combobox", { name: "Server" });
  await expect(servers).toBeEnabled({ timeout: 30000 });
  await servers.selectOption({ label: "Basic MCP App Server (Vanilla JS)" });
  const call = page.getByRole("button", { name: "Call Tool" });
  const frames = page.locator("iframe");
  const panels = page.locator('[class*="toolCallInfoPanel"]');

  for (const count of [1, 2]) {
    await call.click();
    await expect(frames).toHaveCount(count);
    // Wait for the real tool response in each View without assuming a
    // particular number of sandbox layers.
    await expect(async () => {
      const times = await Promise.all(
        page
          .frames()
          .map((frame) => frame.locator("#server-time").allTextContents()),
      );
      expect(
        times.flat().filter((t) => /^\d{4}-\d\d-\d\dT/.test(t)),
      ).toHaveLength(count);
    }).toPass({ timeout: 10000 });
  }

  const checkPanel = async (index: number) => {
    const panel = panels.nth(index);
    const frame = panel.locator("iframe");
    const title = panel
      .getByText(/^Basic MCP App Server \(Vanilla JS\):\s*\S/)
      .filter({ visible: true });
    await expect(title).toBeVisible();
    await expect(frame).toHaveAccessibleName(await title.innerText());

    // Both calls have the same name. Check that each points to its own title.
    const id = await title.getAttribute("id");
    expect(id).toBeTruthy();
    await expect(page.locator(`[id="${id}"]`)).toHaveCount(1);
    await expect(frame).toHaveAttribute("aria-labelledby", id!);
    return id;
  };

  const first = await checkPanel(0);
  const second = await checkPanel(1);
  expect(first).not.toBe(second);
  await panels.first().getByTitle("Close").click();
  await expect(frames).toHaveCount(1);
  expect(await checkPanel(0)).toBe(second);
});
