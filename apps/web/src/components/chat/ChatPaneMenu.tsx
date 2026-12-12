import { Columns2Icon, Maximize2Icon, Rows2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { use } from "react";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ChatPaneContext } from "./chatPane";

/** Arranges the split from the header of either pane; renders nothing outside a split. */
export function ChatPaneMenu() {
  const gt = useGT();
  const chatPane = use(ChatPaneContext);
  if (chatPane === null) return null;
  const sideBySide = chatPane.direction === "row";
  // While zoomed or maximized the focused pane takes most of the room; the icon says so.
  const Icon =
    chatPane.zoomed || chatPane.maximized ? Maximize2Icon : sideBySide ? Columns2Icon : Rows2Icon;
  return (
    <Menu>
      <MenuTrigger
        render={<Button aria-label={gt`Split pane options`} size="icon-xs" variant="ghost-muted" />}
      >
        <Icon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" sideOffset={6}>
        <MenuItem onClick={chatPane.toggleZoomed}>
          {chatPane.zoomed ? gt`Restore pane sizes` : gt`Zoom pane`}
        </MenuItem>
        <MenuItem onClick={chatPane.toggleMaximized}>
          {chatPane.maximized ? gt`Show all panes` : gt`Maximize pane`}
        </MenuItem>
        <MenuItem onClick={chatPane.evenOut}>
          <T>Even out panes</T>
        </MenuItem>
        <MenuItem onClick={chatPane.swap}>
          <T>Swap panes</T>
        </MenuItem>
        <MenuItem onClick={() => chatPane.setDirection(sideBySide ? "column" : "row")}>
          {sideBySide ? gt`Stack top and bottom` : gt`Place side by side`}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={chatPane.close}>
          <T>Close pane</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
