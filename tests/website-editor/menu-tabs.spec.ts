import { test, expect, type APIRequestContext, type FrameLocator, type Page } from "@playwright/test";
import type { DraftStatePayload } from "../../src/lib/website-v3/types";
import { normalizeSiteColors, type SiteColorStyle } from "../../src/lib/website-v3/site-colors";
import { normalizeWebsiteHeader } from "../../src/lib/website-v3/header";

// FOODY_MENU_TABS=1 runs two synthetic cartes through the real Web renderer.
test("menu tabs stay separate from group styling in preview and published desktop/mobile pages", async ({ page, context, request }) => {
  test.skip(process.env.FOODY_MENU_TABS !== "1", "Requires the isolated two-menu fixture");
  test.setTimeout(480_000);
  await openTwoMenuEditor(page, request, { bar_background: "#2c1b05", category_text: "#cccccc", active_text: "#ffffff" });
  await expect(page.getByText("Les cartes ont leurs propres onglets soulignés.", { exact: false })).toBeVisible();
  const preview = page.frameLocator("iframe");
  await expect(preview.getByRole("tab", { name: "BASSARI" })).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: "Aperçu", exact: true }).click();
  await assertMenuLevels(preview);
  await page.getByRole("button", { name: "Fermer l’aperçu", exact: true }).click();
  const categorySettings = page.locator("details").filter({ has: page.locator("summary", { hasText: "Menu des catégories" }) });
  await categorySettings.locator("summary").click();
  const showCategories = categorySettings.getByRole("switch", { name: "Menu des catégories", exact: true });
  await showCategories.uncheck();
  await expect(preview.locator(".order-menu-categories")).toHaveCount(0);
  await expect(preview.getByRole("tab", { name: "HALAVI" })).toBeVisible();
  await page.getByRole("button", { name: "Aperçu", exact: true }).click();
  await preview.getByRole("tab", { name: "HALAVI" }).click();
  await expect(preview.getByRole("button", { name: "Pizza démo", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Fermer l’aperçu", exact: true }).click();
  await showCategories.check();
  await expect(preview.locator(".order-menu-categories")).toContainText("Pizzas");
  await categorySettings.getByRole("button", { name: "Modifier les couleurs de ce style", exact: true }).click();
  const element = page.getByRole("combobox", { name: "Élément à modifier" });
  await expect(element).toHaveValue("category_text");
  const menuText = page.locator('[data-color-role="menu.menu_text"]');
  const setColor = async (role: string, color: string) => {
    await element.selectOption(role);
    const input = page.locator('.sqe-color-role input[type="text"]');
    await expect(input).toHaveCount(1);
    await input.fill(color);
    await input.press("Enter");
  };
  // The absent menu role has its own automatic color, independently of category overrides.
  await expect(preview.getByRole("tab", { name: "HALAVI" })).toHaveCSS("color", "rgb(255, 255, 255)");
  await setColor("menu_text", "#eecc55");
  await expect(preview.getByRole("tab", { name: "HALAVI" })).toHaveCSS("color", "rgb(238, 204, 85)");
  await expect(preview.locator(".order-menu-categories a").nth(1)).toHaveCSS("color", "rgb(204, 204, 204)");
  await setColor("category_text", "#99aabb");
  await expect(preview.getByRole("tab", { name: "HALAVI" })).toHaveCSS("color", "rgb(238, 204, 85)");
  await expect(preview.locator(".order-menu-categories a").nth(1)).toHaveCSS("color", "rgb(153, 170, 187)");
  await element.selectOption("menu_text");
  await menuText.getByRole("button", { name: "Rétablir automatique", exact: true }).click();
  await expect(preview.getByRole("tab", { name: "HALAVI" })).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(preview.locator(".order-menu-categories a").nth(1)).toHaveCSS("color", "rgb(153, 170, 187)");
  await menuText.locator('input[type="text"]').fill("#eecc55");
  await menuText.locator('input[type="text"]').press("Enter");
  await expect.poll(async () => (await (await request.get("http://127.0.0.1:18081/api/v1/restaurants/1/website-draft")).json()).state.config.custom_palette.color_styles.styles[0].menu)
    .toMatchObject({ menu_text: "#eecc55", category_text: "#99aabb" });
  await page.reload();
  await expect(preview.getByRole("tab", { name: "BASSARI" })).toHaveCSS("color", "rgb(238, 204, 85)");
  await expect(preview.locator(".order-menu-categories a").nth(1)).toHaveCSS("color", "rgb(153, 170, 187)");
  const publish = page.getByRole("button", { name: "Publier", exact: true });
  await expect(publish).not.toHaveAttribute("title", /.+/);
  const published = page.waitForResponse(value => value.url().endsWith("/website-publish") && value.request().method() === "POST");
  await publish.click();
  expect((await published).ok()).toBe(true);

  const storefront = await context.newPage();
  for (const [width, language] of [[1280, "fr"], [390, "fr"], [320, "he"]] as const) {
    await storefront.setViewportSize({ width, height: 800 });
    await storefront.goto(`http://localhost:3000/r/atelier-foody/order?lang=${language}`);
    await assertMenuLevels(storefront, language === "he");
    await expect(storefront.locator(".website-order-navigation")).toHaveCSS("background-color", "rgb(44, 27, 5)");
    await expect(storefront.getByRole("tab", { name: "BASSARI" })).toHaveCSS("color", "rgb(238, 204, 85)");
    await expect(storefront.locator(".order-menu-categories a").nth(1)).toHaveCSS("color", "rgb(153, 170, 187)");
    const bassari = storefront.getByRole("tab", { name: "BASSARI" });
    const halavi = storefront.getByRole("tab", { name: "HALAVI" });
    await halavi.focus();
    await halavi.press(language === "he" ? "ArrowRight" : "ArrowLeft");
    await expect(bassari).toBeFocused();
    await expect(bassari).toHaveAttribute("aria-selected", "true");
    await bassari.press("End");
    await expect(halavi).toBeFocused();
    await expect(halavi).toHaveAttribute("aria-selected", "true");
    const search = storefront.locator('.website-order-navigation input[type="search"]');
    await search.fill("Glace");
    await expect(storefront.getByRole("button", { name: "Glace démo", exact: true })).toBeDisabled();
    await storefront.locator(".website-availability-filter select").selectOption("available");
    await expect(storefront.locator(".website-order-item")).toHaveCount(0);
    await expect(halavi).toHaveAttribute("aria-selected", "true");
    await storefront.locator(".website-availability-filter select").selectOption("all");
    await search.fill("aucun-resultat");
    await expect(storefront.locator(".website-order-item")).toHaveCount(0);
    await expect(bassari).toBeVisible();
    await expect(halavi).toHaveAttribute("aria-selected", "true");
    await bassari.click();
    await expect(search).toHaveValue("");
    await expect(storefront.getByRole("button", { name: "Burger démo", exact: true })).toBeVisible();
    expect(await storefront.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await storefront.screenshot({ path: `test-results/website-editor/menu-tabs-${width}-${language}.png` });
  }
});

test("category color controls follow the chosen shape and keep stored backgrounds", async ({ page, request }) => {
  test.skip(process.env.FOODY_MENU_TABS !== "1", "Requires the isolated two-menu fixture");
  test.setTimeout(240_000);
  const menuColors = {
    bar_background: "#2c1b05",
    category_text: "#cccccc",
    pill_background: "#543c24",
    active_background: "#ffffcc",
  };
  await openTwoMenuEditor(page, request, menuColors);
  const preview = page.frameLocator("iframe");
  const navigation = preview.locator(".website-order-navigation");
  const activeCategory = navigation.locator('nav a[aria-current="location"]');
  const shape = page.getByRole("combobox", { name: "Style du menu des catégories", exact: true });
  const listEditor = page.getByRole("button", { name: "Liste des articles", exact: true });
  const done = page.getByRole("button", { name: "Terminé", exact: true });
  const openCategoryColors = async () => {
    const summary = page.locator("summary").filter({ hasText: /^Menu des catégories$/ });
    await summary.click();
    await page.getByRole("button", { name: "Modifier les couleurs de ce style", exact: true }).click();
  };
  const element = page.getByRole("combobox", { name: "Élément à modifier" });
  const activeText = element.locator('option[value="active_text"]');
  const backgrounds = element.locator('option[value="pill_background"], option[value="active_background"]');
  const color = page.locator('.sqe-color-role input[type="text"]');
  await expect(navigation).toHaveAttribute("data-shape", "pill");
  await expect(activeCategory).toHaveCSS("color", "rgb(17, 17, 17)");

  for (const [style, backgroundLabel] of [
    ["pill", "Fond de la pastille sélectionnée"],
    ["rounded", "Fond de la catégorie sélectionnée"],
    ["plain", null],
  ] as const) {
    await shape.selectOption(style);
    await openCategoryColors();
    await expect(activeText).toHaveText("Texte de la catégorie sélectionnée");
    await expect(backgrounds).toHaveCount(backgroundLabel ? 2 : 0);
    if (backgroundLabel) {
      await expect(element.locator('option[value="active_background"]')).toHaveText(backgroundLabel);
      await element.selectOption("active_background");
      await expect(color).toHaveValue("#ffffcc");
    }
    await done.click();
    await listEditor.click();
  }
  await shape.selectOption("underline");
  await expect(activeCategory).toHaveCSS("color", "rgb(255, 255, 255)");
  await openCategoryColors();
  await expect(activeText).toHaveText("Texte et soulignement de la catégorie sélectionnée");
  await expect(backgrounds).toHaveCount(0);
  await expect(element.locator('option[value="menu_text"]')).toHaveText("Onglets des menus");
  await element.selectOption("active_text");
  await expect(color).toHaveValue("#ffffff");
  await color.fill("#f5cc88");
  await color.press("Enter");
  await expect(activeCategory).toHaveCSS("color", "rgb(245, 204, 136)");
  await expect.poll(() => activeCategory.evaluate(link => getComputedStyle(link, "::after").backgroundColor)).toBe("rgb(245, 204, 136)");

  await expect.poll(async () => {
    const response = await request.get("http://127.0.0.1:18081/api/v1/restaurants/1/website-draft");
    return (await response.json()).state.config.custom_palette.color_styles.styles[0].menu;
  }).toEqual({ ...menuColors, active_text: "#f5cc88" });
  await page.reload();
  await expect(navigation).toHaveAttribute("data-shape", "underline");
  await expect(activeCategory).toHaveCSS("color", "rgb(245, 204, 136)");
});

async function openTwoMenuEditor(page: Page, request: APIRequestContext, menuColors: SiteColorStyle["menu"], differentStyles = false) {
  await page.addInitScript(() => {
    localStorage.setItem("foody_restaurant_portal_session", "fp1p.e30.fixture.00");
    localStorage.setItem("foody_restaurant_user", JSON.stringify({ id: 1, full_name: "Demo", role: "manager", email: "demo@foody.test" }));
    localStorage.setItem("foody_restaurant_ids", "[1]");
    localStorage.setItem("foody-admin-locale", "fr");
  });
  await page.context().route("**/*", route => ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  const seed: DraftStatePayload = (await (await request.get("http://127.0.0.1:18081/api/v1/restaurants/1/website-draft")).json()).state;
  seed.sections = [];
  const colors = normalizeSiteColors({});
  colors.styles[0].menu = menuColors;
  if (differentStyles) colors.default = "style-4";
  seed.config.custom_palette = { mode: "light", bg: "#ffffff", surface: "#eeeeee", ink: "#111111", accent: "#222222", color_styles: colors };
  for (const item of seed.pages) item.is_homepage = item.type === "order";
  seed.config.nav_layout = { header: normalizeWebsiteHeader({ layout: "left", scroll: "sticky", fulfillment: { enabled: false } }) };
  const order = seed.pages.find(item => item.type === "order")!;
  order.settings.menu_ids = [1, 2];
  order.appearance_overrides = { foody_renderer_version: 1, website_order: {
    ...(differentStyles ? { color_style: "style-1", item_color_style: "style-3" } : {}),
    card_style: "filled", layout: "grid", columns: 2, category_shape: "pill",
    show_banner: false, show_fulfillment: false, prompt_on_entry: false,
    show_availability_filter: true,
  } };
  expect((await request.put("http://127.0.0.1:18081/api/v1/restaurants/1/website-draft", { data: seed })).ok()).toBe(true);
  await request.post("http://127.0.0.1:18081/api/v1/restaurants/1/website-publish");
  // Compile the preview route before the editor starts its bounded iframe handshake.
  expect((await request.get("http://localhost:3000/r/atelier-foody?preview=1", { timeout: 120_000 })).ok()).toBe(true);
  await page.goto("/1/website-v3");
  await expect(page.getByRole("button", { name: "Liste des articles", exact: true })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Liste des articles", exact: true }).click();
}

async function assertMenuLevels(view: FrameLocator | Page, hebrew = false) {
  const tabs = view.getByRole("tablist");
  await expect(tabs.getByRole("tab")).toHaveCount(2);
  const bassari = tabs.getByRole("tab", { name: "BASSARI" });
  const halavi = tabs.getByRole("tab", { name: "HALAVI" });
  await expect(bassari).toHaveAttribute("aria-selected", "true");
  await expect(bassari).toHaveCSS("border-radius", "0px");
  await expect(view.getByRole("button", { name: "Burger démo", exact: true })).toBeVisible();
  await expect(view.getByRole("button", { name: "Pizza démo", exact: true })).toHaveCount(0);
  const groups = view.locator(".order-menu-categories");
  await expect(groups.getByRole("link")).toHaveText(hebrew ? ["כריכים", "תוספות"] : ["Sandwichs", "Accompagnements"]);
  await expect(groups).not.toContainText("BASSARI");
  await halavi.click();
  await expect(halavi).toHaveAttribute("aria-selected", "true");
  await expect(groups.getByRole("link")).toHaveText(hebrew ? ["פיצות", "קינוחים"] : ["Pizzas", "Desserts"]);
  await expect(view.getByRole("button", { name: "Burger démo", exact: true })).toHaveCount(0);
  await expect(view.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", await halavi.getAttribute("id") ?? "");
  await expect(view.getByRole("button", { name: "Pizza démo", exact: true })).toBeVisible();
  await bassari.click();
}

test("visual color picker edits the menu style and enables a real outline on this order page", async ({ page, request }) => {
  test.skip(process.env.FOODY_MENU_TABS !== "1", "Requires the isolated two-menu fixture");
  test.setTimeout(240_000);
  await openTwoMenuEditor(page, request, { card_background: "#531827", card_title: "#ffffff", card_price: "#fdeaa7", card_description: "#fffced" }, true);
  const shortcut = page.getByRole("button", { name: "Modifier les couleurs du menu", exact: true });
  await shortcut.click();
  await expect(page.locator('option[value="card_border"]')).toHaveCount(0);
  await expect(page.locator('option[value="card_description"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Terminé", exact: true }).click();
  await page.getByRole("button", { name: "Liste des articles", exact: true }).click();
  await page.locator("summary").filter({hasText: /^Cartes des articles$/}).click();
  await page.getByRole("combobox", { name: /^Bordure/ }).selectOption("line");
  await shortcut.click();
  await expect(page.locator(".sqe-color-role")).toHaveCount(1);
  await expect(page.locator(".sqe-color-guide select")).toHaveCount(1);
  const guide = page.locator(".sqe-color-guide");
  await expect(guide.getByText("Style de couleurs 1", { exact: true })).toBeVisible();
  const sample = guide.locator(".sqe-color-sample");
  const preview = page.frameLocator("iframe");
  const card = preview.locator(".website-order-item").first();
  const select = guide.getByRole("combobox", { name: "Élément à modifier" });
  const setColor = async (key: string, color: string) => {
    await sample.locator(`[data-sample="${key}"]`).click();
    await expect(select).toHaveValue(key);
    const input = guide.locator('input[type="text"]');
    await input.fill(color);
    await input.press("Enter");
  };
  await setColor("background", "#34131f");
  await setColor("card_background", "34131f");
  await setColor("card_border", "#df5828");
  await setColor("heading", "#f6eedc");
  await setColor("card_title", "#f6eedc");
  await setColor("card_price", "#f6eedc");
  await expect(card).toHaveCSS("background-color", "rgb(52, 19, 31)");
  await expect(card).toHaveCSS("border-top-color", "rgb(223, 88, 40)");
  await expect(card).toHaveCSS("border-top-width", "1px");
  await expect(card.locator("strong").first()).toHaveCSS("color", "rgb(246, 238, 220)");
  await expect(card.locator(".website-order-item-price").first()).toHaveCSS("color", "rgb(246, 238, 220)");
  await guide.getByRole("button", { name: "Fiche article", exact: true }).click();
  await expect(select).toHaveValue("background");
  await expect(guide.getByText("Style de couleurs 3", { exact: true })).toBeVisible();
  await setColor("title", "#2468ac");
  await expect(preview.locator(".website-item-dialog")).toBeVisible();
  await expect(preview.locator(".website-item-dialog h3:visible").last()).toHaveCSS("color", "rgb(36, 104, 172)");
  await guide.getByRole("button", { name: "Site", exact: true }).click();
  await expect(preview.locator(".website-item-dialog")).toHaveCount(0);
  await expect(guide.getByText("Style de couleurs 4", { exact: true })).toBeVisible();
  await guide.getByRole("button", { name: "Menu", exact: true }).click();
  await expect(guide.getByText("Style de couleurs 1", { exact: true })).toBeVisible();
  await expect.poll(async () => {
    const state = (await (await request.get("http://127.0.0.1:18081/api/v1/restaurants/1/website-draft")).json()).state;
    const colors = state.config.custom_palette.color_styles;
    return [colors.default, colors.styles[0].menu?.card_price, colors.styles[2].item_detail?.title,
      state.pages.find((p: {type: string}) => p.type === "order").appearance_overrides.website_order.card_border];
  }).toEqual(["style-4", "#f6eedc", "#2468ac", "line"]);
});
