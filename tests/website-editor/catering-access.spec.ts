import { expect, test, type Page } from "@playwright/test";
import type { DraftResponse } from "../../src/lib/website-v3/types";

const api = `http://127.0.0.1:${process.env.FOODY_WEBSITE_EDITOR_API_PORT || 18081}/api/v1`;
const draftUrl = `${api}/restaurants/1/website-draft`;
const headers = {
  "Access-Control-Allow-Origin": "http://localhost:3003",
  "Access-Control-Allow-Credentials": "true",
};

async function signIn(page: Page, permissions: string[]) {
  await page.addInitScript(() => {
    localStorage.setItem("foody_restaurant_portal_session", "fp1p.e30.fixture.00");
    localStorage.setItem("foody_restaurant_user", JSON.stringify({ id: 1, role: "manager", full_name: "Demo" }));
    localStorage.setItem("foody_restaurant_ids", "[1]");
    localStorage.setItem("foody-admin-locale", "fr");
  });
  await page.route("**/*", route =>
    ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname)
      ? route.continue() : route.abort(),
  );
  await page.route(`${api}/users/me?restaurant_id=1`, route =>
    route.fulfill({ headers, json: { role_name: "Manager", permissions } }),
  );
}

let original: DraftResponse;
test.beforeAll(async ({ request }) => {
  original = await (await request.get(draftUrl)).json();
});
test.afterAll(async ({ request }) => {
  const restored = original.draft_dirty
    ? await request.put(draftUrl, { data: original.state })
    : await request.post(`${api}/restaurants/1/website-discard`);
  expect(restored.ok()).toBe(true);
});

for (const access of ["catering.view", "catering.manage", "none", "revoked"] as const) {
  test(`website editor loads with catering access: ${access}`, async ({ page, request }) => {
    const permissions = ["settings.edit", "menu.view"];
    if (access !== "none") permissions.push(access === "revoked" ? "catering.view" : access);
    await signIn(page, permissions);
    const readDraft = async (): Promise<DraftResponse> => (await request.get(draftUrl)).json();
    const state = structuredClone(original.state);
    state.pages = state.pages.filter(p => p.type !== "catering");
    state.pages.forEach(p => { p.is_homepage = false; });
    state.pages.push({
      id: 42, type: "catering", slug: "events", title: "Events", sort_order: 4,
      is_homepage: true, is_default: true, nav_visible: true, seo: {}, settings: { service_ids: [] },
      appearance_overrides: { catering_page: { service_subtitles: { "7": "Original" } } },
    });
    expect((await request.put(draftUrl, { data: state })).ok()).toBe(true);

    let requestedCatalog = false;
    await page.route(`${api}/catering/services`, route => {
      requestedCatalog = true;
      expect(route.request().headers()["x-restaurant-id"]).toBe("1");
      return access === "none" || access === "revoked"
        ? route.fulfill({ headers, status: 403, json: { error: "insufficient permissions" } })
        : route.fulfill({ headers, json: { services: [{ id: 7, name: "Buffet", is_active: true }] } });
    });
    await page.goto("/1/website-v3");
    await page.getByRole("button", { name: "Contenu de la page traiteur" }).click({ timeout: 60_000 });
    const canRead = access === "catering.view" || access === "catering.manage";
    expect(requestedCatalog).toBe(access !== "none");
    await expect(page.locator('a[href="/1/catering/services"]')).toHaveCount(canRead ? 1 : 0);
    await expect(page.locator('[data-field-id$="service_subtitles.7"]')).toHaveCount(canRead ? 1 : 0);
    await expect(page.getByRole("button", { name: "Réinitialiser tout le contenu traiteur" })).toHaveCount(canRead ? 1 : 0);
    await expect(page.getByText(/0 groupes d’offres actifs/)).toHaveCount(0);
    await page.locator('[data-field-id$="catering_page.hero_title"]').fill("Réceptions");
    await expect.poll(async () => (await readDraft()).state.pages.find(p => p.id === 42)?.appearance_overrides.catering_page)
      .toMatchObject({ hero_title: "Réceptions", service_subtitles: { "7": "Original" } });
  });
}

test("a site editor can add a catering page without a misleading service count", async ({ page, request }) => {
  await signIn(page, ["settings.edit", "menu.view"]);
  const state = structuredClone(original.state);
  state.pages = state.pages.filter(p => p.type === "landing" || p.type === "content");
  expect((await request.put(draftUrl, { data: state })).ok()).toBe(true);
  await page.goto("/1/website-v3");
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await page.getByRole("button", { name: "Ajouter une page", exact: true }).click();
  await page.getByRole("button", { name: "Boutique", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('[data-field-id="page.create.title"]').fill("Réceptions");
  await dialog.getByRole("button", { name: "Traiteur", exact: true }).click();
  await expect(dialog.getByText(/groupes d’offres actifs/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Créer la page" }).click();
  await expect(page.getByRole("button", { name: "Contenu de la page traiteur" })).toBeVisible();
});

test("catering access alone cannot open the website editor", async ({ page }) => {
  await signIn(page, ["catering.manage", "menu.view"]);
  await page.goto("/1/website-v3");
  await expect(page.getByRole("heading", { name: "Vous n'avez pas accès à cette section" })).toBeVisible();
});

test("a denied website draft still blocks the builder", async ({ page }) => {
  await signIn(page, ["settings.edit", "menu.view"]);
  await page.route(draftUrl, route =>
    route.fulfill({ headers, status: 403, json: { error: "insufficient permissions" } }),
  );
  await page.goto("/1/website-v3");
  await expect(page.getByRole("heading", { name: "Le builder n’a pas pu démarrer" })).toBeVisible();
  await expect(page.getByText("insufficient permissions")).toBeVisible();
});
