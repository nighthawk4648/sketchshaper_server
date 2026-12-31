import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import sliderService from "./slider.service.mjs";
import { revalidateFrontend } from "../../utils/revalidate.mjs";
import { TAG } from "../../utils/cacheTags.mjs";

class SliderController {
  getHome = catchError(async (req, res, next) => {
    const home = await sliderService.getHome();
    res.status(200).json(responseHandler(200, "Slider retrieved successfully", home));
  });

  // The plain list the live website reads
  getSliders = catchError(async (req, res, next) => {
    const { slides } = await sliderService.getHome();
    res.status(200).json(responseHandler(200, "Sliders retrieved successfully", slides));
  });

  getAllSliders = catchError(async (req, res, next) => {
    const slider = await sliderService.getAll();
    res.status(200).json(responseHandler(200, "Slider retrieved successfully", slider));
  });

  saveSliders = catchError(async (req, res, next) => {
    await sliderService.save(req.body, req.files, req.admin.canDelete);
    revalidateFrontend([TAG.sliders]);
    const slider = await sliderService.getAll();
    res.status(200).json(responseHandler(200, "Slider saved successfully", slider));
  });

  switchSlider = catchError(async (req, res, next) => {
    await sliderService.setOn(req.body?.is_on);
    revalidateFrontend([TAG.sliders]);
    res.status(200).json(responseHandler(200, "Slider switched successfully", { is_on: req.body.is_on }));
  });
}

export default new SliderController();
