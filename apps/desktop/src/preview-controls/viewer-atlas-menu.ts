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

export interface SubmenuRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface SubmenuSize {
  width: number;
  height: number;
}

export interface SubmenuPlacementOptions {
  preferSide?: "left" | "right";
  gap?: number;
  margin?: number;
  alignOffset?: number;
  minSideWidth?: number;
}

export interface SubmenuPlacement {
  left: number;
  top: number;
  side: "left" | "right" | "below" | "above";
  maxWidth: number | null;
  maxHeight: number | null;
}

export function placeViewerSubmenu(
  parentRect: SubmenuRect,
  triggerRect: SubmenuRect,
  panel: SubmenuSize,
  viewport: SubmenuSize,
  options: SubmenuPlacementOptions = {},
): SubmenuPlacement {
  const gap = Math.max(0, Math.ceil(options.gap ?? 6));
  const margin = Math.max(0, Math.ceil(options.margin ?? 6));
  const alignOffset = options.alignOffset ?? -4;
  const minSideWidth = Math.max(1, Math.ceil(options.minSideWidth ?? 72));
  const preferSide = options.preferSide ?? "right";

  const viewWidth = Math.max(1, Math.floor(viewport.width));
  const viewHeight = Math.max(1, Math.floor(viewport.height));
  const parentLeft = Math.floor(parentRect.left);
  const parentRight = Math.ceil(parentRect.right);
  const parentTop = Math.floor(parentRect.top);
  const parentBottom = Math.ceil(parentRect.bottom ?? parentRect.top);
  const panelWidth = Math.max(0, Math.ceil(panel.width));
  const panelHeight = Math.max(0, Math.ceil(panel.height));

  const roomLeft = Math.max(0, parentLeft - gap - margin);
  const roomRight = Math.max(0, viewWidth - margin - (parentRight + gap));
  const availHeight = Math.max(1, viewHeight - margin * 2);
  const clampSideTop = () => {
    const effectiveHeight = Math.min(panelHeight, availHeight);
    const idealTop = Math.round(triggerRect.top + alignOffset);
    return {
      top: Math.max(margin, Math.min(idealTop, viewHeight - margin - effectiveHeight)),
      maxHeight: panelHeight > availHeight ? availHeight : null,
    };
  };

  const tryHorizontal = (side: "left" | "right"): SubmenuPlacement | null => {
    if (side === "left" && roomLeft >= panelWidth) {
      return { left: parentLeft - gap - panelWidth, side, maxWidth: null, ...clampSideTop() };
    }
    if (side === "right" && roomRight >= panelWidth) {
      return { left: parentRight + gap, side, maxWidth: null, ...clampSideTop() };
    }
    return null;
  };

  const oppositeSide: "left" | "right" = preferSide === "left" ? "right" : "left";
  const direct = tryHorizontal(preferSide) ?? tryHorizontal(oppositeSide);
  if (direct) return direct;

  const bestSide: "left" | "right" = roomLeft >= roomRight ? "left" : "right";
  const bestRoom = Math.max(roomLeft, roomRight);
  if (bestRoom >= minSideWidth) {
    const left = bestSide === "left" ? parentLeft - gap - bestRoom : parentRight + gap;
    return { left, side: bestSide, maxWidth: bestRoom, ...clampSideTop() };
  }

  const roomBelow = Math.max(0, viewHeight - margin - (parentBottom + gap));
  const roomAbove = Math.max(0, parentTop - gap - margin);
  const availWidth = Math.max(1, viewWidth - margin * 2);
  const effectiveWidth = Math.min(panelWidth, availWidth);
  const maxWidth = panelWidth > availWidth ? availWidth : null;
  const left = Math.max(margin, Math.min(Math.round(parentRect.left), viewWidth - margin - effectiveWidth));

  if (roomBelow >= roomAbove) {
    return {
      left,
      top: parentBottom + gap,
      side: "below",
      maxWidth,
      maxHeight: Math.max(1, roomBelow),
    };
  }
  const effectiveHeight = Math.min(panelHeight, roomAbove);
  return {
    left,
    top: Math.max(margin, parentTop - gap - effectiveHeight),
    side: "above",
    maxWidth,
    maxHeight: Math.max(1, roomAbove),
  };
}

function conservativeMenuRect(element: HTMLElement): SubmenuRect {
  const rect = element.getBoundingClientRect();
  const styleLeft = Number.parseFloat(element.style.left);
  const styleTop = Number.parseFloat(element.style.top);
  if (Number.isFinite(styleLeft) && Number.isFinite(styleTop) && element.offsetWidth > 0 && element.offsetHeight > 0) {
    const computed = element.ownerDocument.defaultView?.getComputedStyle?.(element);
    const marginLeft = Number.parseFloat(computed?.marginLeft ?? "0") || 0;
    const marginTop = Number.parseFloat(computed?.marginTop ?? "0") || 0;
    const settledLeft = styleLeft + marginLeft;
    const settledTop = styleTop + marginTop;
    const settledRight = settledLeft + element.offsetWidth;
    const settledBottom = settledTop + element.offsetHeight;
    if (rect.width > 0 && rect.height > 0) {
      return {
        left: Math.min(rect.left, settledLeft),
        right: Math.max(rect.right, settledRight),
        top: Math.min(rect.top, settledTop),
        bottom: Math.max(rect.bottom, settledBottom),
      };
    }
    return { left: settledLeft, right: settledRight, top: settledTop, bottom: settledBottom };
  }
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
}

export function positionViewerSubmenu(
  submenu: HTMLElement,
  parentMenu: HTMLElement,
  trigger: HTMLElement,
  options: SubmenuPlacementOptions = {},
): SubmenuPlacement {
  submenu.style.maxWidth = "";
  submenu.style.maxHeight = "";
  const view = submenu.ownerDocument.defaultView;
  const parentRect = conservativeMenuRect(parentMenu);
  const triggerRect = trigger.getBoundingClientRect();
  const submenuRect = submenu.getBoundingClientRect();
  const panel: SubmenuSize = {
    width: submenuRect.width > 0 ? submenuRect.width : submenu.offsetWidth,
    height: submenuRect.height > 0 ? submenuRect.height : submenu.offsetHeight,
  };
  const viewport: SubmenuSize = {
    width: view?.innerWidth ?? 0,
    height: view?.innerHeight ?? 0,
  };
  const placement = placeViewerSubmenu(parentRect, triggerRect, panel, viewport, options);
  submenu.style.left = `${placement.left}px`;
  submenu.style.top = `${placement.top}px`;
  submenu.style.maxWidth = placement.maxWidth !== null ? `${placement.maxWidth}px` : "";
  submenu.style.maxHeight = placement.maxHeight !== null ? `${placement.maxHeight}px` : "";
  submenu.dataset.side = placement.side;
  return placement;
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
