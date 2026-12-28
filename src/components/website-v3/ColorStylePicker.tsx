"use client";
import { createContext, useContext } from "react";
import { useI18n } from "@/lib/i18n";
import {
  normalizeSiteColors,
  sectionSiteColorId,
} from "@/lib/website-v3/site-colors";

export const SiteColorContext = createContext<Record<string, unknown>>({});
export type SiteColorEditTarget = {
  styleId?: string;
  menuGroup?: "list" | "categories" | "cards" | "price";
  itemDetail?: boolean;
};
/** Opens the global style used by the selected component, without changing its assignment. */
export function openSiteColors(target: SiteColorEditTarget = {}) {
  window.dispatchEvent(new CustomEvent("foody-edit-color-styles", { detail: target }));
}
/** Stable references let each component reuse and inherit the site's six color styles. */
export function ColorStylePicker({
  value = "default",
  onChange,
  custom = false,
  fieldId,
  defaultLabel,
  showEdit = true,
  inheritedStyle,
  itemDetail,
}: {
  inheritedStyle?: string;
  itemDetail?: boolean;
  showEdit?: boolean;
  fieldId?: string;
  defaultLabel?: string;
  value?: string;
  onChange: (id: string) => void;
  custom?: boolean;
}) {
  const config = useContext(SiteColorContext),
    colors = normalizeSiteColors(config.custom_palette);
  const { t } = useI18n();
  const selected = sectionSiteColorId({ color_styles: colors }, value);
  return (
    <div className="sqe-shared-colors" data-field-id={fieldId}>
      <div className="sqe-color-heading">
        <span>{t("editorColorStyle")}</span>
        {showEdit && value !== "custom" && <button type="button" onClick={() => openSiteColors({ styleId: selected === "default" ? inheritedStyle ?? selected : selected, itemDetail })}>
          {t("editorEditColorStyles")}
        </button>}
      </div>
      <div
        className="sqe-color-style-grid"
        role="group"
        aria-label={t("editorColorStyle")}
      >
        <button
          type="button"
          aria-pressed={selected === "default" || selected === "site"}
          onClick={() => onChange("default")}
        >
          {defaultLabel ?? t("editorOrderColor_default")}
        </button>
        {colors.styles.map((style, i) => (
          <button
            type="button"
            key={style.id}
            aria-label={`${t("editorColorStyle")} ${i + 1}`}
            aria-pressed={selected === style.id}
            style={{ background: style.background, color: style.title }}
            onClick={() => onChange(style.id)}
          >
            <strong>Aa</strong>
            <i style={{ background: style.solid_button }} />
          </button>
        ))}
        {custom && (
          <button
            type="button"
            aria-pressed={value === "custom"}
            onClick={() => onChange("custom")}
          >
            {t("editorColor_custom")}
          </button>
        )}
      </div>
    </div>
  );
}
