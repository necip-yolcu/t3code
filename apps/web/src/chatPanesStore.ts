import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";
import type { ThreadRouteTarget } from "./threadRoutes";

export type ChatPaneDirection = "row" | "column";

export interface ChatPane {
  readonly id: string;
  readonly target: ThreadRouteTarget;
}

/**
 * Two or more panes means split. The route always shows the focused pane's thread, so a pane's
 * stored target is what it shows while unfocused and what focusing it navigates to.
 */
export interface ChatPanesLayout {
  readonly direction: ChatPaneDirection;
  readonly panes: ReadonlyArray<ChatPane>;
  readonly activePaneId: string | null;
  /** Each pane's share of one row or column, in pane order; pane minimum sizes still win. */
  readonly sizes: ReadonlyArray<number>;
  /** When three or four panes wrap into two columns: the left column's and top row's share. */
  readonly gridRatios: ChatPaneGridRatios;
}

export interface ChatPaneGridRatios {
  readonly column: number;
  readonly row: number;
}

export interface ResolvedChatPane extends ChatPane {
  readonly active: boolean;
}

export const SINGLE_CHAT_PANE_LAYOUT: ChatPanesLayout = {
  direction: "row",
  panes: [],
  activePaneId: null,
  sizes: [],
  gridRatios: { column: 0.5, row: 0.5 },
};

const MIN_CHAT_PANE_SHARE = 0.05;
/** The focused pane's share while zoomed; the other panes split the rest. */
export const ZOOMED_CHAT_PANE_SHARE = 2 / 3;
/** The one pane's id before any split; a split keeps it for the routed pane, so it stays mounted. */
const PRIMARY_CHAT_PANE_ID = "primary";

function clampChatPaneShare(share: number): number {
  if (!Number.isFinite(share)) return 0.5;
  return Math.min(1 - MIN_CHAT_PANE_SHARE, Math.max(MIN_CHAT_PANE_SHARE, share));
}

export function evenChatPaneSizes(count: number): ReadonlyArray<number> {
  return Array.from({ length: count }, () => 1 / count);
}

/** `count` shares that sum to 1; anything else, such as a stale stored list, starts even. */
export function normalizeChatPaneSizes(
  sizes: ReadonlyArray<number>,
  count: number,
): ReadonlyArray<number> {
  if (sizes.length !== count || !sizes.every((size) => Number.isFinite(size) && size > 0)) {
    return evenChatPaneSizes(count);
  }
  const floored = sizes.map((size) => Math.max(MIN_CHAT_PANE_SHARE, size));
  const total = floored.reduce((sum, size) => sum + size, 0);
  return floored.map((size) => size / total);
}

const MAX_CHAT_PANES = 4;

function chatPaneTargetKey(target: ThreadRouteTarget): string {
  return target.kind === "server" ? scopedThreadKey(target.threadRef) : `draft:${target.draftId}`;
}

export function isChatSplitOpen(layout: ChatPanesLayout): boolean {
  return layout.panes.length > 1;
}

/**
 * What each pane shows for the current route. A route that lands on another pane's thread
 * focuses that pane; any other route retargets the focused pane.
 */
export function resolveChatPanes(
  layout: ChatPanesLayout,
  routeTarget: ThreadRouteTarget,
): ReadonlyArray<ResolvedChatPane> {
  if (!isChatSplitOpen(layout)) {
    return [{ id: layout.panes[0]?.id ?? PRIMARY_CHAT_PANE_ID, target: routeTarget, active: true }];
  }
  const routeKey = chatPaneTargetKey(routeTarget);
  const routedPane = layout.panes.find((pane) => chatPaneTargetKey(pane.target) === routeKey);
  const activePaneId =
    routedPane?.id ??
    layout.panes.find((pane) => pane.id === layout.activePaneId)?.id ??
    layout.panes[0]!.id;
  return layout.panes.map((pane) =>
    pane.id === activePaneId
      ? { id: pane.id, target: routeTarget, active: true }
      : { ...pane, active: false },
  );
}

