import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import * as service from "./photoSearch.service.mjs";

const ok = (res, message, data) => res.status(200).json(responseHandler(200, message, data));

class PhotoSearchController {
  list = catchError(async (req, res) =>
    ok(res, "Photo searches retrieved", await service.listPhotoSearches(req.query, { withMembers: req.admin.areas.includes("members") })),
  );

  stats = catchError(async (req, res) => ok(res, "Photo search stats retrieved", await service.photoSearchStats()));

  thumb = catchError(async (req, res) => {
    const thumb = await service.photoSearchThumb(req.params.id);
    res.set({ "Content-Type": "image/webp", "Cache-Control": "private, no-store" }).send(Buffer.from(thumb));
  });
}

export default new PhotoSearchController();
