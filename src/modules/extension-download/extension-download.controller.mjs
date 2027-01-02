import catchError from '../../middlewares/errors/catchError.mjs';
import responseHandler from '../../utils/responseHandler.mjs';
import extensionDownloadService from './extension-download.service.mjs';

class ExtensionDownloadController {
	incrementDownloadCount = catchError(async (req, res, next) => {
		const { extensionName } = req.body;

		if (!extensionName) {
			const resDoc = responseHandler(400, 'Extension name is required');
			return res.status(400).json(resDoc);
		}

		const result = await extensionDownloadService.incrementDownloadCount(extensionName);
		const resDoc = responseHandler(200, 'Download count incremented successfully', result);
		res.status(200).json(resDoc);
	});

	getDownloadCount = catchError(async (req, res, next) => {
		const { extensionName } = req.params;

		if (!extensionName) {
			const resDoc = responseHandler(400, 'Extension name is required');
			return res.status(400).json(resDoc);
		}

		const result = await extensionDownloadService.getDownloadCount(extensionName);
		const resDoc = responseHandler(200, 'Download count retrieved successfully', result);
		res.status(200).json(resDoc);
	});
}

export default new ExtensionDownloadController();
