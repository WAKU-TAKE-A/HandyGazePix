// Transient cache hygiene (2027-01-01): captures and intermediate
// images are written to the cache directory with unique names and
// were never deleted, so a continuous monitoring loop would fill the
// cache with superseded frames. Policy: only the last valid frame
// per block stays; superseded files are deleted as soon as a newer
// capture replaces them, and transient intermediates are pruned.
function fs(): any {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-file-system/legacy');
}

/** Delete a file only when it lives under the cache directory. */
export async function deleteCacheFile(uri: string | undefined): Promise<void> {
  if (!uri) return;
  try {
    const cache = fs().cacheDirectory as string | null;
    if (!cache) return;
    const normalized = uri.startsWith('file://') ? uri : `file://${uri}`;
    if (!normalized.startsWith(cache)) return;
    await fs().deleteAsync(normalized, { idempotent: true });
  } catch {
    // Cache cleanup must never break a run.
  }
}

const TRANSIENT_PREFIXES = ['preprocess-preview-', 'masked-input-', 'src-input-', 'adb-input-'];

/**
 * Delete transient intermediates in the cache root and every file in
 * captures/ except the kept URIs (the last valid frames on screen).
 */
export async function pruneTransientCache(keepUris: Iterable<string>): Promise<void> {
  try {
    const cache = fs().cacheDirectory as string | null;
    if (!cache) return;
    const keep = new Set([...keepUris].map((u) => (u.startsWith('file://') ? u : `file://${u}`)));
    const rootNames: string[] = await fs().readDirectoryAsync(cache).catch(() => []);
    for (const name of rootNames) {
      if (TRANSIENT_PREFIXES.some((p) => name.startsWith(p))) {
        await deleteCacheFile(`${cache}${name}`);
      }
    }
    const capturesDir = `${cache}captures/`;
    const captureNames: string[] = await fs().readDirectoryAsync(capturesDir).catch(() => []);
    for (const name of captureNames) {
      const uri = `${capturesDir}${name}`;
      if (!keep.has(uri)) await deleteCacheFile(uri);
    }
  } catch {
    // Cache cleanup must never break a run.
  }
}
