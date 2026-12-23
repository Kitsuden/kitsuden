import { BLOCK_SPECS, type BlockLabel } from "@kitsuden/shared";

import { t } from "$lib/i18n";
/**
 * Page Block System — Shared Types
 * Used by Admin (builder) and Web (renderer)
 */

// ─── Core Block Interface ─────────────────────────────────────
export interface PageBlock {
  id: string;
  type: BlockType;
  data: Record<string, any>;
  order: number;
}

export type BlockType =
  | "hero"
  | "richtext"
  | "image-gallery"
  | "game-map"
  | "tier-list"
  | "character-builder"
  | "comments"
  | "streamer-widget"
  | "embed"
  | "callout"
  | "facebook-group"
  | "divider"
  | "dynamic-carousel"
  | "smart-filter"
  | "comparison-slider"
  | "smart-grid"
  | "habitat-map"
  | "stat-compare"
  | "dex"
  | "affinity"
  | "event-search"
  | "race-planner"
  | "card-browser"
  | "deck-builder"
  | "deck-showcase"
  | "deck"
  | "set-searcher";

// ─── Block Data Shapes ────────────────────────────────────────
export interface HeroBlockData {
  title: string;
  subtitle?: string;
  imageUrl?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  ctaSecondaryLabel?: string;
  ctaSecondaryUrl?: string;
  overlay?: "dark" | "gradient" | "none";
}

export interface RichtextBlockData {
  content: string; // Markdown or HTML
  format: "markdown" | "html";
}

export interface ImageGalleryBlockData {
  images: Array<{
    url: string;
    alt?: string;
    caption?: string;
  }>;
  layout: "grid" | "masonry" | "carousel";
  columns?: number;
}

/**
 * Embedded tier list.
 *
 * REFERENCE only: the block points to a `kon-tierlist` template by its
 * slug and carries no data of its own. It is the lesson of the `game-map` block,
 * which was born with its markers inside and so every page ended up with a
 * diverging copy of the same map.
 *
 * A tier list is updated every patch. If it lived in the block, updating it
 * would mean editing every page where it appears — and some would be left stale.
 */
/**
 * Embedded comment thread.
 *
 * Like the tier list, REFERENCE only: it points to a `kon-comments` subject
 * by `(subjectType, subjectId)` and stores not a single comment.
 * A page's comments cannot live inside the block — they are
 * written after it is published.
 *
 * An empty `subjectId` means "this page's own", which is the normal case: the
 * article puts its own when rendering. Filling it in serves the rare case of
 * showing on a page the thread of something ELSE.
 */
/**
 * Embedded character builder.
 *
 * Like the tier list, REFERENCE only: it points to a `kon-character-builder`
 * definition by its slug. The definition —slots, formulas, catalogs— lives
 * there and is published once; the pages that embed it update themselves.
 *
 * It is an APPLICATION, not a document: the reader configures, the engine computes
 * stats and returns a shareable code. That is why the block is marked as
 * interactive and the site hydrates it, just like the map or the dynamic grid.
 */
export interface CharacterBuilderBlockData {
  /** Slug of a `kon-character-builder` definition. */
  definitionSlug: string;
  /** Lets the build be saved and shared by code. */
  allowSave?: boolean;
  /** Initial build, as a code. Empty = start from scratch. */
  initialCode?: string;
}

export interface CommentsBlockData {
  /** Subject type from the `@kitsuden/shared` vocabulary. */
  subjectType: string;
  /** Empty = the subject of the page where the block is. */
  subjectId?: string;
  /** "best" | "newest" | "oldest" (kon-comments' `order`). Up to 0.8: `orden`, "mejores"… */
  order?: "best" | "newest" | "oldest";
  /** Shows the reply form. Off = read-only thread. */
  allowReplies?: boolean;
}

export interface TierListBlockData {
  /** Slug of a `kon-tierlist` template. */
  templateSlug: string;
  /** Shows the pool of unranked elements under the rows. */
  showUnranked?: boolean;
  /**
   * Lets the reader build THEIR OWN from this one.
   *
   * It is what turns an editorial tier list into a TierMaker-style tool
   * without duplicating anything: the template is the same, the copy is the
   * reader's.
   */
  allowFork?: boolean;
  /** Text under the title: where the ranking comes from */
  note?: string;
  /** Id of another version to draw the diff ("what changed this patch"). */
  compareWith?: string;
}

