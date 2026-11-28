export interface Shortcut {
  // Matched against KeyboardEvent.key, or .code when set. Use code for Alt
  // shortcuts: on macOS Option changes the produced character.
  key?: string;
  code?: string;
  altKey?: boolean;
  action: () => void;
}

export function matchShortcut(
  e: Pick<KeyboardEvent, "key" | "code" | "altKey" | "ctrlKey" | "metaKey">,
  shortcuts: Shortcut[],
): Shortcut | undefined {
  // Leave Ctrl/Cmd combinations (copy, save, browser zoom...) to the browser.
  if (e.ctrlKey || e.metaKey) return undefined;
  return shortcuts.find(
    (s) =>
      (s.code !== undefined ? e.code === s.code : e.key === s.key) &&
      !!s.altKey === e.altKey,
  );
}

export function shortcuts(node: HTMLElement, shortcuts: Shortcut[]) {
  function handleKeydown(e: KeyboardEvent) {
    // Don't trigger shortcuts when typing in input fields
    const target = e.target as HTMLElement;
    if (
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT"
    ) {
      return;
    }

    // Don't trigger on export dialog
    if (document.querySelector("[data-dialog-overlay]")) {
      return;
    }

    const s = matchShortcut(e, shortcuts);
    if (s) {
      e.preventDefault();
      s.action();
    }
  }

  window.addEventListener("keydown", handleKeydown);

  return {
    destroy() {
      window.removeEventListener("keydown", handleKeydown);
    },
    update(newShortcuts: Shortcut[]) {
      shortcuts = newShortcuts;
    },
  };
}
