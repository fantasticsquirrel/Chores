import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "iframe",
  "object",
  "embed",
  "audio[controls]",
  "video[controls]",
  "[contenteditable]:not([contenteditable='false'])",
  "[tabindex]",
].join(",");

type DialogLayer = {
  active: boolean;
  lastFocusedWithin: HTMLElement | null;
  parent: DialogLayer | null;
  restoreFocus: HTMLElement | null;
  root: HTMLElement;
};

const dialogLayers: DialogLayer[] = [];

function topDialogLayer(): DialogLayer | null {
  for (let index = dialogLayers.length - 1; index >= 0; index -= 1) {
    const layer = dialogLayers[index];
    if (layer.active && layer.root.isConnected) return layer;
  }
  return null;
}

function isVisible(element: HTMLElement): boolean {
  for (
    let current: HTMLElement | null = element;
    current;
    current = current.parentElement
  ) {
    if (
      current.hidden ||
      current.hasAttribute("inert") ||
      current.getAttribute("aria-hidden") === "true"
    ) {
      return false;
    }
    const style = window.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden") return false;
    if (current instanceof HTMLDetailsElement && !current.open) {
      const summary = [...current.children].find(
        (child) => child instanceof HTMLElement && child.tagName === "SUMMARY",
      );
      if (!(summary instanceof HTMLElement) || !summary.contains(element)) {
        return false;
      }
    }
  }
  return true;
}

function isEligible(element: HTMLElement): boolean {
  if (
    element.matches(":disabled") ||
    (element instanceof HTMLInputElement && element.type === "hidden") ||
    (element.hasAttribute("tabindex") && element.tabIndex < 0)
  ) {
    return false;
  }
  return isVisible(element);
}

function focusableElements(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    isEligible,
  );
}

function focusWithin(layer: DialogLayer): void {
  (focusableElements(layer.root)[0] ?? layer.root).focus();
}

function isInsideClosedLayer(
  element: HTMLElement,
  layer: DialogLayer,
): boolean {
  for (
    let current: DialogLayer | null = layer;
    current;
    current = current.parent
  ) {
    if (!current.active && current.root.contains(element)) return true;
  }
  return false;
}

function restoreAfterClose(layer: DialogLayer): void {
  const survivingLayer = topDialogLayer();
  if (survivingLayer) {
    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLElement &&
      survivingLayer.root.contains(activeElement)
    ) {
      return;
    }
    if (
      layer.restoreFocus?.isConnected &&
      survivingLayer.root.contains(layer.restoreFocus) &&
      isEligible(layer.restoreFocus)
    ) {
      layer.restoreFocus.focus();
      return;
    }
    focusWithin(survivingLayer);
    return;
  }

  for (
    let current: DialogLayer | null = layer;
    current;
    current = current.parent
  ) {
    const candidate = current.restoreFocus;
    if (
      candidate?.isConnected &&
      !isInsideClosedLayer(candidate, layer) &&
      isEligible(candidate)
    ) {
      candidate.focus();
      return;
    }
  }
}

export function useCalendarDialogFocus(
  dialogRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const root = dialogRef.current;
    if (!root) return;
    return attachDialogFocus(
      root,
      () => closeRef.current(),
      initialFocusRef?.current,
    );
  }, [dialogRef, initialFocusRef]);
}

function attachDialogFocus(
  root: HTMLElement,
  close: () => void,
  initialFocus: HTMLElement | null | undefined,
): () => void {
  const parent = topDialogLayer();
  const activeElement =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const activeParentOpener =
    parent &&
    activeElement &&
    activeElement !== parent.root &&
    parent.root.contains(activeElement)
      ? activeElement
      : null;
  const layer: DialogLayer = {
    active: true,
    lastFocusedWithin: null,
    parent,
    restoreFocus:
      activeParentOpener ?? parent?.lastFocusedWithin ?? activeElement,
    root,
  };
  dialogLayers.push(layer);

  const focusable = focusableElements(root);
  if (initialFocus && focusable.includes(initialFocus)) initialFocus.focus();
  else (focusable[0] ?? root).focus();
  if (
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== root &&
    root.contains(document.activeElement) &&
    isEligible(document.activeElement)
  ) {
    layer.lastFocusedWithin = document.activeElement;
  }

  function onFocusIn(event: FocusEvent): void {
    if (event.target instanceof HTMLElement && root.contains(event.target)) {
      if (event.target !== root && isEligible(event.target)) {
        layer.lastFocusedWithin = event.target;
      }
      return;
    }
    if (
      topDialogLayer() === layer &&
      event.target instanceof Node &&
      !root.contains(event.target)
    ) {
      focusWithin(layer);
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (topDialogLayer() !== layer) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "Tab") return;

    const elements = focusableElements(root);
    const first = elements[0];
    const last = elements[elements.length - 1];
    const activeElement = document.activeElement;
    if (!first || !last) {
      event.preventDefault();
      root.focus();
    } else if (
      event.shiftKey &&
      (activeElement === first ||
        activeElement === root ||
        !root.contains(activeElement))
    ) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (activeElement === last ||
        activeElement === root ||
        !root.contains(activeElement))
    ) {
      event.preventDefault();
      first.focus();
    }
  }

  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("keydown", onKeyDown, true);
    layer.active = false;
    const index = dialogLayers.indexOf(layer);
    if (index >= 0) dialogLayers.splice(index, 1);
    restoreAfterClose(layer);
  };
}
