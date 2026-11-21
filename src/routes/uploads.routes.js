import { Router } from 'express';
import multer from 'multer';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { uploadBuffer } from '../services/storage.service.js';
import { badRequest } from '../utils/AppError.js';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB, generous for a short pronunciation recording
});

// Generic file upload — mirrors base44.integrations.Core.UploadFile().
// Used by the frontend for recording audio blobs, etc.
router.post(
  '/',
  requireAuth,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('No file provided (expected multipart field "file")');

    const extension = (req.file.originalname.split('.').pop() || 'bin').toLowerCase();
    const fileUrl = await uploadBuffer(req.file.buffer, req.file.mimetype, extension, 'uploads');

    res.status(201).json({ success: true, file_url: fileUrl });
  })
);

export default router;