/**
 * Threads the unfocused pane shows for this route; a draft pane has no thread until it sends.
 * None while the window is too narrow for the split, since only the focused pane renders then.
 */
export function backgroundChatPaneThreadRefs(
  layout: ChatPanesLayout,
  routeTarget: ThreadRouteTarget | null,
  splitFits: boolean,
): ReadonlyArray<ScopedThreadRef> {
  if (routeTarget === null || !splitFits) return [];
  return resolveChatPanes(layout, routeTarget).flatMap((pane) =>
    !pane.active && pane.target.kind === "server" ? [pane.target.threadRef] : [],
  );
}

/** Whether the unfocused panes are on screen: the split fits and no pane is maximized. */
export function chatPanesShowUnfocused(state: {
  readonly splitFits: boolean;
  readonly maximized: boolean;
}): boolean {
  return state.splitFits && !state.maximized;
}

/** The thread a restart resumes, so a split reopens as it was left: its focused pane's. */
export function chatPaneRestoreTarget(layout: ChatPanesLayout): ThreadRouteTarget | null {
  if (!isChatSplitOpen(layout)) return null;
  return layout.panes.find((pane) => pane.id === layout.activePaneId)?.target ?? null;
}

/** Records what `resolveChatPanes` showed, so it survives focus changes and restarts. */
export function commitChatPanes(
  layout: ChatPanesLayout,
  routeTarget: ThreadRouteTarget,
): ChatPanesLayout {
  if (!isChatSplitOpen(layout)) return layout;
  const resolved = resolveChatPanes(layout, routeTarget);
  const active = resolved.find((pane) => pane.active);
  if (!active) return layout;
  const unchanged =
    active.id === layout.activePaneId &&
    resolved.every(
      (pane, index) =>
        chatPaneTargetKey(pane.target) === chatPaneTargetKey(layout.panes[index]!.target),
    );
  if (unchanged) return layout;
  return {
    ...layout,
    panes: resolved.map(({ id, target }) => ({ id, target })),
    activePaneId: active.id,
  };
}

/**
 * Shows `target` beside the routed thread, or in the unfocused pane when already split. A thread
 * is shown in one pane at most, so one that is already visible leaves the layout as it is.
 */
export function openChatSplit(
  layout: ChatPanesLayout,
  input: {
    readonly routeTarget: ThreadRouteTarget;
    readonly target: ThreadRouteTarget;
    readonly direction?: ChatPaneDirection;
    readonly createPaneId: () => string;
  },
): ChatPanesLayout {
  const targetKey = chatPaneTargetKey(input.target);
  const current = commitChatPanes(layout, input.routeTarget);
  if (chatPaneTargetKey(input.routeTarget) === targetKey) return current;
  const direction = input.direction ?? current.direction;
  // A single pane's stored target can be stale; only a split shows its panes' targets.
  if (
    isChatSplitOpen(current) &&
    current.panes.some((pane) => chatPaneTargetKey(pane.target) === targetKey)
  ) {
    return current;
  }
  if (!isChatSplitOpen(current)) {
    const activePaneId = current.panes[0]?.id ?? PRIMARY_CHAT_PANE_ID;
    return {
      direction,
      sizes: evenChatPaneSizes(2),
      gridRatios: current.gridRatios,
      panes: [
        { id: activePaneId, target: input.routeTarget },
        { id: input.createPaneId(), target: input.target },
      ],
      activePaneId,
    };
  }
  if (current.panes.length < MAX_CHAT_PANES) {
    return {
      ...current,
      direction,
      panes: [...current.panes, { id: input.createPaneId(), target: input.target }],
      sizes: evenChatPaneSizes(current.panes.length + 1),
    };
  }
  const replacedIndex = current.panes.findIndex((pane) => pane.id !== current.activePaneId);
  return {
    ...current,
    direction,
    panes: current.panes.map((pane, index) =>
      index === replacedIndex ? { id: pane.id, target: input.target } : pane,
    ),
  };
}

