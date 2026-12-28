"use client";
import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import {
  normalizeSiteColors,
  siteHex,
  resolveSiteMenuColors,
  resolveSiteItemColors,
  type SiteItemColorRole,
  menuColorAllowsTransparency,
  sectionSiteColorId,
  type SiteColorStyle,
  type SiteColorId,
  type SiteMenuColorRole,
} from "@/lib/website-v3/site-colors";
import { siteColorUsage, type ColorUsagePart } from "@/lib/website-v3/site-color-usage";
import { resolveOrderCategoryShape } from "@/lib/website-v3/order-design";
import { pageKey } from "@/lib/website-v3/types";
import type {
  DraftConfigPayload,
  DraftPagePayload,
  DraftSectionPayload,
} from "@/lib/website-v3/types";
import { ColorStylePreview, type ColorSurface } from "./ColorStylePreview";
import type { SiteColorEditTarget } from "./ColorStylePicker";

type BaseRole = keyof Omit<SiteColorStyle, "id" | "menu" | "item_detail">;
const baseRoles: readonly (readonly [BaseRole, string])[] = [
  ["background", "editorBackground"],
  ["title", "editorColorTitle"],
  ["paragraph", "editorColorParagraph"],
  ["solid_button", "editorSolidButton"],
  ["outline_button", "editorOutlineButton"],
];
const menuGroups = [
  { id: "list", label: "editorItemList", roles: ["background", "heading"] },
  {
    id: "categories",
    label: "editorCategoryMenu",
    roles: [
      "bar_background",
      "menu_text",
      "category_text",
      "pill_background",
      "active_background",
      "active_text",
    ],
  },
  {
    id: "cards",
    label: "editorItemCards",
    roles: [
      "card_background",
      "card_title",
      "card_price",
      "card_description",
      "card_border",
    ],
  },
] as const;

const itemGroups = [
  {label: "editorContent", roles: ["background", "title", "description", "price"]},
  {label: "editorItemOptions", roles: ["options_background", "options_text", "selection_background", "selection_text", "selection_accent"]},
  {label: "editorItemActionBar", roles: ["footer_background", "button_background", "button_text"]},
] as const;

