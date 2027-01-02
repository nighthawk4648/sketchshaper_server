import { config } from "../config/config.mjs";

// Keeps the Brevo contact list in step with the members who agreed to promotional emails.
// The database is the source of truth, so this never throws: a failure is only logged, without the address.
export async function syncMarketing({ email, name, optIn }) {
  const listId = config.brevo_list_id;
  if (!config.brevo_api_key || !listId) return;
  const url = optIn
    ? "https://api.brevo.com/v3/contacts"
    : `https://api.brevo.com/v3/contacts/lists/${listId}/contacts/remove`;
  const body = optIn
    ? { email, attributes: { FIRSTNAME: name || undefined }, listIds: [listId], updateEnabled: true }
    : { emails: [email] };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "api-key": config.brevo_api_key, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    // Removing someone who is not on the list or not a contact answers 400/404: nothing to do
    if (!res.ok && (optIn || ![400, 404].includes(res.status))) {
      throw new Error(`Brevo answered ${res.status}: ${(await res.text()).replaceAll(email, "…").slice(0, 200)}`);
    }
  } catch (err) {
    console.error(`Could not ${optIn ? "add someone to" : "remove someone from"} the Brevo list:`, err.message);
  }
}
