/**
 * The fields of each block type, declared once
 * ============================================================================
 *
 * ── THE PROBLEM IT SOLVES ──────────────────────────────────────────────────
 *
 * What a block's form asks for lived in THREE places that did not agree:
 *
 *   - the admin's `BLOCK_REGISTRY` (`packages/admin/src/types/blocks.ts`), the only complete one,
 *     out of reach of anyone who is not the admin panel;
 *   - `GET /api/page-builder/block-types`, which described twelve types from the first page
 *     builder (four of them with nothing that renders them) and answered `schema: {}` for
 *     `richtext`, `tier-list`, `callout` and every block an editor really offers;
 *   - every other editor (KTG Web CMS, an agent filling a block), which had to write its own form
 *     per type and guess the keys. KTG Web CMS guessed `titulo` and `nota` for `deck`: 0.8 names
 *     that kon-blog refuses on save (`block-keys.ts`).
 *
 * Now a block type declares here, once, the keys of its data and how each one is filled in. The
 * admin builds its registry from this list (adding only its icon and colour), `/block-types`
 * serves it as `fields`, and any other editor paints a form from it instead of hand-coding one.
 *
 * ── WHAT A FIELD SAYS ──────────────────────────────────────────────────────
 *
 * `key` is the key in the block's data: the 0.9 English contract of `block-keys.ts`, which is
 * what `render-blocks.ts` and the sites read. `input` is HOW it is filled in, not the value's
 * type: `image` and `url` are both strings, but one opens the media library. `remote-select`
 * picks among rows of another kon (`source` says where they come from) instead of typing an
 * identifier: mistyping a slug gives no error, the page just comes out without the block.
 *
 * Labels carry English and Spanish, and `key` is the admin's i18n key for the same text, so the
 * admin keeps translating through its own dictionary.
 *
 * ── WHAT IT DOES NOT SAY ───────────────────────────────────────────────────
 *
 * How each input is drawn (that is each editor's), nor which types a builder page may save
 * (`BLOCK_TYPES` in `packages/core/blocks/blocks.schema.ts`). `spoiler`, `bracket`, `build` and
 * `paywall` are article blocks the shared renderer draws; a page cannot hold them.
 */

/** How a field is filled in. Every editor that paints forms from this list handles all of them. */
export type BlockFieldInput =
  | "text"
  | "textarea"
  | "url"
  | "select"
  | "number"
  | "boolean"
  | "json"
  | "image"
  /** A LIST of images from the library, each with its alt and caption. */
  | "gallery"
  /** One row of another kon, chosen from a list the API answers (see `source`). */
  | "remote-select";

/** A text in the two languages the admin ships, and its i18n key there when it has one. */
export interface BlockLabel {
  key?: string;
  en: string;
  es: string;
}

export interface BlockFieldSpec {
  /** The key in the block's data. */
  key: string;
  input: BlockFieldInput;
  label: BlockLabel;
  required?: boolean;
  /** An example: translated, or a literal such as `https://...`. */
  placeholder?: BlockLabel | string;
  help?: BlockLabel;
  /** Only `select`: the values it accepts. */
  options?: ReadonlyArray<{ value: string; label: BlockLabel }>;
  /** Only `remote-select`: where its options come from. */
  source?: {
    /** Path relative to the API, e.g. `/tierlist/templates`. */
    endpoint: string;
    /** Key of the array inside the response (`data`, `docs`…). */
    listKey: string;
    /** Field of each row that is stored in the block. */
    valueKey: string;
    /** Field of each row that is shown. */
    labelKey: string;
  };
}

export type BlockCategory = "content" | "media" | "interactive" | "layout";

export interface BlockSpec {
  type: string;
  label: BlockLabel;
  description: BlockLabel;
  category: BlockCategory;
  /** What a new block of this type starts with. */
  defaultData: Readonly<Record<string, unknown>>;
  fields: readonly BlockFieldSpec[];
}

