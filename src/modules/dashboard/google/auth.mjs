import { google } from "googleapis";
import { getCredentials } from "../../../utils/googleIndexer.mjs";

let client = null;

// The Indexing API's key with a second client: reading Search Console is its own permission
export function searchAuth() {
  if (client) return client;
  const credentials = getCredentials();
  if (!credentials) throw new Error("No Google key is set");
  client = new google.auth.JWT({
    email: credentials.email,
    key: credentials.key,
    scopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
  });
  return client;
}
