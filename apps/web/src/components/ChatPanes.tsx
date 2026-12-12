import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useShallow } from "zustand/react/shallow";
import {
  type CSSProperties,
  type FocusEvent,
  Fragment,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  fitChatPaneGrid,
  isChatSplitOpen,
  layoutWithPendingBeside,
  resolveChatPanes,
  SINGLE_CHAT_PANE_LAYOUT,
  useChatPanesStore,
  type ChatPaneDirection,
  type ChatPaneGrid,
  type ResolvedChatPane,
} from "../chatPanesStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { useQuietThreadShell } from "../state/entities";
import { ComposerHandleContext, useComposerHandleContext } from "../composerHandleContext";
import { useResizeDrag } from "../hooks/useResizeDrag";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import {
  buildDraftThreadRouteParams,
  buildThreadRouteParams,
  isThreadRoutePathname,
  type ThreadRouteTarget,
} from "../threadRoutes";
import { ChatPaneContext, type ChatPaneContextValue } from "./chat/chatPane";
import { resolveThreadStatusPill, type ThreadStatusPill } from "./Sidebar.logic";
import { ThreadRouteContent } from "./ThreadRouteView";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";

const CHAT_PANE_SPLIT_PROPERTY = "--chat-pane-split";
/** Below this, a pane's composer controls overflow; matches the preview panel's sibling column. */
const CHAT_PANE_MIN_WIDTH = 360;
const CHAT_PANE_MIN_HEIGHT = 240;
const CHAT_PANE_KEYBOARD_STEP = 0.05;
/** Room for the chat column and the right panel beside it at their 360px minimums. */
const CHAT_PANE_INLINE_RIGHT_PANEL_MIN_WIDTH = 720;
const KEYBOARD_FOCUS = "keyboard";

interface WindowEdges {
  readonly top: boolean;
  readonly left: boolean;
  readonly right: boolean;
}
const ALL_WINDOW_EDGES: WindowEdges = { top: true, left: true, right: true };