export const BLOCK_SPECS: readonly BlockSpec[] = [
  {
    type: "hero",
    label: { key: "blocks.heroSection", en: "Hero Section", es: "Sección hero" },
    description: {
      key: "blocks.fullWidthHeroWithTitle",
      en: "Full-width hero with title, image, and call-to-action",
      es: "Hero a todo el ancho con título, imagen y llamada a la acción",
    },
    category: "content",
    defaultData: {
      title: "",
      subtitle: "",
      imageUrl: "",
      ctaLabel: "",
      ctaUrl: "",
      overlay: "gradient",
    },
    fields: [
      {
        key: "title",
        input: "text",
        label: { key: "common.title", en: "Title", es: "Título" },
        required: true,
        placeholder: {
          key: "blocks.heroHeadline",
          en: "Hero headline...",
          es: "Titular del hero...",
        },
      },
      {
        key: "subtitle",
        input: "textarea",
        label: { key: "blocks.subtitle", en: "Subtitle", es: "Subtítulo" },
        placeholder: {
          key: "blocks.supportingText",
          en: "Supporting text...",
          es: "Texto de apoyo...",
        },
      },
      {
        key: "imageUrl",
        input: "url",
        label: { key: "blocks.backgroundImage", en: "Background Image", es: "Imagen de fondo" },
        placeholder: "https://...",
      },
      {
        key: "ctaLabel",
        input: "text",
        label: { key: "blocks.ctaButtonText", en: "CTA Button Text", es: "Texto del botón CTA" },
        placeholder: { key: "blocks.getStarted", en: "Get Started", es: "Empezar" },
      },
      {
        key: "ctaUrl",
        input: "url",
        label: { key: "blocks.ctaButtonUrl", en: "CTA Button URL", es: "URL del botón CTA" },
        placeholder: "/games",
      },
      {
        key: "ctaSecondaryLabel",
        input: "text",
        label: {
          key: "blocks.secondaryCtaText",
          en: "Secondary CTA Text",
          es: "Texto del CTA secundario",
        },
        placeholder: { key: "blocks.learnMore", en: "Learn More", es: "Saber más" },
      },
      {
        key: "ctaSecondaryUrl",
        input: "url",
        label: {
          key: "blocks.secondaryCtaUrl",
          en: "Secondary CTA URL",
          es: "URL del CTA secundario",
        },
      },
      {
        key: "overlay",
        input: "select",
        label: { key: "blocks.overlayStyle", en: "Overlay Style", es: "Estilo de superposición" },
        options: [
          {
            value: "dark",
            label: { key: "blocks.dark", en: "Dark", es: "Oscuro" },
          },
          {
            value: "gradient",
            label: { key: "blocks.gradient", en: "Gradient", es: "Degradado" },
          },
          {
            value: "none",
            label: { key: "blocks.none", en: "None", es: "Ninguno" },
          },
        ],
      },
    ],
  },
  {
    type: "richtext",
    label: { key: "blocks.richText", en: "Rich Text", es: "Texto enriquecido" },
    description: {
      key: "blocks.formattedTextContentBlockWith",
      en: "Formatted text content block with Markdown support",
      es: "Bloque de contenido de texto con formato y compatibilidad con Markdown",
    },
    category: "content",
    defaultData: {
      content: "",
      format: "markdown",
    },
    fields: [
      {
        key: "content",
        input: "textarea",
        label: { key: "common.content", en: "Content", es: "Contenido" },
        required: true,
        placeholder: {
          key: "blocks.writeInMarkdown",
          en: "Write in Markdown...",
          es: "Escribe en Markdown...",
        },
      },
      {
        key: "format",
        input: "select",
        label: { key: "blocks.format", en: "Format", es: "Formato" },
        options: [
          {
            value: "markdown",
            label: { key: "common.markdown", en: "Markdown", es: "Markdown" },
          },
          {
            value: "html",
            label: { en: "HTML", es: "HTML" },
          },
        ],
      },
    ],
  },
  {
    type: "image-gallery",
    label: { key: "blocks.imageGallery", en: "Image Gallery", es: "Galería de imágenes" },
    description: {
      key: "blocks.gridMasonryOrCarouselOf",
      en: "Grid, masonry, or carousel of images",
      es: "Cuadrícula, mosaico o carrusel de imágenes",
    },
    category: "media",
    defaultData: {
      images: [],
      layout: "grid",
      columns: 3,
    },
    fields: [
      {
        key: "images",
        input: "gallery",
        label: { key: "blocks.images", en: "Images", es: "Imágenes" },
        required: true,
        help: {
          en: '[{"url":"...","alt":"...","caption":"..."}]',
          es: '[{"url":"...","alt":"...","caption":"..."}]',
        },
      },
      {
        key: "layout",
        input: "select",
        label: { key: "blocks.layout", en: "Layout", es: "Diseño" },
        options: [
          {
            value: "grid",
            label: { key: "blocks.grid", en: "Grid", es: "Cuadrícula" },
          },
          {
            value: "masonry",
            label: { key: "blocks.masonry", en: "Masonry", es: "Mosaico" },
          },
          {
            value: "carousel",
            label: { key: "blocks.carousel", en: "Carousel", es: "Carrusel" },
          },
        ],
      },
      {
        key: "columns",
        input: "number",
        label: { key: "blocks.columns", en: "Columns", es: "Columnas" },
      },
    ],
  },
  {
    type: "character-builder",
    label: {
      key: "blocks.characterBuilder",
      en: "Character Builder",
      es: "Constructor de personajes",
    },
    description: {
      key: "blocks.characterBuilderKonBuilder",
      en: "Builder from kon-character-builder. The reader configures and shares their build.",
      es: "Builder de kon-character-builder. El lector configura y comparte su build.",
    },
    category: "interactive",
    defaultData: {
      definitionSlug: "",
      allowSave: true,
      initialCode: "",
    },
    fields: [
      {
        key: "definitionSlug",
        input: "remote-select",
        label: { key: "blocks.builder", en: "Builder", es: "Builder" },
        required: true,
        help: {
          key: "blocks.publishedDefinitionsHelp",
          en: "Only published definitions are listed. A draft cannot be embedded: the page would be empty for the reader.",
          es: "Solo salen las definiciones publicadas. Una en borrador no se puede incrustar: la página quedaría vacía para el lector.",
        },
        source: {
          endpoint: "/builder/definitions",
          listKey: "data",
          valueKey: "slug",
          labelKey: "name",
        },
      },
      {
        key: "allowSave",
        input: "boolean",
        label: {
          key: "blocks.allowSaveAndShare",
          en: "Allow saving and sharing",
          es: "Permitir guardar y compartir",
        },
        help: {
          key: "blocks.addsSaveButton",
          en: "Adds a button to save the build and get its code.",
          es: "Añade el botón de guardar la build y obtener su código.",
        },
      },
      {
        key: "initialCode",
        input: "text",
        label: {
          key: "blocks.initialCodeBuild",
          en: "Initial build (code)",
          es: "Build inicial (código)",
        },
        help: {
          key: "blocks.startsWithExistingBuild",
          en: "Starts with a build already set up. Empty = from scratch.",
          es: "Arranca con una build ya montada. Vacío = desde cero.",
        },
      },
    ],
  },
  {
    type: "comments",
    label: { key: "blocks.comments", en: "Comments", es: "Comentarios" },
    description: {
      key: "blocks.konCommentsThreadOn",
      en: "kon-comments thread about this page's subject.",
      es: "Hilo de kon-comments sobre el sujeto de esta página.",
    },
    category: "interactive",
    defaultData: {
      subjectType: "blog_post",
      subjectId: "",
      order: "best",
      allowReplies: true,
    },
    fields: [
      {
        key: "subjectType",
        input: "select",
        label: { key: "blocks.subjectType", en: "Subject type", es: "Tipo de sujeto" },
        required: true,
        help: {
          key: "blocks.subjectVocabularyHelp",
          en: "The vocabulary lives in @kitsuden/shared. It is a dropdown, not free text, on purpose: with free text, «post» and «blog_post» would open two different threads about the same article without any error.",
          es: "El vocabulario vive en @kitsuden/shared. Es un desplegable y no texto libre a propósito: con texto, «post» y «blog_post» abren dos hilos distintos sobre el mismo artículo sin dar ningún error.",
        },
        options: [
          {
            value: "blog_post",
            label: { key: "blocks.blogArticle", en: "Blog post", es: "Artículo del blog" },
          },
          {
            value: "block_page",
            label: {
              key: "blocks.builderPage",
              en: "Page builder page",
              es: "Página del constructor",
            },
          },
          {
            value: "wiki_page",
            label: { key: "blocks.wikiPage", en: "Wiki page", es: "Página de wiki" },
          },
        ],
      },
      {
        key: "subjectId",
        input: "text",
        label: {
          key: "blocks.optionalSubjectId",
          en: "Subject ID (optional)",
          es: "Id del sujeto (opcional)",
        },
        help: {
          key: "blocks.emptyTheOneOfThisPage",
          en: "Empty = this page's. Fill it in only to show the thread of something else.",
          es: "Vacío = el de esta página. Rellénalo solo para enseñar el hilo de otra cosa.",
        },
      },
      {
        key: "order",
        input: "select",
        label: { key: "blocks.order", en: "Order", es: "Orden" },
        options: [
          {
            value: "best",
            label: { key: "blocks.best", en: "Best", es: "Mejores" },
          },
          {
            value: "newest",
            label: { key: "blocks.newest", en: "Newest", es: "Nuevos" },
          },
          {
            value: "oldest",
            label: { key: "blocks.oldest", en: "Oldest", es: "Antiguos" },
          },
        ],
      },
      {
        key: "allowReplies",
        input: "boolean",
        label: { key: "blocks.allowReply", en: "Allow replies", es: "Permitir responder" },
        help: {
          key: "blocks.offLeavesThreadIn",
          en: "When off, the thread is read-only without deleting what is already there.",
          es: "Apagado deja el hilo en solo lectura sin borrar lo que ya hay.",
        },
      },
    ],
  },
  {
    type: "tier-list",
    label: { key: "blocks.tierList", en: "Tier List", es: "Tier List" },
    description: {
      key: "blocks.tierlistKonTierList",
      en: "Tier list from kon-tierlist. Optionally the reader builds their own.",
      es: "Tier list de kon-tierlist. Opcionalmente el lector monta la suya.",
    },
    category: "interactive",
    defaultData: {
      templateSlug: "",
      showUnranked: true,
      allowFork: false,
    },
    fields: [
      {
        key: "templateSlug",
        input: "remote-select",
        label: { key: "blocks.tierList2", en: "Tier list", es: "Tier list" },
        required: true,
        help: {
          key: "blocks.tierListTemplateHelp",
          en: "Picked, not typed: a misspelled slug gives no error, it saves the page and shows it without the tier list. When the template is republished each patch, every page that embeds it updates by itself.",
          es: "Se elige, no se teclea: un slug mal escrito no da error, guarda la página y sale sin la tier list. Al republicar la plantilla cada parche, todas las páginas que la incrusten se actualizan solas.",
        },
        source: {
          endpoint: "/tierlist/templates",
          listKey: "data",
          valueKey: "slug",
          labelKey: "title",
        },
      },
      {
        key: "showUnranked",
        input: "boolean",
        label: { key: "blocks.showUnranked", en: "Show unranked", es: "Mostrar sin ranquear" },
        help: {
          key: "blocks.thePoolOfWhat",
          en: "The pool of what has no tier yet. Useful after a patch.",
          es: "El pool de lo que aún no tiene tier. Útil tras un parche.",
        },
      },
      {
        key: "allowFork",
        input: "boolean",
        label: {
          key: "blocks.allowReaderToDo",
          en: "Let the reader make their own",
          es: "Permitir que el lector haga la suya",
        },
        help: {
          key: "blocks.addsForkButton",
          en: "Adds a button to fork the list and share it by code.",
          es: "Añade un botón para bifurcar la lista y compartirla por código.",
        },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
        help: {
          key: "blocks.underTitleOfWhere",
          en: "Under the title: where the ranking comes from (calculation, opinion, patch…).",
          es: "Bajo el título: de dónde sale la clasificación (cálculo, opinión, parche…).",
        },
      },
      {
        key: "compareWith",
        input: "text",
        label: {
          key: "blocks.compareWithVersionId",
          en: "Compare with (version id)",
          es: "Comparar con (id de versión)",
        },
        help: {
          key: "blocks.paintsDiffWhoUploaded",
          en: "Shows the diff: who moved up and who moved down compared to that version.",
          es: "Pinta el diff: quién subió y quién bajó respecto a esa versión.",
        },
      },
    ],
  },
  {
    type: "game-map",
    label: { key: "blocks.gameMap", en: "Game Map", es: "Mapa del juego" },
    description: {
      key: "blocks.interactiveMapReferencesAMap",
      en: "Interactive map. References a kon-maps map by its slug.",
      es: "Mapa interactivo. Referencia un mapa de kon-maps por su slug.",
    },
    category: "interactive",
    // The default points to REFERENCE mode: a new block must be born pointing to a reusable map,
    // not with its own copy of markers.
    defaultData: {
      mapSlug: "",
      layerId: "",
      cluster: 0,
    },
    fields: [
      {
        key: "mapSlug",
        input: "text",
        label: {
          key: "blocks.konMapsSlugMap",
          en: "Map (kon-maps slug)",
          es: "Mapa (slug de kon-maps)",
        },
        placeholder: "acto-1",
        help: {
          key: "blocks.recommendedMapHelp",
          en: "Recommended. The map lives in kon-maps with its layers and markers, and is reused by every page that references it.",
          es: "Recomendado. El mapa vive en kon-maps con sus capas y marcadores, y se reutiliza en todas las páginas que lo referencien.",
        },
      },
      {
        key: "layerId",
        input: "text",
        label: { key: "blocks.initialLayer", en: "Initial layer", es: "Capa inicial" },
        placeholder: "surface",
        help: {
          key: "blocks.emptyTheFirstLayerOf",
          en: "Empty = the map's first layer.",
          es: "Vacío = la primera capa del mapa.",
        },
      },
      {
        key: "cluster",
        input: "number",
        label: { key: "blocks.groupMarkers", en: "Group markers", es: "Agrupar marcadores" },
        help: {
          key: "blocks.cellSizeHelp",
          en: "Cell size in normalized coordinates (0.05 groups quite a lot). 0 draws them all — with thousands it becomes unreadable.",
          es: "Tamaño de celda en coordenadas normalizadas (0.05 agrupa bastante). 0 los pinta todos — con miles queda ilegible.",
        },
      },
      {
        key: "mapImageUrl",
        input: "url",
        label: {
          key: "blocks.mapImageLooseMode",
          en: "Map image (standalone mode)",
          es: "Imagen del mapa (modo suelto)",
        },
        placeholder: "https://...",
        help: {
          key: "blocks.inheritedOnlyIfYouDontUse",
          en: "Legacy. Only if you do not use a kon-maps map.",
          es: "Heredado. Solo si no usas un mapa de kon-maps.",
        },
      },
      {
        key: "mapTitle",
        input: "text",
        label: { key: "blocks.mapTitle", en: "Map Title", es: "Título del mapa" },
        placeholder: { key: "blocks.worldMap", en: "World Map", es: "Mapa del mundo" },
      },
      {
        key: "markers",
        input: "json",
        label: { key: "blocks.markersJson", en: "Markers (JSON)", es: "Marcadores (JSON)" },
        help: {
          en: '[{"id":"1","label":"Town","x":50,"y":30}]',
          es: '[{"id":"1","label":"Town","x":50,"y":30}]',
        },
      },
      {
        key: "categories",
        input: "json",
        label: { key: "blocks.categoriesJson", en: "Categories (JSON)", es: "Categorías (JSON)" },
        help: {
          en: '[{"name":"Towns","color":"#00E5FF","icon":"🏘️"}]',
          es: '[{"name":"Towns","color":"#00E5FF","icon":"🏘️"}]',
        },
      },
    ],
  },
  {
    type: "streamer-widget",
    label: { key: "blocks.streamerWidget", en: "Streamer Widget", es: "Widget de streamer" },
    description: {
      key: "blocks.liveStreamEmbedWithChat",
      en: "Live stream embed with chat option",
      es: "Directo incrustado con opción de chat",
    },
    category: "interactive",
    defaultData: {
      channelName: "",
      platform: "twitch",
      showChat: false,
      autoplay: false,
    },
    fields: [
      {
        key: "channelName",
        input: "text",
        label: { key: "blocks.channelName", en: "Channel Name", es: "Nombre del canal" },
        required: true,
        placeholder: "ninja",
      },
      {
        key: "platform",
        input: "select",
        label: { key: "common.platform", en: "Platform", es: "Plataforma" },
        options: [
          {
            value: "twitch",
            label: { key: "blocks.twitch", en: "Twitch", es: "Twitch" },
          },
          {
            value: "youtube",
            label: { key: "blocks.youtube", en: "YouTube", es: "YouTube" },
          },
          {
            value: "kick",
            label: { key: "blocks.kick", en: "Kick", es: "Kick" },
          },
        ],
      },
      {
        key: "showChat",
        input: "boolean",
        label: { key: "blocks.showChat", en: "Show Chat", es: "Mostrar chat" },
      },
      {
        key: "autoplay",
        input: "boolean",
        label: { key: "blocks.autoplay", en: "Autoplay", es: "Reproducción automática" },
      },
    ],
  },
  {
    type: "embed",
    /**
     * ── WHY IT IS CALLED "VIDEO" AND NOT "EMBED" ───────────────────────────
     *
     * Nobody searches for "Embed" when what they want is to put in a YouTube video. The technical
     * name describes the mechanism, not the intent. The internal type is still `embed`: changing
     * it would break the blocks already saved. What changes is how it is presented.
     */
    label: { key: "blocks.videoOrEmbedded", en: "Video or embed", es: "Vídeo o incrustado" },
    description: {
      key: "blocks.pasteTheYoutubeLink",
      en: "Paste the link from YouTube, Vimeo or another service. It is converted automatically.",
      es: "Pega el enlace de YouTube, Vimeo u otro servicio. Se convierte solo.",
    },
    category: "media",
    defaultData: {
      url: "",
      caption: "",
      aspectRatio: "16:9",
    },
    fields: [
      {
        key: "url",
        input: "url",
        label: { key: "blocks.videoLink", en: "Video link", es: "Enlace del vídeo" },
        required: true,
        /**
         * The placeholder is the URL from the browser bar, and that is true: the renderer turns
         * `/watch` into an embeddable address (YouTube does not allow framing `/watch`).
         */
        placeholder: "https://www.youtube.com/watch?v=...",
        help: {
          key: "blocks.videoLinkHelp",
          en: "Paste the link as you copy it: /watch, youtu.be, Shorts or live. If it has a timestamp (?t=90) the video starts there.",
          es: "Pega el enlace tal cual lo copias: /watch, youtu.be, Shorts o en directo. Si lleva minuto (?t=90) el vídeo empieza ahí.",
        },
      },
      {
        key: "caption",
        input: "text",
        label: { key: "blocks.pie", en: "Caption", es: "Pie" },
      },
      {
        key: "aspectRatio",
        input: "select",
        label: { key: "blocks.aspectRatio", en: "Aspect Ratio", es: "Relación de aspecto" },
        options: [
          {
            value: "16:9",
            label: { en: "16:9", es: "16:9" },
          },
          {
            value: "4:3",
            label: { en: "4:3", es: "4:3" },
          },
          {
            value: "1:1",
            label: { en: "1:1", es: "1:1" },
          },
        ],
      },
    ],
  },
  {
    type: "callout",
    label: { key: "blocks.calloutBox", en: "Callout Box", es: "Cuadro destacado" },
    description: {
      key: "blocks.highlightedInfoWarningOrTip",
      en: "Highlighted info, warning, or tip box",
      es: "Cuadro destacado de información, advertencia o consejo",
    },
    category: "content",
    defaultData: {
      title: "",
      content: "",
      variant: "info",
    },
    fields: [
      {
        key: "title",
        input: "text",
        label: { key: "common.title", en: "Title", es: "Título" },
        placeholder: { key: "blocks.note", en: "Note", es: "Nota" },
      },
      {
        key: "content",
        input: "textarea",
        label: { key: "common.content", en: "Content", es: "Contenido" },
        required: true,
      },
      {
        key: "variant",
        input: "select",
        label: { key: "blocks.variant", en: "Variant", es: "Variante" },
        options: [
          {
            value: "info",
            label: { key: "blocks.info", en: "Info", es: "Información" },
          },
          {
            value: "warning",
            label: { key: "blocks.warning", en: "Warning", es: "Advertencia" },
          },
          {
            value: "success",
            label: { key: "blocks.success", en: "Success", es: "Éxito" },
          },
          {
            value: "danger",
            label: { key: "blocks.danger", en: "Danger", es: "Peligro" },
          },
          {
            value: "tip",
            label: { key: "blocks.tip", en: "Tip", es: "Consejo" },
          },
        ],
      },
    ],
  },
  {
    type: "facebook-group",
    label: { key: "blocks.facebookGroup", en: "Facebook group", es: "Grupo de Facebook" },
    description: {
      key: "blocks.cardInvitingToJoin",
      en: "Card inviting people to join a Facebook group",
      es: "Tarjeta que invita a unirse a un grupo de Facebook",
    },
    category: "content",
    defaultData: {
      url: "",
      title: "",
      description: "",
      ctaLabel: "",
    },
    fields: [
      {
        key: "url",
        input: "text",
        label: { key: "blocks.groupLink", en: "Group link", es: "Enlace del grupo" },
        required: true,
        placeholder: "https://facebook.com/groups/…",
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.optionalTitle", en: "Title (optional)", es: "Título (opcional)" },
        placeholder: {
          key: "blocks.joinOurGroupOf",
          en: "Join our Facebook group",
          es: "Únete a nuestro grupo de Facebook",
        },
      },
      {
        key: "description",
        input: "textarea",
        label: { key: "blocks.optionalText", en: "Text (optional)", es: "Texto (opcional)" },
      },
      {
        key: "ctaLabel",
        input: "text",
        label: {
          key: "blocks.optionalButtonText",
          en: "Button text (optional)",
          es: "Texto del botón (opcional)",
        },
        placeholder: { key: "blocks.joinTheGroup", en: "Join the group", es: "Unirme al grupo" },
      },
    ],
  },
  {
    type: "divider",
    label: { key: "blocks.divider", en: "Divider", es: "Divisor" },
    description: {
      key: "blocks.visualSeparatorBetweenContentSections",
      en: "Visual separator between content sections",
      es: "Separador visual entre secciones de contenido",
    },
    category: "layout",
    defaultData: {
      style: "gradient",
    },
    fields: [
      {
        key: "style",
        input: "select",
        label: { key: "blocks.style", en: "Style", es: "Estilo" },
        options: [
          {
            value: "line",
            label: { key: "blocks.line", en: "Line", es: "Línea" },
          },
          {
            value: "gradient",
            label: { key: "blocks.gradient", en: "Gradient", es: "Degradado" },
          },
          {
            value: "dots",
            label: { key: "blocks.dots", en: "Dots", es: "Puntos" },
          },
          {
            value: "space",
            label: { key: "blocks.space", en: "Space", es: "Espacio" },
          },
        ],
      },
    ],
  },
  // ── Smart blocks ──
  {
    type: "dynamic-carousel",
    label: { key: "blocks.dynamicCarousel", en: "Dynamic Carousel", es: "Carrusel dinámico" },
    description: {
      key: "blocks.autoPopulatedCarouselOfGames",
      en: "Auto-populated carousel of Games or Streamers",
      es: "Carrusel con relleno automático de juegos o streamers",
    },
    category: "interactive",
    defaultData: {
      source: "games",
      sortBy: "date",
      limit: 8,
      autoplay: false,
    },
    fields: [
      {
        key: "source",
        input: "select",
        label: { key: "blocks.dataSource", en: "Data Source", es: "Origen de datos" },
        required: true,
        options: [
          {
            value: "games",
            label: { key: "common.games", en: "Games", es: "Juegos" },
          },
          {
            value: "streamers",
            label: { key: "common.streamers", en: "Streamers", es: "Streamers" },
          },
        ],
      },
      {
        key: "sortBy",
        input: "select",
        label: { key: "blocks.sortBy", en: "Sort By", es: "Ordenar por" },
        options: [
          {
            value: "date",
            label: { key: "blocks.releaseDate", en: "Release Date", es: "Fecha de lanzamiento" },
          },
          {
            value: "score",
            label: { key: "common.score", en: "Score", es: "Puntuación" },
          },
          {
            value: "name",
            label: { key: "common.name", en: "Name", es: "Nombre" },
          },
        ],
      },
      {
        key: "limit",
        input: "number",
        label: { key: "blocks.maxItems", en: "Max Items", es: "Máximo de elementos" },
      },
      {
        key: "autoplay",
        input: "boolean",
        label: { key: "blocks.autoplay", en: "Autoplay", es: "Reproducción automática" },
      },
    ],
  },
  {
    type: "smart-filter",
    label: { key: "blocks.smartFilter", en: "Smart Filter", es: "Filtro inteligente" },
    description: {
      key: "blocks.dynamicGenrePlatformAndScore",
      en: "Dynamic genre, platform, and score filters for the grid",
      es: "Filtros dinámicos de género, plataforma y puntuación para la cuadrícula",
    },
    category: "interactive",
    defaultData: {
      enableGenreFilter: true,
      enablePlatformFilter: true,
      enableScoreSlider: false,
    },
    fields: [
      {
        key: "enableGenreFilter",
        input: "boolean",
        label: {
          key: "blocks.enableGenreFilter",
          en: "Enable Genre Filter",
          es: "Activar filtro de género",
        },
      },
      {
        key: "enablePlatformFilter",
        input: "boolean",
        label: {
          key: "blocks.enablePlatformFilter",
          en: "Enable Platform Filter",
          es: "Activar filtro de plataforma",
        },
      },
      {
        key: "enableScoreSlider",
        input: "boolean",
        label: {
          key: "blocks.enableScoreSlider",
          en: "Enable Score Slider",
          es: "Activar deslizador de puntuación",
        },
      },
      {
        key: "targetDatasetId",
        input: "text",
        label: {
          key: "blocks.targetDatasetIdOptional",
          en: "Target Dataset ID (optional)",
          es: "ID del dataset de destino (opcional)",
        },
        help: {
          key: "blocks.leaveEmptyToFilterGames",
          en: "Leave empty to filter Games",
          es: "Déjalo vacío para filtrar juegos",
        },
      },
    ],
  },
  {
    type: "comparison-slider",
    label: {
      key: "blocks.comparisonSlider",
      en: "Comparison Slider",
      es: "Deslizador de comparación",
    },
    description: {
      key: "blocks.beforeAfterImageComparisonWith",
      en: "Before/After image comparison with draggable handle",
      es: "Comparación de imágenes antes/después con control deslizable",
    },
    category: "media",
    defaultData: {
      beforeImageUrl: "",
      afterImageUrl: "",
      beforeLabel: "Before",
      afterLabel: "After",
    },
    fields: [
      {
        key: "beforeImageUrl",
        input: "image",
        label: { key: "blocks.beforeImage", en: "Before Image", es: "Imagen de antes" },
        required: true,
        placeholder: "https://...",
      },
      {
        key: "afterImageUrl",
        input: "image",
        label: { key: "blocks.afterImage", en: "After Image", es: "Imagen de después" },
        required: true,
        placeholder: "https://...",
      },
      {
        key: "beforeLabel",
        input: "text",
        label: { key: "blocks.beforeLabel", en: "Before Label", es: "Etiqueta de antes" },
        placeholder: { key: "blocks.before", en: "Before", es: "Antes" },
      },
      {
        key: "afterLabel",
        input: "text",
        label: { key: "blocks.afterLabel", en: "After Label", es: "Etiqueta de después" },
        placeholder: { key: "blocks.after", en: "After", es: "Después" },
      },
    ],
  },
  {
    type: "smart-grid",
    label: {
      key: "blocks.smartDataGrid",
      en: "Smart Data Grid",
      es: "Cuadrícula de datos inteligente",
    },
    description: {
      key: "blocks.airtableStyleDataGridWith",
      en: "AirTable-style data grid with sort, search, and grouping",
      es: "Cuadrícula de datos estilo AirTable con ordenación, búsqueda y agrupación",
    },
    category: "interactive",
    defaultData: {
      datasetId: "",
      columns: [],
      initialSort: "",
      initialFilter: {},
      enableGrouping: false,
      groupByField: "",
    },
    fields: [
      {
        key: "datasetId",
        input: "text",
        label: { key: "blocks.datasetId", en: "Dataset ID", es: "ID del dataset" },
        required: true,
        placeholder: {
          key: "blocks.pasteDatasetUuid",
          en: "Paste dataset UUID...",
          es: "Pega el UUID del dataset...",
        },
      },
      {
        key: "columns",
        input: "json",
        label: {
          key: "blocks.visibleColumnsJson",
          en: "Visible Columns (JSON)",
          es: "Columnas visibles (JSON)",
        },
        help: {
          key: "blocks.nameDamageRarityEmptyArray",
          en: '["name", "damage", "rarity"] — empty array shows all',
          es: '["name", "damage", "rarity"] — un array vacío las muestra todas',
        },
      },
      {
        key: "initialSort",
        input: "text",
        label: {
          key: "blocks.defaultSortField",
          en: "Default Sort Field",
          es: "Campo de ordenación predeterminado",
        },
        placeholder: { key: "blocks.eGName", en: "e.g. name", es: "p. ej. name" },
      },
      {
        key: "initialFilter",
        input: "json",
        label: {
          key: "blocks.initialFilterJson",
          en: "Initial Filter (JSON)",
          es: "Filtro inicial (JSON)",
        },
        help: { en: '{"rarity": "Legendary"}', es: '{"rarity": "Legendary"}' },
      },
      {
        key: "enableGrouping",
        input: "boolean",
        label: { key: "blocks.enableGrouping", en: "Enable Grouping", es: "Activar agrupación" },
      },
      {
        key: "groupByField",
        input: "text",
        label: { key: "blocks.groupByField", en: "Group By Field", es: "Agrupar por campo" },
        placeholder: { key: "blocks.eGRarity", en: "e.g. rarity", es: "p. ej. rarity" },
      },
    ],
  },
  {
    type: "habitat-map",
    label: { key: "blocks.habitatMap", en: "Habitat Map", es: "Mapa de hábitats" },
    description: {
      key: "blocks.whatIsInEachRegion",
      en: "What is in each region, from a dataset. Without coordinates: it does not invent markers.",
      es: "Qué hay en cada región, desde un dataset. Sin coordenadas: no inventa marcadores.",
    },
    category: "interactive",
    defaultData: {
      datasetId: "",
      groupField: "habitats",
      nameField: "name",
      imageField: "image",
      tagField: "",
      title: "",
      note: "",
    },
    fields: [
      {
        key: "datasetId",
        input: "remote-select",
        label: { key: "blocks.dataset", en: "Dataset", es: "Dataset" },
        required: true,
        source: {
          endpoint: "/data-sets",
          listKey: "docs",
          valueKey: "id",
          labelKey: "name",
        },
      },
      {
        key: "groupField",
        input: "text",
        label: { key: "blocks.regionsField", en: "Regions field", es: "Campo de regiones" },
        required: true,
        placeholder: "habitats",
      },
      {
        key: "nameField",
        input: "text",
        label: { key: "blocks.nameField", en: "Name field", es: "Campo de nombre" },
        placeholder: "name",
      },
      {
        key: "imageField",
        input: "text",
        label: { key: "blocks.imageField", en: "Image field", es: "Campo de imagen" },
        placeholder: "image",
      },
      {
        key: "tagField",
        input: "text",
        label: { key: "blocks.fieldToFilter", en: "Field to filter by", es: "Campo para filtrar" },
        placeholder: "elements",
      },
      {
        key: "filterField",
        input: "text",
        label: {
          key: "blocks.onlyRowsWithField",
          en: "Only rows with the field…",
          es: "Solo filas con el campo…",
        },
        placeholder: "in_index",
      },
      {
        key: "filterValue",
        input: "json",
        label: { key: "blocks.equalToJson", en: "…equal to (JSON)", es: "…igual a (JSON)" },
        help: { key: "blocks.trueBasicForm", en: 'true, "Basic Form"…', es: 'true, "Basic Form"…' },
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
        help: {
          key: "blocks.whereTheDataComesFrom",
          en: "Where the data comes from and what it does NOT include.",
          es: "De dónde sale el dato y qué NO incluye.",
        },
      },
    ],
  },
  {
    type: "stat-compare",
    label: { key: "blocks.statCompare", en: "Stat Compare", es: "Comparar estadísticas" },
    description: {
      key: "blocks.comparesUpToThreeRowsOf",
      en: "Compares up to three rows of a dataset, stat by stat.",
      es: "Compara hasta tres filas de un dataset, stat a stat.",
    },
    category: "interactive",
    defaultData: {
      datasetId: "",
      stats: [],
      nameField: "name",
      imageField: "image",
      max: 3,
      title: "",
      note: "",
    },
    fields: [
      {
        key: "datasetId",
        input: "remote-select",
        label: { key: "blocks.dataset", en: "Dataset", es: "Dataset" },
        required: true,
        source: {
          endpoint: "/data-sets",
          listKey: "docs",
          valueKey: "id",
          labelKey: "name",
        },
      },
      {
        key: "stats",
        input: "json",
        label: { key: "blocks.statsJson", en: "Stats (JSON)", es: "Stats (JSON)" },
        required: true,
        help: {
          key: "blocks.datasetNumericFields",
          en: '[{"key": "hp", "label": "HP"}] — numeric fields of the dataset',
          es: '[{"key": "hp", "label": "Vida"}] — campos numéricos del dataset',
        },
      },
      {
        key: "nameField",
        input: "text",
        label: { key: "blocks.nameField", en: "Name field", es: "Campo de nombre" },
        placeholder: "name",
      },
      {
        key: "imageField",
        input: "text",
        label: { key: "blocks.imageField", en: "Image field", es: "Campo de imagen" },
        placeholder: "image",
      },
      {
        key: "tagField",
        input: "text",
        label: { key: "blocks.tagsField", en: "Labels field", es: "Campo de etiquetas" },
        placeholder: "elements",
      },
      {
        key: "filterField",
        input: "text",
        label: {
          key: "blocks.onlyRowsWithField",
          en: "Only rows with the field…",
          es: "Solo filas con el campo…",
        },
      },
      {
        key: "filterValue",
        input: "json",
        label: { key: "blocks.equalToJson", en: "…equal to (JSON)", es: "…igual a (JSON)" },
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
      },
    ],
  },
  {
    type: "event-search",
    label: { key: "blocks.eventSearcher", en: "Event finder", es: "Buscador de eventos" },
    description: {
      key: "blocks.searchesInDatasetOf",
      en: "Searches an events dataset and shows what each option gives.",
      es: "Busca en un dataset de eventos y enseña qué da cada opción.",
    },
    category: "interactive",
    defaultData: {
      datasetId: "",
      title: "",
      fields: {
        name: "name",
        options: "options",
        source: "character",
        kind: "kind",
      },
      note: "",
    },
    fields: [
      {
        key: "datasetId",
        input: "remote-select",
        label: { key: "blocks.eventsDataset", en: "Events dataset", es: "Dataset de eventos" },
        required: true,
        source: {
          endpoint: "/data-sets",
          listKey: "docs",
          valueKey: "id",
          labelKey: "name",
        },
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
        required: true,
      },
      {
        key: "description",
        input: "textarea",
        label: { key: "common.description", en: "Description", es: "Descripción" },
      },
      {
        key: "fields",
        input: "json",
        label: { key: "blocks.jsonFields", en: "Fields (JSON)", es: "Campos (JSON)" },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
      },
    ],
  },
  {
    type: "race-planner",
    label: { key: "blocks.raceCalendar", en: "Race calendar", es: "Calendario de carreras" },
    description: {
      key: "blocks.theRowsOfADataset",
      en: "The rows of a dataset laid out by game turn, with filters.",
      es: "Las filas de un dataset repartidas por turno del juego, con filtros.",
    },
    category: "interactive",
    defaultData: {
      datasetId: "",
      title: "",
      fields: {
        name: "name",
        turns: "turns",
        degree: "grade",
        surface: "surface",
        distance: "distance",
        hq: "venue",
      },
      note: "",
    },
    fields: [
      {
        key: "datasetId",
        input: "remote-select",
        label: { key: "blocks.racesDataset", en: "Races dataset", es: "Dataset de carreras" },
        required: true,
        source: {
          endpoint: "/data-sets",
          listKey: "docs",
          valueKey: "id",
          labelKey: "name",
        },
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
        required: true,
      },
      {
        key: "description",
        input: "textarea",
        label: { key: "common.description", en: "Description", es: "Descripción" },
      },
      {
        key: "fields",
        input: "json",
        label: { key: "blocks.jsonFields", en: "Fields (JSON)", es: "Campos (JSON)" },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
      },
    ],
  },
  {
    type: "card-browser",
    label: { key: "blocks.cardCatalog", en: "Card catalog", es: "Catálogo de cartas" },
    description: {
      key: "blocks.theCardsOfAGame",
      en: "The cards of a card game, with search and filters by their properties.",
      es: "Las cartas de un juego de cartas, con buscador y filtros por sus propiedades.",
    },
    category: "interactive",
    defaultData: {
      cardGame: "",
      title: "Cards",
      facets: [],
    },
    fields: [
      {
        key: "cardGame",
        input: "remote-select",
        label: { key: "blocks.cardGame", en: "Card game", es: "Juego de cartas" },
        required: true,
        source: {
          endpoint: "/cardsim/games",
          listKey: "data",
          valueKey: "slug",
          labelKey: "name",
        },
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
        required: true,
      },
      {
        key: "description",
        input: "textarea",
        label: { key: "common.description", en: "Description", es: "Descripción" },
      },
      {
        key: "facets",
        input: "json",
        label: { key: "blocks.facetsJson", en: "Facets (JSON)", es: "Facetas (JSON)" },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
      },
    ],
  },
  {
    type: "deck-builder",
    label: { key: "blocks.deckBuilder", en: "Deck builder", es: "Constructor de mazos" },
    description: {
      key: "blocks.buildsADeckAgainstThe",
      en: "Build a deck against the game's rules, with live validation and a test hand.",
      es: "Construye un mazo contra las reglas del juego, con validación en vivo y mano de prueba.",
    },
    category: "interactive",
    defaultData: {
      cardGame: "",
      title: "Deck builder",
    },
    fields: [
      {
        key: "cardGame",
        input: "remote-select",
        label: { key: "blocks.cardGame", en: "Card game", es: "Juego de cartas" },
        required: true,
        source: {
          endpoint: "/cardsim/games",
          listKey: "data",
          valueKey: "slug",
          labelKey: "name",
        },
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
        required: true,
      },
      {
        key: "description",
        input: "textarea",
        label: { key: "common.description", en: "Description", es: "Descripción" },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
      },
    ],
  },
  {
    type: "deck-showcase",
    label: { key: "blocks.deckShowcase", en: "Deck showcase", es: "Escaparate de mazos" },
    description: {
      key: "blocks.publishedDecksOfA",
      en: "A game's published decks, with their author and likes.",
      es: "Los mazos publicados de un juego, con su autor y sus «me gusta».",
    },
    category: "interactive",
    defaultData: {
      cardGame: "",
      title: "Community decks",
    },
    fields: [
      {
        key: "cardGame",
        input: "remote-select",
        label: { key: "blocks.cardGame", en: "Card game", es: "Juego de cartas" },
        required: true,
        source: {
          endpoint: "/cardsim/games",
          listKey: "data",
          valueKey: "slug",
          labelKey: "name",
        },
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
        required: true,
      },
      {
        key: "description",
        input: "textarea",
        label: { key: "common.description", en: "Description", es: "Descripción" },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
      },
    ],
  },
  {
    type: "deck",
    label: { key: "blocks.metaDeck", en: "Meta deck", es: "Mazo del meta" },
    description: {
      key: "blocks.anArchetypeOfTheMetaOr",
      en: "A meta archetype (or a specific list) embedded in the article, with its share and its cards. It only references it: it updates itself.",
      es: "Un arquetipo del meta (o una lista concreta) incrustado en el artículo, con su cuota y sus cartas. Solo lo referencia: se actualiza solo.",
    },
    category: "interactive",
    defaultData: {
      game: "",
      archetype: "",
      view: "summary",
    },
    fields: [
      {
        key: "game",
        input: "remote-select",
        label: { key: "blocks.game", en: "Game", es: "Juego" },
        required: true,
        source: {
          endpoint: "/games",
          listKey: "docs",
          valueKey: "slug",
          labelKey: "title",
        },
      },
      {
        key: "archetype",
        input: "text",
        label: { key: "blocks.archetype", en: "Archetype", es: "Arquetipo" },
        help: {
          key: "blocks.theArchetypeIdThe",
          en: "The archetype id, the one in its address: /<game>/meta/<this>. Leave it empty if you are going to embed a specific list.",
          es: "El id del arquetipo, el que sale en su dirección: /<juego>/meta/<esto>. Déjalo vacío si vas a incrustar una lista concreta.",
        },
      },
      {
        key: "deck",
        input: "text",
        label: {
          key: "blocks.optionalConcreteList",
          en: "Specific list (optional)",
          es: "Lista concreta (opcional)",
        },
        help: {
          key: "blocks.theIdOfAList",
          en: "The id of a real list (/<game>/decks/<this>). If you set it, it takes precedence over the archetype.",
          es: "El id de una lista real (/<juego>/decks/<esto>). Si lo pones, manda sobre el arquetipo.",
        },
      },
      {
        key: "view",
        input: "select",
        label: { key: "blocks.whatToTeach", en: "What to show", es: "Qué enseñar" },
        options: [
          {
            value: "summary",
            label: {
              key: "blocks.summaryCardFiguresAndCards",
              en: "Summary card (key figures and cards)",
              es: "Ficha resumida (cifras y cartas clave)",
            },
          },
          {
            value: "list",
            label: {
              key: "blocks.onlyCardList",
              en: "Card list only",
              es: "Solo la lista de cartas",
            },
          },
        ],
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
      },
    ],
  },
  {
    type: "affinity",
    label: {
      key: "blocks.affinityCalculator",
      en: "Affinity calculator",
      es: "Calculadora de afinidad",
    },
    description: {
      key: "blocks.trainedInheritanceTreeParents",
      en: "Inheritance tree (trained, parents and grandparents) with the kinship points they share.",
      es: "Árbol de herencia (entrenada, progenitores y abuelos) con los puntos de parentesco que comparten.",
    },
    category: "interactive",
    defaultData: {
      datasetId: "",
      title: "",
      fields: {
        key: "slug",
        name: "name",
        image: "image",
        groups: "relations",
      },
      note: "",
    },
    fields: [
      {
        key: "datasetId",
        input: "remote-select",
        label: {
          key: "blocks.charactersDataset",
          en: "Characters dataset",
          es: "Dataset de personajes",
        },
        required: true,
        source: {
          endpoint: "/data-sets",
          listKey: "docs",
          valueKey: "id",
          labelKey: "name",
        },
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
        required: true,
      },
      {
        key: "description",
        input: "textarea",
        label: { key: "common.description", en: "Description", es: "Descripción" },
      },
      {
        key: "fields",
        input: "json",
        label: { key: "blocks.jsonFields", en: "Fields (JSON)", es: "Campos (JSON)" },
      },
      {
        key: "labels",
        input: "json",
        label: {
          key: "blocks.jsonTreeNames",
          en: "Tree names (JSON)",
          es: "Nombres del árbol (JSON)",
        },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
      },
    ],
  },
  {
    type: "dex",
    label: { key: "blocks.cardIndex", en: "Index with cards", es: "Índice con fichas" },
    description: {
      key: "blocks.filterableDatasetIndex",
      en: "Filterable index of a dataset with one card per row (like an Aniidex or a bestiary).",
      es: "Índice filtrable de un dataset con una ficha por fila (como un Aniidex o un bestiario).",
    },
    category: "interactive",
    defaultData: {
      datasetId: "",
      title: "",
      segment: "",
      fields: {
        key: "slug",
        name: "name",
        image: "image",
        number: "",
        total: "",
      },
      facets: [],
      stats: [],
      note: "",
    },
    fields: [
      {
        key: "datasetId",
        input: "remote-select",
        label: { key: "blocks.dataset", en: "Dataset", es: "Dataset" },
        required: true,
        source: {
          endpoint: "/data-sets",
          listKey: "docs",
          valueKey: "id",
          labelKey: "name",
        },
      },
      {
        key: "title",
        input: "text",
        label: { key: "blocks.title", en: "Title", es: "Título" },
        required: true,
        placeholder: { key: "blocks.aniidex", en: "Aniidex", es: "Aniidex" },
      },
      {
        key: "segment",
        input: "text",
        label: { key: "blocks.address", en: "Address", es: "Dirección" },
        placeholder: "aniidex",
        help: {
          en: "/<game>/<segment>. Letters, numbers and hyphens.",
          es: "/<game>/<segment>. Letters, numbers and hyphens.",
        },
      },
      {
        key: "description",
        input: "text",
        label: { key: "common.description", en: "Description", es: "Descripción" },
      },
      {
        key: "fields",
        input: "json",
        label: { key: "blocks.jsonFields", en: "Fields (JSON)", es: "Campos (JSON)" },
        required: true,
        help: {
          en: '{"key": "slug", "name": "name", "image": "image", "number": "entry", "total": "total"}',
          es: '{"key": "slug", "name": "name", "image": "image", "number": "entry", "total": "total"}',
        },
      },
      {
        key: "facets",
        input: "json",
        label: { key: "blocks.filtersJson", en: "Filters (JSON)", es: "Filtros (JSON)" },
        help: {
          key: "blocks.text6",
          en: '[{"field": "elements", "label": "Element", "datasetId": "<dataset with color and icon>"}]',
          es: '[{"field": "elements", "label": "Elemento", "datasetId": "<dataset con color e icono>"}]',
        },
      },
      {
        key: "stats",
        input: "json",
        label: { key: "blocks.statsJson", en: "Stats (JSON)", es: "Stats (JSON)" },
        help: {
          en: '[{"key": "hp", "label": "Health"}]',
          es: '[{"key": "hp", "label": "Health"}]',
        },
      },
      {
        key: "skills",
        input: "json",
        label: { key: "blocks.skillsJson", en: "Skills (JSON)", es: "Habilidades (JSON)" },
        help: {
          key: "blocks.datasetKeyAndGroupsOf",
          en: "Dataset, key and groups of row ids.",
          es: "Dataset, clave y grupos de ids de la fila.",
        },
      },
      {
        key: "trait",
        input: "json",
        label: { key: "blocks.traitJson", en: "Trait (JSON)", es: "Rasgo (JSON)" },
      },
      {
        key: "evolution",
        input: "json",
        label: {
          key: "blocks.evolutionLineJson",
          en: "Evolution line (JSON)",
          es: "Línea evolutiva (JSON)",
        },
      },
      {
        key: "chips",
        input: "json",
        label: { key: "blocks.listsJson", en: "Lists (JSON)", es: "Listas (JSON)" },
        help: {
          key: "blocks.text8",
          en: '[{"field": "habitats", "label": "Habitats", "tool": "map"}]',
          es: '[{"field": "habitats", "label": "Hábitats", "tool": "map"}]',
        },
      },
      {
        key: "news",
        input: "json",
        label: { key: "blocks.newsJson", en: "News (JSON)", es: "Noticias (JSON)" },
      },
      {
        key: "note",
        input: "text",
        label: { key: "blocks.note", en: "Note", es: "Nota" },
        help: {
          key: "blocks.whereDataComesFrom",
          en: "Where the data comes from.",
          es: "De dónde salen los datos.",
        },
      },
    ],
  },
  // ── Article blocks: the shared renderer draws them, a builder page cannot hold them ──
  {
    type: "spoiler",
    label: { en: "Spoiler", es: "Spoiler" },
    description: {
      en: "Text hidden until the reader opens it",
      es: "Texto oculto hasta que el lector lo abre",
    },
    category: "content",
    defaultData: {
      title: "Spoiler",
      content: "",
    },
    fields: [
      {
        key: "title",
        input: "text",
        label: { en: "Warning", es: "Aviso" },
        required: true,
        help: {
          en: "What shows while it is closed: «Ending spoiler».",
          es: "Lo que se ve cerrado: «Spoiler del final».",
        },
      },
      {
        key: "content",
        input: "textarea",
        label: { en: "Hidden text", es: "Texto oculto" },
        required: true,
        help: {
          en: "Plain text: each line is a paragraph.",
          es: "Texto plano: cada línea es un párrafo.",
        },
      },
    ],
  },
  {
    type: "bracket",
    label: { en: "Bracket", es: "Bracket" },
    description: {
      en: "A tournament's bracket, as a link to where it lives",
      es: "El cuadro de un torneo, como enlace a donde vive",
    },
    category: "interactive",
    defaultData: {
      title: "",
      url: "",
    },
    fields: [
      {
        key: "title",
        input: "text",
        label: { en: "Tournament", es: "Torneo" },
        required: true,
      },
      {
        key: "url",
        input: "url",
        label: { en: "Tournament page", es: "Página del torneo" },
        required: true,
      },
    ],
  },
  {
    type: "build",
    label: { en: "Saved build", es: "Build guardada" },
    description: {
      en: "One build from a planner, as a link to it",
      es: "Una build concreta del planificador, como enlace",
    },
    category: "interactive",
    defaultData: {
      title: "",
      url: "",
    },
    fields: [
      {
        key: "title",
        input: "text",
        label: { en: "Build name", es: "Nombre de la build" },
        required: true,
      },
      {
        key: "url",
        input: "url",
        label: { en: "Build link", es: "Enlace de la build" },
        required: true,
      },
    ],
  },
  {
    type: "paywall",
    label: { en: "Paywall", es: "Muro de pago" },
    description: {
      en: "What follows is only for readers with access",
      es: "Lo de abajo solo lo leen quienes tienen acceso",
    },
    category: "layout",
    defaultData: {},
    fields: [],
  },
];

const BY_TYPE = new Map(BLOCK_SPECS.map((spec) => [spec.type, spec]));

/** The declaration of one block type, or undefined when it has none. */
export function blockSpec(type: string): BlockSpec | undefined {
  return BY_TYPE.get(type);
}
