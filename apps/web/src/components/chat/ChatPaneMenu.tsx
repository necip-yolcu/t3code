import { Columns2Icon, LayoutGridIcon, Maximize2Icon, Rows2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { use } from "react";

import type { ChatPaneArrangement } from "../../chatPanesStore";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ChatPaneContext } from "./chatPane";

const ARRANGEMENT_ICONS = { grid: LayoutGridIcon, row: Columns2Icon, column: Rows2Icon } as const;

/** Arranges the split from the header of either pane; renders nothing outside a split. */
export function ChatPaneMenu() {
  const gt = useGT();
  const chatPane = use(ChatPaneContext);
  if (chatPane === null) return null;
  // While maximized the other panes are hidden; the icon says so.
  const Icon = chatPane.maximized ? Maximize2Icon : ARRANGEMENT_ICONS[chatPane.arrangement];
  return (
    <Menu>
      <MenuTrigger
        render={<Button aria-label={gt`Split pane options`} size="icon-xs" variant="ghost-muted" />}
      >
        <Icon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" sideOffset={6}>
        <MenuGroup>
          <MenuGroupLabel>
            <T>Layout</T>
          </MenuGroupLabel>
          <MenuRadioGroup
            value={chatPane.arrangement}
            onValueChange={(next) => chatPane.setArrangement(next as ChatPaneArrangement)}
          >
            <MenuRadioItem value="grid">{gt`Two by two grid`}</MenuRadioItem>
            <MenuRadioItem value="row">{gt`Side by side`}</MenuRadioItem>
            <MenuRadioItem value="column">{gt`Stacked`}</MenuRadioItem>
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuItem onClick={chatPane.toggleMaximized}>
          {chatPane.maximized ? gt`Show all panes` : gt`Maximize pane`}
        </MenuItem>
        <MenuItem onClick={chatPane.evenOut}>
          <T>Even out panes</T>
        </MenuItem>
        <MenuItem onClick={chatPane.swap}>
          <T>Swap panes</T>
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={chatPane.close}>
          <T>Close pane</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
