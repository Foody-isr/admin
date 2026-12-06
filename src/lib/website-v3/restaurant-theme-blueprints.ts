import media from "./restaurant-theme-media.json";
import type { RestaurantTheme } from "./restaurant-themes";
import { squareDefaultContent, squareDefaultSettings } from "./square-components";

export type StoryChapter = { headline: string; subheadline: string; imageAlt: string };

const KITCHEN_STORY_CHAPTERS: readonly StoryChapter[] = [
  { headline: "The Margherita", subheadline: "Tomato, mozzarella and basil. From the dough to the first slice.", imageAlt: "Hands stretching pizza dough on a floured counter" },
  { headline: "The tomato sauce", subheadline: "A spiral of tomato sauce, right up to the rim.", imageAlt: "A spoon spreading tomato sauce over the pizza dough" },
  { headline: "Mozzarella & basil", subheadline: "Pieces of mozzarella and leaves of basil.", imageAlt: "Mozzarella and basil added to the pizza" },
  { headline: "The first slice", subheadline: "Golden crust, melted mozzarella and fresh basil.", imageAlt: "A baked Margherita pizza with one slice pulled away" },
];

export type ThemeCopy = {
  home: string; about: string; locations: string; contact: string;
  menu: string; catering: string; events: string; story: string;
  headline: string; welcome: string; discover: string; fresh: string;
  starters: string; mains: string; drinks: string; send: string;
  name: string; email: string; message: string;
  coffee_title?: string; coffee_subtitle?: string;
};

/** Defaults for non-UI callers; the editor supplies its localized copy. */
export const DEFAULT_THEME_COPY: ThemeCopy = {
  home: "Home", about: "About", locations: "Visit us", contact: "Contact",
  menu: "Our menu", catering: "Catering", events: "Events", story: "Our story",
  headline: "Good food. Your way.", welcome: "Welcome to our table.",
  discover: "Discover our menu", fresh: "Freshly prepared • Made to share •",
  starters: "Starters", mains: "Mains", drinks: "Drinks", send: "Send",
  name: "Name", email: "Email", message: "Message",
  coffee_title: "Coffee for the moment", coffee_subtitle: "Iced coffee, indulgent recipes and a little pause.",
};

/** Reference media observed in the public Square restaurant theme previews. */
export function restaurantThemeMedia(theme: RestaurantTheme) {
  return media[theme.id as keyof typeof media] ?? {hero: "", images: [] as string[]};
}

type BlueprintContext = {
  title: string; description: string; image: string; cta: string;
  copy: ThemeCopy; links: Record<string, string>;
  storyChapters?: readonly StoryChapter[];
};

