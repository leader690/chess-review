import { describe, expect, it } from "vitest";
import { fetchChessComGames, fetchJsonWithRetry } from "./chessCom";

describe("Chess.com archive importer", () => {
  it("retries temporary server failures", async () => {
    let calls = 0;
    const fetcher = async () => {
      calls++;
      if (calls === 1) return new Response("temporary failure", { status: 503 });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    await expect(fetchJsonWithRetry("https://example.test/archive", fetcher, 2)).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("reports failed monthly archives instead of silently claiming a complete import", async () => {
    const fetcher = async (url:string) => {
      if (url.endsWith("/games/archives")) {
        return new Response(JSON.stringify({ archives: ["https://example.test/good", "https://example.test/missing"] }), { status: 200 });
      }
      if (url.endsWith("/good")) {
        return new Response(JSON.stringify({ games: [{ uuid: "game-1", pgn: "1. e4 *", end_time: 10 }] }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    const result = await fetchChessComGames("sample-user", fetcher);
    expect(result.games).toHaveLength(1);
    expect(result.failedArchives).toEqual(["https://example.test/missing"]);
    expect(result.archives).toBe(2);
  });
});