/** Threads side by side. The route shows the focused pane, so focusing a pane navigates to it. */
export function ChatPanes({
  routeTarget,
  background,
}: {
  routeTarget: ThreadRouteTarget;
  background: boolean;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const storedLayout = useChatPanesStore((state) => state.layout);
  const pendingBeside = useChatPanesStore((state) => state.pendingBeside);
  const maximized = useChatPanesStore((state) => state.maximized);
  // A new thread opened beside shows in its own pane from its first render, before the commit.
  const layout = layoutWithPendingBeside(storedLayout, pendingBeside, routeTarget);
  const panes = resolveChatPanes(layout, routeTarget);
  const paneThreadKeys = useComposerDraftStore(
    useShallow((store) => panes.map((pane) => paneThreadKey(pane.target, store))),
  );
  const splitOpen = isChatSplitOpen(layout);
  const vertical = layout.direction === "column";
  const minPaneSize = vertical ? CHAT_PANE_MIN_HEIGHT : CHAT_PANE_MIN_WIDTH;
  const paneCount = panes.length;
  // Too small for every pane: only the focused one renders, and the split returns with room.
  // The store holds it so notifications treat the hidden panes' threads as not visible.
  const [grid, setGrid] = useState<ChatPaneGrid | null>(SINGLE_PANE_GRID);
  const observeContainer = (container: HTMLDivElement) => {
    const measure = () => {
      const next =
        paneCount < 2
          ? SINGLE_PANE_GRID
          : fitChatPaneGrid({
              count: paneCount,
              direction: layout.direction,
              width: container.clientWidth,
              height: container.clientHeight,
              minWidth: CHAT_PANE_MIN_WIDTH,
              minHeight: CHAT_PANE_MIN_HEIGHT,
            });
      setGrid((previous) => (sameGrid(previous, next) ? previous : next));
      useChatPanesStore.getState().setSplitFits(next !== null);
    };
    measure();
    return observeResize(container, measure);
  };
  const alone = !splitOpen || grid === null || maximized;
  // Two panes keep the draggable divider; three or four share the area evenly.
  const paneGrid = alone || paneCount < 3 ? null : grid;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the routed thread into the persisted pane layout
  useEffect(() => {
    if (!background) useChatPanesStore.getState().commit(routeTarget);
  }, [background, routeTarget]);
  const activePaneId = panes.find((pane) => pane.active)?.id ?? null;
  // Which pane the user is moving into: the one pressed last, or any pane after Tab or F6.
  const focusIntentRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listeners that record whether the user, not code, is moving focus
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      focusIntentRef.current = event.key === "Tab" || event.key === "F6" ? KEYBOARD_FOCUS : null;
    };
    const onPointerDown = (event: PointerEvent) => {
      focusIntentRef.current =
        event.target instanceof Element
          ? (event.target.closest<HTMLElement>("[data-chat-pane]")?.dataset.chatPane ?? null)
          : null;
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases DOM focus left in a pane that the route just unfocused
  useEffect(() => {
    // Focus moved by the sidebar, palette or a shortcut can leave a terminal or composer in the
    // other pane focused, where keystrokes would keep landing.
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement)) return;
    const focusedPane = focused.closest<HTMLElement>("[data-chat-pane]");
    if (focusedPane && focusedPane.dataset.chatPane !== activePaneId) focused.blur();
  }, [activePaneId]);

  const focusPane = (target: ThreadRouteTarget) => {
    // A pointerdown and the focus it causes both land here before the route re-renders.
    if (isRouteFor(router.latestLocation.pathname, target)) return;
    void (target.kind === "server"
      ? navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(target.threadRef),
        })
      : navigate({ to: "/draft/$draftId", params: buildDraftThreadRouteParams(target.draftId) }));
  };
  const closePane = (paneId: string) => {
    const focusTarget = useChatPanesStore.getState().closePane(paneId);
    if (focusTarget) focusPane(focusTarget);
  };

  return (
    <SidebarInset
      className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh"
      inert={background}
      data-background-thread-view={background || undefined}
    >
      <div
        ref={observeContainer}
        className={cn(
          "min-h-0 min-w-0 flex-1",
          paneGrid ? "grid gap-px bg-border" : cn("flex", vertical ? "flex-col" : "flex-row"),
        )}
        style={
          paneGrid
            ? {
                gridTemplateColumns: `repeat(${paneGrid.columns}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${paneGrid.rows}, minmax(0, 1fr))`,
              }
            : ({ "--chat-pane-split": layout.ratio } as CSSProperties)
        }
      >
        {panes.map((pane, index) => {
          if (alone && !pane.active) return null;
          const columns = alone ? 1 : (grid?.columns ?? 1);
          // An odd pane out in a wrapped grid takes the rest of its row.
          const span =
            paneGrid && index === paneCount - 1 && paneCount % columns !== 0
              ? columns - (paneCount % columns) + 1
              : 1;
          const column = index % columns;
          const edges = alone
            ? ALL_WINDOW_EDGES
            : {
                top: index < columns,
                left: column === 0,
                right: column + span === columns,
              };
          return (
            <Fragment key={pane.id}>
              {index > 0 && !alone && !paneGrid ? (
                <ChatPaneDivider
                  vertical={vertical}
                  minPaneSize={minPaneSize}
                  ratio={layout.ratio}
                />
              ) : null}
              <ChatPane
                pane={pane}
                inSplit={splitOpen}
                sized={index === 0 && !alone && !paneGrid}
                gridSpan={paneGrid ? span : null}
                vertical={vertical}
                alone={alone}
                edges={edges}
                background={background}
                onFocus={() => focusPane(pane.target)}
                focusIntentRef={focusIntentRef}
                direction={layout.direction}
                threadKey={paneThreadKeys[index] ?? null}
                hostsHiddenTerminals={alone || index === 0}
                otherPaneThreadKeys={
                  alone
                    ? ""
                    : paneThreadKeys
                        .filter((key, keyIndex) => keyIndex !== index && key !== null)
                        .join("\n")
                }
                onClose={() => closePane(pane.id)}
              />
            </Fragment>
          );
        })}
      </div>
    </SidebarInset>
  );
}