/**
 * Interactive map. Two modes, and the order matters.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * `mapSlug` — REFERENCE to a `kon-maps` map. It is the recommended mode.
 *
 * The map lives in its table, with layers, validated categories, normalized
 * coordinates and thousands of markers importable in bulk. It is reused in
 * twenty pages and fixed in one place.
 *
 * `mapImageUrl` + `markers` — LOOSE mode, legacy. The markers live in
 * the block, pasted by hand as JSON. It serves for "a little map in a post" and
 * nothing more: it is not reused, not validated and fixing one coordinate requires
 * editing every page where it is.
 *
 * Both coexist because loose mode is already published in real content and
 * breaking it would mean rewriting posts. But a real game map goes in
 * `kon-maps` — otherwise every page has its own diverging copy.
 * ─────────────────────────────────────────────────────────────────────────────
 */
export interface GameMapBlockData {
  /** Slug of a `kon-maps` map. If present, it takes precedence over everything else. */
  mapSlug?: string;
  /** Initial layer. Without it the map's first one is opened. */
  layerId?: string;
  /**
   * Cell size for grouping markers, in normalized coordinates.
   * `0` disables grouping. With thousands of markers it is what avoids an
   * unreadable blob at low zoom.
   */
  cluster?: number;

  /** @deprecated Loose mode: use `mapSlug` and a `kon-maps` map. */
  mapImageUrl?: string;
  mapTitle?: string;
  /** @deprecated The markers of a reusable map live in `kon-maps`. */
  markers?: Array<{
    id: string;
    label: string;
    x: number;
    y: number;
    category?: string;
    description?: string;
    icon?: string;
  }>;
  /** @deprecated See `markers`. */
  categories?: Array<{
    name: string;
    color: string;
    icon: string;
  }>;
}

export interface StreamerWidgetBlockData {
  channelName: string;
  platform: "twitch" | "youtube" | "kick";
  showChat?: boolean;
  autoplay?: boolean;
}

export interface EmbedBlockData {
  url: string;
  caption?: string;
  aspectRatio?: "16:9" | "4:3" | "1:1";
}

export interface CalloutBlockData {
  title?: string;
  content: string;
  variant: "info" | "warning" | "success" | "danger" | "tip";
  icon?: string;
}

export interface FacebookGroupBlockData {
  /** Group link: https://facebook.com/groups/… */
  url: string;
  title?: string;
  description?: string;
  ctaLabel?: string;
}

export interface DividerBlockData {
  style: "line" | "gradient" | "dots" | "space";
}

export interface DynamicCarouselBlockData {
  source: "games" | "streamers";
  sortBy: "date" | "score" | "name";
  limit: number;
  autoplay: boolean;
}

export interface SmartFilterBlockData {
  enableGenreFilter: boolean;
  enablePlatformFilter: boolean;
  enableScoreSlider: boolean;
  targetDatasetId?: string;
}

export interface ComparisonSliderBlockData {
  beforeImageUrl: string;
  afterImageUrl: string;
  beforeLabel: string;
  afterLabel: string;
}

export interface SmartGridBlockData {
  datasetId: string;
  columns: string[]; // visible column keys (empty = show all)
  initialSort?: string; // field key to sort by default
  initialFilter?: Record<string, any>; // e.g. { type: "Sword" }
  enableGrouping: boolean;
  groupByField?: string; // field key to group by
}

/**
 * Where each row of a dataset lives, grouped by region.
 *
 * The "map" that can be published without coordinates: if the source says in which
 * region something appears but not exactly where, this shows it as is instead
 * of inventing markers.
 */
export interface HabitatMapBlockData {
  datasetId: string;
  /** Field with the list of regions of each row */
  groupField: string;
  nameField?: string;
  imageField?: string;
  /** Field with tags to filter by (elements, rarity…) */
  tagField?: string;
  filterField?: string;
  filterValue?: unknown;
  title?: string;
  note?: string;
}

/** Compare up to three rows of a dataset, stat by stat. */
export interface StatCompareBlockData {
  datasetId: string;
  stats: Array<{ key: string; label: string }>;
  nameField?: string;
  imageField?: string;
  tagField?: string;
  filterField?: string;
  filterValue?: unknown;
  max?: number;
  title?: string;
  note?: string;
}

/** A dataset read by the index: where it is and which field matches which. */
interface SheetDataset {
  datasetId: string;
  [field: string]: unknown;
}

/**
 * Index with cards ("Aniidex"): the rows of a dataset as a filterable index
 * at `/<game>/<segment>` and a card per row at `/<game>/<segment>/<row>`.
 *
 * The card is COMPOSED from other datasets (faceted with icon, skills,
 * trait, evolution line): none of that is copied into the row.
 */
