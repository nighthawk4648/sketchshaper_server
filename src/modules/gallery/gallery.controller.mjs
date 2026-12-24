import catchError from '../../middlewares/errors/catchError.mjs';
import responseHandler from '../../utils/responseHandler.mjs';
import galleryService from './gallery.service.mjs';
import { revalidateFrontend } from "../../utils/revalidate.mjs";
import { TAG } from "../../utils/cacheTags.mjs";

const notFound = (res) =>
	res.status(404).json({
		status: 'error',
		code: 404,
		message: 'Gallery not found',
	});

class GalleryController {
	createGallery = catchError(async (req, res, next) => {
		const gallery = await galleryService.createGallery(req.body, req.files);
		revalidateFrontend([TAG.gallery]);
		const resDoc = responseHandler(201, 'Gallery created successfully', gallery);
		res.status(201).json(resDoc);
	});

	updateGallery = catchError(async (req, res, next) => {
		const gallery = await galleryService.updateGallery(req.params.id, req.body, req.files);
		if (!gallery) return notFound(res);
		revalidateFrontend([TAG.gallery]);
		const resDoc = responseHandler(200, 'Gallery updated successfully', gallery);
		res.status(200).json(resDoc);
	});

	orderGalleries = catchError(async (req, res, next) => {
		await galleryService.orderGalleries(req.body?.ids);
		revalidateFrontend([TAG.gallery]);
		const resDoc = responseHandler(200, 'Gallery order saved successfully');
		res.status(200).json(resDoc);
	});

	showGalleries = catchError(async (req, res, next) => {
		await galleryService.showGalleries(req.body?.ids, req.body?.is_shown);
		revalidateFrontend([TAG.gallery]);
		const resDoc = responseHandler(200, 'Galleries updated successfully');
		res.status(200).json(resDoc);
	});

	deleteGalleries = catchError(async (req, res, next) => {
		const result = await galleryService.deleteGalleries(req.body?.ids);
		revalidateFrontend([TAG.gallery]);
		const resDoc = responseHandler(200, 'Galleries deleted successfully', result);
		res.status(200).json(resDoc);
	});

	getGalleries = catchError(async (req, res, next) => {
		const galleries = await galleryService.getGalleries();
		const resDoc = responseHandler(200, 'Galleries retrieved successfully', galleries);
		res.status(200).json(resDoc);
	});

	getAllGalleries = catchError(async (req, res, next) => {
		const galleries = await galleryService.getAllGalleries();
		const resDoc = responseHandler(200, 'Galleries retrieved successfully', galleries);
		res.status(200).json(resDoc);
	});

	getGalleryByPagination = catchError(async (req, res, next) => {
		const { page, limit } = req.query;
		const galleries = await galleryService.getGalleryByPagination({
			page: parseInt(page),
			limit: parseInt(limit),
		});
		const resDoc = responseHandler(200, 'Galleries retrieved successfully', galleries);
		res.status(200).json(resDoc);
	});

	getGallery = catchError(async (req, res, next) => {
		const gallery = await galleryService.getGallery(req.params.id);
		if (!gallery) return notFound(res);
		const resDoc = responseHandler(200, 'Gallery retrieved successfully', gallery);
		res.status(200).json(resDoc);
	});

	deleteGallery = catchError(async (req, res, next) => {
		const deleted = await galleryService.deleteGallery(req.params.id);
		if (!deleted) return notFound(res);
		revalidateFrontend([TAG.gallery]);
		const resDoc = responseHandler(200, 'Gallery deleted successfully');
		res.status(200).json(resDoc);
	});
}

export default new GalleryController();
