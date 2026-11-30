/**
 * Elements of the core that a kon's own view can use (admin views are Web Components).
 *
 *   <kitsuden-list kon="kon-broadcast" table="broadcast_games"></kitsuden-list>
 *
 * The core's list of a kon table: the same one as a grid tab (filters, search, saved
 * views, bulk actions, the row menu and the side panel), so a kon's view does not write its
 * own table. Attributes: `kon`, `table`, and optionally `label` (the list's name) and
 * `page-size`. A view checks it is there with `customElements.get("kitsuden-list")`.
 *
 * It draws in a Shadow DOM of its own, with the panel's stylesheets copied in: inside the
 * kon's Shadow DOM the panel's styles do not reach, and its theme variables do (they are
 * inherited). One list per view: its filters live in the address, like every list's.
 */
import { mount, unmount } from "svelte";

import KonList from "$lib/components/list/KonList.svelte";

/** The panel's stylesheets, copied into a shadow root (the theme comes through variables). */
function adoptPanelStyles(root: ShadowRoot): void {
  for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    root.append(node.cloneNode(true));
  }
}

class KitsudenListElement extends HTMLElement {
  static observedAttributes = ["kon", "table", "label", "page-size"];
  #instance: Record<string, unknown> | null = null;
  #target: HTMLElement | null = null;

  connectedCallback(): void {
    if (!this.shadowRoot) {
      const root = this.attachShadow({ mode: "open" });
      adoptPanelStyles(root);
      this.#target = document.createElement("div");
      root.append(this.#target);
    }
    this.#render();
  }

  disconnectedCallback(): void {
    if (this.#instance) void unmount(this.#instance);
    this.#instance = null;
  }

  attributeChangedCallback(): void {
    if (this.isConnected && this.#target) this.#render();
  }

  #render(): void {
    const kon = this.getAttribute("kon");
    const table = this.getAttribute("table");
    if (this.#instance) void unmount(this.#instance);
    this.#instance = null;
    if (!kon || !table || !this.#target) return;
    const pageSize = Number(this.getAttribute("page-size")) || undefined;
    this.#instance = mount(KonList, {
      target: this.#target,
      props: {
        kon,
        table,
        label: this.getAttribute("label") ?? undefined,
        ...(pageSize ? { pageSize } : {}),
      },
    });
  }
}

/** Defines the core's elements once (the panel calls it when it starts). */
export function defineKonElements(): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("kitsuden-list")) {
    customElements.define("kitsuden-list", KitsudenListElement);
  }
}
