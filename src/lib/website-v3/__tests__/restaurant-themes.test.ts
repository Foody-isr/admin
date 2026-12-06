import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyRestaurantTheme,
  RESTAURANT_THEMES,
  record,
} from "../restaurant-themes";
import { DEFAULT_THEME_COPY } from "../restaurant-theme-blueprints";
import { publicAddressForPage } from "../url-model";
import { normalizeDraftState } from "../state";
import { recordDraftEdit, travelDraftHistory } from "../history";
import { retargetNavigationPage } from "../navigation-links";
const state = () =>
  normalizeDraftState({
    config: {
      typography: { roles: { itemPrice: { weight: 700 } } },
      checkout_config: { pickup: true },
    },
    pages: [
      {
        id: 1,
        type: "landing",
        title: "Home",
        slug: "home",
        is_homepage: true,
        appearance_overrides: {
          bg: "#abc",
          navbar_color: "#123",
          foody_renderer_version: 1,
        },
      },
      {
        id: 2,
        type: "order",
        title: "Order",
        slug: "order",
        is_default: true,
        settings: { menu_ids: [17] },
        appearance_overrides: { checkout: { show_notes: true } },
      },
    ],
    sections: [
      {
        id: 8,
        page_id: 1,
        page: "home",
        section_type: "hero_banner",
        is_visible: true,
        sort_order: 0,
        layout: "centered",
        content: {
          headline: "Original",
          cta_link: "/order",
          image_url: "/restaurant.jpg",
        },
        settings: { headline_font: "Custom", custom_bg: "#123" },
      },
    ],
  });
let id = 0;
const fullSiteThemes = RESTAURANT_THEMES.filter(theme => theme.id !== "kitchen-story");
const options = {
  allPages: false,
  compose: false,
  orderingOnly: false,
  title: "Restaurant",
  description: "Kitchen",
  image: "/photo.jpg",
  cta: "Order",
  createId: () => `section-${++id}`,
};
test("Kitchen Story replaces the old chapter hero with an editable video banner", () => {
  const before = state();
  before.config.nav_layout = { links: [{ id: "contact", url: "/contact" }] };
  before.sections[0].layout = "campaign";
  before.sections[0].settings.campaign_presentation = "scroll_story";
  before.sections[0].content.slides = [{ id: "old-chapter", headline: "Before" }];
  const theme = RESTAURANT_THEMES.find(entry => entry.id === "kitchen-story")!;
  const next = applyRestaurantTheme(before, theme, { ...options, compose: true });
  const hero = next.sections.find(section => section.id === 8)!;
  assert.equal(hero.layout, "centered");
  assert.equal(hero.settings.campaign_presentation, undefined);
  assert.equal(hero.content.slides, undefined);
  assert.equal(hero.content.cta_link, "/order");
  assert.equal(hero.content.video_url, "/theme-media/kitchen-story/margherita-hero.mp4");
  assert.equal(hero.content.image_url, "/theme-media/kitchen-story/margherita-hero.jpg");
  assert.deepEqual(next.pages[1], before.pages[1]);
  assert.deepEqual(next.config.nav_layout, before.config.nav_layout);
  assert.deepEqual(next.config.checkout_config, before.config.checkout_config);
});

test("Kitchen Story gives a former single-page store its canonical order link", () => {
  const before = state();
  before.pages[0].is_homepage = false;
  before.pages[1].is_homepage = true;
  const theme = RESTAURANT_THEMES.find(entry => entry.id === "kitchen-story")!;
  const next = applyRestaurantTheme(before, theme, { ...options, compose: true });
  assert.equal(next.pages.find(page => page.is_homepage)?.type, "landing");
  assert.equal(next.sections.find(section => section.id === 8)?.content.cta_link, "/order");
});

