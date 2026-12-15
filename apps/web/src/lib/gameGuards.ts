const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"], [contenteditable=""]';

function isEditableTarget(target: EventTarget | null): boolean {
  const element = target instanceof Element ? target : null;
  return Boolean(element?.closest(EDITABLE_SELECTOR));
}

/**
 * Suppress browser page affordances (selection, long-press callouts, context
 * menus, image dragging, drag-and-drop and pinch gestures) so the shell behaves
 * like a native game. Text editing inside form controls keeps native behavior.
 */
export function installGameInputGuards(): () => void {
  const preventUnlessEditable = (event: Event) => {
    if (!isEditableTarget(event.target)) event.preventDefault();
  };
  const preventAlways = (event: Event) => {
    event.preventDefault();
  };

  const listeners: Array<[string, EventListener]> = [
    ['selectstart', preventUnlessEditable],
    ['contextmenu', preventUnlessEditable],
    ['dragstart', preventAlways],
    ['dragover', preventAlways],
    ['drop', preventAlways],
    ['gesturestart', preventAlways],
    ['gesturechange', preventAlways],
  ];

  for (const [type, listener] of listeners) {
    document.addEventListener(type, listener, { passive: false });
  }

  return () => {
    for (const [type, listener] of listeners) {
      document.removeEventListener(type, listener);
    }
  };
}
