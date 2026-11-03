import { createContext } from "react";

import { isElementOfAnyWindow } from "../../lib/ownerWindow";

/**
 * True for a thread kept mounted under Settings or Usage, shown in an unfocused split pane, or
 * shown as a side chat in its parent's panel; its global shortcuts and listeners stand down. A
 * thread pop-out is in the front of its own window, so it is not one: its listeners go on that
 * window.
 */
export const BackgroundThreadContext = createContext(false);

/** True only for a thread kept mounted out of sight under Settings or Usage. */
export const HiddenThreadContext = createContext(false);

/** Whether `target` sits in a side chat, an unfocused split pane, or a thread under Settings. */
export function isInBackgroundThreadView(target: EventTarget | null): boolean {
  return (
    isElementOfAnyWindow(target) &&
    target.closest("[data-side-chat-pane], [data-background-thread-view]") !== null
  );
}
