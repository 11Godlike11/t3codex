import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import { resolveUserDataPath } from "./DesktopUserData.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("reuses the installed Windows Nightly databases and Electron profile", () =>
    Effect.gen(function* () {
      const input = {
        platform: "win32" as const,
        isPackaged: true,
        appVersion: "0.1.18-nightly.20261221.4",
      };
      const standard = yield* makeEnvironment(input);
      assert.equal(standard.baseDir, "/Users/alice/.t3");
      assert.equal(standard.stateDir, "/Users/alice/.t3/userdata");
      assert.equal(standard.appUserModelId, "com.t3tools.t3code");
      assert.equal(standard.defaultDesktopSettings.updateChannel, "nightly");
      assert.equal(standard.displayName, "Orbit (Nightly)");
      const custom = yield* makeEnvironment(input, {
        T3CODE_HOME: "/custom/home",
        APPDATA: "/redirected/Roaming",
      });
      assert.equal(custom.stateDir, "/custom/home/userdata");
      for (const [env, profile] of [
        [standard, "/Users/alice/AppData/Roaming/t3code-v2"],
        [custom, "/redirected/Roaming/t3code-v2"],
      ] as const) {
        const data = yield* resolveUserDataPath(env).pipe(
          Effect.provide(Layer.mergeAll(NodeServices.layer, NodePath.layerPosix)),
        );
        assert.equal(data, profile);
      }
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.t3/dev");
      assert.equal(production.stateDir, "/Users/alice/.t3/userdata");
    }),
  );

  // regression: #67749
  it.effect("expands a home-relative T3CODE_HOME the way the server does", () =>
    Effect.gen(function* () {
      const nested = yield* makeEnvironment({}, { T3CODE_HOME: "~/t3-data" });
      const bare = yield* makeEnvironment({}, { T3CODE_HOME: "~" });

      assert.equal(nested.stateDir, "/Users/alice/t3-data/userdata");
      assert.equal(bare.stateDir, "/Users/alice/userdata");
      // The AppImage link handler starts the app with this one.
      assert.deepEqual(nested.configuredT3Home, Option.some("/Users/alice/t3-data"));
    }),
  );

  it.effect("ignores a relative XDG_CONFIG_HOME", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment(
        { platform: "linux", homeDirectory: "/home/alice" },
        { XDG_CONFIG_HOME: "config" },
      );

      assert.equal(environment.appDataDirectory, "/home/alice/.config");
    }),
  );

  it.effect("opens the folder picker in a folder whose name ends in a space", () =>
    Effect.gen(function* () {
      const { resolvePickFolderDefaultPath } = yield* makeEnvironment();

      for (const [initialPath, expected] of [
        ["/Users/alice/project ", Option.some("/Users/alice/project ")],
        ["~/project ", Option.some("/Users/alice/project ")],
        ["   ", Option.none()],
      ] as const) {
        assert.deepEqual(resolvePickFolderDefaultPath({ initialPath }), expected);
      }
    }),
  );
});
