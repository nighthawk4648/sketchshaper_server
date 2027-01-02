import catchError from '../../middlewares/errors/catchError.mjs';
import responseHandler from '../../utils/responseHandler.mjs';
import adminService from './general.service.mjs';

class GeneralController {
	getApplicationSettings = catchError(async (req, res, next) => {
		const settings = await adminService.getApplicationSettings();
		const resDoc = responseHandler(
			200,
			'Application settings retrieved successfully',
			settings
		);
		res.status(200).json(resDoc);
	});
}

export default new GeneralController();
