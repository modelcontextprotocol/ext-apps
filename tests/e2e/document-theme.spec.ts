import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test("useDocumentTheme picks up the host theme applied on mount and later changes", async ({
  page,
}) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "jsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { useDocumentTheme, useHostStyles } from "@modelcontextprotocol/ext-apps/react";

        function View() {
          useHostStyles(null, { theme: "dark" });
          return <output>{useDocumentTheme()}</output>;
        }

        createRoot(document.getElementById("root")).render(<View />);
      `,
    },
    jsx: "automatic",
    bundle: true,
    write: false,
  });

  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: outputFiles[0].text });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("output")).toHaveText("dark");

  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await expect(page.locator("output")).toHaveText("light");
});
