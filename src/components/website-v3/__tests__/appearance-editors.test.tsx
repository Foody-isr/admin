import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@/lib/i18n";
import type {
  CateringService,
  Menu,
  Restaurant,
  ThemeCatalog,
  WebsiteConfig,
} from "@/lib/api";
import type { DraftPagePayload } from "@/lib/website-v3/types";
import { CategoryNavigationEditor } from "../CategoryNavigationEditor";
import { FIELD_CONTRACTS } from "../field-contracts";
import { FooterBrandingEditor } from "../FooterBrandingEditor";
import { FooterEditor } from "../FooterEditor";
import { MenuHighlightsAppearanceEditor } from "../MenuHighlightsAppearanceEditor";
import { NavigationCtaEditor } from "../NavigationCtaEditor";
import { SiteInspector } from "../SiteInspector";
import { OrderJourneyEditor } from "../OrderJourneyEditor";
import { OrderPageEditor } from "../OrderPageEditor";
import { HeaderInspector } from "../HeaderInspector";
import { normalizeWebsiteHeader } from "@/lib/website-v3/header";
import { SiteColorsEditor } from "../SiteColorsEditor";
import { normalizeSiteColors } from "@/lib/website-v3/site-colors";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

function render(element: React.ReactElement): string {
  return renderToStaticMarkup(
    React.createElement(LocaleProvider, null, element),
  );
}

test("order menu reuses shared styles instead of competing local colors and retains independent shapes", () => {
  const markup = render(React.createElement(OrderPageEditor, {
    restaurantId: 24,
    page: { type: "order", slug: "order", title: "Order", sort_order: 0,
      nav_visible: true, is_homepage: false, is_default: true, seo: {}, settings: { menu_ids: [1] },
      appearance_overrides: { website_order: { card_style: "filled", card_radius: "soft", image_radius: "rounded", show_descriptions: true } } },
    region: "order-items", onChange: () => undefined, onPreviewItem: () => undefined,
  }));
  assert.doesNotMatch(markup, /website_order\.(card_color_style|category_color_style|card_background|card_title_color|card_price_color|card_description_color)/);
  assert.doesNotMatch(markup, /section_colors\.categoryBar/);
  assert.match(markup, /One shared style controls the list/);
  assert.match(markup, /Edit colors in this style/);
  assert.doesNotMatch(markup, /Style accent/);
  assert.match(markup, /value="soft" selected=""/);
  assert.match(markup, /value="rounded" selected=""/);
  assert.doesNotMatch(markup, /Use the previous menu layout|Uses your existing colors and fonts/);
  assert.doesNotMatch(markup, /categoryBarSticky\./);
});

test("category headings have a visible toggle independent of menu tabs", () => {
  const markup = render(React.createElement(OrderPageEditor, {
    restaurantId: 24,
    page: { type: "order", slug: "order", title: "Order", sort_order: 0,
      nav_visible: true, is_homepage: false, is_default: true, seo: {}, settings: { menu_ids: [1] },
      appearance_overrides: { website_order: {
      show_category_titles: true,
    } } },
    region: "order-items",
    onChange: () => undefined,
    onPreviewItem: () => undefined,
  }));
  assert.doesNotMatch(markup, /Menu titles/);
  assert.match(markup, /Category titles<\/span><span class="boolean-input"><input[^>]*role="switch"[^>]*checked/);
  assert.match(markup, /Category title style/);
});

test("sticky category control stays visible outside the collapsed category settings", () => {
  for (const sticky of [undefined, false, true]) {
    const markup = render(React.createElement(OrderPageEditor, {
      restaurantId: 24,
      page: { type: "order", slug: "order", title: "Order", sort_order: 0,
        nav_visible: true, is_homepage: false, is_default: true, seo: {}, settings: { menu_ids: [1] },
        appearance_overrides: { website_order: { sticky_categories: sticky } } },
      region: "order-items", onChange: () => undefined, onPreviewItem: () => undefined,
    }));
    const content = markup.slice(markup.indexOf("<h3>Content</h3>"));
    const beforeDetails = content.slice(0, content.indexOf("<details"));
    assert.match(beforeDetails, /Pin the category menu to the top \(sticky\)/);
    assert.match(beforeDetails, /Off: it scrolls with the page/);
    assert.equal(/role="switch"[^>]*checked/.test(beforeDetails), sticky !== false);
  }
});