test("renaming a theme page keeps its header, body and footer destinations connected", () => {
  const draft = applyRestaurantTheme(state(), RESTAURANT_THEMES[0], { ...options, compose: true });
  const changed = retargetNavigationPage(draft, "about", "our-story");
  assert.equal(record(record(changed.config.nav_layout).theme_pages).about, "our-story");
  const links = changed.sections.flatMap(section => [
    section.content.cta_link,
    ...(Array.isArray(section.content.links) ? section.content.links.map(link => link.url) : []),
  ]).filter(Boolean);
  assert.ok(links.includes("/our-story"));
  assert.ok(!links.includes("/about"));
  assert.ok(draft.sections.some(section => section.content.cta_link === "/about"));
});
test("style preview preserves the original draft, page overrides and commerce contracts", () => {
  const before = state(),
    copy = structuredClone(before),
    next = applyRestaurantTheme(before, RESTAURANT_THEMES[0], options);
  assert.deepEqual(before, copy);
  assert.deepEqual(next.pages, before.pages);
  assert.deepEqual(next.sections, before.sections);
  assert.deepEqual(next.config.checkout_config, before.config.checkout_config);
  assert.deepEqual(
    record(next.config.typography).roles,
    record(before.config.typography).roles,
  );
});
test("explicit inheritance removes visual overrides while keeping content, identity and operational settings", () => {
  const before = state(),
    next = applyRestaurantTheme(before, RESTAURANT_THEMES[2], {
      ...options,
      allPages: true,
    });
  assert.equal(next.pages[0].appearance_overrides.bg, undefined);
  assert.equal(next.pages[0].appearance_overrides.navbar_color, undefined);
  assert.equal(next.pages[0].appearance_overrides.foody_renderer_version, 1);
  assert.deepEqual(next.pages[1].settings, { menu_ids: [17] });
  assert.deepEqual(
    next.pages[1].appearance_overrides,
    before.pages[1].appearance_overrides,
  );
  assert.deepEqual(next.sections[0].content, before.sections[0].content);
  assert.equal(next.sections[0].id, 8);
  assert.equal(next.sections[0].settings.headline_font, undefined);
});
test("compositions reuse existing sections and stay idempotent", () => {
  for (const theme of RESTAURANT_THEMES) {
    const next = applyRestaurantTheme(state(), theme, {
      ...options,
      compose: true,
    });
    const again = applyRestaurantTheme(next, theme, {
      ...options,
      compose: true,
    });
    assert.deepEqual(next, again);
    assert.equal(
      next.sections.find((s) => s.id === 8)?.content.headline,
      theme.id === "kitchen-story" ? "The Margherita" : DEFAULT_THEME_COPY.headline,
    );
    assert.equal(
      next.sections.filter(
        (s) => s.section_type === "hero_banner" && s.page_id === 1,
      ).length,
      1,
    );
    assert.equal(
      new Set(next.sections.map((s) => s.id ?? s.tmp_id)).size,
      next.sections.length,
    );
  }
});
test("ordering themes move the homepage without deleting editorial pages or menu links", () => {
  const before = state(),
    next = applyRestaurantTheme(before, RESTAURANT_THEMES[0], {
      ...options,
      orderingOnly: true,
    });
  assert.equal(next.pages.length, 2);
  assert.equal(next.pages.find((p) => p.is_homepage)?.id, 2);
  assert.deepEqual(next.sections.filter(section => section.page !== "_site"), before.sections);
  assert.deepEqual(next.pages[1].settings, before.pages[1].settings);
});
test("complete theme application styles the order page while keeping its menu and checkout settings", () => {
  const theme = RESTAURANT_THEMES.find((entry) => entry.id === "joy-bakery")!;
  const next = applyRestaurantTheme(state(), theme, { ...options, compose: true });
  const order = next.pages.find((page) => page.type === "order")!;
  assert.deepEqual(order.settings, { menu_ids: [17] });
  assert.deepEqual(record(order.appearance_overrides).checkout, { show_notes: true });
  assert.equal(record(order.appearance_overrides.website_order).prompt_on_entry, true);
  assert.equal(record(order.appearance_overrides.website_order).modal_cover, true);
  assert.ok(order.appearance_overrides.cover_url);
});
test("switching back to a theme restores its retired sections without duplicating content", () => {
  const mediterranean = applyRestaurantTheme(state(), RESTAURANT_THEMES[0], {
    ...options,
    compose: true,
  });
  const originalText = mediterranean.sections.find(
    (section) => section.page_id === 1 && section.section_type === "text",
  )!;
  const youngsPlace = applyRestaurantTheme(
    mediterranean,
    RESTAURANT_THEMES[2],
    { ...options, compose: true },
  );
  assert.equal(
    youngsPlace.sections.find(
      (section) => section.tmp_id === originalText.tmp_id,
    )?.is_visible,
    false,
  );
  const restored = applyRestaurantTheme(youngsPlace, RESTAURANT_THEMES[0], {
    ...options,
    compose: true,
  });
  assert.equal(
    restored.sections.find((section) => section.tmp_id === originalText.tmp_id)
      ?.is_visible,
    true,
  );
  assert.deepEqual(
    restored.sections.find((section) => section.tmp_id === originalText.tmp_id)
      ?.content,
    originalText.content,
  );
});
test("theme changes are one undoable transaction and new edits invalidate redo", () => {
  const before = state(),
    after = applyRestaurantTheme(before, RESTAURANT_THEMES[0], {
      ...options,
      compose: true,
    });
  const history = recordDraftEdit({ past: [], future: [] }, before, after);
  const undone = travelDraftHistory(history, after, "undo")!;
  assert.deepEqual(undone.state, before);
  const redone = travelDraftHistory(undone.history, before, "redo")!;
  assert.deepEqual(redone.state, after);
  assert.equal(
    recordDraftEdit(undone.history, before, {
      ...before,
      config: { brand_color: "#123" },
    }).future.length,
    0,
  );
});

