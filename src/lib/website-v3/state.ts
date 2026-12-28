import type {
  DraftPagePayload,
  DraftResponse,
  DraftSectionPayload,
  DraftStatePayload,
  FieldError,
  StatePath,
  WebsitePageType,
} from "./types";
import { orderEntryFields } from "./fulfillment";
import { pageKey, sectionKey } from "./types";
import { isReservedPublicWebsiteSlug } from "./public-route-segments";
import { normalizeCampaignSection } from "./campaign";

export type NavbarStyle = "solid" | "transparent" | "overlay";

export function isTechnicalSitePage(page: DraftPagePayload): boolean {
  return page.slug === "_site" || page.title.trim().toLowerCase() === "_site";
}

/** Maps legacy navbar values to the styles supported by the V3 editor. */
export function normalizeNavbarStyle(value: unknown): NavbarStyle {
  return value === "transparent" || value === "overlay" ? value : "solid";
}

/** Normalizes an API response into the strict V3 editor contract. */
export function normalizeDraftResponse(response: {
  state: unknown;
  revision?: string;
  draft_dirty: boolean;
  draft_saved_at?: string | null;
  published_at?: string | null;
}): DraftResponse {
  const source = response;
  return {
    revision: source.revision,
    draft_dirty: Boolean(source.draft_dirty),
    draft_saved_at: source.draft_saved_at,
    published_at: source.published_at,
    state: normalizeDraftState(source.state),
  };
}

/** Normalizes legacy and partial API payloads into strict V3 state. */
export function normalizeDraftState(state: unknown): DraftStatePayload {
  const source = isRecord(state) ? state : {};
  const pages = Array.isArray(source.pages)
    ? normalizeHomepagePages(source.pages.map(normalizePage))
    : [];
  return {
    config: normalizeDraftConfig(source.config),
    pages,
    sections: Array.isArray(source.sections)
      ? source.sections.map(normalizeSection)
      : [],
    deleted_section_ids: uniquePositiveIds(source.deleted_section_ids),
    deleted_page_ids: uniquePositiveIds(source.deleted_page_ids),
  };
}

