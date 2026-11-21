import { readFile } from "node:fs/promises";
import { pool } from "../src/db.js";

const files = [
  "../migrations/20261010_teacher_portal.sql",
  "../migrations/20261013_teacher_portal_completion.sql",
];

try {
  for (const file of files) {
    const sql = await readFile(new URL(file, import.meta.url), "utf8");
    await pool.query(sql);
    console.log(`Applied ${file.split('/').pop()}`);
  }
  console.log("Teacher portal migrations completed. Existing progress and scores were preserved.");
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