test("responsive category style is visible and keeps explicit choices independent of card styling", () => {
  for (const shape of [undefined, "plain", "underline", "rounded", "pill"]) {
    const markup = render(React.createElement(OrderPageEditor, {
      restaurantId: 24,
      page: { type: "order", slug: "order", title: "Order", sort_order: 0,
        nav_visible: true, is_homepage: false, is_default: true, seo: {}, settings: { menu_ids: [1] },
        appearance_overrides: { website_order: { card_style: "filled", category_shape: shape } } },
      region: "order-items", onChange: () => undefined, onPreviewItem: () => undefined,
    }));
    const content = markup.slice(markup.indexOf("<h3>Content</h3>"));
    const beforeDetails = content.slice(0, content.indexOf("<details"));
    assert.match(beforeDetails, /Category menu style/);
    assert.match(beforeDetails, /on desktop and mobile/);
    assert.match(beforeDetails, /groups within the selected menu/);
    assert.match(beforeDetails, /Menus have separate underlined tabs/);
    assert.match(beforeDetails, /value="underline"/);
    assert.match(beforeDetails, new RegExp(`value="${shape ?? "pill"}" selected=""`));
  }
});

test("global navigation CTA exposes content and both surface states", () => {
  const markup = render(
    React.createElement(NavigationCtaEditor, {
      value: {},
      allowInherit: false,
      onChange: () => undefined,
    }),
  );

  assert.match(markup, /site\.navbar_cta\.enabled/);
  assert.match(markup, /site\.navbar_cta\.text/);
  assert.match(markup, /site\.navbar_cta\.transparent\.variant/);
  assert.match(markup, /site\.navbar_cta\.transparent\.border_color/);
  assert.match(markup, /site\.navbar_cta\.solid\.variant/);
  assert.match(markup, /site\.navbar_cta\.solid\.border_color/);
});

test("page navigation CTA starts inherited and reveals sparse state controls", () => {
  const inheritedMarkup = render(
    React.createElement(NavigationCtaEditor, {
      value: {},
      inherited: { text: "Order", solid: { variant: "filled" } },
      allowInherit: true,
      onChange: () => undefined,
    }),
  );
  assert.match(
    inheritedMarkup,
    /page\.appearance_overrides\.navbar_cta/,
  );
  assert.doesNotMatch(
    inheritedMarkup,
    /page\.appearance_overrides\.navbar_cta\.transparent\.variant/,
  );

  const customMarkup = render(
    React.createElement(NavigationCtaEditor, {
      value: { transparent: {}, solid: {} },
      inherited: { text: "Order", solid: { variant: "filled" } },
      allowInherit: true,
      onChange: () => undefined,
    }),
  );
  assert.match(
    customMarkup,
    /page\.appearance_overrides\.navbar_cta\.transparent\.variant/,
  );
});



test("footer exposes content and appearance fields in their tabs", () => {
  const footer = {
    tmp_id: "site-footer",
    section_type: "footer",
    page: "_site",
    sort_order: 0,
    is_visible: true,
    layout: "columns",
    content: {},
    settings: {},
  };
  const contentMarkup = render(
    React.createElement(FooterEditor, {
      footer,

      onChange: () => undefined,
    }),
  );
  assert.match(contentMarkup, /site\.footer\.content\.custom_text/);
  assert.match(contentMarkup, /site\.footer\.content\.show_logo/);
  assert.match(contentMarkup, /site\.footer\.content\.show_description/);
  for (const network of ["instagram", "facebook", "tiktok", "whatsapp"]) {
    assert.match(
      contentMarkup,
      new RegExp(`site\\.footer\\.content\\.social_links\\.${network}`),
    );
  }
  assert.doesNotMatch(
    contentMarkup,
    /data-field-id="site\.footer\.content\.social_links"/,
  );

  const appearanceMarkup = render(
    React.createElement(FooterEditor, {
      footer,

      onChange: () => undefined,
    }),
  );
  assert.match(appearanceMarkup, /site\.footer\.layout/);
  assert.match(appearanceMarkup, /site\.footer\.settings\.custom_bg/);
  assert.match(appearanceMarkup, /site\.footer\.settings\.custom_muted/);
  assert.match(appearanceMarkup, /site\.footer\.settings\.custom_accent/);
  assert.match(appearanceMarkup, /site\.footer\.settings\.custom_divider/);
});