/** Repairs legacy V2 page artifacts before the V3 editor autosaves them. */
export function reconcileLegacyWebsiteDraft(
  state: DraftStatePayload,
  references: { menuIds: number[]; serviceIds: number[] },
  publishedPages: unknown[] = [],
): { state: DraftStatePayload; changed: boolean } {
  const normalizedPublishedPages = normalizeDraftState({
    pages: publishedPages,
  }).pages;
  let sourcePages =
    state.pages.length > 0
      ? state.pages
      : normalizedPublishedPages.length > 0
        ? normalizedPublishedPages
        : legacyPagesFromSections(state.sections);
  if (!sourcePages.some((page) => !isTechnicalSitePage(page))) {
    const publishedFallback = normalizedPublishedPages.filter(
      (page) => !isTechnicalSitePage(page),
    );
    sourcePages = [
      ...sourcePages.filter(isTechnicalSitePage),
      ...(publishedFallback.length > 0
        ? publishedFallback
        : legacyPagesFromSections(state.sections)),
    ];
  }
  const technicalPages = sourcePages.filter(isTechnicalSitePage);
  const legacyOrderPage =
    state.config.landing_enabled === false &&
    !sourcePages.some((page) => page.type === "order")
      ? sourcePages
          .filter(
            (page) =>
              !isTechnicalSitePage(page) &&
              (normalizeSlug(page.slug) === "menu" ||
                normalizeSlug(page.slug) === "order"),
          )
          .sort(compareLegacyOrderPages)[0]
      : undefined;
  const technicalPageIDs = new Set(
    technicalPages.flatMap((page) => (page.id === undefined ? [] : [page.id])),
  );
  const technicalPageTmpIDs = new Set(
    technicalPages.flatMap((page) => (page.tmp_id ? [page.tmp_id] : [])),
  );
  const technicalPageSlugs = new Set(
    technicalPages.map((page) => normalizeSlug(page.slug)).filter(Boolean),
  );
  const keptPages = sourcePages
    .filter((page) => !isTechnicalSitePage(page))
    .map((page) =>
      page === legacyOrderPage
        ? {
            ...page,
            type: "order" as const,
            is_default: true,
            settings: { menu_ids: uniquePositiveIds(references.menuIds) },
          }
        : page,
    );
  const reservedReplacements = new Map<number | string, string>();
  const usedSlugs = new Set(
    keptPages
      .map((page) => normalizeSlug(page.slug))
      .filter((slug) => !isReservedPublicWebsiteSlug(slug)),
  );

  const pages = keptPages.map((page) => {
    let slug = normalizeSlug(page.slug);
    const originalSlug = slug;
    if (isReservedPublicWebsiteSlug(slug)) {
      const titleSlug = normalizeSlug(page.title) || "page";
      const base =
        page.type === "order"
          ? "commander"
          : page.type === "catering"
            ? "traiteur"
            : isReservedPublicWebsiteSlug(titleSlug)
              ? `${titleSlug}-page`
              : titleSlug;
      slug = nextAvailableSlug(base, usedSlugs);
      reservedReplacements.set(page.id ?? page.tmp_id ?? page.slug, slug);
      reservedReplacements.set(originalSlug, slug);
    }
    usedSlugs.add(slug);

    if (page.type === "order") {
      return {
        ...page,
        slug,
        settings: {
          menu_ids:
            page.settings.menu_ids.length > 0
              ? page.settings.menu_ids
              : uniquePositiveIds(references.menuIds),
        },
      };
    }
    if (page.type === "catering") {
      return {
        ...page,
        slug,
        // Visibility is owned by Catering > Prestations. Clear the legacy
        // Website Builder allow-list so the two modules cannot disagree.
        settings: { service_ids: [] },
      };
    }
    return { ...page, slug };
  }) as DraftPagePayload[];

  for (const type of ["order", "catering"] as const) {
    const candidates = pages
      .filter((page) => page.type === type)
      .sort((left, right) => left.sort_order - right.sort_order);
    if (candidates.length > 0 && !candidates.some((page) => page.is_default)) {
      const defaultKey = pageKey(candidates[0]);
      for (const page of pages) {
        if (pageKey(page) === defaultKey) page.is_default = true;
      }
    }
  }

  const pageSlugByID = new Map(
    pages.flatMap((page) =>
      page.id === undefined ? [] : [[page.id, page.slug] as const],
    ),
  );
  const pageSlugByTmpID = new Map(
    pages.flatMap((page) =>
      page.tmp_id ? [[page.tmp_id, page.slug] as const] : [],
    ),
  );
  const sections = state.sections.map((section) => {
    if (
      section.page === "_site" ||
      (section.page_id !== undefined &&
        technicalPageIDs.has(section.page_id)) ||
      (section.page_tmp_id !== undefined &&
        technicalPageTmpIDs.has(section.page_tmp_id)) ||
      technicalPageSlugs.has(normalizeSlug(section.page))
    ) {
      return {
        ...section,
        page: "_site",
        page_id: undefined,
        page_tmp_id: undefined,
      };
    }
    const replacementSlug = reservedReplacements.get(section.page);
    const page =
      (section.page_id !== undefined
        ? pages.find((candidate) => candidate.id === section.page_id)
        : undefined) ??
      (section.page_tmp_id
        ? pages.find((candidate) => candidate.tmp_id === section.page_tmp_id)
        : undefined) ??
      pages.find(
        (candidate) =>
          candidate.slug === section.page ||
          (replacementSlug !== undefined && candidate.slug === replacementSlug),
      );
    const replacement =
      page?.slug ??
      (section.page_id !== undefined
        ? pageSlugByID.get(section.page_id)
        : undefined) ??
      (section.page_tmp_id
        ? pageSlugByTmpID.get(section.page_tmp_id)
        : undefined) ??
      reservedReplacements.get(section.page);
    if (!replacement) return section;
    return {
      ...section,
      page: replacement,
      page_id: page?.id,
      page_tmp_id: page?.id === undefined ? page?.tmp_id : undefined,
    };
  });
  const nextState: DraftStatePayload = {
    ...state,
    pages: normalizeHomepagePages(
      pages
        .sort((left, right) => left.sort_order - right.sort_order)
        .map((page, index) => ({ ...page, sort_order: index })),
    ),
    sections,
    deleted_page_ids: uniquePositiveIds([
      ...state.deleted_page_ids,
      ...technicalPages.flatMap((page) =>
        page.id === undefined ? [] : [page.id],
      ),
    ]),
  };
  return {
    state: nextState,
    changed: JSON.stringify(nextState) !== JSON.stringify(state),
  };
}

