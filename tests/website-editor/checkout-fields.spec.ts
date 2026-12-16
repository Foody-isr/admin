import { expect, test } from "@playwright/test";
import type { CheckoutConfig } from "../../src/lib/api";
import type { DraftStatePayload } from "../../src/lib/website-v3/types";

const api = "http://127.0.0.1:18081/api/v1/restaurants/1";

test.use({ serviceWorkers: "block" });

test("delivery field visibility and requirements update live and only reach guests after publication", async ({ page, context, request }, info) => {
  test.setTimeout(240_000);
  await context.addInitScript(() => {
    if (location.port === "3003") {
      localStorage.setItem("foody_restaurant_portal_session", "fp1p.e30.fixture.00");
      localStorage.setItem("foody_restaurant_user", JSON.stringify({ id: 1, full_name: "Demo", role: "manager", email: "demo@foody.test" }));
      localStorage.setItem("foody_restaurant_ids", "[1]");
      localStorage.setItem("foody-admin-locale", "fr");
    } else if (location.port === "3000") {
      localStorage.setItem("foody-locale", "fr");
      localStorage.setItem("foody-cart", JSON.stringify({
        version: 1, state: { restaurantId: "1", currency: "EUR", lines: [
          { id: "fixture-line", item: { id: "1", name: "Test", price: 25, groupId: "1", available: true }, quantity: 2 },
        ] },
      }));
    }
  });
  const orders: Record<string, unknown>[] = [];
  const cors = { "access-control-allow-origin": "*" };
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort();
    if (url.pathname.endsWith("/address-autocomplete/config")) return route.fulfill({ headers: cors, json: { available: false, enabled: false } });
    if (url.pathname.endsWith("/delivery/check")) return route.fulfill({ headers: cors, json: {
      resolved: true, deliverable: true, delivery_fee: 5,
      schedule: { delivery_mode: "customer", require_prepayment: false, lead_time_minutes: 0,
        slots_by_date: {
          "2027-04-08": [{start:"09:00",end:"10:00"}],
          "2027-04-09": [{start:"10:00",end:"11:00"},{start:"11:00",end:"12:00"}],
        } },
    } });
    if (url.pathname.endsWith("/delivery/cities")) return route.fulfill({ headers: cors, json: { cities: ["Paris"] } });
    if (url.pathname.endsWith("/customers/check-trusted")) return route.fulfill({ headers: cors, json: { trusted: false } });
    if (url.pathname === "/api/customer-auth/providers") return route.fulfill({ json: {} });
    if (["/api/customer-api/restaurants/1", "/api/customer-api/restaurants/atelier-foody"].includes(url.pathname)) {
      const response = await request.get("http://127.0.0.1:18081/api/v1/public/restaurants/1");
      const body = await response.json();
      // The general editor fixture has an empty hours object, which closes
      // immediate ordering. Use the always-open contract for this checkout.
      return route.fulfill({ json: { ...body, restaurant: { ...body.restaurant, opening_hours_config: null, currency: "EUR", timezone: "Europe/Paris" } } });
    }
    if (/\/orders\/?$/.test(url.pathname) && route.request().method() === "POST") {
      orders.push(route.request().postDataJSON());
      return route.fulfill({ status: 422, json: { error: "Synthetic order capture" } });
    }
    return route.continue();
  });

  const draft = async (): Promise<DraftStatePayload> => (await (await request.get(api + "/website-draft")).json()).state;
  const seed = await draft();
  seed.sections = [];
  for (const item of seed.pages) item.is_homepage = item.type === "order";
  const builtins = [
    "customer_phone", "delivery_address", "delivery_city", "delivery_floor", "delivery_apt", "delivery_entry_code", "delivery_notes",
  ].map((id, i) => ({ id, kind: "builtin" as const, enabled: true, required: i < 3 }));
  seed.config.checkout_config = {
    offer_sign_in: false,
    delivery: { require_auth: false, fields: [...builtins, { id: "delivery_hint", kind: "custom", enabled: true, required: false, type: "textarea", label: { fr: "Repère" } }] },
  };
  expect((await request.put(api + "/website-draft", { data: seed })).ok()).toBe(true);
  expect((await request.post(api + "/website-publish")).ok()).toBe(true);

  await page.goto("/1/website-v3");
  await page.getByRole("button", { name: "Parcours de commande", exact: true }).click({ timeout: 60_000 });
  await page.getByRole("combobox", { name: "Écran", exact: true }).selectOption("checkout");
  await page.getByRole("combobox", { name: "Mode de l’aperçu" }).selectOption("delivery");
  const preview = page.frameLocator("iframe");
  const floor = preview.getByRole("textbox", { name: "Étage", exact: true });
  const apartment = preview.getByRole("textbox", { name: "Appartement", exact: true });
  const code = preview.getByRole("textbox", { name: "Code immeuble", exact: true });
  const city = preview.getByRole("combobox", { name: "Ville", exact: true });
  const check = preview.getByRole("button", { name: "Vérifier les champs" });
  await expect(city).toHaveValue("", { timeout: 60_000 });
  for (const field of [floor, apartment, code]) await expect(field).toBeVisible();

  const floorRow = page.locator('[data-checkout-field="delivery_floor"]');
  await floorRow.getByRole("button", { name: /Étage/ }).click();
  const requirement = floorRow.getByRole("combobox", { name: "Champ obligatoire" });
  await requirement.selectOption("required");
  await expect(floor).toHaveJSProperty("required", true);
  const hintRow = page.locator('[data-checkout-field="delivery_hint"]');
  await hintRow.getByRole("button", { name: /Repère/ }).click();
  await hintRow.getByRole("combobox", { name: "Champ obligatoire" }).selectOption("required");
  await expect(preview.getByRole("textbox", { name: "Repère", exact: true })).toHaveJSProperty("required", true);
  await hintRow.getByRole("switch", { name: "Afficher le champ : Repère" }).uncheck();
  await expect(preview.getByRole("textbox", { name: "Repère", exact: true })).toHaveCount(0);

  await preview.getByRole("textbox", { name: "Téléphone", exact: true }).fill("0502345678");
  await preview.getByRole("textbox", { name: "Adresse de livraison", exact: true }).fill("12 rue Exemple");
  await city.selectOption("Paris");
  await check.click();
  await expect(floor).toBeFocused();
  expect(orders).toHaveLength(0);
  await floorRow.getByRole("button", { name: /Étage/ }).click();
  await requirement.selectOption("optional");
  await expect(floor).toHaveJSProperty("required", false);
  await check.click();
  await expect(preview.getByText("Le formulaire est valide. Aucune commande n’a été passée.")).toBeVisible();
  await requirement.selectOption("required");
  await expect.poll(async () => ((await draft()).config.checkout_config as CheckoutConfig | null)?.delivery?.fields.find(field => field.id === "delivery_floor")?.required).toBe(true);
  await floorRow.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("checkout-fields-editor.png"), style: "nextjs-portal { display: none; }" });

  await page.getByRole("switch", {name:"Jour de livraison sans horaire"}).check();
  await page.locator('[data-checkout-field="delivery_apt"]').getByRole("switch").uncheck();
  const entry = page.locator('[data-checkout-field="delivery_entry_code"]');
  await entry.getByRole("button", {name:/Code immeuble/}).click();
  await entry.getByRole("textbox").first().fill("Code/interphone");
  await page.getByRole("button", { name: /E-mail de confirmation/ }).click();
  await expect(preview.getByRole("textbox", { name: "E-mail de confirmation" })).toHaveJSProperty("required", true);
  await expect(preview.getByRole("textbox", { name: "Code/interphone" })).toBeVisible();
  await expect(apartment).toHaveCount(0);
  await expect.poll(async () => ((await draft()).config.checkout_config as CheckoutConfig)?.delivery?.date_only).toBe(true);

  const live = await context.newPage();
  const liveURL = "http://localhost:3000/order/checkout?restaurantId=1&orderType=delivery&lang=fr";
  await live.goto(liveURL);
  const liveFloor = live.getByRole("textbox", { name: "Étage", exact: true });
  await expect(liveFloor).toHaveJSProperty("required", false);
  await expect(live.getByRole("textbox", { name: "Appartement" })).toBeVisible();
  await expect(live.getByRole("textbox", { name: "E-mail de confirmation" })).toHaveCount(0);
  const publication = page.waitForResponse(response => response.url().endsWith("/website-publish") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Publier", exact: true }).click();
  expect((await publication).ok()).toBe(true);
  await live.reload();
  await expect(liveFloor).toHaveJSProperty("required", true);
  await expect(live.getByRole("textbox", { name: "Repère", exact: true })).toHaveCount(0);
  await expect(live.getByRole("textbox", { name: "Appartement", exact: true })).toHaveCount(0);

  await live.setViewportSize({ width: 390, height: 900 });
  await live.getByRole("textbox", { name: "Téléphone", exact: true }).fill("0502345678");
  await live.getByRole("textbox", { name: "Adresse de livraison", exact: true }).fill("12 rue Exemple");
  await live.getByRole("combobox", { name: "Ville", exact: true }).selectOption("Paris");
  const submit = live.locator('.commerce-confirm-action button[type="submit"]');
  await submit.click();
  await expect(liveFloor).toBeFocused();
  expect(orders).toHaveLength(0);
  await liveFloor.fill("2");
  await live.getByRole("textbox", { name: "Code/interphone", exact: true }).fill("041B");
  const email = live.getByRole("textbox", {name:"E-mail de confirmation"});
  await submit.click();
  await expect(email).toBeFocused();
  await email.fill("guest@example.test");
  await live.getByRole("combobox", {name:"Date", exact:true}).selectOption("2027-04-09");
  await expect(live.getByRole("combobox", {name:"Date", exact:true}).locator("option:checked")).toHaveText(/vendredi 9 avril 2027/i);
  await expect(live.getByRole("combobox", {name:"Heure", exact:true})).toHaveCount(0);
  await expect(live.getByText(/10:00|11:00/)).toHaveCount(0);
  const orderAttempt = live.waitForRequest(req => /\/orders\/?$/.test(new URL(req.url()).pathname) && req.method() === "POST", { timeout: 45_000 });
  await submit.click();
  await orderAttempt;
  await expect.poll(() => orders.length).toBe(1);
  expect(orders[0]).toMatchObject({ delivery_floor: "2", delivery_entry_code: "041B", customer_email:"guest@example.test", scheduled_for:"2027-04-09" });
  expect(orders[0].delivery_apt).toBeUndefined();
  expect(orders[0].scheduled_pickup_window_start).toBeUndefined();
  expect(orders[0].scheduled_pickup_window_end).toBeUndefined();
  await live.locator(".commerce-contact").screenshot({
    path: info.outputPath("checkout-fields-mobile.png"),
    style: "nextjs-portal, .commerce-confirm-action { visibility: hidden; }",
  });

  await page.getByRole("button", { name: "Parcours de commande", exact: true }).click();
  await page.getByRole("combobox", { name: "Écran", exact: true }).selectOption("confirmation");
  const orderDate = preview.locator(".confirmation-intro time");
  await expect(orderDate).toHaveText(/mercredi 16 décembre 2026/i, { timeout: 60_000 });
  await expect(preview.locator('time[datetime="2026-12-18"]')).toContainText(/vendredi 18 décembre/i);
  await expect(preview.locator(".confirmation-content")).toContainText("€");
  await expect(preview.locator(".confirmation-content")).not.toContainText("₪");
  const showOrderDay = page.getByRole("switch", {name:"Afficher le jour de la commande"});
  await showOrderDay.uncheck();
  await expect(orderDate).toHaveCount(0);
  await showOrderDay.check();
  await expect(orderDate).toBeVisible();
  await page.screenshot({ path: info.outputPath("confirmation-editor.png"), style: "nextjs-portal { display: none; }" });
});


