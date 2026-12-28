import { prisma } from "../../db/prisma.mjs";

// The database treats look-alike letters as equal (é = e), so the address must also match letter for letter
export async function findByEmail(email) {
  const user = await prisma.siteUser.findUnique({ where: { email } });
  return user && user.email.toLowerCase() === email ? user : null;
}
