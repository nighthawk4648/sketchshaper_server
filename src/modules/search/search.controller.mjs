import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import { parseCatalogQuery } from "./search.query.mjs";
import { catalogSearch, suggest } from "./search.service.mjs";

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
}

export default new SearchController();
