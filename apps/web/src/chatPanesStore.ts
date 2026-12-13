import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";
import type { ThreadRouteTarget } from "./threadRoutes";

/** A two by two grid, every pane side by side, or every pane stacked. */
export type ChatPaneArrangement = "grid" | "row" | "column";
/** Where a new pane opens relative to the focused one. */
export type ChatPaneSide = "right" | "below";

export interface ChatPane {
  readonly id: string;
  readonly target: ThreadRouteTarget;
  /** Its cell in the two by two grid, 0 to 3 in reading order; panes are kept in slot order. */
  readonly slot: number;
}

/**
 * Two or more panes means split. The route always shows the focused pane's thread, so a pane's
 * stored target is what it shows while unfocused and what focusing it navigates to.
 */
export interface ChatPanesLayout {
  readonly arrangement: ChatPaneArrangement;
  readonly panes: ReadonlyArray<ChatPane>;
  readonly activePaneId: string | null;
  /** Each pane's share of one row or column, in pane order; pane minimum sizes still win. */
  readonly sizes: ReadonlyArray<number>;
  /** In the grid: the left column's and the top row's share. */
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
  arrangement: "grid",
  panes: [],
  activePaneId: null,
  sizes: [],
  gridRatios: { column: 0.5, row: 0.5 },
};

const MIN_CHAT_PANE_SHARE = 0.05;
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
    const id = layout.panes[0]?.id ?? PRIMARY_CHAT_PANE_ID;
    return [{ id, target: routeTarget, slot: 0, active: true }];
  }
  const routeKey = chatPaneTargetKey(routeTarget);
  const routedPane = layout.panes.find((pane) => chatPaneTargetKey(pane.target) === routeKey);
  const activePaneId =
    routedPane?.id ??
    layout.panes.find((pane) => pane.id === layout.activePaneId)?.id ??
    layout.panes[0]!.id;
  return layout.panes.map((pane) =>
    pane.id === activePaneId
      ? { ...pane, target: routeTarget, active: true }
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
    panes: resolved.map(({ id, target, slot }) => ({ id, target, slot })),
    activePaneId: active.id,
  };
}

const GRID_SLOTS = [0, 1, 2, 3] as const;

/** Panes in slot order, which is how they read and how `mod+alt+1` to `4` number them. */
function bySlot(panes: ReadonlyArray<ChatPane>): ReadonlyArray<ChatPane> {
  return panes.toSorted((left, right) => left.slot - right.slot);
}

/** Renumbers panes in their current order, as a single row or column lays them out. */
function inLineOrder(panes: ReadonlyArray<ChatPane>): ReadonlyArray<ChatPane> {
  return panes.map((pane, slot) => ({ ...pane, slot }));
}

/**
 * The grid cell for a new pane opened to the right of or below the focused one. A taken or
 * missing cell falls back to the other side, then to the first free cell.
 */
function gridSlotBeside(
  taken: ReadonlySet<number>,
  focusedSlot: number,
  side: ChatPaneSide,
): number {
  const right = focusedSlot % 2 === 0 ? focusedSlot + 1 : null;
  const below = focusedSlot < 2 ? focusedSlot + 2 : null;
  const [first, second] = side === "right" ? [right, below] : [below, right];
  for (const slot of [first, second]) {
    if (slot !== null && !taken.has(slot)) return slot;
  }
  return GRID_SLOTS.find((slot) => !taken.has(slot)) ?? 0;
}

/**
 * Adds `pane` beside the focused one. A grid places it in a cell; a line inserts it after the
 * focused pane, unless it asks for the other axis, which turns the line into a grid.
 */
function placeChatPane(
  layout: ChatPanesLayout,
  pane: Omit<ChatPane, "slot">,
  side: ChatPaneSide,
): ChatPanesLayout {
  const crossesLine =
    (layout.arrangement === "row" && side === "below") ||
    (layout.arrangement === "column" && side === "right");
  const arrangement = crossesLine ? "grid" : layout.arrangement;
  const focused = layout.panes.find((candidate) => candidate.id === layout.activePaneId);
  if (arrangement === "grid") {
    const taken = new Set(layout.panes.map((candidate) => candidate.slot));
    const slot = gridSlotBeside(taken, focused?.slot ?? 0, side);
    return {
      ...layout,
      arrangement,
      panes: bySlot([...layout.panes, { ...pane, slot }]),
      sizes: evenChatPaneSizes(layout.panes.length + 1),
    };
  }
  const at = focused ? layout.panes.indexOf(focused) + 1 : layout.panes.length;
  return {
    ...layout,
    panes: inLineOrder([
      ...layout.panes.slice(0, at),
      { ...pane, slot: 0 },
      ...layout.panes.slice(at),
    ]),
    sizes: evenChatPaneSizes(layout.panes.length + 1),
  };
}