/** Clones only the arrays and objects along a state path. */
export function updateDraftAtPath(
  state: DraftStatePayload,
  path: StatePath,
  value: unknown,
): DraftStatePayload {
  if (path.length === 0) {
    if (!isRecord(value)) throw new Error("Draft root must be an object");
    return value as DraftStatePayload;
  }
  return cloneWithValue(state, path, 0, value) as DraftStatePayload;
}

/** Converts a page while clearing settings that are illegal for its new type. */
export function convertPageType(
  page: DraftPagePayload,
  nextType: WebsitePageType,
): DraftPagePayload {
  const appearance = { ...page.appearance_overrides };
  if (nextType === "order" && page.type !== "order" && !appearance.website_order) {
    appearance.website_order = orderEntryFields("menu");
  }
  if (nextType !== "order") {
    delete appearance.order_header;
    if (isRecord(appearance.website_order) && "fulfillment_scroll" in appearance.website_order) {
      const websiteOrder = { ...appearance.website_order };
      delete websiteOrder.fulfillment_scroll;
      appearance.website_order = websiteOrder;
    }
  }
  const base = {
    ...page,
    type: nextType,
    appearance_overrides: appearance,
    is_default:
      nextType === "order" || nextType === "catering"
        ? page.type === nextType && page.is_default
        : false,
  };
  switch (nextType) {
    case "landing":
      return { ...base, type: "landing", settings: {} };
    case "content":
      return { ...base, type: "content", settings: {} };
    case "order":
      return {
        ...base,
        type: "order",
        settings: {
          menu_ids: page.type === "order" ? [...page.settings.menu_ids] : [],
        },
      };
    case "catering":
      return {
        ...base,
        type: "catering",
        settings: {
          service_ids:
            page.type === "catering" ? [...page.settings.service_ids] : [],
        },
      };
  }
}

/** Deletes a page and all sections canonically attached to it. */
export function removePage(
  state: DraftStatePayload,
  targetKey: string,
): DraftStatePayload {
  const page = state.pages.find(
    (candidate) => pageKey(candidate) === targetKey,
  );
  if (!page) return state;

  const removedSections = state.sections.filter((section) =>
    sectionBelongsToPage(section, page),
  );
  return {
    ...state,
    pages: reindexPages(
      state.pages.filter((candidate) => pageKey(candidate) !== targetKey),
    ),
    sections: state.sections.filter(
      (section) => !removedSections.includes(section),
    ),
    deleted_page_ids:
      page.id === undefined
        ? state.deleted_page_ids
        : uniquePositiveIds([...state.deleted_page_ids, page.id]),
    deleted_section_ids: uniquePositiveIds([
      ...state.deleted_section_ids,
      ...removedSections.flatMap((section) =>
        section.id === undefined ? [] : [section.id],
      ),
    ]),
  };
}