const SINGLE_PANE_GRID: ChatPaneGrid = { columns: 1, rows: 1 };

function sameGrid(left: ChatPaneGrid | null, right: ChatPaneGrid | null): boolean {
  return left?.columns === right?.columns && left?.rows === right?.rows;
}

function paneThreadKey(
  target: ThreadRouteTarget,
  drafts: Pick<ReturnType<typeof useComposerDraftStore.getState>, "getDraftSession">,
): string | null {
  if (target.kind === "server") return scopedThreadKey(target.threadRef);
  const session = drafts.getDraftSession(target.draftId);
  return session ? scopedThreadKey(scopeThreadRef(session.environmentId, session.threadId)) : null;
}

/**
 * Window chrome (traffic lights, native title bar controls) sits only at the window's edges, so a
 * pane away from an edge drops the inset that edge reserves.
 */
function windowEdgeStyle(edges: WindowEdges): CSSProperties {
  return {
    ...(edges.right
      ? {}
      : { "--workspace-controls-right": "0.75rem", "--workspace-native-controls-inset": "0px" }),
    ...(edges.top ? {} : { "--workspace-controls-top": "0px" }),
    ...(edges.top && edges.left
      ? {}
      : { "--workspace-titlebar-content-left": "var(--workspace-gutter)" }),
  } as CSSProperties;
}

function isRouteFor(pathname: string, target: ThreadRouteTarget): boolean {
  return target.kind === "server"
    ? isThreadRoutePathname(pathname, target.threadRef)
    : pathname.replace(/\/$/, "") === `/draft/${target.draftId}`;
}

/**
 * Drags the first pane's size and writes the ratio straight to the container while dragging, so
 * neither pane re-renders until the drag commits.
 */
function ChatPaneDivider({
  vertical,
  minPaneSize,
  ratio,
}: {
  vertical: boolean;
  minPaneSize: number;
  ratio: number;
}) {
  const gt = useGT();
  const setRatio = useChatPanesStore((state) => state.setRatio);
  const {
    cancel: _cancel,
    refresh: _refresh,
    ...dragHandlers
  } = useResizeDrag<HTMLDivElement>((event) => {
    const container = event.currentTarget.parentElement;
    const firstPane = container?.firstElementChild;
    if (!container || !(firstPane instanceof HTMLElement)) return null;
    const total = vertical ? container.clientHeight : container.clientWidth;
    const writeRatio = (value: number) =>
      container.style.setProperty(CHAT_PANE_SPLIT_PROPERTY, String(value));
    return {
      width: vertical ? firstPane.offsetHeight : firstPane.offsetWidth,
      edge: vertical ? "bottom" : "right",
      bounds: { min: minPaneSize, max: Math.max(minPaneSize, total - minPaneSize) },
      resize(size) {
        writeRatio(size / total);
        return size;
      },
      finish(size, moved) {
        if (moved) setRatio(size / total);
        else writeRatio(ratio);
      },
      cleanup(committed) {
        if (!committed) writeRatio(ratio);
      },
    };
  });
  const nudge = (direction: -1 | 1) => setRatio(ratio + direction * CHAT_PANE_KEYBOARD_STEP);
  return (
    <div
      {...dragHandlers}
      role="separator"
      tabIndex={0}
      aria-label={gt`Resize panes`}
      aria-orientation={vertical ? "horizontal" : "vertical"}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn(
        "relative z-10 shrink-0 bg-border outline-none transition-colors duration-150 select-none",
        "hover:bg-primary/60 focus-visible:bg-primary/60 active:bg-primary/60",
        "before:absolute before:content-['']",
        vertical
          ? "h-px w-full cursor-row-resize before:inset-x-0 before:-top-1 before:h-2"
          : "h-full w-px cursor-col-resize before:inset-y-0 before:-left-1 before:w-2",
      )}
      onDoubleClick={() => setRatio(SINGLE_CHAT_PANE_LAYOUT.ratio)}
      onKeyDown={(event) => {
        const back = vertical ? "ArrowUp" : "ArrowLeft";
        const forward = vertical ? "ArrowDown" : "ArrowRight";
        if (event.key !== back && event.key !== forward) return;
        event.preventDefault();
        nudge(event.key === back ? -1 : 1);
      }}
    />
  );
}

