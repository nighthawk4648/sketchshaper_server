import { prisma } from '../../db/prisma.mjs';
import isArrayElementExist from '../../utils/isArrayElementExist.mjs';
import { removeUploads, oldFiles } from '../../utils/uploadFiles.mjs';
import { sanitizeSlug } from '../../utils/slugHelper.mjs';
import { plainFields } from '../../utils/plainFields.mjs';

const FIELDS = ['title', 'slug', 'short_description', 'content', 'meta_title', 'meta_description', 'keywords'];

class PageService {
	async createPage(payload) {
		const fields = plainFields(payload, FIELDS);
		const slug = sanitizeSlug(fields.slug, fields.title);
		if (!slug) {
			const err = new Error('A valid URL slug with at least one letter or number is required.');
			err.status = 400;
			throw err;
		}

		const images = {};
		if (isArrayElementExist(payload.files)) {
			payload.files.forEach((file) => {
				images[file.fieldname] = file.filename;
			});
		}

		const page = await prisma.page.create({
			data: {
				cover: '', // column is required but the admin form has no cover field
				...fields,
				slug,
				...images,
			},

		});

		return page;
	}

	async updatePage(id, payload) {
		const fields = plainFields(payload, FIELDS);
		if (fields.slug !== undefined) {
			const slug = sanitizeSlug(fields.slug, fields.title);
			if (!slug && fields.slug) {
				const err = new Error('A valid URL slug with at least one letter or number is required.');
				err.status = 400;
				throw err;
			}
			if (slug) {
				fields.slug = slug;
			} else {
				delete fields.slug;
			}
		}

		const images = {};
		if (isArrayElementExist(payload.files)) {
			payload.files.forEach((file) => {
				images[file.fieldname] = file.filename;
			});
		}

		const before = await prisma.page.findUnique({ where: { id: parseInt(id) } });
		const page = await prisma.page.update({
			where: {
				id: parseInt(id),
			},
			data: {
				...fields,
				...images,
			},
		});
		await removeUploads(oldFiles('page', before, page));
		return page;
	}

	async getPages() {
		// const pages = await Page.find();
		const pages = await prisma.page.findMany();
		return pages;
	}

	async getPagesByPagination({ page = 1, limit = 10, order = 'desc' }) {
		// const pagesPromise = Page.find()
		// 	.sort({ createdAt: order === 'asc' ? 1 : -1 })
		// 	.skip((page - 1) * limit)
		// 	.limit(limit);
		const pagesPromise = prisma.page.findMany({
			skip: (page - 1) * limit,
			take: limit,
			orderBy: {
				id: order === 'asc' ? 'asc' : 'desc',
			},
		});

		// const countPromise = Page.countDocuments();
		const countPromise = prisma.page.count();

		const [pages, total] = await Promise.all([pagesPromise, countPromise]);

		const totalPage = Math.ceil(total / limit);
		const currentPage = page;

		return {
			result: pages,
			pagination: {
				total,
				totalPage,
				currentPage,
			},
		};
	}

	async getPage(id) {
		// const page = await Page.findById(id);
		const page = await prisma.page.findUnique({
			where: {
				id: parseInt(id),
			},
		});
		return page;
	}

	async deletePage(id) {
		const before = await prisma.page.findUnique({ where: { id: parseInt(id) } });
		await prisma.page.delete({
			where: {
				id: parseInt(id),
			},
		});
		await removeUploads(oldFiles('page', before));
	}
}

export default new PageService();