/** Edits reusable styles and their optional menu details without changing the site default on selection. */
export function SiteColorsEditor({
  palette,
  onChange,
  target,
  pages = [],
  sections = [],
  config = {},
  previewPageKey,
  onPreviewItem,
}: {
  palette: Record<string, unknown>;
  onChange: (palette: Record<string, unknown>) => void;
  target?: SiteColorEditTarget;
  pages?: DraftPagePayload[];
  sections?: DraftSectionPayload[];
  config?: DraftConfigPayload;
  previewPageKey?: string | null;
  onPreviewItem?: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const colors = normalizeSiteColors(palette);
  const resolveId = (id?: string): SiteColorId => {
    const mapped = sectionSiteColorId(
      { color_styles: colors },
      id ?? "default",
    );
    return (
      colors.styles.find((style) => style.id === mapped)?.id ?? colors.default
    );
  };
  const current = pages.find(page => pageKey(page) === previewPageKey);
  const activeOrder = current?.type === "order" ? current : undefined;
  const design = activeOrder?.appearance_overrides.website_order;
  const wolt = design?.color_preset === "wolt";
  const menuStyle = resolveId(String(design?.color_style ?? "default"));
  const itemStyle = /^style-[1-6]$/.test(String(design?.item_color_style))
    ? resolveId(String(design?.item_color_style)) : menuStyle;
  const initialSurface: ColorSurface = target?.itemDetail ? "item" :
    !wolt && (target?.menuGroup || (!target?.styleId && activeOrder)) ? "menu" : "site";
  const [surface, setSurface] = useState<ColorSurface>(initialSurface);
  const [pickedRole, setPickedRole] = useState(
    target?.menuGroup === "price" ? "card_price" :
    target?.menuGroup === "categories" ? "category_text" :
    target?.menuGroup === "cards" ? "card_title" : "background",
  );
  const [siteStyle, setSiteStyle] = useState<SiteColorId>(() =>
    initialSurface === "site" ? resolveId(target?.styleId) : colors.default,
  );
  // Never edit an unrelated style while previewing the menu or its product sheet.
  const selectedId = surface === "site" ? siteStyle : !activeOrder ? resolveId(target?.styleId) :
    surface === "item" ? itemStyle : menuStyle;
  const showItem = surface === "item" && !!activeOrder;
  useEffect(() => {
    if (!showItem) return;
    onPreviewItem?.(true);
    return () => onPreviewItem?.(false);
  }, [showItem, onPreviewItem]);
  const style = colors.styles.find((s) => s.id === selectedId)!;
  const usage = siteColorUsage(config, pages, sections, { color_styles: colors }, style.id);
  // A menu or item override does not recolor every component that uses the base style.
  const sharedPages = usage.filter(page => surface === "site" || page.parts.includes(surface));
  const currentUsage = sharedPages.find(value => value.key === previewPageKey);
  const categoryShape = resolveOrderCategoryShape(design);
  const categoryHasFill = categoryShape === "pill" || categoryShape === "rounded";
  const menu = resolveSiteMenuColors(style, categoryHasFill);
  const item = resolveSiteItemColors(style);
  const [error, setError] = useState<string | null>(null);
  const [mainInput, setMainInput] = useState(
    siteHex(palette.accent, "#111111"),
  );
  useEffect(
    () => setMainInput(siteHex(palette.accent, "#111111")),
    [palette.accent],
  );
  const secondary = Array.isArray(palette.secondary_colors)
    ? palette.secondary_colors.map((v) => siteHex(v))
    : [];
  const choices = Array.from(
    new Set([
      siteHex(palette.accent, "#111111"),
      ...secondary,
      style.background, style.title, style.paragraph, style.solid_button, style.outline_button,
      ...Object.values(style.menu ?? {}).filter(c => c !== "transparent"),
      ...Object.values(style.item_detail ?? {}),
      "#ffffff",
      "#f8f7f7",
      "#e6e6e6",
      "#4d4d4d",
      "#000000",
    ]),
  );
  const save = (next: Record<string, unknown>) =>
    onChange({ ...palette, color_styles: colors, ...next });
  const updateStyle = (next: SiteColorStyle) => {
    const changed = {
      ...palette,
      color_styles: {
        ...colors,
        styles: colors.styles.map((s) => (s.id === style.id ? next : s)),
      },
    };
    onChange({ ...changed, color_styles: normalizeSiteColors(changed) });
  };
  const paletteColor = (previous: string, next: string, index?: number) => {
    const styles = colors.styles.map((s) => ({
      ...Object.fromEntries(
        Object.entries(s).map(([key, value]) => [
          key,
          key !== "id" && value === previous ? next : value,
        ]),
      ),
      ...(s.item_detail ? {item_detail: Object.fromEntries(Object.entries(s.item_detail).map(([key, value]) => [key, value === previous ? next : value]))} : {}),
      ...(s.menu
        ? {
            menu: Object.fromEntries(
              Object.entries(s.menu).map(([key, value]) => [
                key,
                value === previous ? next : value,
              ]),
            ),
          }
        : {}),
    }));
    const changed = {
      ...palette,
      ...(index === undefined
        ? { accent: next }
        : {
            secondary_colors: secondary.map((s, i) => (i === index ? next : s)),
          }),
      color_styles: { ...colors, styles },
    };
    onChange({ ...changed, color_styles: normalizeSiteColors(changed) });
  };
  const setBase = (role: BaseRole, color: string) => {
    updateStyle({ ...style, [role]: color });
    setError(null);
  };
  const setMenu = (role: SiteMenuColorRole, color?: string) => {
    const next = { ...style.menu };
    if (color === undefined) delete next[role];
    else next[role] = color;
    updateStyle({ ...style, menu: next });
    setError(null);
  };
  const setItem = (role: SiteItemColorRole, color?: string) => {
    const next = {...style.item_detail};
    if (color === undefined) delete next[role];
    else next[role] = color;
    updateStyle({...style, item_detail: next});
    setError(null);
  };
  const menuColorLabel = (role: SiteMenuColorRole) => {
    if (role === "category_text" && design?.show_categories === false) return t("editorMenuSearchText");
    if (role === "card_price" && design?.show_prices === false) return t("editorOrderPortions");
    if (role === "card_price" && design?.show_portions === false) return t("editorItemPrices");
    if (role === "active_text" && categoryShape === "underline") return t("editorMenuColor_active_underline");
    if (categoryShape === "rounded") {
      if (role === "pill_background") return t("editorMenuColor_rounded_background");
      if (role === "active_background") return t("editorMenuColor_rounded_active_background");
    }
    return t(`editorMenuColor_${role}`);
  };
  const gallery = design?.layout === "gallery" || (!design?.layout && design?.choose_before_menu === true);
  const compactRows = design?.layout === "rows" && design.card_style !== "filled";
  const cardBorder = gallery ? "line" : String(design?.card_border ?? "none");
  const hasTabs = !activeOrder || activeOrder.settings.menu_ids.length > 1;
  const visibleMenuRole = (role: SiteMenuColorRole) => {
    switch (role) {
      case "menu_text": return hasTabs;
      case "heading": return design?.show_category_titles !== false;
      case "category_text": return design?.show_categories !== false || (design.show_search ?? !design.choose_before_menu);
      case "active_text": return design?.show_categories !== false;
      case "pill_background":
      case "active_background": return categoryHasFill && design?.show_categories !== false;
      case "card_background": return !compactRows;
      case "card_border": return cardBorder !== "none";
      case "card_title": return design?.show_item_titles !== false;
      case "card_description": return !activeOrder || design?.show_descriptions === true;
      case "card_price": return design?.show_prices !== false || design.show_portions !== false;
      default: return true;
    }
  };
  const roles = surface === "site"
    ? baseRoles.map(([key, label]) => ({ group: "", key, label: t(label), value: style[key], set: (c: string) => setBase(key, c), options: { automatic: false, onReset: undefined, transparent: false } }))
    : surface === "menu" ? menuGroups.flatMap(group => group.roles.filter(visibleMenuRole)
      .map(key => ({ group: group.label, key, label: menuColorLabel(key), value: menu[key], set: (c: string) => setMenu(key, c),
        options: { automatic: style.menu?.[key] === undefined, onReset: () => setMenu(key), transparent: menuColorAllowsTransparency(key) } })))
    : itemGroups.flatMap(group => group.roles.map(key => ({ group: group.label, key, label: t(`editorItemColor_${key}`), value: item[key], set: (c: string) => setItem(key, c),
        options: { automatic: style.item_detail?.[key] === undefined, onReset: () => setItem(key), transparent: false } })));
  const picked = roles.find(r => r.key === pickedRole) ?? roles[0];
  const pick = (key: string) => { setPickedRole(key); setError(null); };
  const key = (surface === "menu" ? "menu." : surface === "item" ? "item_detail." : "") + picked.key;
  const { value, label, options, set: onColor } = picked;
  const roleOption = (role: typeof picked) => (
    <option key={role.key} value={role.key}>{role.label}</option>
  );
  const partLabels: Record<ColorUsagePart, string> = {
    header: t("editorHeaderAndNavigation"), info: t("editorRestaurantInformationBar"),
    item: t("editorItemView"), menu: t("editorItemList"), sections: t("editorColorUsageSections"),
    cart: t("editorJourneyCart"), checkout: t("editorJourneyCheckout"), confirmation: t("editorJourneyConfirmation"),
    fulfillment: t("editorOrderFulfillment"), receipt: t("editorJourneyReceipt"),
  };
  return (
    <div className="sqe-panel-body sqe-site-colors">
      <h3>{t("editorColors")}</h3>
      <div className="sqe-color-guide">
        {activeOrder && <div className="sqe-color-views">
          {(["site", "menu", "item"] as const).map(view => (
            <button type="button" key={view} aria-pressed={surface === view}
              disabled={view === "menu" && wolt}
              onClick={() => {
                setSurface(view);
                pick("background");
              }}>{t(`editorColorView_${view}`)}</button>
          ))}
        </div>}
        {wolt && <p>{t("editorOrderWoltColorsHint")}</p>}
        <strong>{t("editorColorStyle")} {style.id.slice(-1)}</strong>
        <p aria-live="polite">
          {currentUsage
            ? `${t("editorColorStyleUsedBy")} ${surface === "site" ? currentUsage.parts.map(part => partLabels[part]).join(", ") : partLabels[surface]}`
            : t("editorColorStyleUnusedHere")}
          {sharedPages.some(v => v.key !== previewPageKey) && <><br />{t("editorColorStyleUsedOn")} {sharedPages.filter(v => v.key !== previewPageKey).map(v => v.title).join(", ")}</>}
        </p>
        <p>{t("editorColorPickHint")}</p>
        {surface === "item" && <p>{t("editorItemColorsAutomaticHint")}</p>}
        <ColorStylePreview surface={surface} style={style} menu={menu} item={item}
          available={roles.map(role => role.key)}
          showPrice={design?.show_prices !== false}
          shape={categoryShape} border={cardBorder} selected={picked.key} onSelect={pick} />
        <label>{t("editorColorElement")}
          <select value={picked.key} onChange={event => pick(event.target.value)}>
            {surface === "site" ? roles.map(roleOption) :
              Array.from(new Set(roles.map(role => role.group))).map(group => (
                <optgroup key={group} label={t(group)}>
                  {roles.filter(role => role.group === group).map(roleOption)}
                </optgroup>
              ))}
          </select>
        </label>
        <div className="sqe-color-role" data-color-role={key}>
          <div className="sqe-color-choice">
            <div className="sqe-color-code">
              <input type="color" aria-label={t("editorPickColor") + " · " + label} value={siteHex(value)}
                onChange={event => onColor(event.currentTarget.value)} />
              <input type="text" dir="ltr" aria-label={label + " hex"} aria-invalid={error === key}
                defaultValue={value === "transparent" ? "" : value}
                placeholder={value === "transparent" ? t("editorTransparent") : "#RRGGBB"}
                key={style.id + key + value} maxLength={7} spellCheck={false}
                onBlur={event => {
                  const hex = event.currentTarget.value.trim().replace(/^#/, "");
                  if (/^(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(hex)) {
                    const next = siteHex("#" + hex);
                    event.currentTarget.value = next;
                    if (next !== value) onColor(next);
                    setError(null);
                  } else if (hex || value !== "transparent") setError(key);
                }}
                onKeyDown={event => {
                  if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
                }}
              />
              {options.automatic && <small>{t("editorColorAutomatic")}</small>}
            </div>
            <span>{t("editorYourColors")}</span>
            <div className="sqe-palette-swatches">
              {choices.map((color) => (
                <button
                  type="button"
                  key={color}
                  aria-label={color}
                  style={{ background: color }}
                  onClick={() => onColor(color)}
                />
              ))}
              {options.transparent && (
                <button
                  type="button"
                  className="sqe-transparent-swatch"
                  aria-label={t("editorTransparent")}
                  onClick={() => onColor("transparent")}
                />
              )}
            </div>
            {options.onReset && !options.automatic && (
              <button
                type="button"
                className="sqe-color-reset"
                onClick={options.onReset}
              >
                {t("editorColorResetAutomatic")}
              </button>
            )}
            {error === key && <p role="alert">{t("editorColorFormatError")}</p>}
          </div>
        </div>
        {surface === "menu" && cardBorder === "none" && <p>{t("editorColorBorderHidden")}</p>}
      </div>
      {surface === "site" && <>
        <details className="sqe-menu-color-details">
          <summary>{t("editorColorStyles")}</summary>
          <p>{t("editorColorStylesHint")}</p>
          <div className="sqe-color-style-grid">
            {colors.styles.map((s, i) => (
              <button
                type="button"
                key={s.id}
                aria-label={`${t("editorColorStyle")} ${i + 1}`}
                aria-pressed={s.id === selectedId}
                style={{ background: s.background, color: s.title }}
                onClick={() => {
                  setSiteStyle(s.id);
                  setError(null);
                }}
              >
                <strong>Aa</strong>
                <i style={{ background: s.solid_button }} />
                {s.id === colors.default && (
                  <small>{t("editorOrderColor_default")}</small>
                )}
              </button>
            ))}
          </div>
          <div className="sqe-style-editing">
            <strong>
              {t("editorColorStyle")} {style.id.slice(-1)}
            </strong>
            {style.id === colors.default ? (
              <span>{t("editorSiteDefaultStyle")}</span>
            ) : (
              <button
                type="button"
                className="sqe-color-reset"
                onClick={() =>
                  save({ color_styles: { ...colors, default: style.id } })
                }
              >
                {t("editorUseStyleByDefault")}
              </button>
            )}
          </div>
        </details>
        <details className="sqe-menu-color-details">
          <summary>{t("editorPaletteGlobal")}</summary>
          <p>{t("editorPaletteGlobalHint")}</p>
          <label className="sqe-main-swatch">
            <input
              aria-label={`${t("editorMainColor")} — palette`}
              type="color"
              value={siteHex(palette.accent, "#111111")}
              onChange={(event) =>
                paletteColor(siteHex(palette.accent, "#111111"), event.target.value)
              }
            />
            <span>
              <strong>{t("editorMainColor")}</strong>
              <input
                type="text"
                aria-label={`${t("editorMainColor")} hex`}
                value={mainInput}
                maxLength={7}
                spellCheck={false}
                onChange={(event) => setMainInput(event.target.value)}
                onBlur={() => {
                  if (/^#[\da-f]{6}$/i.test(mainInput))
                    paletteColor(siteHex(palette.accent, "#111111"), mainInput);
                  else setMainInput(siteHex(palette.accent, "#111111"));
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
            </span>
          </label>
          <h4>{t("editorSecondaryColors")}</h4>
          <div className="sqe-palette-swatches">
            {secondary.map((color, i) => (
              <label key={i}>
                <input
                  aria-label={`${t("editorSecondaryColors")} ${i + 1}`}
                  type="color"
                  value={color}
                  onChange={(event) => paletteColor(color, event.target.value, i)}
                />
                <button
                  type="button"
                  aria-label={`${t("editorDelete")} ${color}`}
                  onClick={() =>
                    save({ secondary_colors: secondary.filter((_, j) => i !== j) })
                  }
                >
                  ×
                </button>
              </label>
            ))}
            {secondary.length < 9 && (
              <button
                type="button"
                aria-label={t("editorAddColor")}
                onClick={() =>
                  save({ secondary_colors: [...secondary, "#808080"] })
                }
              >
                +
              </button>
            )}
          </div>
          <button
            className="sqe-button"
            type="button"
            onClick={() => {
              const { color_styles: _, ...base } = palette;
              save({ color_styles: normalizeSiteColors(base) });
            }}
          >
            {t("editorResetColorStyles")}
          </button>
        </details>
      </>}
    </div>
  );
}
