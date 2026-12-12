import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useShallow } from "zustand/react/shallow";
import {
  type CSSProperties,
  type FocusEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  chatPaneCell,
  chatPaneDividers,
  chatPaneTracks,
  fitChatPaneGrid,
  isChatSplitOpen,
  layoutWithPendingBeside,
  resolveChatPanes,
  useChatPanesStore,
  type ChatPaneCell,
  type ChatPaneDirection,
  type ChatPaneDividerSpec,
  type ChatPaneGrid,
  type ChatPaneTracks,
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
  const zoomed = useChatPanesStore((state) => state.zoomed);
  const maximized = useChatPanesStore((state) => state.maximized);
  // A new thread opened beside shows in its own pane from its first render, before the commit.
  const layout = layoutWithPendingBeside(storedLayout, pendingBeside, routeTarget);
  const panes = resolveChatPanes(layout, routeTarget);
  const paneThreadKeys = useComposerDraftStore(
    useShallow((store) => panes.map((pane) => paneThreadKey(pane.target, store))),
  );
  const splitOpen = isChatSplitOpen(layout);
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
  const paneGrid = splitOpen && !maximized ? grid : null;
  const alone = paneGrid === null;
  const zoomedIndex = zoomed ? panes.findIndex((pane) => pane.active) : -1;
  const tracks =
    paneGrid === null
      ? null
      : chatPaneTracks(layout, paneGrid, zoomedIndex === -1 ? null : zoomedIndex);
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
          tracks
            ? // Zooming and focus changes while zoomed glide; a divider drag follows the pointer.
              "relative grid gap-px bg-border transition-[grid-template-columns,grid-template-rows] duration-200 ease-out data-[chat-panes-resizing]:transition-none motion-reduce:transition-none"
            : "flex flex-row",
        )}
        style={tracks ? chatPaneGridStyle(tracks) : undefined}
      >
        {panes.map((pane, index) => {
          if (alone && !pane.active) return null;
          const cell = paneGrid === null ? null : chatPaneCell(index, paneCount, paneGrid);
          const edges =
            cell === null || paneGrid === null
              ? ALL_WINDOW_EDGES
              : {
                  top: cell.row === 1,
                  left: cell.column === 1,
                  right: cell.column + cell.columnSpan - 1 === paneGrid.columns,
                };
          return (
            <ChatPane
              key={pane.id}
              pane={pane}
              inSplit={splitOpen}
              cell={cell}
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
          );
        })}
        {paneGrid && tracks
          ? chatPaneDividers(paneCount, paneGrid).map((divider) => (
              <ChatPaneDivider
                key={`${divider.axis}-${divider.track}`}
                divider={divider}
                grid={paneGrid}
                tracks={tracks}
              />
            ))
          : null}
        {paneGrid && tracks && paneGrid.rows > 1 && paneGrid.columns > 1 ? (
          <ChatPaneCornerHandle grid={paneGrid} tracks={tracks} />
        ) : null}
      </div>
    </SidebarInset>
  );
}

const SINGLE_PANE_GRID: ChatPaneGrid = { columns: 1, rows: 1 };

type TrackAxis = ChatPaneDividerSpec["axis"];

const trackProperty = (axis: TrackAxis, index: number) => `--chat-pane-${axis}-${index}`;
/** Flexible tracks, so minimum pane sizes win and the rest still adds up to the whole area. */
const trackValue = (share: number) => `${(share * 1000).toFixed(3)}fr`;

/**
 * Each track's share lives in a custom property, which a divider drag rewrites directly so no
 * pane re-renders until the drag commits.
 */
function chatPaneGridStyle(tracks: ChatPaneTracks): CSSProperties {
  const style: Record<string, string> = {};
  const template = (axis: TrackAxis, shares: ReadonlyArray<number>, min: number) => {
    shares.forEach((share, index) => {
      style[trackProperty(axis, index)] = trackValue(share);
    });
    return shares
      .map((_share, index) => `minmax(${min}px, var(${trackProperty(axis, index)}))`)
      .join(" ");
  };
  style.gridTemplateColumns = template("columns", tracks.columns, CHAT_PANE_MIN_WIDTH);
  style.gridTemplateRows = template("rows", tracks.rows, CHAT_PANE_MIN_HEIGHT);
  return style as CSSProperties;
}

/** The rendered track sizes in pixels, which the computed grid template reports. */
function measureTracks(container: HTMLElement): ChatPaneTracks {
  const computed = getComputedStyle(container);
  const parse = (template: string) =>
    template
      .trim()
      .split(/\s+/)
      .map((value) => Number.parseFloat(value));
  return { columns: parse(computed.gridTemplateColumns), rows: parse(computed.gridTemplateRows) };
}

