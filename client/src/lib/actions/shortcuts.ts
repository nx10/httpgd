export interface Shortcut {
  key: string;
  // Physical key, used only when the pressed key does not produce a plain
  // letter: macOS Option turns Alt+D into a symbol. Layouts that put the
  // letter elsewhere still match by key.
  code?: string;
  altKey?: boolean;
  action: () => void;
}

const PLAIN_LETTER = /^[a-z]$/i;

export function matchShortcut(
  e: Pick<KeyboardEvent, "key" | "code" | "altKey" | "ctrlKey" | "metaKey">,
  shortcuts: Shortcut[],
): Shortcut | undefined {
  // Leave Ctrl/Cmd combinations (copy, save, browser zoom...) to the browser.
  if (e.ctrlKey || e.metaKey) return undefined;
  // Caps Lock or Shift turn "d" into "D".
  const key = PLAIN_LETTER.test(e.key) ? e.key.toLowerCase() : e.key;
  return shortcuts.find(
    (s) =>
      (key === s.key ||
        (s.code !== undefined &&
          !PLAIN_LETTER.test(e.key) &&
          e.code === s.code)) &&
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
