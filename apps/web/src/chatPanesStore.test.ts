import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  arrangeChatPanes,
  backgroundChatPaneThreadRefs,
  chatPanePlanFits,
  chatPanePlans,
  chatPaneRestoreTarget,
  chatPanesShowUnfocused,
  chatPaneTracks,
  closeChatPane,
  isChatSplitOpen,
  commitChatPanes,
  layoutWithPendingBeside,
  nextChatPaneArrangement,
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

  it("maximizing hides the unfocused panes until shown again, and ends with the split", () => {
    const store = useChatPanesStore;
    store.setState({ layout: SINGLE_CHAT_PANE_LAYOUT, maximized: false, splitFits: true });
    store.getState().toggleMaximized();
    expect(store.getState().maximized).toBe(false);
    store.getState().openSplit({ routeTarget: thread("a"), target: thread("b") });
    store.getState().toggleMaximized();
    expect(chatPanesShowUnfocused(store.getState())).toBe(false);
    store.getState().evenOut();
    expect(chatPanesShowUnfocused(store.getState())).toBe(true);
    store.getState().toggleMaximized();
    store.getState().closePane(store.getState().layout.panes[1]!.id);
    expect(store.getState().maximized).toBe(false);
  });

  it("steps a pane back through the threads the route replaced in it", () => {
    const store = useChatPanesStore;
    store.setState({
      layout: SINGLE_CHAT_PANE_LAYOUT,
      maximized: false,
      paneHistory: {},
      restoringPaneId: null,
    });
    store.getState().openSplit({ routeTarget: thread("a"), target: thread("b") });
    store.getState().commit(thread("b"));
    store.getState().commit(thread("x"));
    store.getState().commit(thread("y"));
    expect(store.getState().takePaneBack()).toEqual(thread("x"));
    // The back step's own route is not recorded, so the next step goes further back.
    store.getState().commit(thread("x"));
    expect(store.getState().takePaneBack()).toEqual(thread("b"));
    store.getState().commit(thread("b"));
    expect(store.getState().takePaneBack()).toBeNull();
    // Focusing the other pane is not a replacement.
    store.getState().commit(thread("a"));
    expect(store.getState().takePaneBack()).toBeNull();
  });

  it("opens below the focused pane, then fills the grid beside it", () => {
    const ids = paneIds();
    const open = (layout: ChatPanesLayout, target: ThreadRouteTarget, side: "right" | "below") =>
      openChatSplit(layout, { routeTarget: thread("a"), target, side, createPaneId: ids });
    const stacked = open(SINGLE_CHAT_PANE_LAYOUT, thread("b"), "below");
    expect(stacked.panes.map((pane) => pane.slot)).toEqual([0, 2]);
    expect(chatPanePlans(stacked)[0]).toMatchObject({ columns: 1, rows: 2 });
    const three = open(stacked, thread("c"), "right");
    expect(three.panes.map((pane) => pane.slot)).toEqual([0, 1, 2]);
    // The bottom pane spans both columns, so the column divider stops at the first row.
    expect(chatPanePlans(three)[0]).toMatchObject({
      cells: [
        { row: 1, column: 1, columnSpan: 1 },
        { row: 1, column: 2, columnSpan: 1 },
        { row: 2, column: 1, columnSpan: 2 },
      ],
      dividers: [
        { axis: "columns", track: 0, from: 1, to: 2 },
        { axis: "rows", track: 0, from: 1, to: 3 },
      ],
      corner: true,
    });
  });

  it("turns a line into a grid when a pane opens across it", () => {
    const row = arrangeChatPanes(split(thread("a"), thread("b")), "row");
    const below = openChatSplit(row, {
      routeTarget: thread("a"),
      target: thread("c"),
      side: "below",
      createPaneId: () => "c",
    });
    expect(below.arrangement).toBe("grid");
    expect(below.panes.map((pane) => pane.slot)).toEqual([0, 1, 2]);
    const beside = openChatSplit(row, {
      routeTarget: thread("a"),
      target: thread("c"),
      createPaneId: () => "c",
    });
    // A line inserts the new pane right after the focused one.
    expect(shown(beside, thread("a")).map((pane) => pane.target)).toEqual(["a", "c", "b"]);
  });

  it("keeps the chosen layout while it fits, then falls back to the grid", () => {
    const ids = paneIds();
    const four = [thread("b"), thread("c"), thread("d")].reduce(
      (layout, target) =>
        openChatSplit(layout, { routeTarget: thread("a"), target, createPaneId: ids }),
      SINGLE_CHAT_PANE_LAYOUT,
    );
    const area = (width: number, height: number) => ({
      width,
      height,
      minWidth: 360,
      minHeight: 240,
    });
    const fitting = (layout: ChatPanesLayout, width: number, height: number) =>
      chatPanePlans(layout).find((plan) => chatPanePlanFits(plan, area(width, height)));
    // A wide window keeps the grid instead of switching to one row.
    expect(fitting(four, 1800, 900)).toMatchObject({ kind: "grid", columns: 2, rows: 2 });
    const row = arrangeChatPanes(four, "row");
    expect(fitting(row, 1800, 900)).toMatchObject({ kind: "line", columns: 4 });
    expect(fitting(row, 1000, 900)).toMatchObject({ kind: "grid", columns: 2, rows: 2 });
    expect(fitting(row, 700, 900)).toBeUndefined();
    expect(nextChatPaneArrangement("grid")).toBe("row");
    expect(nextChatPaneArrangement("column")).toBe("grid");
  });

  it("stores a grid's drag as one column and one row ratio", () => {
    const ids = paneIds();
    const layout = [thread("b"), thread("c"), thread("d")].reduce(
      (current, target) =>
        openChatSplit(current, { routeTarget: thread("a"), target, createPaneId: ids }),
      SINGLE_CHAT_PANE_LAYOUT,
    );
    const plan = chatPanePlans(layout)[0]!;
    const resized = resizeChatPaneTracks(layout, plan, {
      columns: [300, 700],
      rows: [500, 500],
    });
    expect(resized.gridRatios).toEqual({ column: 0.3, row: 0.5 });
    expect(resized.sizes).toBe(layout.sizes);
    expect(chatPaneTracks(resized, plan)).toEqual({ columns: [0.3, 0.7], rows: [0.5, 0.5] });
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