/** Duplicates a page and its sections using draft-only stable identities. */
export function duplicatePage(
  state: DraftStatePayload,
  targetKey: string,
  createId: () => string,
): { state: DraftStatePayload; page: DraftPagePayload } | null {
  const page = state.pages.find(
    (candidate) => pageKey(candidate) === targetKey,
  );
  if (!page || page.type === "landing") return null;
  const tmpId = `page-${createId()}`;
  const clone = normalizePage({
    ...page,
    id: undefined,
    tmp_id: tmpId,
    title: `${page.title} — copie`,
    slug: uniqueSlug(`${page.slug}-copie`, state.pages),
    sort_order: state.pages.length,
    is_homepage: false,
    is_default: false,
  });
  const clonedSections = state.sections
    .filter((section) => sectionBelongsToPage(section, page))
    .map((section, index) => ({
      ...section,
      id: undefined,
      tmp_id: `section-${createId()}`,
      page: clone.slug,
      page_id: undefined,
      page_tmp_id: tmpId,
      sort_order: index,
      content: { ...section.content },
      settings: { ...section.settings },
    }));
  return {
    page: clone,
    state: {
      ...state,
      pages: [...state.pages, clone],
      sections: [...state.sections, ...clonedSections],
    },
  };
}

/** Reorders pages and recomputes contiguous sort orders. */
export function movePage(
  state: DraftStatePayload,
  targetKey: string,
  direction: -1 | 1,
): DraftStatePayload {
  const pages = [...state.pages].sort((a, b) => a.sort_order - b.sort_order);
  const currentIndex = pages.findIndex((page) => pageKey(page) === targetKey);
  const nextIndex = currentIndex + direction;
  if (currentIndex < 0 || nextIndex < 0 || nextIndex >= pages.length) {
    return state;
  }
  [pages[currentIndex], pages[nextIndex]] = [
    pages[nextIndex],
    pages[currentIndex],
  ];
  return { ...state, pages: reindexPages(pages) };
}

/** Makes one commerce page primary and clears its same-type siblings. */
export function makeDefaultPage(
  state: DraftStatePayload,
  targetKey: string,
): DraftStatePayload {
  const target = state.pages.find((page) => pageKey(page) === targetKey);
  if (!target || (target.type !== "order" && target.type !== "catering")) {
    return state;
  }
  return {
    ...state,
    pages: state.pages.map((page) => ({
      ...page,
      is_default:
        page.type === target.type
          ? pageKey(page) === targetKey
          : page.is_default,
    })) as DraftPagePayload[],
  };
}

/** Makes one page the site homepage without changing commerce defaults. */
export function makeHomepagePage(
  state: DraftStatePayload,
  targetKey: string,
): DraftStatePayload {
  if (!state.pages.some((page) => pageKey(page) === targetKey)) return state;
  return {
    ...state,
    pages: state.pages.map((page) => ({
      ...page,
      is_homepage: pageKey(page) === targetKey,
    })) as DraftPagePayload[],
  };
}

/** Returns whether a page exposes its specific slug as an editable public address. */
export function pageAddressIsEditable(
  page: Pick<DraftPagePayload, "type" | "is_default">,
): boolean {
  if (page.type === "landing") return false;
  return !(
    page.is_default &&
    (page.type === "order" || page.type === "catering")
  );
}

/** Returns the slug that a title edit may derive without changing hidden addresses. */
export function nextSlugForPageTitle({
  currentSlug,
  slugEdited,
  addressIsEditable,
  title,
}: {
  currentSlug: string;
  slugEdited: boolean;
  addressIsEditable: boolean;
  title: string;
}): string {
  return slugEdited || !addressIsEditable ? currentSlug : normalizeSlug(title);
}

