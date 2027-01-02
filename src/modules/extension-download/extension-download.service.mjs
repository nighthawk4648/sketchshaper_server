import { prisma } from "../../db/prisma.mjs";

class ExtensionDownloadService {
  async incrementDownloadCount(extensionName) {
    const extensionDownload = await prisma.extensionDownload.upsert({
      where: { name: extensionName },
      update: {
        count: {
          increment: 1,
        },
      },
      create: {
        name: extensionName,
        count: 1,
      },
    });

    return extensionDownload;
  }

  async getDownloadCount(extensionName) {
    const extensionDownload = await prisma.extensionDownload.findUnique({
      where: { name: extensionName },
    });

    if (!extensionDownload) {
      return {
        name: extensionName,
        count: 0,
      };
    }

    return extensionDownload;
  }
}

export default new ExtensionDownloadService();
