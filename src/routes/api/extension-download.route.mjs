import { Router } from 'express';
import extensionDownloadController from '../../modules/extension-download/extension-download.controller.mjs';
import { verifyAdminAuth } from '../../middlewares/auth/verifyAdminAuth.mjs';
import { deleteRule, requireArea } from '../../middlewares/auth/adminAccess.mjs';

const extensionDownloadRouter = Router();

// Increment download count (called when user clicks download button)
extensionDownloadRouter.post('/increment', extensionDownloadController.incrementDownloadCount);

// Get download count for a specific extension
extensionDownloadRouter.get('/:extensionName', extensionDownloadController.getDownloadCount);

// Get all extensions with their download counts
extensionDownloadRouter.get('/', extensionDownloadController.getAllDownloadCounts);

// Get download counts with pagination
extensionDownloadRouter.get('/paginated/list', extensionDownloadController.getDownloadCountByPagination);

// Reset download count for an extension (admin only)
extensionDownloadRouter.put('/reset/:extensionName', verifyAdminAuth, requireArea('settings'), extensionDownloadController.resetDownloadCount);

// Delete an extension record (admin only)
extensionDownloadRouter.delete('/:extensionName', verifyAdminAuth, requireArea('settings'), deleteRule, extensionDownloadController.deleteExtension);

export default extensionDownloadRouter;