/** Applies one builder page edit together with its slug and legacy-section rules. */
export function updateWebsitePageAtPath(
  state: DraftStatePayload,
  targetKey: string,
  path: StatePath,
  value: unknown,
  options: { slugManuallyEdited?: boolean } = {},
): DraftStatePayload {
  const index = state.pages.findIndex((page) => pageKey(page) === targetKey);
  if (index < 0) return state;

  const page = state.pages[index];
  let next = updateDraftAtPath(state, ["pages", index, ...path], value);
  if (path.length === 1 && path[0] === "title") {
    const nextSlug = nextSlugForPageTitle({
      currentSlug: page.slug,
      slugEdited: options.slugManuallyEdited === true,
      addressIsEditable: pageAddressIsEditable(page),
      title: String(value),
    });
    if (nextSlug !== page.slug) {
      next = updateDraftAtPath(next, ["pages", index, "slug"], nextSlug);
    }
  }
  if (path.length === 1 && path[0] === "slug") {
    const nextSlug = String(value);
    next = {
      ...next,
      sections: next.sections.map((section) =>
        section.page === page.slug &&
        section.page_id === undefined &&
        section.page_tmp_id === undefined
          ? { ...section, page: nextSlug }
          : section,
      ),
    };
  }
  return next;
}

/** Returns publish-blocking field errors keyed to the field registry. */
export function validateDraftForPublish(
  state: DraftStatePayload,
  references?: {
    menuIds: ReadonlySet<number>;
    serviceIds: ReadonlySet<number>;
  },
): FieldError[] {
  const errors: FieldError[] = [];
  const slugs = new Map<string, string>();
  const landingPages = state.pages.filter((page) => page.type === "landing");

  if (landingPages.length !== 1) {
    errors.push({
      fieldId: "page.type",
      message: "Le site doit contenir exactement une page d’accueil.",
      pageKey: landingPages[0] ? pageKey(landingPages[0]) : undefined,
      sectionPanel: "settings",
    });
  }

  state.pages.forEach((page) => {
    const key = pageKey(page);
    const slug = normalizeSlug(page.slug);
    if (!page.title.trim()) {
      errors.push({
        fieldId: "page.title",
        message: "Le nom de la page est requis.",
        pageKey: key,
        sectionPanel: "content",
      });
    }
    if (!slug) {
      errors.push({
        fieldId: "page.slug",
        message: "L’adresse de la page est requise.",
        pageKey: key,
        sectionPanel: "settings",
      });
    } else if (isReservedPublicWebsiteSlug(slug)) {
      errors.push({
        fieldId: "page.slug",
        message: "Cette adresse est réservée par Foody.",
        pageKey: key,
        sectionPanel: "settings",
      });
    } else if (slugs.has(slug)) {
      errors.push({
        fieldId: "page.slug",
        message: "Cette adresse est déjà utilisée par une autre page.",
        pageKey: key,
        sectionPanel: "settings",
      });
    } else {
      slugs.set(slug, key);
    }

    if (page.type === "order" && page.settings.menu_ids.length === 0) {
      errors.push({
        fieldId: "page.settings.menu_ids",
        message: "Sélectionnez au moins une carte.",
        pageKey: key,
        sectionPanel: "settings",
      });
    } else if (page.type === "order" && references) {
      const broken = page.settings.menu_ids.filter(
        (id) => !references.menuIds.has(id),
      );
      if (broken.length > 0) {
        errors.push({
          fieldId: "page.settings.menu_ids",
          message: `Retirez ou remplacez les cartes indisponibles : ${broken.join(", ")}.`,
          pageKey: key,
          sectionPanel: "settings",
        });
      }
    }
    if (
      (page.type === "landing" || page.type === "content") &&
      page.is_default
    ) {
      errors.push({
        fieldId: "page.is_default",
        message:
          "Seules les pages commande et traiteur peuvent être principales.",
        pageKey: key,
        sectionPanel: "settings",
      });
    }
  });

  (["order", "catering"] as const).forEach((type) => {
    const candidates = state.pages.filter((page) => page.type === type);
    const defaults = candidates.filter((page) => page.is_default);
    if (candidates.length > 0 && defaults.length !== 1) {
      errors.push({
        fieldId: "page.is_default",
        message: `Choisissez une page ${type === "order" ? "commande" : "traiteur"} principale.`,
        pageKey: pageKey(defaults[0] ?? candidates[0]),
        sectionPanel: "settings",
      });
    }
  });

  state.sections.forEach((section) => {
    if (
      section.is_visible &&
      ["forms", "newsletter"].includes(section.section_type)
    ) {
      const fields = Array.isArray(section.content.fields)
        ? section.content.fields
        : [];
      const ids = new Set(fields.map((field) => field.id));
      if (
        !fields.length ||
        fields.length > 30 ||
        ids.size !== fields.length ||
        fields.some(
          (field) =>
            !field.id ||
            !String(field.label || "").trim() ||
            !["text", "email", "tel", "textarea", "date", "number"].includes(
              field.type,
            ),
        )
      ) {
        errors.push({
          fieldId: "section.content.fields",
          message: "Ajoutez des champs nommés valides à ce formulaire.",
          sectionKey: sectionKey(section),
          sectionPanel: "content",
        });
      }
    }
    const valid = state.pages.some((page) =>
      sectionBelongsToPage(section, page),
    );
    if (!valid) {
      errors.push({
        fieldId: "section.page_id",
        message: "Cette section n’est reliée à aucune page.",
        sectionKey: sectionKey(section),
        sectionPanel: "settings",
      });
    }
  });

  return errors;
}