/**
 * Removes a pane. Closing the focused pane focuses the first remaining one; `focusTarget` is the
 * thread the route should move to then, and null when the route already shows a remaining pane.
 */
export function closeChatPane(
  layout: ChatPanesLayout,
  paneId: string,
): { readonly layout: ChatPanesLayout; readonly focusTarget: ThreadRouteTarget | null } {
  const closedIndex = layout.panes.findIndex((pane) => pane.id === paneId);
  if (closedIndex === -1) return { layout, focusTarget: null };
  const panes = layout.panes.filter((pane) => pane.id !== paneId);
  const closedActive = layout.activePaneId === paneId;
  const activePaneId = closedActive ? (panes[0]?.id ?? null) : layout.activePaneId;
  const focusTarget = closedActive ? (panes[0]?.target ?? null) : null;
  if (panes.length < 2) {
    // The remaining pane keeps its id, so it stays mounted as the single pane.
    return {
      layout: { ...SINGLE_CHAT_PANE_LAYOUT, direction: layout.direction, panes, activePaneId },
      focusTarget,
    };
  }
  // The other panes keep their proportions and share the closed pane's room.
  const sizes = normalizeChatPaneSizes(
    normalizeChatPaneSizes(layout.sizes, layout.panes.length).filter(
      (_size, index) => index !== closedIndex,
    ),
    panes.length,
  );
  return { layout: { ...layout, panes, activePaneId, sizes }, focusTarget };
}

export interface ChatPaneGrid {
  readonly columns: number;
  readonly rows: number;
}

/**
 * How `count` panes fit the chat area: one line along `direction` when it has room, else two
 * columns that wrap, else null and only the focused pane renders.
 */
export function fitChatPaneGrid(input: {
  readonly count: number;
  readonly direction: ChatPaneDirection;
  readonly width: number;
  readonly height: number;
  readonly minWidth: number;
  readonly minHeight: number;
}): ChatPaneGrid | null {
  const fits = ({ columns, rows }: ChatPaneGrid) =>
    input.width >= columns * input.minWidth + columns - 1 &&
    input.height >= rows * input.minHeight + rows - 1;
  const line =
    input.direction === "row"
      ? { columns: input.count, rows: 1 }
      : { columns: 1, rows: input.count };
  if (fits(line)) return line;
  const wrapped = { columns: 2, rows: Math.ceil(input.count / 2) };
  return input.count > 2 && fits(wrapped) ? wrapped : null;
}

export interface ChatPaneCell {
  /** 1-based grid lines. */
  readonly row: number;
  readonly column: number;
  readonly columnSpan: number;
}

/** Where pane `index` sits: one line along the grid, or two columns where an odd last pane spans. */
export function chatPaneCell(index: number, count: number, grid: ChatPaneGrid): ChatPaneCell {
  if (grid.rows === 1) return { row: 1, column: index + 1, columnSpan: 1 };
  if (grid.columns === 1) return { row: index + 1, column: 1, columnSpan: 1 };
  const columnSpan = index === count - 1 && count % grid.columns !== 0 ? grid.columns : 1;
  return {
    row: Math.floor(index / grid.columns) + 1,
    column: (index % grid.columns) + 1,
    columnSpan,
  };
}

export interface ChatPaneTracks {
  readonly columns: ReadonlyArray<number>;
  readonly rows: ReadonlyArray<number>;
}

function zoomedShares(count: number, focused: number): ReadonlyArray<number> {
  const rest = (1 - ZOOMED_CHAT_PANE_SHARE) / (count - 1);
  return Array.from({ length: count }, (_, index) =>
    index === focused ? ZOOMED_CHAT_PANE_SHARE : rest,
  );
}