export interface DexBlockData {
  datasetId: string;
  title: string;
  /** Address segment; `dex` by default */
  segment?: string;
  description?: string;
  /** Which field of the row is each thing: key (address), name, image, number… */
  fields: Record<string, string>;
  facets?: Array<{ field: string; label: string; datasetId?: string }>;
  stats?: Array<{ key: string; label: string }>;
  skills?: SheetDataset;
  trait?: SheetDataset;
  evolution?: SheetDataset;
  chips?: Array<{ field: string; label: string; tool?: string }>;
  news?: SheetDataset;
  note?: string;
}

/**
 * Affinity calculator: reads a dataset of characters and the field with their
 * kinship groups, and lets the reader build the tree (trained, two
 * parents and four grandparents) to add up the points they share.
 */
export interface AffinityBlockData {
  datasetId: string;
  title: string;
  description?: string;
  /** Row fields: key, name, image and the kinship groups one */
  fields: { key: string; name: string; image?: string; groups: string };
  /** What each piece of the tree is called in this game */
  labels?: { child?: string; parent?: string; grandparent?: string };
  note?: string;
}

/** Search over an events dataset: name, where it comes from and its options */
export interface SetSearcherBlockData {
  title?: string;
  description?: string;
  gameSlug: string;
}

export interface EventSearchBlockData {
  datasetId: string;
  title: string;
  description?: string;
  fields: { name: string; options: string; source?: string; card?: string; kind?: string };
  note?: string;
}

/** Calendar: a dataset whose rows occur in game turns (year, month, half) */
export interface RacePlannerBlockData {
  datasetId: string;
  title: string;
  description?: string;
  fields: {
    name: string;
    turns: string;
    degree?: string;
    surface?: string;
    distance?: string;
    hq?: string;
  };
  note?: string;
}

/**
 * The three card-game blocks carry no `datasetId`: their catalog does NOT
 * live in a CMS dataset but in `cardsim_cards`, and duplicating it would create two
 * truths about what a card is. What they store is the card game's SLUG,
 * which is the key kon-cardsim's showcase serves everything else by.
 */
export interface CardBrowserBlockData {
  /** Slug of the card game in kon-cardsim */
  cardGame: string;
  title: string;
  description?: string;
  /** Properties of `data` offered as a filter, in order */
  facets?: Array<{ field: string; label: string }>;
  note?: string;
}

export interface DeckBuilderBlockData {
  cardGame: string;
  title: string;
  description?: string;
  note?: string;
}

export interface DeckShowcaseBlockData {
  cardGame: string;
  title: string;
  description?: string;
  note?: string;
}

/**
 * A meta deck, embedded in an article.
 *
 * REFERENCE only, for the same reason as the tier list: it points to the archetype
 * (or to a specific list) by its id and does not copy a single card. A meta deck
 * changes every week; if the list lived inside the block, every article
 * would have its own copy aging separately.
 */
export interface DeckBlockData {
  /** Slug of the game, as it appears in its address */
  game: string;
  /** `archetype_id` of the archetype. Empty if a specific list is embedded. */
  archetype?: string;
  /** `deck_id` of a real list, to embed THAT one and not the archetype */
  deck?: string;
  /** What to show: the summary card or just the card list */
  view?: "summary" | "list";
  title?: string;
  note?: string;
}

// ─── Block Registry ───────────────────────────────────────────
export interface BlockDefinition {
  type: BlockType;
  label: string;
  icon: string;
  description: string;
  color: string;
  category: "content" | "media" | "interactive" | "layout";
  defaultData: Record<string, any>;
  fields: BlockFieldDef[];
}

export interface BlockFieldDef {
  key: string;
  label: string;
  /**
   * `gallery` is a LIST of images chosen from the library, with their alt and
   * caption. It exists because the gallery block asked for a `json` —a text
   * box in which to type the array by hand— with the library right next to it.
   */
  type:
    | "text"
    | "textarea"
    | "url"
    | "select"
    | "number"
    | "boolean"
    | "json"
    | "image"
    | "gallery"
    /**
     * A dropdown whose options are REQUESTED from the API.
     *
     * ── WHY A NEW TYPE WAS NEEDED ──────────────────────────────────────────
     *
     * `select` carries its options written in the registry, and that is fine when
     * they are two fixed values. But choosing "which tier list do I embed" is choosing
     * among DATA: the list lives in the database and changes every patch.
     *
     * Without this, the block asked for the slug in a free text field, with
     * `placeholder: "meta-5-4"`. Mistyping it gives no error: the page
     * is saved calmly and comes out without the tier list. It is the same family as
     * `post` versus `blog_post` in comments, and the one that produced
     * "Agregar All Gam": a hand-typed string instead of a chosen one.
     */
    | "remote-select";
  placeholder?: string;
  required?: boolean;
  options?: { label: string; value: string }[];
  /** Only for `remote-select`: where the options come from. */
  source?: {
    /** Path relative to the API, e.g. `/tierlist/templates`. */
    endpoint: string;
    /** Key of the array inside the response (`data`, `docs`…). */
    listKey: string;
    /** Field that is stored in the block. */
    valueKey: string;
    /** Field that is shown. */
    labelKey: string;
  };
  helpText?: string;
}