test("category navigation editor exposes responsive layouts and logical sides", () => {
  const automaticMarkup = render(
    React.createElement(CategoryNavigationEditor, {
      value: { mode: "auto", side: "start" },
      onChange: () => undefined,
    }),
  );

  assert.match(automaticMarkup, /<option value="auto" selected="">/);
  assert.match(automaticMarkup, /<option value="horizontal">/);
  assert.match(automaticMarkup, /<option value="sidebar">/);
  assert.match(automaticMarkup, /<option value="start" selected="">/);
  assert.match(automaticMarkup, /<option value="end">/);

  const horizontalMarkup = render(
    React.createElement(CategoryNavigationEditor, {
      value: { mode: "horizontal", side: "end" },
      onChange: () => undefined,
    }),
  );
  assert.doesNotMatch(horizontalMarkup, /<option value="start"/);
});

test("category navigation editor exposes responsive layouts and logical sides", () => {
  const automaticMarkup = render(
    React.createElement(CategoryNavigationEditor, {
      value: { mode: "auto", side: "start" },
      onChange: () => undefined,
    }),
  );

  assert.match(automaticMarkup, /<option value="auto" selected="">/);
  assert.match(automaticMarkup, /<option value="horizontal">/);
  assert.match(automaticMarkup, /<option value="sidebar">/);
  assert.match(automaticMarkup, /<option value="start" selected="">/);
  assert.match(automaticMarkup, /<option value="end">/);

  const horizontalMarkup = render(
    React.createElement(CategoryNavigationEditor, {
      value: { mode: "horizontal", side: "end" },
      onChange: () => undefined,
    }),
  );
  assert.doesNotMatch(horizontalMarkup, /<option value="start"/);
});

test("menu highlights editor exposes section and card palette fields", () => {
  const markup = render(
    React.createElement(MenuHighlightsAppearanceEditor, {
      value: {},
      onChange: () => undefined,
    }),
  );

  assert.match(markup, /section\.settings\.custom_bg/);
  assert.match(markup, /section\.settings\.custom_text/);
  assert.match(markup, /section\.settings\.card_bg/);
  assert.match(markup, /section\.settings\.card_text/);
  assert.match(markup, /section\.settings\.card_muted/);
  assert.match(markup, /section\.settings\.price_color/);
  assert.match(markup, /section\.settings\.accent_color/);
});

test("every registered Task 4 contract maps to a rendered editor control", () => {
  const renderedIds = fieldIds(renderTask4Editors());
  const contractIds = new Set(
    FIELD_CONTRACTS.map((contract) => contract.id).filter(isTask4Field),
  );

  for (const id of Array.from(contractIds)) assert.ok(renderedIds.has(id), `Missing registered control ${id}`);
});





function renderTask4Editors(): string {
  const footer = {
    tmp_id: "site-footer",
    section_type: "footer",
    page: "_site",
    sort_order: 0,
    is_visible: true,
    layout: "columns",
    content: {},
    settings: {},
  };
  return [
    render(
      React.createElement(NavigationCtaEditor, {
        value: {},
        allowInherit: false,
        onChange: () => undefined,
      }),
    ),
    render(
      React.createElement(NavigationCtaEditor, {
        value: { transparent: {}, solid: {} },
        inherited: {},
        allowInherit: true,
        onChange: () => undefined,
      }),
    ),
    render(
      React.createElement(FooterEditor, {
        footer,
        onChange: () => undefined,
      }),
    ),
    render(
      React.createElement(MenuHighlightsAppearanceEditor, {
        value: {},
        onChange: () => undefined,
      }),
    ),
  ].join("\n");
}

