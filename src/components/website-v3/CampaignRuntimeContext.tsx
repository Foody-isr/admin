"use client";

import { createContext, useContext } from "react";
import type { WebsiteV3RuntimeCapabilities } from "@/lib/website-v3/runtime-capabilities";

export const CampaignRuntimeContext = createContext<WebsiteV3RuntimeCapabilities | null>(null);

/** Allows new presentation controls only when the selected public renderer supports them. */
export function useCampaignCapability(feature: "campaign_hero" | "campaign_scroll_story" | "kitchen_story_video" | "campaign_products" | "display_typography" | "campaign_layout_controls" | "video_carousel" | "responsive_video_sections" | "web_story_player" | "site_typography" | "mobile_app_home") {
  return useContext(CampaignRuntimeContext)?.[feature] === 1;
}