function writeTracks(container: HTMLElement, tracks: ChatPaneTracks) {
  for (const axis of ["columns", "rows"] as const) {
    const shares = tracks[axis];
    const total = shares.reduce((sum, share) => sum + share, 0);
    shares.forEach((share, index) =>
      container.style.setProperty(trackProperty(axis, index), trackValue(share / total)),
    );
  }
}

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
 * Resizes the two tracks on either side of it and nothing else. Two columns share one divider
 * across their rows, so a two by two grid keeps its panes lined up.
 */
function ChatPaneDivider({
  divider,
  grid,
  tracks,
}: {
  divider: ChatPaneDividerSpec;
  grid: ChatPaneGrid;
  tracks: ChatPaneTracks;
}) {
  const gt = useGT();
  const resizeTracks = useChatPanesStore((state) => state.resizeTracks);
  const columns = divider.axis === "columns";
  const minSize = columns ? CHAT_PANE_MIN_WIDTH : CHAT_PANE_MIN_HEIGHT;
  const { axis, track } = divider;
  // Shows the stored tracks again after a cancelled drag.
  const restore = (container: HTMLElement) => writeTracks(container, tracks);
  // Sizes the pair from the rendered tracks, so a zoomed split resizes from what is on screen.
  const pairFrom = (container: HTMLElement) => {
    const measured = measureTracks(container);
    const sizes = measured[axis];
    const before = sizes[track];
    const after = sizes[track + 1];
    if (
      before === undefined ||
      after === undefined ||
      measured.columns.length !== tracks.columns.length ||
      measured.rows.length !== tracks.rows.length
    ) {
      return null;
    }
    const withBefore = (size: number): ChatPaneTracks => {
      const next = [...sizes];
      next[track] = size;
      next[track + 1] = before + after - size;
      return { ...measured, [axis]: next };
    };
    const clamp = (size: number) =>
      Math.min(Math.max(minSize, before + after - minSize), Math.max(minSize, size));
    return { before, total: before + after, withBefore, clamp };
  };
  const commitBefore = (container: HTMLElement, size: number) => {
    const pair = pairFrom(container);
    if (pair) resizeTracks(grid, pair.withBefore(pair.clamp(size)));
  };
  const {
    cancel: _cancel,
    refresh: _refresh,
    ...dragHandlers
  } = useResizeDrag<HTMLDivElement>((event) => {
    const container = event.currentTarget.parentElement;
    if (!container) return null;
    const pair = pairFrom(container);
    if (!pair) return null;
    container.dataset.chatPanesResizing = "";
    let shown = pair.withBefore(pair.before);
    return {
      width: pair.before,
      edge: columns ? "right" : "bottom",
      bounds: { min: minSize, max: Math.max(minSize, pair.total - minSize) },
      resize(size) {
        shown = pair.withBefore(size);
        writeTracks(container, shown);
        return size;
      },
      finish(_size, moved) {
        if (moved) resizeTracks(grid, shown);
        else restore(container);
      },
      cleanup(committed) {
        delete container.dataset.chatPanesResizing;
        if (!committed) restore(container);
      },
    };
  });
  const containerOf = (element: HTMLElement) => element.parentElement;
  return (
    <div
      {...dragHandlers}
      role="separator"
      tabIndex={0}
      aria-label={gt`Resize panes`}
      aria-orientation={columns ? "vertical" : "horizontal"}
      className={cn(
        "relative z-20 outline-none select-none [-webkit-app-region:no-drag]",
        "after:absolute after:bg-transparent after:transition-colors after:duration-150 after:content-['']",
        "hover:after:bg-primary/60 focus-visible:after:bg-primary/60 active:after:bg-primary/60",
        columns
          ? "w-[9px] -mr-[5px] cursor-col-resize justify-self-end after:inset-y-0 after:left-1 after:w-px"
          : "h-[9px] -mb-[5px] cursor-row-resize self-end after:inset-x-0 after:top-1 after:h-px",
      )}
      style={
        columns
          ? { gridColumn: track + 1, gridRow: `${divider.from} / ${divider.to}` }
          : { gridRow: track + 1, gridColumn: `${divider.from} / ${divider.to}` }
      }
      onDoubleClick={(event) => {
        const container = containerOf(event.currentTarget);
        const pair = container ? pairFrom(container) : null;
        if (container && pair) commitBefore(container, pair.total / 2);
      }}
      onKeyDown={(event) => {
        const back = columns ? "ArrowLeft" : "ArrowUp";
        const forward = columns ? "ArrowRight" : "ArrowDown";
        if (event.key !== back && event.key !== forward) return;
        event.preventDefault();
        const container = containerOf(event.currentTarget);
        const pair = container ? pairFrom(container) : null;
        if (!container || !pair) return;
        const step = pair.total * CHAT_PANE_KEYBOARD_STEP;
        commitBefore(container, pair.before + (event.key === back ? -step : step));
      }}
    />
  );
}

const clampSize = (value: number, min: number, max: number) =>
  Math.min(Math.max(min, max), Math.max(min, value));

interface CornerDrag {
  readonly container: HTMLElement;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly start: ChatPaneTracks;
  shown: ChatPaneTracks;
  moved: boolean;
}

