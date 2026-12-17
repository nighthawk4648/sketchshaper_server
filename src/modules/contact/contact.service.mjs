import { prisma } from "../../db/prisma.mjs";
import { buildContactWhere } from "./contact.validation.mjs";

class ContactService {
  async createContactMessage(data) {
    return prisma.contactMessage.create({
      data,
    });
  }

  async getContactMessages({ page, limit, status, service_type, search }) {
    const where = buildContactWhere({ status, service_type, search });
    // Status counts follow the service and search filters but not the status tab itself
    const countWhere = buildContactWhere({ service_type, search });
    const [result, total, grouped] = await Promise.all([
      prisma.contactMessage.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { created_at: "desc" },
      }),
      prisma.contactMessage.count({ where }),
      prisma.contactMessage.groupBy({ by: ["status"], where: countWhere, _count: { _all: true } }),
    ]);
    const counts = { NEW: 0, READ: 0, ARCHIVED: 0 };
    for (const g of grouped) if (g.status in counts) counts[g.status] = g._count._all;

    return {
      result,
      counts: { ...counts, all: counts.NEW + counts.READ + counts.ARCHIVED },
      pagination: {
        total,
        totalPages: Math.ceil(total / limit),
        currentPage: page,
      },
    };
  }

  async getContactMessage(id) {
    return prisma.contactMessage.findUnique({ where: { id } });
  }

  async updateContactMessageStatus(id, status) {
    return prisma.contactMessage.update({
      where: { id },
      data: { status },
    });
  }

  async deleteContactMessage(id) {
    return prisma.contactMessage.delete({
      where: { id },
    });
  }
}

export default new ContactService();
