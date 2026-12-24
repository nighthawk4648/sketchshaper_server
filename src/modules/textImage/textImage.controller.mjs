import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import * as service from "./textImage.service.mjs";

class TextImageController {
  create = catchError(async (req, res) => res.status(201).json(responseHandler(201, "Picture uploaded", await service.saveTextImage(req.file))));
}

export default new TextImageController();
