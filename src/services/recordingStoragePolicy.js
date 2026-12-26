// Return a GCS object name only when the reference is for the requested child's
// recordings folder. Supports the current canonical URL and the configured
// legacy base URL, plus same-bucket gs:// and object name references.
export function resolveChildRecordingObjectName(reference, bucket, studentId, legacyBaseUrl = null) {
  if (typeof reference !== "string" || !reference || !bucket || !studentId) return null;
  if (/[\\%?#]/.test(reference)) return null;
  const childPrefix = `recordings/${studentId}/`;
  const canonicalPrefix = `https://storage.googleapis.com/${bucket}/`;
  const gsPrefix = `gs://${bucket}/`;
  let object = null;
  if (reference.startsWith(canonicalPrefix)) object = reference.slice(canonicalPrefix.length);
  else if (reference.startsWith(gsPrefix)) object = reference.slice(gsPrefix.length);
  else if (reference.startsWith(childPrefix)) object = reference;
  else if (legacyBaseUrl) {
    try {
      const base = new URL(legacyBaseUrl);
      if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) return null;
      const prefix = base.href.replace(/\/$/, "") + "/";
      if (reference.startsWith(prefix)) object = reference.slice(prefix.length);
    } catch { return null; }
  }
  if (!object?.startsWith(childPrefix)) return null;
  const segments = object.slice(childPrefix.length).split("/");
  if (!segments.every(segment => /^[a-zA-Z0-9_.-]+$/.test(segment) && segment !== "." && segment !== "..")) return null;
  return object;
}
