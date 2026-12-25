import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import type { OrbitHeading } from "./orbitTimeline";

export function OrbitSection(props: {
  readonly item: OrbitHeading;
  readonly projects: readonly { readonly key: string; readonly label: string }[];
  readonly selected: string | null;
  readonly select: (key: string | null) => void;
  readonly expanded: boolean;
  readonly toggle: () => void;
  readonly showAll: boolean;
  readonly toggleAll: () => void;
}) {
  const gt = useGT();
  const { section, count } = props.item;
  if (section !== "projects") {
    const title = {
      attention: gt`Needs attention`,
      working: gt`Working`,
      drafts: gt`Drafts`,
      pinned: gt`Pinned`,
      recent: gt`Recent threads`,
    }[section];
    const live = section === "attention" || section === "working";
    return (
      <View
        className="mt-2 min-h-9 flex-row items-center gap-2 px-5"
        accessible
        accessibilityRole="header"
      >
        {live ? (
          <View
            className={
              section === "attention"
                ? "size-2 rounded-full bg-amber-500"
                : "size-2 rounded-full bg-emerald-500"
            }
          />
        ) : null}
        <Text
          className={
            live
              ? "text-sm font-t3-medium text-foreground"
              : "text-sm font-t3-medium text-foreground-muted"
          }
        >
          {title}
        </Text>
        {live ? <Text className="text-xs tabular-nums text-foreground-muted">{count}</Text> : null}
      </View>
    );
  }
  if (!props.projects.length) return null;
  const current = props.projects.find((p) => p.key === props.selected);
  const shown = props.showAll ? props.projects : props.projects.slice(0, 4);
  return (
    <View className="mt-2 px-3">
      <View className="flex-row items-center">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: props.expanded }}
          onPress={props.toggle}
          className="min-h-12 flex-row flex-1 items-center gap-2 px-2 active:opacity-60"
        >
          <Text className="text-sm font-t3-medium text-foreground-muted">{gt`Projects`}</Text>
          <SymbolView
            name={props.expanded ? "chevron.down" : "chevron.right"}
            size={14}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
        {current ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`All projects`}
            onPress={() => props.select(null)}
            className="max-w-[60%] min-h-12 flex-row items-center gap-2 px-2 active:opacity-60"
          >
            <Text className="shrink text-sm font-t3-medium text-foreground" numberOfLines={1}>
              {current.label}
            </Text>
            <SymbolView name="xmark" size={14} tintColorClassName="accent-foreground-muted" />
          </Pressable>
        ) : null}
      </View>
      {props.expanded ? (
        <>
          {shown.map((project) => {
            const selected = project.key === props.selected;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected }}
                key={project.key}
                className={
                  selected
                    ? "min-h-12 flex-row items-center gap-3 rounded-xl bg-secondary px-2"
                    : "min-h-12 flex-row items-center gap-3 rounded-xl px-2 active:bg-row-hover"
                }
                onPress={() => props.select(selected ? null : project.key)}
              >
                <SymbolView name="folder" size={18} tintColorClassName="accent-foreground-muted" />
                <Text numberOfLines={1} className="flex-1 text-base text-foreground">
                  {project.label}
                </Text>
                {selected ? (
                  <SymbolView name="checkmark" size={16} tintColorClassName="accent-foreground" />
                ) : null}
              </Pressable>
            );
          })}
          {props.projects.length > 4 ? (
            <Pressable
              accessibilityRole="button"
              onPress={props.toggleAll}
              className="min-h-12 justify-center pl-10 active:opacity-60"
            >
              <Text className="text-sm text-foreground-muted">
                {props.showAll ? gt`Show less` : gt`Show more`}
              </Text>
            </Pressable>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