function ChatPane({
  pane,
  inSplit,
  sized,
  gridSpan,
  vertical,
  alone,
  edges,
  background,
  direction,
  threadKey,
  hostsHiddenTerminals,
  otherPaneThreadKeys,
  onClose,
  onFocus,
  focusIntentRef,
}: {
  pane: ResolvedChatPane;
  /** False for the one pane outside a split, which behaves like a plain thread view. */
  inSplit: boolean;
  /** The first pane takes the split ratio; the second fills the rest. */
  sized: boolean;
  /** Columns a grid cell spans, or null outside a grid of three or four panes. */
  gridSpan: number | null;
  vertical: boolean;
  /** The only pane rendered, because the window cannot fit the split. */
  alone: boolean;
  edges: WindowEdges;
  background: boolean;
  direction: ChatPaneDirection;
  threadKey: string | null;
  hostsHiddenTerminals: boolean;
  /** Newline-joined, so an unchanged set keeps the context value and spares ChatView a render. */
  otherPaneThreadKeys: string;
  onClose: () => void;
  onFocus: () => void;
  focusIntentRef: RefObject<string | null>;
}) {
  const composerHandle = useComposerHandleContext();
  const swap = useChatPanesStore((state) => state.swap);
  const setDirection = useChatPanesStore((state) => state.setDirection);
  const maximized = useChatPanesStore((state) => state.maximized);
  const toggleMaximized = useChatPanesStore((state) => state.toggleMaximized);
  const close = useStableCallback(onClose);
  // Code can focus a pane after it lost focus (an async editor focus, a dialog restoring focus);
  // that is not the user switching panes, so the focused pane's composer takes it instead.
  const onFocusIn = (event: FocusEvent<HTMLDivElement>) => {
    const intent = focusIntentRef.current;
    if (intent === KEYBOARD_FOCUS || intent === pane.id) {
      onFocus();
      return;
    }
    if (event.target instanceof HTMLElement) event.target.blur();
    composerHandle?.current?.focusAtEnd();
  };
  const passive = !pane.active;
  const [narrow, setNarrow] = useState(false);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const observePane = (node: HTMLDivElement) => {
    setElement(node);
    const measure = () => setNarrow(node.clientWidth < CHAT_PANE_INLINE_RIGHT_PANEL_MIN_WIDTH);
    measure();
    return observeResize(node, measure);
  };
  const chatPaneValue: ChatPaneContextValue = {
    direction,
    element: alone ? null : element,
    narrow: !alone && narrow,
    hostsHiddenTerminals,
    otherPaneThreadKeys: new Set(otherPaneThreadKeys === "" ? [] : otherPaneThreadKeys.split("\n")),
    swap,
    setDirection,
    maximized,
    toggleMaximized,
    close,
  };
  return (
    <div
      ref={observePane}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col",
        gridSpan !== null
          ? "bg-background"
          : sized
            ? "shrink grow-0 basis-[calc(var(--chat-pane-split)*100%)]"
            : "flex-1 basis-0",
        !alone && (vertical ? "min-h-60" : "min-w-90"),
        // Layout containment anchors the header's fixed title bar controls to this pane.
        !alone && "[contain:layout]",
        !alone &&
          !passive &&
          "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-30 before:h-0.5 before:bg-primary/60",
        !alone && passive && "[&_[data-chat-header]]:opacity-60",
      )}
      style={{
        ...windowEdgeStyle(edges),
        ...(gridSpan !== null && gridSpan > 1 ? { gridColumn: `span ${gridSpan}` } : {}),
      }}
      data-chat-pane={pane.id}
      data-chat-pane-narrow={(!alone && narrow) || undefined}
      data-chat-pane-below-titlebar={!edges.top || undefined}
      data-chat-pane-thread={threadKey ?? undefined}
      data-background-thread-view={passive || undefined}
      onPointerDownCapture={passive ? onFocus : undefined}
      onFocusCapture={passive ? onFocusIn : undefined}
    >
      {!alone && passive ? <ChatPaneAttention target={pane.target} /> : null}
      {/* The app-wide composer handle belongs to the focused pane's composer. */}
      <ComposerHandleContext value={passive ? null : composerHandle}>
        <ChatPaneContext value={inSplit ? chatPaneValue : null}>
          <ThreadRouteContent
            target={pane.target}
            background={background}
            passive={passive}
            unavailable={inSplit ? <UnavailablePane onClose={close} /> : null}
            onMissing={inSplit ? close : undefined}
          />
        </ChatPaneContext>
      </ComposerHandleContext>
    </div>
  );
}