test("composing a theme reuses the shared footer and keeps photo text readable", () => {
  const before = state();
  before.sections.push({
    id: 40,
    section_type: "footer",
    page: "_site",
    sort_order: 0,
    is_visible: true,
    layout: "columns",
    content: { show_hours: true },
    settings: {},
  });
  const next = applyRestaurantTheme(before, RESTAURANT_THEMES[0], {
    ...options,
    compose: true,
  });
  assert.equal(
    next.sections.filter((section) => section.section_type === "footer").length,
    1,
  );
  assert.equal(
    next.sections.find((section) => section.id === 40)?.page,
    "_site",
  );
  assert.equal(
    next.sections.find((section) => section.id === 8)?.settings.inset_ink,
    RESTAURANT_THEMES[0].ink,
  );
  const split = applyRestaurantTheme(next, RESTAURANT_THEMES[1], {
    ...options,
    compose: true,
  });
  assert.equal(
    split.sections.find((section) => section.id === 8)?.settings.headline_color,
    "#ffffff",
  );
});

test("restaurant themes have distinct multipage blueprints and only three single-order variants", () => {
  assert.deepEqual(
    RESTAURANT_THEMES.filter((theme) => theme.ordering).map(
      (theme) => theme.id,
    ),
    ["mediterranean", "leaf-lemon", "youngs-place"],
  );
  const theme = RESTAURANT_THEMES.find((theme) => theme.id === "youngs-place")!;
  const next = applyRestaurantTheme(state(), theme, {
    ...options,
    compose: true,
  });
  assert.equal(
    next.sections.filter(
      (section) =>
        section.page_id === 1 && section.section_type === "scrolling_text",
    ).length,
    3,
  );
  assert.ok(next.pages.some((page) => page.slug === "locations"));
  assert.ok(next.pages.some((page) => page.slug === "menu"));
});
test("switching modes restores an editorial homepage and keeps ordering contracts", () => {
  const original = state();
  const single = applyRestaurantTheme(original, RESTAURANT_THEMES[0], {
    ...options,
    orderingOnly: true,
  });
  assert.equal(record(single.config.nav_layout).site_mode, "single_order");
  const multi = applyRestaurantTheme(single, RESTAURANT_THEMES[0], {
    ...options,
    compose: true,
  });
  assert.equal(record(multi.config.nav_layout).site_mode, "multi_page");
  assert.equal(multi.pages.find((page) => page.is_homepage)?.id, 1);
  assert.deepEqual(
    multi.pages.find((page) => page.id === 2)?.settings,
    original.pages[1].settings,
  );
  assert.deepEqual(
    applyRestaurantTheme(multi, RESTAURANT_THEMES[0], {
      ...options,
      compose: true,
    }),
    multi,
  );
});

