import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FIELD_CONTRACTS } from "../field-contracts";
import { SiteInspector } from "../SiteInspector";
import { publicAddressForPage } from "@/lib/website-v3/url-model";
import { LocaleProvider } from "@/lib/i18n";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

test("every statically rendered field ID has a registered contract", () => {
  const ids = new Set(FIELD_CONTRACTS.map((contract) => contract.id));
  const sources = sourceFiles(
    resolve(process.cwd(), "src/components/website-v3"),
  ).filter((source) => !source.includes("every statically rendered field ID"));
  const rendered = new Set<string>();
  sources.forEach((source) => {
    for (const match of Array.from(
      source.matchAll(/(?:data-field-id|fieldId)="([^"]+)"/g),
    )) {
      if (!match[1].includes("${")) rendered.add(match[1]);
    }
  });
  rendered.forEach((id) => assert.equal(ids.has(id), true, id));
  assert.equal(ids.has("section.page_id"), true);
  assert.equal(ids.size, FIELD_CONTRACTS.length, "field IDs must be unique");
  FIELD_CONTRACTS.forEach((contract) => {
    assert.notEqual(contract.testValue, undefined, `${contract.id}: testValue`);
    if (contract.editor.scope === "section") assert.ok(contract.editor.sectionPanel, `${contract.id}: section panel`);
    assert.ok(contract.preview.expected.length > 0, `${contract.id}: preview expected`);
    assert.ok(contract.public.expected.length > 0, `${contract.id}: public expected`);
  });
});

