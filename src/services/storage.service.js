import { Storage } from '@google-cloud/storage';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { AppError } from '../utils/AppError.js';
import { readBoundedRecording } from './recordingAudioPolicy.js';

let storageClient = null;
function getClient() {
  if (!storageClient) storageClient = new Storage();
  return storageClient;
}

/**
 * Uploads a Buffer and returns a storage reference. Recording objects must remain private in bucket IAM.
 * @param {Buffer} buffer
 * @param {string} contentType e.g. 'audio/mpeg'
 * @param {string} [extension] e.g. 'mp3'
 * @param {string} [folder] logical folder prefix, e.g. 'recordings'
 */
export async function uploadBuffer(buffer, contentType, extension = 'bin', folder = 'uploads') {
  if (!config.gcsBucketName) {
    throw new AppError('File storage is not configured (GCS_BUCKET_NAME missing)', 500);
  }

  const bucket = getClient().bucket(config.gcsBucketName);
  const objectName = `${folder}/${randomUUID()}.${extension}`;
  const privateRecording = folder.startsWith("recordings/");
  const file = bucket.file(objectName);

  await file.save(buffer, {
    contentType,
    resumable: false,
    metadata: { cacheControl: privateRecording ? 'private, no-store, max-age=0' : 'public, max-age=31536000' },
  });

  if (config.gcsPublicBaseUrl && !privateRecording) {
    return `${config.gcsPublicBaseUrl.replace(/\/$/, '')}/${objectName}`;
  }
  return `https://storage.googleapis.com/${config.gcsBucketName}/${objectName}`;
}

function getObjectName(reference) {
  if (!reference || typeof reference !== 'string') {
    throw new AppError('Invalid storage reference', 500);
  }

  const publicPrefix =
    `https://storage.googleapis.com/${config.gcsBucketName}/`;

  if (reference.startsWith(publicPrefix)) {
    return decodeURIComponent(reference.slice(publicPrefix.length));
  }

  const gsPrefix = `gs://${config.gcsBucketName}/`;

  if (reference.startsWith(gsPrefix)) {
    return reference.slice(gsPrefix.length);
  }

  return reference.replace(/^\/+/, '');
}

export async function downloadBuffer(reference) {
  if (!config.gcsBucketName) {
    throw new AppError(
      'File storage is not configured (GCS_BUCKET_NAME missing)',
      500
    );
  }

  const objectName = getObjectName(reference);

  const [buffer] = await getClient()
    .bucket(config.gcsBucketName)
    .file(objectName)
    .download();

  return buffer;
}
export async function getSignedReadUrl(reference, expiresInMinutes = 15) {
  if (!config.gcsBucketName) {
    throw new AppError(
      'File storage is not configured (GCS_BUCKET_NAME missing)',
      500
    );
  }

  const objectName = getObjectName(reference);

  const [signedUrl] = await getClient()
    .bucket(config.gcsBucketName)
    .file(objectName)
    .getSignedUrl({
      version: 'v4',
      action: 'read',
      expires: Date.now() + expiresInMinutes * 60 * 1000,
    });

  return signedUrl;
}

// Called only after the recording row and exact child-specific object reference
// have been authorized by the route. No service-account signing is required.
export async function downloadRecordingAudio(objectName) {
  if (!config.gcsBucketName) throw new AppError('File storage is not configured', 500);
  const bucket = getClient().bucket(config.gcsBucketName);
  const file = bucket.file(objectName);
  const result = await readBoundedRecording({
    objectName,
    getMetadata: async () => (await file.getMetadata())[0],
    download: async generation => (await (generation
      ? bucket.file(objectName, { generation })
      : file).download())[0],
  });
  if (!result) throw new AppError('Invalid or unavailable recording audio', 422);
  return result;
}