/** Maps server validation errors back to deterministic field identifiers. */
export function mapWebsiteDraftError(error: unknown, pages: DraftPagePayload[] = [], slugConflictMessage?: string): FieldError | null {
  const message =
    error &&
    typeof error === "object" &&
    "details" in error &&
    typeof error.details === "string" &&
    error.details.trim()
      ? error.details
      : error instanceof Error
        ? error.message
        : String(error);
  const normalized = message.toLowerCase();
  const omittedSlug = /slug "([^"]+)" belongs to omitted page/.exec(message)?.[1];
  if (omittedSlug) {
    const page = pages.find((candidate) => candidate.slug === omittedSlug);
    return {
      fieldId: "page.slug",
      message: slugConflictMessage ?? message,
      pageKey: page ? pageKey(page) : undefined,
      sectionPanel: "settings",
    };
  }
  if (normalized.includes("reserved slug")) {
    return { fieldId: "page.slug", message, sectionPanel: "settings" };
  }
  if (normalized.includes("at least one menu")) {
    return {
      fieldId: "page.settings.menu_ids",
      message,
      sectionPanel: "settings",
    };
  }
  if (
    normalized.includes("default") &&
    (normalized.includes("unique") ||
      normalized.includes("at most one") ||
      normalized.includes("is allowed"))
  ) {
    return { fieldId: "page.is_default", message, sectionPanel: "settings" };
  }
  if (normalized.includes("section") && normalized.includes("page")) {
    return { fieldId: "section.page_id", message, sectionPanel: "settings" };
  }
  return null;
}

/** Produces a URL-safe lowercase slug without deciding uniqueness. */
export function normalizeSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeDraftConfig(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  const config = { ...value };
  delete config.stories_enabled;
  return config;
}

/** Checks whether a page can be deleted without losing required page identities. */
export function canDeletePage(
  state: DraftStatePayload,
  targetKey: string,
): boolean {
  const target = state.pages.find((page) => pageKey(page) === targetKey);
  if (!target || target.type === "landing") return false;
  if (target.is_homepage) return false;
  if (!target.is_default) return true;
  return state.pages.some(
    (page) => pageKey(page) !== targetKey && page.type === target.type,
  );
}

