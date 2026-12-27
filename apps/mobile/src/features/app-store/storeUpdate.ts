import {
  createHourlyCheck,
  fetchAppStoreUpdate,
  storePageUrl,
} from "@t3tools/client-runtime/app-store";
import * as Atom from "effect/reactivity/Atom";
import { requireNativeModule } from "expo";
import * as Application from "expo-application";
import { Platform } from "react-native";

import { subscribeAppActive } from "../../lib/appState";
import { whenLaunchSettled } from "../../lib/launchSettled";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { appAtomRegistry } from "../../state/atom-registry";
import { fetchOrbitUpdate, orbitApkUrl } from "./orbitUpdate";

export const isOrbitAndroid =
  Platform.OS === "android" && Application.applicationId === "com.godlike11.orbit.nightly";

export const storePlatform = Platform.OS === "ios" ? "ios" : "android";

/** The newer store release this device can install, or null. */
export const storeUpdateAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:store-update"),
);

async function readStoreUpdate(): Promise<string | null> {
  if (isOrbitAndroid) return fetchOrbitUpdate(Application.nativeBuildVersion);
  if (Platform.OS === "android") {
    const playStore = requireNativeModule<{ readVersionCode: () => Promise<number | null> }>(
      "T3StoreUpdate",
    );
    const versionCode = await playStore.readVersionCode();
    return versionCode === null ? null : String(versionCode);
  }
  // The binary's own version: an over-the-air update can change the one in the Expo config.
  const { applicationId, nativeApplicationVersion } = Application;
  if (applicationId === null || nativeApplicationVersion === null) return null;
  return fetchAppStoreUpdate({
    bundleId: applicationId,
    appVersion: nativeApplicationVersion,
    osVersion: String(Platform.Version),
  });
}

let pending: Promise<string | null> | undefined;

export function checkStoreUpdate(): Promise<string | null> {
  pending ??= readStoreUpdate()
    .then((update) => {
      appAtomRegistry.set(storeUpdateAtom, update);
      return update;
    })
    .finally(() => {
      pending = undefined;
    });
  return pending;
}

export function installStoreUpdateChecks(): () => void {
  const check = createHourlyCheck(async () => {
    await checkStoreUpdate();
  });
  const checkAfterLaunch = () => void whenLaunchSettled().then(check);
  checkAfterLaunch();
  return subscribeAppActive(checkAfterLaunch);
}

export function openStorePage(): void {
  if (isOrbitAndroid) {
    const version = appAtomRegistry.get(storeUpdateAtom);
    if (version !== null) void tryOpenExternalUrl(orbitApkUrl(version));
    return;
  }
  void tryOpenExternalUrl(storePageUrl(storePlatform));
}