test("switching through single-page mode reuses a content homepage and renamed theme pages", () => {
  const initial = state();
  initial.pages[0] = { ...initial.pages[0], type: "content", slug: "welcome", settings: {} };
  const composed = applyRestaurantTheme(initial, RESTAURANT_THEMES[0], { ...options, compose: true });
  const single = applyRestaurantTheme(composed, RESTAURANT_THEMES[0], { ...options, orderingOnly: true });
  const restored = applyRestaurantTheme(single, RESTAURANT_THEMES[0], { ...options, compose: true });
  assert.equal(restored.pages.find(page => page.is_homepage)?.id, 1);
  assert.equal(restored.pages.length, composed.pages.length);
  assert.deepEqual(record(restored.config.nav_layout).theme_pages, record(composed.config.nav_layout).theme_pages);
});

test("theme footer is shared and retired blocks are retained outside the visible composition", () => {
  const before = state();
  before.sections.push({
    ...before.sections[0],
    id: 88,
    section_type: "promo_banner",
  });
  const next = applyRestaurantTheme(before, RESTAURANT_THEMES[0], {
    ...options,
    compose: true,
  });
  const footer = next.sections.find(
    (section) => section.section_type === "footer",
  )!;
  assert.equal(footer.page, "_site");
  assert.equal(footer.page_id, undefined);
  assert.equal(
    next.sections.find((section) => section.id === 88)?.is_visible,
    false,
  );
  assert.deepEqual(
    next.sections.find((section) => section.id === 88)?.content,
    before.sections[1].content,
  );
});


test("a complete theme resets the hidden legacy hero and header rather than saving an empty banner", () => {
  const before = state();
  before.sections[0].content = { headline: "blalbla", subheadline: "blablabla", image_url: "", cta_link: "" };
  before.sections[0].settings = { show_image_url: false, show_cta_text: false, headline_uppercase: true, headline_size: "sm", image_only: true, bg_image: "/old.jpg" };
  before.sections[0].is_visible = false;
  before.pages[0].appearance_overrides = { navigation_mode: "hidden", navbar_cta: { enabled: false }, footer_mode: "hidden" };
  before.config.navbar_cta = { enabled: false, link: "/deleted-page", transparent: { bg: "red" } };
  before.config.nav_layout = { content: { desktop: "hidden" }, links: [{ id: "old", label: "Gone", page_slug: "deleted-page" }] };
  for (const theme of fullSiteThemes) {
    const next = applyRestaurantTheme(before, theme, { ...options, compose: true, image: "" });
    const hero = next.sections.find(section => section.id === 8)!;
    assert.equal(hero.is_visible, true);
    assert.equal(hero.settings.show_image_url, true);
    assert.equal(hero.settings.show_cta_text, true);
    assert.equal(hero.settings.headline_uppercase, undefined);
    assert.equal(hero.settings.image_only, undefined);
    assert.equal(hero.settings.bg_image, undefined);
    if (theme.id !== "pink-coffee") assert.ok(String(hero.content.image_url).startsWith("https://"));
    assert.equal(hero.content.cta_link, "/order");
    assert.equal(hero.content.headline, DEFAULT_THEME_COPY.headline);
    assert.equal(next.pages[0].appearance_overrides.navigation_mode, "inherit");
    assert.equal(next.pages[0].appearance_overrides.navbar_cta, undefined);
    assert.equal(next.pages[0].appearance_overrides.footer_mode, "inherit");
    assert.equal(record(next.config.navbar_cta).enabled, true);
    assert.equal(record(next.config.navbar_cta).link, "/order");
    assert.equal(record(next.config.navbar_cta).transparent, undefined);
    assert.deepEqual(record(next.config.nav_layout).content, { desktop: "full", mobile: "compact" });
  }
});