function normalizePage(value: unknown): DraftPagePayload {
  const page = isRecord(value) ? value : {};
  const legacySettings = isRecord(page.settings) ? page.settings : {};
  const legacyCommerce =
    legacySettings.commerce === "classic" || legacySettings.commerce === "order"
      ? "order"
      : legacySettings.commerce === "catering"
        ? "catering"
        : null;
  const type: WebsitePageType =
    page.type === "landing" || page.type === "order" || page.type === "catering"
      ? page.type
      : (legacyCommerce ?? "content");
  const base = {
    id: positiveInteger(page.id),
    tmp_id: typeof page.tmp_id === "string" ? page.tmp_id : undefined,
    type,
    slug: typeof page.slug === "string" ? page.slug : "",
    title: typeof page.title === "string" ? page.title : "",
    sort_order: Number.isInteger(page.sort_order) ? Number(page.sort_order) : 0,
    nav_visible:
      typeof page.nav_visible === "boolean" ? page.nav_visible : true,
    is_homepage:
      typeof page.is_homepage === "boolean" ? page.is_homepage : false,
    is_default: typeof page.is_default === "boolean" ? page.is_default : false,
    seo: isRecord(page.seo) ? { ...page.seo } : {},
    appearance_overrides: isRecord(page.appearance_overrides)
      ? { ...page.appearance_overrides }
      : {},
  };
  if (type === "order") {
    const raw = isRecord(page.settings) ? page.settings.menu_ids : [];
    return {
      ...base,
      type,
      settings: { menu_ids: uniquePositiveIds(raw) },
    };
  }
  if (type === "catering") {
    const raw = isRecord(page.settings) ? page.settings.service_ids : [];
    return {
      ...base,
      type,
      settings: { service_ids: uniquePositiveIds(raw) },
    };
  }
  if (type === "landing") {
    return { ...base, type: "landing", settings: {} };
  }
  return { ...base, type: "content", settings: {} };
}

function normalizeHomepagePages(pages: DraftPagePayload[]): DraftPagePayload[] {
  if (pages.length === 0) return pages;
  const selected = pages.flatMap((page, index) =>
    page.is_homepage ? [index] : [],
  );
  if (selected.length === 1) return pages;

  const winnerIndex = pages
    .map((page, index) => ({ page, index }))
    .sort(
      (left, right) =>
        compareHomepageCandidates(left.page, right.page) ||
        left.index - right.index,
    )[0].index;
  return pages.map((page, index) => ({
    ...page,
    is_homepage: index === winnerIndex,
  })) as DraftPagePayload[];
}

function compareHomepageCandidates(
  left: DraftPagePayload,
  right: DraftPagePayload,
): number {
  const priority = (page: DraftPagePayload) => {
    if (page.type === "landing") return 0;
    if (page.type === "order" && page.is_default) return 1;
    if (page.type === "catering" && page.is_default) return 2;
    return 3;
  };
  return (
    priority(left) - priority(right) ||
    left.sort_order - right.sort_order ||
    (left.id ?? Number.MAX_SAFE_INTEGER) -
      (right.id ?? Number.MAX_SAFE_INTEGER) ||
    (left.tmp_id ?? "").localeCompare(right.tmp_id ?? "") ||
    left.slug.localeCompare(right.slug) ||
    left.title.localeCompare(right.title)
  );
}

function normalizeSection(value: unknown): DraftSectionPayload {
  const section = isRecord(value) ? value : {};
  return normalizeCampaignSection({
    id: positiveInteger(section.id),
    tmp_id: typeof section.tmp_id === "string" ? section.tmp_id : undefined,
    section_type:
      typeof section.section_type === "string" ? section.section_type : "text",
    page: typeof section.page === "string" ? section.page : "",
    page_id: positiveInteger(section.page_id),
    page_tmp_id:
      typeof section.page_tmp_id === "string" ? section.page_tmp_id : undefined,
    sort_order: Number.isInteger(section.sort_order)
      ? Number(section.sort_order)
      : 0,
    is_visible:
      isRecord(section.settings) && section.settings.theme_retired === true
        ? false
        : typeof section.is_visible === "boolean" ? section.is_visible : true,
    layout: typeof section.layout === "string" ? section.layout : "default",
    content: isRecord(section.content) ? { ...section.content } : {},
    settings: isRecord(section.settings) ? { ...section.settings } : {},
  });
}

