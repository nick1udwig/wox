import { expect, test, type Page } from "@playwright/test";

async function unlock(page: Page) {
  await page.goto("/");
  await page.getByLabel("PIN or passphrase").fill("123456");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByLabel("Post text")).toBeVisible();
}

async function connectFixture(page: Page) {
  await page.goto("/api/x/connect/start");
  await expect(page).toHaveURL(/\/write$/);
  await expect(page.getByLabel("Post text")).toBeEnabled();
}

test("PIN gate, fixture connection, writing, and explicit lock", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "A quieter door into X." })).toBeVisible();
  await unlock(page);
  await connectFixture(page);

  const requestIds: string[] = [];
  await page.route("**/api/posts", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const payload = route.request().postDataJSON() as { clientRequestId: string };
    requestIds.push(payload.clientRequestId);
    if (requestIds.length === 1) {
      await route.fetch();
      return route.abort("failed");
    }
    return route.continue();
  });
  const composer = page.getByLabel("Post text");
  await composer.fill("A deliberate post from the browser test.");
  await page.getByRole("button", { name: /^Post/ }).click();
  await expect(page.getByRole("button", { name: /^Post/ })).toBeEnabled();
  await page.getByRole("button", { name: /^Post/ }).click();
  await expect(page.getByRole("heading", { name: "Your post is live." })).toBeVisible();
  expect(requestIds).toHaveLength(2);
  expect(requestIds[1]).toBe(requestIds[0]);

  await page.getByRole("link", { name: "Settings" }).first().click();
  await expect(page.getByRole("checkbox", { name: /Keep @ history to one month/ })).toBeChecked();
  await page.getByRole("button", { name: "Lock wox" }).click();
  await expect(page.getByRole("heading", { name: "A quieter door into X." })).toBeVisible();
});

test("bounded Inbox and self-serve Open fallback", async ({ page }) => {
  await unlock(page);
  await connectFixture(page);
  await page.getByRole("link", { name: /Inbox/ }).first().click();
  await expect(page.getByRole("tab", { name: "All", exact: true })).toBeVisible();
  await expect(page.locator("[data-post-id]")).toHaveCount(4);
  await expect(page.getByRole("tab", { name: /Unread/ })).toContainText("4");
  await page.getByRole("button", { name: "Pull older @s" }).click();
  await expect(page.getByRole("status")).toContainText("No more @s within the one-month history limit.");

  await page.getByRole("link", { name: "Open detail" }).first().click();
  await expect(page.getByRole("heading", { name: "Conversation" })).toBeVisible();
  await page.getByLabel("Post text").fill("Thanks for following up.");
  await page.getByRole("button", { name: /^Reply/ }).click();
  await expect(page.getByRole("status")).toContainText("Posted to X.");
  await expect(page.getByText("Thanks for following up.")).toBeVisible();
  await page.getByRole("link", { name: "Inbox" }).first().click();
  await expect(page.getByRole("tab", { name: /Unread/ })).toContainText("3");

  await page.getByRole("link", { name: "Open" }).first().click();
  await page.getByLabel("X post URL or ID").fill("1899999999999999999");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByText("This reply must happen in X.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Reply/ })).toBeDisabled();
});

test("an existing draft stays editable when the connection drops", async ({ page, context }) => {
  await unlock(page);
  await connectFixture(page);
  const composer = page.getByLabel("Post text");
  await composer.fill("This draft must remain in IndexedDB while offline.");
  await page.waitForTimeout(400);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.getByLabel("Post text")).toHaveValue("This draft must remain in IndexedDB while offline.");

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Your local draft is still here." })).toBeVisible();
  await expect(page.getByLabel("Post text")).toHaveValue("This draft must remain in IndexedDB while offline.");
  await expect(page.getByLabel("Post text")).toBeEditable();
  await expect(page.getByRole("button", { name: /^Post/ })).toBeDisabled();
  await context.setOffline(false);
  await expect(page.getByLabel("Post text")).toBeVisible();
});

test("picked and pasted images preview, survive a reload, and publish without text", async ({ page }) => {
  await unlock(page);
  await connectFixture(page);
  const pixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  await page.locator('input[type="file"]').setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: pixel });
  await expect(page.getByAltText("pixel.png")).toBeVisible();
  await page.getByLabel("Post text").evaluate((textarea, bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], "clipboard.png", { type: "image/png" }));
    textarea.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }));
  }, [...pixel]);
  await expect(page.getByAltText("clipboard.png")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Image attached from clipboard.");
  await expect(page.getByRole("button", { name: /^Post/ })).toBeEnabled();

  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.getByAltText("pixel.png")).toBeVisible();
  await expect(page.getByAltText("clipboard.png")).toBeVisible();
  await page.getByRole("button", { name: /^Post/ }).click();
  await expect(page.getByRole("heading", { name: "Your post is live." })).toBeVisible();
  await expect(page.getByAltText("pixel.png")).toBeVisible();
});

test("@mobile primary flows fit a narrow viewport", async ({ page }) => {
  await unlock(page);
  await connectFixture(page);
  await page.getByRole("link", { name: /Inbox/ }).last().click();
  await expect(page.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Unread/ })).toBeVisible();
  await expect(page.locator("body")).not.toHaveCSS("overflow-x", "scroll");
});
