"use client";
import type { CSSProperties } from "react";
import { useI18n } from "@/lib/i18n";
import { siteContrastInk, type SiteColorStyle, type SiteItemColors, type SiteMenuColors } from "@/lib/website-v3/site-colors";

export type ColorSurface = "site" | "menu" | "item";

/** A small interactive sample of the selected style, with the same resolved colors as the storefront. */
export function ColorStylePreview({
  surface, style, menu, item, shape, border, selected, onSelect, available, showPrice,
}: {
  surface: ColorSurface;
  style: SiteColorStyle;
  menu: SiteMenuColors;
  item: SiteItemColors;
  shape: string;
  available: string[];
  showPrice: boolean;
  border: string;
  selected: string;
  onSelect: (role: string) => void;
}) {
  const { t } = useI18n();
  const part = (key: string, text: string, css: CSSProperties = {}) => available.includes(key) && (
    <button type="button" data-sample={key} aria-pressed={selected === key}
      onClick={() => onSelect(key)} style={css}>{text}</button>
  );
  const background = surface === "menu" ? menu.background : surface === "item" ? item.background : style.background;
  const fill = shape === "pill" || shape === "rounded";
  return (
    <div className="sqe-color-sample" style={{ background, color: siteContrastInk(background) }}>
      {part("background", t("editorBackground"))}
      {surface === "site" && <>
        {part("title", t("editorColorTitle"), { color: style.title })}
        {part("paragraph", t("editorColorParagraph"), { color: style.paragraph })}
        <div className="sqe-sample-row">
          {part("solid_button", t("editorSolidButton"), { background: style.solid_button, color: siteContrastInk(style.solid_button) })}
          {part("outline_button", t("editorOutlineButton"), { border: "1px solid", color: style.outline_button })}
        </div>
      </>}
      {surface === "menu" && <>
        {available.includes("menu_text") && <div className="sqe-sample-row" style={{ background: menu.bar_background }}>
          {part("menu_text", t("editorMenuColor_menu_text"), { color: menu.menu_text })}
        </div>}
        {available.includes("category_text") && <div className="sqe-sample-row" style={{ background: menu.bar_background }}>
          {part("active_text", t("editorSampleSalads"), { color: menu.active_text,
            background: fill ? menu.active_background : undefined, textDecoration: shape === "underline" ? "underline" : undefined })}
          {part("category_text", available.includes("active_text") ? t("editorSampleDrinks") : t("editorOrderSearch"), { color: menu.category_text, background: fill && available.includes("active_text") ? menu.pill_background : undefined })}
        </div>}
        {part("heading", t("editorSampleSalads"), { color: menu.heading })}
        <div className="sqe-sample-card" style={{
          background: available.includes("card_background") ? menu.card_background : "transparent",
          border: border === "line" ? "1px solid " + menu.card_border : undefined,
          borderBlockEnd: border === "separator" ? "1px solid " + menu.card_border : undefined,
        }}>
          {part("card_title", t("editorSampleItem"), { color: menu.card_title })}
          {part("card_price", showPrice ? "35.00" : "250 g", { color: menu.card_price })}
          {part("card_description", t("editorSampleDescription"), { color: menu.card_description })}
        </div>
        {(available.includes("card_background") || available.includes("card_border")) && <div className="sqe-sample-row">
          {part("card_background", t("editorMenuColor_card_background"))}
          {part("card_border", t("editorBorder"), { boxShadow: "inset 0 -3px " + menu.card_border })}
        </div>}
      </>}
      {surface === "item" && <>
        <div className="sqe-sample-card">
          {part("title", t("editorSampleItem"), { color: item.title })}
          {part("price", "35.00", { color: item.price })}
          {part("description", t("editorSampleDescription"), { color: item.description })}
        </div>
        <div className="sqe-sample-row" style={{ background: item.options_background }}>
          {part("options_text", t("editorSampleSmall"), { color: item.options_text })}
          {part("selection_text", t("editorSampleLarge"), { color: item.selection_text, background: item.selection_background, border: "1px solid " + item.selection_accent })}
        </div>
        <div className="sqe-sample-row" style={{ background: item.footer_background }}>
          {part("button_background", t("editorSampleAdd"), { color: item.button_text, background: item.button_background })}
        </div>
      </>}
    </div>
  );
}
