import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import popupService from "./popup.service.mjs";

class PopupController {
  getPopup = catchError(async (req, res, next) => {
    const popup = await popupService.getPopup();
    // responseHandler leaves an empty value out; here null says "no pop-up"
    res.status(200).json({ ...responseHandler(200, "Pop-up retrieved successfully"), data: popup });
  });

  getEdit = catchError(async (req, res, next) => {
    const popup = await popupService.getEdit();
    res.status(200).json(responseHandler(200, "Pop-up retrieved successfully", popup));
  });

  savePopup = catchError(async (req, res, next) => {
    await popupService.save(req.body, req.files);
    const popup = await popupService.getEdit();
    res.status(200).json(responseHandler(200, "Pop-up saved successfully", popup));
  });

  switchPopup = catchError(async (req, res, next) => {
    await popupService.setOn(req.body?.is_on);
    res.status(200).json(responseHandler(200, "Pop-up switched successfully", { is_on: req.body.is_on }));
  });

  showAgain = catchError(async (req, res, next) => {
    await popupService.showAgain();
    const popup = await popupService.getEdit();
    res.status(200).json(responseHandler(200, "Pop-up shown to everyone again", popup));
  });
}

export default new PopupController();