/** Builds an entire editable section, without inheriting a previous theme's geometry or hidden fields. */
export function restaurantThemeSection(
  theme: RestaurantTheme, type: string, occurrence: number,
  role: string, context: BlueprintContext,
) {
  const { copy, links } = context;
  const assets = restaurantThemeMedia(theme);
  const photo = assets.images[occurrence % Math.max(1, assets.images.length)] || assets.hero || context.image;
  let content = squareDefaultContent(type);
  let layout = "default";
  const settings: Record<string, unknown> = {
    ...squareDefaultSettings(type), theme_layout: theme.id,
  };
  if (theme.id === "kitchen-story" && type === "hero_banner") {
    const chapters = context.storyChapters ?? KITCHEN_STORY_CHAPTERS;
    const slides = chapters.map(({ headline, subheadline, imageAlt }, index) => {
      const orderLink = index === 0 || index === chapters.length - 1 ? links.order : "";
      return {
        id: `kitchen-${index + 1}`,
        headline,
        subheadline,
        image_url: assets.images[index] || context.image,
        image_alt: imageAlt,
        background_color: theme.surface,
        cta_text: orderLink ? context.cta : "",
        cta_link: orderLink || "",
      };
    });
    return {
      layout: "campaign",
      content: { ...slides[0], slides },
      settings: {
        ...settings,
        campaign_presentation: "scroll_story",
        color_style: "site",
        headline_size: "display",
        image_fit: "cover",
        show_headline: true,
        show_subheadline: true,
        show_image_url: true,
        show_cta_text: true,
      },
    };
  }
  if (theme.id === "pink-coffee") {
    if (type === "hero_banner") return {
      layout: "campaign",
      content: {
        headline: copy.headline, subheadline: context.description,
        image_url: context.image, cta_text: context.cta, cta_link: links.order || "/order",
        slides: [copy.headline, copy.menu, copy.story].map((headline,index) => ({
          id: `campaign-${index + 1}`, headline,
          subheadline: index === 0 ? context.description || copy.welcome : index === 1 ? copy.discover : context.description || copy.welcome,
          image_url: context.image, video_url: "", image_alt: context.title,
          cta_text: context.cta, cta_link: links.order || "/order",
          background_color: ["#ffb9cd", "#f4f4f4", "#ffb9cd"][index],
        })),
      },
      settings: {...settings, height: "tall", text_alignment: "left", text_align:"left",
        headline_size:"display", headline_weight:"extrabold", headline_color:"#000000",
        subheadline_color:"#000000", cta_bg_color:"#000000", cta_color:"#ffffff",
        autoplay:false, slide_duration_seconds:10, image_fit:"contain", bg_overlay:false,
        controls_alignment:"right",show_counter:false,show_playback_control:false,
        card_width_percent:96,card_width_percent_mobile:90,
        show_headline:true, show_subheadline:true, show_image_url:true, show_cta_text:true},
    };
    if (type === "menu_highlights") return {
      layout:"grid", content:{title:copy.coffee_title || copy.menu,subtitle:copy.coffee_subtitle || copy.discover,item_ids:[],cta_text:context.cta,cta_link:links.order || "/order"},
      settings:{...settings,card_presentation:"campaign",columns:4,mobile_columns:2,
        title_size:"display",title_weight:"extrabold",auto_select_items:true,max_items:12,
        content_max_width:1200,row_spacing:56,column_spacing:3,
        image_bg_color:"#ffb9cd",alternate_image_bg_color:"#f4f4f4",image_fit:"contain",
        image_ratio:"1/1",show_images:true,show_item_titles:true,show_prices:false,
        show_descriptions:true,show_buttons:false,show_cta_text:false},
    };
    if (type === "text_and_image") return {
      layout:"default",content:{title:copy.story,body:context.description || copy.welcome,
        image_url:context.image,image_alt:context.title,cta_text:context.cta,cta_link:links.order || "/order"},
      settings:{...settings,padding:"compact",image_fit:"contain",image_bg_color:"#ffb9cd",height:"medium",
        title_size:"display",title_weight:"extrabold",text_alignment:"left"},
    };
    if (type === "footer") return {
      layout:"minimal",content:{show_logo:false,show_navigation:true,same_as_header:false,
        navigation_links:[{id:"home",label:copy.home,target:{kind:"home",value:""}},...(links.order ? [{id:"order",label:context.cta,target:{kind:"order",value:""}}] : [])],
        show_address:false,show_phone:false,show_hours:false,show_description:false,
        show_social:false,show_subscription:false,custom_text:context.title},
      settings:{...settings,color_style:"style-1",padding:"compact"},
    };
  }
  if (type === "hero_banner") {
    layout = role === "home" ? theme.hero : "split";
    content = {
      headline: role === "home" ? copy.headline : (copy[role as keyof ThemeCopy] || context.title),
      subheadline: context.description || (role === "home" ? "" : copy.welcome),
      image_url: assets.hero || context.image,
      cta_text: context.cta, cta_link: links.order || links.menu || links.home,
    };
    Object.assign(settings, {
      height: "tall", text_alignment: "center", text_align: "center",
      vertical_align: "center", bg_overlay: false,
      inset_bg: theme.bg, inset_ink: theme.ink,
      show_headline: true, show_subheadline: true, show_image_url: true, show_cta_text: true,
      ...(layout !== "inset" && layout !== "split" ? {
        headline_color: "#ffffff", subheadline_color: "#ffffff", bg_overlay: true,
      } : {}),
    });
  } else if (type === "text_and_image") {
    layout = occurrence % 2 ? "image_left" : "default";
    content = {
      title: role === "home" ? (occurrence % 2 ? copy.catering : copy.story) : (copy[role as keyof ThemeCopy] || copy.story),
      body: context.description || copy.welcome, image_url: photo,
      cta_text: role === "home" ? copy.discover : context.cta,
      cta_link: role === "home" ? (occurrence % 2 ? links.catering : links.about) || links.order || links.home : links.order || links.home,
    };
    settings.text_alignment = "left";
    if (theme.id === "youngs-place" && role === "home") settings.image_only = true;
  } else if (type === "text") {
    layout = "split";
    content = { title: copy.story, body: context.description || copy.welcome,
      cta_text: copy.about, cta_link: links.about || links.home };
  } else if (type === "scrolling_text") {
    content = { text: theme.id === "youngs-place" ? `${context.title} • ${copy.fresh}` : copy.fresh };
  } else if (type === "featured_menu" || type === "menu_highlights") {
    layout = type === "featured_menu" ? "list" : "carousel";
    content = { title: copy.menu, subtitle: copy.discover, item_ids: [] };
    // Resolve from the public menu, so items outside web-enabled groups never leak into the theme.
    settings.auto_select_items = true;
  } else if (type === "featured_categories" || type === "events") {
    layout = type === "events" ? "list" : "grid";
    content = { title: type === "events" ? copy.events : copy.discover,
      cards: (type === "events" ? [copy.events] : [copy.starters, copy.mains, copy.drinks]).map((title, i) => ({
        title, image_url: assets.images[i] || assets.hero,
        link: links.order || links.menu || links.contact || links.home,
      })) };
  } else if (type === "testimonials") {
    // Never invent customer endorsements for a real restaurant.
    layout = "carousel";
    content = { title: copy.welcome, reviews: [] };
  } else if (type === "location_hours") {
    layout = "map_right";
    content = { ...content, title: copy.locations };
  } else if (type === "forms") {
    layout = role === "catering" ? "quote" : "contact";
    content = { title: copy[role as keyof ThemeCopy] || copy.contact, cta_text: copy.send,
      fields: [
        { id: "name", label: copy.name, type: "text", required: true },
        { id: "email", label: copy.email, type: "email", required: true },
        { id: "message", label: copy.message, type: "textarea", required: true },
      ] };
  } else if (type === "footer") {
    layout = "columns";
    content = { ...content, links: Object.entries(links).filter(([key]) => key !== "home").map(([key, url]) => ({
      label: key === "order" ? context.cta : copy[key as keyof ThemeCopy] || key, url,
    })) };
  }
  if (theme.id === "joy-bakery" && type === "hero_banner")
    Object.assign(settings, { bg_overlay: false, headline_color: theme.ink, subheadline_color: theme.ink });
  if (theme.id === "joy-bakery" && ["testimonials", "location_hours", "footer"].includes(type))
    Object.assign(settings, { color_style: "custom", custom_bg: theme.accent, custom_text: theme.bg });
  return { content, layout, settings };
}