/**
 * Each grid track's share. A zoomed pane takes two thirds of its row and column and the others
 * stay visible in the rest; pane minimum sizes still win over both.
 */
export function chatPaneTracks(
  layout: ChatPanesLayout,
  grid: ChatPaneGrid,
  zoomedIndex: number | null,
): ChatPaneTracks {
  const count = layout.panes.length;
  if (grid.rows === 1 || grid.columns === 1) {
    const line =
      zoomedIndex === null
        ? normalizeChatPaneSizes(layout.sizes, count)
        : zoomedShares(count, zoomedIndex);
    return grid.rows === 1 ? { columns: line, rows: [1] } : { columns: [1], rows: line };
  }
  let { column, row } = layout.gridRatios;
  if (zoomedIndex !== null) {
    const cell = chatPaneCell(zoomedIndex, count, grid);
    if (cell.columnSpan === 1) {
      column = cell.column === 1 ? ZOOMED_CHAT_PANE_SHARE : 1 - ZOOMED_CHAT_PANE_SHARE;
    }
    row = cell.row === 1 ? ZOOMED_CHAT_PANE_SHARE : 1 - ZOOMED_CHAT_PANE_SHARE;
  }
  return { columns: [column, 1 - column], rows: [row, 1 - row] };
}

export interface ChatPaneDividerSpec {
  /** Columns are resized by a vertical divider, rows by a horizontal one. */
  readonly axis: "columns" | "rows";
  /** The divider sits after this track and resizes it and the next one. */
  readonly track: number;
  /** 1-based grid lines the divider runs along. */
  readonly from: number;
  readonly to: number;
}

/**
 * A divider between every two neighbouring tracks. Two columns share one vertical divider, which
 * stops at the second row when an odd last pane spans it.
 */
export function chatPaneDividers(count: number, grid: ChatPaneGrid): ChatPaneDividerSpec[] {
  const dividers: ChatPaneDividerSpec[] = [];
  const spanningLast = grid.rows > 1 && grid.columns > 1 && count % grid.columns !== 0;
  for (let track = 0; track < grid.columns - 1; track++) {
    dividers.push({
      axis: "columns",
      track,
      from: 1,
      to: (spanningLast ? grid.rows - 1 : grid.rows) + 1,
    });
  }
  for (let track = 0; track < grid.rows - 1; track++) {
    dividers.push({ axis: "rows", track, from: 1, to: grid.columns + 1 });
  }
  return dividers;
}

/**
 * Stores the tracks as shown after a drag: per pane along one line, or as the two-column grid's
 * ratios. Taking every track as shown keeps a zoomed layout where the drag left it.
 */
export function resizeChatPaneTracks(
  layout: ChatPanesLayout,
  grid: ChatPaneGrid,
  tracks: ChatPaneTracks,
): ChatPanesLayout {
  if (grid.rows === 1) {
    return { ...layout, sizes: normalizeChatPaneSizes(tracks.columns, layout.panes.length) };
  }
  if (grid.columns === 1) {
    return { ...layout, sizes: normalizeChatPaneSizes(tracks.rows, layout.panes.length) };
  }
  const share = (shares: ReadonlyArray<number>) => {
    const total = shares.reduce((sum, value) => sum + value, 0);
    return clampChatPaneShare(total > 0 ? (shares[0] ?? 0) / total : 0.5);
  };
  return { ...layout, gridRatios: { column: share(tracks.columns), row: share(tracks.rows) } };
}

/**
 * Where the next route lands instead of replacing the focused pane: in a new pane beside the
 * `anchor` thread. Render and commit read it the same way, so the new pane never flickers in.
 */
export interface PendingChatPaneBeside {
  readonly anchor: ThreadRouteTarget;
  readonly paneId: string;
}

