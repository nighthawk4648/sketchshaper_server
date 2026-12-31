import { Router } from 'express';
import upload from '../../middlewares/uploads/upload.mjs';
import { verifyAdminAuth } from '../../middlewares/auth/verifyAdminAuth.mjs';
import { requireArea } from '../../middlewares/auth/adminAccess.mjs';
import siteSettingsController from '../../modules/siteSettings/siteSettings.controller.mjs';
import generalController from '../../modules/general/general.controller.mjs';

const generalRouter = Router();

generalRouter
	.route('/about-us')
	.post(requireArea('content'), upload.any(), generalController.upsertAboutUs)
	.get(generalController.getAboutUs);

generalRouter
	.route('/application-settings')
	.get(generalController.getApplicationSettings);

generalRouter.get('/site/edit', verifyAdminAuth, requireArea('settings'), siteSettingsController.getEdit);
generalRouter.put('/site/bar', requireArea('settings'), siteSettingsController.switchBar);

generalRouter
	.route('/site')
	.get(siteSettingsController.getSite)
	.put(requireArea('settings'), upload.any(), siteSettingsController.saveSettings);

export default generalRouter;
