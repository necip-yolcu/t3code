import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  backgroundChatPaneThreadRefs,
  chatPaneCell,
  chatPaneDividers,
  chatPaneRestoreTarget,
  chatPanesShowUnfocused,
  chatPaneTracks,
  closeChatPane,
  isChatSplitOpen,
  commitChatPanes,
  fitChatPaneGrid,
  layoutWithPendingBeside,
  openChatSplit,
  resizeChatPaneTracks,
  resolveChatPanes,
  SINGLE_CHAT_PANE_LAYOUT,
  swapChatPanes,
  useChatPanesStore,
  type ChatPanesLayout,
} from "./chatPanesStore";
import { DraftId } from "./composerDraftStore";
import type { ThreadRouteTarget } from "./threadRoutes";

const threadRef = (id: string) => scopeThreadRef(EnvironmentId.make("env"), ThreadId.make(id));
const thread = (id: string): ThreadRouteTarget => ({ kind: "server", threadRef: threadRef(id) });
const draft = (id: string): ThreadRouteTarget => ({ kind: "draft", draftId: DraftId.make(id) });

function paneIds() {
  let next = 0;
  return () => `pane-${++next}`;
}

function split(left: ThreadRouteTarget, right: ThreadRouteTarget): ChatPanesLayout {
  return openChatSplit(SINGLE_CHAT_PANE_LAYOUT, {
    routeTarget: left,
    target: right,
    createPaneId: paneIds(),
  });
}

const shown = (layout: ChatPanesLayout, route: ThreadRouteTarget) =>
  resolveChatPanes(layout, route).map((pane) => ({
    id: pane.id,
    target: pane.target.kind === "server" ? pane.target.threadRef.threadId : pane.target.draftId,
    active: pane.active,
  }));

