import { Client } from "pg";

/**
 * Listens on the channel open event streams wake on. A login session that
 * ends sends its id there inside the revoking transaction, so what is heard
 * after the transaction commits is exactly the sessions it ended.
 */
export async function listenForWakes(url: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  await client.query("LISTEN session_events");
  const heard: string[] = [];
  client.on("notification", (message) => {
    if (message.payload) heard.push(message.payload);
  });
  return {
    /** The ids heard so far, sorted; the round trip first delivers what a commit before it queued. */
    async woken(): Promise<string[]> {
      await client.query("SELECT 1");
      return [...heard].sort();
    },
    stop: () => client.end(),
  };
}
