import { Router } from 'express';
import { pool } from '../db.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const router = Router();

// Public, read-only lookup table — mirrors base44.entities.WordReference.filter().
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { category, word_text: wordText } = req.query;
    const conditions = [];
    const params = [];

    if (category) {
      params.push(category);
      conditions.push(`category = $${params.length}`);
    }
    if (wordText) {
      params.push(wordText);
      conditions.push(`word_text = $${params.length}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await pool.query(`SELECT * FROM word_references ${where} ORDER BY row_number ASC NULLS LAST`, params);
    res.json(rows);
  })
);

export default router;