test("switching complete themes produces only the new navigation, resolves reserved slugs and survives save/reload", () => {
  let draft = state();
  for (const theme of [...fullSiteThemes, RESTAURANT_THEMES[0]]) {
    draft = applyRestaurantTheme(draft, theme, { ...options, compose: true });
    const nav = record(draft.config.nav_layout).links as { page_slug: string; label: string }[];
    const roles = record(record(draft.config.nav_layout).theme_pages);
    assert.deepEqual(nav.map(link => link.page_slug), [draft.pages.find(page => page.is_homepage)!.slug, ...theme.pages.map(role => roles[role]), ...(theme.id === "pink-coffee" ? [draft.pages.find(page => page.type === "order")!.slug] : [])]);
    for (const link of nav) assert.ok(draft.pages.some(page => page.slug === link.page_slug));
    const addresses = new Set(draft.pages.map(publicAddressForPage));
    for (const section of draft.sections.filter(s => s.is_visible)) {
      if (section.content.cta_link) assert.ok(addresses.has(String(section.content.cta_link)), String(section.content.cta_link));
      for (const link of (section.content.links || []) as { url: string }[]) assert.ok(addresses.has(link.url), link.url);
    }
    const reloaded = normalizeDraftState(JSON.parse(JSON.stringify(draft)));
    assert.deepEqual(normalizeDraftState(applyRestaurantTheme(reloaded, theme, { ...options, compose: true })), reloaded);
    draft = reloaded;
  }
});

test("single-page preview restores a visible cover and theme CTA without modifying restaurant menu bindings", () => {
  const before = applyRestaurantTheme(state(), RESTAURANT_THEMES[1], { ...options, compose: true });
  before.pages[1].appearance_overrides = { navigation_mode: "hidden", navbar_cta: { enabled: false }, footer_mode: "hidden" };
  const next = applyRestaurantTheme(before, RESTAURANT_THEMES[0], { ...options, orderingOnly: true, image: "" });
  const order = next.pages.find(page => page.is_homepage)!;
  assert.equal(order.id, 2);
  assert.deepEqual(order.settings, { menu_ids: [17] });
  assert.ok(order.appearance_overrides.cover_url);
  assert.equal(order.appearance_overrides.navbar_cta, undefined);
  assert.equal(record(next.config.navbar_cta).link, "/");
  assert.deepEqual(next.sections.find(section => section.page === "_site")?.content.links, [{ label: "Order", url: "/" }]);
  assert.deepEqual(next.deleted_page_ids, []);
});


test("full theme application uses reference media even when the restaurant already has a cover", () => {
  for (const theme of RESTAURANT_THEMES) {
    const next = applyRestaurantTheme(state(), theme, { ...options, compose: true, image: "/existing-restaurant-cover.jpg" });
    const hero = next.sections.find((section) => section.section_type === "hero_banner" && !section.settings.theme_retired)!;
    if (theme.id === "pink-coffee") assert.equal(hero.content.image_url, "/existing-restaurant-cover.jpg");
    else if (theme.id === "kitchen-story") assert.equal(hero.content.image_url, "/theme-media/kitchen-story/margherita-hero.jpg");
    else {
      assert.ok(String(hero.content.image_url).startsWith("https://"));
      assert.notEqual(hero.content.image_url, "/existing-restaurant-cover.jpg");
    }
  }
});

