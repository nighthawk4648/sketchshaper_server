import { Router } from 'express';
import extensionDownloadController from '../../modules/extension-download/extension-download.controller.mjs';

const extensionDownloadRouter = Router();

// Increment download count (called when user clicks download button)
extensionDownloadRouter.post('/increment', extensionDownloadController.incrementDownloadCount);

// Get download count for a specific extension
extensionDownloadRouter.get('/:extensionName', extensionDownloadController.getDownloadCount);

export default extensionDownloadRouter;
