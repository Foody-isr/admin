"use client";

import React, { useRef, useState } from "react";
import Link from "next/link";
import { SectionImageUploader } from "./SupportingContentEditors";
import { useI18n } from "@/lib/i18n";
import { draftRestaurantLogo, headerFromLegacy } from "@/lib/website-v3/header";
import {
  type DraftConfigPayload,
  type DraftPagePayload,
  type DraftSectionPayload,
} from "@/lib/website-v3/types";
import {
  InspectorField,
  InspectorGroup,
  ToggleField,
  controlClass,
} from "./controls";
import { HeaderInspector } from "./HeaderInspector";
import { headerCopy } from "./header-copy";
import { siteShareCopy } from "./site-share-copy";

export type MainLogoActions = {
  uploading: boolean;
  onUpload: (file: File) => Promise<void>;
  onRemove: () => void;
};

const MAIN_LOGO_IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const MAIN_LOGO_MAX_BYTES = 2 * 1024 * 1024;

/** Edits shared site identity and links to the dedicated Stories settings. */
export function SiteInspector({
  config,
  restaurantId,
  restaurantLogoUrl,
  restaurantCoverUrl,
  orderChoicesAvailable,
  pages,
  sections,
  onChange,
  mainLogo,
}: {
  config: DraftConfigPayload;
  restaurantId: number;
  restaurantLogoUrl?: string;
  restaurantCoverUrl?: string;
  orderChoicesAvailable?: boolean;
  pages: DraftPagePayload[];
  sections: DraftSectionPayload[];
  onChange: (path: readonly (string | number)[], value: unknown) => void;
  mainLogo: MainLogoActions;
}) {
  const { t, locale } = useI18n();
  const c = headerCopy(locale);
  const shareCopy = siteShareCopy[locale];
  const draftLogoUrl = draftRestaurantLogo(config, restaurantLogoUrl);
  const headerLogo = draftLogoUrl ? undefined : headerFromLegacy(config, pages).logo;
  const currentLogoUrl = draftLogoUrl || (headerLogo?.type === "image" ? headerLogo.image : "");
  const [editingHeader, setEditingHeader] = useState(false);
  const shareImageUrl = string(config.share_image_url);
  const shareImageMode =
    string(config.share_image_mode) === "cover" ? "cover" : "logo";
  const fillsShareFrame = shareImageMode === "cover" && Boolean(shareImageUrl.trim());
  const shareImageBg =
    string(config.share_image_bg) === "black" ||
    string(config.share_image_bg) === "brand"
      ? string(config.share_image_bg)
      : "white";

  if (editingHeader) return <><button className="sqe-button sqe-button-secondary m-4" onClick={() => setEditingHeader(false)}>{t("editorSiteBack")}</button><HeaderInspector config={config} pages={pages} sections={sections} restaurantId={restaurantId} restaurantLogoUrl={restaurantLogoUrl} restaurantCoverUrl={restaurantCoverUrl} orderChoicesAvailable={orderChoicesAvailable} onChange={onChange}/></>;
  return (
    <>
      <InspectorGroup title={t("editorSiteIntroduction")}>
        <InspectorField label={t("editorSiteTagline")} hint={t("editorSiteTaglineHint")}>
          <textarea data-field-id="site.tagline" value={string(config.tagline)} onChange={event => onChange(["tagline"], event.target.value)} className={`${controlClass} min-h-20 py-2.5`} />
        </InspectorField>
      </InspectorGroup>
      <InspectorGroup title={c.siteIdentity}>
        <RestaurantLogoUploader
          currentUrl={currentLogoUrl}
          {...mainLogo}
        />
        <SectionImageUploader
          restaurantId={restaurantId}
          currentUrl={string(config.favicon_url)}
          onUploaded={(url) => onChange(["favicon_url"], url)}
          onRemove={() => onChange(["favicon_url"], "")}
          label={t("editorSiteFavicon")}
        />
        <input
          type="url"
          data-field-id="site.favicon_url"
          value={string(config.favicon_url)}
          onChange={(event) => onChange(["favicon_url"], event.target.value)}
          className={controlClass}
          aria-label={t("editorSiteFaviconUrl")}
          placeholder={t("editorSiteFaviconUrl")}
        />
        <SectionImageUploader
          restaurantId={restaurantId}
          currentUrl={shareImageUrl}
          onUploaded={(url) => onChange(["share_image_url"], url)}
          onRemove={() => onChange(["share_image_url"], "")}
          label={shareCopy.image}
        />
        <input
          type="url"
          value={shareImageUrl}
          aria-label={shareCopy.imageUrl}
          onChange={(event) =>
            onChange(["share_image_url"], event.target.value)
          }
          className={controlClass}
          placeholder={shareCopy.imageUrl}
        />
        <p className="text-xs text-fg-secondary">{shareCopy.imageHint}</p>
        <InspectorField
          label={shareCopy.layout}
          hint={fillsShareFrame ? shareCopy.coverHint : shareCopy.logoHint}
        >
          <select
            value={shareImageMode}
            onChange={(event) =>
              onChange(["share_image_mode"], event.target.value)
            }
            className={controlClass}
          >
            <option value="logo">{shareCopy.logo}</option>
            <option value="cover">{shareCopy.cover}</option>
          </select>
        </InspectorField>
        {!fillsShareFrame && (
          <InspectorField
            label={shareCopy.background}
            hint={shareCopy.backgroundHint}
          >
            <select
              value={shareImageBg}
              onChange={(event) =>
                onChange(["share_image_bg"], event.target.value)
              }
              className={controlClass}
            >
              <option value="white">{shareCopy.white}</option>
              <option value="black">{shareCopy.black}</option>
              <option value="brand">{t("brandColor")}</option>
            </select>
          </InspectorField>
        )}
      </InspectorGroup>

      <InspectorGroup title={t("editorHeader")} description={t("editorSiteHeaderHint")}>
        <button className="sqe-button sqe-button-secondary w-full" onClick={() => setEditingHeader(true)}>{t("editorSiteEditHeader")}</button>
      </InspectorGroup>

      <InspectorGroup title={t("editorSiteLinks")}>
        <ToggleField
          fieldId="site.show_orders_link"
          label={t("editorSiteOrders")}
          description={t("editorSiteOrdersHint")}
          checked={boolean(config.show_orders_link, true)}
          onChange={(value) => onChange(["show_orders_link"], value)}
        />
        <Link href={`/${restaurantId}/settings/stories`} className="inline-flex text-sm font-semibold underline underline-offset-4">
          {t("editorManageStories")}
        </Link>
      </InspectorGroup>

    </>
  );
}

