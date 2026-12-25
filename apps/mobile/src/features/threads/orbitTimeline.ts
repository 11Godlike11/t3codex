import { threadFollowsConnection } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { sortByThreadActivity } from "@t3tools/client-runtime/state/thread-sort";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  buildThreadListItems,
  buildThreadListRowItems,
  filterVisibleThreadListThreads,
  type ThreadListItem,
} from "@t3tools/client-runtime/state/thread-list";
import type { ThreadListRowItem } from "./threadList";

type Section = "attention" | "working" | "drafts" | "pinned" | "projects" | "recent";
export type OrbitHeading = {
  readonly type: "orbit-heading";
  readonly section: Section;
  readonly key: string;
  readonly count: number;
};
type LayoutInput = Parameters<typeof buildThreadListItems>[0];

function priority(thread: EnvironmentThreadShell) {
  switch (resolveThreadListStatus(thread)) {
    case "approval":
    case "input":
    case "request":
    case "action":
      return "attention";
    case "preparing":
    case "working":
      return "working";
    case "waiting":
      return threadFollowsConnection(thread) || thread.remoteWorking ? "working" : null;
    default:
      return null;
  }
}

// Lift live rows after scoping, before groups, collapsed folders or settled pagination can hide them.
// Keep the original shells so a pin returns to its own position as soon as the run finishes.
export function buildOrbitLayout(input: LayoutInput) {
  const visible = filterVisibleThreadListThreads(input.threads, {
    environmentId: input.environmentId,
    scopedProjectKeys: input.projectRefs
      ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
      : null,
    ...(input.delegatedUnderParent ? { delegatedUnderParent: input.delegatedUnderParent } : {}),
  });
  const live: { attention: EnvironmentThreadShell[]; working: EnvironmentThreadShell[] } = {
    attention: [],
    working: [],
  };
  const rest = visible.filter((thread) => {
    const section = priority(thread);
    if (!section || effectiveSnoozed(thread, { now: input.now })) return true;
    live[section].push(thread);
    return false;
  });
  const toItems = (threads: EnvironmentThreadShell[]): ThreadListItem[] =>
    sortByThreadActivity(threads).map((thread) => ({
      thread,
      variant: "card",
      snoozed: false,
      pinned: thread.pinnedAt != null,
      wokeAt: null,
      isLast: false,
    }));
  return {
    ...buildThreadListItems({ ...input, threads: rest, workingShelfEnabled: false }),
    orbit: {
      attention: toItems(live.attention),
      working: toItems(live.working),
      folders: input.projectFolders != null,
      order: new Map(sortByThreadActivity(rest).map((thread, index) => [thread, index])),
    },
  };
}

export function assembleOrbitTimeline(
  timeline: ReturnType<typeof buildOrbitLayout>["orbit"],
  rows: ReadonlyArray<ThreadListRowItem>,
  options: Pick<
    Parameters<typeof buildThreadListRowItems>[0],
    "snoozeLabelNow" | "queuedThreadKeys" | "resolve"
  >,
) {
  const result: (OrbitHeading | ThreadListRowItem)[] = [];
  const append = (section: Section, block: readonly ThreadListRowItem[]) => {
    if (block.length === 0 && section !== "projects") return;
    result.push(
      { type: "orbit-heading", section, key: "orbit:" + section, count: block.length },
      ...block,
    );
  };
  for (const section of ["attention", "working"] as const) {
    append(
      section,
      buildThreadListRowItems({ ...options, items: timeline[section], pendingTasks: [] }),
    );
  }
  const drafts: ThreadListRowItem[] = [],
    pins: ThreadListRowItem[] = [],
    shelves: ThreadListRowItem[] = [];
  const blocks: { order: number; rows: ThreadListRowItem[] }[] = [];
  let group: ThreadListRowItem[] | undefined;
  let parked = false;
  for (const row of rows) {
    if (row.type === "list-snoozed-shelf" || row.type === "list-settled-shelf") parked = true;
    if (parked) {
      shelves.push(row);
      continue;
    }
    if (row.type === "list-pending") {
      drafts.push({ ...row, showPendingDivider: false });
      continue;
    }
    if (row.type === "list-thread" && row.item.outline && group) {
      group.push(row);
      continue;
    }
    group = undefined;
    const pinned =
      row.type === "list-group"
        ? row.heading.section === "pinned"
        : row.type === "list-thread" && row.item.pinned;
    if (pinned) {
      pins.push(row);
      if (row.type === "list-group") group = pins;
      continue;
    }
    const block = [row];
    if (row.type === "list-group") group = block;
    blocks.push({
      order:
        row.type === "list-thread" ? (timeline.order.get(row.item.thread) ?? Infinity) : Infinity,
      rows: block,
    });
  }
  append("drafts", drafts);
  append("pinned", pins);
  if (!timeline.folders) {
    if (rows.length || result.length) append("projects", []);
    // Keep an explicit user group intact, including its heading and collapsed state.
    for (const block of blocks) {
      for (const row of block.rows)
        if (row.type === "list-thread")
          block.order = Math.min(block.order, timeline.order.get(row.item.thread) ?? Infinity);
    }
    blocks.sort((a, b) => a.order - b.order);
    append(
      "recent",
      blocks.flatMap((block) => block.rows),
    );
  } else {
    for (const block of blocks) result.push(...block.rows);
  }
  return [...result, ...shelves];
}
