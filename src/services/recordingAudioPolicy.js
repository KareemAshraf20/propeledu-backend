export const MAX_RECORDING_BYTES = 10 * 1024 * 1024;
const types = Object.freeze({
  webm: "audio/webm", wav: "audio/wav", m4a: "audio/mp4", mp4: "audio/mp4",
  mp3: "audio/mpeg", ogg: "audio/ogg", oga: "audio/ogg", aac: "audio/aac",
  flac: "audio/flac", opus: "audio/ogg",
});
const acceptedTypes = new Set([...Object.values(types), "audio/x-wav", "audio/mp3", "audio/x-m4a", "audio/x-flac", "audio/opus"]);
export function recordingAudioMetadata(objectName, metadata) {
  const size = Number(metadata?.size);
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_RECORDING_BYTES) return null;
  const extension = objectName.split(".").pop()?.toLowerCase();
  const supplied = typeof metadata?.contentType === "string" ? metadata.contentType.split(";")[0].trim().toLowerCase() : "";
  if (supplied && supplied !== "application/octet-stream" && !acceptedTypes.has(supplied)) return null;
  const contentType = Object.hasOwn(types, extension) ? types[extension] : (acceptedTypes.has(supplied) ? supplied : null);
  return contentType ? { size, contentType } : null;
}

export async function readBoundedRecording({ objectName, getMetadata, download }) {
  const metadata = await getMetadata();
  const allowed = recordingAudioMetadata(objectName, metadata);
  if (!allowed) return null;
  // Download the version whose metadata was validated, when a generation exists.
  const buffer = await download(metadata.generation);
  if (!Buffer.isBuffer(buffer) || buffer.length !== allowed.size) return null;
  return { buffer, contentType: allowed.contentType };
}
