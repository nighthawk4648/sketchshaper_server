import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import * as service from "./photoSearch.service.mjs";

const ok = (res, message, data) => res.status(200).json(responseHandler(200, message, data));

const picture = (size) =>
  catchError(async (req, res) => {
    const bytes = await service.photoSearchPicture(req.params.id, size);
    res.set({ "Content-Type": "image/webp", "Cache-Control": "private, no-store" }).send(Buffer.from(bytes));
  });

class PhotoSearchController {
  list = catchError(async (req, res) =>
    ok(res, "Photo searches retrieved", await service.listPhotoSearches(req.query, { withMembers: req.admin.areas.includes("members") })),
  );

  report = catchError(async (req, res) => ok(res, "Photo search report retrieved", await service.photoSearchReport()));

  thumb = picture("thumb");

  photo = picture("photo");

  remove = catchError(async (req, res) => ok(res, "Photos deleted", await service.deletePhotoSearches(req.body?.ids)));
}

export default new PhotoSearchController();