function sectionBelongsToPage(
  section: DraftSectionPayload,
  page: DraftPagePayload,
): boolean {
  if (
    section.section_type === "footer" &&
    section.page === "_site" &&
    section.page_id === undefined &&
    section.page_tmp_id === undefined
  ) {
    return true;
  }
  if (section.page_id !== undefined || section.page_tmp_id !== undefined) {
    return (
      (page.id !== undefined && section.page_id === page.id) ||
      (!!page.tmp_id && section.page_tmp_id === page.tmp_id)
    );
  }
  return section.page === page.slug;
}

function reindexPages(pages: DraftPagePayload[]): DraftPagePayload[] {
  return pages.map((page, index) => ({ ...page, sort_order: index }));
}

function uniqueSlug(base: string, pages: DraftPagePayload[]): string {
  const taken = new Set(pages.map((page) => normalizeSlug(page.slug)));
  const normalized = normalizeSlug(base) || "page";
  if (!taken.has(normalized)) return normalized;
  let suffix = 2;
  while (taken.has(`${normalized}-${suffix}`)) suffix += 1;
  return `${normalized}-${suffix}`;
}

function nextAvailableSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function compareLegacyOrderPages(
  left: DraftPagePayload,
  right: DraftPagePayload,
): number {
  const leftPriority = normalizeSlug(left.slug) === "menu" ? 0 : 1;
  const rightPriority = normalizeSlug(right.slug) === "menu" ? 0 : 1;
  if (leftPriority !== rightPriority) return leftPriority - rightPriority;

  const leftID = left.id ?? Number.MAX_SAFE_INTEGER;
  const rightID = right.id ?? Number.MAX_SAFE_INTEGER;
  if (leftID !== rightID) return leftID - rightID;
  return (left.tmp_id ?? "").localeCompare(right.tmp_id ?? "");
}

function legacyPagesFromSections(
  sections: DraftSectionPayload[],
): DraftPagePayload[] {
  const sectionSlugs = Array.from(
    new Set(
      sections
        .filter((section) => section.section_type !== "footer")
        .map((section) => normalizeSlug(section.page))
        .filter((slug) => slug && slug !== "_site"),
    ),
  );
  const slugs = sectionSlugs.includes("home")
    ? sectionSlugs
    : ["home", ...sectionSlugs];
  const pages: DraftPagePayload[] = [];
  slugs.forEach((slug, index) => {
    const base = {
      tmp_id: `legacy-page-${slug}`,
      slug,
      title:
        slug === "home"
          ? "Accueil"
          : slug
              .split("-")
              .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
              .join(" "),
      sort_order: index,
      nav_visible: true,
      is_homepage: false,
      is_default: false,
      seo: {},
      appearance_overrides: {},
    };
    if (slug === "home") {
      pages.push({ ...base, type: "landing", settings: {} });
      return;
    }
    if (slug === "order") {
      pages.push({ ...base, type: "order", settings: { menu_ids: [] } });
      return;
    }
    if (slug === "catering") {
      pages.push({
        ...base,
        type: "catering",
        settings: { service_ids: [] },
      });
      return;
    }
    pages.push({ ...base, type: "content", settings: {} });
  });
  return pages;
}

function uniquePositiveIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value.filter(
        (entry): entry is number =>
          Number.isInteger(entry) && Number(entry) > 0,
      ),
    ),
  );
}

function positiveInteger(value: unknown): number | undefined {
  return Number.isInteger(value) && Number(value) > 0
    ? Number(value)
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cloneWithValue(
  source: unknown,
  path: StatePath,
  index: number,
  value: unknown,
): unknown {
  if (index === path.length) return value;
  const segment = path[index];
  if (Array.isArray(source)) {
    if (typeof segment !== "number") {
      throw new Error(`Expected an array index, received ${String(segment)}`);
    }
    const clone = [...source];
    clone[segment] = cloneWithValue(source[segment], path, index + 1, value);
    return clone;
  }
  const record = isRecord(source) ? source : {};
  return {
    ...record,
    [String(segment)]: cloneWithValue(
      record[String(segment)],
      path,
      index + 1,
      value,
    ),
  };
}