/**
 * What the admin adds to each block type: how it looks in the picker. Twelve-plus distinct hues
 * on purpose (a categorical palette, not the accent: see `admin-tokens-color.test.ts`).
 *
 * The fields, defaults and labels are NOT here: they are declared once in `@kitsuden/shared`
 * (`block-fields.ts`), which `/block-types` also serves, so the admin, the API and any other
 * editor paint the same form. A type is offered in the picker when it has an entry here.
 */
const LOOK: Record<string, { icon: string; color: string }> = {
  hero: { icon: "Sparkles", color: "#00E5FF" },
  richtext: { icon: "FileText", color: "#E040FB" },
  "image-gallery": { icon: "Images", color: "#FF6E40" },
  "character-builder": { icon: "Hammer", color: "#26A69A" },
  comments: { icon: "MessageSquare", color: "#7E57C2" },
  "tier-list": { icon: "ListOrdered", color: "#FFB300" },
  "game-map": { icon: "Map", color: "#76FF03" },
  "streamer-widget": { icon: "Tv", color: "#FF2A6D" },
  embed: { icon: "Code2", color: "#40C4FF" },
  callout: { icon: "AlertTriangle", color: "#FFD600" },
  "facebook-group": { icon: "Users", color: "#1877F2" },
  divider: { icon: "Minus", color: "#9E9E9E" },
  "dynamic-carousel": { icon: "Clapperboard", color: "#FF6E40" },
  "smart-filter": { icon: "SlidersHorizontal", color: "#69F0AE" },
  "comparison-slider": { icon: "Columns", color: "#B388FF" },
  "smart-grid": { icon: "Table2", color: "#00BFA5" },
  "habitat-map": { icon: "MapPin", color: "#26A69A" },
  "stat-compare": { icon: "Scale", color: "#7E57C2" },
  "event-search": { icon: "Search", color: "#A3E635" },
  "race-planner": { icon: "CalendarRange", color: "#38BDF8" },
  "card-browser": { icon: "LayoutGrid", color: "#F59E0B" },
  "deck-builder": { icon: "Layers", color: "#F59E0B" },
  "deck-showcase": { icon: "Trophy", color: "#F59E0B" },
  deck: { icon: "Layers", color: "#F59E0B" },
  affinity: { icon: "GitMerge", color: "#22D3EE" },
  dex: { icon: "Library", color: "#EF5350" },
};

/** A label from the shared declaration, through the admin's dictionary when it has a key. */
function label(text: BlockLabel): string {
  return text.key ? t(text.key) : text.en;
}

export const BLOCK_REGISTRY: BlockDefinition[] = BLOCK_SPECS.filter(
  (spec) => spec.type in LOOK
).map((spec) => ({
  type: spec.type as BlockType,
  label: label(spec.label),
  icon: LOOK[spec.type].icon,
  description: label(spec.description),
  color: LOOK[spec.type].color,
  category: spec.category,
  defaultData: { ...spec.defaultData },
  fields: spec.fields.map((field): BlockFieldDef => ({
    key: field.key,
    label: label(field.label),
    type: field.input,
    ...(field.required ? { required: true } : {}),
    ...(field.placeholder !== undefined
      ? {
          placeholder:
            typeof field.placeholder === "string" ? field.placeholder : label(field.placeholder),
        }
      : {}),
    ...(field.options
      ? { options: field.options.map((o) => ({ value: o.value, label: label(o.label) })) }
      : {}),
    ...(field.source ? { source: { ...field.source } } : {}),
    ...(field.help ? { helpText: label(field.help) } : {}),
  })),
}));

// ─── Utility ──────────────────────────────────────────────────
export function createBlock(type: BlockType, order: number): PageBlock {
  const def = BLOCK_REGISTRY.find((b) => b.type === type);
  return {
    id: `blk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    type,
    data: structuredClone(def?.defaultData || {}),
    order,
  };
}

export function getBlockDef(type: BlockType): BlockDefinition | undefined {
  return BLOCK_REGISTRY.find((b) => b.type === type);
}