test("every custom contract selector is backed by a foodyweb renderer hook", () => {
  const webRoot = process.env.FOODYWEB_ROOT
    ? resolve(process.env.FOODYWEB_ROOT)
    : resolve(process.cwd(), "../foodyweb");
  const webSources = [
    ...sourceFiles(resolve(webRoot, "components")),
    ...sourceFiles(resolve(webRoot, "lib")),
  ].join("\n");
  assert.match(webSources, /websiteV3PageFieldHooks/);
  assert.match(webSources, /websiteV3SectionFieldHooks/);
  FIELD_CONTRACTS.forEach((contract) => {
    if (contract.id === "page.seo.title") {
      assert.equal(contract.preview.selector, "title");
      assert.equal(contract.preview.assertion, "text");
      assert.equal(contract.public.selector, "title");
      return;
    }
    if (contract.id === "page.seo.description") {
      assert.equal(contract.preview.selector, 'meta[name="description"]');
      assert.equal(contract.preview.name, "content");
      assert.equal(contract.public.selector, 'meta[name="description"]');
      return;
    }
    if (contract.id === "page.seo.share_image_url") {
      assert.equal(contract.preview.selector, 'meta[property="og:image"]');
      assert.equal(contract.preview.name, "content");
      assert.equal(contract.public.selector, 'meta[property="og:image"]');
      return;
    }
    if (contract.id === "section.is_visible") return;
    if (contract.id === "site.footer.is_visible") {
      assert.match(webSources, /data-editor-region="footer"/);
      for (const output of [contract.preview, contract.public]) {
        assert.equal(output.selector, '[data-editor-region="footer"]');
        assert.equal(output.assertion, "visible");
        assert.equal(output.expected, "false");
      }
      return;
    }
    [contract.preview.selector, contract.public.selector].forEach((selector) => {
      if (contract.editor.kind === "action") return;
      const expected = `data-field-${contract.id
        .replace(/[._]/g, "-")
        .replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
      assert.equal(selector, `[${expected}]`, contract.id);
      assert.equal(contract.preview.name, expected, contract.id);
      assert.equal(contract.public.name, expected, contract.id);
    });
  });
});

// The contract registry (keyed by field id) and the inspector scope table
// (keyed by group) must agree, or a driver navigates to a page or surface where
// the control does not render — which is exactly how the checkout colour
// contracts sat broken while still "passing" their static checks.
test("order and checkout contracts declare their supported page types", () => {
  FIELD_CONTRACTS.forEach((contract) => {
    if (contract.scope !== "page") return;
    if (contract.editor.kind === "action") return;

    const orderOnly =
      contract.pageTypes !== "all" &&
      contract.pageTypes.length === 1 &&
      contract.pageTypes[0] === "order";
    if (orderOnly) {
      assert.equal(
        contract.editor.pageTitle,
        "Brunch Order",
        `${contract.id}: an order-only field must be edited on an order page`,
      );
    }

    const surface = contract.editor.surface ?? "page";
    if (surface === "checkout") {
      assert.equal(
        orderOnly,
        true,
        `${contract.id}: only an order page has a checkout surface`,
      );
    }

  });
});

test("navigation text colors have editor-to-renderer contracts", () => {
  const contracts = new Map(
    FIELD_CONTRACTS.map((contract) => [contract.id, contract]),
  );

  assert.deepEqual(
    contracts.get("site.navbar_overlay_text_color")?.statePath,
    ["config", "navbar_overlay_text_color"],
  );
  assert.deepEqual(contracts.get("site.navbar_text_color")?.statePath, [
    "config",
    "navbar_text_color",
  ]);
});

test("animated text contracts target its content controls and persisted phrase list", () => {
  const contracts = new Map(FIELD_CONTRACTS.map((contract) => [contract.id, contract]));
  for (const id of [
    "section.content.phrases",
    "section.settings.show_text",
    "section.settings.rotating_color",
    "section.settings.speed",
  ]) {
    const contract = contracts.get(id)!;
    assert.deepEqual(contract.statePath, id.split(".").slice(1));
    assert.equal(contract.editor.pageTitle, "Home");
    assert.equal(contract.editor.sectionLabel, "Animated text");
    assert.equal(contract.editor.sectionPanel, "content");
  }
  const phrases = contracts.get("section.content.phrases")!;
  assert.deepEqual(
    JSON.parse(phrases.preview.expected),
    String(phrases.testValue).split("\n").map((text) => ({ text })),
  );
});

test("campaign contracts target their persisted settings and reachable editor controls", () => {
  const contracts = new Map(FIELD_CONTRACTS.map((contract) => [contract.id, contract]));
  const hero = {
    headline_size: "display",
    autoplay: true,
    slide_duration_seconds: 15,
    image_fit: "contain",
  };
  const featured = {
    title_size: "display",
    card_presentation: "campaign",
    mobile_columns: 2,
    alternate_image_bg_color: "#f6f6f6",
  };
  for (const [fields, sectionLabel, sectionPanel] of [
    [hero, "Hero banner", "content"],
    [featured, "Menu highlights", "appearance"],
  ] as const) {
    for (const [field, testValue] of Object.entries(fields)) {
      const id = `section.settings.${field}`;
      const contract = contracts.get(id)!;
      assert.ok(contract, id);
      assert.deepEqual(contract.statePath, ["settings", field], id);
      assert.equal(contract.testValue, testValue, id);
      assert.equal(contract.editor.pageTitle, "Home", id);
      assert.equal(contract.editor.sectionLabel, sectionLabel, id);
      assert.equal(contract.editor.sectionPanel, sectionPanel, id);
      if (sectionLabel === "Hero banner") {
        assert.deepEqual(contract.editor.prerequisite, { id: "section.layout", value: "campaign" }, id);
      } else if (field === "mobile_columns" || field === "alternate_image_bg_color") {
        assert.deepEqual(contract.editor.prerequisite, { id: "section.settings.card_presentation", value: "campaign" }, id);
      }
      assert.equal(contract.preview.expected, String(testValue), id);
      assert.deepEqual(contract.public, contract.preview, id);
    }
  }
});

test("layout controls register exact hero, grid and shared header paths", () => {
  const contracts=new Map(FIELD_CONTRACTS.map(contract=>[contract.id,contract]));
  for (const key of ["controls_alignment","show_counter","show_playback_control","card_width_percent","card_width_percent_mobile","card_gap"]) {
    const contract=contracts.get(`section.settings.${key}`)!;
    assert.deepEqual(contract.statePath,["settings",key]);
    assert.equal(contract.editor.sectionLabel,"Hero banner");
    assert.equal(contract.editor.sectionPanel,"content");
  }
  for (const key of ["content_max_width","row_spacing","item_image_backgrounds"]) {
    const contract=contracts.get(`section.settings.${key}`)!;
    assert.deepEqual(contract.statePath,["settings",key]);
    assert.equal(contract.editor.sectionLabel,"Menu highlights");
    assert.deepEqual(contract.editor.prerequisite,{id:"section.settings.card_presentation",value:"campaign"});
  }
  for (const key of ["hamburger_style","hamburger_size","hamburger_stroke"]) {
    const contract=contracts.get(`site.header.navigation.${key}`)!;
    assert.deepEqual(contract.statePath,["config","nav_layout","header","navigation",key]);
    assert.equal(contract.editor.headerElement,"navigation");
  }
  assert.deepEqual(contracts.get("site.header.icons.cart")?.statePath,["config","nav_layout","header","icons","cart"]);
  assert.equal(contracts.get("site.header.icons.cart")?.editor.headerElement,"icons");
  for (const key of ["select_all","clear_selection"]) {
    assert.equal(contracts.get(`section.featured.${key}`)?.editor.kind,"action");
    assert.deepEqual(contracts.get(`section.featured.${key}`)?.statePath,["content","item_ids"]);
  }
});

test("page navigation visuals have editor-to-renderer contracts", () => {
  const contracts = new Map(
    FIELD_CONTRACTS.map((contract) => [contract.id, contract]),
  );

  const expected = [
    ["page.appearance_overrides.navbar_style", "navbar_style", "overlay"],
    ["page.appearance_overrides.navbar_color", "navbar_color", "#FAF1D2"],
    ["page.appearance_overrides.navbar_text_color", "navbar_text_color", "#253265"],
    [
      "page.appearance_overrides.navbar_overlay_text_color",
      "navbar_overlay_text_color",
      "#F8FAFC",
    ],
  ] as const;

  expected.forEach(([id, field, testValue]) => {
    const contract = contracts.get(id);
    assert.deepEqual(contract?.statePath, ["appearance_overrides", field]);
    assert.equal(contract?.editor.sectionPanel, undefined);
    assert.equal(contract?.editor.commit, "change");
    assert.equal(contract?.testValue, testValue);
  });
});

test("component appearance fields map to exact normalized draft paths", () => {
  const contracts = new Map(
    FIELD_CONTRACTS.map((contract) => [contract.id, contract]),
  );
  const expected = task4FieldPaths();
  const task4ContractIds = Array.from(contracts.keys()).filter(isTask4Field);

  assert.deepEqual(
    task4ContractIds.sort(),
    Array.from(expected.keys()).sort(),
    "every Task 4 contract must declare its exact normalized path",
  );

  expected.forEach((path, id) => {
    assert.deepEqual(contracts.get(id)?.statePath, path, id);
  });
  assert.equal(
    contracts.get("site.footer.settings.custom_bg")?.editor.scope,
    "site",
  );
  assert.deepEqual(
    contracts.get(
      "page.appearance_overrides.navbar_cta.transparent.variant",
    )?.editor.prerequisite,
    { id: "page.appearance_overrides.navbar_cta", value: true },
  );
  assert.equal(
    contracts.get(
      "page.appearance_overrides.section_colors.categoryBar.bg",
    )?.editor.pageTitle,
    "Brunch Order",
  );
  assert.equal(
    contracts.get("section.settings.card_bg")?.editor.sectionLabel,
    "Menu highlights",
  );
  for (const network of ["instagram", "facebook", "tiktok", "whatsapp"]) {
    const contract = contracts.get(`site.footer.content.social_links.${network}`);
    assert.equal(
      contract?.preview.expected,
      JSON.stringify([{ platform: network, url: contract?.testValue }]),
      network,
    );
    assert.equal(contract?.public.expected, contract?.preview.expected, network);
  }
});

function task4FieldPaths(): Map<string, readonly (string | number)[]> {
  const paths = new Map<string, readonly (string | number)[]>();
  for (const field of ["enabled", "text", "link", "shape", "size"]) {
    paths.set(`site.navbar_cta.${field}`, ["config", "navbar_cta", field]);
  }
  for (const surface of ["transparent", "solid"]) {
    for (const field of ["variant", "bg", "text_color", "border_color"]) {
      paths.set(`site.navbar_cta.${surface}.${field}`, [
        "config",
        "navbar_cta",
        surface,
        field,
      ]);
      paths.set(`page.appearance_overrides.navbar_cta.${surface}.${field}`, [
        "appearance_overrides",
        "navbar_cta",
        surface,
        field,
      ]);
    }
  }
  paths.set("page.appearance_overrides.navbar_cta", [
    "appearance_overrides",
    "navbar_cta",
  ]);
  for (const field of [
    "custom_text",
    "show_logo",
    "show_description",
    "show_address",
    "show_phone",
    "show_hours",
  ]) {
    paths.set(`site.footer.content.${field}`, ["content", field]);
  }
  for (const network of ["instagram", "facebook", "tiktok", "whatsapp"]) {
    paths.set(`site.footer.content.social_links.${network}`, [
      "content",
      "social_links",
    ]);
  }
  paths.set("site.footer.layout", ["layout"]);
  paths.set("site.footer.is_visible", ["is_visible"]);
  for (const field of [
    "color_style",
    "custom_bg",
    "custom_text",
    "custom_muted",
    "custom_accent",
    "custom_divider",
  ]) {
    paths.set(`site.footer.settings.${field}`, ["settings", field]);
  }
  for (const field of [
    "bg",
    "text",
    "accent",
    "divider",
    "activeBg",
    "activeText",
    "searchBg",
    "searchText",
    "iconBg",
    "icon",
    "cartBg",
    "cartText",
  ]) {
    paths.set(
      `page.appearance_overrides.section_colors.categoryBar.${field}`,
      ["appearance_overrides", "section_colors", "categoryBar", field],
    );
  }
  for (const field of [
    "custom_bg",
    "custom_text",
    "card_bg",
    "card_text",
    "card_muted",
    "price_color",
    "accent_color",
  ]) {
    paths.set(`section.settings.${field}`, ["settings", field]);
  }
  return paths;
}

function isTask4Field(id: string): boolean {
  return (
    id.startsWith("site.navbar_cta") ||
    id.startsWith("page.appearance_overrides.navbar_cta") ||
    id.startsWith("site.footer.") ||
    id.startsWith("page.appearance_overrides.section_colors.categoryBar") ||
    [
      "section.settings.custom_bg",
      "section.settings.custom_text",
      "section.settings.card_bg",
      "section.settings.card_text",
      "section.settings.card_muted",
      "section.settings.price_color",
      "section.settings.accent_color",
    ].includes(id)
  );
}

test("builder public addresses present one route for every page kind", () => {
  assert.deepEqual(
    [
      publicAddressForPage({ type: "order", slug: "commander", is_default: true }),
      publicAddressForPage({ type: "catering", slug: "traiteur", is_default: true }),
      publicAddressForPage({ type: "order", slug: "brunch", is_default: false }),
      publicAddressForPage({ type: "content", slug: "notre-histoire", is_default: false }),
      publicAddressForPage({ type: "landing", slug: "accueil", is_default: false }),
    ],
    ["/order", "/catering", "/brunch", "/notre-histoire", "/"],
  );
});

test("builder exposes system links without inventing rail pages", () => {
  const contracts = new Map(
    FIELD_CONTRACTS.map((contract) => [contract.id, contract]),
  );
  assert.deepEqual(contracts.get("site.show_orders_link")?.statePath, [
    "config",
    "show_orders_link",
  ]);
  assert.equal(contracts.has("site.stories_enabled"), false);

  const html = renderToStaticMarkup(
    React.createElement(
      LocaleProvider,
      null,
      React.createElement(SiteInspector, {
      sections: [],

        config: { show_orders_link: true, stories_enabled: true },
        restaurantId: 24,
        pages: [],
        onChange: () => undefined,
        mainLogo: { uploading: false, onUpload: async () => undefined, onRemove: () => undefined },
      }),
    ),
  );

  assert.match(html, /System links/);
  assert.match(html, /restaurant has no description/);
  assert.match(html, /Browser tab icon/);
  assert.doesNotMatch(html, /site\.(hero_logo_size|hide_hero_logo)/);
  assert.match(html, /data-field-id="site.show_orders_link"/);
  assert.doesNotMatch(html, /data-field-id="site.stories_enabled"/);
  assert.match(html, /href="\/24\/settings\/stories"/);
  assert.doesNotMatch(html, /site\.navigation-page\.(?:home|stories)/);
});

test("Stories settings own live social mutations outside the draft editor", () => {
  const inspector = readFileSync(resolve(process.cwd(), "src/components/website-v3/SiteInspector.tsx"), "utf8");
  const stories = readFileSync(resolve(process.cwd(), "src/app/[restaurantId]/settings/stories/page.tsx"), "utf8");
  const builder = readFileSync(resolve(process.cwd(), "src/components/website-v3/WebsiteV3Builder.tsx"), "utf8");
  assert.doesNotMatch(inspector, /updateInstagramStories|loadInstagramStories|JsonField/);
  assert.match(stories, /loadInstagramStoriesSettings/);
  assert.match(stories, /updateInstagramStoriesEnabled/);
  assert.match(builder, /withWebsiteV3PreviewNavigationState/);
  assert.match(builder, /getPublicRestaurantNavigationState/);
});

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = resolve(directory, entry);
    if (statSync(path).isDirectory()) {
      return entry === "__tests__" ? [] : sourceFiles(path);
    }
    return path.endsWith(".tsx") || path.endsWith(".ts")
      ? [readFileSync(path, "utf8")]
      : [];
  });
}
