import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import * as service from "./payments.service.mjs";

class PaymentsController {
  list = catchError(async (req, res) => res.status(200).json(responseHandler(200, "Payments retrieved", await service.paymentsPage())));
}

export default new PaymentsController();