describe("chat panes", () => {
  it("opens beside the routed thread and keeps the routed pane focused", () => {
    const layout = split(thread("a"), thread("b"));
    expect(shown(layout, thread("a"))).toEqual([
      { id: "primary", target: "a", active: true },
      { id: "pane-1", target: "b", active: false },
    ]);
  });

  it("focuses the pane whose thread the route lands on, leaving the other pane as it was", () => {
    const layout = split(thread("a"), thread("b"));
    expect(shown(layout, thread("b"))).toEqual([
      { id: "primary", target: "a", active: false },
      { id: "pane-1", target: "b", active: true },
    ]);
  });

  it("retargets only the focused pane when the route moves to another thread", () => {
    const focusedRight = commitChatPanes(split(thread("a"), thread("b")), thread("b"));
    expect(shown(focusedRight, thread("c"))).toEqual([
      { id: "primary", target: "a", active: false },
      { id: "pane-1", target: "c", active: true },
    ]);
    const committed = commitChatPanes(focusedRight, thread("c"));
    expect(shown(committed, thread("a"))).toEqual([
      { id: "primary", target: "a", active: true },
      { id: "pane-1", target: "c", active: false },
    ]);
  });

  it("counts the unfocused pane's thread as visible only while the split fits", () => {
    const layout = split(thread("a"), thread("b"));
    expect(backgroundChatPaneThreadRefs(layout, thread("a"), true)).toEqual([threadRef("b")]);
    expect(backgroundChatPaneThreadRefs(layout, thread("a"), false)).toEqual([]);
  });

  it("zooming keeps the unfocused panes visible, and ends with the split or a drag", () => {
    const store = useChatPanesStore;
    store.setState({
      layout: SINGLE_CHAT_PANE_LAYOUT,
      zoomed: false,
      maximized: false,
      splitFits: true,
    });
    store.getState().toggleZoomed();
    expect(store.getState().zoomed).toBe(false);
    store.getState().openSplit({ routeTarget: thread("a"), target: thread("b") });
    store.getState().toggleZoomed();
    expect(store.getState().zoomed).toBe(true);
    expect(chatPanesShowUnfocused(store.getState())).toBe(true);
    store.getState().resizeTracks({ columns: 2, rows: 1 }, { columns: [600, 400], rows: [1] });
    expect(store.getState().zoomed).toBe(false);
    expect(store.getState().layout.sizes).toEqual([0.6, 0.4]);
    store.getState().toggleZoomed();
    const other = store.getState().layout.panes[1]!;
    store.getState().closePane(other.id);
    expect(store.getState().zoomed).toBe(false);
  });

  it("maximizing hides the unfocused panes, and replaces a zoom", () => {
    const store = useChatPanesStore;
    store.setState({
      layout: SINGLE_CHAT_PANE_LAYOUT,
      zoomed: false,
      maximized: false,
      splitFits: true,
    });
    store.getState().toggleMaximized();
    expect(store.getState().maximized).toBe(false);
    store.getState().openSplit({ routeTarget: thread("a"), target: thread("b") });
    store.getState().toggleZoomed();
    store.getState().toggleMaximized();
    expect(store.getState()).toMatchObject({ zoomed: false, maximized: true });
    expect(chatPanesShowUnfocused(store.getState())).toBe(false);
    store.getState().toggleZoomed();
    expect(store.getState()).toMatchObject({ zoomed: true, maximized: false });
    store.getState().toggleMaximized();
    store.getState().evenOut();
    expect(chatPanesShowUnfocused(store.getState())).toBe(true);
    store.getState().toggleMaximized();
    store.getState().closePane(store.getState().layout.panes[1]!.id);
    expect(store.getState().maximized).toBe(false);
  });

  it("gives the zoomed pane two thirds of its line and the others the rest", () => {
    const four = { ...split(thread("a"), thread("b")), sizes: [0.7, 0.3] };
    expect(chatPaneTracks(four, { columns: 2, rows: 1 }, null)).toEqual({
      columns: [0.7, 0.3],
      rows: [1],
    });
    const zoomedSecond = chatPaneTracks(four, { columns: 2, rows: 1 }, 1);
    expect(zoomedSecond.columns[1]).toBeCloseTo(2 / 3);
    expect(zoomedSecond.columns[0]).toBeCloseTo(1 / 3);
  });

  it("zooms a wrapped grid toward the focused pane's column and row", () => {
    const ids = paneIds();
    const open = (layout: ChatPanesLayout, target: ThreadRouteTarget) =>
      openChatSplit(layout, { routeTarget: thread("a"), target, createPaneId: ids });
    const four = [thread("b"), thread("c"), thread("d")].reduce(open, SINGLE_CHAT_PANE_LAYOUT);
    const grid = { columns: 2, rows: 2 };
    const bottomRight = chatPaneTracks(four, grid, 3);
    expect(bottomRight.columns[1]).toBeCloseTo(2 / 3);
    expect(bottomRight.rows[1]).toBeCloseTo(2 / 3);
    // Three panes: the last spans both columns, so zooming it changes only the rows.
    const three = closeChatPane(four, "pane-3").layout;
    const spanning = chatPaneTracks(three, grid, 2);
    expect(spanning.columns).toEqual([0.5, 0.5]);
    expect(spanning.rows[1]).toBeCloseTo(2 / 3);
  });

  it.each([
    ["three in a row", 3, { columns: 3, rows: 1 }, ["columns 0: 1-2", "columns 1: 1-2"]],
    ["three stacked", 3, { columns: 1, rows: 3 }, ["rows 0: 1-2", "rows 1: 1-2"]],
    ["four in two columns", 4, { columns: 2, rows: 2 }, ["columns 0: 1-3", "rows 0: 1-3"]],
    ["three wrapped", 3, { columns: 2, rows: 2 }, ["columns 0: 1-2", "rows 0: 1-3"]],
  ] as const)("puts a divider between every two neighbours: %s", (_name, count, grid, expected) => {
    expect(
      chatPaneDividers(count, grid).map(
        (divider) => `${divider.axis} ${divider.track}: ${divider.from}-${divider.to}`,
      ),
    ).toEqual(expected);
  });

  it("places an odd last pane across both columns", () => {
    const grid = { columns: 2, rows: 2 };
    expect(chatPaneCell(1, 3, grid)).toEqual({ row: 1, column: 2, columnSpan: 1 });
    expect(chatPaneCell(2, 3, grid)).toEqual({ row: 2, column: 1, columnSpan: 2 });
    expect(chatPaneCell(2, 3, { columns: 1, rows: 3 })).toEqual({
      row: 3,
      column: 1,
      columnSpan: 1,
    });
  });

  it("stores a wrapped grid's drag as one column and one row ratio", () => {
    const layout = split(thread("a"), thread("b"));
    const resized = resizeChatPaneTracks(
      layout,
      { columns: 2, rows: 2 },
      { columns: [300, 700], rows: [500, 500] },
    );
    expect(resized.gridRatios).toEqual({ column: 0.3, row: 0.5 });
    expect(resized.sizes).toBe(layout.sizes);
  });

  it("closing a pane gives its room to the others in proportion", () => {
    const ids = paneIds();
    const three = openChatSplit(split(thread("a"), thread("b")), {
      routeTarget: thread("a"),
      target: thread("c"),
      createPaneId: () => `extra-${ids()}`,
    });
    const sized = { ...three, sizes: [0.5, 0.25, 0.25] };
    const closed = closeChatPane(sized, three.panes[2]!.id).layout;
    expect(closed.sizes[0]).toBeCloseTo(2 / 3);
    expect(closed.sizes[1]).toBeCloseTo(1 / 3);
  });

  it("commits nothing when the route already matches the layout", () => {
    const layout = split(thread("a"), thread("b"));
    expect(commitChatPanes(layout, thread("a"))).toBe(layout);
  });

  it("keeps a draft pane addressable by its draft id", () => {
    const layout = split(thread("a"), draft("d"));
    expect(shown(layout, draft("d"))).toEqual([
      { id: "primary", target: "a", active: false },
      { id: "pane-1", target: "d", active: true },
    ]);
  });

  it("never shows one thread in two panes", () => {
    expect(split(thread("a"), thread("a"))).toBe(SINGLE_CHAT_PANE_LAYOUT);
    const layout = split(thread("a"), thread("b"));
    expect(
      openChatSplit(layout, {
        routeTarget: thread("a"),
        target: thread("b"),
        createPaneId: paneIds(),
      }),
    ).toBe(layout);
  });

  it("adds panes up to four, then replaces the first unfocused one", () => {
    const ids = paneIds();
    const open = (layout: ChatPanesLayout, target: ThreadRouteTarget) =>
      openChatSplit(layout, { routeTarget: thread("a"), target, createPaneId: ids });
    const four = [thread("b"), thread("c"), thread("d")].reduce(open, SINGLE_CHAT_PANE_LAYOUT);
    expect(shown(four, thread("a")).map((pane) => pane.target)).toEqual(["a", "b", "c", "d"]);
    expect(shown(open(four, thread("e")), thread("a"))).toEqual([
      { id: "primary", target: "a", active: true },
      { id: "pane-1", target: "e", active: false },
      { id: "pane-2", target: "c", active: false },
      { id: "pane-3", target: "d", active: false },
    ]);
  });

  it("opens the next route beside the anchor thread instead of replacing it", () => {
    const pending = { anchor: thread("a"), paneId: "beside" };
    const single = layoutWithPendingBeside(SINGLE_CHAT_PANE_LAYOUT, pending, draft("new"));
    expect(shown(single, draft("new"))).toEqual([
      { id: "primary", target: "a", active: false },
      { id: "beside", target: "new", active: true },
    ]);
    const split3 = layoutWithPendingBeside(split(thread("a"), thread("b")), pending, draft("new"));
    expect(shown(split3, draft("new")).map((pane) => pane.target)).toEqual(["a", "b", "new"]);
    // A route that stays on the anchor, such as a reused draft, leaves the layout alone.
    expect(layoutWithPendingBeside(SINGLE_CHAT_PANE_LAYOUT, pending, thread("a"))).toBe(
      SINGLE_CHAT_PANE_LAYOUT,
    );
  });

  it.each([
    ["two in a row", 2, "row", 800, 600, { columns: 2, rows: 1 }],
    ["two too narrow", 2, "row", 700, 600, null],
    ["three in a row", 3, "row", 1100, 600, { columns: 3, rows: 1 }],
    ["four wrap into two columns", 4, "row", 1000, 600, { columns: 2, rows: 2 }],
    ["three wrap, the last spans", 3, "row", 800, 600, { columns: 2, rows: 2 }],
    ["four too small to wrap", 4, "row", 1000, 400, null],
    ["three stacked", 3, "column", 500, 800, { columns: 1, rows: 3 }],
  ] as const)("fits %s", (_name, count, direction, width, height, expected) => {
    expect(
      fitChatPaneGrid({ count, direction, width, height, minWidth: 360, minHeight: 240 }),
    ).toEqual(expected);
  });

  it("swapping keeps each pane's thread, focus and size", () => {
    const layout = swapChatPanes({ ...split(thread("a"), thread("b")), sizes: [0.7, 0.3] });
    expect(shown(layout, thread("a"))).toEqual([
      { id: "pane-1", target: "b", active: false },
      { id: "primary", target: "a", active: true },
    ]);
    expect(layout.sizes).toEqual([0.3, 0.7]);
  });

  it("restarts on the focused pane's thread, and only for a split", () => {
    expect(chatPaneRestoreTarget(SINGLE_CHAT_PANE_LAYOUT)).toBeNull();
    const focusedRight = commitChatPanes(split(thread("a"), thread("b")), thread("b"));
    expect(chatPaneRestoreTarget(focusedRight)).toEqual(thread("b"));
  });

  it("closing the unfocused pane returns to one pane without moving the route", () => {
    const result = closeChatPane(split(thread("a"), thread("b")), "pane-1");
    expect(isChatSplitOpen(result.layout)).toBe(false);
    expect(result.focusTarget).toBeNull();
    // The routed pane keeps its id, so its view stays mounted.
    expect(shown(result.layout, thread("a"))).toEqual([
      { id: "primary", target: "a", active: true },
    ]);
  });

  it("opens a split again for the thread the remaining pane showed before the route moved", () => {
    const closed = closeChatPane(split(thread("a"), thread("b")), "pane-1").layout;
    const reopened = openChatSplit(closed, {
      routeTarget: thread("c"),
      target: thread("a"),
      createPaneId: paneIds(),
    });
    expect(shown(reopened, thread("c"))).toEqual([
      { id: "primary", target: "c", active: true },
      { id: "pane-1", target: "a", active: false },
    ]);
  });

  it("closing the focused pane moves the route to the remaining pane", () => {
    const result = closeChatPane(split(thread("a"), thread("b")), "primary");
    expect(result.focusTarget).toEqual(thread("b"));
    expect(shown(result.layout, thread("b"))).toEqual([
      { id: "pane-1", target: "b", active: true },
    ]);
  });
});
