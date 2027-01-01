import { expect, it, vi } from "vite-plus/test";

import { fetchOrbitUpdate, newerOrbitBuild, orbitApkUrl, orbitCommitUrl } from "./orbitUpdate";

it("links the bundled Android revision to the Orbit repository", () => {
  expect(orbitCommitUrl("068d9735c")).toBe(
    "https://github.com/11Godlike11/t3codex/commit/068d9735c",
  );
  expect(() => orbitCommitUrl("../other")).toThrow();
});

function release(code: number) {
  return {
    tag_name: `orbit-android-${code}`,
    draft: false,
    assets: [`Orbit-Android-${code}-arm64-v8a.apk`, "SHA256SUMS"].map((name) => ({
      name,
      size: 100,
      state: "uploaded",
    })),
  };
}

it("selects the highest complete Android release across desktop and preview builds", () => {
  const data = [
    { ...release(40), tag_name: "v0.1.19-nightly.20261227.56" },
    { ...release(30), draft: true },
    { ...release(20), assets: release(20).assets.slice(0, 1) },
    { ...release(15), assets: release(14).assets },
    release(9),
    release(12),
    release(10),
  ];
  expect(newerOrbitBuild(data, "9")).toBe("12");
  expect(newerOrbitBuild(data, "12")).toBeNull();
  expect(newerOrbitBuild(data, "13")).toBeNull();
  expect(() => newerOrbitBuild(data, null)).toThrow();
  expect(() => newerOrbitBuild([], "12")).toThrow();
});

it("only opens versioned APKs from the Orbit repository", () => {
  expect(orbitApkUrl("12")).toBe(
    "https://github.com/11Godlike11/t3codex/releases/download/orbit-android-12/Orbit-Android-12-arm64-v8a.apk",
  );
  expect(() => orbitApkUrl("12/../../other")).toThrow();
});

it("checks the public fork and never treats a failed check as up to date", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => [release(12)] })
    .mockResolvedValueOnce({ ok: false, status: 403 });
  vi.stubGlobal("fetch", request);
  try {
    await expect(fetchOrbitUpdate("11")).resolves.toBe("12");
    expect(request.mock.calls[0]?.[0]).toBe(
      "https://api.github.com/repos/11Godlike11/t3codex/releases?per_page=30",
    );
    await expect(fetchOrbitUpdate("11")).rejects.toThrow("403");
  } finally {
    vi.unstubAllGlobals();
  }
});
