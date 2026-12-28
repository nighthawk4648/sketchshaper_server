import { Router } from "express";
import multer from "multer";
import textImageController from "../../modules/textImage/textImage.controller.mjs";
import { BAD_PICTURE } from "../../modules/textImage/textImage.service.mjs";
import { AuthError } from "../../modules/auth/auth.service.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { requireArea } from "../../middlewares/auth/adminAccess.mjs";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } }).single("image");

// Kept in memory, so every multer error is a bad request, never a disk fault
const readImage = (req, res, next) =>
  upload(req, res, (err) =>
    next(
      err &&
        (err.code === "LIMIT_FILE_SIZE"
          ? new AuthError("The picture is too large. The limit is 15 MB.", 413)
          : new AuthError(BAD_PICTURE, 400)),
    ),
  );

const textImageRouter = Router();

textImageRouter.post("/", verifyAdminAuth, requireArea("catalog", "content"), readImage, textImageController.create); // auth before the body is read

export default textImageRouter;
