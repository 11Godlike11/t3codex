const repo = "11Godlike11/t3codex";
const codePattern = /^[1-9][0-9]{0,9}$/;

export function orbitCommitUrl(commit: string): string {
  if (!/^[0-9a-f]{9}$/i.test(commit)) throw new Error("Invalid Orbit build commit.");
  return `https://github.com/${repo}/commit/${commit}`;
}

export function orbitApkUrl(code: string): string {
  if (!codePattern.test(code)) throw new Error("Invalid Android version code.");
  return `https://github.com/${repo}/releases/download/orbit-android-${code}/Orbit-Android-${code}-arm64-v8a.apk`;
}

// The desktop app has its own release sequence. Only offer complete Android releases,
// and never open a URL supplied by a release author.
export function newerOrbitBuild(data: unknown, installed: string | null): string | null {
  if (!Array.isArray(data) || !installed || !codePattern.test(installed)) {
    throw new Error("Invalid Orbit release information.");
  }
  let latest = 0;
  for (const release of data) {
    if (release?.draft !== false || !Array.isArray(release.assets)) continue;
    const code = /^orbit-android-([1-9][0-9]{0,9})$/.exec(release.tag_name)?.[1];
    if (!code || Number(code) > 2100000000 || Number(code) <= latest) continue;
    const assets: unknown[] = release.assets;
    const uploaded = (name: string) =>
      assets.some(
        (asset) =>
          typeof asset === "object" &&
          asset !== null &&
          "name" in asset &&
          asset.name === name &&
          "state" in asset &&
          asset.state === "uploaded" &&
          "size" in asset &&
          typeof asset.size === "number" &&
          asset.size > 0,
      );
    if (uploaded(`Orbit-Android-${code}-arm64-v8a.apk`) && uploaded("SHA256SUMS")) {
      latest = Number(code);
    }
  }
  if (!latest) throw new Error("No complete Android release found.");
  return latest > Number(installed) ? String(latest) : null;
}

export async function fetchOrbitUpdate(installed: string | null): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Orbit update check failed (${response.status}).`);
    return newerOrbitBuild(await response.json(), installed);
  } finally {
    clearTimeout(timeout);
  }
}
