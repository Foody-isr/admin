"use client";
import { useEffect, useRef, useState } from "react";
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
  onBorderChange,
}: {
  palette: Record<string, unknown>;
  onChange: (palette: Record<string, unknown>) => void;
  target?: SiteColorEditTarget;
  pages?: DraftPagePayload[];
  sections?: DraftSectionPayload[];
  config?: DraftConfigPayload;
  previewPageKey?: string | null;
  onBorderChange?: (key: string, value: string) => void;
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
  const activeOrder = pages.find(page => page.type === "order" && pageKey(page) === previewPageKey);
  const design = activeOrder?.appearance_overrides.website_order;
  const wolt = design?.color_preset === "wolt";
  const menuStyle = resolveId(String(design?.color_style ?? "default"));
  const itemStyle = /^style-[1-6]$/.test(String(design?.item_color_style))
    ? resolveId(String(design?.item_color_style)) : menuStyle;
  const initialSurface: ColorSurface = target?.itemDetail ? "item" :
    !wolt && (target?.menuGroup || (!target?.styleId && activeOrder)) ? "menu" : "site";
  const [surface, setSurface] = useState<ColorSurface>(initialSurface);
  const [pickedRole, setPickedRole] = useState(target?.menuGroup === "cards" ? "card_background" : "background");
  const [selectedId, setSelectedId] = useState<SiteColorId>(() =>
    target?.styleId ? resolveId(target.styleId) : initialSurface === "menu" ? menuStyle : colors.default,
  );
  const style = colors.styles.find((s) => s.id === selectedId)!;
  const usage = siteColorUsage(config, pages, sections, { color_styles: colors }, style.id);
  const currentUsage = usage.find(value => value.key === previewPageKey);
  const orderPages = pages.filter(page => page.type === "order");
  const menuUsage = usage.find(value => value.parts.includes("menu"));
  const orderPage = orderPages.find(page => pageKey(page) === previewPageKey)
    ?? orderPages.find(page => pageKey(page) === menuUsage?.key)
    ?? orderPages.find(page => page.is_default)
    ?? orderPages[0];
  const categoryShape = resolveOrderCategoryShape(orderPage?.appearance_overrides.website_order);
  const categoryHasFill = categoryShape === "pill" || categoryShape === "rounded";
  const menu = resolveSiteMenuColors(style, categoryHasFill);
  const item = resolveSiteItemColors(style);
  const guide = useRef<HTMLDivElement>(null);
  const [itemOpen, setItemOpen] = useState(Boolean(target?.itemDetail));
  const [editing, setEditing] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(Boolean(target?.menuGroup));
  const [menuGroup, setMenuGroup] = useState<SiteColorEditTarget["menuGroup"]>(
    target?.menuGroup,
  );
  const [error, setError] = useState<string | null>(null);
  const [mainInput, setMainInput] = useState(
    siteHex(palette.accent, "#111111"),
  );
  useEffect(
    () => setMainInput(siteHex(palette.accent, "#111111")),
    [palette.accent],
  );
  const targetId = target?.styleId ? resolveId(target.styleId) : initialSurface === "menu" ? menuStyle : colors.default;
  useEffect(() => {
    if (!target) return;
    setSelectedId(targetId);
    setSurface(initialSurface);
    setPickedRole(target.menuGroup === "cards" ? "card_background" : "background");
    setMenuOpen(Boolean(target.menuGroup));
    setItemOpen(Boolean(target.itemDetail));
    setMenuGroup(target.menuGroup);
    setEditing(null);
    setError(null);
    guide.current?.scrollIntoView({ block: "nearest" });
  }, [target, targetId, initialSurface]);
  const secondary = Array.isArray(palette.secondary_colors)
    ? palette.secondary_colors.map((v) => siteHex(v))
    : [];
  const choices = Array.from(
    new Set([
      siteHex(palette.accent, "#111111"),
      ...secondary,
      style.background, style.title, style.solid_button, style.outline_button,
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
  const field = (
    key: string,
    label: string,
    value: string,
    onColor: (color: string) => void,
    options: {
      automatic?: boolean;
      onReset?: () => void;
      transparent?: boolean;
      quick?: boolean;
    } = {},
  ) => (
    <div key={key} className="sqe-color-role" data-color-role={key}>
      {!options.quick && <span>
        {label}
        {options.automatic && (
          <small className="sqe-color-auto">{t("editorColorAutomatic")}</small>
        )}
      </span>}
      {!options.quick && <button
        type="button"
        aria-label={label}
        aria-expanded={editing === key}
        className={
          value === "transparent" ? "sqe-transparent-swatch" : undefined
        }
        style={{ backgroundColor: value }}
        onClick={() => {
          setEditing(editing === key ? null : key);
          setError(null);
        }}
      />}
      {(options.quick || editing === key) && (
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
      )}
    </div>
  );
  const menuColorLabel = (role: SiteMenuColorRole) => {
    if (role === "active_text" && categoryShape === "underline") return t("editorMenuColor_active_underline");
    if (categoryShape === "rounded") {
      if (role === "pill_background") return t("editorMenuColor_rounded_background");
      if (role === "active_background") return t("editorMenuColor_rounded_active_background");
    }
    return t(`editorMenuColor_${role}`);
  };
  const visibleMenuRole = (role: SiteMenuColorRole) =>
    categoryHasFill || (role !== "pill_background" && role !== "active_background");
  const roles = surface === "site"
    ? baseRoles.map(([key, label]) => ({ key, label: t(label), value: style[key], set: (c: string) => setBase(key, c), options: {} }))
    : surface === "menu" ? menuGroups.flatMap(group => group.roles.filter(visibleMenuRole))
      .map(key => ({ key, label: menuColorLabel(key), value: menu[key], set: (c: string) => setMenu(key, c),
        options: { automatic: style.menu?.[key] === undefined, onReset: () => setMenu(key), transparent: menuColorAllowsTransparency(key) } }))
    : itemGroups.flatMap(group => [...group.roles])
      .map(key => ({ key, label: t(`editorItemColor_${key}`), value: item[key], set: (c: string) => setItem(key, c),
        options: { automatic: style.item_detail?.[key] === undefined, onReset: () => setItem(key) } }));
  const picked = roles.find(r => r.key === pickedRole) ?? roles[0];
  const pick = (key: string) => { setPickedRole(key); setEditing(null); setError(null); };
  const cardBorder = String(design?.card_border ?? "none");
  const partLabels: Record<ColorUsagePart, string> = {
    header: t("editorHeaderAndNavigation"), info: t("editorRestaurantInformationBar"),
    item: t("editorItemView"), menu: t("editorItemList"), sections: t("editorColorUsageSections"),
    cart: t("editorJourneyCart"), checkout: t("editorJourneyCheckout"), confirmation: t("editorJourneyConfirmation"),
    fulfillment: t("editorOrderFulfillment"),
  };
  return (
    <div className="sqe-panel-body sqe-site-colors">
      <h3>{t("editorColors")}</h3>
      <div className="sqe-color-guide" ref={guide}>
        <div className="sqe-color-views">
          {(["site", "menu", "item"] as const).map(view => (
            <button type="button" key={view} aria-pressed={surface === view}
              disabled={view === "menu" && wolt}
              onClick={() => {
                setSurface(view);
                pick("background");
                if (activeOrder) setSelectedId(view === "site" ? colors.default : view === "menu" ? menuStyle : itemStyle);
              }}>{t(`editorColorView_${view}`)}</button>
          ))}
        </div>
        {wolt && <p>{t("editorOrderWoltColorsHint")}</p>}
        <strong>{t("editorColorStyle")} {style.id.slice(-1)}</strong>
        <p>{t("editorColorPickHint")}</p>
        <ColorStylePreview surface={surface} style={style} menu={menu} item={item}
          shape={categoryShape} border={cardBorder} selected={picked.key} onSelect={pick} />
        <label>{t("editorColorElement")}
          <select value={picked.key} onChange={event => pick(event.target.value)}>
            {roles.map(r => <option value={r.key} key={r.key}>{r.label}</option>)}
          </select>
        </label>
        {surface === "menu" && activeOrder && menuStyle === selectedId && onBorderChange && (
          <label>{t("editorBorder")}
            <select value={cardBorder} onChange={event => onBorderChange(pageKey(activeOrder), event.target.value)}>
              <option value="none">{t("editorNone")}</option>
              <option value="line">{t("editorOrderBorderLine")}</option>
              <option value="separator">{t("editorOrderBorderSeparator")}</option>
            </select>
            {picked.key === "card_border" && cardBorder === "none" && <small>{t("editorColorBorderHidden")}</small>}
          </label>
        )}
        {field("quick." + surface + "." + picked.key, t("editorColorElement") + " · " + picked.label,
          picked.value, picked.set, { ...picked.options, quick: true })}
        <p>{t("editorColorStylesHint")}</p>
      </div>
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
      <h4>{t("editorColorStyles")}</h4>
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
              setSelectedId(s.id);
              setEditing(null);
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
      <p aria-live="polite">
        {currentUsage
          ? `${t("editorColorStyleUsedBy")} ${currentUsage.parts.map(part => partLabels[part]).join(", ")}`
          : t("editorColorStyleUnusedHere")}
        {!currentUsage && usage.length > 0 && <><br />{t("editorColorStyleUsedOn")} {usage.map(value => value.title).join(", ")}</>}
      </p>
      {baseRoles.map(([role, label]) =>
        field(role, t(label), style[role], (color) => setBase(role, color)),
      )}
      <details
        className="sqe-menu-color-details"
        open={menuOpen}
        onToggle={(event) => setMenuOpen(event.currentTarget.open)}
      >
        <summary>{t("editorCustomizeMenuColors")}</summary>
        <p>{t("editorMenuColorsAutomaticHint")}</p>
        {menuGroups.map((group) => (
          <details
            key={group.id}
            data-menu-color-group={group.id}
            open={menuGroup === group.id}
          >
            <summary
              onClick={(event) => {
                event.preventDefault();
                setMenuGroup(menuGroup === group.id ? undefined : group.id);
                setEditing(null);
              }}
            >
              {t(group.label)}
            </summary>
            {group.roles
              .filter(visibleMenuRole)
              .map(role => field(
                `menu.${role}`,
                menuColorLabel(role),
                menu[role],
                (color) => setMenu(role, color),
                {
                  automatic: style.menu?.[role] === undefined,
                  onReset: () => setMenu(role),
                  transparent: menuColorAllowsTransparency(role),
                },
              ))}
          </details>
        ))}
      </details>
      <details className="sqe-menu-color-details" open={itemOpen}
        onToggle={event => setItemOpen(event.currentTarget.open)}>
        <summary>{t("editorItemView")}</summary>
        <p>{t("editorItemColorsAutomaticHint")}</p>
        {itemGroups.map((group, index) => <details key={group.label} open={index === 0 && Boolean(target?.itemDetail)}>
          <summary>{t(group.label)}</summary>
          {group.roles.map(role => field(`item_detail.${role}`, t(`editorItemColor_${role}`), item[role], color => setItem(role, color), {
            automatic: style.item_detail?.[role] === undefined,
            onReset: () => setItem(role),
          }))}
        </details>)}
      </details>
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
    </div>
  );
}