function fieldIds(markup: string): Set<string> {
  return new Set(
    Array.from(markup.matchAll(/data-field-id="([^"]+)"/g), (match) => match[1]),
  );
}

function isTask4Field(id: string): boolean {
  return (
    id.startsWith("site.navbar_cta") ||
    id.startsWith("page.appearance_overrides.navbar_cta") ||
    id.startsWith("site.footer.") ||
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

function themeCatalog(): ThemeCatalog {
  return {
    themes: [
      {
        id: "editorial-light",
        name: "Editorial",
        description: "Editorial theme",
        mode: "light",
        preview: {
          swatches: ["#ffffff", "#f8fafc", "#315fce", "#111827"],
          sampleImage: "",
        },
        suggestedFor: [],
        tokens: {},
        layout: {},
      },
    ],
    typography_pairings: [],
  };
}


test("footer branding has separate controls and stores fields in the shared palette", () => {
  const html = render(React.createElement(FooterBrandingEditor, { config: {custom_palette: {footer_branding:{enabled:true,background:"#234537"}}}, onChange:()=>undefined }));
  const ids = fieldIds(html);
  for (const key of ["enabled", "background"]) {
    const id = `site.footer_branding.${key}`;
    assert.ok(ids.has(id));
    assert.deepEqual(FIELD_CONTRACTS.find(contract=>contract.id===id)?.statePath, ["config", "custom_palette", "footer_branding", key]);
  }
});


test("global menu color editing targets the requested style without moving the site default", () => {
  const colors = normalizeSiteColors({});
  const palette = { color_styles: colors };
  const before = JSON.stringify(palette);
  const markup = render(React.createElement(SiteColorsEditor, {
    palette, target: { styleId: "style-2", menuGroup: "cards" }, onChange: () => assert.fail("selection must not save"),
  }));
  assert.equal(JSON.stringify(palette), before);
  assert.match(markup, /Color style 2/);
  assert.doesNotMatch(markup, /Use by default/);
  assert.match(markup, /value="card_price"/);
  assert.match(markup, /value="card_description"/);
  assert.match(markup, /Automatic/);
  assert.equal((markup.match(/data-color-role=/g) ?? []).length, 1);
});

test("the site editor keeps global changes together and only one role editor", () => {
  const markup = render(<SiteColorsEditor palette={{}} onChange={() => undefined} />);
  assert.equal((markup.match(/data-color-role=/g) ?? []).length, 1);
  assert.match(markup, /Site default/);
  assert.match(markup, /Site palette/);
  assert.doesNotMatch(markup, /Use by default|value="card_title"|value="options_text"/);
});

test("hidden card parts, a single menu and fixed layouts expose no inactive controls", () => {
  const page = {
    id: 3, type: "order", slug: "order", title: "Order", sort_order: 0, nav_visible: true,
    is_homepage: true, is_default: true, seo: {}, settings: {menu_ids:[1]},
    appearance_overrides: {website_order: {layout:"single", show_prices:false, show_portions:false,
      show_categories:false, show_item_titles:false, show_category_titles:false, show_descriptions:false}},
  } satisfies DraftPagePayload;
  const markup = render(<SiteColorsEditor palette={{}} pages={[page]} previewPageKey="3" onChange={() => undefined} />);
  assert.match(markup, /Search text and icons/);
  for (const key of ["menu_text","heading","card_title","card_price","card_border","card_description","active_text","pill_background"]) {
    assert.ok(!markup.includes('value="' + key + '"') && !markup.includes('data-sample="' + key + '"'), key);
  }
  const list = render(<OrderPageEditor restaurantId={24} page={page} region="order-items" onChange={() => undefined} onPreviewItem={() => undefined} />);
  assert.doesNotMatch(list, /Desktop columns|Image position|Price display|Description lines|value="carousel".*?value="cutout"/);
  assert.match(list, /value="separator"/);
});

test("Restaurant is a layout in the shared header editor with no local color controls", () => {
  const markup = render(React.createElement(HeaderInspector, {restaurantId:1, config:{nav_layout:{header:normalizeWebsiteHeader({layout:"restaurant", background:{mode:"image"}})}}, pages:[], sections:[], onChange:()=>undefined}));
  assert.match(markup, /Restaurant cover/);
  assert.match(markup, /Information and ordering/);
  assert.doesNotMatch(markup, /Dropdown|Mega menu|Header scroll settings/);
  assert.doesNotMatch(markup, /type="color"/);
});


test("journey colours reuse six global styles and an explicit menu-inheritance choice", () => {
  const noop = () => undefined;
  const markup = render(<OrderJourneyEditor receiptLocale="fr" onReceiptLocaleChange={noop} restaurantId={24} colorStyle="style-2"
    colors={{cart: "style-5"}} onColorsChange={noop} screen="cart" onScreenChange={noop}
    orderType="pickup" onOrderTypeChange={noop} value={null} onChange={noop}
    placesAvailable={false} onEditCartButton={noop} />);
  assert.match(markup, /Same as menu/);
  assert.match(markup, /aria-label="Color style 5" aria-pressed="true"/);
  assert.equal((markup.match(/aria-label="Color style [1-6]"/g) ?? []).length, 6);
  assert.doesNotMatch(markup, /type="color"/);
  assert.match(markup, /Edit site buttons/);
});

test("service windows expose their own shared color assignment", () => {
  const markup = render(<OrderPageEditor restaurantId={24}
    page={{type:"order", slug:"order", title:"Order", sort_order:0, nav_visible:true, is_homepage:false, is_default:true, seo:{}, settings:{menu_ids:[1]},
      appearance_overrides:{website_order:{color_style:"style-2", fulfillment_color_style:"style-4"}}}}
    region="order-fulfillment" onChange={() => undefined} onPreviewItem={() => undefined} />);
  assert.match(markup, /Same as menu/);
  assert.match(markup, /aria-label="Color style 4" aria-pressed="true"/);
  assert.match(markup, /pickup, delivery and scheduling windows/);
  assert.equal((markup.match(/aria-label="Color style [1-6]"/g) ?? []).length, 6);
});
test("the order mode screen can be styled and previewed independently", () => {
  const markup = render(<OrderPageEditor restaurantId={24}
    page={{type:"order", slug:"order", title:"Order", sort_order:0, nav_visible:true, is_homepage:false, is_default:true, seo:{}, settings:{menu_ids:[1]},
      appearance_overrides:{website_order:{choose_before_menu:true, entry_color_style:"style-3", fulfillment_color_style:"style-4"}}}}
    region="order-fulfillment" previewMode="entry" onPreviewMode={() => undefined}
    onChange={() => undefined} onPreviewItem={() => undefined} />);
  assert.match(markup, /When customers arrive/);
  assert.equal((markup.match(/type="radio"/g) ?? []).length, 3);
  assert.match(markup, /Screen to edit/);
  assert.match(markup, /<option value="entry" selected="">Order method screen/);
  assert.match(markup, /<option value="delivery">Delivery/);
  assert.match(markup, /<option value="pickup">Pickup/);
  assert.match(markup, /aria-label="Color style 3" aria-pressed="true"/);
  assert.match(markup, /aria-label="Color style 4" aria-pressed="true"/);
  assert.match(markup, /Screen title/);
  assert.match(markup, /Service card labels/);
});
test("item details route all shared roles to one editor", () => {
  const markup = render(
    <SiteColorsEditor palette={{}} target={{styleId: "style-4", itemDetail: true}}
      onChange={() => assert.fail("opening must not save")} />,
  );
  for (const role of ["background", "title", "price", "description", "options_text", "selection_background", "button_background", "button_text"]) {
    assert.ok(markup.includes(`value="${role}"`));
  }
  assert.match(markup, /Color style 4/);
  assert.equal((markup.match(/data-color-role=/g) ?? []).length, 1);
  assert.match(markup, /Automatic/);
  assert.match(markup, /Options and selection/);
});


test("information layout choices stay visible with either ordering permission state", () => {
  for (const orderChoicesAvailable of [true, false]) {
    const config = {nav_layout: {header: normalizeWebsiteHeader({layout: "restaurant", restaurant: {info_layout: "classic"}})}};
    const markup = render(<HeaderInspector restaurantId={1} config={config} pages={[]} sections={[]}
      activeElement="restaurant" orderChoicesAvailable={orderChoicesAvailable} onChange={() => undefined} />);
    assert.match(markup, /Modern/);
    assert.match(markup, /Classic/);
    assert.match(markup, /Opening and pre-order status/);
    assert.doesNotMatch(markup, /automatically shows/);
  }
});


test("site colors follow the previewed category style and retain independent menu and category text fields", () => {
  const cases = [
    [{ card_style: "filled" }, "Selected category text", "Selected pill background"],
    [{ choose_before_menu: true, card_style: "filled" }, "Selected category text and underline", null],
    [{ category_shape: "underline" }, "Selected category text and underline", null],
    [{ category_shape: "plain", card_style: "filled" }, "Selected category text", null],
    [{ category_shape: "rounded" }, "Selected category text", "Selected category background"],
    [{ category_shape: "pill" }, "Selected category text", "Selected pill background"],
  ] as const;
  const basePage = {
    id: 1, type: "order", slug: "order", title: "Order", sort_order: 0,
    nav_visible: true, is_homepage: true, is_default: true, seo: {},
    settings: { menu_ids: [1, 2] },
    appearance_overrides: { website_order: { category_shape: "pill" } },
  } satisfies DraftPagePayload;
  for (const [design, activeLabel, backgroundLabel] of cases) {
    const pages: DraftPagePayload[] = [
      basePage,
      { ...basePage, id: 2, is_default: false, is_homepage: false, appearance_overrides: { website_order: design } },
    ];
    const markup = render(<SiteColorsEditor palette={{}} pages={pages} previewPageKey="2"
      target={{ styleId: "style-1", menuGroup: "categories" }} onChange={() => assert.fail("opening colors must not save")} />);
    assert.match(markup, /value="menu_text"/);
    assert.match(markup, /value="category_text"/);
    assert.ok(markup.includes(`>${activeLabel}</option>`));
    assert.equal(markup.includes('value="pill_background"'), Boolean(backgroundLabel));
    assert.equal(markup.includes('value="active_background"'), Boolean(backgroundLabel));
    if (backgroundLabel) assert.ok(markup.includes(`>${backgroundLabel}</option>`));
  }
});

test("delivery-only shows a disabled full-screen option and a preview without a duplicate prompt", () => {
  const markup = render(<OrderPageEditor restaurantId={24} serviceChoicePreviewAvailable={false}
    page={{type:"order",slug:"menu",title:"Menu",sort_order:0,nav_visible:true,is_homepage:false,is_default:true,seo:{},settings:{menu_ids:[1]},
      appearance_overrides:{website_order:{prompt_on_entry:false}}}}
    region="order-fulfillment" onChange={() => undefined} onPreviewMode={() => undefined} onPreviewItem={() => undefined} />);
  assert.match(markup, /Menu first/);
  assert.match(markup, /Requires both delivery and pickup/);
  assert.match(markup, /Preview with both services/);
  assert.match(markup, /Window on arrival/);
  assert.match(markup, /<input(?=[^>]*disabled)(?=[^>]*Full-screen choice)[^>]*>/);
  assert.equal((markup.match(/type="radio"/g) ?? []).length, 3);
  assert.doesNotMatch(markup, /Ask customers how/);
});