/** Statuses that wait on the user, outlined in the pane's colour while it is unfocused. */
const ATTENTION_RING_CLASSES: Partial<Record<ThreadStatusPill["label"], string>> = {
  "Pending Approval": "ring-amber-500 dark:ring-amber-300/90",
  "Awaiting Input": "ring-indigo-500 dark:ring-indigo-300/90",
  "Guest Request": "ring-guest",
  "Plan Ready": "ring-violet-500 dark:ring-violet-300/90",
  Failed: "ring-red-500 dark:ring-red-300/90",
  Completed: "ring-emerald-500 dark:ring-emerald-300/90",
};

/**
 * An unfocused pane keeps marking its thread visited, so completions and failures count as
 * unseen against when the pane lost focus instead; this mounts at that moment.
 */
function ChatPaneAttention({ target }: { target: ThreadRouteTarget }) {
  const [unfocusedAt] = useState(() => new Date().toISOString());
  const draftSession = useComposerDraftStore((store) =>
    target.kind === "draft" ? store.getDraftSession(target.draftId) : null,
  );
  const threadRef =
    target.kind === "server"
      ? target.threadRef
      : draftSession
        ? scopeThreadRef(draftSession.environmentId, draftSession.threadId)
        : null;
  const shell = useQuietThreadShell(threadRef);
  const status = shell
    ? resolveThreadStatusPill({ thread: { ...shell, lastVisitedAt: unfocusedAt } })
    : null;
  const ringClass = status ? ATTENTION_RING_CLASSES[status.label] : undefined;
  if (!status || ringClass === undefined) return null;
  return (
    <>
      <div
        aria-hidden
        className={cn("pointer-events-none absolute inset-0 z-30 ring-2 ring-inset", ringClass)}
      />
      <div
        role="status"
        className="pointer-events-none absolute inset-x-0 top-[calc(var(--workspace-topbar-height)+0.5rem)] z-30 flex justify-center"
      >
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border bg-background px-2.5 py-0.5 text-xs shadow-sm",
            status.colorClass,
          )}
        >
          <span className={cn("size-1.5 rounded-full", status.dotClass)} />
          {status.label}
        </span>
      </div>
    </>
  );
}

function UnavailablePane({ onClose }: { onClose: () => void }) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyTitle>
          <T>Thread unavailable</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>It was deleted, archived, or is hidden by a filter.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={onClose}>
          <T>Close pane</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
