import { prisma } from "../../db/prisma.mjs";
import { membersByEmail } from "../members/members.service.mjs";
import { buildContactWhere } from "./contact.validation.mjs";

class ContactService {
  async createContactMessage(data) {
    return prisma.contactMessage.create({
      data,
    });
  }

  // Without `withMembers` no account is named; the sender's plan stays, it belongs to the message
  async getContactMessages({ page, limit, status, service_type, search, withMembers = true }) {
    const where = buildContactWhere({ status, service_type, search });
    // Status counts follow the service and search filters but not the status tab itself
    const countWhere = buildContactWhere({ service_type, search });
    const [result, total, grouped] = await Promise.all([
      prisma.contactMessage.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
      }),
      prisma.contactMessage.count({ where }),
      prisma.contactMessage.groupBy({ by: ["status"], where: countWhere, _count: { _all: true } }),
    ]);
    const counts = { NEW: 0, READ: 0, ARCHIVED: 0 };
    for (const g of grouped) if (g.status in counts) counts[g.status] = g._count._all;

    // The form accepts any address, so this says the email has an account, not who wrote the message
    const members = await membersByEmail(withMembers ? result.map((m) => m.email) : []);

    return {
      result: result.map((m) => ({ ...m, member: members.get(m.email.toLowerCase()) ?? null })),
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
