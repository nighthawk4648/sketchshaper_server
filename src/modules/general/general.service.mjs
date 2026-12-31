import { prisma } from '../../db/prisma.mjs';
import isArrayElementExist from '../../utils/isArrayElementExist.mjs';
import { removeUploads, oldFiles } from '../../utils/uploadFiles.mjs';

class GeneralService {
	async upsertAboutUs(payload) {
		const images = {};
		if (isArrayElementExist(payload.files)) {
			payload.files.forEach((file) => {
				images[file.fieldname] = file.filename;
			});
		}

		const existingAboutUs = await prisma.aboutUs.findUnique({
			where: {
				slug: 'about-us'
			}
		});

		const coverValue = images.cover || existingAboutUs?.cover || "";

		const updateData = {};
		if (payload.title !== undefined) updateData.title = payload.title;
		if (payload.short_description !== undefined) updateData.short_description = payload.short_description;
		if (payload.content !== undefined) updateData.content = payload.content;
		if (coverValue) updateData.cover = coverValue;

		const createData = {
			title: payload.title || existingAboutUs?.title || "ABOUT US",
			short_description: payload.short_description || existingAboutUs?.short_description || "",
			content: payload.content || existingAboutUs?.content || "",
			cover: coverValue,
			slug: 'about-us',
		};

		const aboutUs = await prisma.aboutUs.upsert({
			where: {
				slug: 'about-us'
			},
			update: updateData,
			create: createData
		});
		await removeUploads(oldFiles('aboutUs', existingAboutUs, aboutUs));

		return aboutUs;
	}

	async getAboutUs() {
		// find with slug name about-us
		// const aboutUs = await AboutUs.findOne({ slug: 'about-us' });
		const aboutUs = await prisma.aboutUs.findUnique({
			where: {
				slug: 'about-us'
			}
		});
		return aboutUs;
	}

	// Only for the website version that is live now; the rest is in /general/site
	async getApplicationSettings() {
		const settings = await prisma.siteSettings.findUnique({
			where: { id: 1 },
			select: { google_text: true }
		});
		return { site_description: settings.google_text };
	}
}

export default new GeneralService();
