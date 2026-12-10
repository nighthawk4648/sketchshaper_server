import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import { parseCatalogQuery } from "./search.query.mjs";
import { catalogSearch, imageSearch, suggest } from "./search.service.mjs";
import { imageKind } from "./image.search.mjs";
import { recordPhotoSearch } from "../photoSearch/photoSearch.service.mjs";

const fail = (res, statusCode, message) => res.status(statusCode).json({ statusCode, status: "error", message });

class SearchController {
  catalog = catchError(async (req, res) => {
    const parsed = parseCatalogQuery(req.query);
    if (parsed.error) {
      return res.status(400).json({ statusCode: 400, status: "error", message: parsed.error });
    }
    const data = await catalogSearch(parsed.value);
    res.status(200).json(responseHandler(200, "Catalog retrieved successfully", data));
  });

  suggest = catchError(async (req, res) => {
    if (Array.isArray(req.query.q)) {
      return res.status(400).json({ statusCode: 400, status: "error", message: "q must be given once" });
    }
    const data = await suggest(req.query.q);
    res.status(200).json(responseHandler(200, "Suggestions retrieved successfully", data));
  });

  image = catchError(async (req, res) => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || !body.length || !imageKind(body)) return fail(res, 400, "Send one JPEG, PNG or WebP image.");
    let data, log;
    try {
      ({ data, log } = await imageSearch(body));
    } catch (error) {
      if (error.code === "unreadable") return fail(res, 400, "Could not read this image.");
      if (error.code === "embedder_busy" || error.code === "embedder_down") return fail(res, 503, "Photo search is unavailable right now. Please try again.");
      throw error;
    }
    res.status(200).json(responseHandler(200, "Image search done", data));
    recordPhotoSearch({ buffer: body, area: req.query.area === "1", ...log }); // after the answer; never throws
  });
}

export default new SearchController();