test("Pink Coffee composes an editable two-page campaign while preserving restaurant commerce and section identity", () => {
  const before=state(), theme=RESTAURANT_THEMES.find(theme => theme.id === "pink-coffee")!;
  before.config.nav_layout={header:{version:1,logo:{image:"https://cdn.example.test/original-mark.png"}}};
  before.config.restaurant_logo_url="";
  before.config.typography={roles:{itemName:{font:"Lilita One",color:"#501d04"},categoryTitle:{font:"Lilita One"}}};
  const next=applyRestaurantTheme(before,theme,{...options,compose:true});
  assert.equal(record(record(record(next.config.nav_layout).header).logo).image,"https://cdn.example.test/original-mark.png");
  assert.equal(record(record(record(next.config.nav_layout).header).background).color,"#ffb9cd");
  assert.equal(next.pages.length,2);
  assert.equal(record(record(record(next.config.typography).roles).itemName).font,"Poppins");
  assert.equal(record(record(record(next.config.typography).roles).categoryTitle).color,"#000000");
  assert.equal(next.pages[0].id,1);
  assert.equal(next.pages[0].type,"landing");
  assert.deepEqual(next.pages[1].settings,before.pages[1].settings);
  assert.deepEqual(record(next.config.checkout_config),record(before.config.checkout_config));
  const hero=next.sections.find(section => section.id === 8)!;
  assert.equal(hero.layout,"campaign");
  assert.equal(hero.settings.autoplay,false);
  assert.equal(hero.settings.controls_alignment,"right");
  assert.equal(hero.settings.show_counter,false);
  assert.equal(hero.settings.show_playback_control,false);
  assert.equal(hero.settings.card_width_percent,96);
  assert.equal(hero.settings.card_width_percent_mobile,90);
  assert.equal("card_gap" in hero.settings,false);
  assert.equal((hero.content.slides as unknown[]).length,3);
  assert.equal(record((hero.content.slides as unknown[])[0]).image_url,options.image);
  assert.equal(hero.settings.headline_size,"display");
  const products=next.sections.find(section => section.section_type === "menu_highlights")!;
  assert.equal(products.layout,"grid");
  assert.equal(products.settings.columns,4);
  assert.equal(products.settings.mobile_columns,2);
  assert.equal(products.settings.card_presentation,"campaign");
  assert.equal(products.settings.max_items,12);
  assert.equal(products.settings.content_max_width,1200);
  assert.equal(products.settings.row_spacing,56);
  assert.equal(products.settings.column_spacing,3);
  assert.equal(products.settings.show_descriptions,true);
  assert.equal(products.settings.show_prices,false);
  assert.equal(products.settings.show_buttons,false);
  assert.equal(record(record(record(next.config.nav_layout).header).navigation).hamburger_style,"staggered");
  assert.equal(record(record(record(next.config.nav_layout).header).icons).cart,false);
  assert.deepEqual(applyRestaurantTheme(next,theme,{...options,compose:true}),next);
  const fresh=applyRestaurantTheme(state(),theme,{...options,compose:true,logo:"https://cdn.example.test/restaurant-logo.png"});
  assert.equal(record(record(record(fresh.config.nav_layout).header).logo).image,"https://cdn.example.test/restaurant-logo.png");
  const withContentHome=state();
  withContentHome.pages.push({...withContentHome.pages[0],id:3,type:"content",slug:"welcome",is_homepage:true,settings:{}});
  withContentHome.pages[0].is_homepage=false;
  const preserved=applyRestaurantTheme(withContentHome,theme,{...options,compose:true});
  assert.equal(preserved.pages.filter(page => page.type === "landing").length,1);
  assert.equal(preserved.pages.find(page => page.is_homepage)?.id,3);
});
