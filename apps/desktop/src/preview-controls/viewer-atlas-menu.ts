import tokens from "../styles/codex-tokens.css" with { type: "text" };
import menuStyles from "../components/ui/dropdown-menu.css" with { type: "text" };
import popoverStyles from "../components/ui/popover-surface.css" with { type: "text" };
import buttonStyles from "../components/ui/button.atlas.css" with { type: "text" };
import buttonBehavior from "../components/ui/button.css" with { type: "text" };
import loadingStyles from "../components/ui/loading-indicator.atlas.css" with { type: "text" };
import sliderStyles from "../components/ui/slider.atlas.css" with { type: "text" };
import segmentedStyles from "../components/ui/segmented-control.css" with { type: "text" };
import commandStyles from "../components/ui/command.atlas.css" with { type: "text" };
import selectStyles from "../components/ui/select.atlas.css" with { type: "text" };
import selectMenuStyles from "../components/ui/select-menu.atlas.css" with { type: "text" };
import selectBehavior from "../components/ui/select.css" with { type: "text" };
import paletteStyles from "../components/ui/color-palette.css" with { type: "text" };
import selectionBehavior from "./viewer-selection-controls.css" with { type: "text" };
import selectionToolbar from "./viewer-selection-toolbar.css" with { type: "text" };
import viewportToolbar from "./viewer-viewport-toolbar.css" with { type: "text" };
import tooltipStyles from "../components/ui/tooltip.css" with { type: "text" };
import { buttonPressScale } from "../components/ui/button-press-scale";
import behavior from "./viewer-atlas-menu.css" with { type: "text" };
import { buildCodexThemeVariables, codexThemeFromTokens, type CodexThemeTokens } from "../lib/codex-theme";

type ThemeTokens = Partial<Record<"light" | "dark", CodexThemeTokens>>;

// The standalone viewer has no Tailwind layers or shell stylesheet. Scope the
// original tokens to the popup and use the same Menu stylesheet, unlayered.
// Keeping it in the existing controls bundle avoids new runtime asset URLs.
// Preserve block boundaries: styles can contain media rules and keyframes after
// their component layer. Removing the last brace would leave those blocks open
// and make the browser discard subsequent button and tooltip rules.
const source = String(tokens).replaceAll(".app-shell", ".buret-atlas-surface")
  + behavior
  + [popoverStyles, menuStyles, segmentedStyles, paletteStyles, buttonStyles, buttonBehavior,
    loadingStyles, sliderStyles, commandStyles, selectStyles, selectMenuStyles, selectBehavior,
    tooltipStyles].map(css => String(css)
    .replaceAll("@layer theme, base, components, utilities;", "")
    .replaceAll("@layer components {", "@media all {")).join("\n")
  + selectionBehavior + selectionToolbar + viewportToolbar;

export function styleViewerButton(button: HTMLButtonElement, themeTokens: ThemeTokens | undefined, mode: "light" | "dark") {
  if (!button.classList.contains("atlas-button")) {
    button.classList.add("atlas-button");
    button.addEventListener("pointerenter", () => {
      button.style.setProperty("--scale", String(buttonPressScale(button.offsetWidth)));
    });
  }
  styleViewerSurface(button, themeTokens, mode);
  button.toggleAttribute("data-disabled", button.disabled);
}

export function styleViewerMenu(menu: HTMLElement, themeTokens: ThemeTokens | undefined, mode: "light" | "dark") {
  menu.classList.add("buret-atlas-menu", "atlas-menu-content");
  styleViewerSurface(menu, themeTokens, mode);
}

export function styleViewerPopover(popover: HTMLElement, themeTokens: ThemeTokens | undefined, mode: "light" | "dark") {
  popover.classList.add("atlas-popover-surface");
  styleViewerSurface(popover, themeTokens, mode);
}

export function moveViewerMenuFocus(menu: HTMLElement, event: KeyboardEvent) {
  const active = menu.ownerDocument.activeElement as HTMLElement;
  const group = active?.closest<HTMLDetailsElement>('details');
  if (group && menu.contains(group)) {
    if (event.key === 'ArrowRight' && active.tagName === 'SUMMARY') {
      event.preventDefault();
      group.open = true;
      active.setAttribute('aria-expanded', 'true');
      group.querySelector<HTMLElement>('[role="menuitemradio"]')?.focus();
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      group.open = false;
      const summary = group.querySelector('summary');
      summary?.setAttribute('aria-expanded', 'false');
      summary?.focus();
      return;
    }
  }
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)'))
    .filter(item => !item.parentElement?.closest('[role="menu"]') || item.parentElement.closest('[role="menu"]') === menu)
    .filter(item => !item.closest('details:not([open])') || item.tagName === 'SUMMARY');
  if (!items.length) return;
  const current = items.indexOf(active);
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : event.key === "ArrowDown" ? (current + 1) % items.length
    : event.key === "ArrowUp" ? (current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length) : -1;
  if (next < 0) return;
  event.preventDefault();
  items.forEach((item, index) => { item.tabIndex = index === next ? 0 : -1; });
  items[next].focus();
}

export function styleViewerSurface(menu: HTMLElement, themeTokens: ThemeTokens | undefined, mode: "light" | "dark") {
  const document = menu.ownerDocument;
  if (!document.getElementById("buret-atlas-menu-styles")) {
    const style = document.createElement("style");
    style.id = "buret-atlas-menu-styles";
    style.textContent = source;
    document.head.appendChild(style);
  }
  menu.classList.add("buret-atlas-surface");
  menu.dataset.effectiveTheme = mode;
  const variables = buildCodexThemeVariables(codexThemeFromTokens(themeTokens?.[mode], mode), mode);
  for (const [name, value] of Object.entries(variables)) menu.style.setProperty(name, value);
}
