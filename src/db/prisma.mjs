import dotenv from "dotenv";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@prisma/client";

// The tests create and delete rows, so they never run against the live database.
// What the .env file says counts: some tests pretend to be live themselves
const { parsed } = dotenv.config();
if (process.env.NODE_TEST_CONTEXT && parsed && parsed.MODE !== "dev") {
  throw new Error("Tests only run with MODE=dev in .env");
}

const databaseUrl = new URL(process.env.DATABASE_URL);

const adapter = new PrismaMariaDb({
  host: databaseUrl.hostname,
  port: Number(databaseUrl.port || 3306),
  user: decodeURIComponent(databaseUrl.username),
  password: decodeURIComponent(databaseUrl.password),
  database: databaseUrl.pathname.slice(1),
  connectionLimit: 5,
  // MySQL 8 forgets its password cache on restart and then needs this for the first login
  allowPublicKeyRetrieval: true,
});

export const prisma = new PrismaClient({ adapter });