function RestaurantLogoUploader({
  currentUrl,
  uploading,
  onUpload,
  onRemove,
}: MainLogoActions & { currentUrl: string }) {
  const { locale } = useI18n();
  const c = headerCopy(locale);
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    if (!MAIN_LOGO_IMAGE_TYPES.includes(file.type) || file.size === 0 || file.size > MAIN_LOGO_MAX_BYTES) {
      setError(c.mainLogoFileError);
      return;
    }
    try {
      await onUpload(file);
    } catch {
      setError(c.uploadError);
    }
  }

  return (
    <div role="group" aria-label={c.mainLogo} aria-busy={uploading}>
      <p className="mb-1.5 text-xs font-semibold text-slate-600">{c.mainLogo}</p>
      <div className="flex items-center gap-3">
        {currentUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={currentUrl}
            alt=""
            className="h-14 w-14 rounded-xl border border-slate-200 object-contain"
          />
        ) : (
          <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-dashed border-slate-300 text-[10px] text-slate-400">
            {c.logo}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {uploading ? c.busy : currentUrl ? c.replace : c.mainLogoAdd}
          </button>
          {currentUrl ? (
            <button
              type="button"
              disabled={uploading}
              onClick={() => {
                setError(null);
                onRemove();
              }}
              className="rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50"
            >
              {c.remove}
            </button>
          ) : null}
        </div>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={MAIN_LOGO_IMAGE_TYPES.join(",")}
        disabled={uploading}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      {error && <p role="alert" className="mt-1.5 text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}

function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}