export function layoutWithPendingBeside(
  layout: ChatPanesLayout,
  pending: PendingChatPaneBeside | null,
  routeTarget: ThreadRouteTarget,
): ChatPanesLayout {
  if (pending === null) return layout;
  if (chatPaneTargetKey(pending.anchor) === chatPaneTargetKey(routeTarget)) return layout;
  return openChatSplit(layout, {
    routeTarget: pending.anchor,
    target: routeTarget,
    createPaneId: () => pending.paneId,
  });
}

/** Reverses the panes' order; each keeps its own size. */
export function swapChatPanes(layout: ChatPanesLayout): ChatPanesLayout {
  if (!isChatSplitOpen(layout)) return layout;
  return {
    ...layout,
    panes: [...layout.panes].reverse(),
    sizes: [...normalizeChatPaneSizes(layout.sizes, layout.panes.length)].reverse(),
    gridRatios: { column: 1 - layout.gridRatios.column, row: 1 - layout.gridRatios.row },
  };
}

function isPersistedTarget(value: unknown): value is ThreadRouteTarget {
  if (typeof value !== "object" || value === null) return false;
  const target = value as Record<string, unknown>;
  if (target.kind === "draft") return typeof target.draftId === "string";
  if (
    target.kind !== "server" ||
    typeof target.threadRef !== "object" ||
    target.threadRef === null
  ) {
    return false;
  }
  const ref = target.threadRef as Record<string, unknown>;
  return typeof ref.environmentId === "string" && typeof ref.threadId === "string";
}

function readPersistedLayout(value: unknown): ChatPanesLayout {
  if (typeof value !== "object" || value === null) return SINGLE_CHAT_PANE_LAYOUT;
  const layout = (value as { layout?: unknown }).layout as
    | (Partial<ChatPanesLayout> & { readonly ratio?: unknown })
    | undefined;
  const panes = layout?.panes;
  if (
    !Array.isArray(panes) ||
    panes.length < 2 ||
    panes.length > MAX_CHAT_PANES ||
    !panes.every((pane) => typeof pane?.id === "string" && isPersistedTarget(pane.target)) ||
    new Set(panes.map((pane) => chatPaneTargetKey(pane.target))).size !== panes.length
  ) {
    return SINGLE_CHAT_PANE_LAYOUT;
  }
  // Layouts saved before per-pane sizes kept one ratio for the first of two panes.
  const legacyRatio = typeof layout?.ratio === "number" ? clampChatPaneShare(layout.ratio) : null;
  const storedSizes = Array.isArray(layout?.sizes)
    ? layout.sizes
    : legacyRatio !== null && panes.length === 2
      ? [legacyRatio, 1 - legacyRatio]
      : [];
  const gridRatios = layout?.gridRatios;
  return {
    direction: layout?.direction === "column" ? "column" : "row",
    sizes: normalizeChatPaneSizes(storedSizes, panes.length),
    gridRatios: {
      column: clampChatPaneShare(typeof gridRatios?.column === "number" ? gridRatios.column : 0.5),
      row: clampChatPaneShare(typeof gridRatios?.row === "number" ? gridRatios.row : 0.5),
    },
    panes,
    activePaneId: typeof layout?.activePaneId === "string" ? layout.activePaneId : panes[0].id,
  };
}