/**
 * Shows `target` beside the routed thread, to its right or below it. A thread is shown in one
 * pane at most, so one that is already visible leaves the layout as it is.
 */
export function openChatSplit(
  layout: ChatPanesLayout,
  input: {
    readonly routeTarget: ThreadRouteTarget;
    readonly target: ThreadRouteTarget;
    readonly side?: ChatPaneSide;
    readonly createPaneId: () => string;
  },
): ChatPanesLayout {
  const targetKey = chatPaneTargetKey(input.target);
  const current = commitChatPanes(layout, input.routeTarget);
  if (chatPaneTargetKey(input.routeTarget) === targetKey) return current;
  const side = input.side ?? "right";
  // A single pane's stored target can be stale; only a split shows its panes' targets.
  if (
    isChatSplitOpen(current) &&
    current.panes.some((pane) => chatPaneTargetKey(pane.target) === targetKey)
  ) {
    return current;
  }
  if (!isChatSplitOpen(current)) {
    const activePaneId = current.panes[0]?.id ?? PRIMARY_CHAT_PANE_ID;
    return placeChatPane(
      {
        ...current,
        panes: [{ id: activePaneId, target: input.routeTarget, slot: 0 }],
        activePaneId,
      },
      { id: input.createPaneId(), target: input.target },
      side,
    );
  }
  if (current.panes.length < MAX_CHAT_PANES) {
    return placeChatPane(current, { id: input.createPaneId(), target: input.target }, side);
  }
  const replacedIndex = current.panes.findIndex((pane) => pane.id !== current.activePaneId);
  return {
    ...current,
    panes: current.panes.map((pane, index) =>
      index === replacedIndex ? { ...pane, target: input.target } : pane,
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
  const remaining = layout.panes.filter((pane) => pane.id !== paneId);
  // A line closes the gap; a grid keeps the other panes in their cells.
  const panes = layout.arrangement === "grid" ? remaining : inLineOrder(remaining);
  const closedActive = layout.activePaneId === paneId;
  const activePaneId = closedActive ? (panes[0]?.id ?? null) : layout.activePaneId;
  const focusTarget = closedActive ? (panes[0]?.target ?? null) : null;
  if (panes.length < 2) {
    // The remaining pane keeps its id, so it stays mounted as the single pane.
    return {
      layout: {
        ...SINGLE_CHAT_PANE_LAYOUT,
        arrangement: layout.arrangement,
        panes: panes.map((pane) => ({ ...pane, slot: 0 })),
        activePaneId,
      },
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

/** Switches between grid, side by side and stacked; a line keeps the grid's reading order. */
export function arrangeChatPanes(
  layout: ChatPanesLayout,
  arrangement: ChatPaneArrangement,
): ChatPanesLayout {
  if (layout.arrangement === arrangement) return layout;
  return {
    ...layout,
    arrangement,
    panes: inLineOrder(layout.panes),
    sizes: evenChatPaneSizes(layout.panes.length),
  };
}

const ARRANGEMENT_CYCLE: ReadonlyArray<ChatPaneArrangement> = ["grid", "row", "column"];

export function nextChatPaneArrangement(arrangement: ChatPaneArrangement): ChatPaneArrangement {
  return ARRANGEMENT_CYCLE[(ARRANGEMENT_CYCLE.indexOf(arrangement) + 1) % 3]!;
}

export interface ChatPaneCell {
  /** 1-based grid lines. */
  readonly row: number;
  readonly column: number;
  readonly columnSpan: number;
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

/** How the panes are drawn: tracks, each pane's cell, and the dividers between them. */
export interface ChatPanePlan {
  /** A line sizes each pane on its own; a grid sizes one column split and one row split. */
  readonly kind: "line" | "grid";
  readonly columns: number;
  readonly rows: number;
  /** Per pane, in pane order. */
  readonly cells: ReadonlyArray<ChatPaneCell>;
  readonly dividers: ReadonlyArray<ChatPaneDividerSpec>;
  /** The column and row dividers cross, so one handle can drag both. */
  readonly corner: boolean;
}

function linePlan(count: number, axis: "row" | "column"): ChatPanePlan {
  const cells = Array.from({ length: count }, (_, index) =>
    axis === "row"
      ? { row: 1, column: index + 1, columnSpan: 1 }
      : { row: index + 1, column: 1, columnSpan: 1 },
  );
  const dividers = Array.from({ length: count - 1 }, (_, track) => ({
    axis: axis === "row" ? ("columns" as const) : ("rows" as const),
    track,
    from: 1,
    to: 2,
  }));
  return axis === "row"
    ? { kind: "line", columns: count, rows: 1, cells, dividers, corner: false }
    : { kind: "line", columns: 1, rows: count, cells, dividers, corner: false };
}

/** A row with one pane spans both columns; an empty row is dropped. */
function gridPlan(slots: ReadonlyArray<number>): ChatPanePlan {
  const taken = new Set(slots);
  const rowsUsed = [0, 1].filter((row) => taken.has(row * 2) || taken.has(row * 2 + 1));
  const full = (row: number) => taken.has(row * 2) && taken.has(row * 2 + 1);
  const fullRows = rowsUsed.flatMap((row, index) => (full(row) ? [index] : []));
  const columns = fullRows.length > 0 ? 2 : 1;
  const rows = rowsUsed.length;
  const cells = slots.map((slot) => {
    const row = rowsUsed.indexOf(Math.floor(slot / 2)) + 1;
    return full(Math.floor(slot / 2))
      ? { row, column: (slot % 2) + 1, columnSpan: 1 }
      : { row, column: 1, columnSpan: columns };
  });
  const dividers: ChatPaneDividerSpec[] = [];
  if (columns === 2) {
    dividers.push({
      axis: "columns",
      track: 0,
      from: fullRows[0]! + 1,
      to: fullRows.at(-1)! + 2,
    });
  }
  if (rows === 2) dividers.push({ axis: "rows", track: 0, from: 1, to: columns + 1 });
  return { kind: "grid", columns, rows, cells, dividers, corner: columns === 2 && rows === 2 };
}

/**
 * The plans to try, in order: the chosen arrangement, then for a line that does not fit, the
 * grid in reading order. The first that fits the chat area is drawn.
 */
export function chatPanePlans(layout: ChatPanesLayout): ReadonlyArray<ChatPanePlan> {
  const count = layout.panes.length;
  if (layout.arrangement === "grid") return [gridPlan(layout.panes.map((pane) => pane.slot))];
  return [linePlan(count, layout.arrangement), gridPlan(layout.panes.map((_pane, slot) => slot))];
}

export function chatPanePlanFits(
  plan: ChatPanePlan,
  area: {
    readonly width: number;
    readonly height: number;
    readonly minWidth: number;
    readonly minHeight: number;
  },
): boolean {
  return (
    area.width >= plan.columns * area.minWidth + plan.columns - 1 &&
    area.height >= plan.rows * area.minHeight + plan.rows - 1
  );
}

export interface ChatPaneTracks {
  readonly columns: ReadonlyArray<number>;
  readonly rows: ReadonlyArray<number>;
}

/** Each grid track's share; pane minimum sizes still win over them. */
export function chatPaneTracks(layout: ChatPanesLayout, plan: ChatPanePlan): ChatPaneTracks {
  if (plan.kind === "line") {
    const line = normalizeChatPaneSizes(layout.sizes, layout.panes.length);
    return plan.rows === 1 ? { columns: line, rows: [1] } : { columns: [1], rows: line };
  }
  const { column, row } = layout.gridRatios;
  return {
    columns: plan.columns === 2 ? [column, 1 - column] : [1],
    rows: plan.rows === 2 ? [row, 1 - row] : [1],
  };
}

/** Stores the tracks as shown after a drag: per pane along a line, or as the grid's ratios. */
export function resizeChatPaneTracks(
  layout: ChatPanesLayout,
  plan: ChatPanePlan,
  tracks: ChatPaneTracks,
): ChatPanesLayout {
  if (plan.kind === "line") {
    const line = plan.rows === 1 ? tracks.columns : tracks.rows;
    return { ...layout, sizes: normalizeChatPaneSizes(line, layout.panes.length) };
  }
  const share = (shares: ReadonlyArray<number>, fallback: number) => {
    const total = shares.reduce((sum, value) => sum + value, 0);
    return shares.length === 2 && total > 0
      ? clampChatPaneShare((shares[0] ?? 0) / total)
      : fallback;
  };
  return {
    ...layout,
    gridRatios: {
      column: share(tracks.columns, layout.gridRatios.column),
      row: share(tracks.rows, layout.gridRatios.row),
    },
  };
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

/** Mirrors the panes' places; each keeps its own size. */
export function swapChatPanes(layout: ChatPanesLayout): ChatPanesLayout {
  if (!isChatSplitOpen(layout)) return layout;
  const slots = layout.panes.map((pane) => pane.slot);
  const mirrored =
    layout.arrangement === "grid"
      ? layout.panes.map((pane) => ({ ...pane, slot: 3 - pane.slot }))
      : layout.panes.map((pane, index) => ({ ...pane, slot: slots.at(-1 - index)! }));
  return {
    ...layout,
    panes: bySlot(mirrored),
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
  // Layouts saved before arrangements had a direction: side by side meant the grid it wrapped to.
  const legacy = layout as { readonly direction?: unknown };
  const arrangement: ChatPaneArrangement =
    layout?.arrangement === "row" ||
    layout?.arrangement === "column" ||
    layout?.arrangement === "grid"
      ? layout.arrangement
      : legacy.direction === "column"
        ? "column"
        : "grid";
  const storedSlots = panes.map((pane) => (pane as { slot?: unknown }).slot);
  const slotsValid =
    storedSlots.every((slot) => typeof slot === "number" && GRID_SLOTS.includes(slot as 0)) &&
    new Set(storedSlots).size === panes.length;
  const slotted = slotsValid
    ? bySlot(panes as ReadonlyArray<ChatPane>)
    : inLineOrder(panes.map((pane) => ({ id: pane.id, target: pane.target, slot: 0 })));
  // Layouts saved before per-pane sizes kept one ratio for the first of two panes.
  const legacyRatio = typeof layout?.ratio === "number" ? clampChatPaneShare(layout.ratio) : null;
  const storedSizes = Array.isArray(layout?.sizes)
    ? layout.sizes
    : legacyRatio !== null && panes.length === 2
      ? [legacyRatio, 1 - legacyRatio]
      : [];
  const gridRatios = layout?.gridRatios;
  return {
    arrangement,
    sizes: normalizeChatPaneSizes(storedSizes, panes.length),
    gridRatios: {
      column: clampChatPaneShare(typeof gridRatios?.column === "number" ? gridRatios.column : 0.5),
      row: clampChatPaneShare(typeof gridRatios?.row === "number" ? gridRatios.row : 0.5),
    },
    panes: slotted,
    activePaneId: typeof layout?.activePaneId === "string" ? layout.activePaneId : panes[0].id,
  };
}

const MAX_PANE_HISTORY = 20;

/** Records the thread the route just replaced in the focused pane, unless a back step did it. */
function recordPaneHistory(
  state: Pick<ChatPanesStoreState, "layout" | "paneHistory" | "restoringPaneId">,
  next: ChatPanesLayout,
): ChatPanesStoreState["paneHistory"] {
  const paneId = next.activePaneId;
  if (paneId === null || paneId === state.restoringPaneId) return state.paneHistory;
  const before = state.layout.panes.find((pane) => pane.id === paneId);
  const after = next.panes.find((pane) => pane.id === paneId);
  if (!before || !after || chatPaneTargetKey(before.target) === chatPaneTargetKey(after.target)) {
    return state.paneHistory;
  }
  const history = [...(state.paneHistory[paneId] ?? []), before.target].slice(-MAX_PANE_HISTORY);
  return { ...state.paneHistory, [paneId]: history };
}

interface ChatPanesStoreState {
  readonly layout: ChatPanesLayout;
  /** Whether the chat area has room to render every pane of a split. */
  readonly splitFits: boolean;
  readonly setSplitFits: (splitFits: boolean) => void;
  /** The focused pane fills the chat area until restored; the split itself is kept. */
  readonly maximized: boolean;
  readonly toggleMaximized: () => void;
  /** Threads each pane showed before the route replaced them, newest last; kept for this session. */
  readonly paneHistory: Readonly<Record<string, ReadonlyArray<ThreadRouteTarget>>>;
  /** The pane a back step is restoring, so its next retarget is not recorded as history. */
  readonly restoringPaneId: string | null;
  /** Takes the focused pane's previous thread that no other pane shows; null when there is none. */
  readonly takePaneBack: () => ThreadRouteTarget | null;
  readonly pendingBeside: PendingChatPaneBeside | null;
  /** The next route opens beside `anchor`; cleared once a route uses it or `clear` runs. */
  readonly openNextBeside: (anchor: ThreadRouteTarget) => () => void;
  readonly commit: (routeTarget: ThreadRouteTarget) => void;
  readonly openSplit: (input: {
    readonly routeTarget: ThreadRouteTarget;
    readonly target: ThreadRouteTarget;
    readonly side?: ChatPaneSide;
  }) => void;
  /** Returns the thread to navigate to when the focused pane closed. */
  readonly closePane: (paneId: string) => ThreadRouteTarget | null;
  /** Stores the tracks a divider drag left. */
  readonly resizeTracks: (plan: ChatPanePlan, tracks: ChatPaneTracks) => void;
  /** Gives every pane the same room and shows them all again. */
  readonly evenOut: () => void;
  readonly swap: () => void;
  readonly setArrangement: (arrangement: ChatPaneArrangement) => void;
}

export const useChatPanesStore = create<ChatPanesStoreState>()(
  persist(
    (set, get) => ({
      layout: SINGLE_CHAT_PANE_LAYOUT,
      splitFits: true,
      setSplitFits: (splitFits) =>
        set((state) => (state.splitFits === splitFits ? state : { splitFits })),
      maximized: false,
      toggleMaximized: () =>
        set((state) =>
          state.maximized || isChatSplitOpen(state.layout)
            ? { maximized: !state.maximized }
            : state,
        ),
      paneHistory: {},
      restoringPaneId: null,
      takePaneBack: () => {
        const { layout, paneHistory } = get();
        const paneId = layout.activePaneId;
        if (paneId === null || !isChatSplitOpen(layout)) return null;
        const shown = new Set(layout.panes.map((pane) => chatPaneTargetKey(pane.target)));
        const history = [...(paneHistory[paneId] ?? [])];
        let previous: ThreadRouteTarget | undefined;
        while ((previous = history.pop()) && shown.has(chatPaneTargetKey(previous)));
        set({
          paneHistory: { ...paneHistory, [paneId]: history },
          restoringPaneId: previous ? paneId : null,
        });
        return previous ?? null;
      },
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
          const paneHistory = recordPaneHistory(state, layout);
          if (used)
            return {
              layout,
              paneHistory,
              restoringPaneId: null,
              pendingBeside: null,
              maximized: false,
            };
          if (layout === state.layout) return state;
          return { layout, paneHistory, restoringPaneId: null };
        }),
      openSplit: (input) =>
        set((state) => ({
          layout: openChatSplit(state.layout, { ...input, createPaneId: randomUUID }),
          maximized: false,
        })),
      closePane: (paneId) => {
        const result = closeChatPane(get().layout, paneId);
        set((state) => {
          const { [paneId]: _closed, ...paneHistory } = state.paneHistory;
          return {
            layout: result.layout,
            paneHistory,
            maximized: state.maximized && isChatSplitOpen(result.layout),
          };
        });
        return result.focusTarget;
      },
      resizeTracks: (plan, tracks) =>
        set((state) => ({
          layout: resizeChatPaneTracks(state.layout, plan, tracks),
        })),
      evenOut: () =>
        set((state) => ({
          layout: {
            ...state.layout,
            sizes: evenChatPaneSizes(state.layout.panes.length),
            gridRatios: SINGLE_CHAT_PANE_LAYOUT.gridRatios,
          },
          maximized: false,
        })),
      swap: () => set((state) => ({ layout: swapChatPanes(state.layout) })),
      setArrangement: (arrangement) =>
        set((state) => {
          const layout = arrangeChatPanes(state.layout, arrangement);
          return layout === state.layout ? state : { layout };
        }),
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
