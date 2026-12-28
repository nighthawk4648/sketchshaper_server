import { Router } from 'express';
import upload from '../../middlewares/uploads/upload.mjs';
import { requireArea } from '../../middlewares/auth/adminAccess.mjs';
import generalController from '../../modules/general/general.controller.mjs';

const generalRouter = Router();

generalRouter
	.route('/about-us')
	.post(requireArea('content'), upload.any(), generalController.upsertAboutUs)
	.get(generalController.getAboutUs);

generalRouter
	.route('/application-settings')
	.post(requireArea('settings'), upload.any(), generalController.upsertApplicationSettings)
	.get(generalController.getApplicationSettings);

export default generalRouter;