interface ChatPanesStoreState {
  readonly layout: ChatPanesLayout;
  /** Whether the chat area has room to render every pane of a split. */
  readonly splitFits: boolean;
  readonly setSplitFits: (splitFits: boolean) => void;
  /**
   * The focused pane takes most of the chat area and the others blur behind it, following
   * focus, until restored. Exclusive with `maximized`.
   */
  readonly zoomed: boolean;
  readonly toggleZoomed: () => void;
  /** The focused pane fills the chat area until restored; the split itself is kept. */
  readonly maximized: boolean;
  readonly toggleMaximized: () => void;
  readonly pendingBeside: PendingChatPaneBeside | null;
  /** The next route opens beside `anchor`; cleared once a route uses it or `clear` runs. */
  readonly openNextBeside: (anchor: ThreadRouteTarget) => () => void;
  readonly commit: (routeTarget: ThreadRouteTarget) => void;
  readonly openSplit: (input: {
    readonly routeTarget: ThreadRouteTarget;
    readonly target: ThreadRouteTarget;
    readonly direction?: ChatPaneDirection;
  }) => void;
  /** Returns the thread to navigate to when the focused pane closed. */
  readonly closePane: (paneId: string) => ThreadRouteTarget | null;
  /** Stores the tracks a divider drag left; a zoomed split keeps them and is no longer zoomed. */
  readonly resizeTracks: (grid: ChatPaneGrid, tracks: ChatPaneTracks) => void;
  /** Gives every pane the same room and shows them all again. */
  readonly evenOut: () => void;
  readonly swap: () => void;
  readonly setDirection: (direction: ChatPaneDirection) => void;
}

export const useChatPanesStore = create<ChatPanesStoreState>()(
  persist(
    (set, get) => ({
      layout: SINGLE_CHAT_PANE_LAYOUT,
      splitFits: true,
      setSplitFits: (splitFits) =>
        set((state) => (state.splitFits === splitFits ? state : { splitFits })),
      zoomed: false,
      toggleZoomed: () =>
        set((state) =>
          state.zoomed || isChatSplitOpen(state.layout)
            ? { zoomed: !state.zoomed, maximized: false }
            : state,
        ),
      maximized: false,
      toggleMaximized: () =>
        set((state) =>
          state.maximized || isChatSplitOpen(state.layout)
            ? { maximized: !state.maximized, zoomed: false }
            : state,
        ),
      pendingBeside: null,
      openNextBeside: (anchor) => {
        const pending = { anchor, paneId: randomUUID() };
        set({ pendingBeside: pending });
        return () =>
          set((state) => (state.pendingBeside === pending ? { pendingBeside: null } : state));
      },
      commit: (routeTarget) =>
        set((state) => {
          const pending = state.pendingBeside;
          const used =
            pending !== null &&
            chatPaneTargetKey(pending.anchor) !== chatPaneTargetKey(routeTarget);
          const layout = commitChatPanes(
            layoutWithPendingBeside(state.layout, pending, routeTarget),
            routeTarget,
          );
          if (used) return { layout, pendingBeside: null, zoomed: false, maximized: false };
          return layout === state.layout ? state : { layout };
        }),
      openSplit: (input) =>
        set((state) => ({
          layout: openChatSplit(state.layout, { ...input, createPaneId: randomUUID }),
          zoomed: false,
          maximized: false,
        })),
      closePane: (paneId) => {
        const result = closeChatPane(get().layout, paneId);
        set((state) => ({
          layout: result.layout,
          zoomed: state.zoomed && isChatSplitOpen(result.layout),
          maximized: state.maximized && isChatSplitOpen(result.layout),
        }));
        return result.focusTarget;
      },
      resizeTracks: (grid, tracks) =>
        set((state) => ({
          layout: resizeChatPaneTracks(state.layout, grid, tracks),
          zoomed: false,
        })),
      evenOut: () =>
        set((state) => ({
          layout: {
            ...state.layout,
            sizes: evenChatPaneSizes(state.layout.panes.length),
            gridRatios: SINGLE_CHAT_PANE_LAYOUT.gridRatios,
          },
          zoomed: false,
          maximized: false,
        })),
      swap: () => set((state) => ({ layout: swapChatPanes(state.layout) })),
      setDirection: (direction) =>
        set((state) =>
          state.layout.direction === direction ? state : { layout: { ...state.layout, direction } },
        ),
    }),
    {
      name: "t3code:chat-panes:v1",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ layout: state.layout }),
      merge: (persisted, current) => ({ ...current, layout: readPersistedLayout(persisted) }),
    },
  ),
);
