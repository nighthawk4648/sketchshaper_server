import { prisma } from '../../db/prisma.mjs';

class GeneralService {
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
