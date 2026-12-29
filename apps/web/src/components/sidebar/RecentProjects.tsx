import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { contextMenuSourceOf } from "../../contextMenuSource";

const PREVIEW = 5;

export function RecentProjects({
  groups,
  selected,
  select,
  onAdd,
  onNewThread,
  onMenu,
}: {
  groups: readonly SidebarProjectSnapshot[];
  selected: readonly SidebarProjectSnapshot[];
  select: (keys: readonly string[]) => void;
  onAdd: () => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onMenu: (
    group: SidebarProjectSnapshot,
    point: { x: number; y: number },
    source: ReturnType<typeof contextMenuSourceOf>,
  ) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useLocalStorage("orbit:projects-open", true, Schema.Boolean);
  const [showAll, setShowAll] = useState(false);
  const selectedKeys = new Set(selected.map((group) => group.projectKey));
  const visible = showAll
    ? groups
    : groups.filter((group, index) => index < PREVIEW || selectedKeys.has(group.projectKey));
  return (
    <li data-thread-selection-safe className="mt-2 mb-0.5 list-none">
      <div className="flex h-8 items-center gap-0.5 pe-1">
        <button
          type="button"
          data-sidebar-row="orbit:projects"
          className="group flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-sidebar-muted-foreground hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {gt`Projects`}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 transition-transform motion-reduce:transition-none",
              !expanded && "-rotate-90",
            )}
          />
        </button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Add project`}
          title={gt`Add project`}
          onClick={onAdd}
        >
          <FolderPlusIcon aria-hidden />
        </Button>
      </div>
      {expanded ? (
        <ul className="flex flex-col gap-px">
          {visible.map((group) => {
            const active = selectedKeys.has(group.projectKey);
            const Icon = active ? FolderOpenIcon : FolderIcon;
            const label = gt`New thread in ${{ project: group.displayName }}`;
            return (
              <li key={group.projectKey} className="group/project relative list-none">
                <SharedTooltipTrigger
                  label={[group.workspaceRoot, ...group.remoteEnvironmentLabels].join(" · ")}
                  render={
                    <button
                      type="button"

                      data-sidebar-row={`orbit:project:${group.projectKey}`}
                      data-sidebar-parent="orbit:projects"
                      aria-pressed={active}
                      onClick={() =>
                        select(active && selected.length === 1 ? [] : [group.projectKey])
                      }
                      onContextMenu={(event) => {
                        event.preventDefault();
                        onMenu(
                          group,
                          { x: event.clientX, y: event.clientY },
                          contextMenuSourceOf(event),
                        );
                      }}
                      className={cn(
                        "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg ps-2 pe-8 text-start text-sm text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        active && "bg-sidebar-foreground/[0.075] font-medium",
                      )}
                    />
                  }
                >
                  <Icon
                    aria-hidden
                    strokeWidth={1.6}
                    className="size-4 shrink-0 text-sidebar-muted-foreground"
                  />
                  <span className="truncate">{group.displayName}</span>
                </SharedTooltipTrigger>
                <span className="absolute inset-y-0 end-1 flex items-center opacity-0 group-focus-within/project:opacity-100 group-hover/project:opacity-100 pointer-coarse:opacity-100">
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    title={label}
                    aria-label={label}
                    data-sidebar-action-for={`orbit:project:${group.projectKey}`}
                    onClick={() => onNewThread(group)}
                  >
                    <SquarePenIcon aria-hidden />
                  </Button>
                </span>
              </li>
            );
          })}
          {groups.length > visible.length || (showAll && groups.length > PREVIEW) ? (
            <li className="list-none">
              <button
                type="button"
                data-sidebar-row="orbit:more"
                data-sidebar-parent="orbit:projects"
                onClick={() => setShowAll(!showAll)}
                className="flex h-7 w-full cursor-pointer items-center rounded-md ps-8 text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              >
                {showAll ? gt`Show less` : gt`Show all projects`}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      <div className="mt-3 flex h-7 items-center gap-2 ps-2 pe-1 text-xs font-medium text-sidebar-muted-foreground">
        <span className="shrink-0">
          <T>Recent threads</T>
        </span>
        {selected.length ? (
          <SharedTooltipTrigger
            label={gt`Show all projects`}
            render={
              <button
                type="button"
                aria-label={gt`Show all projects`}

                onClick={() => select([])}
                className="ms-auto flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-md bg-sidebar-foreground/[0.055] px-1.5 hover:bg-sidebar-row-hover"
              />
            }
          >
            <span className="truncate">
              {selected.map((group) => group.displayName).join(", ")}
            </span>
            <XIcon aria-hidden className="size-3 shrink-0" />
          </SharedTooltipTrigger>
        ) : null}
      </div>
    </li>
  );
}
