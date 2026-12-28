import { Router } from "express";
import fs from "fs";
import { prisma } from "../../db/prisma.mjs";

// Says only whether the server can work: nothing else about it is told
export function health({ ping = () => prisma.$queryRaw`SELECT 1`, minFree = 2 * 1024 ** 3 } = {}) {
  return async (req, res) => {
    const problems = [];
    try {
      await ping();
    } catch (err) {
      console.error("[health]", err.message);
      problems.push("database");
    }
    try {
      const { bavail, bsize } = await fs.promises.statfs("uploads");
      if (bavail * bsize < minFree) problems.push("disk");
    } catch {
      problems.push("disk");
    }
    if (problems.length) return res.status(503).json({ status: "error", code: 503, problems });
    res.json({ status: "success" });
  };
}

const healthRouter = Router();
healthRouter.get("/", health());

export default healthRouter;