/**
 * Where the column and row dividers of a two-column grid cross: dragging it moves both at once,
 * and a double-click evens out all four panes.
 */
function ChatPaneCornerHandle({ grid, tracks }: { grid: ChatPaneGrid; tracks: ChatPaneTracks }) {
  const resizeTracks = useChatPanesStore((state) => state.resizeTracks);
  const dragRef = useRef<CornerDrag | null>(null);
  const finish = (target: HTMLDivElement, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      if (target.hasPointerCapture(drag.pointerId)) target.releasePointerCapture(drag.pointerId);
    } catch {}
    const body = target.ownerDocument.body;
    body.style.removeProperty("cursor");
    body.style.removeProperty("user-select");
    delete drag.container.dataset.chatPanesResizing;
    if (commit && drag.moved) resizeTracks(grid, drag.shown);
    else writeTracks(drag.container, tracks);
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dragRef.current) return;
    const container = event.currentTarget.parentElement;
    if (!container) return;
    const start = measureTracks(container);
    if (start.columns.length !== 2 || start.rows.length !== 2) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    container.dataset.chatPanesResizing = "";
    const body = event.currentTarget.ownerDocument.body;
    body.style.cursor = "move";
    body.style.userSelect = "none";
    dragRef.current = {
      container,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      start,
      shown: start,
      moved: false,
    };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;
    const pair = (sizes: ReadonlyArray<number>, delta: number, min: number) => {
      const total = (sizes[0] ?? 0) + (sizes[1] ?? 0);
      const first = clampSize((sizes[0] ?? 0) + delta, min, total - min);
      return [first, total - first];
    };
    drag.shown = {
      columns: pair(drag.start.columns, dx, CHAT_PANE_MIN_WIDTH),
      rows: pair(drag.start.rows, dy, CHAT_PANE_MIN_HEIGHT),
    };
    writeTracks(drag.container, drag.shown);
  };
  return (
    <div
      aria-hidden
      className={cn(
        "relative z-30 cursor-move self-end justify-self-end select-none [-webkit-app-region:no-drag]",
        "after:absolute after:inset-1 after:rounded-full after:bg-transparent after:transition-colors after:duration-150 after:content-['']",
        "hover:after:bg-primary/70 active:after:bg-primary/70",
      )}
      style={{
        gridColumn: 1,
        gridRow: 1,
        width: 13,
        height: 13,
        marginRight: -7,
        marginBottom: -7,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event.currentTarget, true)}
      onPointerCancel={(event) => finish(event.currentTarget, false)}
      onLostPointerCapture={(event) => finish(event.currentTarget, true)}
      onDoubleClick={() => resizeTracks(grid, { columns: [1, 1], rows: [1, 1] })}
    />
  );
}

function ChatPane({
  pane,
  inSplit,
  cell,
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
  /** Where the pane sits in the split's grid; null when it is the only pane rendered. */
  cell: ChatPaneCell | null;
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
  const zoomed = useChatPanesStore((state) => state.zoomed);
  const toggleZoomed = useChatPanesStore((state) => state.toggleZoomed);
  const maximized = useChatPanesStore((state) => state.maximized);
  const toggleMaximized = useChatPanesStore((state) => state.toggleMaximized);
  const evenOut = useChatPanesStore((state) => state.evenOut);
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
    zoomed,
    toggleZoomed,
    maximized,
    toggleMaximized,
    evenOut,
    close,
  };
  return (
    <div
      ref={observePane}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col",
        cell === null ? "flex-1 basis-0" : "bg-background",
        // Layout containment anchors the header's fixed title bar controls to this pane.
        !alone && "[contain:layout]",
        !alone &&
          !passive &&
          "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-30 before:h-0.5 before:bg-primary/60",
        !alone && passive && "[&_[data-chat-header]]:opacity-60",
      )}
      style={{
        ...windowEdgeStyle(edges),
        ...(cell === null
          ? {}
          : { gridRow: cell.row, gridColumn: `${cell.column} / span ${cell.columnSpan}` }),
      }}
      data-chat-pane={pane.id}
      data-chat-pane-narrow={(!alone && narrow) || undefined}
      data-chat-pane-below-titlebar={!edges.top || undefined}
      data-chat-pane-thread={threadKey ?? undefined}
      data-background-thread-view={passive || undefined}
      onPointerDownCapture={passive ? onFocus : undefined}
      onFocusCapture={passive ? onFocusIn : undefined}
    >
      {!alone && passive && zoomed ? (
        // Like a dialog's backdrop: the zoomed pane is the one to work in, and pressing a blurred
        // pane moves the zoom there.
        <div
          aria-hidden
          className="absolute inset-0 z-20 cursor-pointer bg-background/40 backdrop-blur-xs transition-opacity duration-200 starting:opacity-0 motion-reduce:transition-none"
        />
      ) : null}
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