test("testimonial import replaces the draft carousel, then publishes the edited reviews", async ({ page, context, request }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    localStorage.setItem("foody_restaurant_portal_session", "fp1p.e30.fixture.00");
    localStorage.setItem("foody_restaurant_user", JSON.stringify({ id: 1, full_name: "Demo", role: "manager", email: "demo@foody.test" }));
    localStorage.setItem("foody_restaurant_ids", "[1]");
    localStorage.setItem("foody-admin-locale", "fr");
  });
  await context.route("**/*", route => ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  const seed: DraftStatePayload = (await (await request.get(api + "/website-draft")).json()).state;
  for (const item of seed.pages) item.is_homepage = item.id === 1;
  seed.sections = [{id:8002,section_type:"testimonials",page:"home",page_id:1,sort_order:0,is_visible:true,layout:"carousel",settings:{},content:{reviews:[{name:"Test",text:"Premier avis"}]}}];
  expect((await request.put(api + "/website-draft",{data:seed})).ok()).toBe(true);
  expect((await request.post(api + "/website-publish")).ok()).toBe(true);
  await page.goto("/1/website-v3");
  const preview = page.frameLocator("iframe");
  await expect(preview.getByText("Premier avis")).toBeVisible({timeout:60_000});
  await page.getByRole("button",{name:"Avis des clients",exact:true}).click();
  await page.getByRole("button", {name:"Cliquez ici pour modifier"}).click();
  const data = Array.from({length:5},(_,i)=>({name:`Auteur ${i}`,text:`Nouvel avis ${i}`}));
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", {name:"Importer des avis"}).click();
  await (await chooser).setFiles({name:"reviews.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(data))});
  await expect(preview.getByText(data[0].text)).toBeVisible();
  await expect(preview.locator("blockquote")).toHaveCount(5);
  const publication = page.waitForResponse(response => response.url().endsWith("/website-publish") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Publier", exact: true }).click();
  expect((await publication).ok()).toBe(true);
  const live = await context.newPage();
  await live.setViewportSize({width:375,height:850});
  await live.goto("http://localhost:3000/r/atelier-foody?lang=fr");
  await expect(live.locator("blockquote")).toHaveCount(5);
  await expect(live.locator("figure[aria-hidden=false]")).toContainText(data[0].name);
  await live.locator('[aria-roledescription="carousel"] button').nth(1).click();
  await expect(live.locator("figure[aria-hidden=false]")).toContainText(data[1].text);
});
